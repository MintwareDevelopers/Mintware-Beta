import { consoleAlerts } from '../supervisor/alert-model'
import { SupabaseOpsStore } from '../ops/supabase-store'
import { digest } from '../ops/store'
import { project } from '../supervisor/inbox'
import { inboxDecisions, sortDecisions, type ConsoleData } from './model'
import { roster, scorecards, governanceQueue, type Event } from './operations'

/** Hosted observations only: one bounded journal read, no artifact/file fallback. */
export async function loadHostedConsole(): Promise<ConsoleData> {
  const events: Event[] = await new SupabaseOpsStore().entries({ latestRuns: 100 })
  const now = Date.now()
  const activity = events.filter(e => e.kind === 'supervisor_skill' || e.kind === 'servicing_question')
  const items = project(events, now)
  const data: ConsoleData = {
    mode: 'hosted', alerts: consoleAlerts(events, now), decisions: sortDecisions(inboxDecisions(events, now)), markets: [], pipeline: [],
    notices: ['Hosted journal: latest 100 runs plus retained projection history; totals describe this bounded window.',
      'Onboarding packages, demo reports, governance local files and reviewer corrections are available in local review.'],
    evidence: [{ id: 'supervisor', label: 'Hosted supervisor journal · bounded observations', value: events },
      { id: 'governance', label: 'Hosted governance observations', value: events }],
    roster: roster(activity, [], now), scorecards: scorecards(events), governance: governanceQueue(events, now),
  }
  // Supervisor records carry measures, not the local capital snapshot. Show only recorded observations.
  const entries = [...new Set(activity.map(e => e.entry).filter((entry): entry is string => typeof entry === 'string'))]
  for (const entry of entries) {
    const rows = activity.filter(e => e.entry === entry)
    const latest = rows.at(-1)!
    const source = `log-${entry}`
    data.evidence.push({ id: source, label: `${entry} · hosted decision log`, value: rows })
    data.markets.push({ id: entry, source, readings: [
      { label: 'Last recorded skill / status', text: `${latest.skill ?? 'Unavailable'} · ${latest.status ?? 'Unavailable'}`, source },
      { label: 'Recorded measures', text: latest.measures ? JSON.stringify(latest.measures) : 'Measures unavailable in this recording.', source },
      { label: 'Open alerts', text: items.filter(i => i.scope === entry && i.blocking && ['open', 'acknowledged'].includes(i.state)).map(i => i.title).join('; ') || 'No open alerts in the available recording.', source },
    ] })
  }
  activity.forEach((event, index) => data.evidence.push({ id: `activity-${index}`, label: `Hosted activity ${index}`, value: event }))
  events.forEach((event, index) => data.evidence.push({ id: `weekly-row-${index}:${digest(event)}`, label: `Hosted journal row ${index}`, value: event }))
  for (const report of data.scorecards ?? []) {
    data.evidence.push({ id: `week-${report.week}`, label: `${report.week} · T35 report`, value: report })
    // Saved reports can cite rows outside this bounded window. Never invent their provenance.
    for (const metric of Object.values(report.metrics)) for (const id of metric.change.entries) {
      if (!data.evidence.some(e => e.id === `weekly-row-${id}`)) data.evidence.push({
        id: `weekly-row-${id}`, label: `Unavailable journal citation ${id}`,
        value: { missing: 'Stored report citation is outside the available hosted window.' },
      })
    }
  }
  return data
}
