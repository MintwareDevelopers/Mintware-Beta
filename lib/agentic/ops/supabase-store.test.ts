import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { OpsStore, digest } from './store'
import { SupabaseOpsStore, journalEvent, MAX_EVENT_BYTES } from './supabase-store'
import { supervisorStore } from '../supervisor/store'
import { importJournal } from './import-journal'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
it('defaults to files and allows an explicit CLI backend to override the server flag', () => {
  vi.stubEnv('AGENTIC_STORE', undefined)
  expect(supervisorStore()).toBeInstanceOf(OpsStore)
  vi.stubEnv('AGENTIC_STORE', 'supabase')
  expect(supervisorStore()).toBeInstanceOf(SupabaseOpsStore)
  expect(supervisorStore('local', 'explicit')).toBeInstanceOf(OpsStore)
  expect(supervisorStore('local', 'explicit').root).toBe('explicit')
  expect(() => supervisorStore('typo')).toThrow('invalid_agentic_store')
})
it('normalizes JSONL values, stable digest, refuses invalid/oversized payloads before I/O', async () => {
  const rpc = vi.fn(async () => ({data: null, error: null}))
  const store = new SupabaseOpsStore('unused', rpc)
  await store.append({kind: 'test', value: 1n, absent: undefined})
  expect(rpc).toHaveBeenCalledWith('agentic_ops_append', {p_payload: {kind: 'test', value: '1'}, p_digest: digest({value: '1', kind: 'test'})})
  expect(journalEvent({value: '1', kind: 'test'}).digest).toBe(journalEvent({kind: 'test', value: 1n}).digest)
  for (const value of [null, [], {}, {kind: '_journal_lock'}, {kind: 'test', value: 'é'.repeat(MAX_EVENT_BYTES)}])
    await expect(store.append(value)).rejects.toThrow()
  expect(rpc).toHaveBeenCalledTimes(1)
})
it('bounded reads use RPC defaults, validate limits and surface failures without local fallback', async () => {
  const rpc = vi.fn(async () => ({data: [], error: null as null | {message: string}}))
  const store = new SupabaseOpsStore('unused', rpc)
  await expect(store.entries()).resolves.toEqual([])
  expect(rpc).toHaveBeenLastCalledWith('agentic_ops_entries', {p_latest_runs: 100, p_since: null})
  const since = '2026-12-01T00:00:00Z'
  await store.entries({latestRuns: 2, since})
  expect(rpc).toHaveBeenLastCalledWith('agentic_ops_entries', {p_latest_runs: 2, p_since: since})
  for (const latestRuns of [0, 501, NaN, 1.5]) await expect(store.entries({latestRuns})).rejects.toThrow('limit_invalid')
  await expect(store.entries({since: 'bad'})).rejects.toThrow('since_invalid')
  rpc.mockResolvedValueOnce({data: [], error: {message: 'migration_missing'}})
  await expect(store.entries()).rejects.toThrow('migration_missing')
})
it('dry-run validates without a service client/network and apply prevalidates before writes', async () => {
  vi.stubGlobal('fetch', () => { throw Error('network_forbidden') })
  const root = await mkdtemp(join(tmpdir(), 'mw-import-'))
  try {
    const path = join(root, 'cycles.jsonl')
    await writeFile(path, '{"kind":"first"}\n\n{"kind":"second"}\n')
    expect(await importJournal(path)).toEqual({dryRun: true, rows: 2})
    const append = vi.fn(async () => {})
    expect(await importJournal(path, {append})).toEqual({dryRun: false, rows: 2})
    expect(append.mock.calls).toEqual([[{kind: 'first'}], [{kind: 'second'}]])
    append.mockClear()
    await writeFile(path, '{"kind":"first"}\ninvalid\n')
    await expect(importJournal(path, {append})).rejects.toThrow()
    expect(append).not.toHaveBeenCalled()
    await expect(importJournal(join(root, 'missing'))).rejects.toThrow()
  } finally { await rm(root, {recursive: true, force: true}) }
})
