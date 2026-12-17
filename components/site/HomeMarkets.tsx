'use client'
import Link from 'next/link'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { dollars, marketHref, useMarkets } from '@/components/earn/useEarn'
import { Skeleton, TokenDot } from '@/components/earn/ui'

/** The markets open right now, read from chain. */
export function HomeMarkets() {
  const m = useMarkets()
  if (m.state === 'loading') return <Skeleton rows={2} />
  if (m.state === 'failed') return <p className="ew-card p-6 mt-8 text-[16px]">We can’t load the markets right now. <button onClick={m.reload} className="underline font-semibold bg-transparent border-0 p-0 cursor-pointer" style={{ color: '#2746FF' }}>Try again</button></p>
  return <div className={`grid gap-4 mt-8 sm:grid-cols-2 ${m.data.length % 3 === 0 ? 'lg:grid-cols-3' : ''}`}>{m.data.map((x) => { const [b] = pairSymbols(x.pairLabel); return (
    <Link key={`${x.chainId}${x.poolAddress}`} href={marketHref(x.poolAddress, x.pairLabel)} className="ew-card p-6 no-underline flex items-center gap-4 hover:!shadow-[0_22px_44px_-26px_rgba(26,47,176,.65),0_0_0_1px_#8B9EFF]" style={{ color: 'var(--mw-ink)' }}>
      <TokenDot symbol={b} size={52} /><span className="flex-1"><b className="font-semibold text-[20px]">{tokenName(b)}</b><small className="block text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>On {marketChain(x.chainId)?.short ?? 'a test network'}</small></span>
      <span className="text-right"><b className="font-display text-[24px]">{x.navQuote == null ? 'Unavailable' : dollars(x.navQuote)}</b><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>test money inside</small></span>
    </Link>) })}</div>
}
