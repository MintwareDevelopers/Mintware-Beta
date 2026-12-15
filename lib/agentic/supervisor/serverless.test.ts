import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import ts from 'typescript'
import { serverlessRun } from './serverless'
import { runOnce } from './run'
import { registry, type Entry } from './registry'
import { OpsStore } from '../ops/store'
import { currentExecution, deadlineClient, inProcessBudget } from './budget'
import { hostedScanCache } from './servicing-in-process'
import { scanEvents } from '../servicing/scan'
import type { PublicClient } from 'viem'
import type { Result } from './adapters'

const env = {AGENTIC_RUNNER_ENABLED: 'true', AGENTIC_STORE: 'supabase'}
const result: Result = {conditions: [], complete: true, decisions: 1, automatic: 1, evidence: {}}
const roots: string[] = []
async function store() { const root = await mkdtemp(join(tmpdir(), 't50-test-')); roots.push(root); return new OpsStore(root) }
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, {recursive: true, force: true}) })

it.each([{...env, AGENTIC_RUNNER_ENABLED: undefined}, {...env, AGENTIC_RUNNER_ENABLED: 'TRUE'}, {...env, AGENTIC_STORE: 'local'}])('gates before creating a store or starting a runner: %j', async input => {
  const create = vi.fn(), run = vi.fn()
  expect(await serverlessRun(input, {store: create, run})).toMatchObject({ran: false})
  expect(create).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled()
})

it('holds the whole-run store lock until summary is read; a second invocation does no work', async () => {
  const journal = await store()
  let started!: () => void, finish!: () => void
  const ready = new Promise<void>(r => {started = r}), pending = new Promise<void>(r => {finish = r})
  const run = vi.fn(async () => {started(); await pending; return {kind: 'supervisor_run', id: randomUUID(), startedAt: 0, finishedAt: 1, runs: []}})
  const first = serverlessRun(env, {store: () => journal, run})
  await ready
  expect(await serverlessRun(env, {store: () => journal, run})).toEqual({ran: false, reason: 'locked'})
  finish(); expect(await first).toMatchObject({ran: true}); expect(run).toHaveBeenCalledTimes(1)
  const release = await journal.lock('supervisor-run'); await release()
})

it('records skipped skills and complete:false below 60 seconds, then runs them next invocation', async () => {
  const journal = await store()
  const entries: Entry[] = [{...registry[0], skills: [{name: 'ops', cadenceSecs: 86400}, {name: 'monitor', cadenceSecs: 86400}]}]
  let time = 0
  const runner = vi.fn(async () => {time = 210001; return result})
  const run = await runOnce(entries, {runtime: 'serverless'}, {store: journal, runner, now: () => time})
  expect(runner).toHaveBeenCalledTimes(1)
  expect(run).toMatchObject({complete: false, skipped: [{entry: entries[0].id, skill: 'monitor'}, {entry: 'supervisor', skill: 'weekly-measures'}]})
  expect((await journal.entries()).at(-1)).toEqual(run)
  runner.mockImplementation(async () => result)
  await runOnce(entries, {runtime: 'serverless'}, {store: journal, runner, now: () => time + 900000})
  expect(runner.mock.calls).toHaveLength(2)
})

it('cancels RPC work, persists only completed chunks, and resumes on a fresh invocation', async () => {
  const journal = await store(), entry = registry[0]
  const ranges: bigint[] = []
  let slow = true
  const client = {
    getBlock: async () => ({hash: 'canonical'}),
    getContractEvents: async ({fromBlock}: {fromBlock: bigint}) => {
      ranges.push(fromBlock)
      if (slow && fromBlock === 2000n) {
        const signal = currentExecution()!.signal
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(Error('private RPC url')), {once: true}))
      }
      return []
    },
  } as unknown as PublicClient
  await expect(inProcessBudget(() => scanEvents(deadlineClient(client), entry, 0n, 4000n, undefined, hostedScanCache(journal, entry.id)), 40, 'servicing_timeout')).rejects.toThrow('servicing_timeout')
  expect((await journal.entries()).map(e => (e.checkpoint as {through: string}).through)).toEqual(['1999'])
  slow = false; ranges.length = 0
  expect(await inProcessBudget(() => scanEvents(deadlineClient(client), entry, 0n, 4000n, undefined, hostedScanCache(journal, entry.id)), 1000, 'servicing_timeout')).toEqual([])
  expect(ranges).toEqual([2000n, 4000n])
})

it('never publishes a late servicing result; progress retries on the next cadence', async () => {
  const journal = await store()
  const entries: Entry[] = [{...registry[0], skills: [{name: 'servicing', cadenceSecs: 604800}]}]
  const runner = vi.fn(async () => {await new Promise(r => setTimeout(r, 20)); return result})
  await runOnce(entries, {runtime: 'serverless'}, {store: journal, runner, servicingBudgetMs: 5, now: () => 0})
  expect((await journal.entries()).find(e => e.kind === 'supervisor_skill')).toMatchObject({status: 'progress', complete: false, decisions: 0})
  runner.mockImplementation(async () => result)
  await runOnce(entries, {runtime: 'serverless'}, {store: journal, runner, now: () => 600001})
  expect(runner).toHaveBeenCalledTimes(2)
  expect((await journal.entries()).filter(e => e.kind === 'supervisor_skill').at(-1)).toMatchObject({status: 'ok', complete: true})
})

it('summary contains only the T47 allowlist, never raw fields', async () => {
  const journal = await store()
  await journal.append({kind: 'inbox', item: {id: 'secret', scope: registry[0].id, audience: 'issuer', type: 'ask', state: 'open', title: 'SECRET', recipient: 'SECRET'}})
  const run = vi.fn(async () => ({kind: 'supervisor_run', id: randomUUID(), startedAt: 0, finishedAt: 1, runs: [{entry: registry[0].id, status: 'error', error: 'SECRET'}]}))
  const output = await serverlessRun(env, {store: () => journal, run})
  expect(output.ran).toBe(true)
  if (output.ran) {
    expect(output.line).not.toContain('SECRET')
    expect(Object.keys(JSON.parse(output.line))).toEqual(['runId', 'open', 'entries'])
    expect(output.line.split('\n')).toHaveLength(1)
  }
})

it('route lazily loads a runtime import graph that contains no process-spawning module', async () => {
  const visited = new Set<string>()
  async function walk(file: string) {
    if (visited.has(file)) return
    visited.add(file)
    const source = await readFile(file, 'utf8')
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    for (const node of ast.statements) {
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue
      if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && node.isTypeOnly) continue
      const spec = node.moduleSpecifier.text
      expect(spec, file).not.toMatch(/^(node:)?(child_process|cluster)$/)
      if (!spec.startsWith('.') && !spec.startsWith('@/')) continue
      const base = spec.startsWith('@/') ? resolve(spec.slice(2)) : resolve(dirname(file), spec)
      if (base.endsWith('.json')) continue
      for (const candidate of [base + '.ts', base + '.tsx', join(base, 'index.ts')]) {
        try { await readFile(candidate); await walk(candidate); break } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      }
    }
  }
  // The route lazy-loads the supervisor inside the handler (build memory); walk what it loads at run time.
  const route = await readFile(resolve('app/api/(rewards)/cron/agentic-supervisor/route.ts'), 'utf8')
  expect(route).not.toMatch(/^import [^\n]*@\/lib\/agentic/m)
  expect(route).toContain("await import('@/lib/agentic/supervisor/serverless')")
  await walk(resolve('lib/agentic/supervisor/serverless.ts'))
  expect(visited.size).toBeGreaterThan(40)
  expect([...visited].some(f => f.endsWith('/adapters.ts'))).toBe(true)
})

it('aborts the actual viem HTTP transport at the skill deadline', async () => {
  const { rpcClient } = await import('../ops/state')
  let aborted = false
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init!.signal!.addEventListener('abort', () => {aborted = true; reject(new DOMException('Aborted', 'AbortError'))}, {once: true})
  }))
  vi.stubGlobal('fetch', fetch)
  try {
    await expect(inProcessBudget(() => rpcClient('https://offline.invalid').getBlockNumber(), 30, 'servicing_timeout')).rejects.toThrow('servicing_timeout')
    expect(aborted).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {vi.unstubAllGlobals()}
})

it('weekly in-process expiry delivers no partial report and releases its lock', async () => {
  const { postWeeklyMeasures } = await import('./weekly-delivery')
  const { weekBounds } = await import('./weekly')
  const journal = await store(), now = weekBounds('2026-W50').end
  await journal.append({kind: 'supervisor_skill', entry: registry[0].id, skill: 'ops', finishedAt: now - 1000, status: 'ok', decisions: 1, automatic: 1})
  const read = journal.entries.bind(journal)
  vi.spyOn(journal, 'entries').mockImplementation(async () => {
    if (currentExecution()) await new Promise(r => setTimeout(r, 20))
    return read()
  })
  await postWeeklyMeasures(journal, registry, now, undefined, 5, 'serverless')
  expect((await read()).filter(e => e.kind === 'weekly_measures')).toMatchObject([{status: 'error'}])
  expect((await read()).some(e => e.kind === 'inbox_source' && e.scope === 'weekly-measures:report')).toBe(false)
  const release = await journal.lock('weekly-measures'); await release()
  await postWeeklyMeasures(journal, registry, now + 60001, undefined, 1000, 'serverless')
  expect((await read()).filter(e => e.kind === 'weekly_measures').at(-1)).toMatchObject({status: 'ok'})
})

it('resets hosted chunks on reorg instead of joining old events to new coverage', async () => {
  const journal = await store(), entry = registry[0]
  let hash = 'old'
  const client = {
    getBlock: async () => ({hash}),
    getContractEvents: async ({fromBlock}: {fromBlock: bigint}) => [{eventName: 'Paused', args: {}, removed: false, blockNumber: fromBlock, blockHash: hash, transactionHash: hash, logIndex: 0}],
  } as unknown as PublicClient
  await scanEvents(client, entry, 0n, 1000n, undefined, hostedScanCache(journal, entry.id))
  hash = 'new'
  const current = await scanEvents(client, entry, 0n, 4000n, undefined, hostedScanCache(journal, entry.id))
  const resumed = await scanEvents(client, entry, 0n, 4000n, undefined, hostedScanCache(journal, entry.id))
  expect(resumed).toEqual(current)
  expect(resumed.every(e => e.citation.blockHash === 'new')).toBe(true)
})

it.each([
  [Object.assign(new Error('https://private-rpc/credential'), {code:'EROFS'}), 'fs_readonly'],
  [Object.assign(new Error('private path'), {code:'ENOENT',path:'/secret/appraisal-policy.json'}), 'file_missing:appraisal-policy.json'],
  [Object.assign(new Error('private RPC body'), {cause:{code:'ETIMEDOUT'}}), 'rpc_timeout'],
] as const)('journals only the safe class and does not mark a failure as success: %#', async (error, label) => {
  const journal = await store()
  const entry = {...registry[2],skills:[{name:'appraisal' as const,cadenceSecs:1}]}
  const run = await runOnce([entry],{runtime:'serverless'},{store:journal,runner:async()=>{throw error}})
  const rows = await journal.entries()
  expect(rows.find(r=>r.kind==='supervisor_skill')).toMatchObject({status:'error',complete:false,error:label})
  expect(run.runs).toMatchObject([{status:'error',error:label}])
  expect(JSON.stringify(rows)).not.toMatch(/private|credential|secret|skill_failed/)
})
