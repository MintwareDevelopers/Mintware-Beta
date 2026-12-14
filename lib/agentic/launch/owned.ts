import { z } from 'zod'
import type { AssetVersion } from '../domain'
import { agenticChains } from '../chains'
import type { LaunchFacts } from './facts'
import { installerEnv, type OwnedLaunchPackage } from './types'

/** Exact, reviewed policy vocabulary in markOrNavSource; never inferred from prose. */
export const AppraisalPolicySchema = z.object({
  kind: z.literal('appraisal'), valuationCadenceSecs: z.number().int().positive().safe(),
  exitProcessingSecs: z.number().int().nonnegative().safe().nullable(),
  volatilityClass: z.enum(['low','medium','high']),
  allowlistChecker: z.string().regex(/^0x[0-9a-f]{40}$/),
  reportEvidenceId: z.string().min(1), priceQuoteAtomic: z.string().regex(/^[1-9][0-9]{0,77}$/),
}).strict()
export function appraisalPolicy(d: AssetVersion) {
  const field = d.dossier?.markOrNavSource
  if (field?.status !== 'stated') return null
  try { return AppraisalPolicySchema.parse(JSON.parse(field.value ?? '')) } catch { return null }
}
export { ownedDisclosures } from './disclosures'
import { ownedDisclosures } from './disclosures'
export function validateOwnedLaunch(p: OwnedLaunchPackage, d: AssetVersion, f: LaunchFacts, now: number, reviewMode: 'published' | 'pre_signoff' = 'published') {
  const reasons: string[] = []; const c = p.hookConfig; const cfg = agenticChains[p.chainId]?.ownedLaunch
  const policy = appraisalPolicy(d)
  if (reviewMode === 'published' && d.status !== 'published') reasons.push('dossier_not_published')
  if (d.evidence.some(e => (reviewMode === 'published' && !e.review) || Date.parse(e.expiresAt)/1000 <= now || Date.parse(e.observedAt)/1000 > now)) reasons.push('dossier_evidence_expired_or_future')
  for (const key of ['claim','backing','transferRestrictions','eligibility','markOrNavSource'] as const) {
    const field = d.dossier?.[key]
    if (field?.status !== 'stated' || !field.value || (reviewMode === 'published' && !field.citations.length) || field.citations.some(citation => !d.evidence.some(e => e.sourceId === citation.sourceId && (reviewMode === 'pre_signoff' || e.review)))) reasons.push(`${key}_not_reviewed_stated`)
  }
  if (d.dossier?.transferRestrictions.value === 'freely_transferable') reasons.push('requires_hookless_template')
  else if (d.dossier?.transferRestrictions.value !== 'permissioned') reasons.push('transfer_policy_unresolved')
  if (p.asset.chainId !== p.chainId || p.quote.chainId !== p.chainId || p.asset.chainId !== d.token.chainId || p.asset.address !== d.token.address || p.asset.decimals !== d.token.decimals || p.permissions.propertyToken !== p.asset.address || d.issues?.some(i => i.blocking)) reasons.push('dossier_token_identity_mismatch')
  if (!cfg) reasons.push('owned_launch_chain_unsupported')
  else {
    if (p.poolManager !== cfg.poolManager || !f.poolManagerCode) reasons.push('pool_manager_mismatch')
    if (p.quote.address !== cfg.quote || p.quote.decimals !== cfg.quoteDecimals || p.asset.address === p.quote.address || p.asset.decimals > 18) reasons.push('token_not_allowlisted')
    if (p.permissions.factory === 'create' ? !cfg.allowCreateFactory : !cfg.factories.includes(p.permissions.factory as `0x${string}`)) reasons.push('factory_not_admitted')
  }
  if (f.chainId !== p.chainId || !Number.isSafeInteger(f.timestamp) || f.timestamp > now || now-f.timestamp > 60) reasons.push('facts_chain_or_freshness_invalid')
  for (const token of [p.asset,p.quote]) if (!f.tokens.some(t => t.address.toLowerCase() === token.address && t.code && t.decimals === token.decimals)) reasons.push('token_onchain_mismatch')
  if (!f.permissions || f.permissions.checker !== p.permissions.allowlistChecker || !f.permissions.checkerCode) reasons.push('checker_onchain_mismatch')
  if (p.permissions.adapter !== 'create' && (!f.permissions?.adapterVerified || f.permissions.adapter !== p.permissions.adapter || f.permissions.factory !== p.permissions.factory || f.permissions.property !== p.asset.address)) reasons.push('adapter_binding_invalid')
  if (c.coreBandTicks > c.specBandTicks || c.specBandTicks > 7000 || c.coreFeePips > 50000 || c.specFeePips > 50000 || c.coreFeePips > c.specFeePips || c.maxAppraisalAge > 400*86400 || c.oracleGraceSecs > 400*86400) reasons.push('hook_constants_invalid')
  if (c.maxStepTicks > c.specBandTicks || c.maxDriftTicksPerDay > c.specBandTicks || c.maxDriftTicksPerDay < c.maxStepTicks) reasons.push('appraisal_movement_exceeds_band')
  if (!policy) reasons.push('appraisal_policy_unresolved')
  else {
    if (c.maxAppraisalAge < policy.valuationCadenceSecs || c.maxAppraisalAge > Math.floor(policy.valuationCadenceSecs*1.15)) reasons.push('appraisal_age_cadence_mismatch')
    if (c.minUpdateInterval > policy.valuationCadenceSecs) reasons.push('update_interval_exceeds_cadence')
    if (policy.exitProcessingSecs !== null && c.oracleGraceSecs < policy.exitProcessingSecs) reasons.push('exit_grace_too_short')
    if (policy.allowlistChecker !== p.permissions.allowlistChecker) reasons.push('issuer_checker_mismatch')
    if (policy.priceQuoteAtomic !== p.initialAppraisal.priceQuoteAtomic) reasons.push('appraisal_price_report_mismatch')
    if (policy.reportEvidenceId !== p.initialAppraisal.reportEvidenceId) reasons.push('appraisal_report_mismatch')
  }
  const redemption = d.dossier?.redemption
  if (redemption?.status === 'stated' && redemption.value === 'not_redeemable') {
    if (!redemption.citations.length || policy?.exitProcessingSecs !== null) reasons.push('redemption_policy_unresolved')
    if (p.exitMode !== 'secondary_only') reasons.push('secondary_only_disclosure_required')
  } else if (redemption?.status === 'unknown') { if (p.exitMode !== 'secondary_only') reasons.push('secondary_only_disclosure_required') }
  else if (redemption?.status !== 'stated' || !redemption.citations.length || policy?.exitProcessingSecs === null || !policy || redemption.value !== `exit_processing_secs:${policy.exitProcessingSecs}`) reasons.push('redemption_policy_unresolved')
  const report = d.evidence.find(e => e.evidenceId === p.initialAppraisal.reportEvidenceId)
  if (!report || (reviewMode === 'published' && !report.review) || report.contentHash.toLowerCase() !== p.initialAppraisal.reportHash.toLowerCase() || /^0x0{64}$/.test(p.initialAppraisal.reportHash) || !d.dossier?.markOrNavSource.citations.some(c => c.sourceId === report.sourceId)) reasons.push('appraisal_report_mismatch')
  if (p.initialAppraisal.observedAt > now || now-p.initialAppraisal.observedAt > c.maxAppraisalAge || (report && p.initialAppraisal.observedAt !== Date.parse(report.observedAt)/1000)) reasons.push('appraisal_observation_invalid')
  const unit = 10n**BigInt(p.quote.decimals)
  if (BigInt(p.initialAppraisal.priceQuoteAtomic) > 1000000n*unit) reasons.push('appraisal_price_outside_house_limits')
  if (BigInt(p.caps.principalCap) > 100000n*unit || BigInt(p.caps.minimumInitialContribution) < unit || BigInt(p.caps.minimumInitialContribution) > BigInt(p.caps.principalCap)) reasons.push('caps_outside_house_limits')
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)], package: p, env: reasons.length ? undefined : installerEnv(p),
    deploymentNote: 'Fork only. Existing DeployRwaOwnedPool hard-codes age, grace, bands and caps; use the test-only parameterized install harness. Resolve keeper/owner/guardian and derive ticks from price and adapter ordering before installation.' }
}
