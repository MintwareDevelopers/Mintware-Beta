import { randomUUID } from 'node:crypto'
import { getServiceClient } from '../../web2/supabase'
import { digest, json } from './store'
import type { JournalRead, SupervisorStore } from './journal'

export const MAX_EVENT_BYTES = 262144
export type JournalRpc = (name: string, args: Record<string, unknown>) => PromiseLike<{
  data: unknown; error: { message: string } | null
}>

/** Normalize exactly as JSONL does before fingerprinting. No credentials in event metadata. */
export function journalEvent(event: unknown) {
  const serialized = json(event)
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > MAX_EVENT_BYTES)
    throw Error('agentic_event_size_limit')
  const payload = JSON.parse(serialized)
  if (!payload || Array.isArray(payload) || typeof payload !== 'object' ||
    typeof payload.kind !== 'string' || !payload.kind || payload.kind.startsWith('_journal_'))
    throw Error('agentic_event_invalid')
  return { payload, digest: digest(payload) }
}

/** Service-only journal. root is still the scratch/cache directory used by skill adapters. */
export class SupabaseOpsStore implements SupervisorStore {
  readonly backend = 'supabase' as const
  constructor(readonly root = 'tmp/agentic-supervisor', private readonly rpc: JournalRpc =
    (name, args) => getServiceClient().rpc(name, args)) {
    if (typeof window !== 'undefined') throw Error('agentic_store_server_only')
  }
  private async call(name: string, args: Record<string, unknown>) {
    const { data, error } = await this.rpc(name, args)
    if (error) throw Error(`agentic_store: ${error.message}`)
    return data
  }
  async append(event: unknown) {
    const {payload, digest} = journalEvent(event)
    await this.call('agentic_ops_append', {p_payload: payload, p_digest: digest})
  }
  async entries(options: JournalRead = {}): Promise<Record<string, unknown>[]> {
    const latestRuns = options.latestRuns ?? 100
    if (!Number.isInteger(latestRuns) || latestRuns < 1 || latestRuns > 500)
      throw Error('agentic_read_limit_invalid')
    if (options.since !== undefined && !Number.isFinite(Date.parse(options.since)))
      throw Error('agentic_read_since_invalid')
    const data = await this.call('agentic_ops_entries', {
      p_latest_runs: latestRuns, p_since: options.since ?? null,
    })
    if (!Array.isArray(data)) throw Error('agentic_journal_response_invalid')
    return data
  }
  async lock(key: string) {
    const token = randomUUID()
    await this.call('agentic_ops_lock', {p_key: key, p_token: token, p_release: false})
    return async () => {
      await this.call('agentic_ops_lock', {p_key: key, p_token: token, p_release: true})
    }
  }
}
