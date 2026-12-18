// AGENTIC-01 PoC (self-audit 2026-12). Expected to FAIL on current code: an `admin` team role in the
// caller's OWN customer org (Privy custom metadata) is mapped to the global issuer-operator flag
// (lib/agentic/issuer/access.ts:17), so the SQL bypasses tenant membership for every operation.
// Modeled on lib/agentic/issuer/hosted.test.ts (PGlite, real migrations, no network).
import { afterEach, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), verify: vi.fn() }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ authorization: 'Bearer test-session' }), cookies: async () => ({ get: () => undefined }) }))
import { issuerRepository } from '@/lib/agentic/issuer/repository'
import { POST, GET } from '@/app/api/agentic/onboarding/[assetId]/route'

const a = '00000000-0000-4000-8000-0000000000a1', b = '00000000-0000-4000-8000-0000000000b1'
const wa = `0x${'a'.repeat(40)}`, wb = `0x${'b'.repeat(40)}`
const scope = { tenantId: a, assetId: 'private-asset' }
const token = { chainId: 84532, address: `0x${'1'.repeat(40)}`, decimals: 18 }
const context = { params: Promise.resolve({ assetId: scope.assetId }) }
const post = (body: object) => new Request('https://mintware.test/api/agentic/onboarding/private-asset', {
  method: 'POST', headers: { origin: 'https://mintware.test', authorization: 'Bearer test-session' }, body: JSON.stringify({ tenantId: a, ...body }) })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it('AGENTIC-01: an admin of a different customer org reads and reviews another tenant\'s private issuer intake', async () => {
  for (const key of ['AGENTIC_UI_ENABLED', 'AGENTIC_ONBOARDING_ENABLED', 'AGENTIC_DOSSIER_ENABLED']) vi.stubEnv(key, 'true')
  vi.stubEnv('AGENTIC_STORE', 'supabase')
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Network forbidden') }))
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
    await db.exec(await readFile('supabase/migrations/20260818000001_org_tenancy.sql', 'utf8'))
    for (const file of (await readdir('supabase/migrations')).filter(f => /_agentic_.*\.sql$/.test(f)).sort())
      await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'))
    // Org A: the victim issuer. Org B: an unrelated customer whose owner/admin is wallet wb.
    await db.query("INSERT INTO orgs(id,name,slug,owner_wallet) VALUES ($1,'A','a',$3),($2,'B','b',$4)", [a, b, wa, wb])
    await db.exec('SET ROLE service_role')
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      const keys = name === 'agentic_issuer_access' ? ['p_operation','p_tenant','p_asset','p_wallets','p_admin','p_actor','p_payload'] : []
      if (!keys.length) throw Error('unexpected_rpc')
      try { const r = await db.query<{ value: unknown }>(`SELECT public.${name}(${keys.map((_, i) => `$${i+1}`).join(',')}) AS value`, keys.map(k => args[k])); return { data: r.rows[0].value, error: null } }
      catch (error) { return { data: null, error: { message: String(error) } } }
    })
    // Victim (org A owner) starts an intake and uploads a private NAV document.
    const victim = issuerRepository({ userId: 'issuer-a', wallets: [wa], admin: false })
    let record = await victim.execute(scope, { action: 'start', token })
    const secret = 'CONFIDENTIAL NAV: 12,345,678 USD held at custodian X'
    record = (await victim.execute(scope, { action: 'upload', revision: record!.revision, name: 'nav.txt', format: 'text', purpose: 'nav',
      content: Buffer.from(secret).toString('base64') }))!
    const documentId = record.documents[0].id

    // Attacker: verified Privy user whose ONLY team role is `admin` of their own org B. Wallet wb is not a member of A
    // and is not an AGENTIC_CONSOLE_WALLETS operator.
    mocks.verify.mockResolvedValue({ userId: 'org-b-admin', walletAddresses: [wb], role: 'admin' })
    const read = await POST(post({ action: 'read' }), context)
    const download = await GET(new Request(`https://mintware.test/api/agentic/onboarding/private-asset?tenantId=${a}&document=${documentId}`,
      { headers: { authorization: 'Bearer test-session' } }), context)
    const review = await POST(post({ action: 'review', revision: record.revision, decision: 'return', note: 'cross-tenant write' }), context)

    // Secure behaviour: tenant isolation must hold (404 like a plain non-member). Current code returns 200 for all three.
    expect({ read: read.status, download: download.status, review: review.status, leaked: download.status === 200 ? await download.text() : null })
      .toEqual({ read: 404, download: 404, review: 404, leaked: null })
  } finally { await db.close() }
}, 60000)
