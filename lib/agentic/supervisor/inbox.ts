import { digest } from '../ops/store'
import type { SupervisorStore } from '../ops/journal'
import type { Audience } from './registry'
export type Condition = {
  key: string
  audience: Audience
  recipient: string
  type: 'ask' | 'escalation' | 'prepared' | 'notice'
  title: string
  evidence: string[]
  expiresAt?: number
  operatorStep?: NonNullable<ReturnType<typeof import('../ops/band-remedy').bandRemedy>>
  transaction?: unknown
}
export type Item = Condition & {
  id: string
  scope: string
  createdAt: number
  updatedAt: number
  state: 'open' | 'acknowledged' | 'cleared' | 'expired'
  blocking: boolean
  responseSkill?: string
  respondedAt?: number
}
export type InboxEvent = { kind: 'inbox'; item: Item }
export function project(events: Record<string, unknown>[], now = Date.now()): Item[] {
  const items = new Map<string, Item>()
  for (const event of events)
    if (event.kind === 'inbox') {
      const item = event.item as Item
      items.set(item.id, item)
    }
  // Wallet submissions remain pending across expiry; only a verified successful receipt clears them.
  const submissions = new Map<string, Record<string, unknown>>()
  for (const event of events) if (event.kind === 'human_action' && event.action === 'signature')
    submissions.set(String(event.id), event)
  return [...items.values()].map(item => {
    const submission = submissions.get(digest({itemId: item.id, transaction: item.transaction}))
    if (submission?.status === 'done') return { ...item, state: 'cleared' as const, blocking: false }
    return item
  }).map((item) =>
    item.type === 'prepared' && submissions.get(digest({itemId: item.id, transaction: item.transaction}))?.status !== 'submitted' &&
    item.expiresAt !== undefined &&
    item.expiresAt <= now &&
    ['open', 'acknowledged'].includes(item.state)
      ? { ...item, state: 'expired', blocking: false }
      : item,
  )
}
export interface NotificationAdapter {
  notify(item: Item): Promise<void>
}
/** File outbox is a record of what WOULD be sent; no outbound integration. */
export class FileNotifications implements NotificationAdapter {
  constructor(private store: SupervisorStore) {}
  async notify(item: Item) {
    await this.store.append({
      kind: 'notification',
      itemId: item.id,
      audience: item.audience,
      recipient: item.recipient,
      title: item.title,
      state: item.state,
      at: item.updatedAt,
      delivery: 'would_send',
    })
  }
}
export async function reconcile(
  store: SupervisorStore,
  scope: string,
  conditions: Condition[],
  now: number,
  complete = true,
  adapter: NotificationAdapter = new FileNotifications(store),
  acted = false,
) {
  const release = await store.lock('inbox-projection')
  try {
    const events = await store.entries()
    const entry = scope.split(':')[0]
    const old = project(events, now)
    const sources = new Map<string, Condition[]>()
    for (const event of events)
      if (event.kind === 'inbox_source')
        sources.set(String(event.scope), event.conditions as Condition[])
    const merged = new Map<string, Condition>()
    if (!complete)
      for (const condition of sources.get(scope) ?? [])
        if (condition.type !== 'prepared')
          merged.set(`${condition.key}:${condition.audience}`, condition)
    for (const condition of conditions)
      merged.set(`${condition.key}:${condition.audience}`, condition)
    sources.set(scope, [...merged.values()])
    await store.append({ kind: 'inbox_source', scope, conditions: [...merged.values()], at: now })
    const desired = new Map<string, Condition>()
    for (const [source, rows] of sources)
      if (source.split(':')[0] === entry)
        for (const condition of rows) {
          const id = digest({ scope: entry, key: condition.key, audience: condition.audience })
          const previous = desired.get(id)
          desired.set(id, {
            ...condition,
            evidence: [...new Set([...(previous?.evidence ?? []), ...condition.evidence])],
          })
        }
    for (const [id, condition] of desired) {
      const persisted = project(events, 0).find((item) => item.id === id)
      const prior = old.find((item) => item.id === id)
      const active = prior && ['open', 'acknowledged'].includes(prior.state)
      // Expiry is terminal for this prepared identity, even while its source remains recorded.
      const expired = condition.expiresAt !== undefined && condition.expiresAt <= now
      const item: Item = {
        ...condition,
        id,
        scope: entry,
        createdAt: active || (expired && prior) ? prior!.createdAt : now,
        updatedAt: now,
        state: active ? prior.state : 'open',
        blocking: ['ask', 'escalation', 'prepared'].includes(condition.type),
        respondedAt: active ? prior.respondedAt : undefined,
        responseSkill: active ? prior.responseSkill : undefined,
      }
      if (condition.type === 'escalation' && item.respondedAt === undefined) {
        item.respondedAt = now
        item.responseSkill = scope.split(':')[1]?.replace(/-error$/, '')
      }
      if (expired) {
        item.state = 'expired'
        item.blocking = false
      }
      await store.append({ kind: 'inbox', item })
      if (!persisted || persisted.state !== item.state || persisted.title !== item.title)
        await adapter.notify(item)
    }
    for (const prior of old.filter(
      (item) =>
        item.scope === entry &&
        !desired.has(item.id) &&
        ['open', 'acknowledged'].includes(item.state),
    )) {
      const item: Item = {
        ...prior,
        state: 'cleared',
        blocking: false,
        updatedAt: now,
        respondedAt: prior.respondedAt ?? (acted ? now : undefined),
        responseSkill: prior.responseSkill ?? (acted ? scope.split(':')[1]?.replace(/-error$/, '') : undefined),
      }
      await store.append({ kind: 'inbox', item })
      await adapter.notify(item)
    }
  } finally {
    await release()
  }
}
export async function acknowledge(store: SupervisorStore, id: string, now = Date.now(), actor?: string) {
  const release = await store.lock('inbox-projection')
  try {
    const item = project(await store.entries(), now).find((item) => item.id === id)
    if (!item || !['open', 'acknowledged'].includes(item.state)) throw Error('active_item_required')
    await store.append({ kind: 'inbox', humanAction: 'acknowledgement', ...(actor ? { actor } : {}), item: { ...item, state: 'acknowledged', updatedAt: now } })
  } finally {
    await release()
  }
}
