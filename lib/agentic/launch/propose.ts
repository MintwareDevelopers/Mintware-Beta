import { appraisalPolicy } from './owned'
import type { AssetVersion } from '../domain'
import type { LaunchProvider } from '../modelGateway'
import type { LaunchFacts } from './facts'
import { LaunchProposalSchema } from './types'
import { validateLaunch } from './validate'
import { openingGuidance } from './opening'
export async function proposeLaunch(dossier: AssetVersion, facts: LaunchFacts, provider?: LaunchProvider, now?: number, reviewMode: 'published' | 'pre_signoff' = 'published', product: 'market' | 'opening' = 'market') {
  if (!provider) return { ok:false, reasons:['provider_unavailable'] }
  const output = await provider.propose({ dossier, facts, guidance: product === 'opening' ? openingGuidance : launchGuidance(dossier) })
  const parsed = LaunchProposalSchema.safeParse(output)
  if (!parsed.success) return { ok:false, reasons:['proposal_schema_invalid'], proposal:output }
  return { ...validateLaunch(parsed.data.package,dossier,facts,now,reviewMode), proposal:parsed.data }
}

/** Versioned proposal guidance, not a validator or an automatic correction of model output. */
export function launchGuidance(dossier: AssetVersion): string {
  if (dossier.dossier?.transferRestrictions.value !== 'permissioned') return 'launch-v1: use MarketEngine (legacy engineKind hookless) for reviewed freely transferable assets. Template A offers existing_third_party or our own pool with poolMode liquid and validated liquidConfig. Liquid pools require dynamic fee 8388608. Default MEV tax and blocking off.'
  const policy = appraisalPolicy(dossier)
  if (!policy) return 'owned-pool-v1: appraisal cadence is unresolved; do not invent it. Return a blocked proposal for review.'
  const bands = {low:[300,1000,1000,5000],medium:[500,1500,3000,10000],high:[1000,3000,5000,20000]}[policy.volatilityClass]
  return `owned-pool-v1: Synthetic/testnet preparation only. Reviewed volatility class ${policy.volatilityClass}; candidate core/spec bands ${bands[0]}/${bands[1]} ticks and fees ${bands[2]}/${bands[3]} pips.
Use reviewed valuation cadence ${policy.valuationCadenceSecs} seconds and an age between cadence and cadence plus 15%, never above 400 days. Documented exit processing: ${policy.exitProcessingSecs ?? 'unknown'} seconds; grace must cover it. Unknown redemption requires secondary_only.
Bind the report to reviewed evidence ${policy.reportEvidenceId}. All owner/keeper/guardian roles must be HUMAN_SUPPLIED. Explain that wider bands permit more trading at worse prices, shorter appraisal ages require more keeper work, and longer grace extends stale-price exits. Caps are experimental house limits, not measured depth. Return the full package and rationale; invalid proposals are surfaced unchanged, never repaired silently.`
}
