import { it, expect } from 'vitest'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { startTestPostgres } from '../../../tests/agentic/postgres-support'
import { SupabaseOpsStore, type JournalRpc, MAX_EVENT_BYTES } from './supabase-store'
import { OpsStore, digest } from './store'
import { reconcile, acknowledge, project, type Condition } from '../supervisor/inbox'
import { measures } from '../supervisor/measures'
import { importJournal } from './import-journal'
import { runOnce } from '../supervisor/run'
import { registry } from '../supervisor/registry'

for (const engine of ['embedded', 'pglite'] as const) it(`${engine} Postgres: all agentic migrations, private append-only journal and local projection parity`, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'mw-ops-journal-pg-'))
  let stop: () => Promise<void>
  let client: {query: (sql: string, params?: unknown[]) => Promise<{rows: Record<string, any>[]} >; end: () => Promise<void>}
  if (engine === 'embedded') {
    const startup = await startTestPostgres(join(directory, 'pg'))
    if ('reason' in startup) { await rm(directory, {recursive: true, force: true}); context.skip(startup.reason); return }
    const connection = new pg.Client({host: '127.0.0.1', port: startup.port, user: 'postgres', password: 'postgres', database: 'postgres'})
    await connection.connect()
    client = connection
    stop = () => startup.server.stop()
  } else {
    // Only engine startup may skip. SQL/application failures below must fail the suite.
    try {
      const {PGlite} = await import('@electric-sql/pglite')
      const db = new PGlite()
      await db.waitReady
      client = {
        query: async (sql, params) => params ? db.query(sql, params) : (await db.exec(sql)).at(-1) as {rows: Record<string, any>[]},
        end: () => db.close(),
      }
      stop = async () => {}
    } catch (error) {
      await rm(directory, {recursive: true, force: true})
      context.skip(`PGlite unavailable: ${String(error)}`)
      return
    }
  }
  // Use the production store/RPC boundary against real SQL, not a second store implementation.
  const rpc: JournalRpc = async (name, args) => {
    const names: Record<string, string[]> = {
      agentic_ops_append: ['p_payload', 'p_digest'],
      agentic_ops_entries: ['p_latest_runs', 'p_since'],
      agentic_ops_lock: ['p_key', 'p_token', 'p_release'],
    }
    const keys = names[name]
    if (!keys) throw Error('unexpected_rpc')
    try {
      const {rows} = await client.query(`SELECT public.${name}(${keys.map((_, i) => `$${i + 1}`).join(',')}) AS value`, keys.map(k => args[k]))
      return {data: rows[0].value, error: null}
    } catch (error) { return {data: null, error: {message: (error as Error).message}} }
  }
  try {
    await client.query('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE public.orgs(id uuid PRIMARY KEY,owner_wallet text); CREATE TABLE public.org_members(org_id uuid,wallet text,status text,role text);')
    const migrations = (await readdir('supabase/migrations')).filter(f => /_agentic_.*\.sql$/.test(f)).sort()
    // Count-free: every later agentic migration must still apply cleanly in order.
    expect(migrations).toContain('20261214203006_agentic_ops_journal.sql')
    expect(migrations.length).toBeGreaterThanOrEqual(9)
    for (const file of migrations) await client.query(await readFile(join('supabase/migrations', file), 'utf8'))
    await client.query('SET ROLE service_role')
    const hosted = new SupabaseOpsStore(join(directory, 'hosted-cache'), rpc)
    const local = new OpsStore(join(directory, 'local'))
    const at = Date.now()
    const condition: Condition = {key: 'reserve', audience: 'engineer', recipient: 'engineer', type: 'escalation', title: 'Reserve unavailable', evidence: ['fixture']}
    for (const store of [local, hosted]) {
      await reconcile(store, 'base-engine:ops', [condition], at)
      const id = project(await store.entries())[0].id
      await acknowledge(store, id, at + 1)
      await reconcile(store, 'base-engine:ops', [], at + 2, false)
    }
    expect(await hosted.entries()).toEqual(await local.entries())
    expect(project(await hosted.entries())).toEqual(project(await local.entries()))
    expect(project(await hosted.entries())[0].state).toBe('acknowledged')
    const event = {kind: 'supervisor_skill', runId: 'run-1', entry: 'base-engine', skill: 'ops', finishedAt: at, decisions: 2, automatic: 1}
    await hosted.append(event); await hosted.append({...event}); await local.append(event)
    expect(await hosted.entries()).toEqual(await local.entries())
    expect(measures(await hosted.entries(), at)).toEqual(measures(await local.entries(), at))
    await expect(rpc('agentic_ops_append', {p_payload: {...event, decisions: 3}, p_digest: digest(event)})).resolves.toMatchObject({error: {message: 'agentic_digest_conflict'}})
    // Replay a real JSONL journal twice; existing events remain exactly once and in order.
    expect(await importJournal(join(local.root, 'cycles.jsonl'))).toMatchObject({dryRun: true})
    await importJournal(join(local.root, 'cycles.jsonl'), hosted)
    await importJournal(join(local.root, 'cycles.jsonl'), hosted)
    expect(await hosted.entries()).toEqual(await local.entries())

    const release = await hosted.lock('concurrency')
    const other = new SupabaseOpsStore('unused', rpc)
    await expect(other.lock('concurrency')).rejects.toThrow('cycle_locked')
    await expect(rpc('agentic_ops_lock', {p_key: 'concurrency', p_token: '00000000-0000-4000-8000-000000000000', p_release: true})).resolves.toMatchObject({error: {message: 'agentic_lock_token_mismatch'}})
    await release(); await release()
    await (await other.lock('concurrency'))()
    await expect(hosted.append({kind: 'oversize', data: 'x'.repeat(MAX_EVENT_BYTES)})).rejects.toThrow('size_limit')
    // Bypass client validation to prove the database independently enforces the cap.
    await expect(client.query('SELECT public.agentic_ops_append($1,$2)', [{kind: 'oversize', data: 'x'.repeat(MAX_EVENT_BYTES)}, 'f'.repeat(64)])).rejects.toMatchObject({code: '23514'})
    await expect(client.query('UPDATE public.agentic_ops_events SET digest=digest')).rejects.toMatchObject({code: '42501'})
    await expect(client.query('DELETE FROM public.agentic_ops_events')).rejects.toMatchObject({code: '42501'})
    await expect(client.query('TRUNCATE public.agentic_ops_events')).rejects.toMatchObject({code: '42501'})
    await client.query('RESET ROLE')
    await expect(client.query('UPDATE public.agentic_ops_events SET digest=digest')).rejects.toThrow('append-only')
    await expect(client.query('DELETE FROM public.agentic_ops_events')).rejects.toThrow('append-only')
    const table = (await client.query("SELECT relrowsecurity FROM pg_class WHERE oid='public.agentic_ops_events'::regclass")).rows[0]
    expect(table.relrowsecurity).toBe(true)
    for (const role of ['anon', 'authenticated']) {
      await client.query(`SET ROLE ${role}`)
      for (const sql of ['SELECT * FROM public.agentic_ops_events', 'DELETE FROM public.agentic_ops_events', 'SELECT public.agentic_ops_entries()', "SELECT public.agentic_ops_append('{\"kind\":\"forged\"}',repeat('a',64))", "SELECT public.agentic_ops_lock('key',gen_random_uuid())"])
        await expect(client.query(sql)).rejects.toMatchObject({code: '42501'})
      await client.query('RESET ROLE')
      // Defense in depth: even accidental SELECT/INSERT grants cannot bypass deny-all RLS.
      await client.query(`GRANT SELECT,INSERT ON public.agentic_ops_events TO ${role}`)
      await client.query(`SET ROLE ${role}`)
      expect((await client.query('SELECT * FROM public.agentic_ops_events')).rows).toEqual([])
      await expect(client.query("INSERT INTO public.agentic_ops_events(id,sequence,digest,payload) OVERRIDING SYSTEM VALUE VALUES(gen_random_uuid(),999999,repeat('e',64),'{\"kind\":\"forged\"}')")).rejects.toMatchObject({code: '42501'})
      await client.query('RESET ROLE')
      await client.query(`REVOKE ALL ON public.agentic_ops_events FROM ${role}`)
    }
    // Latest-N includes unfinished runs and latest state for other entries/skills.
    await client.query('SET ROLE service_role')
    await hosted.append({...event, runId: 'run-2', finishedAt: at + 3})
    await hosted.append({...event, runId: 'run-3', finishedAt: at + 4})
    const recent = await hosted.entries({latestRuns: 1})
    expect(recent.filter(e => e.kind === 'supervisor_skill').map(e => e.runId)).toEqual(['run-3'])
    expect(project(recent)).toEqual(project(await local.entries()))
    expect((await hosted.entries({since: new Date(at - 1000).toISOString()})).filter(e => e.kind === 'supervisor_skill')).toHaveLength(3)
    await reconcile(hosted, 'base-engine:ops', [], at + 5)
    expect(project(await hosted.entries())[0].state).toBe('cleared')
    // Older inbox/source records survive history bounds, including acknowledgements,
    // terminal states, and insertion order when different items are updated out of order.
    await client.query('RESET ROLE')
    const old = new OpsStore(join(directory, 'old'))
    const oldAt = at - 30 * 86400000
    await reconcile(old, 'old-entry:ops', [{...condition, key: 'a'}, {...condition, key: 'b'}], oldAt)
    await acknowledge(old, project(await old.entries())[0].id, oldAt + 1)
    for (const payload of await old.entries()) {
      await local.append(payload)
      await client.query('INSERT INTO public.agentic_ops_events(created_at,digest,payload) VALUES($1,$2,$3)',
        [new Date(oldAt).toISOString(), digest(payload), payload])
    }
    await client.query('SET ROLE service_role')
    // Compare the old scope only: the hosted main scope was deliberately cleared above.
    const oldProjection = (events: Record<string, unknown>[]) => project(events, at).filter(item => item.scope === 'old-entry')
    expect(oldProjection(await hosted.entries({since: new Date(at).toISOString()}))).toEqual(oldProjection(await old.entries()))
    expect((await hosted.entries({since: new Date(at).toISOString()})).filter(e => e.kind === 'inbox_source' && e.scope === 'old-entry:ops')).toHaveLength(1)
    // T53 delivery attempts survive beyond 14 days independently by item and notice kind.
    await client.query('RESET ROLE')
    const oldAlerts = [
      {kind: 'alert_delivery', itemId: 'alert-a', alertKind: 'new', status: 'delivered', attempts: 1},
      {kind: 'alert_delivery', itemId: 'alert-a', alertKind: 'cleared', status: 'failed', attempts: 2, retryable: true},
      {kind: 'alert_delivery', itemId: 'alert-b', alertKind: 'new', status: 'failed', attempts: 3, retryable: true},
    ]
    for (const payload of oldAlerts) await client.query(
      'INSERT INTO public.agentic_ops_events(created_at,digest,payload) VALUES($1,$2,$3)',
      [new Date(oldAt).toISOString(), digest(payload), payload])
    await client.query('SET ROLE service_role')
    for (const options of [{latestRuns: 1}, {since: new Date(at).toISOString()}])
      expect((await hosted.entries(options)).filter(e => e.kind === 'alert_delivery')).toEqual(oldAlerts)
    // Exercise the actual supervisor on the hosted boundary, then prove cadence survives
    // a fresh store instance without consulting a local journal.
    const entry = {...registry[0], skills: [{name: 'monitor' as const, cadenceSecs: 60}]}
    const run = await runOnce([entry], {}, {store: hosted, now: () => at + 6,
      runner: async () => ({conditions: [], complete: true, decisions: 1, automatic: 1, evidence: {fixture: true}})})
    expect(run.runs).toMatchObject([{entry: entry.id, skill: 'monitor', status: 'ok'}])
    expect((await hosted.entries()).find(e => e.kind === 'supervisor_run' && e.id === run.id)).toEqual(run)
    const next = await runOnce([entry], {}, {store: other, now: () => at + 7,
      runner: async () => { throw Error('cadence_should_prevent_runner') }})
    expect(next.runs).toMatchObject([{entry: entry.id, skill: 'monitor', status: 'not_due'}])
    // Limits fail closed rather than losing a projection key or returning a partial window.
    await client.query('RESET ROLE')
    await client.query("INSERT INTO public.agentic_ops_events(digest,payload) SELECT lpad(to_hex(n),64,'0'),jsonb_build_object('kind','inbox_source','scope','scope-' || n,'conditions','[]'::jsonb) FROM generate_series(1,5001) n")
    await client.query('SET ROLE service_role')
    await expect(hosted.entries()).rejects.toThrow('agentic_read_window_exceeded')
  } finally {
    await client.end(); await stop(); await rm(directory, {recursive: true, force: true})
  }
}, 60000)
