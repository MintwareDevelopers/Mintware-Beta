import { liquidConfigValid } from './liquid'
import { missingTokenContractReason } from '../dossier/identity'
import { validateOwnedLaunch } from './owned'
import { validateOpeningLaunch } from './opening'
import { AssetVersionSchema } from '../domain'
import { agenticChains } from '../chains'
import { LaunchPackageSchema, installerEnv } from './types'
import type { LaunchFacts } from './facts'
/** Trusted read facts and repository dossier are separate from untrusted proposal data. No RPC supplied by a model. */
export function validateLaunch(input: unknown, dossier: unknown, facts: LaunchFacts, now = Math.floor(Date.now()/1000), reviewMode: 'published' | 'pre_signoff' = 'published') {
  if (dossier && typeof dossier === 'object' && 'identity' in dossier && dossier.identity && typeof dossier.identity === 'object' && 'status' in dossier.identity && dossier.identity.status === 'unverified') {
    return { ok: false as const, reasons: ['reason' in dossier.identity && dossier.identity.reason === missingTokenContractReason ? missingTokenContractReason : 'Token identity cannot be verified.'], identity: dossier.identity }
  }
  const parsed = LaunchPackageSchema.safeParse(input); const asset = AssetVersionSchema.safeParse(dossier)
  const reasons: string[] = []
  if (!parsed.success) return { ok:false as const, reasons:['package_schema_invalid'] }
  if (!asset.success) return { ok:false as const, reasons:['dossier_schema_invalid'] }
  if (parsed.data.engineKind === 'owned_pool') return validateOwnedLaunch(parsed.data, asset.data, facts, now, reviewMode)
  if (parsed.data.engineKind === 'opening') return validateOpeningLaunch(parsed.data, asset.data, facts, now, reviewMode)
  const p = parsed.data; const d = asset.data; const chain = agenticChains[p.chainId]; const cfg = chain?.launch
  if (reviewMode === 'published' && d.status !== 'published') reasons.push('dossier_not_published')
  if (d.evidence.some(e => Date.parse(e.expiresAt)/1000 <= now || Date.parse(e.observedAt)/1000 > now)) reasons.push('dossier_evidence_expired_or_future')
  // Exact reviewed vocabulary is deliberate: do not infer permissionlessness from free text or a ticker.
  const restrictions = d.dossier?.transferRestrictions
  const transfer = restrictions?.status === 'stated' ? restrictions.value : null
  if (transfer === 'permissioned') reasons.push('requires_owned_pool_template')
  else if (transfer !== 'freely_transferable') reasons.push('transfer_policy_unresolved')
  if (d.dossier?.markOrNavSource.status !== 'stated' || d.dossier.markOrNavSource.value !== p.mark.choice || d.dossier.marketHours.status !== 'stated' || d.dossier.marketHours.value !== (p.mark.choice === 'PAXG_USD_24_7' ? '24/7' : 'market_hours')) reasons.push('dossier_mark_policy_mismatch')
  if (p.chainId !== d.token.chainId || p.asset.chainId !== p.chainId || p.quote.chainId !== p.chainId || p.asset.address !== d.token.address || p.asset.decimals !== d.token.decimals) reasons.push('dossier_token_identity_mismatch')
  if (!cfg) reasons.push('launch_chain_unsupported')
  else {
    if (p.asset.address !== cfg.asset || p.quote.address !== cfg.quote || p.asset.decimals !== cfg.assetDecimals || p.quote.decimals !== cfg.quoteDecimals || !chain.knownTokens.includes(p.asset.address as `0x${string}`) || !chain.knownTokens.includes(p.quote.address as `0x${string}`)) reasons.push('token_not_allowlisted')
    if (p.poolManager !== cfg.poolManager || !facts.poolManagerCode) reasons.push('pool_manager_mismatch')
    if (p.mark.assetFeed !== (p.mark.choice === 'PAXG_USD_24_7' ? cfg.paxgFeed : cfg.xauFeed) || p.mark.quoteFeed !== cfg.quoteFeed || p.mark.sequencerFeed !== chain.sequencerUptimeFeed?.toLowerCase()) reasons.push('feed_not_allowlisted')
  }
  const currencies = [p.asset.address,p.quote.address].sort((a,b) => BigInt(a)<BigInt(b)?-1:1)
  if (p.currency0 !== currencies[0] || p.currency1 !== currencies[1] || BigInt(p.currency0) >= BigInt(p.currency1)) reasons.push('currency_order_invalid')
  if (facts.chainId !== p.chainId || !Number.isSafeInteger(facts.timestamp) || facts.timestamp > now || now-facts.timestamp > 60) reasons.push('facts_chain_or_freshness_invalid')
  for (const t of [p.asset,p.quote]) if (!facts.tokens.some(f => f.address.toLowerCase() === t.address && f.code && f.decimals === t.decimals)) reasons.push('token_onchain_mismatch')
  const policies = [p.mark.assetFeed, p.mark.quoteFeed].map(address => chain?.feeds?.[address])
  if (policies.some(policy => !policy)) reasons.push('feed_policy_missing')
  else {
    const heartbeat = Math.max(...policies.map(policy => policy!.heartbeatSecs))
    if (p.mark.maxAge < heartbeat) reasons.push('max_age_below_heartbeat')
    if (p.mark.maxAge > heartbeat + 3600) reasons.push('max_age_exceeds_house_limit')
  }
  // A choice label is not an enforced market-hours/holiday safeguard. No such launch template exists yet.
  if (p.mark.choice === 'XAU_USD_MARKET_HOURS') reasons.push('xau_market_hours_unsupported')
  if (p.mark.gracePeriod < 3600 || p.mark.gracePeriod > 86400) reasons.push('sequencer_grace_invalid')
  for (const [address,description] of [[p.mark.assetFeed,p.mark.choice === 'PAXG_USD_24_7'?'PAXG / USD':'XAU / USD'],[p.mark.quoteFeed,'USDC / USD'],[p.mark.sequencerFeed,'L2 Sequencer Uptime Status Feed']]) {
    const f = facts.feeds.find(f => f.address.toLowerCase() === address)
    if (!f || !f.code || f.description !== description || !Number.isInteger(f.decimals) || f.decimals < 0 || f.decimals > 18) { reasons.push('feed_identity_or_decimals_invalid'); continue }
    if (!/^\d+$/.test(f.roundId) || !/^\d+$/.test(f.answeredInRound) || !/^-?\d+$/.test(f.answer) || BigInt(f.roundId) === 0n || BigInt(f.answeredInRound) < BigInt(f.roundId)) { reasons.push('feed_round_invalid'); continue }
    if (address === p.mark.sequencerFeed) {
      if (f.answer !== '0' || f.startedAt <= 0 || f.startedAt > now || now-f.startedAt <= p.mark.gracePeriod) reasons.push('sequencer_unavailable')
    } else if (BigInt(f.answer) <= 0n || f.updatedAt <= 0 || f.updatedAt > now || now-f.updatedAt > p.mark.maxAge) reasons.push('feed_stale_or_invalid')
  }
  const quoteUnit = 10n ** BigInt(cfg?.quoteDecimals ?? 0)
  if (BigInt(p.principalCap) > 100_000n*quoteUnit || BigInt(p.minimumInitialContribution) < quoteUnit || BigInt(p.minimumInitialContribution) > BigInt(p.principalCap)) reasons.push('caps_outside_house_limits')
  if (p.poolMode === 'liquid') {
    if (!p.liquidConfig || !liquidConfigValid(p.liquidConfig) || p.liquidConfig.maxMarkAge !== p.mark.maxAge) reasons.push('liquid_config_invalid')
    if (p.pool.fee !== 0x800000 || ![10,60,200].includes(p.pool.tickSpacing)) reasons.push('fee_spacing_invalid')
    if (p.liquidConfig?.mevPipsPerGwei && ![8453,84532].includes(p.chainId)) reasons.push('mev_base_only')
  } else if (p.liquidConfig) reasons.push('liquid_mode_required')
  if (p.poolMode !== 'liquid' && (![500,3000,10000].includes(p.pool.fee) || p.pool.tickSpacing !== ({500:10,3000:60,10000:200} as Record<number,number>)[p.pool.fee])) reasons.push('fee_spacing_invalid')
  if (p.pool.tickLower >= p.pool.tickUpper || p.pool.tickLower % p.pool.tickSpacing || p.pool.tickUpper % p.pool.tickSpacing || p.recenterEdgeTicks*2 >= p.pool.tickUpper-p.pool.tickLower) reasons.push('range_invalid')
  if (p.maxSpotMarkDeviationBps > 300 || p.maxPositionBps > 8000 || p.recenterCooldown < 3600 || p.recenterCooldown > 86400 || p.maxRecenterTickMove > 600) reasons.push('risk_limits_exceeded')
  return { ok:reasons.length===0, reasons:[...new Set(reasons)], package:p, env:reasons.length ? undefined : installerEnv(p), deploymentNote:'Fork only. DeployMarketEngine.s.sol rejects Base mainnet; human addresses and deployed mark/module addresses remain unresolved.' }
}
