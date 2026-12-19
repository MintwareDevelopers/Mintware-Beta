'use client'
// Every market in the registry, read from chain, next to what the agents last saw. A market the agents don't
// watch says so plainly; that's a gap to close, not something to hide.
import Link from 'next/link'
import type { MarketRow } from '@/lib/agentic/os/model'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { dollars, marketHref, useMarkets } from '@/components/earn/useEarn'
import { Skeleton, TokenDot } from '@/components/earn/ui'
import { Ago, H1, Lead, Pill } from './ui'

export function MarketsView({ watched }: { watched: MarketRow[] }) {
  const m = useMarkets()
  const byEngine = new Map(watched.filter((w) => w.engine).map((w) => [w.engine!.toLowerCase(), w]))
  const listed = new Set(m.data.map((x) => x.engineAddress.toLowerCase()))
  const extra = watched.filter((w) => !w.engine || !listed.has(w.engine.toLowerCase()))
  return (
    <div>
      <H1>Markets</H1>
      <Lead>Every open market, read from chain, and when the agents last checked it.</Lead>
      {m.state === 'loading' ? <Skeleton rows={3} /> : m.state === 'failed' ? <p className="ew-card p-6 mt-6">The markets can’t be read from chain right now.</p> : (
        <div className="ew-card mt-6 px-6 max-sm:px-4">
          <div className="grid gap-x-5 py-3 text-[13px] font-medium max-lg:hidden grid-cols-[minmax(0,1.5fr)_1fr_1fr_1.2fr_.8fr_auto]" style={{ color: 'var(--mw-ink-3)' }}><span>Market</span><span>Test money inside</span><span>Earns from</span><span>Agents</span><span>Needs you</span><span /></div>
          {m.data.map((x) => {
            const [base] = pairSymbols(x.pairLabel), w = byEngine.get(x.engineAddress.toLowerCase())
            return (
              <div key={x.engineAddress} className="grid items-center gap-x-5 gap-y-2 py-4 grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_1fr_1fr_1.2fr_.8fr_auto]" style={{ borderTop: '1px solid #E0E6F6' }}>
                <span className="flex items-center gap-3 max-lg:col-span-2"><TokenDot symbol={base} size={40} /><span><b className="font-semibold">{tokenName(base)}</b><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{marketChain(x.chainId)?.short ?? `Network ${x.chainId}`} · {x.engineAddress.slice(0, 6)}…{x.engineAddress.slice(-4)}</small></span></span>
                <span><b className="font-semibold">{x.navQuote == null ? 'Unavailable' : dollars(x.navQuote)}</b></span>
                <span className="text-[14.5px]">{x.lending && x.lending !== 'unknown' ? `Fees and lending (${x.lending.venue})` : x.lending === 'unknown' ? 'Fees; lending unreadable' : 'Trading fees'}</span>
                <span className="text-[14.5px]">{w ? <>Checked <Ago at={w.lastCheck} />{w.lastStatus && w.lastStatus !== 'ok' ? <small className="block" style={{ color: '#A43C17' }}>Last check didn’t finish</small> : null}</> : <Pill warn>Not watched by agents yet</Pill>}</span>
                <span>{w ? (w.open ? <Pill warn>{w.open}</Pill> : <span style={{ color: 'var(--mw-ink-3)' }}>None</span>) : <span style={{ color: 'var(--mw-ink-3)' }}>–</span>}</span>
                <Link href={marketHref(x.poolAddress, x.pairLabel)} className="ew-btn-2 !min-h-[38px] !px-4 !text-[14px]">Open</Link>
              </div>
            )
          })}
        </div>
      )}
      {extra.length > 0 && (
        <section className="mt-9">
          <h2 className="text-[22px]">Other products the agents watch</h2>
          <p className="text-[14.5px] mt-1" style={{ color: 'var(--mw-ink-3)' }}>Openings, test fixtures and markets that aren’t in the public list above.</p>
          <ul className="ew-card px-6 mt-3 list-none">{extra.map((w, i) => <li key={w.scope} className="flex flex-wrap gap-3 justify-between py-3.5" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}><span><b className="font-semibold">{w.href ? <Link href={w.href} className="underline underline-offset-2">{w.name}</Link> : w.name}</b><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{w.noun ? `${w.noun} · ` : ''}{w.engine ? `${w.engine.slice(0, 6)}…${w.engine.slice(-4)}` : 'Address unknown'}</small></span><span className="text-[14.5px]">{w.lastCheck ? <>Checked <Ago at={w.lastCheck} /></> : 'No check recorded yet'}{w.open ? <small className="block" style={{ color: '#A43C17' }}>{w.open} need{w.open === 1 ? 's' : ''} you</small> : null}</span></li>)}</ul>
        </section>
      )}
    </div>
  )
}
