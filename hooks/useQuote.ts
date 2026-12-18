'use client'

import { useState, useEffect, useRef } from 'react'
import { useChainId } from 'wagmi'
import { getChainConfig } from '@/config/chains'
import { getQuote as getLifiQuote } from '@/lib/web2/providers/lifi'
import { fetchBestRoute, type MwInternalQuote } from '@/lib/web2/providers/mwInternal'
import type { Token } from '@/config/tokens'
import type { LifiQuote } from '@/lib/web2/providers/lifi'
import { createRequestGate, makeQuoteSnapshot, toWeiDecimal, type QuoteSnapshot } from '@/lib/web2/quoteSnapshot'

// A quote is either the LI.FI aggregator route or an internal Mintware V4-pool route
// (chosen per-quote by the meta-router when it beats LI.FI). Discriminate on `provider`.
export type Quote = LifiQuote | MwInternalQuote

interface QuoteState {
  quote: Quote | null
  /** The exact inputs `quote` was fetched for. Execution must refuse when these no longer match. */
  snapshot: QuoteSnapshot | null
  buyAmount: string
  priceImpact: number | null
  isLoading: boolean
  error: string | null
  highImpactWarning: boolean
}

interface UseQuoteParams {
  sellToken: Token | null
  buyToken: Token | null
  sellAmount: string // raw decimal string e.g. "1.5"
  taker: string
  feeRecipient?: string
  feeBps?: number
  slippagePercent: number | null // null = unusable value: no quote
  enabled?: boolean
}

const DEBOUNCE_MS = 500

export function useQuote(params: UseQuoteParams): QuoteState {
  const chainId = useChainId()
  const [state, setState] = useState<QuoteState>({
    quote: null,
    snapshot: null,
    buyAmount: '',
    priceImpact: null,
    isLoading: false,
    error: null,
    highImpactWarning: false,
  })

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // Only the latest request may publish (self-audit PLATFORM-02): a late response for older inputs is dropped.
  const gateRef = useRef(createRequestGate())

  const { sellToken, buyToken, sellAmount, taker, feeRecipient, feeBps, slippagePercent, enabled = true } = params

  useEffect(() => {
    // Clear previous timer, cancel any in-flight request and retire its generation.
    if (timerRef.current) clearTimeout(timerRef.current)
    abortRef.current?.abort()
    abortRef.current = null
    const gate = gateRef.current
    const requestId = gate.begin()

    // Reset if inputs invalid
    if (
      !enabled ||
      slippagePercent === null ||
      !sellToken ||
      !buyToken ||
      !sellAmount ||
      parseFloat(sellAmount) <= 0 ||
      !taker ||
      sellToken.address === buyToken.address
    ) {
      setState({
        quote: null,
        snapshot: null,
        buyAmount: '',
        priceImpact: null,
        isLoading: false,
        error: null,
        highImpactWarning: false,
      })
      return
    }

    // Inputs changed: the previous quote no longer describes this trade, so drop it immediately.
    setState({
      quote: null,
      snapshot: null,
      buyAmount: '',
      priceImpact: null,
      isLoading: true,
      error: null,
      highImpactWarning: false,
    })

    timerRef.current = setTimeout(async () => {
      if (!gate.isCurrent(requestId)) return
      const controller = new AbortController()
      abortRef.current = controller
      const { signal } = controller

      try {
        const chainConfig = getChainConfig(chainId)
        if (!chainConfig) {
          throw new Error('Unsupported chain — please switch to Ethereum, Base, or Arbitrum')
        }

        // Convert decimal amount to wei
        const sellAmountWei = toWeiDecimal(sellAmount, sellToken.decimals)
        const effectiveFeeBps = feeBps ?? chainConfig.feeBps
        const snapshot = makeQuoteSnapshot({
          chainId,
          sellToken: sellToken.address,
          buyToken: buyToken.address,
          sellAmountWei,
          taker,
          slippagePercent,
          feeBps: effectiveFeeBps,
        })

        const lifi: LifiQuote = await getLifiQuote({
          chainId,
          sellToken:  sellToken.address,
          buyToken:   buyToken.address,
          sellAmount: sellAmountWei,
          taker,
          feeBps:     effectiveFeeBps,
          slippagePercent,
          signal,
        })
        if (signal.aborted || !gate.isCurrent(requestId)) return

        // Meta-router augmentation (flag-gated). fetchBestRoute asks whether a Mintware V4 pool
        // beats this LI.FI quote — comparing net output gas-inclusive — and returns an executable
        // internal quote only when it wins. Inert by default: returns null unless the router is
        // enabled + the pair is listed, so the LI.FI quote below is unchanged. Best-effort: null on error.
        const internal = await fetchBestRoute({
          chainId,
          tokenIn:  sellToken.address,
          tokenOut: buyToken.address,
          amountInWei:      sellAmountWei,
          buyTokenDecimals: buyToken.decimals,
          lifiBuyAmount:  lifi.buyAmount,
          lifiGasCostUsd: lifi.gasCostUSD  != null ? parseFloat(lifi.gasCostUSD)  : null,
          fromAmountUsd:  lifi.fromAmountUSD != null ? parseFloat(lifi.fromAmountUSD) : null,
          slippageBps: Math.round(slippagePercent * 100),
          signal,
        }).catch(() => null)
        if (signal.aborted || !gate.isCurrent(requestId)) return

        const quote: Quote = internal ?? lifi
        const buyAmountDecimal = fromWei(quote.buyAmount, buyToken.decimals)

        // Price impact: LI.FI returns price='0' so impact will be null (no warning shown)
        const impact = estimatePriceImpact(
          parseFloat(sellAmount),
          parseFloat(buyAmountDecimal),
          parseFloat(quote.price)
        )

        setState({
          quote,
          snapshot,
          buyAmount: buyAmountDecimal,
          priceImpact: impact,
          isLoading: false,
          error: null,
          highImpactWarning: impact !== null && impact > 2,
        })
      } catch (err: unknown) {
        if (signal.aborted || !gate.isCurrent(requestId)) return
        const msg = err instanceof Error ? err.message : 'Quote failed'
        setState({
          quote: null,
          snapshot: null,
          buyAmount: '',
          priceImpact: null,
          isLoading: false,
          error: msg.includes('insufficient') ? 'Insufficient liquidity for this trade' : msg,
          highImpactWarning: false,
        })
      }
    }, DEBOUNCE_MS)

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      abortRef.current?.abort()
      abortRef.current = null
      gate.invalidate()
    }
  }, [chainId, sellToken?.address, buyToken?.address, sellAmount, taker, enabled, feeRecipient, feeBps, slippagePercent]) // eslint-disable-line react-hooks/exhaustive-deps

  return state
}

function fromWei(amount: string, decimals: number): string {
  const big     = BigInt(amount)
  const divisor = BigInt(10 ** decimals)
  const whole   = big / divisor
  const frac    = big % divisor
  const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '')
  return fracStr ? `${whole}.${fracStr}` : whole.toString()
}

function estimatePriceImpact(
  sellAmt: number,
  buyAmt:  number,
  price:   number
): number | null {
  if (!sellAmt || !buyAmt || !price) return null
  const expected = sellAmt * price
  if (!expected) return null
  return Math.abs(((expected - buyAmt) / expected) * 100)
}
