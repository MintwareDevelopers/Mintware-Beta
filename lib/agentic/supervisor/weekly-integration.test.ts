import { expect, it } from 'vitest'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { OpsStore } from '../ops/store'
import { createAgenticServer } from '../mcp/server'
import { project } from './inbox'
import { registry } from './registry'
import { runOnce } from './run'
import { postWeeklyMeasures, weeklyProcess } from './weekly-delivery'
import { weekBounds, getWeeklyMeasures, weeklyMeasures, weeklyMarkdown } from './weekly'

const week = '2026-W50', start = weekBounds(week).start, end = weekBounds(week).end
const entry = registry[0]
const cycle = (at: number, routes: string[], idle = '5000', reasons: string[] = routes.map(r => r === 'escalate' ? 'paused' : 'within_policy')) => ({
  kind: 'supervisor_skill', entry: entry.id, skill: 'ops', status: 'ok', finishedAt: at,
  decisions: routes.length, automatic: routes.filter(r => r === 'auto').length,
  modelUsage: {calls: 0, costUsd: 0}, idleShareBps: idle,
  evidence: {decisions: routes.map((routing, i) => ({routing, reason: reasons[i]}))},
})
async function temporary(run: (store: OpsStore) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'weekly-'))
  try { await run(new OpsStore(root)) } finally { await rm(root, {recursive: true, force: true}) }
}
it('CLI and MCP return the same read-only report without creating a missing state directory', async () => temporary(async store => {
  const missing = join(store.root, 'missing')
  expect((await getWeeklyMeasures(week, missing)).metrics['automatic.all.total'].current.value).toBeNull()
  expect(await readdir(store.root)).toEqual([])
  await store.append(cycle(start, ['auto']))
  const before = await readFile(join(store.root, 'cycles.jsonl'), 'utf8')
  const expected = await getWeeklyMeasures(week, store.root)
  const {stdout} = await promisify(execFile)(process.execPath, ['scripts/agentic-measures.mjs', '--week', week, '--state-dir', store.root])
  expect(JSON.parse(stdout)).toEqual(expected)
  const server = createAgenticServer({label: 'fixture', assets: [], admissions: [], chains: []}, {
    weekly: week => getWeeklyMeasures(week, store.root), options: async () => {throw Error('unused')}, findings: async () => [], close: async () => {},
  })
  const client = new Client({name: 'weekly-test', version: '1'}), [a, b] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(a); await client.connect(b)
    expect((await client.callTool({name: 'get_weekly_measures', arguments: {week}})).structuredContent).toEqual(expected)
    expect((await client.listTools()).tools.find(t => t.name === 'get_weekly_measures')?.annotations?.readOnlyHint).toBe(true)
    expect((await client.callTool({name: 'get_weekly_measures', arguments: {week: '2025-W53'}})).structuredContent).toMatchObject({ok: false})
    expect(await readFile(join(store.root, 'cycles.jsonl'), 'utf8')).toBe(before)
  } finally { await client.close(); await server.close() }
}), 10000)
it('posts only after closure, delivers once and keeps the report out of its own measures', async () => temporary(async store => {
  await store.append(cycle(start, ['auto']))
  const worker = async (week: string) => getWeeklyMeasures(week, store.root)
  await postWeeklyMeasures(store, [entry], end - 1, worker)
  expect((await store.entries()).filter(e => e.kind === 'weekly_measures')).toHaveLength(0)
  const expected = await getWeeklyMeasures(week, store.root)
  await postWeeklyMeasures(store, [entry], end, worker)
  await postWeeklyMeasures(store, [entry], end + 1, worker)
  const events = await store.entries()
  expect(events.filter(e => e.kind === 'weekly_measures')).toHaveLength(1)
  expect(project(events).filter(i => i.scope === 'weekly-measures')).toEqual([expect.objectContaining({audience: 'operations', type: 'notice'})])
  expect(await getWeeklyMeasures(week, store.root)).toEqual(expected)
}))
it.each(['hang', 'fail'] as const)('%s weekly worker leaves urgent timing intact and retries after backoff', async mode => temporary(async store => {
  await store.append(cycle(start, ['auto']))
  let time = end, calls = 0
  const runner = async () => {time += 10; return {decisions: 1, automatic: 1, conditions: [], complete: true, evidence: {}}}
  const worker = async () => {
    calls++
    expect((await store.entries()).filter(e => e.kind === 'supervisor_skill').at(-1)).toMatchObject({skill: 'ops', durationMs: 10, status: 'ok'})
    if (mode === 'fail') throw Error('fixture_weekly_failure')
    return new Promise<never>(() => {})
  }
  const entries = [{...entry, skills: [{name: 'ops' as const, cadenceSecs: 1}]}]
  const deps = {store, runner, now: () => time, weeklyWorker: worker, weeklyBudgetMs: 20}
  await runOnce(entries, {}, deps)
  await runOnce(entries, {}, deps)
  expect(calls).toBe(1)
  expect((await store.entries()).find(e => e.kind === 'weekly_measures')).toMatchObject({status: 'error'})
  time += 60000
  await runOnce(entries, {}, {...deps, weeklyWorker: async week => getWeeklyMeasures(week, store.root)})
  expect((await store.entries()).filter(e => e.kind === 'weekly_measures').at(-1)).toMatchObject({status: 'ok'})
}))
it('kills a hanging weekly process before releasing its budget', async () => temporary(async store => {
  const file = join(store.root, 'pid')
  const code = `require('node:fs').writeFileSync(${JSON.stringify(file)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},100)`
  await expect(weeklyProcess(['-e', code], 500)).rejects.toThrow('weekly_measures_timeout')
  const pid = Number(await readFile(file, 'utf8'))
  expect(() => process.kill(pid, 0)).toThrow()
}))
it('an independent weekly lock does not block urgent skill execution', async () => temporary(async store => {
  await store.append(cycle(start, ['auto']))
  const release = await store.lock('weekly-measures')
  let urgent = 0
  try {
    await runOnce([{...entry, skills: [{name: 'ops', cadenceSecs: 1}]}], {}, {
      store, now: () => end,
      runner: async () => {urgent++; return {decisions: 1, automatic: 1, conditions: [], complete: true, evidence: {}}},
      weeklyWorker: async () => {throw Error('locked worker must not run')},
    })
    expect(urgent).toBe(1)
    expect((await store.entries()).filter(e => e.kind === 'weekly_measures')).toHaveLength(0)
  } finally { await release() }
}))
it('a late injected worker cannot publish after timeout', async () => temporary(async store => {
  await store.append(cycle(start, ['auto']))
  let finish!: (report: Awaited<ReturnType<typeof getWeeklyMeasures>>) => void
  const worker = () => new Promise<Awaited<ReturnType<typeof getWeeklyMeasures>>>(resolve => {finish = resolve})
  await postWeeklyMeasures(store, [entry], end, worker, 10)
  const before = await store.entries()
  finish(await getWeeklyMeasures(week, store.root))
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(await store.entries()).toEqual(before)
  expect(before.filter(e => e.kind === 'weekly_measures')).toEqual([expect.objectContaining({status: 'error', error: 'Error: weekly_measures_timeout'})])
}))

it.each(['ok', 'error'])('records explicit zero usage for every rules-only skill on %s', async status => temporary(async store => {
  await runOnce(registry, {}, {store, now: () => start,
    runner: async () => {
      if (status === 'error') throw Error('fixture_failure')
      return {decisions: 1, automatic: 1, conditions: [], complete: true, evidence: {}}
    },
  })
  const journal = await store.entries()
  const records = journal.filter(e => e.kind === 'supervisor_skill')
  expect(records).toHaveLength(registry.reduce((n, entry) => n + entry.skills.length, 0))
  for (const record of records) expect(record).toMatchObject({status, modelUsage: {calls: 0, costUsd: 0}})
  expect(weeklyMarkdown(weeklyMeasures(journal, week))).toContain('- Model cost: $0.00 / 0 calls')
}))

it('renders the optional live journal within 160 columns without modifying it', async context => {
  const path = 'tmp/t20-verified-live/cycles.jsonl'
  let before: string
  try { before = await readFile(path, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    context.skip('local live journal not present')
    return
  }
  const report = await getWeeklyMeasures('2026-W50', 'tmp/t20-verified-live')
  const markdown = weeklyMarkdown(report)
  expect(Math.max(...markdown.split('\n').map(line => line.length))).toBeLessThanOrEqual(160)
  expect(markdown).toContain('- Automatic: 50.0%')
  expect(await readFile(path, 'utf8')).toBe(before)
})
