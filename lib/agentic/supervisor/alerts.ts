import type { SupervisorStore } from '../ops/journal'
import type { Entry } from './registry'
import { ALERT_BATCH, alertText, pendingAlerts, type AlertDelivery } from './alert-model'

type AlertEnv = Record<string, string | undefined>
export function alertWebhook(env: AlertEnv): string | undefined {
  if (env.AGENTIC_ALERTS_ENABLED !== 'true' || !env.AGENTIC_ALERT_WEBHOOK_URL) return
  try {
    const url = new URL(env.AGENTIC_ALERT_WEBHOOK_URL)
    if (url.protocol !== 'https:' || !['hooks.slack.com', 'discord.com', 'discordapp.com'].includes(url.hostname) ||
      url.username || url.password || url.port || url.hash || url.search) return
    const path = url.hostname === 'hooks.slack.com' ? /^\/services\/[^/]+\/[^/]+\/[^/]+$/ : /^\/api\/webhooks\/\d+\/[^/]+\/slack$/
    if (!path.test(url.pathname)) return
    return url.href
  } catch { return }
}

/** One shared lock covers CLI and serverless callers; no recipient, URL, body or exception is persisted. */
export async function deliverAlerts(store: SupervisorStore, entries: Pick<Entry, 'id'>[], options: {
  env?: AlertEnv; fetch?: typeof fetch; now?: () => number; deadline?: number
} = {}) {
  const url = alertWebhook(options.env ?? process.env)
  if (!url) return
  const now = options.now ?? Date.now
  const deadline = Math.min(options.deadline ?? Infinity, now() + 20000)
  let release: () => Promise<void>
  try { release = await store.lock('alert-delivery') }
  catch { return } // Another dispatcher or an unavailable journal: never send without the lock.
  try {
    const pending = pendingAlerts(await store.entries(), now()).filter(p => entries.some(e => e.id === p.item.scope))
    const batch = pending.slice(0, ALERT_BATCH)
    for (const [index, candidate] of batch.entries()) {
      if (deadline - now() < 2500) break
      const {item, kind, attempts} = candidate
      const record: AlertDelivery = {kind: 'alert_delivery', itemId: item.id, alertKind: kind,
        status: 'failed', attempts: attempts + 1, at: now(), retryable: false, reason: 'unconfirmed'}
      // Durable intent before I/O prevents duplicate sends after a crash or lost response.
      // Plain webhooks have no idempotency key: ambiguous outcomes require human inspection.
      await store.append(record)
      let response: Response
      try {
        response = await (options.fetch ?? fetch)(url, {
          method: 'POST', headers: {'Content-Type': 'application/json'}, redirect: 'error',
          signal: AbortSignal.timeout(2000),
          body: JSON.stringify({text: alertText(item, kind, item.scope, index === batch.length - 1 ? pending.length - batch.length : 0)}),
        })
      } catch { continue } // Intent remains unconfirmed; never retain exception text (it may contain the URL).
      await store.append({...record, status: response.ok ? 'delivered' : 'failed',
        retryable: !response.ok, reason: response.ok ? undefined : 'rejected', at: now()})
      // Response bodies can contain secrets and are not needed for status.
      await response.body?.cancel().catch(() => {})
    }
  } catch { throw Error('alert_delivery_unavailable') }
  finally { await release() }
}
