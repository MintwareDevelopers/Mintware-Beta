'use client'
import Link from 'next/link'
import { formatUnits } from 'viem'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { dollars, marketHref, useIdle, useMarkets, usePositions } from './useEarn'
import { EmptyPage, Skeleton, StillLine, Tick, TokenDot } from './ui'
import { PriceCard } from './charts'

export function EarnPortfolio() {
  const { isConnected } = useMintwareIdentity()
  const p = usePositions(), m = useMarkets(), idle = useIdle(m.data)
  if (!isConnected) return <><H>Your portfolio</H><EmptyPage title="Your tokens will show up here" body="What’s working, what’s sitting still, and what each one is worth."><Link href="/app/start" className="ew-btn">Get started</Link><Link href="/app/markets" className="ew-btn-2">See the market</Link></EmptyPage></>
  if (p.state === 'loading' || m.state === 'loading') return <><H>Your portfolio</H><Skeleton rows={3} /></>
  if (p.state === 'failed') return <><H>Your portfolio</H><div role="alert" className="ew-card p-7 mt-5 max-w-[640px]"><h2 className="text-[22px]">We can’t read your tokens right now</h2><p className="mt-1.5 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>Nothing has moved. They’re still in your name on the network.</p><button onClick={p.reload} className="ew-btn mt-5">Try again</button></div></>
  const rows = p.data.map((h) => {
    const mk = m.data.find((x) => x.poolAddress.toLowerCase() === h.poolAddress.toLowerCase() && x.chainId === h.chainId)
    return { ...h, value: mk?.quoteDecimals == null || h.positionValueAtomic == null ? null : Number(BigInt(h.positionValueAtomic)) / 10 ** mk.quoteDecimals }
  })
  // Nothing found, but not everything could be read: say exactly that, never "$0".
  if (!rows.length && p.partial) return <><H>Your portfolio</H><div role="alert" className="ew-card p-7 mt-5 max-w-[640px]"><h2 className="text-[22px]">We couldn’t check every market</h2><p className="mt-1.5 text-[16px]" style={{ color: 'var(--mw-ink-2)' }}>We found nothing in the ones we could read. If you have something in another, it’s still yours and hasn’t moved.</p><div className="flex gap-2.5 flex-wrap mt-5"><button onClick={p.reload} className="ew-btn">Check again</button><Link href="/app/markets" className="ew-btn-2">See the market</Link></div></div></>
  if (!rows.length) return <First idle={idle.data} idleKnown={idle.state === 'ok'} />
  const top = [...rows].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((r) => pairSymbols(r.pairLabel)[0])[0] ?? null
  const total = rows.reduce((s, r) => s + (r.value ?? 0), 0), still = idle.data.reduce((s, x) => s + x.amount, 0), missing = p.partial || rows.some((r) => r.value == null)
  return (
    <>
      <H>Your portfolio</H>
      <div className="grid gap-3 mt-6 min-[900px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <PriceCard token={refToken(top)} name={top ? tokenName(top) : ''} note={top ? `Your biggest holding is in the ${tokenName(top)} market, so this is ${tokenName(top)}’s real price. It isn’t your balance over time.` : undefined}><small className="text-[15px]">Working for you, test money</small><p className="font-display text-[clamp(38px,5vw,52px)] leading-[1.1]">{dollars(total)}</p><p className="ew-dim text-[15px]">{missing ? 'Some of it can’t be read right now, so this is less than the full amount.' : 'Worth now. It moves with prices.'}</p></PriceCard>
        <div className="grid gap-3"><div className="ew-card p-5"><small style={{ color: 'var(--mw-ink-3)' }}>Sitting still</small><p className="font-display text-[28px]">{idle.state === 'ok' ? dollars(still) : idle.state === 'loading' ? '…' : 'Unavailable'}</p><small style={{ color: 'var(--mw-ink-3)' }}>test dollars in your wallet</small></div><div className="ew-card p-5 grid content-center"><Link href="/app/markets" className="ew-btn">Put more to work</Link></div></div>
      </div>
      <h2 className="text-[26px] mt-9">What’s working</h2>
      <Mix parts={[...rows.filter((r) => r.value).map((r, i) => ({ label: tokenName(pairSymbols(r.pairLabel)[0]), v: r.value ?? 0, c: MIX[i % MIX.length] })), ...(idle.state === 'ok' && still >= 0.01 ? [{ label: 'Sitting still', v: still, c: '#C9D2EE' }] : [])]} />
      <div className="ew-card mt-3 px-6 max-sm:px-5">
        {rows.map((r, i) => { const [b] = pairSymbols(r.pairLabel); return (
          <div key={`${r.chainId}:${r.marketEngine}`} className="flex items-center gap-4 py-5 flex-wrap" style={i ? { borderTop: '1px solid #E0E6F6' } : undefined}>
            <TokenDot symbol={b} size={44} />
            <span className="flex-1 min-w-[180px]"><b className="font-semibold text-[17px]">{tokenName(b)}</b><small className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>{marketChain(r.chainId)?.short ?? `Network ${r.chainId}`}{r.live ? '' : '. Closed to new money; you can still take yours out'}</small></span>
            <span className="text-right"><b className="font-semibold text-[17px]">{r.value == null ? 'Value unavailable' : dollars(r.value)}</b><small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{Number(formatUnits(BigInt(r.shares), 18)).toLocaleString('en-US', { maximumFractionDigits: 4 })} shares</small></span>
            <Link href={marketHref(r.poolAddress, r.pairLabel, r.marketEngine)} className="ew-btn-2">Manage</Link>
          </div>) })}
        {p.partial && <p role="alert" className="py-4 text-[15px]">One or more markets can’t be read right now. Nothing has moved. <button onClick={p.reload} className="underline font-semibold bg-transparent border-0 p-0 cursor-pointer" style={{ color: '#2746FF' }}>Try again</button></p>}
      </div>
    </>
  )
}
const MIX = ['#2746FF', '#6AA5FF', '#9CC7FF', '#4F86FF']
const refToken = (s: string | null) => (s && ['ETH', 'WETH', 'BTC', 'WBTC', 'PONS'].includes(s.toUpperCase()) ? s.toUpperCase() : null)

/** One bar showing how what you have splits between markets and what's sitting still. */
function Mix({ parts }: { parts: { label: string; v: number; c: string }[] }) {
  const sum = parts.reduce((s, p) => s + p.v, 0)
  if (parts.length < 2 || sum <= 0) return null
  return (
    <div className="mt-3" aria-label={parts.map((p) => `${p.label} ${Math.round((p.v / sum) * 100)}%`).join(', ')} role="img">
      <div className="flex gap-[3px] h-2.5" aria-hidden="true">{parts.map((p) => <i key={p.label} className="rounded-[4px] block" style={{ width: `${(p.v / sum) * 100}%`, background: p.c }} />)}</div>
      <div className="flex gap-x-5 gap-y-1 flex-wrap mt-2.5 text-[14px]" aria-hidden="true">{parts.map((p) => <span key={p.label} className="inline-flex items-center gap-2"><i className="w-2.5 h-2.5 rounded-[3px] inline-block" style={{ background: p.c }} />{p.label} <span style={{ color: 'var(--mw-ink-3)' }}>{dollars(p.v)}</span></span>)}</div>
    </div>
  )
}
const H = ({ children }: { children: string }) => <h1 className="text-[clamp(34px,4.6vw,52px)] leading-[1.04]">{children}</h1>

/** The page someone sees before they have anything: a still line, and one clear next step. */
function First({ idle, idleKnown }: { idle: ReturnType<typeof useIdle>['data']; idleKnown: boolean }) {
  // Under a dollar isn't enough to start with, so it still counts as needing test dollars.
  const best = idle.filter((x) => x.amount >= 1).sort((a, b) => b.amount - a.amount)[0], has = !!best, done = has ? 2 : 1
  const row = (n: number, s: 'y' | 'n' | '', t: string, d: string, act?: React.ReactNode) => (
    <div className="flex gap-3.5 py-4" style={n > 1 ? { borderTop: '1px solid #E0E6F6' } : undefined}>
      <span className="w-7 h-7 rounded-full grid place-items-center shrink-0 text-[14px] font-semibold" style={s === 'y' ? { background: 'var(--mw-pale)', color: '#2746FF' } : s === 'n' ? { background: '#2746FF', color: '#fff' } : { boxShadow: 'inset 0 0 0 1.5px #C3CDEA', color: 'var(--mw-ink-3)' }}>{s === 'y' ? <Tick /> : n}</span>
      <div className="min-w-0"><b className="font-semibold" style={s === 'y' ? { color: 'var(--mw-ink-3)', fontWeight: 500 } : undefined}>{t}</b><small className="block text-[14px] leading-[1.5]" style={{ color: 'var(--mw-ink-3)' }}>{d}</small>{act && <div className="mt-3">{act}</div>}</div>
    </div>
  )
  return (
    <>
      <H>{has ? 'Ready when you are' : 'Let’s put something to work'}</H>
      <p className="mt-2 text-[18px]" style={{ color: 'var(--mw-ink-3)' }}>{has ? `You have ${dollars(best.amount)} of test ${best.symbol} sitting still.` : 'Two steps left. It’s all test money, so you can’t lose anything real.'}</p>
      <div className="grid gap-4 mt-6 min-[900px]:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)]">
        <div className="ew-vivid p-6 pb-0 min-h-[300px] flex flex-col max-[899px]:order-2"><small className="text-[15px]">Working for you</small><p className="font-display text-[52px] leading-[1.1]">$0</p><p className="ew-dim text-[15px]">This line starts moving when your tokens do.</p><div className="-mx-6 mt-auto"><StillLine light /></div></div>
        <div className="ew-card p-6">
          <div className="flex justify-between items-baseline"><h2 className="text-[24px]">Getting started</h2><small style={{ color: 'var(--mw-ink-3)' }}>{done} of 3 done</small></div>
          <div className="h-1.5 rounded bg-[#E6EBF9] mt-3 mb-1 overflow-hidden"><i className="block h-full rounded bg-[#2746FF]" style={{ width: `${done / 3 * 100}%` }} /></div>
          {row(1, 'y', 'Connect your wallet', 'Done')}
          {row(2, has ? 'y' : 'n', 'Get test dollars', has ? `${dollars(best.amount)} ready to use` : idleKnown ? 'Free, and they have no value. Open a market and it shows you how.' : 'Checking your wallet…', has ? undefined : <Link href="/app/markets" className="ew-btn">Open a market</Link>)}
          {row(3, has ? 'n' : '', 'Put it to work', 'You’ll see how to get out before you start.', has ? <Link href={marketHref(best.market.poolAddress, best.market.pairLabel)} className="ew-btn">Put my {best.symbol} to work</Link> : undefined)}
        </div>
      </div>
    </>
  )
}
