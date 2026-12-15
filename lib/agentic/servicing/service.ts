import { supervisorStore } from '../supervisor/store'
import { deadlineClient } from '../supervisor/budget'
import type { ScanCache } from './scan'
import type { SupervisorStore } from '../ops/journal'
import { redemptionConditions } from '../monitor/redemption'
import type { RedemptionWatch } from '../redemption/read'
import { attachNav } from '../nav/servicing'
import { join } from 'node:path'
import { digest } from '../ops/store'
import type { Address, PublicClient } from 'viem'
import { agenticChains, assertLocalForkRpc } from '../chains'
import { rpcClient } from '../ops/state'
import { registry, type Entry } from '../supervisor/registry'
import type { Result } from '../supervisor/adapters'
import { readReport, reportMarkdown, type Report } from './report'

/** First block at/after the weekly boundary, inclusive through the pinned head. */
export async function weekStart(client: PublicClient, head: bigint, timestamp: bigint) {
  let lo = 0n, hi = head
  const target = timestamp - 7n*24n*60n*60n
  // Bracket from recent history: genesis-wide bisection needlessly probes pruned
  // blocks even when the provider has the entire requested week available.
  for (let distance = 4096n; ; distance *= 2n) {
    lo = head > distance ? head-distance : 0n
    if ((await client.getBlock({blockNumber:lo})).timestamp < target || lo === 0n) break
    hi = lo
  }
  while (lo < hi) {
    const mid = (lo+hi)/2n
    if ((await client.getBlock({blockNumber:mid})).timestamp < target) lo = mid+1n
    else hi = mid
  }
  return lo
}
export function servicingCacheFile(entry: Entry, root: string, fork?: string) {
  const chain = agenticChains[entry.chainId]
  return join(root,'servicing-cache',`${digest({entry:entry.id,chain:entry.chainId,address:entry.address,hook:entry.hook ?? null,source:fork ?? process.env[chain.rpcEnvVar] ?? chain.rpcUrl})}.json`)
}
export async function getMarketReport(entryId: string, options: { fromBlock?: bigint; throughBlock?: bigint; wallet?: Address; fork?: string; root?: string; client?: PublicClient; cache?: boolean; scanCache?: ScanCache; journalStore?: SupervisorStore; redemptionWatches?: RedemptionWatch[] } = {}) {
  const entry = registry.find(e => e.id === entryId && e.kind !== 'card_fixture')
  if (!entry) throw Error('registered_engine_required')
  const fork = options.fork ? assertLocalForkRpc(options.fork) : undefined
  const client = deadlineClient(options.client ?? rpcClient(entry.chainId, { fork }))
  const head = await client.getBlock(options.throughBlock === undefined ? {} : {blockNumber:options.throughBlock})
  let journal: Record<string,unknown>[]|null = null
  try {
    const rows = await (options.journalStore ?? supervisorStore(process.env.AGENTIC_STORE ?? 'local', options.root ?? process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor')).entries()
    if (rows.length) journal = rows
  } catch { /* Unknown is not a zero. */ }
  const report = await readReport({entry,client,scanCache:options.scanCache,redemptionWatches:options.redemptionWatches,fromBlock:options.fromBlock ?? await weekStart(client,head.number!,head.timestamp),throughBlock:head.number!,wallet:options.wallet,journal,fork,cacheFile:options.cache ? servicingCacheFile(entry, options.root ?? 'tmp/agentic-supervisor', fork) : undefined})
  return attachNav(report, options.journalStore ?? supervisorStore(process.env.AGENTIC_STORE ?? 'local', options.root ?? process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor'), client, entry.hook)
}
export function servicingResult(entry: Entry, report: Report): Result {
  if (entry.id !== report.entry) throw Error('report_entry_mismatch')
  const navConditions: Result['conditions'] = report.administratorNav?.value.issues.length ? [{ key: 'nav-check', audience: 'issuer', recipient: entry.owners.issuer, type: 'escalation', title: `Administrator NAV requires review: ${report.administratorNav.value.issues.join(', ')}`, evidence: [report.administratorNav.value.sourceHash] }] : []
  return {conditions:[...redemptionConditions(entry,report.redemptions ?? []),...navConditions, {key:'servicing-report',audience:'issuer',recipient:entry.owners.issuer,type:'notice',title:reportMarkdown(report),evidence:[`servicing:${report.entry}:${report.period.throughBlock}`]}],decisions:1,automatic:1,complete:true,actionsTaken:0,evidence:report}
}
