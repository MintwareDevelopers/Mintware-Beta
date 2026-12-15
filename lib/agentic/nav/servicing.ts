import { parseAbi, type PublicClient, type Address } from 'viem'
import { priceWad } from '../appraisal/report'
import type { Report } from '../servicing/report'
import { OpsStore } from '../ops/store'
import { approvedHistory, readBacking } from './service'
export type NavSummary = { assetId: string; navPerUnit: string; totalNav: string; currency: string; asOf: number; sourceHash: string; sourceUrl: string; administrator: string; appraisalTick: number | null; deviationBps: string | null; daysToNextReport: number; stale: boolean; issues: string[] }
/** No fallback to rejected submissions or an engine's unrelated aggregate NAV. */
export async function attachNav(report: Report, store: Pick<OpsStore, 'entries'>, client?: PublicClient, hook?: string): Promise<Report> {
  const history = await approvedHistory(store, report.engine, report.chainId, report.period.throughTimestamp)
  const latest = history.at(-1)
  if (!latest) return report
  const r = latest.approved.report
  const remaining = r.asOf + latest.policy.cadenceSecs - report.period.throughTimestamp
  const issues: string[] = remaining < 0 ? ['nav_stale'] : []
  let appraisalTick: number | null = null, deviationBps: string | null = null
  if (client && hook) {
    const blockNumber = BigInt(report.period.throughBlock)
    const backing = await readBacking(client, { hook: hook as Address, block: report.period.throughBlock, blockHash: report.period.blockHash }, latest.policy)
    if (backing.supply !== r.units || BigInt(backing.backing) < BigInt(r.units)) issues.push('nav_backing_shortfall_or_units_mismatch')
    const read = (functionName: 'appraisalTick' | 'quoteIsCurrency0') => client.readContract({ address: hook as Address, abi: parseAbi(['function appraisalTick() view returns (int24)', 'function quoteIsCurrency0() view returns (bool)']), functionName, blockNumber })
    const [tick, order, decimals] = await Promise.all([read('appraisalTick'), read('quoteIsCurrency0'), client.readContract({ address: latest.policy.wrapper as Address, abi: parseAbi(['function decimals() view returns (uint8)']), functionName: 'decimals', blockNumber })])
    appraisalTick = Number(tick)
    const mark = priceWad(appraisalTick, decimals, report.state.value.quoteDecimals, Boolean(order))
    const nav = BigInt(r.navPerUnit) * 10n ** BigInt(18 - report.state.value.quoteDecimals)
    const difference = nav > mark ? nav - mark : mark - nav
    deviationBps = mark ? String(difference * 10000n / mark) : null
    if (!mark || difference * 10000n > mark * BigInt(latest.policy.deviationBps)) issues.push('nav_appraisal_deviation')
    if ((await client.getBlock({ blockNumber })).hash !== report.period.blockHash) throw Error('nav_servicing_reorg')
  } else issues.push('nav_current_checks_unavailable')
  return { ...report, administratorNav: { value: {
    assetId: r.assetId, navPerUnit: r.navPerUnit, totalNav: r.totalNav, currency: r.currency, asOf: r.asOf,
    sourceHash: r.sourceHash, sourceUrl: latest.approved.source.url, administrator: r.administrator,
    appraisalTick, deviationBps,
    daysToNextReport: Math.max(0, Math.ceil(remaining / 86400)), stale: remaining < 0, issues,
  }, citations: [{ kind: 'document', sourceHash: r.sourceHash, sourceUrl: latest.approved.source.url, reviewer: latest.approved.approval.reviewer }, ...report.state.citations] } }
}
