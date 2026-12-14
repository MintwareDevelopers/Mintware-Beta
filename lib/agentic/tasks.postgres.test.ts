import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startTestPostgres } from '../../tests/agentic/postgres-support'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import fixture from '@/tests/fixtures/agentic/pilot-asset.json'
import { TaskSnapshotSchema } from './tasks'
import { randomUUID } from 'node:crypto'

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
async function assetRpc(client: pg.Client, operation: string, assetId: string, actor = owner, version = 1, tenantId = tenant, payload: unknown = null) {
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
  await admin.query(await readFile(resolve('supabase/migrations/20261210131632_agentic_tasks_approvals.sql'), 'utf8'))
  await admin.query(await readFile(resolve('supabase/migrations/20261210142923_agentic_dossier.sql'), 'utf8'))
  await admin.query(await readFile(resolve('supabase/migrations/20261210145003_agentic_dossier_review_fixes.sql'), 'utf8'))
  await assetRpc(admin, 'create', 'gold', owner, 1, tenant, draft('gold'))
  await assetRpc(admin, 'review', 'gold', reviewer)
  await assetRpc(admin, 'publish', 'gold', reviewer)
}, 60_000)
beforeEach(context => { if (unavailable) context.skip(unavailable) })
afterAll(async () => {
  await admin?.end()
  await server?.stop()
  if (directory) await rm(directory, { recursive: true, force: true })
})
const workerId = randomUUID()
const until = () => new Date(Date.now() + 600_000).toISOString()
function plan(action = 'prepare_issuer_package') {
  return { action, assetId: 'gold', assetVersion: 1, chainId: fixture.token.chainId, inputDigest: 'a'.repeat(64),
    templateVersion: 'fixture-v1', policyVersion: 'preparation-v1', expiresAt: until(), executable: false }
}
async function user(client: pg.Client, id: string, request: object, actor = owner, tenantId = tenant) {
  return (await client.query('SELECT public.agentic_task_user($1,$2,$3,$4) AS v', [tenantId, id, actor, request])).rows[0].v
}
async function worker(client: pg.Client, id: string, request: object, tenantId = tenant) {
  return (await client.query('SELECT public.agentic_task_worker($1,$2,$3) AS v', [tenantId, id, request])).rows[0].v
}
async function ready(client: pg.Client, action = 'prepare_issuer_package') {
  const id = randomUUID()
  const created = await user(client, id, { operation: 'create', expectedRevision: 0, plan: plan(action) })
  return await user(client, id, { operation: 'approve', expectedRevision: created.revision, planDigest: created.plan_digest, expiresAt: untilBefore(created.plan.expiresAt) }, action === 'prepare_issuer_package' ? reviewer : owner)
}
function untilBefore(expiry: string) { return new Date(Date.parse(expiry) - 1000).toISOString() }
function lease(t: { fence: number; attempt_id: string; worker_id: string }) { return { fence: t.fence, attemptId: t.attempt_id, workerId: t.worker_id } }
const result = { artifactDigest: 'b'.repeat(64), inputTokens: 0, outputTokens: 0, costMicrousd: 0, provider: 'deterministic', implementationVersion: 'fixture-v1' }

describe('durable preparation tasks on real Postgres', () => {
  it.each(['anon', 'authenticated', 'service_role'])('denies raw storage access to %s', async role => {
    const client = await connect(role)
    try {
      for (const table of ['tasks','task_plans','task_approvals','task_attempts','task_events']) {
        await expect(client.query(`SELECT * FROM public.agentic_${table}`)).rejects.toMatchObject({ code: '42501' })
        await expect(client.query(`DELETE FROM public.agentic_${table}`)).rejects.toMatchObject({ code: '42501' })
      }
      await expect(client.query('SELECT public.agentic_task_snapshot($1,$2)', [tenant, randomUUID()])).rejects.toMatchObject({ code: '42501' })
    } finally { await client.end() }
  })
  it.each(['anon','authenticated'])('denies user and worker RPCs to %s', async role => {
    const client = await connect(role)
    try {
      await expect(user(client, randomUUID(), { operation: 'read' })).rejects.toMatchObject({ code: '42501' })
      await expect(worker(client, randomUUID(), { operation: 'claim', workerId })).rejects.toMatchObject({ code: '42501' })
    } finally { await client.end() }
  })
  it('binds approval to a plan, denies self approval and unrelated readers', async () => service(async client => {
    const id = randomUUID()
    const t = TaskSnapshotSchema.parse(await user(client,id,{ operation:'create',expectedRevision:0,plan:plan() }))
    await expect(user(client,id,{ operation:'read' },outsider)).rejects.toMatchObject({ code:'42501' })
    await expect(user(client,id,{ operation:'read' },member)).rejects.toMatchObject({ code:'42501' })
    await expect(user(client,id,{ operation:'read' },owner,otherTenant)).rejects.toMatchObject({ code:'42501' })
    const approval = { operation:'approve',expectedRevision:1,planDigest:t.plan_digest,expiresAt:untilBefore(t.plan.expiresAt) }
    await expect(user(client,id,approval)).rejects.toMatchObject({ code:'42501' })
    await expect(user(client,id,{ ...approval,planDigest:'f'.repeat(64) },reviewer)).rejects.toThrow('Approval does not match')
    await user(client,id,approval,reviewer)
    await expect(user(client,id,approval,reviewer)).rejects.toThrow('revision conflict')
  }))
  it('keeps investor tasks private and requires principal approval', async () => service(async client => {
    const t = await ready(client,'prepare_investor_plan')
    await expect(user(client,t.task_id,{ operation:'read' },reviewer)).rejects.toMatchObject({ code:'42501' })
    expect((await worker(client,t.task_id,{ operation:'claim',workerId })).state).toBe('running')
  }))
  it('invalidates approval and worker ownership on plan revision', async () => service(async client => {
    const t = await ready(client)
    const running = await worker(client,t.task_id,{ operation:'claim',workerId })
    const revised = await user(client,t.task_id,{ operation:'revise',expectedRevision:running.revision,plan:{ ...t.plan,inputDigest:'c'.repeat(64) } })
    expect(revised.plan_digest).not.toBe(t.plan_digest)
    expect(revised.state).toBe('awaiting_approval')
    await expect(worker(client,t.task_id,{ operation:'result',...lease(running),result })).rejects.toThrow('authority unavailable')
    const rows = await admin.query('SELECT version FROM public.agentic_task_plans WHERE task_id=$1 ORDER BY version',[t.task_id])
    expect(rows.rows.map(r=>r.version)).toEqual([1,2])
  }))
  it('allows only one current lease across concurrent connections', async () => {
    const t = await service(client=>ready(client))
    const outcomes = await Promise.allSettled([1,2].map(()=>service(client=>worker(client,t.task_id,{ operation:'claim',workerId:randomUUID() }))))
    expect(outcomes.filter(r=>r.status==='fulfilled')).toHaveLength(1)
    expect(outcomes.filter(r=>r.status==='rejected')).toHaveLength(1)
  })
  it('recovers expired leases with stable attempt identity and fences stale results', async () => {
    const t = await service(client=>ready(client))
    const first = await service(client=>worker(client,t.task_id,{ operation:'claim',workerId }))
    // Controlled DB clock fixture: simulates elapsed wall time without a 60s test sleep.
    await admin.query("UPDATE public.agentic_tasks SET lease_until=clock_timestamp()-interval '1 second' WHERE task_id=$1",[t.task_id])
    const second = await service(client=>worker(client,t.task_id,{ operation:'claim',workerId:randomUUID() }))
    expect(second.attempt_id).toBe(first.attempt_id)
    expect(second.fence).toBeGreaterThan(first.fence)
    await service(async client=>{
      await expect(worker(client,t.task_id,{ operation:'result',...lease(first),result })).rejects.toThrow('Stale worker lease')
      const done = await worker(client,t.task_id,{ operation:'result',...lease(second),result })
      expect(done.state).toBe('result_ready')
      await expect(worker(client,t.task_id,{ operation:'result',...lease(second),result })).rejects.toThrow('Stale worker lease')
      await expect(worker(client,t.task_id,{ operation:'claim',workerId })).rejects.toThrow('not claimable')
    })
    const history = await admin.query('SELECT revision,kind FROM public.agentic_task_events WHERE task_id=$1 ORDER BY revision',[t.task_id])
    expect(history.rows.map(r=>r.kind)).toEqual(['create','approve','claim','claim','result'])
    expect(history.rows.map(r=>r.revision)).toEqual([1,2,3,4,5])
  })
  it.each(['revoke','cancel'])('%s fences an active worker', async operation=>service(async client=>{
    const t = await ready(client)
    const running = await worker(client,t.task_id,{ operation:'claim',workerId })
    await user(client,t.task_id,{ operation,expectedRevision:running.revision })
    await expect(worker(client,t.task_id,{ operation:'result',...lease(running),result })).rejects.toThrow('authority unavailable')
    await expect(worker(client,t.task_id,{ operation:'claim',workerId })).rejects.toThrow('authority unavailable')
  }))
  it('rejects expired approval and revoked reviewer before claiming', async ()=>service(async client=>{
    const expired = await ready(client)
    await admin.query("UPDATE public.agentic_task_approvals SET expires_at=clock_timestamp()-interval '1 second' WHERE task_id=$1",[expired.task_id])
    await expect(worker(client,expired.task_id,{ operation:'claim',workerId })).rejects.toThrow('authority unavailable')
    const revoked = await ready(client)
    await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1',[reviewer])
    try { await expect(worker(client,revoked.task_id,{ operation:'claim',workerId })).rejects.toThrow('authority unavailable') }
    finally { await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2)',[tenant,reviewer]) }
  }))
  it('rechecks principal membership on worker publication', async ()=>service(async client=>{
    const id=randomUUID()
    const t=await user(client,id,{ operation:'create',expectedRevision:0,plan:plan() },member)
    await user(client,id,{ operation:'approve',expectedRevision:1,planDigest:t.plan_digest,expiresAt:untilBefore(t.plan.expiresAt) },reviewer)
    const running=await worker(client,id,{ operation:'claim',workerId })
    await admin.query("UPDATE public.org_members SET status='revoked' WHERE wallet=$1",[member])
    try { await expect(worker(client,id,{ operation:'result',...lease(running),result })).rejects.toThrow('authority unavailable') }
    finally { await admin.query("UPDATE public.org_members SET status='active' WHERE wallet=$1",[member]) }
  }))
  it('rejects unsupported financial authority, wrong chain and unbounded expiry', async ()=>service(async client=>{
    for(const bad of [{ ...plan(),action:'send_transaction' },{ ...plan(),executable:true },{ ...plan(),chainId:999 },{ ...plan(),expiresAt:'2099-01-01T00:00:00Z' }]) {
      await expect(user(client,randomUUID(),{ operation:'create',expectedRevision:0,plan:bad })).rejects.toThrow()
    }
  }))
  it('failed attempt cannot be replayed; new plan is required', async ()=>service(async client=>{
    const t=await ready(client)
    const running=await worker(client,t.task_id,{ operation:'claim',workerId })
    expect((await worker(client,t.task_id,{ operation:'fail',...lease(running) })).state).toBe('failed')
    await expect(worker(client,t.task_id,{ operation:'claim',workerId })).rejects.toThrow('not claimable')
  }))
  it('revoked principal with retained reviewer access cannot revise', async ()=>service(async client=>{
    const id=randomUUID()
    const t=await user(client,id,{ operation:'create',expectedRevision:0,plan:plan() },member)
    await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2)',[tenant,member])
    await admin.query("UPDATE public.org_members SET status='revoked' WHERE wallet=$1",[member])
    try {
      expect((await user(client,id,{ operation:'read' },member)).task_id).toBe(id)
      await expect(user(client,id,{ operation:'revise',expectedRevision:t.revision,plan:plan() },member)).rejects.toMatchObject({ code:'42501' })
    } finally {
      await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1',[member])
      await admin.query("UPDATE public.org_members SET status='active' WHERE wallet=$1",[member])
    }
  }))
  it('requires a new plan after a running attempt is revoked', async ()=>service(async client=>{
    const t=await ready(client)
    const running=await worker(client,t.task_id,{ operation:'claim',workerId })
    const revoked=await user(client,t.task_id,{ operation:'revoke',expectedRevision:running.revision })
    await expect(user(client,t.task_id,{ operation:'approve',expectedRevision:revoked.revision,planDigest:t.plan_digest,expiresAt:untilBefore(t.plan.expiresAt) },reviewer)).rejects.toThrow('New plan required')
    const revised=await user(client,t.task_id,{ operation:'revise',expectedRevision:revoked.revision,plan:t.plan })
    await user(client,t.task_id,{ operation:'approve',expectedRevision:revised.revision,planDigest:revised.plan_digest,expiresAt:untilBefore(t.plan.expiresAt) },reviewer)
    expect((await worker(client,t.task_id,{ operation:'claim',workerId })).attempt_id).not.toBe(running.attempt_id)
  }))
  it('recovers a lost result acknowledgment through a new connection', async ()=>{
    const t=await service(client=>ready(client))
    const running=await service(client=>worker(client,t.task_id,{ operation:'claim',workerId }))
    await service(client=>worker(client,t.task_id,{ operation:'result',...lease(running),result }))
    const recovered=TaskSnapshotSchema.parse(await service(client=>worker(client,t.task_id,{ operation:'inspect',workerId:randomUUID() })))
    expect(recovered.result).toEqual(result)
    expect(recovered.attempt_id).toBe(running.attempt_id)
    expect(recovered.approvals).toHaveLength(1)
    expect(recovered.events.map(e=>e.kind)).toEqual(['create','approve','claim','result'])
  })
  it('checks reviewer revocation after a worker waits for its task lock', async ()=>{
    const t=await service(client=>ready(client))
    const blocker=await connect()
    const waiter=await connect('service_role')
    let pending: Promise<PromiseSettledResult<unknown>[]> | undefined
    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${tenant}:task:${t.task_id}`])
      const pid=(await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      pending=Promise.allSettled([worker(waiter,t.task_id,{ operation:'claim',workerId })])
      let waiting=false
      for(let i=0;i<100;i++) {
        waiting=(await admin.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted) AS waiting",[pid])).rows[0].waiting
        if(waiting) break
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      expect(waiting).toBe(true)
      await admin.query('DELETE FROM public.agentic_asset_reviewers WHERE wallet=$1',[reviewer])
      await blocker.query('COMMIT')
      expect(await pending).toMatchObject([{ status:'rejected',reason:{ message:'Task authority unavailable' } }])
    } finally {
      await blocker.query('ROLLBACK')
      await pending
      await blocker.end()
      await waiter.end()
      await admin.query('INSERT INTO public.agentic_asset_reviewers VALUES ($1,$2) ON CONFLICT DO NOTHING',[tenant,reviewer])
    }
  })
  it('extends only the fenced lease and never beyond approval expiry', async ()=>service(async client=>{
    const t=await ready(client)
    const running=await worker(client,t.task_id,{ operation:'claim',workerId })
    const updated=await worker(client,t.task_id,{ operation:'heartbeat',...lease(running) })
    expect(updated.fence).toBe(running.fence)
    expect(Date.parse(updated.lease_until)).toBeLessThanOrEqual(Date.parse(updated.approvals[0].expiresAt))
    await expect(worker(client,t.task_id,{ operation:'heartbeat',...lease(running),fence:running.fence+1 })).rejects.toThrow('Stale worker lease')
  }))
  it('new published asset versions invalidate an old investor plan', async ()=>service(async client=>{
    const t=await ready(client,'prepare_investor_plan')
    await assetRpc(admin,'create','gold',owner,2,tenant,draft('gold',2))
    await assetRpc(admin,'review','gold',reviewer,2)
    await assetRpc(admin,'publish','gold',reviewer,2)
    await expect(worker(client,t.task_id,{ operation:'claim',workerId })).rejects.toThrow('Asset version unavailable')
  }))
})


describe('T1 atomic dossier completion (real Postgres required)', () => {
  it('validates priced results and rejects arbitrary trace bodies', async () => {
    const live = { ...result, provider: 'anthropic', model: 'claude-opus-5-5', promptVersion: 'dossier-v1', costMicrousd: 123, cacheReadTokens: 5, cacheWriteTokens: 10 }
    const valid = async (r: unknown) => (await admin.query('SELECT public.agentic_dossier_result_valid($1) AS ok', [r])).rows[0].ok
    expect(await valid(live)).toBe(true)
    for (const invalid of [{ ...live, costMicrousd: -1 },{ ...live, prompt: 'private' },{ ...live, model: null },{ ...result, costMicrousd: 1 },{ ...live, cacheReadTokens: null }]) expect(await valid(invalid)).toBe(false)
  })
  it.each([8453,46630])('creates the next draft and task result atomically on chain %s', async chainId => {
    const assetId = `dossier-${chainId}`
    const base = draft(assetId); base.token = { ...base.token, chainId }
    await assetRpc(admin,'create',assetId,owner,1,tenant,base)
    const taskId = randomUUID()
    const created = await service(c => user(c,taskId,{ operation:'create',expectedRevision:0,plan:{ ...plan(),assetId,chainId } }))
    await service(c => user(c,taskId,{ operation:'approve',expectedRevision:created.revision,planDigest:created.plan_digest,expiresAt:untilBefore(created.plan.expiresAt) },reviewer))
    const running = await service(c => worker(c,taskId,{ operation:'claim',workerId }))
    const candidate = { ...base,version:2 }
    const complete = (payload: unknown, actor = owner) => service(c => c.query('SELECT public.agentic_dossier_complete($1,$2,$3,$4,$5) AS v',
      [tenant,taskId,actor,payload,{ operation:'result',...lease(running),result }]))
    await expect(complete(candidate,outsider)).rejects.toThrow('scope mismatch')
    await expect(complete({ ...candidate,token:{ ...base.token,chainId:chainId+1 } })).rejects.toThrow('scope mismatch')
    // Underlying repository failure rolls task transition back too.
    await expect(complete({ ...candidate,evidence:base.evidence.map(e => ({ ...e,review:{ reviewerId:reviewer,reviewedAt:new Date().toISOString() } })) })).rejects.toThrow()
    expect((await service(c => worker(c,taskId,{ operation:'inspect',workerId }))).state).toBe('running')
    expect((await complete(candidate)).rows[0].v.status).toBe('draft')
    expect((await service(c => worker(c,taskId,{ operation:'inspect',workerId }))).state).toBe('result_ready')
    await expect(complete(candidate)).rejects.toThrow()
  })
})

describe('T1.1 database guards (real Postgres required)', () => {
  it('stores null cost only with explicit unknown Anthropic pricing', async () => {
    const usage = { ...result, provider:'anthropic', model:'future-model', promptVersion:'dossier-v1', inputTokens:123, outputTokens:45, cacheReadTokens:0, cacheWriteTokens:0, costMicrousd:null, pricingStatus:'pricing_unknown' }
    const valid = async (r: unknown) => (await admin.query('SELECT public.agentic_dossier_result_valid($1) AS ok', [r])).rows[0].ok
    expect(await valid(usage)).toBe(true)
    expect(await valid({...usage,pricingStatus:undefined})).toBe(false)
    expect(await valid({...usage,costMicrousd:0})).toBe(false)
    expect(await valid({...usage,provider:'deterministic'})).toBe(false)
  })
  it('blocks review and direct publication of identity mismatches', async () => {
    const assetId='identity-blocked'
    const payload={...draft(assetId),issues:[{code:'token_identity_mismatch',blocking:true,detail:'decimals mismatch'}]}
    await service(c=>assetRpc(c,'create',assetId,owner,1,tenant,payload))
    await expect(service(c=>assetRpc(c,'review',assetId,reviewer))).rejects.toMatchObject({code:'23514'})
    await expect(admin.query("UPDATE public.agentic_asset_versions SET payload=jsonb_set(payload,'{status}','\"published\"') WHERE asset_id=$1",[assetId])).rejects.toMatchObject({code:'23514'})
    expect((await service(c=>assetRpc(c,'read',assetId))).status).toBe('draft')
  })
})
