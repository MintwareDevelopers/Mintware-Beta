import { checkDeadline } from './budget'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { digest } from '../ops/store'
import { registry, skills } from './registry'
import type { Item, Condition } from './inbox'

const WEEK = 7 * 86400000
export const humanActionTypes = ['acknowledgement', 'signature', 'reviewer_decision', 'answered_question'] as const
export type HumanAction = typeof humanActionTypes[number]
export const defaultMinutes: Record<HumanAction, number> = {
  acknowledgement: 1, signature: 2, reviewer_decision: 5, answered_question: 5,
}
type Event = Record<string, unknown>
type Row = { event: Event; id: string; at: number }
type Decision = { routing: string; reasons: string[]; row: Row; engine: string | null }
type Figure = { value: number | null; entries: string[] }
const figure = (value: number | null, rows: Row[]): Figure => ({value, entries: [...new Set(rows.map(r => r.id))]})
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const object = (v: unknown): Event => v && typeof v === 'object' && !Array.isArray(v) ? v as Event : {}
const objects = (v: unknown): Event[] => Array.isArray(v) ? v.map(object) : []
const sorted = (values: string[]) => [...new Set(values)].sort()

export function isoWeek(at: number): string {
  const date = new Date(at)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7))
  const year = date.getUTCFullYear()
  const week = Math.ceil(((date.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7)
  return `${year}-W${String(week).padStart(2, '0')}`
}
export function weekBounds(week: string) {
  if (!/^[1-9][0-9]{3}-W[0-9]{2}$/.test(week)) throw Error('invalid_iso_week')
  const year = Number(week.slice(0, 4)), number = Number(week.slice(6))
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const start = jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86400000 + (number - 1) * WEEK
  if (isoWeek(start) !== week) throw Error('invalid_iso_week')
  return {start, end: start + WEEK}
}
export const lastClosedWeek = (now: number) => isoWeek(weekBounds(isoWeek(now)).start - 1)

/** A successful monitor check is one decision, irrespective of its audience fan-out. */
function decisions(row: Row): Decision[] {
  const e = row.event, raw = object(e.evidence)
  if (e.status === 'error') return []
  const read = (d: Event): Decision => ({routing: ['auto', 'ask', 'escalate'].includes(String(d.routing)) ? String(d.routing) : 'unknown', engine: String(e.entry), reasons: Array.isArray(d.reasons)
    ? d.reasons.map(String) : [String(d.reason ?? 'unknown')], row})
  if (Array.isArray(raw.decisions)) return objects(raw.decisions).map(read)
  if (e.skill === 'credit' && Array.isArray(e.evidence))
    return objects(e.evidence).map(r => read(object(object(r.evidence).decision)))
  if (e.skill === 'monitor' && Array.isArray(raw.checked)) {
    const findings = objects(raw.findings)
    return raw.checked.map(key => {
      const matching = findings.filter(f => f.dedupeKey === key && f.severity !== 'info')
      let engine: string | null = null
      try {
        const [, , type, id, , market] = JSON.parse(String(key))
        const address = market || (type === 'market' ? id : undefined)
        engine = registry.find(entry => entry.chainId === raw.chainId && entry.address.toLowerCase() === String(address).toLowerCase())?.id ?? null
        // Some historical monitor evidence lacks chainId; the invoking entry supplies it.
        if (!engine) engine = registry.find(entry => entry.chainId === registry.find(entry => entry.id === e.entry)?.chainId && entry.address.toLowerCase() === String(address).toLowerCase())?.id ?? null
      } catch { /* Chain-wide/unparseable checks cannot be assigned to an engine. */ }
      return {routing: matching.length ? 'escalate' : 'auto', reasons: matching.map(f => String(f.reason)), row, engine}
    })
  }
  // Legacy aggregates preserve total/auto, but cannot split ask from escalation.
  // Inbox audiences and sticky conditions are not independent decisions.
  if (finite(e.decisions) && Number.isSafeInteger(e.decisions) && e.decisions >= 0 &&
      finite(e.automatic) && Number.isSafeInteger(e.automatic) && e.automatic >= 0 && e.automatic <= e.decisions) {
    const automatic = e.automatic
    return Array.from({length: e.decisions}, (_, index) => ({routing: index < automatic ? 'auto' : 'unknown', reasons: [], row, engine: String(e.entry)}))
  }
  return []
}

export function weeklyMeasures(events: Event[], week: string, minutes = defaultMinutes) {
  checkDeadline()
  weekBounds(week)
  for (const type of humanActionTypes)
    if (!finite(minutes[type]) || minutes[type] < 0) throw Error('invalid_minutes_configuration')
  const rows: Row[] = events.map((event, index) => ({event, index})).filter(({event}) =>
    ['supervisor_skill', 'servicing_question', 'human_action', 'inbox_source', 'inbox'].includes(String(event.kind)) &&
    (!String(event.scope ?? object(event.item).scope).startsWith('weekly-measures') || event.humanAction === 'acknowledgement')).map(({event, index}) => ({event, id: `${index}:${digest(event)}`,
    at: Number(event.finishedAt ?? event.at ?? object(event.item).updatedAt)}))
  const engines = sorted([...registry.map(e => e.id), ...rows.flatMap(({event}) =>
    typeof event.entry === 'string' ? [event.entry] : typeof object(event.item).scope === 'string' ? [String(object(event.item).scope)] : [])])
    .filter(id => id !== 'weekly-measures')
  const skillNames = [...skills, 'unknown']
  const allDecisions = rows.filter(r => r.event.kind === 'supervisor_skill').flatMap(decisions)

  // Keep the first recorded terminal response per condition incarnation. Projection updates,
  // acknowledgement and later clears must never move a sample into another week.
  const responses = new Map<string, {row: Row; at: number; ms: number; skill: string}>()
  const sources = new Map<string, Condition[]>()
  const priorItems = new Map<string, Item>()
  const humans: {row: Row; type: HumanAction; entry: string}[] = []
  const humanIds = new Set<string>()
  for (const row of rows) {
    checkDeadline()
    const e = row.event
    if (e.kind === 'inbox_source') sources.set(String(e.scope), e.conditions as Condition[])
    if (e.kind === 'human_action' && humanActionTypes.includes(e.action as HumanAction) && typeof e.id === 'string' && typeof e.entry === 'string' && !humanIds.has(e.id)) {
      humanIds.add(e.id)
      humans.push({row, type: e.action as HumanAction, entry: e.entry})
    }
    if (e.kind !== 'inbox') continue
    const item = e.item as Item
    const prior = priorItems.get(item.id)
    // New explicit acknowledgement markers count each actual command. Legacy rows count
    // only state transitions, never the copied acknowledged state on every reconciliation.
    if (e.humanAction === 'acknowledgement' || (e.humanAction === undefined && item.state === 'acknowledged' && prior?.state !== 'acknowledged'))
      humans.push({row, type: 'acknowledgement', entry: item.scope})
    priorItems.set(item.id, item)
    if (item.scope === 'weekly-measures') continue
    if (!finite(item.respondedAt) || item.respondedAt < item.createdAt) continue
    const key = `${item.scope}:${item.key}:${item.createdAt}`
    if (responses.has(key)) continue
    const contributors = [...sources].filter(([scope, conditions]) => scope.startsWith(`${item.scope}:`) &&
      conditions.some(c => c.key === item.key && c.audience === item.audience))
      .map(([scope]) => scope.split(':')[1].replace(/-error$/, ''))
    // Prefer explicit response attribution; historical shared/unknown sources stay unknown.
    const skill = item.responseSkill ?? (new Set(contributors).size === 1 ? contributors[0] : 'unknown')
    responses.set(key, {row, at: item.respondedAt, ms: item.respondedAt - item.createdAt,
      skill: skills.includes(skill as typeof skills[number]) ? skill : 'unknown'})
  }
  function period(label: string) {
    checkDeadline()
    const {start, end} = weekBounds(label)
    const within = (at: number) => at >= start && at < end
    const selected = rows.filter(r => within(r.at))
    const cycles = selected.filter(r => r.event.kind === 'supervisor_skill')
    const ds = allDecisions.filter(d => within(d.row.at))
    const qs = selected.filter(r => r.event.kind === 'servicing_question' && ['answered', 'routed'].includes(String(r.event.status)))
    const hs = humans.filter(h => within(h.row.at))
    const rs = [...responses.values()].filter(r => within(r.at))
    const metrics: Record<string, Figure> = {}
    const set = (key: string, value: number | null, evidence: Row[]) => {metrics[key] = figure(value, evidence)}
    function routing(key: string, data: Decision[]) {
      const evidence = data.map(d => d.row)
      const unknown = data.some(d => d.routing === 'unknown')
      for (const route of ['auto', 'ask', 'escalate', 'unknown']) {
        const available = data.length > 0 && (!unknown || route === 'auto' || route === 'unknown')
        set(`${key}.${route}`, available ? data.filter(d => d.routing === route).length : null, evidence)
      }
      set(`${key}.total`, data.length || null, evidence)
      set(`${key}.share`, data.length ? data.filter(d => d.routing === 'auto').length / data.length : null, evidence)
    }
    routing('automatic.all', ds)
    for (const skill of skills) routing(`automatic.skill.${skill}`, ds.filter(d => d.row.event.skill === skill))
    for (const engine of engines) routing(`automatic.engine.${engine}`, ds.filter(d => d.engine === engine))
    function questions(key: string, data: Row[]) {
      for (const status of ['answered', 'routed']) set(`${key}.${status}`, data.length ? data.filter(r => r.event.status === status).length : null, data)
      set(`${key}.total`, data.length || null, data)
      set(`${key}.share`, data.length ? data.filter(r => r.event.status === 'answered').length / data.length : null, data)
    }
    questions('questions.all', qs)
    for (const engine of engines) questions(`questions.engine.${engine}`, qs.filter(r => r.event.entry === engine))
    for (const skill of [...skillNames, 'all']) {
      const samples = rs.filter(r => skill === 'all' || r.skill === skill).sort((a, b) => a.ms - b.ms)
      const mid = Math.floor(samples.length / 2), evidence = samples.map(r => r.row)
      set(`responseMs.${skill}.median`, samples.length ? (samples[mid].ms + samples[Math.floor((samples.length - 1) / 2)].ms) / 2 : null, evidence)
      set(`responseMs.${skill}.worst`, samples.at(-1)?.ms ?? null, evidence)
    }
    for (const engine of engines) {
      const ops = cycles.filter(r => r.event.skill === 'ops' && r.event.entry === engine).sort((a, b) => a.at - b.at)
      const idle = (r?: Row) => r && r.event.idleShareBps !== null && r.event.idleShareBps !== undefined && Number.isFinite(Number(r.event.idleShareBps)) ? Number(r.event.idleShareBps) : null
      const valid = ops.filter(r => idle(r) !== null)
      set(`idleBps.${engine}.start`, idle(ops[0]), ops.slice(0, 1))
      set(`idleBps.${engine}.end`, idle(ops.at(-1)), ops.slice(-1))
      set(`idleBps.${engine}.average`, valid.length ? valid.reduce((n, r) => n + idle(r)!, 0) / valid.length : null, valid)
    }
    function human(key: string, data: typeof hs) {
      const evidence = data.map(h => h.row)
      set(`${key}.count`, data.length || null, evidence)
      set(`${key}.estimatedMinutes`, data.length ? data.reduce((n, h) => n + minutes[h.type], 0) : null, evidence)
      for (const type of humanActionTypes) set(`${key}.${type}`, data.length ? data.filter(h => h.type === type).length : null, evidence)
    }
    human('human.all', hs)
    for (const engine of engines) human(`human.engine.${engine}`, hs.filter(h => h.entry === engine))
    function cost(key: string, data: Row[], denominator: number) {
      const known = data.length > 0 && data.every(r => finite(object(r.event.modelUsage).calls) && finite(object(r.event.modelUsage).costUsd))
      const calls = known ? data.reduce((n, r) => n + Number(object(r.event.modelUsage).calls), 0) : null
      const usd = known ? data.reduce((n, r) => n + Number(object(r.event.modelUsage).costUsd), 0) : null
      set(`${key}.calls`, calls, data)
      set(`${key}.costUsd`, usd, data)
      set(`${key}.callsPerDecision`, calls !== null && denominator ? calls / denominator : null, data)
      set(`${key}.usdPerDecision`, usd !== null && denominator ? usd / denominator : null, data)
    }
    cost('cost.all', cycles, ds.length)
    for (const skill of skills) cost(`cost.skill.${skill}`, cycles.filter(r => r.event.skill === skill), ds.filter(d => d.row.event.skill === skill).length)
    for (const engine of engines) cost(`cost.engine.${engine}`, cycles.filter(r => r.event.entry === engine), ds.filter(d => d.row.event.entry === engine).length)
    const reasons = new Map<string, Row[]>()
    const add = (reason: string, row: Row) => reasons.set(reason, [...(reasons.get(reason) ?? []), row])
    for (const d of ds.filter(d => d.routing === 'escalate')) for (const reason of new Set(d.reasons)) add(reason, d.row)
    // Errors and guard/execution escalations without a matching decision are still operating exceptions.
    for (const row of cycles) {
      if (row.event.skill === 'monitor') for (const error of objects(object(row.event.evidence).errors)) add(`read:${error.check}:${error.reason}`, row)
      if (row.event.status === 'error') add(`skill_error:${row.event.skill}:${row.event.error}`, row)
      const decisionReasons = new Set(ds.filter(d => d.row === row && d.routing === 'escalate').flatMap(d => d.reasons))
      for (const key of new Set(objects(row.event.conditions).filter(c => c.type === 'escalation').map(c => String(c.key))))
        if (!decisionReasons.has(key) && ![...decisionReasons].some(reason => reason.split(':')[0] === key) && row.event.skill !== 'credit' && row.event.skill !== 'monitor') add(key, row)
    }
    return {metrics, reasons, questions: qs, cycles}
  }
  const previousWeek = isoWeek(weekBounds(week).start - 1)
  const current = period(week), previous = period(previousWeek)
  const compare = (a: Figure, b: Figure) => ({current: a, previous: b,
    change: {value: a.value !== null && b.value !== null ? a.value - b.value : null, entries: [...new Set([...a.entries, ...b.entries])]}})
  const metrics = Object.fromEntries(Object.keys(current.metrics).sort().map(key => [key, compare(current.metrics[key], previous.metrics[key])]))
  const reasons = sorted([...current.reasons.keys(), ...previous.reasons.keys()]).map(reason => {
    const a = current.reasons.get(reason) ?? [], b = previous.reasons.get(reason) ?? []
    return {reason, ...compare(figure(current.cycles.length ? a.length : null, a.length ? a : current.cycles), figure(previous.cycles.length ? b.length : null, b.length ? b : previous.cycles)),
      skills: sorted([...a, ...b].map(r => String(r.event.skill))),
      engines: sorted([...a, ...b].flatMap(row => {
        const matching = allDecisions.filter(d => d.row === row && d.routing === 'escalate' && d.reasons.includes(reason))
        return matching.length ? matching.flatMap(d => d.engine ? [d.engine] : []) : [String(row.event.entry)]
      })),
      newThisWeek: current.cycles.length && previous.cycles.length ? a.length > 0 && !b.length : null}
  }).sort((a, b) => (b.current.value ?? -1) - (a.current.value ?? -1) || (a.reason < b.reason ? -1 : 1))
  const questionReasons = sorted([...current.questions, ...previous.questions].filter(r => r.event.status === 'routed').map(r => String(r.event.reason ?? 'unknown')))
    .map(reason => {
      const a = current.questions.filter(r => r.event.status === 'routed' && (r.event.reason ?? 'unknown') === reason)
      const b = previous.questions.filter(r => r.event.status === 'routed' && (r.event.reason ?? 'unknown') === reason)
      return {reason, ...compare(figure(current.questions.length ? a.length : null, a.length ? a : current.questions), figure(previous.questions.length ? b.length : null, b.length ? b : previous.questions))}
    })
  checkDeadline()
  return {version: 'weekly-measures-v1' as const, week, previousWeek,
    period: {...weekBounds(week), timezone: 'UTC', endExclusive: true},
    minutesPerAction: Object.fromEntries(humanActionTypes.map(type => [type, minutes[type]])), metrics, escalationReasons: reasons, questionRouteReasons: questionReasons,
    limits: [
      'Observed supervisor journal only; absent observations are null, not zero. Changes are absolute differences, shares in fractions and idle in basis points.',
      'Historical aggregate-only nonautomatic decisions retain their total/auto counts but have unknown ask/escalate routing. Decision routing is not transaction execution. Monitor checks count once globally; per-engine routing uses their subject address. Chain-wide/unmapped checks are excluded from per-engine shares. Costs remain attributed to the invoking entry.',
      'Response samples use first local detection and recorded response, grouped in the response week. Reopened conditions restart; missing historical skill attribution is unknown.',
      'Idle start/end are first/last ops samples, not boundary balances. Average is unweighted over available samples.',
      'Human minutes are an estimate: recorded count times displayed configuration. No time is inferred from gaps. Signatures/reviews/answered routed questions require explicit human_action records; automatic answers and prepared transactions are not human steps.',
      'Model cost requires explicit modelUsage on every included cycle. Historical missing usage is unknown; rules-only cycles record zero. Gas, subscription allocation and unrecorded costs are excluded.',
    ]}
}
export type WeeklyReport = ReturnType<typeof weeklyMeasures>
export const weeklyJson = (report: WeeklyReport) => JSON.stringify(report, null, 2)
export { weeklyMarkdown } from './weekly-markdown'
/** Read-only, including a missing directory: never initializes a store or writes caches. */
export async function getWeeklyMeasures(week: string, root = process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor', minutes = defaultMinutes) {
  weekBounds(week)
  let text: string
  try { text = await readFile(join(root, 'cycles.jsonl'), 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; text = '' }
  return weeklyMeasures(text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)), week, minutes)
}
