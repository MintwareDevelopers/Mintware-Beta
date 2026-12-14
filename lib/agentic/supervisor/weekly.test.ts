import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { OpsStore, digest } from '../ops/store'
import { acknowledge, project, reconcile, type Condition } from './inbox'
import { registry } from './registry'
import { recordHumanAction } from './human-actions'
import { weeklyMeasures, weekBounds, isoWeek, lastClosedWeek, weeklyJson, weeklyMarkdown } from './weekly'

const week = '2026-W50', start = weekBounds(week).start, end = weekBounds(week).end
const entry = registry[0]
const cycle = (at: number, routes: string[], idle = '5000', reasons: string[] = routes.map(r => r === 'escalate' ? 'paused' : 'within_policy')) => ({
  kind: 'supervisor_skill', entry: entry.id, skill: 'ops', status: 'ok', finishedAt: at,
  decisions: routes.length, automatic: routes.filter(r => r === 'auto').length,
  modelUsage: {calls: 0, costUsd: 0}, idleShareBps: idle,
  evidence: {decisions: routes.map((routing, i) => ({routing, reason: reasons[i]}))},
})
const question = (at: number, status: string) => ({kind: 'servicing_question', entry: entry.id, at, status, questionHash: 'repeat', reason: status === 'routed' ? 'advice' : 'rule:status'})
const condition: Condition = {key: 'drift', audience: 'operations', recipient: 'ops', type: 'ask', title: 'Drift', evidence: ['fixture']}
async function temporary(run: (store: OpsStore) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'weekly-'))
  try { await run(new OpsStore(root)) } finally { await rm(root, {recursive: true, force: true}) }
}
it('validates ISO weeks across year boundaries and uses half-open UTC intervals', () => {
  expect(isoWeek(Date.parse('2027-01-01T00:00:00Z'))).toBe('2026-W53')
  expect(lastClosedWeek(Date.parse('2027-01-04T00:00:00Z'))).toBe('2026-W53')
  expect(new Date(start).toISOString()).toBe('2026-12-07T00:00:00.000Z')
  for (const bad of ['2025-W53', '2026-W00', '2026-W54', '2026-W1', 'junk']) expect(() => weekBounds(bad)).toThrow('invalid_iso_week')
})
it('computes exact two-week figures, repeated questions, ranked/new reasons and cited changes', () => {
  const events = [cycle(start - 1000, ['auto', 'ask', 'escalate'], '8000'), question(start - 1, 'answered'),
    cycle(start, ['auto', 'auto', 'ask'], '6000'), cycle(start + 1000, ['escalate', 'escalate'], '2000', ['stale', 'stale']),
    question(start + 2, 'answered'), question(start + 3, 'routed'), question(start + 4, 'routed'),
    cycle(end, ['auto'], '9999'),
    {kind: 'human_action', id: 'signature', entry: entry.id, action: 'signature', at: start + 100},
    {kind: 'inbox', item: {id: 'response', scope: entry.id, key: 'drift', createdAt: start - 1000,
      updatedAt: start + 3000, respondedAt: start + 3000, responseSkill: 'ops'}}]
  const report = weeklyMeasures(events, week), m = report.metrics
  expect(m['automatic.skill.ops.share']).toMatchObject({current: {value: 2 / 5}, previous: {value: 1 / 3}, change: {value: 2 / 5 - 1 / 3}})
  expect(m[`automatic.engine.${entry.id}.total`].current.value).toBe(5)
  expect(m['questions.all.total'].current.value).toBe(3)
  expect(m['questions.all.share'].current.value).toBe(1 / 3)
  expect(m['questions.all.routed'].change.value).toBe(2)
  expect(m[`idleBps.${entry.id}.start`].current.value).toBe(6000)
  expect(m[`idleBps.${entry.id}.end`].current.value).toBe(2000)
  expect(m[`idleBps.${entry.id}.average`]).toMatchObject({current: {value: 4000}, previous: {value: 8000}, change: {value: -4000}})
  expect(m['cost.all.usdPerDecision'].current.value).toBe(0)
  expect(report.escalationReasons.map(r => [r.reason, r.current.value, r.previous.value, r.newThisWeek])).toEqual([
    ['stale', 2, 0, true], ['paused', 0, 1, false],
  ])
  expect(report.questionRouteReasons[0].current.value).toBe(2)
  expect(m['automatic.skill.ops.total'].current.entries).toEqual([`2:${digest(events[2])}`, `3:${digest(events[3])}`])
  for (const metric of Object.values(m)) for (const id of metric.change.entries) {
    const [index, hash] = id.split(':')
    expect(digest(events[Number(index)])).toBe(hash)
  }
  expect(weeklyJson(report)).toBe(weeklyJson(weeklyMeasures(JSON.parse(JSON.stringify(events)), week)))
  expect(weeklyMarkdown(report)).toMatchSnapshot()
  expect(weeklyMarkdown(report).split('\n').slice(0, 10).join('\n')).toContain('- Model cost: $0.00 / 0 calls')
  expect(report.escalationReasons[0]).toMatchObject({skills: ['ops'], engines: [entry.id]})
})
it('empty periods, unknown costs, unavailable idle and unobserved human steps stay null', () => {
  const empty = weeklyMeasures([], week)
  expect(Object.values(empty.metrics).every(m => m.current.value === null && m.previous.value === null && m.change.value === null)).toBe(true)
  const old = {...cycle(start, ['auto']), modelUsage: undefined, idleShareBps: null}
  const m = weeklyMeasures([old], week).metrics
  expect(m['automatic.all.auto'].current.value).toBe(1)
  expect(m['automatic.all.ask'].current.value).toBe(0)
  expect(m['cost.all.costUsd'].current.value).toBeNull()
  expect(m[`idleBps.${entry.id}.average`].current.value).toBeNull()
  expect(m['human.all.count'].current.value).toBeNull()
  expect(() => weeklyMeasures([], week, {acknowledgement: -1} as never)).toThrow('invalid_minutes_configuration')
})
it('deduplicates responses, resets reopened conditions, crosses weeks and measures actual human commands only', async () => temporary(async store => {
  await reconcile(store, `${entry.id}:ops`, [condition], start - 2000)
  await acknowledge(store, project(await store.entries(), start)[0].id, start - 1000)
  await reconcile(store, `${entry.id}:ops`, [], start + 1000, true, undefined, true)
  await reconcile(store, `${entry.id}:ops`, [condition], start + 2000)
  const id = project(await store.entries(), start + 2000)[0].id
  await acknowledge(store, id, start + 2500)
  await acknowledge(store, id, start + 2600)
  await reconcile(store, `${entry.id}:ops`, [condition], start + 2700)
  await reconcile(store, `${entry.id}:ops`, [], start + 7000, true, undefined, true)
  // A subsequent update across the next boundary cannot re-count an old response.
  const item = project(await store.entries(), start + 7000)[0]
  await store.append({kind: 'inbox', item: {...item, updatedAt: end}})
  const action = {id: 'signature-1', entry: entry.id, action: 'signature' as const, at: start + 8000, evidence: ['local receipt']}
  await recordHumanAction(store, action)
  await recordHumanAction(store, action)
  await recordHumanAction(store, {...action, id: 'review-1', action: 'reviewer_decision'})
  await recordHumanAction(store, {...action, id: 'answer-1', action: 'answered_question'})
  const report = weeklyMeasures(await store.entries(), week), m = report.metrics
  expect(m['responseMs.ops.median'].current.value).toBe(4000)
  expect(m['responseMs.ops.worst'].current.value).toBe(5000)
  expect(m['responseMs.all.median'].current.value).toBe(4000)
  expect(m['responseMs.ops.median'].previous.value).toBeNull()
  expect(weeklyMeasures(await store.entries(), '2026-W51').metrics['responseMs.ops.median'].current.value).toBeNull()
  expect(m['human.all.count']).toMatchObject({current: {value: 5}, previous: {value: 1}, change: {value: 4}})
  expect(m['human.all.estimatedMinutes'].current.value).toBe(14)
  expect(m[`human.engine.${entry.id}.signature`].current.value).toBe(1)
  await expect(recordHumanAction(store, {...action, action: 'answered_question'})).rejects.toThrow('human_action_id_conflict')
}))
it('does not treat disappearance, prepared tasks or acknowledgements as completed actions', async () => temporary(async store => {
  await reconcile(store, `${entry.id}:ops`, [condition], start)
  await acknowledge(store, project(await store.entries(), start)[0].id, start + 1)
  await reconcile(store, `${entry.id}:ops`, [], start + 2)
  expect(weeklyMeasures(await store.entries(), week).metrics['responseMs.ops.median'].current.value).toBeNull()
}))
it('counts monitor checks once, assigns engine subjects and ignores audience fan-out for credit', () => {
  const key = JSON.stringify([84532, 'state', 'market', entry.address, '', entry.address])
  const events = [{kind: 'supervisor_skill', skill: 'monitor', entry: entry.id, finishedAt: start, decisions: 2,
    evidence: {checked: [key, 'chain-check'], findings: [{dedupeKey: key, severity: 'critical', reason: 'paused'}]}},
  {kind: 'supervisor_skill', skill: 'credit', entry: entry.id, finishedAt: start,
    evidence: [{evidence: {decision: {routing: 'escalate', reasons: ['health', 'price']}}}],
    conditions: [{key: 'health', type: 'escalation'}, {key: 'health', type: 'escalation'}]}]
  const report = weeklyMeasures(events, week), m = report.metrics
  expect(m['automatic.skill.monitor.total'].current.value).toBe(2)
  expect(m[`automatic.engine.${entry.id}.total`].current.value).toBe(2)
  expect(m['automatic.all.total'].current.value).toBe(3)
  expect(report.escalationReasons.map(r => [r.reason, r.current.value])).toEqual([['health', 1], ['paused', 1], ['price', 1]])
})
it('uses recorded usage and costs, never execution duration, for cost per decision', () => {
  const event = {...cycle(start, ['auto', 'ask']), durationMs: 60000, modelUsage: {calls: 2, costUsd: 0.06}}
  const m = weeklyMeasures([event], week).metrics
  expect(m['cost.all.callsPerDecision'].current.value).toBe(1)
  expect(m['cost.all.usdPerDecision'].current.value).toBe(0.03)
})
it('counts one escalation response across audience copies and no duplicate on refresh', async () => temporary(async store => {
  const escalations = ['operations', 'issuer'].map(audience => ({...condition, type: 'escalation' as const, audience: audience as 'operations' | 'issuer'}))
  await reconcile(store, `${entry.id}:ops`, escalations, start)
  await reconcile(store, `${entry.id}:ops`, escalations, start + 1000)
  const sample = weeklyMeasures(await store.entries(), week).metrics['responseMs.ops.median'].current
  expect(sample.value).toBe(0)
  expect(sample.entries).toHaveLength(1)
}))
it('preserves historical aggregate counts without inventing an ask/escalate split', () => {
  const m = weeklyMeasures([{...cycle(start, []), evidence: {}, decisions: 4, automatic: 3}], week).metrics
  expect(m['automatic.all.total'].current.value).toBe(4)
  expect(m['automatic.all.share'].current.value).toBe(0.75)
  expect(m['automatic.all.unknown'].current.value).toBe(1)
  expect(m['automatic.all.ask'].current.value).toBeNull()
  expect(m['automatic.all.escalate'].current.value).toBeNull()
})
it('shows the effective minutes configuration deterministically', () => {
  const a = {acknowledgement: 1, signature: 2, reviewer_decision: 5, answered_question: 5}
  const b = {answered_question: 5, reviewer_decision: 5, signature: 2, acknowledgement: 1}
  expect(weeklyJson(weeklyMeasures([], week, a))).toBe(weeklyJson(weeklyMeasures([], week, b)))
})
it('counts a human acknowledgement of the report without measuring its delivery', async () => temporary(async store => {
  await reconcile(store, 'weekly-measures:report', [{...condition, type: 'notice'}], start)
  await acknowledge(store, project(await store.entries(), start)[0].id, start + 1)
  const m = weeklyMeasures(await store.entries(), week).metrics
  expect(m['human.all.count'].current.value).toBe(1)
  expect(m['automatic.all.total'].current.value).toBeNull()
}))

it('keeps historical missing usage unknown, including a mixed old/new week', () => {
  for (const events of [[{...cycle(start, ['auto']), modelUsage: undefined}],
    [{...cycle(start, ['auto']), modelUsage: undefined}, cycle(start + 1, ['auto'])]]) {
    const report = weeklyMeasures(events, week)
    expect(report.metrics['cost.all.costUsd'].current.value).toBeNull()
    expect(weeklyMarkdown(report)).toContain('- Model cost: No data;')
  }
  expect(weeklyMarkdown(weeklyMeasures([], week))).not.toContain('unavailable')
})
it('pools response samples rather than taking the median of skill medians', () => {
  const events = [1000, 2000, 9000, 12000].map((ms, i) => ({kind: 'inbox', item: {
    id: String(i), scope: entry.id, key: String(i), createdAt: start, updatedAt: start + ms,
    respondedAt: start + ms, responseSkill: i === 0 ? 'ops' : 'monitor',
  }}))
  expect(weeklyMeasures(events, week).metrics['responseMs.all.median'].current.value).toBe(5500)
})
it('keeps long labels and many citations readable without dropping full JSON evidence', () => {
  const reason = 'read:balances:' + 'long_error_'.repeat(30)
  const report = weeklyMeasures(Array.from({length: 30}, (_, i) => cycle(start + i, ['escalate'], '5000', [reason])), week)
  const markdown = weeklyMarkdown(report)
  expect(Math.max(...markdown.split('\n').map(line => line.length))).toBeLessThanOrEqual(160)
  expect(markdown).toContain('Expanded labels')
  expect(report.escalationReasons[0].reason).toBe(reason)
  for (const id of report.escalationReasons[0].current.entries) {
    const [index, hash] = id.split(':')
    expect(markdown).toContain(`${hash.slice(0, 10)} [${index}]`)
    expect(markdown).not.toContain(hash)
  }
})
