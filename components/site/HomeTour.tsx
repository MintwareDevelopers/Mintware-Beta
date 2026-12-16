'use client'
// The product tour: pick something to do and the picture changes, then "Try it" opens the real page.
import Link from 'next/link'
import { useState } from 'react'
import { StillLine, TokenDot, YourMoney } from '@/components/earn/ui'

const ITEMS = [
  { t: 'Earn', d: 'Put dollars into a market. People pay a small fee to trade there, and everyone in it shares the fees.', href: '/app/markets', a: 'Try it with test money' },
  { t: 'Swap', d: 'Change one token for another. You see the price and every fee before you say yes.', href: '/app/swap', a: 'Open swap, real money' },
  { t: 'Take out', d: 'Any time, with no notice. You see exactly what you’ll get first.', href: '/app/portfolio', a: 'See your portfolio' },
  { t: 'Bring an asset', d: 'You have a token for something real. We can give it somewhere to trade.', href: '/issuers', a: 'See how it works' },
]
const Row = ({ a, b }: { a: string; b: string }) => <p className="flex justify-between gap-4 py-3 text-[16px]" style={{ borderTop: '1px solid #E0E6F6' }}><span style={{ color: 'var(--mw-ink-3)' }}>{a}</span><b className="font-semibold text-right">{b}</b></p>
const PICS = [
  <div key="e"><div className="flex items-center gap-3"><TokenDot symbol="ETH" size={44} /><span><b className="font-semibold text-[18px]">Ether</b><small className="block" style={{ color: 'var(--mw-ink-3)' }}>Paired with USDC</small></span></div><StillLine moving /><Row a="You put in" b="100 USDC" /><Row a="Earns from" b="Trading fees" /><Row a="Getting out" b="Any time" /></div>,
  <div key="s"><p className="font-display text-[26px]">Swap</p><div className="rounded-[16px] p-4 mt-3 flex items-center justify-between bg-[#F1F4FD]"><span className="font-display text-[30px]">100</span><span className="flex items-center gap-2 font-semibold"><TokenDot symbol="USDC" size={28} />USDC</span></div><div className="rounded-[16px] p-4 mt-2 flex items-center justify-between bg-[#F1F4FD]"><span className="font-display text-[30px]">0.032</span><span className="flex items-center gap-2 font-semibold"><TokenDot symbol="ETH" size={28} />Ether</span></div><div className="mt-3"><Row a="Goes to" b="Your wallet" /></div></div>,
  <div key="o"><p className="font-display text-[26px] mb-3">Check before you take it out</p><Row a="You get USDC" b="about 52.10" /><Row a="You get Ether" b="about 0.0153" /><Row a="Goes to" b="Your wallet" /><div className="mt-3"><YourMoney note="Nothing moves until you say yes">Still in the market</YourMoney></div></div>,
  <div key="i"><p className="font-display text-[26px] mb-3">From papers to market</p>{['Show us the papers', 'Answer a few questions', 'A person checks it', 'You sign, and it opens'].map((s, i) => <p key={s} className="flex items-center gap-3 py-3 text-[16px]" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}><span className="w-7 h-7 rounded-full grid place-items-center text-[14px] font-semibold" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>{i + 1}</span>{s}</p>)}</div>,
]
export function HomeTour() {
  const [at, setAt] = useState(0)
  return (
    <div className="grid gap-4 mt-9 min-[900px]:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]">
      <div className="grid gap-1.5 content-start">{ITEMS.map((x, i) => (
        <div key={x.t} className="rounded-[20px]" style={i === at ? { background: '#fff', boxShadow: 'var(--mw-card)' } : undefined}>
          <button aria-expanded={i === at} onClick={() => setAt(i)} className="font-display w-full text-left bg-transparent border-0 cursor-pointer px-6 min-h-[64px] text-[24px]" style={{ color: i === at ? 'var(--mw-ink)' : 'var(--mw-ink-3)' }}>{x.t}</button>
          {i === at && <div className="px-6 pb-6"><p className="text-[16.5px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{x.d}</p><Link href={x.href} className="ew-btn-2 mt-4">{x.a}</Link></div>}
        </div>))}</div>
      <div className="ew-vivid p-[clamp(20px,5vw,64px)] grid place-items-center min-h-[460px]" style={{ background: 'radial-gradient(80% 60% at 100% 100%,#A9D0FF,transparent 70%),var(--mw-vivid)' }}><div key={at} className="ew-in bg-white rounded-[24px] p-6 w-full max-w-[430px]" style={{ color: 'var(--mw-ink)', boxShadow: '0 50px 90px -34px #0A1A8C' }}>{PICS[at]}<p className="mt-3 text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>An example, not live numbers.</p></div></div>
    </div>
  )
}
