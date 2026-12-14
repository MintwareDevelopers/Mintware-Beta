import { expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { check, checkKey, type StoredFinding } from './checks'
import { snapshot } from '../../../evals/agentic/monitor/fixtures'
export async function databaseCases(query: (sql: string, params?: unknown[]) => Promise<unknown>) {
  await query('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE public.orgs(id uuid PRIMARY KEY,owner_wallet text); CREATE TABLE public.org_members(org_id uuid,wallet text,status text);')
  for (const f of ['20261209211232_agentic_asset_storage.sql', '20261210131632_agentic_tasks_approvals.sql', '20261211160000_agentic_monitor.sql']) await query(await readFile(`supabase/migrations/${f}`, 'utf8'))
  const tenant = '00000000-0000-4000-8000-000000000001', other = '00000000-0000-4000-8000-000000000002'
  const issuer = `0x${'a'.repeat(40)}`, reviewer = `0x${'b'.repeat(40)}`, operator = `0x${'c'.repeat(40)}`
  await query('INSERT INTO public.orgs VALUES($1,$2),($3,$4)', [tenant, issuer, other, reviewer])
  await query('INSERT INTO public.agentic_asset_reviewers VALUES($1,$2)', [tenant, reviewer])
  await query('INSERT INTO public.agentic_monitor_operators VALUES($1,$2)', [tenant, operator])
  const rows = async (sql: string, params?: unknown[]) => ((await query(sql, params) as { rows: { value: unknown }[] }).rows[0].value) as StoredFinding[]
  const s = snapshot('market_state', { paused: true, activated: true, changes: [] })
  let block = 1
  const run = (findings = check(s), checked = [checkKey(s)]) => ({ ...s, blockNumber: String(block++), observedAt: s.observedAt + block, checked, snapshots: checked.includes(checkKey(s)) ? [s] : [], findings: findings.map(f => ({ ...f, blockNumber: String(block - 1), observedAt: s.observedAt + block })) })
  const write = (data: unknown) => rows('SELECT public.agentic_monitor_worker($1,$2,$3) AS value', [tenant, s.chainId, data])
  const ack = (actor: string, id: string, note = 'Investigating', t = tenant) => rows("SELECT public.agentic_monitor_access($1,$2,$3,$4)->'findings' AS value", [t, actor, id, note])
  await query('SET ROLE service_role')
  const first = await write(run()), repeated = await write(run())
  expect(first).toHaveLength(1); expect(repeated).toHaveLength(1)
  expect(repeated[0].id).toBe(first[0].id); expect(repeated[0].lastSeen).toBeGreaterThan(first[0].lastSeen)
  await expect(ack(issuer, first[0].id)).rejects.toThrow()
  await expect(ack(reviewer, first[0].id)).rejects.toThrow()
  await expect(ack(operator, first[0].id, '')).rejects.toThrow()
  await expect(ack(reviewer, first[0].id, 'Cross tenant', other)).rejects.toThrow()
  expect((await ack(operator, first[0].id))[0].status).toBe('acknowledged')
  expect((await write(run()))[0].status).toBe('acknowledged')
  expect((await write(run([], [])))[0].status).toBe('acknowledged') // failed/unrun check cannot resolve
  const previous = await query("SELECT public.agentic_monitor_worker($1,$2)->'previous'->'snapshots' AS value", [tenant, s.chainId]) as { rows: { value: unknown[] }[] }
  expect(previous.rows[0].value).toEqual([s]) // last successful snapshot survives the failed run
  const resolved = await write(run([])); expect(resolved[0].status).toBe('resolved'); expect(resolved[0].lastCriticalAt).toBeGreaterThan(0)
  const reopened = await write(run()); expect(reopened).toHaveLength(2)
  const active = reopened.find(f => f.status === 'open')!
  expect(active.previousId).toBe(first[0].id)
  const stale = run(); await write(stale); await expect(write(stale)).rejects.toThrow('out-of-order')
  await query('RESET ROLE'); await query('DELETE FROM public.agentic_monitor_operators WHERE tenant_id=$1', [tenant]); await query('SET ROLE service_role')
  await expect(ack(operator, active.id)).rejects.toThrow()
  const docs = check(snapshot('documents', { changed: ['terms'] }))
  const withDocs = await write(run(docs, [checkKey(docs[0])]))
  const document = withDocs.find(f => f.kind === 'documents')!
  await expect(ack(issuer, document.id)).rejects.toThrow()
  expect((await ack(reviewer, document.id)).find(f => f.id === document.id)?.status).toBe('acknowledged')
  const token = check(snapshot('token_identity', { changes: [], supplyChanged: true, documentedSupply: false }))
  const tokens = await write(run(token, [checkKey(token[0])]))
  expect((await ack(issuer, tokens.find(f => f.kind === 'token_identity')!.id)).some(f => f.kind === 'token_identity' && f.status === 'acknowledged')).toBe(true)
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await query('RESET ROLE'); await query(`SET ROLE ${role}`)
    for (const table of ['runs', 'findings', 'events', 'operators']) {
      await expect(query(`SELECT * FROM public.agentic_monitor_${table}`)).rejects.toThrow()
      await expect(query(`DELETE FROM public.agentic_monitor_${table}`)).rejects.toThrow()
    }
    if (role !== 'service_role') { await expect(write(run())).rejects.toThrow(); await expect(ack(reviewer, document.id)).rejects.toThrow() }
    await expect(query('SELECT public.agentic_monitor_rows($1)', [tenant])).rejects.toThrow()
  }
  await query('RESET ROLE')
  const events = await query('SELECT * FROM public.agentic_monitor_events') as { rows: unknown[] }
  expect(events.rows.length).toBeGreaterThan(8)
}
