'use client'
// First time here: one question, how earning works (put in, people trade, take out), then connect. It's a welcome,
// not a warning: the terms carry the legal detail. Nothing is saved except the same acknowledgement the notice asks for.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'
import { useMintwarePrivy } from '@/components/web2/providers'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { ACK_LOCAL } from '@/components/web2/v1/V1DisclaimerGate'
import { StillLine, Tick, TokenDot } from './ui'
import { useMarkets } from './useEarn'

type Need = 'wallet' | 'new' | 'look'
const NEEDS: [Need, string, string, string][] = [
  ['wallet', 'I have a crypto wallet', 'Connect it, and only you can move what’s in it', 'M3 6h14v10H3zM3 9h14'],
  ['new', 'I’m new to this', 'Use your email, and a wallet is made for you', 'M10 4v12M4 10h12'],
  ['look', 'I’m just looking', 'No account, no wallet', 'M9 14.500a5.500 5.500 0 100-11 5.500 5.500 0 000 11zM13.500 13.500L17 17'],
]
export function Start() {
  const router = useRouter(), privy = useMintwarePrivy(), { isConnected } = useMintwareIdentity()
  const [at, setAt] = useState(0), [need, setNeed] = useState<Need | null>(null), [how, setHow] = useState(0), [asked, setAsked] = useState(false)
  // The real trading fee of the lending market, so the example uses today's number.
  const markets = useMarkets(), feePct = markets.data.find((x) => x.lending && x.lending !== 'unknown')?.feePct ?? markets.data[0]?.feePct ?? null
  const h = useRef<HTMLHeadingElement>(null)
  useEffect(() => { h.current?.focus({ preventScroll: true }); scrollTo(0, 0) }, [at])
  useEffect(() => { if (asked && isConnected) router.replace('/app/portfolio') }, [asked, isConnected, router])
  function accept() { try { localStorage.setItem(ACK_LOCAL, '1') } catch { /* storage blocked: the notice simply shows again */ } }
  function finish() {
    accept()
    if (need === 'look') return router.push('/app/markets')
    if (isConnected) return router.push('/app/portfolio')
    setAsked(true); privy.login({ loginMethods: need === 'new' ? ['email', 'wallet'] : ['wallet', 'email'], walletChainType: 'ethereum-only' })
  }
  const title = ['Welcome to Mintware', 'How earning works', need === 'look' ? 'You’re all set' : 'Ready when you are'][at]
  const note = ['This doesn’t sign you up for anything.', '', 'You say yes to every move yourself.'][at]
  const fee = feePct == null ? 'a small' : `a ${feePct}%`
  const HOW: [string, string][] = [
    ['You put dollars in', 'Pick a market and say how much. Your dollars join everyone else’s, and the market holds them alongside a second token, like Bitcoin.'],
    ['People trade with it', `Each time someone swaps in that market they pay ${fee} fee. It stays in the market and is shared by everyone in it, by how much each put in.`],
    ['You take your share out', 'Any time, with no notice. You get your share of both tokens: some dollars and some of the other token.'],
  ]
  return (
    <div className="grid min-h-dvh bg-white min-[901px]:grid-cols-2 text-ink">
      <div className="flex flex-col px-[clamp(20px,5vw,72px)] py-6">
        <div className="flex items-center justify-between min-h-[44px] max-w-[480px]">{at ? <button onClick={() => setAt(at - 1)} className="min-h-[44px] bg-transparent border-0 p-0 cursor-pointer" style={{ color: 'var(--mw-ink-3)' }}>← Back</button> : <Link href="/" aria-label="Mintware home" style={{ color: 'var(--mw-ink)' }}><MintwareLogo /></Link>}<Link href="/app/markets" className="min-h-[44px] inline-flex items-center no-underline" style={{ color: 'var(--mw-ink-3)' }}>Close</Link></div>
        <div className="grid grid-cols-3 gap-1.5 mt-5 max-w-[480px]" role="img" aria-label={`Step ${at + 1} of 3`}>{[0, 1, 2].map((i) => <i key={i} className="h-[5px] rounded" style={{ background: i <= at ? '#2746FF' : '#E0E6F6' }} />)}</div>
        <div className="my-auto max-[900px]:mt-0 py-9 max-w-[480px] w-full">
          <h1 ref={h} tabIndex={-1} className="text-[clamp(34px,3.8vw,50px)] leading-[1.04] outline-none text-balance">{title}</h1>
          {at === 0 && <>
            <p className="mt-3 mb-6 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>What are you starting with?</p>
            <div className="grid gap-2.5">{NEEDS.map(([k, t, d, i]) => (
              <button key={k} aria-pressed={need === k} onClick={() => setNeed(k)} className="flex items-center gap-3.5 text-left p-4 rounded-[15px] border-0 cursor-pointer" style={{ background: need === k ? '#F6F8FF' : '#fff', boxShadow: need === k ? 'inset 0 0 0 2px #2746FF' : 'inset 0 0 0 1px #E0E6F6' }}>
                <span className="w-[42px] h-[42px] rounded-[13px] grid place-items-center shrink-0" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={i} /></svg></span>
                <span><b className="font-semibold">{t}</b><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>{d}</small></span>
                <span className="ml-auto w-6 h-6 rounded-full grid place-items-center shrink-0 text-white" style={need === k ? { background: '#2746FF' } : { boxShadow: 'inset 0 0 0 1.5px #C3CDEA' }}>{need === k && <Tick />}</span>
              </button>))}</div>
            <button disabled={!need} onClick={() => setAt(1)} className="ew-btn w-full mt-5 !min-h-[52px]">Continue</button>
          </>}
          {at === 1 && <>
            <p className="mt-3 mb-6 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>It’s called providing liquidity. Three things to know.</p>
            <ol className="grid gap-2.5 list-none p-0 m-0">{HOW.map(([t, d], i) => (
              <li key={t}><button aria-pressed={how === i} onClick={() => setHow(i)} className="w-full flex gap-3.5 text-left p-4 rounded-[15px] border-0 cursor-pointer" style={{ background: how === i ? '#F6F8FF' : '#fff', boxShadow: how === i ? 'inset 0 0 0 2px #2746FF' : 'inset 0 0 0 1px #E0E6F6' }}>
                <span className="w-8 h-8 rounded-full grid place-items-center shrink-0 font-semibold text-[15px]" style={how === i ? { background: '#2746FF', color: '#fff' } : { background: 'var(--mw-pale)', color: '#1F3BE0' }}>{i + 1}</span>
                <span><b className="font-semibold">{t}</b>{how === i && <small className="block text-[15px] leading-[1.5] mt-1" style={{ color: 'var(--mw-ink-2)' }}>{d}</small>}</span>
              </button></li>))}</ol>
            <button onClick={() => (how < 2 ? setHow(how + 1) : setAt(2))} className="ew-btn w-full mt-5 !min-h-[52px]">{how < 2 ? 'Next' : 'Got it'}</button>
            {how < 2 && <button onClick={() => setAt(2)} className="w-full mt-2 min-h-[44px] bg-transparent border-0 cursor-pointer text-[15px]" style={{ color: 'var(--mw-ink-3)' }}>Skip</button>}
          </>}
          {at === 2 && <>
            <p className="mt-3 mb-6 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>{need === 'look' ? 'Have a look at the markets. You can connect any time.' : 'Earning uses test money for now, so you can try it freely.'}</p>
            <button onClick={finish} className="ew-btn w-full !min-h-[52px]">{need === 'look' ? 'Look around' : need === 'new' ? 'Continue with email' : 'Connect my wallet'}</button>
            <p className="mt-3 text-[14px] leading-[1.5]" style={{ color: 'var(--mw-ink-3)' }}>By continuing you accept the <Link href="/terms" className="underline" style={{ color: 'inherit' }}>terms</Link>.</p>
          </>}
        </div>
        <p className="text-[14px] max-w-[480px]" style={{ color: 'var(--mw-ink-3)' }}>{note}</p>
      </div>
      <div aria-hidden="true" className="max-[900px]:hidden m-3 rounded-[28px] grid place-items-center p-8 overflow-hidden" style={{ background: 'radial-gradient(80% 55% at 100% 100%,#A9D0FF,transparent 70%),var(--mw-vivid)' }}>
        <div className="w-[min(430px,100%)] bg-white rounded-[24px] p-6" style={{ boxShadow: '0 50px 90px -34px #0A1A8C' }}>
          {at === 1 ? <HowPicture step={how} fee={feePct} /> : <>
            <small style={{ color: 'var(--mw-ink-3)' }}>This is where you’ll see it working</small>
            <p className="font-display text-[52px] leading-[1.1]">$0</p>
            <StillLine key={String(at)} moving={at === 2} />
            {[34, 46, 28].map((w) => <div key={w} className="flex items-center gap-3 py-2.5" style={{ borderTop: '1px solid #E0E6F6' }}><i className="w-9 h-9 rounded-full bg-[#EAEFFB]" /><i className="h-[11px] rounded-md bg-[#EAEFFB]" style={{ width: `${w}%` }} /><i className="h-[11px] rounded-md bg-[#EAEFFB] ml-auto w-[15%]" /></div>)}
          </>}
        </div>
      </div>
    </div>
  )
}

/** A small picture of one market for each part of "how earning works". Example numbers, labelled as such. */
function HowPicture({ step, fee }: { step: number; fee: number | null }) {
  const f = fee ?? 0.3, trades = [5000, 20000, 1200], share = 10
  const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const row = (a: string, b: string) => <p key={a} className="flex justify-between gap-3 py-2.5 ew-in" style={{ borderTop: '1px solid #E0E6F6' }}><span>{a}</span><b className="font-semibold text-right">{b}</b></p>
  return (
    <div key={step}>
      <div className="flex items-center justify-between"><span className="flex items-center gap-2.5"><span className="flex"><TokenDot symbol="WBTC" size={32} /><span className="-ml-2"><TokenDot symbol="USDC" size={32} /></span></span><b className="font-semibold">Bitcoin market</b></span><span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>Example</span></div>
      <div className="mt-5 rounded-[16px] p-4" style={{ background: '#F1F4FD' }}>
        <small style={{ color: 'var(--mw-ink-3)' }}>What the market holds</small>
        <div className="flex gap-[3px] h-3 mt-2.5" aria-hidden="true"><i className="block rounded-l" style={{ width: '50%', background: '#2746FF' }} /><i className="block rounded-r" style={{ width: '50%', background: '#F7931A' }} /></div>
        <div className="flex justify-between text-[13.5px] mt-2"><span>Dollars</span><span>Bitcoin</span></div>
        <p className="mt-3 text-[14.5px]">Your part: <b className="font-semibold">{share}%</b> of everything in it</p>
      </div>
      {step === 0 && <div className="mt-3">{row('You put in', '1,000 USDC')}{row('Your part of the market', `${share}%`)}{row('Before you say yes', 'You see all of this')}</div>}
      {step === 1 && <div className="mt-3">
        <small style={{ color: 'var(--mw-ink-3)' }}>Trades in the market, each paying {f}%</small>
        {trades.map((t, i) => <p key={t} className="flex justify-between gap-3 py-2.5 ew-in" style={{ borderTop: '1px solid #E0E6F6', animationDelay: `${i * 180}ms` }}><span>Someone swaps {usd(t)}</span><b className="font-semibold" style={{ color: '#1F3BE0' }}>+{usd((t * f) / 100)} fee</b></p>)}
        {row(`Your ${share}% of those fees`, `+${usd((trades.reduce((sum, t) => sum + (t * f) / 100, 0) * share) / 100)}`)}
      </div>}
      {step === 2 && <div className="mt-3">{row('You get dollars', 'about 512 USDC')}{row('You get Bitcoin', 'about 0.011 BTC')}{row('When', 'Any time, no notice')}</div>}
    </div>
  )
}
