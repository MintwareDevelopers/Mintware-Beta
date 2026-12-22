import { z } from 'zod'
import { parseUnits } from 'viem'
import { TokenIdentitySchema, type AssetVersion } from '../domain'
import { agenticChains } from '../chains'
import type { LaunchFacts } from './facts'

/**
 * A market opening, in the same plain units as the launcher's terms file
 * (`scripts/ops/launch-market-opening.mjs --terms`). The team is the issuer's own wallet: it alone commits the
 * tokens and alone gets them back or its locked share. A proposal may name it, but validation only accepts the
 * wallet a person recorded for this issuer, never one a model produced.
 */
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(s => !/^0x0{40}$/i.test(s), 'Zero address').transform(s => s.toLowerCase())
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/)
export const OpeningLaunchPackageSchema = z.object({
  version: z.literal('launch-v1'), engineKind: z.literal('opening'), chainId: z.number().int().positive().safe(),
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/), name: z.string().trim().min(1).max(80), symbol: z.string().regex(/^[A-Z0-9]{2,11}$/),
  asset: TokenIdentitySchema, quote: TokenIdentitySchema,
  team: address,
  teamTokens: decimal, priceUsdc: decimal, minFillUsdc: decimal, walletCapUsdc: decimal,
  windowDays: z.number().int(), lockDays: z.number().int(),
  lifecycleModule: z.literal('deploy:MintwareMarketLifecycleModule'), executable: z.literal(false),
}).strict()
export type OpeningLaunchPackage = z.infer<typeof OpeningLaunchPackageSchema>

/** House limits for testnet openings. */
export const OPENING_LIMITS = { minWindowDays: 1, maxWindowDays: 60, minLockDays: 90, maxCapUsdc: 100_000n, minFillFloorUsdc: 1n } as const

/** Trusted reads plus a dossier the proposal cannot change. No model output reaches the chain from here. */
export function validateOpeningLaunch(p: OpeningLaunchPackage, d: AssetVersion, facts: LaunchFacts, now: number, reviewMode: 'published' | 'pre_signoff') {
  const reasons: string[] = []
  const cfg = agenticChains[p.chainId]?.openingLaunch
  if (reviewMode === 'published' && d.status !== 'published') reasons.push('dossier_not_published')
  if (d.evidence.some(e => Date.parse(e.expiresAt) / 1000 <= now || Date.parse(e.observedAt) / 1000 > now)) reasons.push('dossier_evidence_expired_or_future')
  // Anyone can pair and trade an opening's pool: only a reviewed, freely transferable token fits it.
  const restrictions = d.dossier?.transferRestrictions
  const transfer = restrictions?.status === 'stated' ? restrictions.value : null
  if (transfer === 'permissioned') reasons.push('requires_owned_pool_template')
  else if (transfer !== 'freely_transferable') reasons.push('transfer_policy_unresolved')
  if (p.asset.chainId !== p.chainId || p.quote.chainId !== p.chainId || p.asset.address !== d.token.address
    || p.asset.decimals !== d.token.decimals || d.token.chainId !== p.chainId) reasons.push('dossier_token_identity_mismatch')
  if (!cfg) reasons.push('launch_chain_unsupported')
  else if (p.quote.address !== cfg.quote || p.quote.decimals !== cfg.quoteDecimals) reasons.push('quote_not_allowlisted')
  if (facts.chainId !== p.chainId || !Number.isSafeInteger(facts.timestamp) || facts.timestamp > now || now - facts.timestamp > 60) reasons.push('facts_chain_or_freshness_invalid')
  for (const t of [p.asset, p.quote]) if (!facts.tokens.some(f => f.address.toLowerCase() === t.address && f.code && f.decimals === t.decimals)) reasons.push('token_onchain_mismatch')

  const o = facts.opening
  if (!o?.issuerWallet) reasons.push('issuer_wallet_unrecorded')
  else if (o.issuerWallet.toLowerCase() !== p.team) reasons.push('team_not_issuer_wallet')

  if (p.windowDays < OPENING_LIMITS.minWindowDays || p.windowDays > OPENING_LIMITS.maxWindowDays) reasons.push('window_outside_limits')
  if (p.lockDays < OPENING_LIMITS.minLockDays) reasons.push('lock_below_minimum')
  const terms = openingAmounts(p)
  if (!terms) reasons.push('amounts_invalid')
  else {
    const unit = 10n ** 6n
    if (terms.teamTokens === 0n || terms.price === 0n || terms.cap === 0n) reasons.push('amounts_invalid')
    if (terms.minFill < OPENING_LIMITS.minFillFloorUsdc * unit || terms.minFill > terms.cap) reasons.push('minimum_unreachable')
    if (terms.walletCap === 0n || terms.walletCap > terms.cap) reasons.push('wallet_limit_invalid')
    if (terms.cap > OPENING_LIMITS.maxCapUsdc * unit) reasons.push('caps_outside_house_limits')
    if (o && /^\d+$/.test(o.teamBalance) && BigInt(o.teamBalance) < terms.teamTokens) reasons.push('team_balance_short')
  }
  const ok = reasons.length === 0
  return { ok, reasons: [...new Set(reasons)], package: p, env: ok ? openingTerms(p) : undefined,
    deploymentNote: 'Base Sepolia only. Save these terms as a file and run scripts/ops/launch-market-opening.mjs --terms <file>, with OPENING_LIFECYCLE_MODULE set by a person. The issuer commits its own tokens from the opening page before --finish.' }
}

/** Raw amounts: tokens in the asset's units, USDC in 6 dp. Cap = tokens × price, as the contract computes it. */
export function openingAmounts(p: OpeningLaunchPackage) {
  try {
    const teamTokens = parseUnits(p.teamTokens, p.asset.decimals)
    const price = parseUnits(p.priceUsdc, 6)
    return { teamTokens, price, cap: teamTokens * price / 10n ** BigInt(p.asset.decimals),
      minFill: parseUnits(p.minFillUsdc, 6), walletCap: parseUnits(p.walletCapUsdc, 6) }
  } catch { return null }
}

/** The launcher's terms file. Derived only after validation. */
export function openingTerms(p: OpeningLaunchPackage) {
  return {
    slug: p.slug, name: p.name, symbol: p.symbol, example: false, token: p.asset.address, team: p.team,
    teamTokens: p.teamTokens, priceUsdc: p.priceUsdc, minFillUsdc: p.minFillUsdc, walletCapUsdc: p.walletCapUsdc,
    windowDays: p.windowDays, lockDays: p.lockDays,
  }
}

export const openingGuidance = 'opening-v1: a market opening on Base Sepolia for a reviewed, freely transferable token. ' +
  'Use the issuer\'s stated terms only: tokens put up, price in USDC, the minimum to open, the per-wallet limit, days to pair (1–60) and the team lock (at least 90 days). ' +
  'The team is the issuer\'s own wallet as stated in reviewed evidence; never invent one. Do not raise the minimum above what can pair (tokens × price) and do not exceed 100,000 USDC. ' +
  'Explain the terms in plain words. Invalid proposals are surfaced unchanged, never repaired silently.'

/** Plain-language lines for the reviewer. */
export function openingSummary(p: OpeningLaunchPackage): string[] {
  const t = openingAmounts(p)
  const cap = t ? (Number(t.cap) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '?'
  return [
    `${p.teamTokens} ${p.symbol} put up by the team at $${p.priceUsdc} each, so about $${cap} can pair.`,
    `It opens if $${p.minFillUsdc} or more is paired within ${p.windowDays} days; otherwise everyone takes their money and tokens back.`,
    `Each wallet can pair up to $${p.walletCapUsdc}.`,
    `The team is ${p.team}. Only that wallet can put up the tokens, and its share stays locked for ${p.lockDays} days after opening.`,
  ]
}
