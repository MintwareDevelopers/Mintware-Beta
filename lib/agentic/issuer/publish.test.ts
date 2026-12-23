import { afterEach, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), verify: vi.fn() }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ authorization: 'Bearer test-session' }), cookies: async () => ({ get: () => undefined }) }))
import { POST as issuerPost } from '@/app/api/agentic/onboarding/[assetId]/route'
import { POST as dossierPost } from '@/app/api/agentic/dossier/[assetId]/route'
import { intakeDossier } from './dossier'

const ORG = '00000000-0000-4000-8000-000000000077'
const issuer = `0x${'a'.repeat(40)}`, operator = `0x${'c'.repeat(40)}`
const token = { chainId: 84532, address: `0x${'1'.repeat(40)}`, decimals: 18 }
const context = { params: Promise.resolve({ assetId: 'northfield' }) }
const post = (route: 'onboarding' | 'dossier', wallet: string, body: object) => new Request(`https://mintware.test/api/agentic/${route}/northfield`, { method: 'POST',
  headers: { origin: 'https://mintware.test', authorization: 'Bearer test-session', 'x-wallet-address': wallet }, body: JSON.stringify({ tenantId: ORG, ...body }) })
const as = (wallet: string) => mocks.verify.mockResolvedValue({ userId: wallet, walletAddresses: [wallet], role: 'member' })
const KEYS: Record<string, string[]> = {
  agentic_issuer_access: ['p_operation', 'p_tenant', 'p_asset', 'p_wallets', 'p_admin', 'p_actor', 'p_payload'],
  agentic_asset_access: ['p_operation', 'p_tenant', 'p_asset', 'p_version', 'p_actor', 'p_payload'],
}
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

it('an intake draft records the token type the issuer chose, or stays unknown', async () => {
  const record = { tenantId: ORG, assetId: 'northfield', revision: 1, token, status: 'documents' as const, documents: [], questions: [] }
  const bytes = new TextEncoder().encode('claim: test')
  expect((await intakeDossier(record, bytes, 'text', 'doc-1')).asset.instrument).toBe('unknown')
  expect((await intakeDossier(record, bytes, 'text', 'doc-1', 'fund_share')).asset.instrument).toBe('fund_share')
})

it('PGlite: an operator with a reviewer grant reviews and publishes an approved intake; the uploader and ungranted operators cannot', async () => {
  for (const key of ['AGENTIC_UI_ENABLED', 'AGENTIC_ONBOARDING_ENABLED', 'AGENTIC_DOSSIER_ENABLED']) vi.stubEnv(key, 'true')
  vi.stubEnv('AGENTIC_STORE', 'supabase'); vi.stubEnv('AGENTIC_CONSOLE_WALLETS', operator)
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Network forbidden') }))
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
    await db.exec(await readFile('supabase/migrations/20260818000001_org_tenancy.sql', 'utf8'))
    for (const file of (await readdir('supabase/migrations')).filter(f => /_agentic_.*\.sql$/.test(f)).sort()) await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'))
    await db.query("INSERT INTO orgs(id,name,slug,owner_wallet) VALUES ($1,'A','a',$2)", [ORG, `0x${'f'.repeat(40)}`])
    await db.query("INSERT INTO org_members(org_id,wallet,role,status) VALUES ($1,$2,'issuer','active')", [ORG, issuer])
    await db.exec('SET ROLE service_role')
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      const keys = KEYS[name]
      if (!keys) throw Error('unexpected_rpc')
      try { const r = await db.query<{ value: unknown }>(`SELECT public.${name}(${keys.map((_, i) => `$${i + 1}`).join(',')}) AS value`, keys.map(k => args[k] ?? null)); return { data: r.rows[0].value, error: null } }
      catch (error) { return { data: null, error: { message: String(error) } } }
    })
    const call = async (route: 'onboarding' | 'dossier', wallet: string, body: object) => {
      as(wallet); const r = await (route === 'onboarding' ? issuerPost : dossierPost)(post(route, wallet, body), context)
      return { status: r.status, body: await r.json() }
    }

    // The issuer starts, uploads with a token type, answers every question.
    expect((await call('onboarding', issuer, { action: 'start', token })).status).toBe(200)
    const content = Buffer.from('claim: Holders have a contractual claim against the issuer.\ntransferRestrictions: freely_transferable').toString('base64')
    let record = (await call('onboarding', issuer, { action: 'upload', revision: 1, name: 'terms.txt', format: 'text', purpose: 'dossier', content, instrument: 'fund_share' })).body.record
    expect(record.dossier).toMatchObject({ instrument: 'fund_share', status: 'draft', version: 1 })
    for (const q of record.questions) record = (await call('onboarding', issuer, { action: 'answer', revision: record.revision, question: q.id, value: 'See the term sheet.' })).body.record

    // Before approval, even an operator can't review.
    expect((await call('dossier', operator, { operation: 'review', version: 1 })).status).toBe(409)
    record = (await call('onboarding', operator, { action: 'review', revision: record.revision, decision: 'approve', note: 'Intake checked.' })).body.record
    expect(record.status).toBe('approved')

    // An operator without a reviewer grant for this org is refused by the database.
    expect((await call('dossier', operator, { operation: 'review', version: 1 })).status).toBe(404)
    await db.exec('RESET ROLE')
    await db.query('INSERT INTO agentic_asset_reviewers(tenant_id,wallet) VALUES ($1,$2),($1,$3)', [ORG, operator, issuer])
    await db.exec('SET ROLE service_role')
    // The uploader isn't an operator, so the store isn't open to them.
    expect((await call('dossier', issuer, { operation: 'review', version: 1 })).status).toBe(404)
    // Even as an operator with a grant, the uploader's wallet can't review its own documents: the database refuses.
    vi.stubEnv('AGENTIC_CONSOLE_WALLETS', `${operator},${issuer}`)
    expect((await call('dossier', issuer, { operation: 'review', version: 1 })).status).toBe(404)
    vi.stubEnv('AGENTIC_CONSOLE_WALLETS', operator)
    // Publish before review is refused; the granted operator reviews, then publishes.
    expect((await call('dossier', operator, { operation: 'publish', version: 1 })).status).toBe(404)
    const reviewed = await call('dossier', operator, { operation: 'review', version: 1 })
    expect(reviewed.status).toBe(200); expect(reviewed.body.asset).toMatchObject({ status: 'reviewed', review: { reviewerId: operator } })
    const published = await call('dossier', operator, { operation: 'publish', version: 1 })
    expect(published.status).toBe(200); expect(published.body.asset.status).toBe('published')
    expect((await call('dossier', operator, { operation: 'read', version: 1 })).body.asset.status).toBe('published')
    // The issuer still only reads its own intake snapshot and can't act on the store.
    expect((await call('dossier', issuer, { operation: 'read', version: 1 })).body.asset.status).toBe('draft')
    expect((await call('dossier', issuer, { operation: 'publish', version: 1 })).status).toBe(404)
    expect(fetch).not.toHaveBeenCalled()
  } finally { await db.close() }
}, 60000)
