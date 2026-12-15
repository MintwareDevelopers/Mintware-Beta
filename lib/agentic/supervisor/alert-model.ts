import { project, type Item } from './inbox'

export const ALERT_ATTEMPTS = 3
export const ALERT_BATCH = 10
export const ALERT_CONSOLE = 'https://mintware.finance/app/agentic/console'
export type AlertKind = 'new' | 'cleared'
export type AlertDelivery = {
  kind: 'alert_delivery'; itemId: string; alertKind: AlertKind
  status: 'delivered' | 'failed'; attempts: number; at: number
  retryable: boolean
  reason?: 'unconfirmed' | 'rejected'
}
export function deliveries(events: Record<string, unknown>[]) {
  const result = new Map<string, AlertDelivery>()
  for (const event of events) if (event.kind === 'alert_delivery') {
    const row = event as AlertDelivery
    result.set(`${row.itemId}:${row.alertKind}`, row)
  }
  return result
}

// Titles can contain RPC exceptions, issuer prose and arbitrary payloads. Only code-owned
// phrases leave the journal. Unknown titles get a safe summary, never regex-only redaction.
const titles = new Set([
  'Reserve read failed on three consecutive attempts; headroom is unknown.',
  'Pool price differs too far from the approved mark; deployment is stopped.',
  'Pool depth cannot support the proposed deployment within the slippage limit.',
  'Price feed is stale — trading may be paused',
  'Pool price is outside the permitted band — deposits will revert',
  'Market state or identity changed — preparation is blocked',
  'Wallet permission was removed — re-check with the issuer before signing',
  'Appraisal is stale — new risk is blocked; exit availability depends on the grace window',
  'Token identity changed — issuer review is required',
  'Documents changed — some facts are being re-reviewed',
  'Test escalation: please verify alert delivery.',
])
export function alertTitle(title: string) {
  if (titles.has(title)) return title
  if (/^(monitor|ops|appraisal|cardops|credit|servicing) stopped:/.test(title))
    return `${title.split(' ')[0]} stopped; a person needs to review the console.`
  if (title.startsWith('Monitoring read failed:')) return 'Monitoring could not complete a read.'
  if (title.startsWith('Action stopped:')) return 'An agent action stopped before completion.'
  if (title.startsWith('Funding prerequisite could not be checked:')) return 'Funding prerequisites could not be checked.'
  if (title.startsWith('Critical wrapper risk:')) return 'Critical wrapper risk requires issuer review.'
  if (title.startsWith('Pool price ')) return 'Pool price differs from the approved mark; deployment is stopped.'
  if (title.startsWith('Pool depth falls short ')) return 'Pool depth cannot support deployment within the slippage limit.'
  if (title.startsWith('Appraisal grace expired ')) return 'Appraisal grace expired; owner action is required.'
  return 'An agent needs a person to resolve a blocker. Review the console for details.'
}
const markets: Record<string, string> = {
  'base-engine': 'Base Sepolia market', 'robinhood-engine': 'Robinhood testnet market',
  'rwa-engine': 'Base Sepolia RWA market', 'card-fixture': 'Card test fixture',
}
export function alertMarket(scope: string) {
  return markets[scope] ?? 'Agent market'
}
export function alertText(item: Item, kind: AlertKind, engine: string, more = 0) {
  // engine is supplied by the validated registry, never by inbox recipients or evidence.
  const safeEngine = /^[a-z][a-z0-9-]{0,79}$/.test(engine) ? engine : 'unavailable'
  return `${kind === 'new' ? 'New escalation' : 'Escalation cleared'} · ${alertMarket(item.scope)}\n${alertTitle(item.title)}\nEngine: ${safeEngine}\n${ALERT_CONSOLE}${more > 0 ? `\n+${more} more alerts waiting for a later run.` : ''}`
}
export function pendingAlerts(events: Record<string, unknown>[], now = Date.now()) {
  const history = deliveries(events)
  const pending: {item: Item; kind: AlertKind; attempts: number}[] = []
  for (const item of project(events, now).filter(i => i.type === 'escalation')) {
    const opened = history.get(`${item.id}:new`)
    // Do not send stale, never-announced escalations, or clear notices before their new notice.
    const kind = item.state === 'cleared' ? (opened?.status === 'delivered' ? 'cleared' : null) :
      ['open', 'acknowledged'].includes(item.state) ? 'new' : null
    if (!kind) continue
    const prior = history.get(`${item.id}:${kind}`)
    if (prior?.status === 'delivered' || (prior && (!prior.retryable || prior.attempts >= ALERT_ATTEMPTS))) continue
    pending.push({item, kind, attempts: prior?.attempts ?? 0})
  }
  return pending.sort((a, b) => a.item.createdAt - b.item.createdAt || a.item.id.localeCompare(b.item.id))
}
export function consoleAlerts(events: Record<string, unknown>[], now = Date.now()) {
  const history = deliveries(events)
  return project(events, now).filter(i => i.type === 'escalation' && i.state === 'open')
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .map(item => {
      const row = history.get(`${item.id}:new`)
      const delivery = !row ? 'Not sent' : row.status === 'delivered' ? 'Delivered' :
        row.reason === 'unconfirmed' ? 'Delivery unconfirmed — check the channel' :
        row.attempts >= ALERT_ATTEMPTS ? 'Failed — retry limit reached' : 'Failed — retry next run'
      return {id: item.id, title: alertTitle(item.title), market: alertMarket(item.scope), createdAt: item.createdAt, delivery}
    })
}
