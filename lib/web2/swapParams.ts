// Pure swap parameter rules, shared by the widget, the quote proxy and the approval step.

/** LI.FI's own default, kept when the user has not chosen a value. */
export const DEFAULT_SLIPPAGE_PERCENT = 0.5
export const MIN_SLIPPAGE_PERCENT = 0.05
export const MAX_SLIPPAGE_PERCENT = 5

/** The percent the user typed or picked, or null when it is not a usable tolerance. */
export function slippagePercent(custom: string, preset: number): number | null {
  const value = custom.trim() ? Number(custom) : preset
  return Number.isFinite(value) && value >= MIN_SLIPPAGE_PERCENT && value <= MAX_SLIPPAGE_PERCENT ? value : null
}

// Ethereum USDT refuses to change a non-zero allowance to another non-zero value.
const USDT_MAINNET = '0xdac17f958d2ee523a2206206994597c13d831ec7'

/** Approvals to send before a sell. `sellAmountBase` is already in the token's base units: never scale it again,
 * or the spender is approved for 10^decimals times the sale. */
export function approvalAmounts(input: { chainId: number; token: string; sellAmountBase: string; allowance: bigint }): bigint[] {
  const amount = BigInt(input.sellAmountBase)
  if (input.allowance >= amount) return []
  const reset = input.allowance > 0n && input.chainId === 1 && input.token.toLowerCase() === USDT_MAINNET
  return reset ? [0n, amount] : [amount]
}
