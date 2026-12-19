import { isoWeek, weeklyMeasures, weekBounds, type WeeklyReport } from '../supervisor/weekly'
import { project } from '../supervisor/inbox'
import { digest } from '../ops/store'
import type { Candidate } from './corrections'
export type Event = Record<string, any>
// The roster is the one agent list in lib/platform/agents.ts.
import { AGENTS as agents, gateStatus } from '@/lib/platform/agents'
export { agents }
export function eventTime(e: Event): number {
  const raw = e.finishedAt ?? e.at ?? e.createdAt ?? e.item?.updatedAt
  return typeof raw === 'number' ? raw : Date.parse(raw)
}
/** Reviewed runs and corrections per agent over the last `weeks` weeks, from recorded reviewer decisions that name
 *  their agent. An agent with none is unmeasured, never a zero rate. Duplicate decision IDs count once. */
export function agentMeasures(reviews: Event[], agentId: string, now: number, weeks = 8) {
  const from = now - weeks * 7 * 86400000, seen = new Set<string>(), inWeeks = new Set<string>()
  let reviewed = 0, corrections = 0
  for (const e of reviews) {
    const at = eventTime(e), id = e.id ?? digest(e)
    if (e.kind !== 'reviewer_decision' || e.agent !== agentId || !Number.isFinite(at) || at < from || at > now || seen.has(id)) continue
    seen.add(id); inWeeks.add(isoWeek(at)); reviewed++
    if (['reject', 'edit', 'return'].includes(e.action)) corrections++
  }
  return { weeks: inWeeks.size, reviewed, corrections }
}
export function roster(events: Event[], candidates: Candidate[], now: number, reviews: Event[] = []) {
  const within = (at: number) => at >= now - 30 * 86400000 && at <= now
  return agents.map(agent => ({ ...agent,
    measured: agentMeasures(reviews, agent.id, now),
    gate: gateStatus(agent, agentMeasures(reviews, agent.id, now)),
    runs: events.map((event, index) => ({ event, source: `activity-${index}`, at: eventTime(event),
      actions: Number.isSafeInteger(event.actionsTaken) && event.actionsTaken >= 0 ? event.actionsTaken as number : null,
      escalations: Array.isArray(event.conditions) ? event.conditions.filter(c => c?.type === 'escalation').length
        : event.kind === 'onboarding_package' && Array.isArray(event.package?.escalations) ? event.package.escalations.length : null,
    }))
      .filter(row => within(row.at) && (agent.skills as readonly string[]).includes(row.event.skill))
      .sort((a, b) => b.at - a.at),
    corrections: candidates.filter(c => c.agent === agent.id && within(Date.parse(c.createdAt))),
  }))
}
/** T35 is called unchanged, preserving its journal indices and content hashes.
 * Previously delivered reports take precedence; other observed weeks use the same read-only tool implementation. */
export function scorecards(events: Event[], additionalWeeks: string[] = []): WeeklyReport[] {
  const saved = new Map<string, WeeklyReport>()
  for (const e of events) if (e.kind === 'weekly_measures' && e.report?.week && e.report?.metrics) saved.set(e.report.week, e.report)
  const weeks = new Set(events.filter(e => ['supervisor_skill', 'human_action', 'servicing_question'].includes(e.kind)).map(eventTime).filter(Number.isFinite).map(isoWeek))
  for (const week of [...saved.keys(), ...additionalWeeks]) weeks.add(week)
  return [...weeks].sort().map(week => saved.get(week) ?? weeklyMeasures(events, week))
}
/** Additional measure: corrections / recorded reviewer decisions, never / agent runs.
 * Duplicate decision IDs count once. An empty week has no denominator, not a zero rate. */
export function correctionRate(events: Event[], week: string) {
  const { start, end } = weekBounds(week)
  const seen = new Set<string>()
  const rows = events.flatMap((event, index) => {
    const at = eventTime(event), id = event.id ?? digest(event)
    if (event.kind !== 'reviewer_decision' || at < start || at >= end || !Number.isFinite(at) || seen.has(id)) return []
    seen.add(id); return [{ event, source: `review-${index}` }]
  })
  const corrected = rows.filter(r => ['reject', 'edit', 'return'].includes(r.event.action))
  return { value: rows.length ? corrected.length / rows.length : null, corrected: corrected.length, total: rows.length, sources: rows.map(r => r.source) }
}
export function governanceQueue(events: Event[], now: number) {
  // Keep expiry/confirmation semantics from the existing inbox projection.
  const items = project(events, now).filter(i => ['open', 'acknowledged'].includes(i.state))
  return { safe: items.filter(i => i.type === 'prepared'), pending: items.filter(i => /pending|timelock/i.test(i.key + ' ' + i.title)).map(item => {
    // T29's persisted keeper proposal encodes the on-chain ETA in seconds in its title.
    const match = item.title.match(/ETA (\d+)/)
    const eta = match ? Number(match[1]) * 1000 : null
    return { item, eta, remainingMs: eta === null ? null : Math.max(0, eta - now) }
  }) }
}

/** Age of each unresolved alert at a recorded cutoff; unavailable timestamps stay null. */
export function alertAges(events: Event[], at: number) {
  const history = events.filter(e => e.kind === 'inbox' && eventTime(e) <= at)
  return project(history, at).filter(i => i.type === 'escalation' && ['open', 'acknowledged'].includes(i.state)).map(item => {
    const index = events.findLastIndex(e => e.kind === 'inbox' && e.item === item)
    return { id: item.id, title: item.title, ageMs: Number.isFinite(item.createdAt) && item.createdAt <= at ? at - item.createdAt : null,
      source: `weekly-row-${index}:${digest(events[index])}` }
  })
}
