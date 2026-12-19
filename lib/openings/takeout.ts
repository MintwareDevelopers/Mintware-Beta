// Taking opening shares out of the market engine: the preview and the exact call. Shared by the opening page and
// its fork rehearsal, so the rehearsal tests the same arguments the page sends.
import type { Address } from 'viem'
import { applyToleranceBps } from '@/lib/marketEngine/math'

/** The most prices may move between the preview and the take-out, as on the market page. */
export const TAKE_OUT_TOLERANCE_BPS = 100

/** A take-out preview: shares to burn, and what comes back in each token (raw units). */
export type TakeOutQuote = { shares: bigint; usdc: bigint; token: bigint }

/** Shares to take out for a choice of half or all. */
export const takeOutShares = (held: bigint, fraction: 1 | 0.5) => (fraction === 1 ? held : held / 2n)

/** The simulated withdraw result (amount0, amount1) as USDC and token, by the pool's token order. */
export function takeOutQuote(shares: bigint, amounts: readonly [bigint, bigint, bigint], quote: Address, token: Address): TakeOutQuote {
  const [, a0, a1] = amounts
  const quoteIs0 = quote.toLowerCase() < token.toLowerCase()
  return { shares, usdc: quoteIs0 ? a0 : a1, token: quoteIs0 ? a1 : a0 }
}

/** withdraw(shares, recipient, minAmount0, minAmount1), with each minimum 1% under the preview. */
export function takeOutArgs(q: TakeOutQuote, recipient: Address, quote: Address, token: Address) {
  const quoteIs0 = quote.toLowerCase() < token.toLowerCase()
  const minUsdc = applyToleranceBps(q.usdc, TAKE_OUT_TOLERANCE_BPS), minToken = applyToleranceBps(q.token, TAKE_OUT_TOLERANCE_BPS)
  return [q.shares, recipient, quoteIs0 ? minUsdc : minToken, quoteIs0 ? minToken : minUsdc] as const
}
