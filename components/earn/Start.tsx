'use client'
// First time here: one question, an honest good and bad year, then connect. Nothing is saved except that the
// person has read what this is (the same acknowledgement the app's notice asks for).
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'
import { useMintwarePrivy } from '@/components/web2/providers'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { ACK_LOCAL } from '@/components/web2/v1/V1DisclaimerGate'
import { StillLine, Tick } from './ui'

type Need = 'wallet' | 'new' | 'look'
const NEEDS: [Need, string, string, string][] = [
  ['wallet', 'I have a crypto wallet', 'Connect it, and only you can move what’s in it', 'M3 6h14v10H3zM3 9h14'],
  ['new', 'I’m new to this', 'Use your email, and a wallet is made for you', 'M10 4v12M4 10h12'],
  ['look', 'I’m just looking', 'No account, no wallet', 'M9 14.500a5.500 5.500 0 100-11 5.500 5.500 0 000 11zM13.500 13.500L17 17'],
]
export function Start() {
  const router = useRouter(), privy = useMintwarePrivy(), { isConnected } = useMintwareIdentity()
  const [at, setAt] = useState(0), [need, setNeed] = useState<Need | null>(null), [bad, setBad] = useState(false), [seen, setSeen] = useState(false), [asked, setAsked] = useState(false)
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
  const title = ['Welcome to Mintware', 'A good year, and a bad one', need === 'look' ? 'You’re all set' : 'Last thing'][at]
  const note = ['This doesn’t sign you up for anything.', 'An example, not a forecast.', 'You say yes to every move yourself.'][at]
  const value = bad ? 836 : 1040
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
            <p className="mt-3 mb-6 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>Earnings help. They don’t protect you if prices fall.</p>
            <div className="rounded-[20px] p-1.5 bg-[#F1F4FD]"><div className="ew-seg !p-0 !bg-transparent"><button aria-pressed={!bad} onClick={() => setBad(false)}>Prices hold</button><button aria-pressed={bad} onClick={() => { setBad(true); setSeen(true) }}>Prices fall 20%</button></div>
              <p role="status" className="p-4 text-[16px] leading-[1.55]">{bad ? <>$1,000 could become about <b className="font-semibold">$836</b>. You’d have lost money, even with the earnings.</> : <>$1,000 could become about <b className="font-semibold">$1,040</b> if it earned 4% in a year.</>}</p></div>
            <p className="mt-3 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>We picked 4% to show the sums. Nothing here promises a rate.</p>
            <button onClick={() => { if (seen) setAt(2); else { setBad(true); setSeen(true) } }} className="ew-btn w-full mt-5 !min-h-[52px]">{seen ? 'Understood, continue' : 'See the bad year first'}</button>
          </>}
          {at === 2 && <>
            <ul className="mt-5 mb-6 p-0 list-none grid gap-3.5 text-[16px] leading-[1.5]">
              {[['It’s test money', 'Earning runs on test networks. Nothing you use there has real value.'], ['Swapping is real', 'The swap page trades real tokens with real money. It says so at the top.'], ['No outside security audit yet', 'That’s why earning is test money only.']].map(([a, b]) => <li key={a} className="flex gap-3"><span className="w-6 h-6 mt-0.5 rounded-full grid place-items-center shrink-0" style={{ background: 'var(--mw-pale)', color: '#2746FF' }}><Tick /></span><span><b className="font-semibold">{a}.</b> {b}</span></li>)}
            </ul>
            <button onClick={finish} className="ew-btn w-full !min-h-[52px]">{need === 'look' ? 'Look around' : need === 'new' ? 'Continue with email' : 'Connect my wallet'}</button>
            <p className="mt-3 text-[14px] leading-[1.5]" style={{ color: 'var(--mw-ink-3)' }}>By continuing you accept the <Link href="/terms" className="underline" style={{ color: 'inherit' }}>terms</Link> and have seen the <Link href="/risk-disclosures" className="underline" style={{ color: 'inherit' }}>risks</Link>.</p>
          </>}
        </div>
        <p className="text-[14px] max-w-[480px]" style={{ color: 'var(--mw-ink-3)' }}>{note}</p>
      </div>
      <div aria-hidden="true" className="max-[900px]:hidden m-3 rounded-[28px] grid place-items-center p-8 overflow-hidden" style={{ background: 'radial-gradient(80% 55% at 100% 100%,#A9D0FF,transparent 70%),var(--mw-vivid)' }}>
        <div className="w-[min(430px,100%)] bg-white rounded-[24px] p-6" style={{ boxShadow: '0 50px 90px -34px #0A1A8C' }}>
          <small style={{ color: 'var(--mw-ink-3)' }}>{at === 1 ? 'Example: $1,000, one year on' : 'This is where you’ll see it working'}</small>
          <p className="font-display text-[52px] leading-[1.1]">{at === 1 ? `$${value.toLocaleString('en-US')}` : '$0'}</p>
          {at === 1 && bad ? <svg viewBox="0 0 400 96" preserveAspectRatio="none" className="block w-full h-[96px]"><path key="b" className="ew-grow" pathLength={1} d="M0 34C50 30 80 28 120 34S190 54 230 62 320 78 400 82" stroke="#FF8F6B" strokeWidth="3.5" strokeLinecap="round" fill="none" /></svg> : <StillLine key={String(at)} moving={at === 1} />}
          {at === 1 ? [['Earned', bad ? '+$36' : '+$40'], ['Price change', bad ? '−$200' : '$0']].map(([a, b]) => <p key={a} className="flex justify-between py-2.5" style={{ borderTop: '1px solid #E0E6F6' }}><span>{a}</span><b className="font-semibold">{b}</b></p>)
            : [34, 46, 28].map((w) => <div key={w} className="flex items-center gap-3 py-2.5" style={{ borderTop: '1px solid #E0E6F6' }}><i className="w-9 h-9 rounded-full bg-[#EAEFFB]" /><i className="h-[11px] rounded-md bg-[#EAEFFB]" style={{ width: `${w}%` }} /><i className="h-[11px] rounded-md bg-[#EAEFFB] ml-auto w-[15%]" /></div>)}
        </div>
      </div>
    </div>
  )
}
