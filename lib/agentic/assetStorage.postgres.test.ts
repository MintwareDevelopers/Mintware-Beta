import { decisionDatabaseCases } from './facts/decision-db-cases'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startTestPostgres } from '../../tests/agentic/postgres-support'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { AssetVersionSchema, publicAssetSummary } from './domain'

const tenant = '00000000-0000-4000-8000-000000000001'
const otherTenant = '00000000-0000-4000-8000-000000000002'
const owner = `0x${'a'.repeat(40)}`
const reviewer = `0x${'b'.repeat(40)}`
const outsider = `0x${'c'.repeat(40)}`
const member = `0x${'d'.repeat(40)}`
let server: EmbeddedPostgres
let directory: string
let admin: pg.Client
let port: number
let unavailable: string | undefined
async function connect(role?: string) {
  const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' })
  await client.connect()
  if (role) await client.query(`SET ROLE ${role}`) // internal test constants only
  return client
}
function draft(assetId: string, version = 1, tenantId = tenant) {
  return { ...fixture, tenantId, assetId, version, status: 'draft', review: null,
    evidence: fixture.evidence.map(e => ({ ...e, review: null,
      observedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() })) }
}
async function rpc(client: pg.Client, operation: string, assetId: string, actor = owner, version = 1, tenantId = tenant, payload: unknown = null) {
  const result = await client.query('SELECT public.agentic_asset_access($1,$2,$3,$4,$5,$6) AS value', [operation, tenantId, assetId, version, actor, payload])
  return result.rows[0].value
}
async function service<T>(run: (client: pg.Client) => Promise<T>) {
  const client = await connect('service_role')
  try { return await run(client) } finally { await client.end() }
}
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mw-agentic-pg-'))
  const startup = await startTestPostgres(directory)
  if ('reason' in startup) { unavailable = startup.reason; return }
  server = startup.server
  port = startup.port
  admin = await connect()
  await admin.query('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
  await admin.query(await readFile(resolve('supabase/migrations/20260818000001_org_tenancy.sql'), 'utf8'))
  await admin.query("INSERT INTO public.orgs(id,owner_wallet,name,slug) VALUES ($1,$2,'First','first'),($3,$4,'Second','second');", [tenant, owner, otherTenant, outsider])
  await admin.query("INSERT INTO public.org_members(org_id,wallet,status) VALUES ($1,$2,'active')", [tenant, member])
  await admin.query(await readFile(resolve('supabase/migrations/20261209211232_agentic_asset_storage.sql'), 'utf8'))
  await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2)', [tenant, reviewer])
}, 60_000)
beforeEach(context => { if (unavailable) context.skip(unavailable) })
afterAll(async () => {
  await admin?.end()
  await server?.stop()
  if (directory) await rm(directory, { recursive: true, force: true })
})
describe('private asset storage on real Postgres', () => {
  it.each(['anon', 'authenticated', 'service_role'])('denies direct tables to %s', async role => {
    const client = await connect(role)
    try {
      for (const table of ['agentic_asset_versions', 'agentic_asset_reviewers']) {
        await expect(client.query(`SELECT * FROM public.${table}`)).rejects.toMatchObject({ code: '42501' })
        await expect(client.query(`DELETE FROM public.${table}`)).rejects.toMatchObject({ code: '42501' })
      }
    } finally { await client.end() }
  })
  it.each(['anon', 'authenticated'])('denies RPC execution to %s even with a forged actor', async role => {
    const client = await connect(role)
    try { await expect(rpc(client, 'read', 'gold')).rejects.toMatchObject({ code: '42501' }) } finally { await client.end() }
  })
  it('isolates identical asset IDs in different tenants', async () => service(async client => {
    await rpc(client, 'create', 'gold', owner, 1, tenant, draft('gold'))
    await rpc(client, 'create', 'gold', outsider, 1, otherTenant, draft('gold', 1, otherTenant))
    expect((await rpc(client, 'read', 'gold')).tenantId).toBe(tenant)
    await expect(rpc(client, 'read', 'gold', owner, 1, otherTenant)).rejects.toMatchObject({ code: '42501' })
    await expect(rpc(client, 'create', 'leak', owner, 1, tenant, draft('leak', 1, otherTenant))).rejects.toThrow('Invalid draft')
  }))
  it('requires separate designated review and preserves approved content', async () => service(async client => {
    const initial = draft('review')
    await rpc(client, 'create', 'review', owner, 1, tenant, initial)
    await expect(rpc(client, 'review', 'review')).rejects.toMatchObject({ code: '42501' })
    await expect(rpc(client, 'publish', 'review', reviewer)).rejects.toThrow('Invalid asset transition')
    const reviewed = AssetVersionSchema.parse(await rpc(client, 'review', 'review', reviewer))
    expect(reviewed.review?.reviewerId).toBe(reviewer)
    const published = AssetVersionSchema.parse(await rpc(client, 'publish', 'review', reviewer))
    expect(published.status).toBe('published')
    expect(published.facts).toEqual(initial.facts)
    expect(publicAssetSummary(published)).not.toHaveProperty('evidence')
    await expect(rpc(client, 'review', 'review', reviewer)).rejects.toThrow('Invalid asset transition')
    await rpc(client, 'create', 'review', owner, 2, tenant, draft('review', 2))
    expect((await rpc(client, 'read', 'review')).status).toBe('published')
  }))
  it('prevents self review even when the author is a designated reviewer', async () => service(async client => {
    await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2)', [tenant, owner])
    try {
      await rpc(client, 'create', 'self', owner, 1, tenant, draft('self'))
      await expect(rpc(client, 'review', 'self')).rejects.toMatchObject({ code: '42501' })
    } finally { await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1', [owner]) }
  }))
  it('revoked reviewer cannot publish an earlier review', async () => service(async client => {
    await rpc(client, 'create', 'revoked', owner, 1, tenant, draft('revoked'))
    await rpc(client, 'review', 'revoked', reviewer)
    await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1', [reviewer])
    try { await expect(rpc(client, 'publish', 'revoked', reviewer)).rejects.toMatchObject({ code: '42501' }) }
    finally { await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2)', [tenant, reviewer]) }
  }))
  it('revoked member cannot read or create', async () => service(async client => {
    await rpc(client, 'create', 'member', member, 1, tenant, draft('member'))
    await admin.query("UPDATE public.org_members SET status='revoked' WHERE wallet=$1", [member])
    await expect(rpc(client, 'read', 'member', member)).rejects.toMatchObject({ code: '42501' })
    await expect(rpc(client, 'create', 'member', member, 2, tenant, draft('member', 2))).rejects.toMatchObject({ code: '42501' })
  }))
  it('rejects forged stamps, unknown instruments, and expired evidence', async () => service(async client => {
    await expect(rpc(client, 'create', 'forged', owner, 1, tenant, { ...draft('forged'), review: fixture.review })).rejects.toThrow('Invalid draft')
    const unknown = { ...draft('unknown'), instrument: 'unknown' }
    await rpc(client, 'create', 'unknown', owner, 1, tenant, unknown)
    await expect(rpc(client, 'review', 'unknown', reviewer)).rejects.toThrow('Invalid asset transition')
    const expired = draft('expired')
    expired.evidence[0].expiresAt = new Date(Date.now() - 1000).toISOString()
    await rpc(client, 'create', 'expired', owner, 1, tenant, expired)
    await expect(rpc(client, 'review', 'expired', reviewer)).rejects.toThrow('Evidence is not current')
  }))
  it.each(['create', 'publish'])('rechecks revoked permissions after a %s lock wait', async operation => {
    const assetId = `wait-${operation}`
    if (operation === 'publish') await service(async client => {
      await rpc(client, 'create', assetId, owner, 1, tenant, draft(assetId))
      await rpc(client, 'review', assetId, reviewer)
    })
    else await admin.query("UPDATE public.org_members SET status='active' WHERE wallet=$1", [member])
    const blocker = await connect()
    const waiter = await connect('service_role')
    const actor = operation === 'publish' ? reviewer : member
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined
    try {
      await blocker.query('BEGIN')
      await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${tenant}:${assetId}`])
      const pid = (await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      pending = Promise.allSettled([rpc(waiter, operation, assetId, actor, 1, tenant, operation === 'create' ? draft(assetId) : null)])
      let waiting = false
      for (let attempt = 0; attempt < 100; attempt++) {
        waiting = (await admin.query("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) AS waiting", [pid])).rows[0].waiting
        if (waiting) break
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(waiting).toBe(true)
      if (operation === 'publish') await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1', [reviewer])
      else await admin.query("UPDATE public.org_members SET status='revoked' WHERE wallet=$1", [member])
      await blocker.query('COMMIT')
      expect(await pending).toMatchObject([{ status: 'rejected', reason: { code: '42501' } }])
    } finally {
      await blocker.query('ROLLBACK')
      await pending
      await blocker.end()
      await waiter.end()
      if (operation === 'publish') await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2) ON CONFLICT DO NOTHING', [tenant, reviewer])
    }
  })
  it('serializes concurrent creation with the same expected version', async () => {
    const results = await Promise.allSettled([1, 2].map(() => service(client => rpc(client, 'create', 'race', owner, 1, tenant, draft('race')))))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect((await admin.query("SELECT count(*)::integer AS n FROM public.agentic_asset_versions WHERE asset_id='race'")).rows[0].n).toBe(1)
  })
})

it('T8 fact decisions: reviewer grant, stale, structural refusals and append-only history', async () => {
  await admin.query(await readFile(resolve('supabase/migrations/20261210131632_agentic_tasks_approvals.sql'), 'utf8'))
  // Earlier race tests revoke the member; restore it so this case starts from a known state.
  await admin.query("UPDATE public.org_members SET status='active' WHERE wallet=$1", [member])
  await decisionDatabaseCases((sql, params) => admin.query(sql, params), tenant, owner, reviewer, member)
})
