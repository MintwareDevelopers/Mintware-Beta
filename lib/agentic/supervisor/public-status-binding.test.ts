import { it, expect, vi } from 'vitest'
import { runOnce } from './run'
import { registry } from './registry'
import { runSkill, type Result } from './adapters'
import type { SupervisorStore } from '../ops/journal'

vi.mock('./weekly-delivery', () => ({postWeeklyMeasures: vi.fn()}))
vi.mock('./adapters', async importOriginal => ({
  ...await importOriginal<typeof import('./adapters')>(), runSkill: vi.fn(),
}))
const result: Result = {conditions: [], decisions: 1, automatic: 1, complete: true, evidence: {}}

it.each(['public', 'failure', 'fork', 'fixture'] as const)('binds %s results without allowing rehearsal freshness', async mode => {
  const events: Record<string, unknown>[] = []
  const store: SupervisorStore = {root: 'unused', entries: async () => events,
    append: async event => { events.push(event as Record<string, unknown>) }, lock: async () => async () => {}}
  const runner = vi.mocked(runSkill)
  runner.mockReset()
  if (mode === 'failure') runner.mockRejectedValue(Error('read unavailable'))
  else runner.mockResolvedValue(result)
  const entry = {...registry[0], skills: registry[0].skills.filter(s => s.name === 'ops')}
  await runOnce([entry], mode === 'fork' ? {fork: 'http://127.0.0.1:8545'} : {}, {
    store, ...(mode === 'fixture' ? {runner: async () => result} : {}),
  })
  expect(events.find(e => e.kind==='supervisor_skill')).toMatchObject({
    engine: entry.address.toLowerCase(), chainId: entry.chainId,
    publicObservation: mode==='public' || mode==='failure', status: mode==='failure' ? 'error' : 'ok',
  })
})
