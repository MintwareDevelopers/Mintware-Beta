import { afterAll, beforeAll, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { NextRequest } from 'next/server'
import { registry } from '@/lib/agentic/supervisor/registry'
import { project, acknowledge, reconcile } from '@/lib/agentic/supervisor/inbox'
import { digest } from '@/lib/agentic/ops/store'
import type { JournalRpc } from '@/lib/agentic/ops/supabase-store'
import { SupabaseOpsStore } from '@/lib/agentic/ops/supabase-store'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), limit: vi.fn(), redis: vi.fn(), limiter: vi.fn() }))
vi.mock('@/lib/web2/supabase', () => ({ getServiceClient: mocks.getDb }))
vi.mock('@upstash/redis', () => ({ Redis: class { constructor(options: unknown) { mocks.redis(options) } } }))
vi.mock('@upstash/ratelimit', () => ({ Ratelimit: class {
  constructor(options: unknown) { mocks.limiter(options) }
  static slidingWindow = vi.fn(() => 'window')
  limit = mocks.limit
} }))
const entry = registry.find(e => e.kind === 'engine')!
const engine = entry.address.toLowerCase()
let db: PGlite
let rpc: Mock<JournalRpc>
let active = true
let post: typeof import('./route').POST
const request = (body: unknown, headers: Record<string, string> = {}) => new NextRequest('http://localhost/api/agentic/questions', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.5', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})
const ask = (question: string) => post(request({ engine, question }))
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.gateway_instances(market_engine_address text,chain_id integer,status text,
      engine_verified_at timestamptz,market_engine_code_hash text,market_engine_owner text);`)
  for (const file of ['20261214203006_agentic_ops_journal.sql', '20261214215600_agentic_holder_questions.sql'])
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'))
  await db.query("INSERT INTO gateway_instances VALUES($1,$2,'active',now(),'code','owner')", [engine, entry.chainId])
  // Synthetic review fixture, never a published fact or a claimed real market observation.
  await db.query(`INSERT INTO agentic_question_reviewed_facts VALUES($1,$2,'status','Market state: active in the test fixture.',
    'Reviewed TESTNET fixture','https://example.org/reviewed-testnet',$3,'fixture reviewer',now()-interval '1 hour',now()+interval '1 hour')`, [engine, entry.chainId, 'a'.repeat(64)])
  rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    try {
      const params = Object.values(args)
      const result = await db.query<{value: unknown}>(`SELECT public.${name}(${params.map((_,i) => `$${i+1}`).join(',')}) AS value`, params)
      return { data: result.rows[0].value, error: null }
    } catch { return { data: null, error: { message: 'PRIVATE database failure' } } }
  })
}, 30000)
beforeEach(async () => {
  vi.resetModules(); vi.unstubAllEnvs(); vi.clearAllMocks()
  active = true
  vi.stubEnv('AGENTIC_QUESTIONS_ENABLED', 'true')
  for (const key of ['KV_REST_API_URL','KV_REST_API_TOKEN','STORAGE_REST_API_URL','STORAGE_REST_API_TOKEN']) vi.stubEnv(key, undefined)
  vi.stubEnv('UPSTASH_REDIS_REST_URL', ' "fixture.upstash.io" ')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'test-only-token')
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Unexpected network access') }))
  mocks.limit.mockResolvedValue({ success: true })
  mocks.getDb.mockImplementation(() => ({ rpc, from: () => {
    const query = { select: () => query, not: () => query, eq: () => query,
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(resolve({ error: null, data: active ? [{
        market_engine_address: engine, chain_id: entry.chainId, status: 'active', engine_verified_at: 'test',
        market_engine_code_hash: 'test', market_engine_owner: 'test', pool_address: 'test',
      }] : [] })) }
    return query
  } }))
  post = (await import('./route')).POST
})
afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await db.close() })

it('logged-out journey: sourced answer, then durable operations ask; only question and market metadata stored', async () => {
  const answer = await ask('What is the market status?')
  expect(answer.status).toBe(200)
  expect(await answer.json()).toEqual({ status: 'answered', answers: [{ text: 'Market state: active in the test fixture.',
    sources: [{ label: 'Reviewed TESTNET fixture', url: 'https://example.org/reviewed-testnet' }] }] })
  expect((await db.query('SELECT * FROM agentic_ops_events')).rows).toHaveLength(0)
  const routed = await ask('Why is the moon purple?')
  expect(routed.status).toBe(200)
  expect(await routed.json()).toEqual({ status: 'routed', message: "We've passed this to the team. We'll get back to you." })
  const store = new SupabaseOpsStore('unused', rpc)
  const events = await store.entries()
  const item = project(events)[0]
  expect(item).toMatchObject({ audience: 'operations', type: 'ask', title: 'Why is the moon purple?', state: 'open' })
  const consoleData = await (await import('@/lib/agentic/console/hosted')).loadHostedConsole()
  expect(consoleData.decisions.some(d => d.title.includes('Why is the moon purple?'))).toBe(true)
  expect(item.id).toBe(digest({ scope: entry.id, key: item.key, audience: 'operations' }))
  const event = events.find(e => e.kind === 'holder_question')!
  expect(Object.keys(event).sort()).toEqual(['at','engine','entry','id','kind','question'])
  expect(JSON.stringify(events)).not.toMatch(/192\.0\.2\.5|wallet|email|PRIVATE|unknownWords/)
  await acknowledge(store, item.id)
  await reconcile(store, `${entry.id}:test-scan`, [], Date.now())
  expect(project(await store.entries()).find(i => i.id === item.id)?.state).toBe('acknowledged')
  expect(mocks.redis).toHaveBeenCalledWith({ url: 'https://fixture.upstash.io', token: 'test-only-token' })
  expect(mocks.limiter).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'mw_holder_questions', analytics: false }))
  expect(mocks.limit).toHaveBeenCalledWith(expect.stringMatching(/^[a-f0-9]{64}$/))
})
it.each(['https://example.com', 'visit example.com', 'me@example.com', `0x${'a'.repeat(40)}`, '123 Main Street',
  '192.168.1.1', '<script>bad</script>', 'hello\nworld', '\u200bstatus', '１２３', 'call 555-123-4567'])('rejects content without persistence: %s', async question => {
  expect((await ask(question)).status).toBe(400)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
it.each([{ engine, question: '' }, { engine, question: 'a'.repeat(301) }, { engine, question: 1 },
  { engine, question: 'status', wallet: 'private' }, { engine: 'bad', question: 'status' }, 'invalid JSON'])('rejects invalid format: %j', async body => {
  expect((await post(request(body))).status).toBe(400)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
it('bounds chunked bodies and checks content type', async () => {
  expect((await post(request(' '.repeat(2100)))).status).toBe(400)
  expect((await post(request({ engine, question: 'status' }, { 'content-type': 'text/plain' }))).status).toBe(400)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
it('flag off precedes body, rate limit and DB', async () => {
  for (const value of [undefined, 'false', 'TRUE']) {
    vi.stubEnv('AGENTIC_QUESTIONS_ENABLED', value)
    expect((await ask('status')).status).toBe(404)
  }
  expect(mocks.limit).not.toHaveBeenCalled(); expect(mocks.getDb).not.toHaveBeenCalled()
})
it('rejects inactive and unregistered engines', async () => {
  active = false
  expect((await ask('status')).status).toBe(400)
  expect((await post(request({ engine: `0x${'f'.repeat(40)}`, question: 'status' }))).status).toBe(400)
  expect(rpc).not.toHaveBeenCalled()
})
it('rate limiter rejects before DB and fails closed on outage or SDK timeout', async () => {
  mocks.limit.mockResolvedValueOnce({ success: false })
  expect((await ask('status')).status).toBe(429)
  mocks.limit.mockRejectedValueOnce(Error('PRIVATE redis details'))
  const failed = await ask('status')
  expect(failed.status).toBe(503); expect(await failed.text()).not.toContain('PRIVATE')
  mocks.limit.mockResolvedValueOnce({ success: true, reason: 'timeout' })
  expect((await ask('status')).status).toBe(503)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
it.each([undefined, 'redis://fixture.upstash.io:6379', 'https://fixture.upstash.io/bad'])('fails closed for unusable Redis URL: %s', async url => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', url)
  for (const key of ['KV_REST_API_URL','STORAGE_REST_API_URL']) vi.stubEnv(key, undefined)
  expect((await ask('status')).status).toBe(503)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
it('public answers do not infer personal earnings from a reviewed market fee fact', async () => {
  await db.query(`INSERT INTO agentic_question_reviewed_facts VALUES($1,$2,'fees:fixture','Period engine-wide fees: 10 token base units.',
    'Reviewed TESTNET fee fixture','https://example.org/fees',$3,'fixture reviewer',now()-interval '1 hour',now()+interval '1 hour')`, [engine,entry.chainId,'b'.repeat(64)])
  expect(await (await ask('What are the fees?')).json()).toMatchObject({status:'answered'})
  expect(await (await ask('How much have I earned?')).json()).toMatchObject({status:'routed'})
})
it('SQL denies public access and application publication, excludes expired/unreviewed facts', async () => {
  for (const role of ['anon','authenticated']) {
    await db.exec(`SET ROLE ${role}`)
    await expect(db.query('SELECT public.agentic_question_facts($1,$2)', [engine,entry.chainId])).rejects.toMatchObject({code:'42501'})
    await expect(db.query('SELECT public.agentic_holder_question($1,$2,$3,$4)', [engine,entry.chainId,entry.id,'status'])).rejects.toMatchObject({code:'42501'})
    await db.exec('RESET ROLE')
  }
  await db.exec('SET ROLE service_role')
  await expect(db.exec('SELECT * FROM agentic_question_reviewed_facts')).rejects.toMatchObject({code:'42501'})
  await expect(db.exec("UPDATE agentic_question_reviewed_facts SET text='fake'")).rejects.toMatchObject({code:'42501'})
  await db.exec('RESET ROLE')
  await db.query("UPDATE agentic_question_reviewed_facts SET reviewed_at=now()-interval '2 hours',expires_at=now()-interval '1 hour'")
  expect(await (await ask('What is the market status?')).json()).toMatchObject({status:'routed'})
})
it('atomic SQL cap allows exactly 200 per engine UTC day and no extra inbox writes', async () => {
  const count = Number((await db.query<{n: string}>("SELECT count(*) AS n FROM agentic_ops_events WHERE kind='holder_question'")).rows[0].n)
  for (let i=count; i<200; i++) {
    const result = await db.query<{ok: boolean}>('SELECT public.agentic_holder_question($1,$2,$3,$4) AS ok', [engine,entry.chainId,entry.id,`Question ${i}`])
    expect(result.rows[0].ok).toBe(true)
  }
  const before = (await db.query('SELECT count(*) FROM agentic_ops_events')).rows
  const results = await Promise.all(Array.from({length:5}, () => db.query<{ok:boolean}>('SELECT public.agentic_holder_question($1,$2,$3,$4) AS ok', [engine,entry.chainId,entry.id,'Overflow'])))
  expect(results.every(r => r.rows[0].ok === false)).toBe(true)
  expect((await db.query('SELECT count(*) FROM agentic_ops_events')).rows).toEqual(before)
  const response = await ask('Why is the moon purple?')
  expect(response.status).toBe(503); expect(await response.text()).not.toMatch(/cap|200|PRIVATE/)
}, 30000)

it('requires a matching URL/token family and accepts the KV REST alias', async () => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', undefined)
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'unused-test-token')
  vi.stubEnv('KV_REST_API_URL', 'https://kv-fixture.upstash.io/')
  vi.stubEnv('KV_REST_API_TOKEN', 'kv-test-token')
  await ask('status')
  expect(mocks.redis).toHaveBeenCalledWith({url:'https://kv-fixture.upstash.io',token:'kv-test-token'})
})
it('does not combine an Upstash URL with a KV token', async () => {
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', undefined)
  vi.stubEnv('KV_REST_API_TOKEN', 'kv-test-token')
  expect((await ask('status')).status).toBe(503)
  expect(mocks.getDb).not.toHaveBeenCalled()
})
