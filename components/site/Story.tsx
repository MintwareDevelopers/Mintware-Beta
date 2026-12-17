'use client'
// The homepage story: a token isn't a market, why depth matters, three ways in, and the loop that ties them
// together. Examples are labelled; anything stated as fact is true today.
import Link from 'next/link'
import { useState } from 'react'

const h2 = 'text-[clamp(36px,4.9vw,64px)] leading-[1.02]'
const ink2 = { color: 'var(--mw-ink-2)' }
const ink3 = { color: 'var(--mw-ink-3)' }
const Tag = ({ children, light }: { children: React.ReactNode; light?: boolean }) => <span className="text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={light ? { background: 'rgba(255,255,255,.18)', color: '#fff' } : { background: '#F1F4FD', color: 'var(--mw-ink-3)' }}>{children}</span>

/** The same token twice: alone, then with a market. */
export function TokenVsMarket() {
  const trades: [string, string][] = [['Someone buys $2,000', '+$6.00 fee'], ['Someone sells $500', '+$1.50 fee'], ['Someone buys $12,000', '+$36.00 fee']]
  return (
    <div>
      <h2 className={h2}>A token isn’t a market</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[54ch]" style={ink2}>Two copies of the same token. One sits in a wallet. The other has a market, where people trade it and the people who built that market earn from every trade.</p>
      <div className="grid gap-4 mt-9 min-[860px]:grid-cols-2">
        <div className="ew-card p-7">
          <div className="flex justify-between items-center gap-3"><b className="text-[18px] font-semibold">A token on its own</b><Tag>Example</Tag></div>
          <svg viewBox="0 0 400 120" preserveAspectRatio="none" className="block w-full h-[120px] mt-4" aria-hidden="true"><path d="M0 64H400" stroke="#C9D2EE" strokeWidth="3" strokeDasharray="2 9" strokeLinecap="round" vectorEffect="non-scaling-stroke" /></svg>
          <div className="grid grid-cols-3 gap-3 mt-3">{[['Trades today', '0'], ['Price', 'None'], ['Easy to sell?', 'No']].map(([k, v]) => <div key={k}><small className="block text-[13.5px]" style={ink3}>{k}</small><p className="font-display text-[30px] leading-[1.2]">{v}</p></div>)}</div>
        </div>
        <div className="ew-vivid p-7">
          <div className="flex justify-between items-center gap-3"><b className="text-[18px] font-semibold">The same token, with a market</b><Tag light>Example</Tag></div>
          <svg viewBox="0 0 400 120" preserveAspectRatio="none" className="block w-full h-[120px] mt-4" aria-hidden="true">
            <path d="M0 96 C80 90 120 70 180 62 S300 40 400 14" fill="none" stroke="rgba(255,255,255,.35)" strokeWidth="16" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            <path className="ew-flow" d="M0 96 C80 90 120 70 180 62 S300 40 400 14" fill="none" stroke="#fff" strokeWidth="4" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="grid gap-2 mt-2">{trades.map(([a, b], i) => <p key={a} className="ew-in flex justify-between rounded-[12px] px-4 py-2.5 text-[15px]" style={{ background: 'rgba(255,255,255,.14)', animationDelay: `${i * 160}ms` }}><span>{a}</span><b className="font-semibold">{b}</b></p>)}</div>
          <p className="mt-3 text-[15px] ew-dim">Each trade pays a fee into the market. The people who put money in share it.</p>
        </div>
      </div>
    </div>
  )
}

const DEPTHS = [10_000, 50_000, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000]
/** How much a $1,000 purchase moves the price, for a market split evenly between dollars and the token. */
export function impactPct(depth: number, trade = 1000) { const half = depth / 2; return ((1 + trade / half) ** 2 - 1) * 100 }

export function DepthSlider() {
  const [i, setI] = useState(2)
  const d = DEPTHS[i], impact = impactPct(d), hot = impact > 5
  const money = d >= 1e6 ? `$${d / 1e6} million` : `$${d.toLocaleString('en-US')}`
  return (
    <div>
      <h2 className={h2}>Depth is what makes a market work</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[56ch]" style={ink2}>The more money in a market, the less one trade moves the price. Drag to see how far a $1,000 purchase moves it.</p>
      <div className="ew-card p-[clamp(22px,3vw,34px)] mt-8 grid gap-8 min-[860px]:grid-cols-2 items-center">
        <div>
          <label htmlFor="depth" className="text-[15px]" style={ink3}>Money in the market</label>
          <p className="font-display text-[clamp(38px,4vw,50px)] leading-[1.1]">{money}</p>
          <input id="depth" type="range" min={0} max={DEPTHS.length - 1} step={1} value={i} onChange={(e) => setI(Number(e.target.value))} className="w-full mt-4 accent-[#2746FF] h-6 cursor-pointer" aria-valuetext={money} />
          <div className="flex justify-between text-[13.5px] mt-1" style={ink3}><span>$10,000</span><span>$10 million</span></div>
        </div>
        <div>
          <p className="text-[15px]" style={ink3}>A $1,000 purchase moves the price by</p>
          <p className="font-display text-[clamp(48px,5vw,66px)] leading-[1.05] tabular-nums" style={{ color: hot ? '#C2410C' : '#2746FF' }} aria-live="polite">{impact >= 10 ? impact.toFixed(0) : impact >= 1 ? impact.toFixed(1) : impact.toFixed(2)}%</p>
          <div className="h-3.5 rounded-[8px] mt-3 overflow-hidden" style={{ background: '#F1F4FD' }}><i className="block h-full rounded-[8px] transition-[width] duration-500" style={{ width: `${Math.max(2, Math.min(100, impact * 2.2))}%`, background: hot ? '#FF8F6B' : '#2746FF' }} /></div>
          <p className="mt-3 text-[14px] leading-[1.5]" style={ink3}>For a simple market split evenly between dollars and the token. Real markets differ, but the rule holds: deeper is steadier.</p>
        </div>
      </div>
    </div>
  )
}

export function ThreeWays() {
  const ways: [string, boolean, string, string, string, string][] = [
    ['Now, on test networks', true, 'Build the markets you use, and earn from them', 'You’re not watching from the side. Your money is the market, and every trade pays you a share.', '/app/markets', 'See the markets'],
    ['Built, opening next', false, 'Bring a real asset. Leave with a market.', 'You keep the asset and stay in control. Our agents prepare the wrap and the paperwork, a person checks it, and it opens with a market around it.', '/issuers', 'How it works for owners'],
    ['Next', false, 'Real assets, finally liquid', 'Stock Tokens, gold and property, tradeable and within reach, with the way out shown before you start.', '/app/rwas', 'See the property demo'],
  ]
  return (
    <div>
      <h2 className={h2}>One market engine,<br />three ways in</h2>
      <div className="grid gap-4 mt-9 min-[860px]:grid-cols-3">{ways.map(([tag, now, t, d, href, cta]) => (
        <div key={t} className="rounded-[22px] p-7 flex flex-col gap-2.5" style={{ background: '#E9EEFD' }}>
          <span className="self-start text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={now ? { background: '#2746FF', color: '#fff' } : { background: '#fff', color: 'var(--mw-ink-3)' }}>{tag}</span>
          <h3 className="text-[clamp(24px,2.2vw,28px)] leading-[1.12] font-medium mt-2">{t}</h3>
          <p className="text-[16px] leading-[1.55]" style={ink2}>{d}</p>
          <Link href={href} className="mt-auto pt-3 font-semibold" style={{ color: '#1F3BE0' }}>{cta}</Link>
        </div>))}</div>
    </div>
  )
}

export function Loop() {
  const steps: [string, string][] = [
    ['Wrap', 'An owner turns a real asset into a token, with its exit terms built in.'],
    ['Open a market', 'The token gets a market. The team and the community pair it together.'],
    ['Earn', 'People trade. Everyone who built the market shares the fees.'],
    ['Deeper', 'More money in, steadier prices, a more useful token. The next owner comes.'],
  ]
  return (
    <div className="rounded-[28px] p-[clamp(22px,4vw,56px)]" style={{ background: '#E9EEFD' }}>
      <h2 className={h2}>Every market makes the next one easier</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[54ch]" style={ink2}>Owners bring assets, people build the markets and earn, and deeper markets make each token more useful, which brings the next asset.</p>
      <ol className="grid gap-3.5 mt-9 min-[700px]:grid-cols-2 min-[1050px]:grid-cols-4 list-none p-0 m-0">{steps.map(([t, d], i) => (
        <li key={t} className="ew-card p-6"><span className="w-10 h-10 rounded-full grid place-items-center font-semibold text-white" style={{ background: '#2746FF' }}>{i + 1}</span><h3 className="text-[24px] font-medium mt-4">{t}</h3><p className="mt-1.5 text-[15.5px] leading-[1.5]" style={ink3}>{d}</p></li>))}</ol>
      <svg viewBox="0 0 1000 60" preserveAspectRatio="none" className="block w-full h-[56px] mt-3 max-[699px]:hidden" aria-hidden="true"><path className="ew-flow" d="M60 10 C300 60 700 60 940 10" fill="none" stroke="#FF8F6B" strokeWidth="4" vectorEffect="non-scaling-stroke" /></svg>
      <p className="text-[15px] text-center max-[699px]:mt-4" style={ink3}>…and back to the start, with a deeper market each time.</p>
    </div>
  )
}
