// Mintware OS: turn the append-only operations journal into what an operator reads. Pure functions over
// journal rows, so every screen shows recorded facts only. Wording is plain; unknown text is never echoed raw.
import { project, type Item } from '../supervisor/inbox'
import { alertMarket, alertTitle } from '../supervisor/alert-model'
import { digest } from '../ops/store'
import { agents, eventTime, type Event } from '../console/operations'

/** How often the supervisor is meant to run (GitHub schedule, every 15 minutes). */
export const RUN_EVERY_MS = 15 * 60_000
const DAY = 86_400_000
/** What each agent may do, in plain words. Limits come from the console's roster; this is only how they read. */
const PLAIN: Record<string, string> = {
  intake: 'Reads an issuer’s documents and fills in facts it can cite. A person reviews them.',
  wrap: 'Checks a wrapped asset’s holding and exit terms, and prepares a package for sign-off.',
  ops: 'Watches each market’s idle money and prices, and prepares steps. A person approves before anything is sent.',
  monitor: 'Checks prices and pool depth. It flags problems; it can’t fix them or move money.',
  journey: 'Prepares exact amounts for someone putting money in. They sign it themselves.',
  servicing: 'Answers questions from stored records. Anything it can’t answer goes to a person.',
  credit: 'Watches credit health and raises problems. It can’t lend or decide credit.',
}

export type NeedsYou = {
  id: string; kind: 'problem' | 'step' | 'question'; title: string; detail: string; market: string; scope: string
  since: number; acknowledged: boolean; who: string; reviewHref?: string
}
export type FeedItem = { at: number; tone: 'agent' | 'person' | 'problem' | 'cleared' | 'step'; title: string; detail: string; market?: string }
export type AgentRow = { id: string; name: string; limit: string; lastRun: number | null; runs24h: number; problems24h: number; lastStatus: string | null }
export type MarketRow = { scope: string; name: string; engine: string | null; chainId: number | null; lastCheck: number | null; open: number; lastStatus: string | null }
export type RecordRow = { at: number; kind: string; who: string; what: string; market?: string; proof?: string }
export type Schedule = { lastRun: number | null; runs24h: number; expected24h: number; onTime: boolean; recent: { at: number; unfinished: number }[] }
export type OsData = { now: number; needsYou: NeedsYou[]; notices: NeedsYou[]; feed: FeedItem[]; agents: AgentRow[]; markets: MarketRow[]; records: RecordRow[]; schedule: Schedule; windowStart: number | null }

const WHO: Record<string, string> = { operations: 'Operations', engineer: 'An engineer', owner_signer: 'The owner', org_admin: 'The organisation admin', issuer: 'The issuer' }
const who = (audience: string) => WHO[audience] ?? 'A person'
const SKILL: Record<string, string> = { monitor: 'Monitoring', ops: 'Engine operations', appraisal: 'Appraisal', cardops: 'Card operations', servicing: 'Servicing', credit: 'Credit health' }
const skillName = (s: unknown) => (typeof s === 'string' && SKILL[s]) || 'An agent'
const STEP: Record<string, string> = {
  idle_above_exit_target: 'Put idle money to work: more is sitting idle than the market needs for exits',
}
/** A prepared step's title is often a code; say what it is. */
export function stepTitle(item: Pick<Item, 'title' | 'key'>) {
  if (STEP[item.title]) return STEP[item.title]
  if (STEP[item.key]) return STEP[item.key]
  if (/^Prepared operator step for /.test(item.title)) return 'A prepared step is ready to review'
  return 'A prepared step is ready to review'
}
/** Notices are informational; keep only code-owned phrasing, otherwise a safe summary. */
export function noticeTitle(title: string) {
  if (title.startsWith('No reserve configured')) return 'No reserve is set for this market. Nothing to do.'
  if (title.startsWith('Servicing scan pending')) return 'Servicing is still catching up on this market’s history.'
  if (title.startsWith('Card program uses recorded fixture')) return 'The card program uses test balances only.'
  return 'An agent left a note for this market.'
}

function toNeed(item: Item): NeedsYou {
  const kind = item.type === 'prepared' ? 'step' : item.type === 'ask' ? 'question' : 'problem'
  const title = kind === 'step' ? stepTitle(item) : alertTitle(item.title)
  const detail = kind === 'step' ? 'An agent prepared this. Check it and approve it, or leave it to expire.'
    : kind === 'question' ? 'An agent is waiting for an answer before it can continue.'
    : 'New money may be held back until this is fixed. People can still take money out.'
  return {
    id: item.id, kind, title, detail, market: alertMarket(item.scope), scope: item.scope, since: item.createdAt,
    acknowledged: item.state === 'acknowledged', who: who(item.audience),
    reviewHref: kind === 'step' ? `/app/agentic/console/review/${digest({ itemId: item.id, transaction: item.transaction })}` : undefined,
  }
}

/** Every inbox item's history: when it first appeared and when it cleared, from the inbox rows in order. */
function transitions(events: Event[]) {
  const seen = new Map<string, string>(), out: FeedItem[] = []
  for (const e of events) {
    if (e.kind !== 'inbox' || !e.item) continue
    const item = e.item as Item, prev = seen.get(item.id), at = item.updatedAt ?? item.createdAt
    seen.set(item.id, item.state)
    if (item.type === 'notice' || prev === item.state || !Number.isFinite(at)) continue
    const market = alertMarket(item.scope)
    if (item.state === 'open' && prev === undefined) {
      if (item.type === 'prepared') out.push({ at, tone: 'step', title: stepTitle(item), detail: 'Prepared by an agent for a person to approve', market })
      else out.push({ at, tone: 'problem', title: alertTitle(item.title), detail: `${who(item.audience)} needs to look at this`, market })
    } else if (item.state === 'cleared' && item.type !== 'prepared') out.push({ at, tone: 'cleared', title: 'Problem cleared', detail: alertTitle(item.title), market })
    else if (item.state === 'expired' && item.type === 'prepared') out.push({ at, tone: 'step', title: 'Prepared step expired unused', detail: stepTitle(item), market })
  }
  return out
}

/** A check that errored, or stopped partway (for example a timeout), didn't finish. */
export const unfinished = (x: Record<string, unknown>) => x.status === 'error' || (typeof x.error === 'string' && x.error.length > 0)

function runs(events: Event[]) {
  return events.filter((e) => e.kind === 'supervisor_run' && Number.isFinite(e.finishedAt ?? e.startedAt))
}

export function buildOs(events: Event[], now = Date.now()): OsData {
  const items = project(events, now)
  const open = items.filter((i) => ['open', 'acknowledged'].includes(i.state))
  const needsYou = open.filter((i) => i.blocking).map(toNeed).sort((a, b) => (a.kind === 'problem' ? 0 : 1) - (b.kind === 'problem' ? 0 : 1) || b.since - a.since)
  const notices = open.filter((i) => !i.blocking && i.type === 'notice').map((i) => ({ ...toNeed(i), title: noticeTitle(i.title), detail: 'For information. Nothing needs doing.' }))

  const runRows = runs(events)
  const feed: FeedItem[] = [...transitions(events)]
  for (const r of runRows) {
    const list = Array.isArray(r.runs) ? (r.runs as Record<string, unknown>[]) : []
    const failed = list.filter(unfinished).length, markets = new Set(list.map((x) => x.entry)).size
    feed.push({ at: r.finishedAt ?? r.startedAt, tone: failed ? 'problem' : 'agent', title: failed ? `Agents ran; ${failed} check${failed > 1 ? 's' : ''} didn’t finish` : 'Agents ran, all checks finished',
      detail: `${list.length} checks across ${markets} market${markets === 1 ? '' : 's'}` })
  }
  for (const e of events) {
    if (e.kind === 'human_action' && e.action === 'signature' && e.status === 'done') feed.push({ at: e.verifiedAt ?? e.at, tone: 'person', title: 'A person approved a prepared step', detail: 'Signed, sent and confirmed on the network', market: alertMarket(String(e.entry ?? '')) })
    if (e.kind === 'human_action' && e.action === 'signature' && e.status === 'failed') feed.push({ at: e.at, tone: 'problem', title: 'An approved step failed on the network', detail: 'Nothing else was sent', market: alertMarket(String(e.entry ?? '')) })
    if (e.kind === 'inbox' && e.humanAction === 'acknowledgement') feed.push({ at: eventTime(e), tone: 'person', title: 'A person acknowledged a problem', detail: 'It stays open until the agent sees it fixed' })
  }
  feed.sort((a, b) => b.at - a.at)

  const skills = events.filter((e) => e.kind === 'supervisor_skill')
  const agentRows: AgentRow[] = agents.filter((a) => skills.some((s) => (a.skills as readonly string[]).includes(s.skill))).map((a) => {
    const mine = skills.filter((s) => (a.skills as readonly string[]).includes(s.skill)).sort((x, y) => eventTime(y) - eventTime(x))
    const day = mine.filter((s) => eventTime(s) >= now - DAY)
    return { id: a.id, name: a.name, limit: PLAIN[a.id] ?? a.limit, lastRun: mine[0] ? eventTime(mine[0]) : null, runs24h: day.length, problems24h: day.filter(unfinished).length, lastStatus: mine[0]?.status ?? null }
  })

  const scopes = [...new Set(skills.map((s) => s.entry).filter((x): x is string => typeof x === 'string' && x !== 'card-fixture'))]
  const marketRows: MarketRow[] = scopes.map((scope) => {
    const mine = skills.filter((s) => s.entry === scope).sort((x, y) => eventTime(y) - eventTime(x))
    const monitor = mine.find((s) => s.skill === 'monitor')
    return { scope, name: alertMarket(scope), engine: typeof mine[0]?.engine === 'string' ? mine[0].engine : null, chainId: Number.isFinite(mine[0]?.chainId) ? mine[0].chainId : null,
      lastCheck: monitor ? eventTime(monitor) : null, open: needsYou.filter((n) => n.scope === scope).length, lastStatus: monitor?.status ?? null }
  })

  const records: RecordRow[] = []
  for (const e of events) {
    if (e.kind === 'human_action') records.push({ at: e.verifiedAt ?? e.at, kind: 'Approval', who: actor(e.actor), what: e.status === 'done' ? 'Approved a prepared step; confirmed on the network' : e.status === 'failed' ? 'Approved a prepared step; it failed on the network' : 'Approved a prepared step; sent to the network', market: alertMarket(String(e.entry ?? '')), proof: typeof e.txHash === 'string' ? e.txHash : undefined })
    else if (e.kind === 'inbox' && e.humanAction === 'acknowledgement') records.push({ at: eventTime(e), kind: 'Acknowledgement', who: actor(e.actor), what: 'Acknowledged a problem' })
    else if (e.kind === 'supervisor_run') { const list = Array.isArray(e.runs) ? e.runs : []; records.push({ at: e.finishedAt ?? e.startedAt, kind: 'Agent run', who: 'Agents', what: `${list.length} checks, ${list.filter(unfinished).length} didn’t finish` }) }
    else if (e.kind === 'alert_delivery') records.push({ at: e.at, kind: 'Alert', who: 'Agents', what: e.status === 'delivered' ? 'Sent an alert to the team channel' : 'Tried to send an alert; it did not go through' })
  }
  records.sort((a, b) => b.at - a.at)

  const day = runRows.filter((r) => (r.finishedAt ?? r.startedAt) >= now - DAY)
  const lastRun = runRows.length ? Math.max(...runRows.map((r) => r.finishedAt ?? r.startedAt)) : null
  const times = events.map(eventTime).filter(Number.isFinite)
  return {
    now, needsYou, notices, feed: feed.slice(0, 80), agents: agentRows, markets: marketRows, records,
    schedule: { lastRun, runs24h: day.length, expected24h: DAY / RUN_EVERY_MS, onTime: lastRun != null && now - lastRun <= 2 * RUN_EVERY_MS,
      recent: day.map((r) => ({ at: r.finishedAt ?? r.startedAt, unfinished: (Array.isArray(r.runs) ? r.runs : []).filter(unfinished).length })).sort((a, b) => a.at - b.at) },
    windowStart: times.length ? Math.min(...times) : null,
  }
}

/** Never print raw identifiers people typed or tokens; a person is "A person", a scripted step says so. */
function actor(raw: unknown) {
  if (typeof raw !== 'string' || !raw) return 'A person'
  if (raw.startsWith('claude:')) return 'Claude, on the owner’s instruction'
  if (raw.startsWith('did:privy:')) return 'An operator'
  return 'A person'
}
