'use client'
// The maths of a market: how trading fees add up for a share of a market (pure arithmetic, labelled as an example),
// and what our lending market pays right now (read live; a test network's rate).
import { useState } from 'react'
import { useMarkets, dollars } from '@/components/earn/useEarn'
import { pairSymbols, tokenName } from '@/lib/earn/labels'

const ink2 = { color: 'var(--mw-ink-2)' }, ink3 = { color: 'var(--mw-ink-3)' }
const VOLUMES = [10_000, 50_000, 100_000, 500_000, 1_000_000], SHARES = [0.1, 1, 5, 10, 25]
const short = (n: number) => (n >= 1e6 ? `$${n / 1e6}M` : `$${(n / 1000).toLocaleString('en-US')}k`)

/** Daily trading × the trading fee × your share of the market. */
export function feeShare(volume: number, sharePct: number, feePct = 0.3) { return (volume * feePct) / 100 * (sharePct / 100) }

export function FeeMaths() {
  const m = useMarkets()
  const fee = m.data.find((x) => x.feePct != null)?.feePct ?? 0.3
  const [v, setV] = useState(2), [s, setS] = useState(2)
  const day = feeShare(VOLUMES[v], SHARES[s], fee)
  const pick = (vals: number[], at: number, set: (i: number) => void, fmt: (n: number) => string, label: string) => (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2 mt-2">{vals.map((x, i) => <button key={x} aria-pressed={at === i} onClick={() => set(i)} className="min-h-[44px] px-4 rounded-[12px] border-0 cursor-pointer text-[15px] font-semibold" style={at === i ? { background: '#2746FF', color: '#fff' } : { background: '#F1F4FD', color: 'var(--mw-ink-2)' }}>{fmt(x)}</button>)}</div>
  )
  return (
    <div className="ew-card p-[clamp(20px,3vw,34px)] mt-8 grid gap-8 min-[900px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-center">
      <div>
        <p className="text-[15px] font-semibold">Trading in the market each day</p>
        {pick(VOLUMES, v, setV, short, 'Trading each day')}
        <p className="text-[15px] font-semibold mt-6">Your share of the market</p>
        {pick(SHARES, s, setS, (x) => `${x}%`, 'Your share')}
      </div>
      <div className="rounded-[22px] p-6" style={{ background: 'var(--mw-vivid)', color: '#fff' }}>
        <small className="text-[14px] text-[#DFE8FF]">Your share of a day’s fees</small>
        <p className="font-display text-[clamp(42px,4.6vw,58px)] leading-[1.05] tabular-nums">{dollars(day)}</p>
        <p className="text-[15px] mt-2 text-[#DFE8FF]">{short(VOLUMES[v])} of trading × {fee}% fee × your {SHARES[s]}%</p>
        <p className="text-[13px] mt-4 text-[#DFE8FF]">An example of the arithmetic, not a forecast. Real trading goes up and down, and prices moving can cost more than fees earn.</p>
      </div>
    </div>
  )
}

export function LiveLending() {
  const m = useMarkets()
  const lenders = m.data.filter((x) => x.lending && x.lending !== 'unknown')
  if (m.state === 'loading') return <p className="ew-card p-6 mt-8 text-[15.5px]" style={ink3}>Reading the lending market…</p>
  if (m.state === 'failed' || !lenders.length) return <p className="ew-card p-6 mt-8 text-[15.5px]" style={ink3}>No lending market can be read right now.</p>
  return (
    <div className="grid gap-4 mt-8 min-[860px]:grid-cols-2">{lenders.map((x) => {
      const l = x.lending as Exclude<typeof x.lending, null | 'unknown'>, name = tokenName(pairSymbols(x.pairLabel)[0])
      return (
        <div key={x.engineAddress} className="ew-card p-7">
          <b className="font-semibold text-[18px]">{name} market</b><small className="block text-[14px]" style={ink3}>Lends spare dollars through {l.venue}</small>
          <div className="grid grid-cols-2 gap-3 mt-5">
            <div><small className="block text-[13.5px]" style={ink3}>Lent out now</small><p className="font-display text-[30px]">{dollars(l.lentQuote)}</p></div>
            <div><small className="block text-[13.5px]" style={ink3}>Rate on the lent part</small><p className="font-display text-[30px]">{l.ratePct == null ? '–' : `${l.ratePct < 0.01 ? '<0.01' : l.ratePct.toFixed(2)}%`}</p></div>
          </div>
          <p className="text-[14px] mt-3" style={ink2}>A test network’s rate, read live. It says nothing about real ones.</p>
        </div>
      )
    })}</div>
  )
}
