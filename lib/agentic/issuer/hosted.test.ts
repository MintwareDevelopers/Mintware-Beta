import { afterEach, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), verify: vi.fn(), files: vi.fn(), rejectFiles: false }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: () => ({ rpc: mocks.rpc }) }))
vi.mock('@/lib/auth/session', () => ({ verifyPrivySession: mocks.verify, PRIVY_TOKEN_COOKIE: 'privy-token' }))
vi.mock('next/headers', () => ({ headers: async () => new Headers({ authorization: 'Bearer test-session' }), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ notFound: () => { throw Error('404') } }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: (...args: Parameters<typeof fs.readFile>) => {
    if (mocks.rejectFiles) { mocks.files(); throw Error('File access forbidden in hosted journey') }
    return fs.readFile(...args)
  } }
})
import { issuerRepository } from './repository'
import { issuerIdentity } from './access'
import { POST, GET } from '@/app/api/agentic/onboarding/[assetId]/route'
import { POST as dossierPost } from '@/app/api/agentic/dossier/[assetId]/route'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConsoleView } from '@/app/app/agentic/console/view'
import { loadHostedConsole } from '../console/hosted'
import { HostedIssuerPage } from './page'
const a = '00000000-0000-4000-8000-000000000055', b = '00000000-0000-4000-8000-000000000056'
const wa = `0x${'a'.repeat(40)}`, wb = `0x${'b'.repeat(40)}`
const identity = { userId: 'issuer-a', wallets: [wa], admin: false }
const scope = { tenantId: a, assetId: 'test-asset' }
const token = { chainId: 84532, address: `0x${'1'.repeat(40)}`, decimals: 18 }
const context = { params: Promise.resolve({ assetId: scope.assetId }) }
const request = (body: object) => new Request('https://mintware.test/api/agentic/onboarding/test-asset', { method: 'POST', headers: { origin: 'https://mintware.test', authorization: 'Bearer test-session' }, body: JSON.stringify({ tenantId: a, ...body }) })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); mocks.rejectFiles = false })
function flags() { for (const key of ['AGENTIC_UI_ENABLED','AGENTIC_ONBOARDING_ENABLED','AGENTIC_DOSSIER_ENABLED']) vi.stubEnv(key, 'true'); vi.stubEnv('AGENTIC_STORE','supabase') }
it.each(['AGENTIC_UI_ENABLED','AGENTIC_ONBOARDING_ENABLED','AGENTIC_DOSSIER_ENABLED'])('%s off rejects issuer pages and APIs before session/store calls', async key => {
  flags(); vi.stubEnv(key,'false')
  expect(await issuerIdentity(request({ action: 'read' }))).toBeNull()
  expect((await POST(request({ action: 'read' }), context)).status).toBe(404)
  expect((await GET(request({ action: 'read' }), context)).status).toBe(404)
  expect((await dossierPost(request({ operation: 'read', version: 1 }), context)).status).toBe(404)
  await expect(HostedIssuerPage(scope)).rejects.toThrow('404')
  expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.verify).not.toHaveBeenCalled()
})
it('PGlite: invited issuer starts, uploads, sees dossier/questions, answers; admin sees and reviews; org isolation and grants hold', async () => {
  flags()
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Network forbidden') }))
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
    await db.exec(await readFile('supabase/migrations/20260818000001_org_tenancy.sql', 'utf8'))
    for (const file of (await readdir('supabase/migrations')).filter(f => /_agentic_.*\.sql$/.test(f)).sort()) await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'))
    const verification = await db.exec(await readFile('scripts/agentic/verify-hosted-issuer.sql', 'utf8'))
    const checks = verification.flatMap(result => result.rows) as { ok: boolean; name: string }[]
    expect(checks).toHaveLength(34)
    expect(checks.filter(check => !check.ok)).toEqual([])
    await db.query("INSERT INTO orgs(id,name,slug,owner_wallet) VALUES ($1,'A','a',$3),($2,'B','b',$3)", [a,b,`0x${'f'.repeat(40)}`])
    await db.query("INSERT INTO org_members(org_id,wallet,role,status) VALUES ($1,$3,'issuer','active'),($2,$4,'issuer','active')", [a,b,wa,wb])
    await db.exec('SET ROLE service_role')
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      const keys = name === 'agentic_issuer_access' ? ['p_operation','p_tenant','p_asset','p_wallets','p_admin','p_actor','p_payload']
        : name === 'agentic_ops_entries' ? ['p_latest_runs','p_since'] : []
      if (!keys.length) throw Error('unexpected_rpc')
      try { const result = await db.query<{ value: unknown }>(`SELECT public.${name}(${keys.map((_, i) => `$${i+1}`).join(',')}) AS value`, keys.map(k => args[k])); return { data: result.rows[0].value, error: null } }
      catch (error) { return { data: null, error: { message: String(error) } } }
    })
    mocks.rejectFiles = true
    mocks.verify.mockResolvedValue({ userId: identity.userId, walletAddresses: [wa], role: 'member' })
    expect((await POST(request({ action: 'start', token }), context)).status).toBe(200)
    const repo = issuerRepository(identity)
    const content = Buffer.from('claim: Holders have a contractual claim against the named issuer for redemption.\nissuer: Example Test Issuer administers the contractual redemption process for eligible holders.').toString('base64')
    const upload = { action: 'upload', revision: 1, name: 'test-evidence.txt', format: 'text', purpose: 'dossier', content }
    const response = await POST(request(upload), context)
    expect(response.status, await response.clone().text()).toBe(200)
    let record = (await response.json()).record
    expect(record.dossier.dossier.claim.status).toBe('stated')
    expect(record.questions.length).toBeGreaterThan(0)
    expect(record.dossier.evidence[0].visibility).toBe('issuer_private')
    expect(record.dossier.status).toBe('draft')
    const page = await HostedIssuerPage(scope)
    expect(page.props.initial.dossier).toEqual(record.dossier)
    const document = record.documents[0].id
    const download = await GET(new Request(`https://mintware.test/api/agentic/onboarding/test-asset?tenantId=${a}&document=${document}`, { headers: { authorization: 'Bearer test-session' } }), context)
    expect(download.status).toBe(200); expect(await download.text()).toContain('contractual claim')
    expect(download.headers.get('cache-control')).toBe('private, no-store')
    // Same asset ID in a second org remains independent, including its document namespace.
    mocks.verify.mockResolvedValue({ userId: 'issuer-b', walletAddresses: [wb], role: 'member' })
    expect((await POST(request({ action: 'read' }), context)).status).toBe(404)
    expect((await dossierPost(request({ operation: 'read', version: 1 }), context)).status).toBe(404)
    expect((await GET(new Request(`https://mintware.test/api/agentic/onboarding/test-asset?tenantId=${a}&document=${document}`, { headers: { authorization: 'Bearer test-session' } }), context)).status).toBe(404)
    mocks.verify.mockResolvedValue({ userId: identity.userId, walletAddresses: [wa], role: 'member' })
    const other = issuerRepository({ userId: 'issuer-b', wallets: [wb], admin: false })
    await other.execute({ ...scope, tenantId: b }, { action: 'start', token })
    for (const command of [{ action: 'read' }, { action: 'answer', revision: 2, question: 'backing', value: 'forged' }, upload, { action: 'review', revision: 2, decision: 'approve', note: 'forged' }])
      await expect(other.execute(scope, command)).rejects.toThrow('issuer_access_denied')
    await expect(other.document(scope, document)).rejects.toThrow('issuer_access_denied')
    expect(await other.list()).toHaveLength(1)
    expect((await other.list())[0].tenantId).toBe(b)
    await expect(repo.execute(scope, upload)).rejects.toThrow('issuer_revision_conflict')
    await expect(repo.execute(scope, { action: 'review', revision: 2, decision: 'return', note: 'forged' })).rejects.toThrow('issuer_access_denied')
    const admin = { userId: 'operator', wallets: [], admin: true }
    const operator = issuerRepository(admin)
    expect(await operator.list()).toHaveLength(2)
    await expect(operator.execute(scope, { action: 'review', revision: 2, decision: 'approve', note: 'missing evidence' })).rejects.toThrow()
    for (const q of record.questions) record = await repo.execute(scope, { action: 'answer', revision: record.revision, question: q.id, value: 'See signed test evidence; operator must verify.' })
    record = await repo.execute(scope, { action: 'upload', revision: record.revision, name: 'nav.txt', format: 'text', purpose: 'nav', content })
    record = await repo.execute(scope, { action: 'upload', revision: record.revision, name: 'pack.txt', format: 'text', purpose: 'issuer_pack', content })
    const consoleData = await loadHostedConsole(admin)
    expect(consoleData.pipeline).toHaveLength(2)
    const html = renderToStaticMarkup(ConsoleView({ data: consoleData, area: 'pipeline' }))
    expect(html).toContain(`${a}/test-asset`)
    expect(renderToStaticMarkup(ConsoleView({ data: consoleData, area: 'inbox' }))).toContain(`tenantId=${a}`)
    expect(consoleData.evidence.find(e => e.id === `issuer-${a}-test-asset`)?.value).toMatchObject({ documents: expect.arrayContaining([expect.objectContaining({ purpose: 'nav' }), expect.objectContaining({ purpose: 'issuer_pack' })]) })
    record = await operator.execute(scope, { action: 'review', revision: record.revision, decision: 'approve', note: 'Test intake reviewed only.' })
    expect(record.status).toBe('approved'); expect(record.dossier.status).toBe('draft')
    await expect(operator.execute(scope, { action: 'review', revision: record.revision - 1, decision: 'return', note: 'stale' })).rejects.toThrow()
    await expect(db.query('SELECT * FROM agentic_issuer_documents')).rejects.toThrow('permission denied')
    await db.exec('RESET ROLE')
    const events = await db.query<{ payload: unknown }>('SELECT payload FROM agentic_ops_events')
    expect(events.rows.length).toBeGreaterThan(5)
    expect(JSON.stringify(events.rows)).not.toContain(content)
    await db.query("UPDATE org_members SET status='revoked' WHERE wallet=$1",[wa])
    await db.exec('SET ROLE service_role')
    await expect(repo.execute(scope, { action: 'read' })).rejects.toThrow('issuer_access_denied')
    mocks.verify.mockResolvedValue({ userId: identity.userId, walletAddresses: [wa], role: 'member' })
    expect((await POST(request({ action: 'read' }), context)).status).toBe(404)
    await db.exec('RESET ROLE; SET ROLE anon')
    await expect(db.query("SELECT agentic_issuer_access('list',null,null,'{}',true,'fake',null)")).rejects.toThrow('permission denied')
    expect(fetch).not.toHaveBeenCalled(); expect(mocks.files).not.toHaveBeenCalled()
  } finally { await db.close() }
}, 60000)
