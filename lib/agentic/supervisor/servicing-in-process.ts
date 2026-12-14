import type { SupervisorStore } from '../ops/journal'
import { checkpointSchema, type Checkpoint, type ScanCache } from '../servicing/scan'
import { getMarketReport, servicingResult } from '../servicing/service'
import type { Entry } from './registry'
import type { RunOptions } from './adapters'
import { inProcessBudget } from './budget'

/** Persist complete chunks, not an ever-growing report. The existing journal retains 14 days. */
export function hostedScanCache(store: SupervisorStore, entry: string): ScanCache {
  let previous: Checkpoint | undefined
  return {
    reset() { previous = undefined },
    async load() {
      const chunks = (await store.entries()).filter(e => e.kind === 'servicing_checkpoint' && e.entry === entry)
      let combined: Checkpoint | undefined
      for (const row of chunks) {
        const chunk = checkpointSchema.parse(row.checkpoint)
        if (row.reset === true || !combined || chunk.binding !== combined.binding || BigInt(chunk.from) !== BigInt(combined.through) + 1n)
          combined = chunk
        else combined = { ...chunk, from: combined.from, events: [...combined.events, ...chunk.events] }
      }
      previous = combined
      return combined
    },
    async save(value) {
      const continues = previous && previous.binding === value.binding && BigInt(previous.through) < BigInt(value.through) && BigInt(previous.through) >= BigInt(value.from)
      const from = continues ? String(BigInt(previous!.through) + 1n) : value.from
      await store.append({kind: 'servicing_checkpoint', entry, reset: !continues, checkpoint: {...value, from,
        events: value.events.filter(e => BigInt(e.citation.block) >= BigInt(from))}})
      previous = value
    },
  }
}
export async function servicingInProcess(entry: Entry, options: RunOptions, store: SupervisorStore, budget: number) {
  return inProcessBudget(async () => {
    if (process.env.AGENTIC_MONITOR_TENANT_ID) throw Error('supervisor_requires_local_file_mode_unset_monitor_tenant')
    const report = await getMarketReport(entry.id, {...options, journalStore: store, scanCache: hostedScanCache(store, entry.id)})
    if (!report.activity) throw Error('servicing_event_history_unavailable')
    return servicingResult(entry, report)
  }, budget, 'servicing_timeout')
}
