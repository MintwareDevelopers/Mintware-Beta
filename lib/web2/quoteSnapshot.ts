// Pure helpers that bind a swap quote to the exact inputs it was fetched for (self-audit PLATFORM-02).
//
// A quote is only valid for one (chain, sell token, buy token, amount, taker, slippage, fee) tuple. The
// quote hook stamps every quote with that snapshot, and the swap path refuses to approve or submit unless
// the snapshot still equals the CURRENT inputs, account and chain. The request gate makes sure only the
// latest quote request may publish its result — an older response that resolves late is dropped.

export interface QuoteSnapshot {
  chainId: number
  sellToken: string
  buyToken: string
  /** Base units, decimal string. */
  sellAmountWei: string
  taker: string
  slippagePercent: number
  feeBps: number
}

export function makeQuoteSnapshot(i: QuoteSnapshot): QuoteSnapshot {
  return {
    chainId: i.chainId,
    sellToken: i.sellToken.toLowerCase(),
    buyToken: i.buyToken.toLowerCase(),
    sellAmountWei: i.sellAmountWei,
    taker: i.taker.toLowerCase(),
    slippagePercent: i.slippagePercent,
    feeBps: i.feeBps,
  }
}

export function sameQuoteSnapshot(a: QuoteSnapshot | null | undefined, b: QuoteSnapshot | null | undefined): boolean {
  if (!a || !b) return false
  return (
    a.chainId === b.chainId &&
    a.sellToken.toLowerCase() === b.sellToken.toLowerCase() &&
    a.buyToken.toLowerCase() === b.buyToken.toLowerCase() &&
    a.sellAmountWei === b.sellAmountWei &&
    a.taker.toLowerCase() === b.taker.toLowerCase() &&
    a.slippagePercent === b.slippagePercent &&
    a.feeBps === b.feeBps
  )
}

/**
 * Why a quote must not be executed now, or null when it still matches everything. `walletChainId` and
 * `account` come from the connected wallet at the moment of the check (not from render-time state);
 * `txChainId` is the chain the quote's transaction was built for, when the provider states one.
 */
export function quoteStaleReason(input: {
  quoteSnapshot: QuoteSnapshot | null | undefined
  current: QuoteSnapshot | null | undefined
  account: string | null | undefined
  walletChainId: number | null | undefined
  txChainId?: number | null
  amountIn?: string | null
}): string | null {
  const q = input.quoteSnapshot
  if (!q) return 'no_snapshot'
  if (!sameQuoteSnapshot(q, input.current)) return 'inputs_changed'
  if (!input.account || input.account.toLowerCase() !== q.taker.toLowerCase()) return 'account_changed'
  if (input.walletChainId !== q.chainId) return 'chain_changed'
  if (input.txChainId != null && Number(input.txChainId) !== q.chainId) return 'tx_chain_mismatch'
  if (input.amountIn != null && input.amountIn !== q.sellAmountWei) return 'amount_mismatch'
  return null
}

/** Monotonic generation counter: only the most recently started request is "current". */
export function createRequestGate() {
  let gen = 0
  return {
    begin(): number { return ++gen },
    isCurrent(id: number): boolean { return id === gen },
    invalidate(): void { gen++ },
  }
}

export function toWeiDecimal(amount: string, decimals: number): string {
  const [whole, frac = ''] = amount.split('.')
  const fracPadded = frac.slice(0, decimals).padEnd(decimals, '0')
  const raw = BigInt(whole || '0') * BigInt(10) ** BigInt(decimals) + BigInt(fracPadded || '0')
  return raw.toString()
}
