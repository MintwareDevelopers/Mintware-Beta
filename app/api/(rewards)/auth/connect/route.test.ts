// Self-audit 2026-12 API-AUTH-04: /api/auth/connect mutates last_seen_at and referral status for the
// body address, so it must require a signature from that wallet.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { buildWalletConnectMessage } from '@/lib/web3/signedActionMessages'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }))

function from(table: string) {
  const rows = () => (db.tables[table] ??= [])
  const filters: Array<(r: Row) => boolean> = []
  let patch: Row | null = null
  const run = () => rows().filter((r) => filters.every((f) => f(r)))
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    update: (p: Row) => { patch = p; return b },
    insert: async (row: Row) => { rows().push({ ...row }); return { error: null } },
    then: (resolve: (v: unknown) => void) => {
      if (patch) for (const r of run()) Object.assign(r, patch)
      resolve({ data: run(), error: null })
    },
  }
  return b
}

vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ from }) }))
vi.mock('@/lib/rewards/referral-code', () => ({ generateRefCodeForWallet: async (a: string) => 'mw_' + a.slice(2, 8) }))

const post = (body: unknown) =>
  new Request('http://x/api/auth/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('POST /api/auth/connect requires an ownership signature', () => {
  beforeEach(() => { db.tables = {} })

  it('rejects an unsigned connect and leaves last_seen_at and referral status untouched', async () => {
    const { POST } = await import('./route')
    const victim = '0x' + 'ab'.repeat(20)
    db.tables.wallet_profiles = [{ address: victim, ref_code: 'victim', last_seen_at: 'old' }]
    db.tables.referral_records = [{ referred: victim, status: 'pending' }]
    const res = await POST(post({ address: victim }) as never)
    expect(res.status).toBe(401)
    expect(db.tables.wallet_profiles[0].last_seen_at).toBe('old')
    expect(db.tables.referral_records[0].status).toBe('pending')
  })

  it('rejects a signature from a different wallet', async () => {
    const { POST } = await import('./route')
    const attacker = privateKeyToAccount(generatePrivateKey())
    const victim = '0x' + 'ab'.repeat(20)
    const issuedAt = Date.now()
    const authMessage = buildWalletConnectMessage({ address: victim, issuedAt })
    const res = await POST(post({ address: victim, issuedAt, authMessage, authSignature: await attacker.signMessage({ message: authMessage }) }) as never)
    expect(res.status).toBe(401)
  })

  it('a correctly signed connect refreshes last_seen and activates the wallet\'s own pending referral', async () => {
    const { POST } = await import('./route')
    const acct = privateKeyToAccount(generatePrivateKey())
    const address = acct.address.toLowerCase()
    db.tables.wallet_profiles = [{ address, ref_code: 'mine', last_seen_at: 'old' }]
    db.tables.referral_records = [{ referred: address, status: 'pending' }]
    const issuedAt = Date.now()
    const authMessage = buildWalletConnectMessage({ address, issuedAt })
    const res = await POST(post({ address, issuedAt, authMessage, authSignature: await acct.signMessage({ message: authMessage }) }) as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ref_code: 'mine', is_new: false })
    expect(db.tables.wallet_profiles[0].last_seen_at).not.toBe('old')
    expect(db.tables.referral_records[0].status).toBe('active')
  })

  it('a signed first connect creates the profile', async () => {
    const { POST } = await import('./route')
    const acct = privateKeyToAccount(generatePrivateKey())
    const address = acct.address.toLowerCase()
    const issuedAt = Date.now()
    const authMessage = buildWalletConnectMessage({ address, issuedAt })
    const res = await POST(post({ address, issuedAt, authMessage, authSignature: await acct.signMessage({ message: authMessage }) }) as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ is_new: true })
    expect(db.tables.wallet_profiles).toHaveLength(1)
  })
})
