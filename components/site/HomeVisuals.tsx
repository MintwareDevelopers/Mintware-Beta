'use client'
// The homepage pictures from the blue design: the app window rising out of the ribbon, who pays you, the way out,
// being paid in parts, and the glass cube. Examples are labelled as examples; anything stated as fact is true today.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { TokenDot } from '@/components/earn/ui'
import { useMarkets } from '@/components/earn/useEarn'
import { pairSymbols, tokenName } from '@/lib/earn/labels'

const ink3 = { color: 'var(--mw-ink-3)' }
// The same flat pale blue as the homepage's other panels, so the new pictures sit in the page.
const PALE = '#E9EEFD'
const Logo = () => <svg width="24" height="24" viewBox="0 0 27 27" aria-hidden="true"><rect width="27" height="27" rx="8" fill="#3350E8" /><path d="M7 19v-9l6.5 6 6.5-6v9" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" /></svg>
const NAV: [string, string][] = [['Home', 'M3 9l7-6 7 6v8h-5v-5H8v5H3z'], ['Market', 'M3 15l5-5 3 3 6-7'], ['Portfolio', 'M3 6h14v10H3zM7 6V4h6v2'], ['Activity', 'M3 5h14M3 10h14M3 15h9']]
// A gentle example line for the picture. It is not anyone's money and the window says so.
const LINE = 'M0,150 C60,148 90,140 140,134 S220,138 270,120 360,112 420,96 520,92 580,70 660,64 720,50 800,40'

/** A picture of the app: what the portfolio looks like once something is working. */
export function HeroWindow() {
  return (
    <div className="relative" aria-label="An example of the app" role="img">
      <div aria-hidden="true" className="grid min-[760px]:grid-cols-[176px_minmax(0,1fr)] rounded-t-[22px] overflow-hidden text-left h-[560px] max-[759px]:h-[520px]" style={{ maskImage: 'linear-gradient(#000 72%, transparent)', WebkitMaskImage: 'linear-gradient(#000 72%, transparent)', background: '#F6F8FF', boxShadow: '0 0 0 1px #ffffffb3, 0 0 0 9px #ffffff5c, 0 50px 110px -30px #1a2fb08c' }}>
        <div className="max-[759px]:hidden bg-white px-3 py-5 flex flex-col gap-0.5" style={{ borderRight: '1px solid #E3E9F8' }}>
          <span className="flex items-center gap-2 px-2.5 pb-5 font-display text-[18px] font-semibold"><Logo />Mintware</span>
          {NAV.map(([t, d], i) => <span key={t} className="flex items-center gap-2.5 px-2.5 min-h-[38px] rounded-[9px] text-[14.5px] font-medium" style={i ? { color: '#566089' } : { background: '#F1F4FD', color: '#0B1440', fontWeight: 600 }}><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>{t}</span>)}
        </div>
        <div className="p-5 min-[760px]:px-7">
          <div className="flex items-center gap-3 mb-4"><span className="flex-1 max-w-[300px] rounded-[10px] bg-white px-3.5 min-h-[38px] flex items-center text-[14px]" style={{ ...ink3, boxShadow: '0 0 0 1px #E3E9F8' }}>Search tokens</span><span className="ml-auto text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5" style={{ background: '#FFE6DC', color: '#A43C17' }}>Example</span></div>
          <div className="grid gap-5 min-[1100px]:grid-cols-[minmax(0,1fr)_280px]">
            <div className="min-w-0">
              <div className="ew-vivid p-5 pb-0">
                <small className="text-[14px]">Working for you</small>
                <p className="font-display text-[40px] leading-[1.1]">$2,480.00</p>
                <p className="ew-dim text-[14px]">Bitcoin and Ether markets</p>
                <svg viewBox="0 0 800 170" preserveAspectRatio="none" className="block w-[calc(100%+40px)] -mx-5 h-[150px] mt-1"><defs><linearGradient id="hw" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".36" /><stop offset="1" stopColor="#fff" stopOpacity=".02" /></linearGradient></defs><path d={`${LINE} L800,170 L0,170Z`} fill="url(#hw)" /><path className="ew-grow" pathLength={1} d={LINE} fill="none" stroke="#fff" strokeWidth="2.6" vectorEffect="non-scaling-stroke" /></svg>
              </div>
              <div className="ew-card flex items-center gap-3 p-3.5 mt-3"><TokenDot symbol="USDC" size={34} /><p className="flex-1 text-[14.5px] leading-[1.35]"><b className="font-semibold">600 USDC is sitting still</b><br /><span style={ink3}>It could be earning trading fees</span></p><span className="ew-btn !min-h-[36px] !px-3.5 !text-[13.5px]">Put it to work</span></div>
              <div className="ew-card px-4 mt-3">
                {([['WBTC', 'Bitcoin', 'Trading fees and lending', '$1,480.00'], ['ETH', 'Ether', 'Trading fees', '$1,000.00']] as const).map(([s, n, e, v], i) => <div key={s} className="flex items-center gap-3 py-3" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}><TokenDot symbol={s} size={32} /><span className="flex-1 text-[14.5px] leading-[1.3]"><b className="font-semibold">{n}</b><small className="block text-[13px]" style={ink3}>{e}</small></span><b className="font-semibold text-[14.5px]">{v}</b></div>)}
              </div>
            </div>
            <div className="ew-card p-4 grid gap-3 content-start max-[1099px]:hidden">
              <div className="ew-seg"><button tabIndex={-1} aria-pressed="true">Earn</button><button tabIndex={-1}>Take out</button></div>
              <span className="text-[13.5px]" style={ink3}>How much?</span>
              <span className="rounded-[13px] px-3.5 bg-[#F1F4FD] font-display text-[32px] h-[58px] flex items-center justify-between">600<b className="font-sans font-semibold text-[14px]">USDC</b></span>
              {[['Earns from', 'Trading fees and lending'], ['Getting out', 'When the lender can pay']].map(([k, v]) => <p key={k} className="flex justify-between gap-3 text-[13.5px]"><span style={ink3}>{k}</span><b className="font-semibold text-right">{v}</b></p>)}
              <span className="ew-btn">Review</span>
            </div>
          </div>
        </div>
      </div>
      <Float className="left-[-34px] top-[300px]" delay="0s"><TokenDot symbol="WBTC" size={36} /><span><b className="font-semibold">Bitcoin market</b><br /><span style={ink3}>Spare dollars lent through Aave</span></span></Float>
      <Float className="right-[-30px] top-[440px]" delay="-3s"><span className="w-9 h-9 rounded-full grid place-items-center" style={{ background: '#E6ECFF', color: '#1F3BE0' }}><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 3v10M6 9l4 4 4-4M4 17h12" /></svg></span><span><b className="font-semibold">Take out any time</b><br /><span style={ink3}>See what you get first</span></span></Float>
    </div>
  )
}
const Float = ({ className, delay, children }: { className: string; delay: string; children: React.ReactNode }) => (
  <div aria-hidden="true" className={`absolute z-[2] max-[1099px]:hidden ew-float flex gap-3 items-center rounded-[16px] px-4 py-3 text-[14.5px] leading-[1.35] ${className}`} style={{ animationDelay: delay, background: '#ffffffeb', backdropFilter: 'blur(14px)', boxShadow: '0 22px 50px -18px #1a2fb07a, 0 0 0 1px #fff' }}>{children}</div>
)

/** How every dollar earns: one dollar goes in, works two ways, and its share comes back. Names today's lending
 *  markets from chain; shows no rates (test networks have too little trading to show an honest one). */
export function PayFlow() {
  const m = useMarkets()
  const lenders = m.data.filter((x) => x.lending && x.lending !== 'unknown').map((x) => tokenName(pairSymbols(x.pairLabel)[0]))
  const today = m.state !== 'ok' ? null : lenders.length ? `Today that’s the ${lenders.join(' and ')} market${lenders.length > 1 ? 's' : ''}.` : 'No market lends today.'
  const cards: [string, string, string][] = [
    ['#FF8F6B', 'It works in trades', 'Every time someone swaps in the market, they pay a small fee. It stays in the market, shared by everyone in it.'],
    ['#2746FF', 'Spare dollars are lent out', `Dollars the market isn’t using can be lent out, and borrowers pay interest on them. Only in markets that lend.${today ? ` ${today}` : ''}`],
  ]
  return (
    <div>
      <h2 className="text-[clamp(36px,4.9vw,64px)] leading-[1.02]">How every dollar earns</h2>
      <p className="mt-4 text-[19px] leading-[1.5] max-w-[52ch]" style={{ color: 'var(--mw-ink-2)' }}>Follow one dollar. It goes into a market, works in two ways, and your share comes back to you.</p>
      <div className="rounded-[28px] mt-9 px-[clamp(14px,3vw,40px)] py-[clamp(18px,3vw,34px)] overflow-hidden" style={{ background: 'linear-gradient(180deg,#EEF2FD,#F6F8FF)' }}>
        <DollarFlow vertical={false} />
        <DollarFlow vertical />
      </div>
      <div className="grid gap-4 mt-4 min-[860px]:grid-cols-2">{cards.map(([c, t, d]) => (
        <div key={t} className="ew-card p-6 flex gap-4"><i className="w-3 rounded-full shrink-0" style={{ background: c }} aria-hidden="true" /><span><h3 className="text-[22px] font-medium">{t}</h3><p className="mt-1.5 text-[16px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{d}</p></span></div>))}</div>
    </div>
  )
}

/** Two ribbons split from your dollar and merge back to you, with coins travelling along them. */
function DollarFlow({ vertical: v }: { vertical: boolean }) {
  const [moving, setMoving] = useState(false)
  useEffect(() => { const q = matchMedia('(prefers-reduced-motion: reduce)'), on = () => setMoving(!q.matches); const t = setTimeout(on, 0); q.addEventListener('change', on); return () => { clearTimeout(t); q.removeEventListener('change', on) } }, [])
  const W = v ? 360 : 1100, H = v ? 640 : 360
  // anchor points: your dollar, the two lanes, and you
  const A = v ? [180, 70] : [110, 180], B = v ? [180, 570] : [990, 180]
  const top = v ? 'M180 70 C180 200 70 220 70 320 S180 440 180 570' : 'M110 180 C300 180 330 70 550 70 S800 180 990 180'
  const bot = v ? 'M180 70 C180 200 290 220 290 320 S180 440 180 570' : 'M110 180 C300 180 330 290 550 290 S800 180 990 180'
  const laneA = v ? [70, 320] : [550, 70], laneB = v ? [290, 320] : [550, 290]
  // Coins travel with the SVG's own animation (the site's CSS pipeline drops motion-path rules). None for reduced motion.
  const coin = (path: string, delay: number, color: string, key: string) => moving ? (
    <g key={key} opacity="0">
      <circle r="11" fill="#fff" stroke={color} strokeWidth="3" /><text y="4.5" textAnchor="middle" fontSize="12" fontWeight="700" fill={color}>$</text>
      <animateMotion dur="4.8s" begin={`${delay}s`} repeatCount="indefinite" path={path} />
      <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.08;0.92;1" dur="4.8s" begin={`${delay}s`} repeatCount="indefinite" />
    </g>
  ) : null
  const label = (at: number[], t: string, s: string, c: string) => (
    <g transform={`translate(${at[0]} ${at[1]})`}>
      <rect x={v ? -74 : -118} y="-30" width={v ? 148 : 236} height="60" rx="18" fill="#fff" stroke={c} strokeOpacity=".35" />
      <text y="-4" textAnchor="middle" fontSize={v ? 14.5 : 17} fontWeight="600" fill="#0B1440">{t}</text>
      <text y="17" textAnchor="middle" fontSize={v ? 12.5 : 14} fill="#566089">{s}</text>
    </g>
  )
  return (
    <svg className={`${v ? 'min-[720px]:hidden' : 'max-[719px]:hidden'} block w-full h-auto`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Your dollar goes into a market and splits two ways: it works in trades, where swaps pay fees, and spare dollars are lent out, where borrowers pay interest in markets that lend. Both come back to you as your share." style={{ fontFamily: 'var(--font-geist, Geist), Arial' }}>
      <defs>
        <linearGradient id={`fa${v}`} x1="0" x2="1" y1="0" y2={v ? 1 : 0}><stop stopColor="#FFB59B" /><stop offset=".5" stopColor="#FF8F6B" /><stop offset="1" stopColor="#FFB59B" /></linearGradient>
        <linearGradient id={`fb${v}`} x1="0" x2="1" y1="0" y2={v ? 1 : 0}><stop stopColor="#6AA5FF" /><stop offset=".5" stopColor="#2746FF" /><stop offset="1" stopColor="#6AA5FF" /></linearGradient>
      </defs>
      <path d={top} fill="none" stroke={`url(#fa${v})`} strokeWidth="34" strokeLinecap="round" opacity=".28" />
      <path d={bot} fill="none" stroke={`url(#fb${v})`} strokeWidth="34" strokeLinecap="round" opacity=".28" />
      <path className="ew-flow" d={top} fill="none" stroke="#FF8F6B" strokeWidth="4" />
      <path className="ew-flow" d={bot} fill="none" stroke="#2746FF" strokeWidth="4" />
      {[0, 1.6, 3.2].map((d) => coin(top, d, '#E5603F', `a${d}`))}
      {[0.8, 2.4, 4].map((d) => coin(bot, d, '#1F3BE0', `b${d}`))}
      {label(laneA, 'Works in trades', 'swaps pay a fee', '#FF8F6B')}
      {label(laneB, 'Lent out when spare', 'borrowers pay interest', '#2746FF')}
      <g transform={`translate(${A[0]} ${A[1]})`}><circle r={v ? 44 : 56} fill="#fff" /><circle r={v ? 34 : 44} fill="#0B1440" /><text y={v ? 8 : 10} textAnchor="middle" fontSize={v ? 24 : 30} fontWeight="600" fill="#fff" style={{ fontFamily: 'var(--font-funnel, Funnel Display), sans-serif' }}>$1</text></g>
      <text x={A[0]} y={A[1] + (v ? -58 : 82)} textAnchor="middle" fontSize={v ? 14 : 16} fontWeight="600" fill="#0B1440">Your dollar goes in</text>
      <g transform={`translate(${B[0]} ${B[1]})`}><circle r={v ? 44 : 56} fill="#fff" /><circle r={v ? 34 : 44} fill="#2746FF" /><g transform={`scale(${v ? 1.3 : 1.65}) translate(-10 -10)`} fill="none" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d="M3 6.5h14v10H3z" /><path d="M3 6.5l10-3v3" /><path d="M13 11.5h4" /></g></g>
      <text x={B[0]} y={B[1] + (v ? 64 : 82)} textAnchor="middle" fontSize={v ? 14 : 16} fontWeight="600" fill="#0B1440">Your share comes back</text>
    </svg>
  )
}

/** A ring of ticks; `n` of 30 lit. */
function Dial({ n, color, big, small }: { n: number; color: string; big: string; small?: string }) {
  return (
    <svg viewBox="0 0 160 160" className="w-full max-w-[170px] mx-auto" aria-hidden="true">
      {Array.from({ length: 30 }, (_, i) => <line key={i} x1="80" y1="8" x2="80" y2="26" stroke={i < n ? color : '#CFD8F3'} strokeWidth="5.5" strokeLinecap="round" transform={`rotate(${i * 12} 80 80)`} />)}
      <text x="80" y={small ? 78 : 88} textAnchor="middle" fontSize="21" fontWeight="500" fill="#0B1440" style={{ fontFamily: 'var(--font-funnel, Funnel Display), Arial' }}>{big}</text>
      {small && <text x="80" y="104" textAnchor="middle" fontSize="21" fontWeight="500" fill="#0B1440" style={{ fontFamily: 'var(--font-funnel, Funnel Display), Arial' }}>{small}</text>}
    </svg>
  )
}

/** The way out comes first, and being paid in parts. */
export function ExitPanels() {
  const panel = 'rounded-[22px] p-7 max-sm:p-5 flex flex-col overflow-hidden'
  return (
    <div className="grid gap-4 mt-4 min-[900px]:grid-cols-2">
      <div className={panel} style={{ background: PALE }}>
        <h3 className="text-[24px] font-medium">The way out comes first</h3>
        <p className="mt-1.5 text-[16px] max-w-[42ch]" style={{ color: 'var(--mw-ink-2)' }}>Every market shows how you get your money back before you put anything in.</p>
        <div className="grid grid-cols-2 gap-5 text-center mt-auto pt-8">
          <div><Dial n={30} color="#2746FF" big="Any time" /><b className="font-semibold">Markets open now</b><small className="block text-[14px]" style={ink3}>No notice, no lock</small></div>
          <div><Dial n={12} color="#FF8F6B" big="Set by" small="the issuer" /><b className="font-semibold">Wrapped assets, next</b><small className="block text-[14px]" style={ink3}>Shown before you start</small></div>
        </div>
      </div>
      <div className={panel} style={{ background: PALE }}>
        <h3 className="text-[24px] font-medium">Paid in part, never stuck</h3>
        <p className="mt-1.5 text-[16px] max-w-[44ch]" style={{ color: 'var(--mw-ink-2)' }}>If a market can’t pay all of it at once, you get what it can pay now. The rest stays yours, in the market, until you ask again.</p>
        <div className="ew-card p-5 mt-auto">
          <div className="flex justify-between gap-3 items-center text-[15.5px]"><b className="font-semibold">Taking $800 out of Bitcoin</b><span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5 whitespace-nowrap" style={{ background: '#FFE6DC', color: '#A43C17' }}>Example</span></div>
          <div className="flex gap-[3px] h-3 my-3.5" aria-hidden="true"><i className="rounded-[3px]" style={{ width: '62.5%', background: '#2746FF' }} /><i className="rounded-[3px]" style={{ width: '37.5%', background: '#9CC7FF' }} /></div>
          <div className="grid grid-cols-3 gap-3 text-[14px]">{[['$500', 'In your wallet now'], ['$300', 'Still yours, in the market'], ['Later', 'Ask again when the lender has cash']].map(([a, b]) => <span key={b}><b className="font-semibold text-[18px] block">{a}</b><span style={ink3}>{b}</span></span>)}</div>
        </div>
      </div>
    </div>
  )
}

/** A building inside a clear glass cube: a real asset, wrapped. Drawn in isometric projection. */
export function GlassCube({ className = '' }: { className?: string }) {
  const s = 118, cx = 230, cy = 262
  const q = (x: number, y: number, z: number) => `${(cx + (x - y) * 0.866 * s).toFixed(1)},${(cy + (x + y) * 0.5 * s - z * s).toFixed(1)}`
  const pl = (P: number[][], fill: string, extra: React.SVGProps<SVGPolygonElement> = {}, k?: string) => <polygon key={k} points={P.map((p) => q(p[0], p[1], p[2])).join(' ')} fill={fill} {...extra} />
  const box = (a: number, b: number, h: number, o: number) => <>{pl([[a, o, h], [b, o, h], [b, b + o - a, h], [a, b + o - a, h]], '#F4F8FF')}{pl([[a, b + o - a, 0], [b, b + o - a, 0], [b, b + o - a, h], [a, b + o - a, h]], '#8FB4FF')}{pl([[b, o, 0], [b, b + o - a, 0], [b, b + o - a, h], [b, o, h]], '#5D89FF')}</>
  const win: React.ReactNode[] = []
  for (let i = 0; i < 3; i++) for (let j = 0; j < 5; j++) {
    const u = -0.36 + i * 0.27, z = 0.16 + j * 0.23
    win.push(pl([[u, 0.5, z], [u + 0.16, 0.5, z], [u + 0.16, 0.5, z + 0.13], [u, 0.5, z + 0.13]], (i + j) % 4 === 1 ? '#FFB59B' : '#fff', { opacity: 0.92 }, `a${i}${j}`))
    win.push(pl([[0.5, u, z], [0.5, u + 0.16, z], [0.5, u + 0.16, z + 0.13], [0.5, u, z + 0.13]], (i * 2 + j) % 5 === 2 ? '#FFB59B' : '#DBE7FF', { opacity: 0.85 }, `b${i}${j}`))
  }
  const E = { stroke: '#fff', strokeWidth: 2, strokeLinejoin: 'round' as const }, F = { stroke: '#ffffff80', strokeWidth: 1.5 }
  return (
    <svg className={className} viewBox="0 -64 460 500" role="img" aria-label="A building inside a clear glass cube">
      <defs><linearGradient id="gc" x2="1" y2="1"><stop stopColor="#fff" stopOpacity=".42" /><stop offset="1" stopColor="#fff" stopOpacity=".07" /></linearGradient></defs>
      <ellipse cx="230" cy="372" rx="205" ry="54" fill="#1630C8" opacity=".35" />
      {pl([[-0.95, -0.95, 0], [0.95, -0.95, 0], [0.95, 0.95, 0], [-0.95, 0.95, 0]], '#ffffff33', E)}
      {pl([[-0.95, -0.95, 0], [0.95, -0.95, 0], [0.95, -0.95, 1.75], [-0.95, -0.95, 1.75]], '#ffffff12', F)}
      {pl([[-0.95, -0.95, 0], [-0.95, 0.95, 0], [-0.95, 0.95, 1.75], [-0.95, -0.95, 1.75]], '#ffffff12', F)}
      {box(-0.5, 0.5, 1.36, -0.5)}{win}
      {pl([[-0.95, 0.95, 0], [0.95, 0.95, 0], [0.95, 0.95, 1.75], [-0.95, 0.95, 1.75]], 'url(#gc)', E)}
      {pl([[0.95, -0.95, 0], [0.95, 0.95, 0], [0.95, 0.95, 1.75], [0.95, -0.95, 1.75]], '#ffffff1c', E)}
      {pl([[-0.95, -0.95, 1.75], [0.95, -0.95, 1.75], [0.95, 0.95, 1.75], [-0.95, 0.95, 1.75]], '#ffffff40', E)}
    </svg>
  )
}

export const SeeAll = () => <Link href="/app/markets#live" className="ew-btn-2">See everything trading</Link>
