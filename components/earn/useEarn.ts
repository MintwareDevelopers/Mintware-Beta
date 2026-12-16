'use client'
// Read-only lists shared by the market, portfolio, activity and first-time pages.
import { useCallback, useEffect, useState } from 'react'
import { createPublicClient, http } from 'viem'
import type { LiveMarket } from '@/app/api/gateway/markets/route'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'

export type Loaded<T> = { state: 'loading' | 'ok' | 'failed'; data: T }
export function useMarkets(): Loaded<LiveMarket[]> & { reload: () => void } {
  const [s, set] = useState<Loaded<LiveMarket[]>>({ state: 'loading', data: [] })
  const reload = useCallback(() => {
    set((x) => ({ ...x, state: 'loading' }))
    fetch('/api/gateway/markets').then((r) => r.json()).then((d) => set(d?.success && Array.isArray(d.markets) ? { state: 'ok', data: d.markets } : { state: 'failed', data: [] })).catch(() => set({ state: 'failed', data: [] }))
  }, [])
  useEffect(() => { reload() }, [reload])
  return { ...s, reload }
}

export type Holding = { poolAddress: string; marketEngine: string; pairLabel: string; chainId: number; shares: string; positionValueAtomic: string | null; live: boolean }
export function usePositions(): Loaded<Holding[]> & { partial: boolean; reload: () => void } {
  const { address } = useMintwareIdentity()
  const [s, set] = useState<Loaded<Holding[]> & { partial: boolean }>({ state: 'loading', data: [], partial: false })
  const reload = useCallback(() => {
    if (!address) { set({ state: 'ok', data: [], partial: false }); return }
    set((x) => ({ ...x, state: 'loading' }))
    fetch(`/api/gateway/positions?address=${address}`).then((r) => r.json())
      .then((d) => set(d?.success ? { state: 'ok', data: d.positions, partial: !d.complete } : { state: 'failed', data: [], partial: true }))
      .catch(() => set({ state: 'failed', data: [], partial: true }))
  }, [address])
  useEffect(() => { reload() }, [reload])
  return { ...s, reload }
}

const BALANCE = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] }] as const
export type Idle = { market: LiveMarket; symbol: string; amount: number }
/** The dollars in someone's wallet that a market could use. A failed read is left out, never shown as zero. */
export function useIdle(markets: LiveMarket[]): Loaded<Idle[]> {
  const { address } = useMintwareIdentity()
  const [s, set] = useState<Loaded<Idle[]>>({ state: 'loading', data: [] })
  const key = markets.map((m) => m.poolAddress).join()
  useEffect(() => {
    if (!address || !key) return
    let on = true
    void Promise.all(markets.map(async (m): Promise<Idle | null | undefined> => {
      try {
        const d = await (await fetch(`/api/gateway/meta?pool=${encodeURIComponent(m.poolAddress)}`)).json()
        if (!d?.success || !d.meta?.usdg || m.quoteDecimals == null) return undefined
        const raw = await createPublicClient({ transport: http(d.meta.rpcUrl) }).readContract({ address: d.meta.usdg, abi: BALANCE, functionName: 'balanceOf', args: [address as `0x${string}`] })
        const amount = Number(raw) / 10 ** m.quoteDecimals
        // Less than a cent would show as $0.00, so it counts as nothing.
        return amount >= 0.01 ? { market: m, symbol: m.quoteSymbol ?? 'USDC', amount } : null
      } catch { return undefined }
    })).then((r) => { if (on) set({ state: r.every((x) => x === undefined) ? 'failed' : 'ok', data: r.filter((x): x is Idle => !!x) }) })
    return () => { on = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, key])
  return s
}
export const marketHref = (pool: string, pair?: string | null, pm?: string) => `/app/markets/${encodeURIComponent(pool.toLowerCase())}${pair ? `?pair=${encodeURIComponent(pair)}` : ''}${pm ? `${pair ? '&' : '?'}pm=${pm}` : ''}`
export const dollars = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
