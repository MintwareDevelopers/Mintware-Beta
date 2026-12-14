import { expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { load } from 'cheerio'
import { OperationsViews } from './operations-view'
import { roster } from '@/lib/agentic/console/operations'
import { weeklyMeasures } from '@/lib/agentic/supervisor/weekly'
import type { ConsoleData } from '@/lib/agentic/console/model'
const empty: ConsoleData = { decisions: [], markets: [], pipeline: [], evidence: [...Array.from({ length: 8 }, (_, i) => `activity-${i}`), ...[49, 50, 51, 52].map(w => `week-2026-W${w}`), 'measures-journal'].map(id => ({ id, label: 'Synthetic public-view evidence', value: {} })), notices: [] }
const now = Date.parse('2026-12-13T12:00:00Z')
const events = Array.from({ length: 7 }, (_, i) => ({ kind: 'supervisor_skill', skill: 'monitor', finishedAt: now - i * 60000,
  actionsTaken: i === 0 ? undefined : i, conditions: i === 0 ? undefined : [{ type: 'escalation' }, { type: 'notice' }], decisions: 99 }))
const rows = (html: string) => {
  const $ = load(html)
  return $('tbody tr').toArray().map(tr => $(tr).find('td').toArray().map(td => $(td).text()))
}
it('snapshots the latest five runs, preserving missing counts and recorded zero', () => {
  const data = { ...empty, roster: roster([...events, { skill: 'ops', finishedAt: now, actionsTaken: 0, conditions: [] }], [], now) }
  const html = renderToStaticMarkup(OperationsViews({ data, area: 'roster' }))
  expect(rows(html)).toMatchSnapshot()
  expect(html).toContain('?area=roster&amp;runs=monitor#agent-monitor')
  expect(html).not.toContain('href="#source-activity-5"')
  const all = renderToStaticMarkup(OperationsViews({ data, area: 'roster', runs: 'monitor' }))
  expect(rows(all)).toHaveLength(8)
  expect(all).toContain('href="#source-activity-6"')
  expect(all).toContain('href="?area=roster#agent-monitor"')
  expect(all).toContain('Show latest 5')
  expect(rows(renderToStaticMarkup(OperationsViews({ data, area: 'roster', runs: 'unknown' })))).toEqual(rows(html))
})
it('keeps empty and short rosters compact and counts saved package escalations without inventing actions', () => {
  const data = { ...empty, roster: roster([{ kind: 'onboarding_package', skill: 'onboarding', createdAt: new Date(now).toISOString(), package: { escalations: [{ reason: 'Dev case: missing custody evidence' }] } }], [], now) }
  const html = renderToStaticMarkup(OperationsViews({ data, area: 'roster' }))
  expect(rows(html)).toHaveLength(2)
  expect(rows(html)[0].slice(1)).toEqual(['Unavailable', '1', 'Run JSON'])
  expect(html).not.toContain('Show all')
  const noRuns = renderToStaticMarkup(OperationsViews({ data: { ...empty, roster: roster([], [], now) }, area: 'roster' }))
  expect(noRuns).not.toContain('<table')
  expect(noRuns).toContain('Unavailable — no run recorded in this window.')
})
it('snapshots percentage rounding, zero, one and missing shares while preserving raw reports and counts', () => {
  const reports = [7 / 11, 0, 1, null].map((value, i) => {
    const report = weeklyMeasures([], `2026-W${49 + i}`)
    report.metrics['automatic.all.share'].current.value = value
    report.metrics['questions.all.share'].current.value = value
    report.metrics['automatic.all.escalate'].current.value = 4
    return report
  })
  const before = JSON.stringify(reports)
  const html = renderToStaticMarkup(OperationsViews({ data: { ...empty, scorecards: reports }, area: 'scorecard' }))
  expect(rows(html)).toMatchSnapshot()
  expect(html).toContain('href="#source-week-2026-W49"')
  expect(JSON.stringify(reports)).toBe(before)
  expect(reports[0].metrics['automatic.all.share'].current.value).toBe(7 / 11)
})
