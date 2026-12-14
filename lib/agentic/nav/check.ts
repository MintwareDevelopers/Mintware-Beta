import { decide } from '../appraisal/decide'
import { policy as appraisalPolicy } from '../appraisal/policy'
import { priceWad } from '../appraisal/report'
import type { AppraisalSnapshot } from '../appraisal/state'
import { NavPolicySchema, type NavPolicy } from './policy'
import type { ApprovedNav } from './report'

export type Backing = { wrapper: string; asset: string; block: string; blockHash: string; decimals: number; supply: string; backing: string }
export function checkNav(approved: ApprovedNav, s: AppraisalSnapshot, backing: Backing, rawPolicy: NavPolicy, previous?: ApprovedNav) {
  const p = NavPolicySchema.parse(rawPolicy), r = approved.report
  const fail = (reason: string) => ({ status: 'escalate' as const, reason })
  if (r.assetId !== p.assetId || r.currency !== p.currency || r.administrator !== p.administrator || r.signer !== p.signer) return fail('nav_identity_mismatch')
  if (r.asOf > s.timestamp || approved.approval.approvedAt > s.timestamp || approved.approval.approvedAt < r.asOf) return fail('nav_future_date')
  if (s.timestamp - r.asOf > p.cadenceSecs) return fail('nav_stale')
  if (previous && (previous.report.assetId !== r.assetId || previous.report.asOf >= r.asOf)) return fail('nav_previous_report_order')
  if (previous && r.asOf - previous.report.asOf > p.cadenceSecs) return fail('nav_missed_cadence')
  if (backing.asset.toLowerCase() !== p.wrapper.toLowerCase() || backing.wrapper.toLowerCase() !== p.wrapper.toLowerCase() || backing.block !== s.block || backing.blockHash !== s.blockHash || backing.decimals !== s.assetDecimals) return fail('nav_backing_scope_mismatch')
  if (![backing.supply, backing.backing].every(v => /^(0|[1-9][0-9]{0,77})$/.test(v))) return fail('nav_backing_unavailable')
  const units = BigInt(r.units), scale = 10n ** BigInt(backing.decimals)
  if (BigInt(backing.supply) !== units || BigInt(backing.backing) < units) return fail('nav_backing_shortfall_or_units_mismatch')
  if (BigInt(r.navPerUnit) * units / scale !== BigInt(r.totalNav)) return fail('nav_total_mismatch')
  const appraisalWad = priceWad(s.appraisalTick, s.assetDecimals, s.quoteDecimals, s.quoteIsCurrency0)
  const navWad = BigInt(r.navPerUnit) * 10n ** BigInt(18 - s.quoteDecimals)
  const difference = navWad > appraisalWad ? navWad - appraisalWad : appraisalWad - navWad
  if (!appraisalWad || difference * 10000n > appraisalWad * BigInt(p.deviationBps)) return fail('nav_appraisal_deviation')
  const appraisal = { assetId: r.assetId, currency: r.currency, valuePerUnit: BigInt(r.navPerUnit), valuationDate: r.asOf, valuer: r.administrator, method: r.methodNotes, documentRef: approved.source.url, sha256: r.sourceHash, signature: r.signature }
  const decision = decide(s, appraisalPolicy, appraisal)
  if (decision.mode !== 'prepare' || decision.steps?.length !== 1 || decision.reason !== 'report_within_caps') return fail(`nav_hook_refused:${decision.reason}`)
  return { status: 'accepted' as const, reason: 'nav_checked', tick: decision.targetTick!, appraisalWad: String(appraisalWad), deviationBps: String(difference * 10000n / appraisalWad), nextReportAt: r.asOf + p.cadenceSecs }
}
