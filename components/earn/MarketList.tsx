'use client'
import Link from 'next/link'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { dollars, marketHref, useMarkets, usePositions } from './useEarn'
import { Skeleton, TestTag, TokenDot } from './ui'
import { LiveChain } from './LiveChain'
import { pctFmt, Spark, usePriceHistory } from './charts'

// What we're working on. Nothing here can be used yet, and the page says so.
const NEXT: [string, string][] = [['Stock Tokens', 'Tokens that follow share prices'], ['Gold', 'Tokens that follow the gold price'], ['Property', 'Tokens wrapped by the company that owns the building']]

export function MarketList() {
  const m = useMarkets(), p = usePositions()
  return (
    <div>
      <h1 className="text-[clamp(40px,5vw,64px)] leading-[1]">Put your tokens to work</h1>
      <p className="mt-3 text-[18px] max-w-[60ch]" style={{ color: 'var(--mw-ink-3)' }}>Put dollars into a market and share the fees people pay to trade there. Look around freely; you only connect when you act.</p>
      <div className="flex items-center gap-3 mt-8"><h2 className="text-[26px]">Open now</h2><TestTag /></div>
      {m.state === 'loading' ? <Skeleton rows={2} /> : m.state === 'failed' ? (
        <div role="alert" className="ew-card p-7 mt-4 max-w-[640px]"><h3 className="text-[22px] font-medium">We can’t load the markets right now</h3><p className="mt-1.5 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>Your tokens haven’t moved. This only affects what you can see.</p><button onClick={m.reload} className="ew-btn mt-5">Try again</button></div>
      ) : m.data.length === 0 ? <div className="ew-card p-7 mt-4 max-w-[640px] text-[16px]">No market is open right now.</div> : (
        <div className="ew-card mt-4 px-6 max-sm:px-5">
          {m.data.map((x, i) => {
            const [base] = pairSymbols(x.pairLabel), name = tokenName(base), mine = p.data.some((h) => h.poolAddress.toLowerCase() === x.poolAddress.toLowerCase() && h.live)
            return (
              <div key={`${x.chainId}:${x.poolAddress}`} className="grid items-center gap-x-6 gap-y-3 py-5 sm:grid-cols-[minmax(0,1.6fr)_1fr_.8fr_auto] lg:grid-cols-[minmax(0,1.6fr)_1fr_.8fr_150px_auto] grid-cols-2" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}>
                <span className="flex items-center gap-3.5 max-sm:col-span-2"><TokenDot symbol={base} size={44} /><span><Link href={marketHref(x.poolAddress, x.pairLabel)} className="font-semibold text-[17px] no-underline" style={{ color: 'var(--mw-ink)' }}>{name}</Link><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>Paired with {x.quoteSymbol ?? 'dollars'} on {marketChain(x.chainId)?.short ?? `network ${x.chainId}`}{x.lending && x.lending !== 'unknown' ? `. Spare dollars are lent through ${x.lending.venue}` : ''}{mine ? '. You’re in this one' : ''}</small></span></span>
                <span><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>In this market</small><b className="font-semibold">{x.navQuote == null ? 'Unavailable' : dollars(x.navQuote)}</b></span>
                <span><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>Trading fee</small><b className="font-semibold">{x.feePct == null ? 'Unavailable' : `${x.feePct}%`}</b></span>
                <RealDay symbol={base} name={name} />
                <Link href={marketHref(x.poolAddress, x.pairLabel)} className="ew-btn-2 max-sm:col-span-2" aria-label={`Open ${name}`}>{mine ? 'Open' : 'Earn'}</Link>
              </div>
            )
          })}
        </div>
      )}
      <section className="mt-14 scroll-mt-24" id="live" aria-labelledby="rh-live">
        <h2 id="rh-live" className="text-[26px]">Trading on Robinhood Chain right now</h2>
        <p className="mt-1 mb-4 text-[16px] max-w-[64ch]" style={{ color: 'var(--mw-ink-3)' }}>Real tokens, real trades, on the main network. Stock Tokens like these are what we want to put to work next.</p>
        <LiveChain />
      </section>
      <h2 className="text-[26px] mt-12">Being worked on</h2>
      <p className="mt-1 text-[16px]" style={{ color: 'var(--mw-ink-3)' }}>These aren’t open, and there’s no date yet.</p>
      <div className="grid gap-3 mt-4 sm:grid-cols-3">{NEXT.map(([a, b]) => <div key={a} className="rounded-[20px] p-5" style={{ background: '#EEF2FD' }}><b className="font-semibold text-[16px]">{a}</b><p className="text-[14.5px] mt-1" style={{ color: 'var(--mw-ink-3)' }}>{b}</p></div>)}</div>
      <p className="mt-6 text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>Looking for property and other real assets? <Link href="/app/rwas" className="underline" style={{ color: '#2746FF' }}>Browse real-world assets</Link></p>
    </div>
  )
}

/** The real price over the last day, for the token a test market is built around. */
function RealDay({ symbol, name }: { symbol: string; name: string }) {
  const ref = ['ETH', 'WETH', 'BTC', 'WBTC', 'PONS'].includes(symbol.toUpperCase()) ? symbol.toUpperCase() : null
  const h = usePriceHistory(ref, '1D'), pts = h.data?.points ?? []
  const change = pts.length > 1 ? ((pts[pts.length - 1][1] - pts[0][1]) / pts[0][1]) * 100 : null
  return (
    <span className="max-lg:hidden">
      <small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>Real price today {change != null && <b className="font-semibold" style={{ color: change < 0 ? '#C2410C' : '#1F3BE0' }}>{pctFmt(change)}</b>}</small>
      <Spark values={pts.length ? pts.map((p) => p[1]) : null} w={140} h={30} label={`${name}'s real price over the last day`} />
    </span>
  )
}
