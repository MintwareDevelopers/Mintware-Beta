// Regression for self-audit PLATFORM-01: an org signature must bind org, action, method and payload.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { NextRequest } from 'next/server'
import {
  __resetOrgOperationReplayGuard,
  buildOrgOperationMessage,
  canonicalJson,
  ORG_OP_TTL_MS,
  verifyOrgOperation,
} from './orgOperation'
import { signedOrgFetch } from './signedFetch'

const ORG_A = '11111111-1111-1111-1111-111111111111'
const ORG_B = '22222222-2222-2222-2222-222222222222'

// Tiny supabase stand-in for the members route: orgs + org_members, select/eq/single/order and update().eq().
const db = vi.hoisted(() => {
  const tables: Record<string, Array<Record<string, unknown>>> = { orgs: [], org_members: [] }
  const from = (name: string) => {
    const filters: Array<(r: Record<string, unknown>) => boolean> = []
    let patch: Record<string, unknown> | null = null
    const rows = () => tables[name].filter((r) => filters.every((f) => f(r)))
    const b: Record<string, unknown> = {
      select: () => b,
      order: () => b,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      single: async () => { const r = rows(); return r.length === 1 ? { data: r[0], error: null } : { data: null, error: { message: 'x' } } },
      then: (resolve: (v: unknown) => void) => {
        if (patch) { for (const r of rows()) Object.assign(r, patch); resolve({ error: null }) }
        else resolve({ data: rows(), error: null })
      },
    }
    return b
  }
  return { tables, client: { from } }
})
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => db.client }))

const owner = privateKeyToAccount(generatePrivateKey())
const sign = ({ message }: { message: string }) => owner.signMessage({ message })

/** Capture what signedOrgFetch would send, without a network. */
async function capture(opts: Parameters<typeof signedOrgFetch>[0]) {
  let sent: { url: string; init: RequestInit } | null = null
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string, init: RequestInit) => { sent = { url, init }; return new Response('{}') }) as typeof fetch
  try { await signedOrgFetch(opts) } finally { globalThis.fetch = realFetch }
  return sent!
}
const toReq = (path: string, method: string, body: string) =>
  new NextRequest(`http://localhost${path}`, { method, body, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  __resetOrgOperationReplayGuard()
  db.tables.orgs = [{ id: ORG_A, owner_wallet: owner.address.toLowerCase() }, { id: ORG_B, owner_wallet: owner.address.toLowerCase() }]
  db.tables.org_members = [
    { id: 'm1', org_id: ORG_A, role: 'contributor' },
    { id: 'm1b', org_id: ORG_B, role: 'contributor' },
  ]
})
afterEach(() => vi.useRealTimers())

describe('canonical org operation message', () => {
  it('is stable across key order and drops undefined like the wire does', () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[2,{"y":2,"z":1}]},"b":1}')
    const base = { action: 'x', method: 'PATCH' as const, path: '/p', address: owner.address, issuedAt: 1 }
    expect(buildOrgOperationMessage({ ...base, payload: { a: 1, b: undefined } })).toBe(buildOrgOperationMessage({ ...base, payload: { a: 1 } }))
    expect(buildOrgOperationMessage({ ...base, payload: { a: 1 } })).not.toBe(buildOrgOperationMessage({ ...base, payload: { a: 2 } }))
  })
})

describe('members route binds the signed operation', () => {
  it('accepts the exact operation signedOrgFetch signed', async () => {
    const { PATCH } = await import('@/app/api/orgs/[id]/members/route')
    const path = `/api/orgs/${ORG_A}/members`
    const sent = await capture({ path, action: 'mintware-org-members-update', method: 'PATCH', payload: { memberId: 'm1', role: 'manager' }, address: owner.address, signMessageAsync: sign })
    const res = await PATCH(toReq(path, 'PATCH', sent.init.body as string), { params: Promise.resolve({ id: ORG_A }) })
    expect(res.status).toBe(200)
    expect(db.tables.org_members.find((m) => m.id === 'm1')!.role).toBe('manager')
  })

  it('rejects a roster-READ signature replayed as a role UPDATE', async () => {
    const { PATCH } = await import('@/app/api/orgs/[id]/members/route')
    const path = `/api/orgs/${ORG_A}/members`
    const read = await capture({ path, action: 'mintware-org-members-read', method: 'POST', address: owner.address, signMessageAsync: sign })
    const body = { ...JSON.parse(read.init.body as string), memberId: 'm1', role: 'owner' }
    const res = await PATCH(toReq(path, 'PATCH', JSON.stringify(body)), { params: Promise.resolve({ id: ORG_A }) })
    expect(res.status).toBe(401)
    expect(db.tables.org_members.find((m) => m.id === 'm1')!.role).toBe('contributor')
  })

  it('rejects a changed payload under the same signature', async () => {
    const { PATCH } = await import('@/app/api/orgs/[id]/members/route')
    const path = `/api/orgs/${ORG_A}/members`
    const sent = await capture({ path, action: 'mintware-org-members-update', method: 'PATCH', payload: { memberId: 'm1', role: 'manager' }, address: owner.address, signMessageAsync: sign })
    const body = { ...JSON.parse(sent.init.body as string), role: 'owner' }
    const res = await PATCH(toReq(path, 'PATCH', JSON.stringify(body)), { params: Promise.resolve({ id: ORG_A }) })
    expect(res.status).toBe(401)
    expect(db.tables.org_members.find((m) => m.id === 'm1')!.role).toBe('contributor')
  })

  it('rejects a signature for org A used against org B', async () => {
    const { PATCH } = await import('@/app/api/orgs/[id]/members/route')
    const sent = await capture({ path: `/api/orgs/${ORG_A}/members`, action: 'mintware-org-members-update', method: 'PATCH', payload: { memberId: 'm1b', role: 'owner' }, address: owner.address, signMessageAsync: sign })
    const pathB = `/api/orgs/${ORG_B}/members`
    const res = await PATCH(toReq(pathB, 'PATCH', sent.init.body as string), { params: Promise.resolve({ id: ORG_B }) })
    expect(res.status).toBe(401)
    expect(db.tables.org_members.find((m) => m.id === 'm1b')!.role).toBe('contributor')
  })

  it('rejects replaying the same write on this instance', async () => {
    const { PATCH } = await import('@/app/api/orgs/[id]/members/route')
    const path = `/api/orgs/${ORG_A}/members`
    const sent = await capture({ path, action: 'mintware-org-members-update', method: 'PATCH', payload: { memberId: 'm1', role: 'manager' }, address: owner.address, signMessageAsync: sign })
    const first = await PATCH(toReq(path, 'PATCH', sent.init.body as string), { params: Promise.resolve({ id: ORG_A }) })
    expect(first.status).toBe(200)
    const again = await PATCH(toReq(path, 'PATCH', sent.init.body as string), { params: Promise.resolve({ id: ORG_A }) })
    expect(again.status).toBe(401)
    expect((await again.json()).code).toBe('AUTH_REPLAYED')
  })
})

describe('verifyOrgOperation', () => {
  const path = `/api/orgs/${ORG_A}/spend`
  const expected = { action: 'mintware-org-spend', method: 'POST' as const, path, write: false }

  it('expires after the TTL', async () => {
    const sent = await capture({ path, action: expected.action, payload: { limit: 5 }, address: owner.address, signMessageAsync: sign })
    const issuedAt = JSON.parse(sent.init.body as string).issuedAt as number
    const req = toReq(path, 'POST', sent.init.body as string)
    expect((await verifyOrgOperation(req, expected, issuedAt + 1000)).ok).toBe(true)
    const late = await verifyOrgOperation(req, expected, issuedAt + ORG_OP_TTL_MS + 1)
    expect(late).toMatchObject({ ok: false, code: 'AUTH_EXPIRED' })
  })

  it('allows a read to be repeated but binds its method', async () => {
    const sent = await capture({ path, action: expected.action, payload: { limit: 5 }, address: owner.address, signMessageAsync: sign })
    expect((await verifyOrgOperation(toReq(path, 'POST', sent.init.body as string), expected)).ok).toBe(true)
    expect((await verifyOrgOperation(toReq(path, 'POST', sent.init.body as string), expected)).ok).toBe(true)
    expect((await verifyOrgOperation(toReq(path, 'PATCH', sent.init.body as string), expected)).ok).toBe(false)
  })

  it('rejects the old {action, issuedAt}-only message', async () => {
    const issuedAt = Date.now()
    const authMessage = JSON.stringify({ action: expected.action, issuedAt })
    const body = JSON.stringify({ limit: 5, address: owner.address, issuedAt, authMessage, authSignature: await sign({ message: authMessage }) })
    expect(await verifyOrgOperation(toReq(path, 'POST', body), expected)).toMatchObject({ ok: false, code: 'AUTH_MISMATCH' })
  })
})
