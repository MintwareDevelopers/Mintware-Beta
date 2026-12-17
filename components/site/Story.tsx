'use client'
// The homepage story: a token isn't a market, why depth matters, three ways in, and the loop that ties them
// together. Examples are labelled; anything stated as fact is true today.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'

const h2 = 'text-[clamp(36px,4.9vw,64px)] leading-[1.02]'
const ink2 = { color: 'var(--mw-ink-2)' }
const ink3 = { color: 'var(--mw-ink-3)' }

// A gentle random walk, the same every time (seeded), so the chart reads as a live price without being data.
const WALK: number[] = (() => { const raw: number[] = []; let x = 7, v = 0; for (let i = 0; i < 204; i++) { x = (x * 9301 + 49297) % 233280; v += (x / 233280 - 0.47) * 1.1; raw.push(v) } return raw.slice(4).map((_, i) => (raw[i] + raw[i + 1] + raw[i + 2] + raw[i + 3] + raw[i + 4]) / 5) })()

/** The same token, on its own and then with a market. It switches to "with a market" once when scrolled into view
 *  (not for people who prefer less motion), and a switch flips between the two. Example numbers, labelled. */
export function TokenVsMarket() {
  const [on, setOn] = useState(false)
  const [tick, setTick] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const still = useRef(false)
  useEffect(() => {
    still.current = matchMedia('(prefers-reduced-motion: reduce)').matches
    const el = box.current
    if (!el || still.current) return
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { setTimeout(() => setOn(true), 700); io.disconnect() } }, { threshold: 0.5 })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!on || still.current) return
    const t = setInterval(() => setTick((n) => n + 1), 1100)
    return () => clearInterval(t)
  }, [on])
  const walk = WALK
  const W = 600, H = 200, n = 40
  const pts = walk.slice(tick % 160, (tick % 160) + n)
  const lo = Math.min(...pts), hi = Math.max(...pts)
  const path = pts.map((v, i) => `${((i / (n - 1)) * W).toFixed(1)},${(H - 24 - ((v - lo) / (hi - lo || 1)) * (H - 48)).toFixed(1)}`).join('L')
  const TRADES: [string, number][] = [['buys', 2000], ['sells', 500], ['buys', 12000], ['sells', 3400], ['buys', 800], ['buys', 5200], ['sells', 1500]]
  const feed = on ? Array.from({ length: Math.min(4, tick + 1) }, (_, i) => TRADES[(tick - i + TRADES.length * 99) % TRADES.length]) : []
  const trades = on ? 1240 + tick * 3 : 0
  const fees = on ? 412.6 + tick * 4.35 : 0
  const price = on ? 12.4 + (pts[pts.length - 1] - pts[0]) * 0.02 : null
  return (
    <div>
      <h2 className={h2}>A token isn’t a market</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[54ch]" style={ink2}>A token on its own just sits there. Give it a market and people can trade it, price it, and pay a fee every time, to the people who built that market.</p>
      <div ref={box} className={`mt-9 rounded-[28px] p-[clamp(20px,3vw,34px)] transition-colors duration-700 ${on ? 'text-white' : ''}`} style={on ? { background: 'var(--mw-vivid)', boxShadow: '0 30px 70px -30px rgba(39,70,255,.75)' } : { background: '#fff', boxShadow: 'var(--mw-card)' }}>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <span className="flex items-center gap-3"><svg width="44" height="44" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="18" fill={on ? '#fff' : '#2F8F83'} /><path d="M9 18l9-8 9 8h-2.5v8h-13v-8z" fill={on ? '#2F8F83' : '#fff'} /><path d="M16 20h4v6h-4z" fill={on ? '#fff' : '#2F8F83'} /></svg><span><b className="font-semibold text-[18px]">Oak Street token</b><small className="block text-[14px]" style={on ? { color: '#DFE8FF' } : ink3}>Example</small></span></span>
          <div className="flex gap-1 rounded-[14px] p-1" style={{ background: on ? 'rgba(255,255,255,.16)' : '#F1F4FD' }} role="group" aria-label="Show the token">
            {([['On its own', false], ['With a market', true]] as const).map(([t, v]) => <button key={t} aria-pressed={on === v} onClick={() => setOn(v)} className="min-h-[40px] px-4 rounded-[11px] border-0 cursor-pointer text-[14.5px] font-semibold" style={on === v ? { background: '#fff', color: '#1F3BE0' } : { background: 'transparent', color: on ? '#DFE8FF' : 'var(--mw-ink-3)' }}>{t}</button>)}
          </div>
        </div>
        <div className="grid gap-6 mt-6 min-[900px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-stretch">
          <div className="min-w-0">
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full h-[200px]" aria-hidden="true">
              <defs><linearGradient id="tvm" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".32" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient></defs>
              {on ? <><path d={`M${path}L${W},${H}L0,${H}Z`} fill="url(#tvm)" /><path d={`M${path}`} fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /></>
                : <path d={`M0 ${H / 2}H${W}`} stroke="#C9D2EE" strokeWidth="3" strokeDasharray="2 10" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
            </svg>
            <div className="grid grid-cols-3 gap-3 mt-4">
              {[['Price', price == null ? 'None' : `$${price.toFixed(2)}`], ['Trades today', trades.toLocaleString('en-US')], ['Fees to its builders', `$${fees.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`]].map(([k, v]) => (
                <div key={k}><small className="block text-[13.5px]" style={on ? { color: '#DFE8FF' } : ink3}>{k}</small><p className="font-display text-[clamp(24px,2.6vw,34px)] leading-[1.15] tabular-nums">{v}</p></div>))}
            </div>
          </div>
          <div className="rounded-[20px] p-4 flex flex-col gap-2 min-h-[220px]" style={{ background: on ? 'rgba(255,255,255,.12)' : '#F6F8FF' }} aria-live="off">
            <small className="text-[13.5px] font-semibold" style={on ? { color: '#DFE8FF' } : ink3}>Trades</small>
            {on ? feed.map(([side, amt], i) => (
              <p key={`${tick}-${i}`} className={`flex justify-between rounded-[12px] px-3.5 py-2.5 text-[15px] ${i === 0 ? 'ew-in' : ''}`} style={{ background: 'rgba(255,255,255,.14)' }}><span>Someone {side} ${amt.toLocaleString('en-US')}</span><b className="font-semibold">+${((amt * 0.3) / 100).toFixed(2)} fee</b></p>))
              : <p className="m-auto text-center text-[15.5px] leading-[1.5] max-w-[22ch]" style={ink3}>Nobody can trade it. There’s no price, and selling it means finding a buyer yourself.</p>}
          </div>
        </div>
      </div>
    </div>
  )
}

const DEPTHS = [10_000, 50_000, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000]
/** How far a trade moves the price in a simple market split evenly between dollars and the token (x·y = k).
 *  A buy of `trade` dollars lifts it by (1 + t/L)² − 1; selling tokens worth `trade` drops it by 1 − 1/(1 + t/L)²,
 *  where L is the dollar side, half the market. Exported for tests. */
export function impactPct(depth: number, side: 'buy' | 'sell' = 'buy', trade = 1000) {
  const r = (1 + trade / (depth / 2)) ** 2
  return side === 'buy' ? (r - 1) * 100 : (1 - 1 / r) * 100
}
const pct = (v: number) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2))

export function DepthSlider() {
  const [i, setI] = useState(0), [side, setSide] = useState<'buy' | 'sell'>('sell')
  const d = DEPTHS[i], impact = impactPct(d, side), up = side === 'buy'
  const money = d >= 1e6 ? `$${d / 1e6} million` : `$${d.toLocaleString('en-US')}`
  // Drawn to scale: 340 px of height is a 100% price move. A buy starts low so it can rise; a sale starts high.
  const W = 600, H = 320, cut = 330, P0 = 12.4, k = 340
  const p1 = up ? P0 * (1 + impact / 100) : P0 * (1 - impact / 100)
  const y0 = up ? 250 : 80, y1 = up ? y0 - (impact / 100) * k : y0 + (impact / 100) * k
  const big = Math.abs(y1 - y0) > 56
  const before = `M0 ${y0 + 4} C40 ${y0 - 4} 70 ${y0 + 6} 110 ${y0 + 1} S180 ${y0 - 5} 220 ${y0 + 3} 290 ${y0 + 2} ${cut} ${y0}`
  const color = up ? '#2746FF' : '#E5603F'
  return (
    <div>
      <h2 className={h2}>Depth is what makes a market work</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[56ch]" style={ink2}>The more money in a market, the less one trade moves the price, up or down. Pick a trade and drag to see it.</p>
      <div className="ew-card p-[clamp(20px,3vw,34px)] mt-8 grid gap-8 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center">
        <div>
          <div className="ew-seg max-w-[300px]" role="group" aria-label="Trade"><button aria-pressed={side === 'buy'} onClick={() => setSide('buy')}>Buy $1,000</button><button aria-pressed={side === 'sell'} onClick={() => setSide('sell')}>Sell $1,000</button></div>
          <label htmlFor="depth" className="block text-[15px] mt-6" style={ink3}>Money in the market</label>
          <p className="font-display text-[clamp(36px,3.8vw,48px)] leading-[1.1]">{money}</p>
          <input id="depth" type="range" min={0} max={DEPTHS.length - 1} step={1} value={i} onChange={(e) => setI(Number(e.target.value))} className="w-full mt-4 accent-[#2746FF] h-6 cursor-pointer" aria-valuetext={money} />
          <div className="flex justify-between text-[13.5px] mt-1" style={ink3}><span>$10,000</span><span>$10 million</span></div>
          <p className="mt-6 text-[15px]" style={ink3}>{up ? 'A $1,000 purchase moves the price up by' : 'A $1,000 sale moves the price down by'}</p>
          <p className="font-display text-[clamp(46px,5vw,64px)] leading-[1.05] tabular-nums" style={{ color: up ? '#1F3BE0' : '#C2410C' }} aria-live="polite">{up ? '+' : '−'}{pct(impact)}%</p>
        </div>
        <div className="rounded-[20px] p-4 min-w-0" style={{ background: '#F6F8FF' }}>
          <svg viewBox={`0 0 ${W} ${H}`} className="block w-full h-auto" role="img" aria-label={`Price chart: a $1,000 ${up ? 'purchase lifts' : 'sale drops'} the price from $${P0.toFixed(2)} to $${p1.toFixed(2)}, ${up ? 'up' : 'down'} ${pct(impact)}%`}>
            <defs>
              <linearGradient id="dfill" x2="0" y2="1"><stop stopColor="#2746FF" stopOpacity=".16" /><stop offset="1" stopColor="#2746FF" stopOpacity="0" /></linearGradient>
              <linearGradient id="dgap" x2="0" y2="1"><stop stopColor={color} stopOpacity={up ? '.08' : '.22'} /><stop offset="1" stopColor={color} stopOpacity={up ? '.22' : '.08'} /></linearGradient>
            </defs>
            {/* before the trade: a calm line around the starting price */}
            <path d={`${before}L${cut},${H}L0,${H}Z`} fill="url(#dfill)" />
            <path d={before} fill="none" stroke="#0B1440" strokeWidth="3" strokeLinejoin="round" />
            {/* the old price, carried on as a ghost so the move is plain */}
            <path d={`M${cut} ${y0}H${W}`} stroke="#9AA6CC" strokeWidth="2" strokeDasharray="5 7" />
            <g style={{ transition: 'all .55s cubic-bezier(.2,.8,.3,1)' }}>
              <rect x={cut} y={Math.min(y0, y1)} width={W - cut} height={Math.max(1, Math.abs(y1 - y0))} fill="url(#dgap)" style={{ transition: 'all .55s cubic-bezier(.2,.8,.3,1)' }} />
              <path d={`M${cut} ${y0}L${cut + 26} ${y1}H${W}`} fill="none" stroke={color} strokeWidth="4" strokeLinejoin="round" strokeLinecap="round" style={{ transition: 'd .55s cubic-bezier(.2,.8,.3,1)' }} />
            </g>
            <circle cx={cut} cy={y0} r="8" fill="#0B1440" stroke="#fff" strokeWidth="3" />
            <rect x={cut - 66} y={y0 + (up ? 16 : -46)} width="132" height="30" rx="10" fill="#0B1440" />
            <text x={cut} y={y0 + (up ? 36 : -26)} textAnchor="middle" fontSize="15" fontWeight="600" fill="#fff">Your $1,000 {up ? 'buy' : 'sale'}</text>
            <text x="14" y={y0 - 12} fontSize="15" fontWeight="600" fill="#0B1440">${P0.toFixed(2)}</text>
            <text x={W - 12} y={y1 + (up ? -12 : 26)} textAnchor="end" fontSize="16" fontWeight="700" fill={color}>${p1.toFixed(2)}</text>
            {big
              ? <text x={(cut + W) / 2 + 14} y={(y0 + y1) / 2 + 16} textAnchor="middle" fontSize="44" fontWeight="600" fill={color} style={{ fontFamily: 'var(--font-funnel, Funnel Display), sans-serif' }}>{up ? '+' : '−'}{pct(impact)}%</text>
              : <text x={(cut + W) / 2 + 14} y={y0 + (up ? 40 : -22)} textAnchor="middle" fontSize="18" fontWeight="600" fill="#566089">Barely moves</text>}
          </svg>
          <p className="mt-2 text-[13.5px] leading-[1.5]" style={ink3}>Drawn to scale for a simple market split evenly between dollars and the token. A buy moves it more than a sale of the same size. Deeper is steadier either way.</p>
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
