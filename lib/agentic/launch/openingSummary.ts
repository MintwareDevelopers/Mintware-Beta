import { parseUnits } from 'viem'
import type { OpeningLaunchPackage } from './opening'

// Browser-safe: the launch review page imports this. Type-only imports from ./opening are erased at build.

/** Raw amounts: tokens in the asset's units, USDC in 6 dp. Cap = tokens × price, as the contract computes it. */
export function openingAmounts(p: OpeningLaunchPackage) {
  try {
    const teamTokens = parseUnits(p.teamTokens, p.asset.decimals)
    const price = parseUnits(p.priceUsdc, 6)
    return { teamTokens, price, cap: teamTokens * price / 10n ** BigInt(p.asset.decimals),
      minFill: parseUnits(p.minFillUsdc, 6), walletCap: parseUnits(p.walletCapUsdc, 6) }
  } catch { return null }
}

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
