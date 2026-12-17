import Link from 'next/link'
import { V2Nav } from '@/components/ui2/V2Nav'
import { Ribbon } from '@/components/site/Ribbon'
import { HomeTour } from '@/components/site/HomeTour'
import { HomeMarkets } from '@/components/site/HomeMarkets'
import { ExitPanels, GlassCube, HeroWindow, PayFlow, SeeAll } from '@/components/site/HomeVisuals'
import { LiveChain } from '@/components/earn/LiveChain'

// Homepage (blue redesign, 2026-12). Every sentence here has to be true of what runs today: earning is on test
// networks and comes from trading fees, plus lending only in markets whose page says so; swapping is real. Asset types we don't have are "next".

// Wider than the inner pages so the hero sits further left on large screens; matches the homepage header.
const wrap = 'mx-auto max-w-[1480px] px-[clamp(16px,3vw,32px)]'
const h2 = 'text-[clamp(36px,4.9vw,64px)] leading-[1.02]'

const SAFE: [string, string, boolean, string][] = [
  ['You say yes to every move', 'Nothing leaves your wallet unless you approve it.', false, 'M4 16l1-4 9-9 3 3-9 9zM12 5l3 3'],
  ['You can always take out', 'We can pause new money going in. We can’t stop yours coming out.', false, 'M10 3v10M6 9l4 4 4-4M4 17h12'],
  ['Prices can fall', 'If a token drops, what you have in its market drops too. Fees may not make up for it.', true, 'M3 6l5 5 3-3 6 6M17 10v4h-4'],
  ['No outside audit yet', 'Nobody independent has checked the contracts. Until then, earning is test money only.', true, 'M10 3l6 2.500v4.500c0 4-2.500 6-6 7.500-3.500-1.500-6-3.500-6-7.500V5.500zM10 8v3M10 13.500v.1'],
]
const NEXT: [string, string, string][] = [
  ['Now', 'Crypto', 'Bitcoin, Ether and Pons markets are open on test networks.'],
  ['Next', 'Stock Tokens and gold', 'Tokens that follow a share price or the price of gold.'],
  ['Next', 'Property and more', 'Tokens wrapped by the company that owns the asset. There’s a demo you can click through.'],
]
const FAQ: [string, string][] = [
  ['Is this real money?', 'Earning isn’t. It runs on public test networks, with test money anyone can get for free. The swap page is real: it trades real tokens on live networks.'],
  ['Where do the earnings come from?', 'From the fees people pay when they trade in a market. Each market’s page says what it earns from today, including whether it lends out dollars it isn’t using.'],
  ['What do I get when I take out?', 'Your share of both tokens in the market, so some dollars and some of the other token. The mix depends on prices that day. If the market can’t pay all of it at once, you’re paid part and keep the rest.'],
  ['Who holds my tokens?', 'A public contract on the network, and your wallet holds your share of it. Mintware can’t move your share.'],
  ['Does Mintware sell property or shares?', 'No. The company behind an asset creates and runs its token. Mintware gives that token somewhere to trade.'],
]

export default function HomePage() {
  return (
    <main className="min-h-screen overflow-x-clip" style={{ background: 'var(--mw-ground)', color: 'var(--mw-ink)' }}>
      <V2Nav wide />
      <section className="relative">
        <Ribbon className="absolute inset-x-0 -top-[90px] w-full h-[1000px] pointer-events-none max-[719px]:hidden" />
        <div className={`${wrap} relative pt-[clamp(40px,6vw,84px)]`}>
          <h1 className="text-[clamp(50px,8.4vw,116px)] leading-[.94]">Put your<br />tokens<br className="max-[899px]:hidden" /> to work</h1>
          <p className="mt-6 text-[clamp(18px,1.7vw,21px)] leading-[1.5] max-w-[34em] min-[900px]:max-w-[24em]" style={{ color: 'var(--mw-ink-2)' }}>Earn a share of trading fees, and swap between tokens, in one place. Crypto today, real-world assets next.</p>
          <div className="flex gap-3 flex-wrap mt-7"><Link href="/app/start" className="ew-btn !min-h-[54px] !px-7 !text-[17px]">Get started</Link><Link href="/app/markets" className="ew-btn-2 !min-h-[54px] !px-6 !text-[17px]">See the market</Link></div>
          <p className="mt-5 text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>Earning uses test money for now. <Link href="/risk-disclosures" className="underline" style={{ color: 'inherit' }}>What that means</Link></p>
          <Ribbon variant="band" className="min-[720px]:hidden block h-[330px] w-[100vw] relative left-1/2 -translate-x-1/2 mt-4 pointer-events-none" />
          <div className="mt-[clamp(64px,7vw,92px)] max-[719px]:-mt-[70px] relative [clip-path:inset(-140px_-140px_0_-140px)]"><HeroWindow /></div>
        </div>
      </section>

      <section id="how" className={`${wrap} pt-[clamp(72px,8vw,120px)] scroll-mt-20`}>
        <PayFlow />
        <ExitPanels />
      </section>

      <section className={`${wrap} pt-[clamp(80px,9vw,140px)]`}><h2 className={h2}>Everything you can do</h2><HomeTour /></section>

      <section className={`${wrap} pt-[clamp(80px,9vw,140px)]`}>
        <h2 className={h2}>Open now</h2><p className="mt-4 text-[19px] max-w-[46ch]" style={{ color: 'var(--mw-ink-2)' }}>Our markets run on test networks. The numbers come straight from the network.</p>
        <HomeMarkets />
        <div className="grid gap-4 mt-4 min-[800px]:grid-cols-3">{NEXT.map(([w, t, d]) => <div key={t} className="rounded-[22px] p-6" style={{ background: '#E9EEFD' }}><span className="text-[14px] font-semibold rounded-[8px] px-2.5 py-1" style={w === 'Now' ? { background: '#2746FF', color: '#fff' } : { background: '#fff', color: 'var(--mw-ink-3)' }}>{w}</span><h3 className="text-[22px] font-medium mt-4">{t}</h3><p className="mt-1 text-[16px] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>{d}</p></div>)}</div>
        <div className="flex items-end justify-between gap-4 flex-wrap mt-16">
          <div><h3 className="text-[clamp(26px,2.6vw,34px)] font-medium">Trading on Robinhood Chain right now</h3>
          <p className="mt-2 text-[17px] max-w-[56ch]" style={{ color: 'var(--mw-ink-2)' }}>Real Stock Tokens and crypto on the main network. These are what we want to put to work next.</p></div>
          <SeeAll />
        </div>
        <div className="mt-5"><LiveChain compact /></div>

      </section>

      <section id="safety" className={`${wrap} pt-[clamp(80px,9vw,140px)] scroll-mt-20`}>
        <h2 className={h2}>What protects you,<br />and what doesn’t</h2>
        <div className="grid gap-8 mt-10 min-[640px]:grid-cols-2 min-[1000px]:!grid-cols-4">{SAFE.map(([t, d, warn, i]) => <div key={t}><span className="w-12 h-12 rounded-[15px] grid place-items-center" style={warn ? { background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' } : { background: 'var(--mw-pale)', color: '#1F3BE0' }}><svg width="22" height="22" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={i} /></svg></span><h3 className="text-[21px] font-medium mt-4">{t}</h3><p className="mt-1 text-[16px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{d}</p></div>)}</div>
      </section>

      <section className={`${wrap} pt-[clamp(80px,9vw,140px)]`}>
        <div className="ew-vivid p-[clamp(28px,5vw,64px)] grid gap-8 items-center min-[900px]:grid-cols-[1.3fr_1fr]" style={{ background: 'radial-gradient(60% 90% at 100% 110%,#FFB59B88,transparent 70%),var(--mw-vivid)' }}>
          <div><h2 className="text-[clamp(34px,4.4vw,56px)] leading-[1.02]">You have a token for something real?</h2><p className="mt-4 text-[19px] leading-[1.5] max-w-[40ch] text-[#E6EDFF]">You keep the asset and the token. Mintware gives it somewhere to trade, starting with a test market.</p></div>
          <div className="grid justify-items-center gap-2"><GlassCube className="w-full max-w-[380px] -my-6" /><Link href="/issuers" className="ew-btn !bg-white !text-[#1F3BE0] !min-h-[54px] !px-7 !text-[17px] !shadow-none">Bring an asset</Link></div>
        </div>
      </section>

      <section className={`${wrap} pt-[clamp(80px,9vw,140px)] grid gap-10 min-[900px]:grid-cols-[1fr_1.5fr]`}>
        <h2 className={h2}>Fair questions</h2>
        <div className="ew-card px-7 max-sm:px-5">{FAQ.map(([q, a], i) => <details key={q} className="group" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}><summary className="flex items-center justify-between gap-4 cursor-pointer list-none min-h-[72px] text-[19px] font-medium [&::-webkit-details-marker]:hidden">{q}<span aria-hidden="true" className="text-[26px] leading-none transition-transform group-open:rotate-45" style={{ color: '#2746FF' }}>+</span></summary><p className="pb-6 text-[16.5px] leading-[1.6] max-w-[60ch]" style={{ color: 'var(--mw-ink-2)' }}>{a}</p></details>)}</div>
      </section>
    </main>
  )
}
