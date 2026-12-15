import { it, expect } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { digest } from './ops/store'

it('SQL projection: service-only, fresh/stale/issues, appraisal age, isolation and missing table', async () => {
  const db = new PGlite()
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
    for (const name of ['20261214203006_agentic_ops_journal.sql', '20261214204959_agentic_public_status.sql', '20261215220000_agentic_public_status_visitor_view.sql'])
      await db.exec(await readFile(`supabase/migrations/${name}`, 'utf8'))
    const engine = `0x${'a'.repeat(40)}`
    const rwa = `0x${'b'.repeat(40)}`
    const now = Date.now()
    let sequence = 0
    const append = async (payload: Record<string, unknown>) => {
      const event = {...payload, fixtureSequence: sequence++}
      await db.query('SELECT public.agentic_ops_append($1,$2)', [event, digest(event)])
    }
    const read = async () => (await db.query<Record<string, any>>('SELECT * FROM public.agentic_public_status()')).rows
    const event = {kind: 'supervisor_skill', engine, chainId: 84532, publicObservation: true,
      entry: 'base-engine', skill: 'ops', finishedAt: now-360000, status: 'ok', complete: true,
      conditions: [], evidence: {snapshot: {spotQuote: '100', markQuote: '100', bandBps: 100}}}
    for (const role of ['anon','authenticated']) {
      await db.exec(`SET ROLE ${role}`)
      await expect(read()).rejects.toMatchObject({code: '42501'})
      await db.exec('RESET ROLE')
    }
    await db.exec('SET ROLE service_role')
    expect(await read()).toEqual([])
    await append(event)
    const first = (await read())[0]
    expect(first).toMatchObject({engine, chain_id: 84532, status: 'price_within_limits', issue_code: null, open_escalations: 0, appraisal_age_secs: null})
    expect(new Date(first.checked_at).getTime()).toBe(event.finishedAt)
    expect(Object.keys(first).sort()).toEqual(['engine','chain_id','checked_at','status','issue_code','open_escalations','appraisal_age_secs'].sort())
    // Neither local-fork results nor pre-T49 unbound records can freshen public observations.
    await append({...event, finishedAt: now, publicObservation: false, status: 'error'})
    await append({...event, engine: undefined, publicObservation: undefined, status: 'error'})
    expect((await read())[0]).toMatchObject({status: 'price_within_limits'})
    // Acknowledged escalations remain unresolved; arbitrary private text never leaves SQL.
    const item = {id: 'issue-1', scope: 'base-engine', type: 'escalation', state: 'acknowledged',
      title: 'PRIVATE operator reason', recipient: `0x${'c'.repeat(40)}`, audience: 'owner_signer'}
    await append({kind: 'inbox', item})
    expect((await read())[0]).toMatchObject({status: 'issue', issue_code: 'review_pending', open_escalations: 1})
    expect(JSON.stringify(await read())).not.toMatch(/PRIVATE|owner_signer|recipient|payload|title/)
    await append({kind: 'inbox', item: {...item, state: 'cleared'}})
    expect((await read())[0]).toMatchObject({status: 'price_within_limits', open_escalations: 0})
    // Routine prepared actions and unfinished history scans are not visitor-facing issues.
    const prepared = {id: 'task-1', scope: 'base-engine', key: 'task:1', type: 'prepared', state: 'open'}
    await append({kind: 'inbox', item: prepared})
    await append({...event, skill: 'servicing', finishedAt: now, status: 'progress', complete: false})
    expect((await read())[0]).toMatchObject({status: 'price_within_limits', issue_code: null, open_escalations: 0})
    // A thin pool is stated as a limit; a real escalation alongside it still wins.
    const depth = {id: 'depth-1', scope: 'base-engine', key: 'rebalance_swap_exceeds_slippage', type: 'escalation', state: 'open'}
    await append({kind: 'inbox', item: depth})
    await append({...event, finishedAt: now, conditions: [{type: 'escalation', key: depth.key}]})
    expect((await read())[0]).toMatchObject({status: 'price_within_limits', issue_code: 'depth_limited', open_escalations: 0})
    await append({kind: 'inbox', item: {...item, state: 'open'}})
    expect((await read())[0]).toMatchObject({status: 'issue', issue_code: 'review_pending', open_escalations: 1})
    await append({kind: 'inbox', item: {...item, state: 'cleared'}})
    await append({kind: 'inbox', item: {...depth, state: 'cleared'}})
    await append({...event, finishedAt: now, skill: 'ops'})
    // A new error without evidence wins over an old successful snapshot.
    await append({...event, finishedAt: now, status: 'error', complete: undefined, evidence: undefined, error: 'PRIVATE'})
    expect((await read())[0]).toMatchObject({status: 'issue', issue_code: 'price_check_paused'})
    await append({...event, finishedAt: now, conditions: [{type: 'escalation', key: 'pool_mark_deviation', title: 'PRIVATE'}]})
    expect((await read())[0]).toMatchObject({status: 'issue', issue_code: 'price_check_paused'})
    // Background servicing cannot revive stale price checks.
    await append({...event, finishedAt: now-27*3600000})
    await append({...event, skill: 'servicing', finishedAt: now})
    expect((await read())[0].status).toBe('paused')
    await append({...event, finishedAt: now})
    await append({...event, skill: 'monitor', finishedAt: now-27*3600000})
    expect((await read())[0].status).toBe('paused')
    await append({...event, skill: 'monitor', finishedAt: now})
    expect((await read())[0].status).toBe('price_within_limits')
    await append({...event, engine: rwa, entry: 'rwa-engine', skill: 'appraisal', finishedAt: now,
      evidence: {snapshot: {observedAt: Math.floor(now/1000)-172800}}})
    expect((await read()).find(r => r.engine===rwa)).toMatchObject({status: 'ok', appraisal_age_secs: expect.any(Number)})
    expect((await read()).find(r => r.engine===rwa)!.appraisal_age_secs).toBeGreaterThanOrEqual(172800)
    await append({...event, engine: rwa, entry: 'rwa-engine', skill: 'appraisal', finishedAt: now,
      conditions: [{type: 'ask', key: 'stale_appraisal', title: 'PRIVATE'}]})
    expect((await read()).find(r => r.engine===rwa)).toMatchObject({status: 'issue', issue_code: 'appraisal_refresh'})
    await append({...event, finishedAt: 'bad timestamp'})
    expect((await read()).find(r => r.engine===engine)!.status).toBe('paused')
    await db.exec('RESET ROLE')
    const acl = await db.query<{prosecdef: boolean; proconfig: string[]}>('SELECT prosecdef,proconfig FROM pg_proc WHERE proname=$1', ['agentic_public_status'])
    expect(acl.rows[0].prosecdef).toBe(true)
    expect(acl.rows[0].proconfig).toContain('search_path=""')
    await db.exec('ALTER TABLE public.agentic_ops_events RENAME TO unavailable_journal; SET ROLE service_role;')
    await expect(read()).rejects.toMatchObject({code: '42P01'})
  } finally { await db.close() }
}, 30000)
