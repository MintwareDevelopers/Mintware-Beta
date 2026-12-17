'use client'
// What people see before they connect: a clear example of their own page (labelled as one), the real markets read
// live, and one way in. It should show what Mintware is, not an empty box.
import Link from 'next/link'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { dollars, marketHref, useMarkets } from './useEarn'
import { Skeleton, TokenDot } from './ui'
import { LiveChain } from './LiveChain'

const ink3 = { color: 'var(--mw-ink-3)' }
const Example = () => <span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5" style={{ background: '#FFE6DC', color: '#A43C17' }}>Example</span>
const LINE = 'M0,150 C60,148 90,140 140,134 S220,138 270,120 360,112 420,96 520,92 580,70 660,64 720,50 800,40'

function JoinCard({ title, body }: { title: string; body: string }) {
  return (
    <div className="ew-card p-7 grid gap-4 content-start">
      <h2 className="text-[clamp(24px,2.4vw,30px)] leading-[1.15]">{title}</h2>
      <p className="text-[16px] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>{body}</p>
      <div className="flex gap-2.5 flex-wrap"><Link href="/app/start" className="ew-btn">Get started</Link><Link href="/app/markets" className="ew-btn-2">See the market</Link></div>
    </div>
  )
}

/** The real markets, read from chain: what you could put to work today. */
export function OpenMarkets() {
  const m = useMarkets()
  if (m.state === 'loading') return <Skeleton rows={2} />
  if (m.state === 'failed' || m.data.length === 0) return null
  return (
    <div className="grid gap-3 mt-3 sm:grid-cols-3">{m.data.map((x) => { const [b] = pairSymbols(x.pairLabel); return (
      <Link key={x.engineAddress} href={marketHref(x.poolAddress, x.pairLabel)} className="ew-card p-5 no-underline flex items-center gap-3 hover:!shadow-[0_22px_44px_-26px_rgba(26,47,176,.65),0_0_0_1px_#8B9EFF]" style={{ color: 'var(--mw-ink)' }}>
        <TokenDot symbol={b} size={42} /><span className="flex-1 min-w-0"><b className="font-semibold">{tokenName(b)}</b><small className="block text-[13.5px]" style={ink3}>{x.lending && x.lending !== 'unknown' ? 'Fees and lending' : 'Trading fees'} · {marketChain(x.chainId)?.short}</small></span>
        <span className="text-right"><b className="font-display text-[19px]">{x.navQuote == null ? '–' : dollars(x.navQuote)}</b><small className="block text-[12.5px]" style={ink3}>inside</small></span>
      </Link>) })}</div>
  )
}

export function PortfolioPreview() {
  return (
    <div>
      <h1 className="text-[clamp(34px,4.6vw,52px)] leading-[1.04]">Your portfolio</h1>
      <p className="mt-2 text-[18px]" style={ink3}>Connect to see yours. Here’s what it looks like once your tokens are working.</p>
      <div className="grid gap-4 mt-6 min-[1000px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start">
        <div className="grid gap-3 min-w-0">
          <div className="ew-vivid p-6 pb-0">
            <div className="flex justify-between items-start gap-3"><small className="text-[15px]">Working for you</small><Example /></div>
            <p className="font-display text-[clamp(38px,5vw,52px)] leading-[1.1]">$2,480.00</p>
            <p className="ew-dim text-[15px]">Across two markets. It moves with prices.</p>
            <svg viewBox="0 0 800 170" preserveAspectRatio="none" className="block w-[calc(100%+48px)] -mx-6 h-[140px] mt-2" aria-hidden="true"><defs><linearGradient id="pp" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".36" /><stop offset="1" stopColor="#fff" stopOpacity=".02" /></linearGradient></defs><path d={`${LINE} L800,170 L0,170Z`} fill="url(#pp)" /><path className="ew-grow" pathLength={1} d={LINE} fill="none" stroke="#fff" strokeWidth="2.6" vectorEffect="non-scaling-stroke" /></svg>
          </div>
          <div className="ew-card px-6">
            <div className="flex justify-between items-center pt-5 pb-2"><h2 className="text-[20px]">What’s working</h2><Example /></div>
            {([['WBTC', 'Bitcoin', 'Trading fees and lending', '$1,480.00'], ['ETH', 'Ether', 'Trading fees', '$1,000.00']] as const).map(([s, n, e, v]) => (
              <div key={s} className="flex items-center gap-4 py-4" style={{ borderTop: '1px solid #E0E6F6' }}><TokenDot symbol={s} size={42} /><span className="flex-1"><b className="font-semibold">{n}</b><small className="block text-[14px]" style={ink3}>{e}</small></span><b className="font-semibold">{v}</b></div>
            ))}
          </div>
        </div>
        <JoinCard title="Put your tokens to work" body="Pick a market, put dollars in, and share the fees people pay to trade there. Take it out any time." />
      </div>
      <h2 className="text-[24px] mt-10">Open now</h2>
      <p className="text-[15.5px] mt-1" style={ink3}>Real markets, read live from the network.</p>
      <OpenMarkets />
    </div>
  )
}

export function ActivityPreview() {
  const rows: [string, string, string, string][] = [
    ['in', 'You put 1,000 USDC to work', 'Bitcoin market', 'Confirmed'],
    ['out', 'You took 50% out', 'Ether market', 'Got 260 USDC and 0.08 ETH'],
    ['in', 'You put 500 USDC to work', 'Ether market', 'Confirmed'],
  ]
  return (
    <div>
      <h1 className="text-[clamp(34px,4.6vw,52px)] leading-[1.04]">Activity</h1>
      <p className="mt-2 text-[18px]" style={ink3}>Connect to see yours. Everything you do shows up here in plain words, with a link to the network.</p>
      <div className="grid gap-4 mt-6 min-[1000px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start">
        <div className="ew-card px-6">
          <div className="flex justify-between items-center pt-5 pb-2"><h2 className="text-[20px]">Recent</h2><Example /></div>
          {rows.map(([k, t, m, d]) => (
            <div key={t} className="flex items-center gap-4 py-4" style={{ borderTop: '1px solid #E0E6F6' }}>
              <span className="w-10 h-10 rounded-full grid place-items-center shrink-0" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }} aria-hidden="true"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={k === 'in' ? 'M10 16V4M5 9l5-5 5 5' : 'M10 4v12M5 11l5 5 5-5'} /></svg></span>
              <span className="flex-1"><b className="font-semibold">{t}</b><small className="block text-[14px]" style={ink3}>{m}</small></span>
              <small className="text-[14px] text-right" style={ink3}>{d}</small>
            </div>
          ))}
        </div>
        <JoinCard title="Start your history" body="It takes a minute. You say yes to every move, and each one is saved here." />
      </div>
      <h2 className="text-[24px] mt-10">Trading on Robinhood Chain right now</h2>
      <p className="text-[15.5px] mt-1 mb-4" style={ink3}>Real tokens and real trades on the main network.</p>
      <LiveChain compact />
    </div>
  )
}
