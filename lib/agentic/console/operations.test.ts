import { expect, it } from 'vitest'
import { correctionRate, scorecards, roster, governanceQueue } from './operations'
import { weeklyMeasures } from '../supervisor/weekly'
const at = Date.parse('2026-12-10T12:00:00Z')
it('preserves the T35 report and prior stored weeks without counting deliveries', () => {
  const events = [
    { kind: 'supervisor_skill', skill: 'ops', entry: 'base-engine', finishedAt: at - 7 * 86400000, decisions: 2, automatic: 1 },
    { kind: 'supervisor_skill', skill: 'ops', entry: 'base-engine', finishedAt: at, decisions: 3, automatic: 2 },
  ]
  expect(scorecards(events)).toEqual(['2026-W49', '2026-W50'].map(w => weeklyMeasures(events, w)))
  const report = weeklyMeasures(events, '2026-W49')
  expect(scorecards([...events, { kind: 'weekly_measures', report }])[0]).toBe(report)
  expect(scorecards([])).toEqual([])
})
it('counts each recorded decision once, including edits and returns, with exact sources and UTC boundaries', () => {
  const rows = ['approve', 'reject', 'edit', 'return'].map((action, i) => ({ kind: 'reviewer_decision', action, id: String(i), at }))
  expect(correctionRate([...rows, rows[1], { ...rows[1], id: 'old', at: at - 7 * 86400000 }], '2026-W50'))
    .toEqual({ value: .75, corrected: 3, total: 4, sources: ['review-0', 'review-1', 'review-2', 'review-3'] })
  expect(correctionRate([], '2026-W50').value).toBeNull()
  expect(correctionRate([{ ...rows[0], at: Date.parse('2026-12-14T00:00:00Z') }], '2026-W50').value).toBeNull()
})
it('excludes old/future runs and keeps agent attribution distinct', () => {
  const rows = [0, -30 * 86400000, -30 * 86400000 - 1, 1].map(delta => ({ skill: 'monitor', finishedAt: at + delta }))
  const result = roster(rows, [], at)
  expect(result).toHaveLength(9)
  expect(result.find(r => r.id === 'monitor')!.runs).toHaveLength(2)
  expect(result.find(r => r.id === 'ops')!.runs).toHaveLength(0)
})
it('keeps timelocks pending after ETA and omits cleared/expired proposals', () => {
  const item = { id: 'keeper', scope: 'engine', key: 'pending-keeper', title: `Keeper pending, ETA ${at / 1000 + 60}`, state: 'open', type: 'escalation', createdAt: at, updatedAt: at }
  const events = [{ kind: 'inbox', item }]
  expect(governanceQueue(events, at).pending[0].remainingMs).toBe(60000)
  expect(governanceQueue(events, at + 60001).pending[0].remainingMs).toBe(0)
  expect(governanceQueue([...events, { kind: 'inbox', item: { ...item, state: 'cleared' } }], at).pending).toEqual([])
  expect(governanceQueue([{ kind: 'inbox', item: { ...item, type: 'prepared', expiresAt: at } }], at).safe).toEqual([])
  expect(governanceQueue([{ kind: 'inbox', item: { ...item, type: 'prepared', transaction: { nonce: '1' } } }], at).safe).toHaveLength(1)
})

it('computes alert age from the last observed state, excluding future clears and unavailable history', async () => {
  const { alertAges } = await import('./operations')
  const item = { id: 'alert', title: 'Feed stale', type: 'escalation', state: 'open', createdAt: at - 7200000, updatedAt: at - 1000 }
  const events = [{ kind: 'inbox', item }, { kind: 'inbox', item: { ...item, state: 'cleared', updatedAt: at + 1000 } }]
  expect(alertAges(events, at)[0]).toMatchObject({ ageMs: 7200000, source: expect.stringMatching(/^weekly-row-0:/) })
  expect(alertAges(events, at + 1000)).toEqual([])
  expect(alertAges([], at)).toEqual([])
})
it('measures each agent only from reviewer decisions that name it, and gates on them', () => {
  const day = 86400000
  const review = (agent: string, action: string, i: number, ago = i * day) => ({ kind: 'reviewer_decision', agent, action, id: `${agent}-${i}`, at: at - ago })
  const reviews = [
    ...Array.from({ length: 30 }, (_, i) => review('intake', i < 1 ? 'reject' : 'approve', i)),
    review('wrap', 'return', 0), review('wrap', 'approve', 1), review('wrap', 'return', 0), // duplicate id counts once
    review('intake', 'reject', 99, 70 * day), // outside 8 weeks
  ]
  const result = roster([], [], at, reviews)
  expect(result.find(r => r.id === 'intake')).toMatchObject({ measured: { reviewed: 30, corrections: 1, weeks: 5 }, gate: 'ready_to_expand' })
  expect(result.find(r => r.id === 'wrap')).toMatchObject({ measured: { reviewed: 2, corrections: 1 }, gate: 'pull_back' })
  expect(result.find(r => r.id === 'ops')).toMatchObject({ measured: { reviewed: 0 }, gate: 'not_measured', owner: 'Operations lead', mode: 'prepare' })
})
