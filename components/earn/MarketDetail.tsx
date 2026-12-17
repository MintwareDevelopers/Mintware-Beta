'use client'
// One market: what it is, earn or take out, and what you have in it. All figures are read from chain.
import Link from 'next/link'
import { useState } from 'react'
import { chainLabel } from '@/lib/chains/marketChains'
import { sanitizeAmountInput } from '@/lib/marketEngine/amountInput'
import type { PublicAgentStatuses } from '@/lib/agentic/public-status'
import { PublicAgentStatus } from '@/components/web2/v1/PublicAgentStatus'
import { isMoving, useJob } from './job'
import { Back, Lines, ProblemBox, Skeleton, Spinner, Steps, StillLine, TestTag, TokenDot, YourMoney } from './ui'
import { PriceCard } from './charts'
import { SLIPPAGE_TOLERANCE_BPS, useMarket, type MarketState } from './useMarket'

const money = (atomic: string | null | undefined, dec: number) => atomic == null ? null : Number(BigInt(atomic)) / 10 ** dec
/** Which real-price chart to show for a market's main token, if we have one. */
const refToken = (s: string) => (['ETH', 'WETH', 'BTC', 'WBTC', 'PONS'].includes(s.toUpperCase()) ? s.toUpperCase() : null)
const usd = (n: number) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function MarketDetail({ slug, agentStatuses = null }: { slug: string; agentStatuses?: PublicAgentStatuses }) {
  const m = useMarket(slug)
  const { name, base, quote, live, meta } = m
  if (m.metaState === 'loading' && !live) return <Skeleton rows={4} />
  if (m.metaState === 'not_live' && !live) return (
    <div className="max-w-[560px]">
      <Back href="/app/markets">Market</Back>
      <h1 className="text-[clamp(32px,4.4vw,48px)] leading-[1.04] mt-4">{base === 'TOKEN' ? 'This market isn’t open' : `${name} isn’t open yet`}</h1>
      <p className="mt-3 text-[17px]" style={{ color: 'var(--mw-ink-3)' }}>You can’t put money in here. If you were looking for one that’s open, the market lists them all.</p>
      <Link href="/app/markets" className="ew-btn mt-6">See open markets</Link>
    </div>
  )
  const value = money(m.pos?.positionValueAtomic, m.quoteDecimals), basis = money(m.pos?.costBasisAtomic, m.quoteDecimals), change = money(m.pos?.unrealizedPnlAtomic, m.quoteDecimals)
  const closed = !!meta && !meta.live
  return (
    <div>
      <p className="text-[14px]" style={{ color: 'var(--mw-ink-3)' }}><Back href="/app/markets">Market</Back> / {name}</p>
      <div className="flex items-center gap-4 mt-4 flex-wrap">
        <TokenDot symbol={base} size={52} />
        <div className="mr-auto"><h1 className="text-[clamp(30px,4vw,42px)] leading-[1.05]">{name}</h1><p className="text-[14.5px]" style={{ color: 'var(--mw-ink-3)' }}>Paired with {quote}{m.chainId != null ? ` on ${chainLabel(m.chainId)}` : ''}</p></div>
        <TestTag />
      </div>

      <div className="grid gap-5 mt-6 items-start min-[980px]:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)]">
        <div className="grid gap-5 min-w-0 max-[979px]:order-2">
          <PriceCard token={refToken(base)} name={name} note={live?.fixedPrice ? 'This test market uses a fixed price, set when it opened. It doesn’t follow the real one.' : 'This test market’s own price can differ from the real one.'}>
            <small className="text-[15px]">{m.isConnected && m.hasPos ? 'Yours, working here' : 'In this market'}</small>
            <p className="font-display text-[clamp(38px,5vw,52px)] leading-[1.1]">
              {m.isConnected && m.hasPos ? (value == null ? 'Value unavailable' : usd(value)) : live?.navQuote == null ? 'Unavailable' : usd(live.navQuote)}
            </p>
            <p className="ew-dim text-[15px]">{m.isConnected && m.hasPos ? 'Worth now. It moves with prices.' : 'Everyone’s test money together.'}</p>
          </PriceCard>

          {m.posState === 'failed' && <p role="alert" className="ew-card p-5 text-[15px]">We can’t read what you have here right now. Nothing has moved. <button onClick={() => void m.fetchPosition()} className="font-semibold underline cursor-pointer bg-transparent border-0 p-0" style={{ color: '#2746FF' }}>Try again</button></p>}
          {m.isConnected && m.hasPos && (
            <div className="grid grid-cols-2 gap-3">
              <Fact k="You put in" v={basis == null ? 'Unavailable' : usd(basis)} note={basis == null ? 'Part of the history wasn’t recorded here' : undefined} />
              <Fact k="Change" v={change == null ? 'Unavailable' : `${change < 0 ? '−' : '+'}${usd(change)}`} note="Fees and price moves together" />
            </div>
          )}

          <section className="ew-card p-7">
            <h2 className="text-[26px]">Where the earnings come from</h2>
            <div className="grid gap-6 mt-4 sm:grid-cols-2">
              <div><h3 className="text-[18px] font-medium">Trading fees</h3><p className="mt-1 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>When people swap {name} here, they pay {live?.feePct != null ? `a ${live.feePct}% fee` : 'a small fee'}. It’s shared by everyone in the market.</p></div>
              <div><h3 className="text-[18px] font-medium">Lending</h3><p className="mt-1 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{m.lending === 'unknown' ? 'We can’t read this part right now.' : m.lending ? `Dollars the market isn’t using are lent out through ${m.lending.venue}. People who borrow them pay interest, and it’s shared by everyone here.` : 'Not in this market. Money it doesn’t need waits, and earns nothing while it does.'}</p></div>
            </div>
            {m.lending && m.lending !== 'unknown' && <div className="mt-5"><Lines rows={[
              [`Lent through ${m.lending.venue} now`, usd(m.lending.lentQuote)],
              ['In the trading pool, or waiting', live?.navQuote == null ? 'Unavailable' : usd(Math.max(0, live.navQuote - m.lending.lentQuote))],
              [`What ${m.lending.venue} pays on the lent part`, m.lending.ratePct == null ? 'Unavailable' : `${m.lending.ratePct < 0.01 ? 'under 0.01' : m.lending.ratePct.toFixed(2)}% a year right now`],
            ]} /></div>}
            <p className="mt-5 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>{m.lends ? 'That’s a test network’s rate. It changes all the time and says nothing about real ones. There isn’t enough trading here to show a rate for the fees.' : 'There isn’t enough real trading on a test network to show a yearly rate, so we don’t show one.'}{live?.fixedPrice ? ` ${name}’s price here was set when the market opened. It doesn’t follow the real one.` : ''}</p>
          </section>

          <section className="ew-card p-7">
            <h2 className="text-[26px]">How getting out works</h2>
            <div className="grid gap-6 mt-4 sm:grid-cols-2">
              <div><h3 className="text-[18px] font-medium">When</h3><p className="mt-1 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{m.lends ? 'Any time, with no notice, as long as the lender is working. If it’s short of cash, you’re paid part and keep the rest here.' : 'Any time, with no notice. If the market can’t pay all of it at once, you’re paid part and keep the rest here.'}</p></div>
              <div><h3 className="text-[18px] font-medium">What you get</h3><p className="mt-1 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>Your share of both tokens: some {quote} and some {name}. The mix depends on prices that day.</p></div>
            </div>
          </section>

          <section className="ew-card p-7">
            <h2 className="text-[26px]">What could go wrong</h2>
            <ul className="mt-3 grid gap-2.5 pl-5 text-[15px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>
              <li>If {name}’s price moves a lot, you can end up with less than if you’d just held both tokens.</li>
              {m.lending && m.lending !== 'unknown' && <li>Part of the money is with {m.lending.venue}. If it loses money, everyone here shares the loss. If it stops answering, nobody can take money out until it’s back.</li>}
              <li>The contracts haven’t had an outside security audit. That’s why this is test money only.</li>
              <li>Mintware can pause new money going in. That doesn’t stop you taking yours out.</li>
            </ul>
            {meta && <details className="mt-5 text-[14px]" style={{ color: 'var(--mw-ink-3)' }}><summary className="cursor-pointer min-h-[40px] inline-flex items-center font-medium">Technical details</summary>
              <Lines rows={[['Network', m.chainId != null ? `${chainLabel(m.chainId)} (${m.chainId})` : '–'], ['Contract', m.explorer ? <a key="c" href={`${m.explorer}/address/${meta.engineAddress ?? meta.positionManager}`} target="_blank" rel="noreferrer" className="underline" style={{ color: '#2746FF' }}>{short(meta.engineAddress ?? meta.positionManager)}</a> : short(meta.engineAddress ?? meta.positionManager)], ['Pool', short(meta.poolAddress)], ['In its trading range', meta.inRange == null ? 'Unavailable' : meta.inRange ? 'Yes' : 'No, so it isn’t earning fees now']]} />
              <PublicAgentStatus statuses={agentStatuses} engine={meta.engineAddress ?? meta.positionManager} chainId={meta.chainId} />
            </details>}
          </section>
        </div>

        <aside className="ew-card p-6 min-[980px]:sticky min-[980px]:top-[88px] max-[979px]:order-1" aria-label="Earn or take out"><Panel m={m} closed={closed} /></aside>
      </div>
    </div>
  )
}

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`
const Fact = ({ k, v, note }: { k: string; v: string; note?: string }) => <div className="ew-card p-5"><small className="text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{k}</small><p className="font-display text-[26px] leading-[1.2]">{v}</p>{note && <small className="text-[13px]" style={{ color: 'var(--mw-ink-3)' }}>{note}</small>}</div>

/** Everything that can be in the action box. Exported for tests. */
export function Panel({ m, closed = false }: { m: MarketState; closed?: boolean }) {
  const [tab, setTab] = useState<'in' | 'out'>(closed ? 'out' : 'in')
  const job = useJob()
  const { name, quote, step, review, result } = m
  const worth = review?.kind === 'withdraw' ? m.worthOf(review.sharesToBurn) : null
  const isIn = review ? review.kind === 'deposit' : m.pending ? m.pending.kind === 'deposit' : result ? result.kind === 'deposit' : tab === 'in'

  if (step === 'idle' && isMoving(job)) return (
    <div className="ew-stack"><h2 className="text-[24px]">One at a time</h2><YourMoney moving note={job!.market}>On its way</YourMoney><p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>You have a move in progress. Once it’s finished you can start another.</p></div>
  )
  if (step === 'problem' && m.problem) return (
    <ProblemBox p={m.problem}>
      {m.problem.kind === 'gas' && m.testMoney && <a href={m.testMoney.gas} target="_blank" rel="noreferrer" className="ew-btn">Get free test ETH</a>}
      <button onClick={m.reset} className={m.problem.kind === 'gas' ? 'ew-btn-2' : 'ew-btn'}>{m.problem.kind === 'gas' ? 'I have some now' : m.problem.kind === 'wait' ? 'Back' : 'Try again'}</button>
      <Link href="/app/markets" className="ew-btn-2">Leave it for now</Link>
    </ProblemBox>
  )
  if (step === 'late' && m.problem) return (
    <ProblemBox p={m.problem}>
      <button onClick={() => void m.checkAgain()} className="ew-btn">Check again</button>
      {m.pending && m.explorer && <a href={`${m.explorer}/tx/${m.pending.txHash}`} target="_blank" rel="noreferrer" className="ew-btn-2">Follow it on the network</a>}
    </ProblemBox>
  )
  if (step === 'quote' || step === 'switch' || step === 'approve' || step === 'minting') return (
    <div role="status" className="ew-stack">
      <h2 className="text-[24px]">{step === 'approve' ? `Let Mintware use your ${quote}` : step === 'minting' ? 'Getting test dollars' : step === 'switch' ? 'Check your wallet' : 'Getting today’s numbers'}</h2>
      <YourMoney note="Nothing moves in this step">Still with you</YourMoney>
      <p className="flex items-center gap-3 text-[15px]" style={{ color: 'var(--mw-ink-2)' }}><Spinner />{step === 'approve' ? `Say yes in your wallet. It covers exactly ${m.amount} ${quote}, and no more.` : step === 'minting' ? 'Say yes in your wallet. They’re free and have no value.' : step === 'switch' ? 'It may ask to change network.' : 'This takes a few seconds.'}</p>
    </div>
  )
  if (step === 'wallet' || step === 'sending' || step === 'record') return (
    <div role="status" className="ew-stack">
      <h2 className="text-[24px]">{step === 'wallet' ? 'Over to your wallet' : step === 'record' ? 'It went through' : isIn ? 'Putting it to work' : 'Taking it out'}</h2>
      {step === 'wallet' ? <YourMoney note="Nothing moves until you say yes">{isIn ? 'Still with you' : 'Still in the market'}</YourMoney> : step === 'record' ? <YourMoney>{isIn ? `Working in ${name}` : 'Back in your wallet'}</YourMoney> : <YourMoney moving>On its way</YourMoney>}
      <Steps at={step === 'wallet' ? 0 : step === 'sending' ? 1 : 2} items={[['Say yes in your wallet', 'Check that the amount matches'], ['Sending it', 'Usually under a minute'], ['Save it to your history', 'One more yes. It’s free and moves nothing']]} />
      {step !== 'wallet' && <Link href="/app/markets" className="ew-btn-2">Keep looking around</Link>}
    </div>
  )
  if ((step === 'done' || step === 'record_failed') && result) return (
    <div role="status" className="ew-stack">
      {isIn && <StillLine moving />}
      <h2 className="text-[24px]">{isIn ? 'It’s working' : result.partial ? 'Part of it is out' : 'It’s back with you'}</h2>
      {result.partial && <p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>The market couldn’t pay all of it at once. The rest is still yours and still here. You can ask for it again later.</p>}
      <Lines rows={isIn ? [['You put in', `${m.fmt(result.quote)} ${quote}`]] : [[`You got ${quote}`, m.fmt(result.quote)], [`You got ${name}`, m.fmtPaired(result.paired)]]} />
      {step === 'record_failed' && <div className="rounded-[15px] p-4 text-[14.5px]" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Only your history is missing this one. Your money is fine.<button onClick={() => void m.retryRecord()} className="block mt-2 font-semibold underline cursor-pointer bg-transparent border-0 p-0" style={{ color: 'inherit' }}>Save it now</button></div>}
      {m.explorer && <a href={`${m.explorer}/tx/${result.hash}`} target="_blank" rel="noreferrer" className="text-[14px] underline" style={{ color: '#2746FF' }}>See it on the network</a>}
      <Link href="/app/portfolio" className="ew-btn">See my portfolio</Link>
      <button onClick={m.reset} className="ew-btn-2">{isIn ? 'Add more' : 'Done'}</button>
    </div>
  )
  if (step === 'review' && review) return (
    <div className="ew-stack">
      <button onClick={m.reset} className="justify-self-start text-[14px] underline cursor-pointer bg-transparent border-0 p-0" style={{ color: '#2746FF' }}>← Change</button>
      <h2 className="text-[24px]">{review.kind === 'deposit' ? 'Check before you start' : 'Check before you take it out'}</h2>
      {review.kind === 'deposit'
        ? <Lines rows={[['You put in', `${m.fmt(review.amountAtomic)} ${quote}`], ['Where it works', `${name} and ${quote}`], ['Earns from', m.lends ? 'Trading fees and lending' : 'Trading fees'], ['Getting out', m.lends ? 'In both tokens, when the lender can pay' : 'Any time, in both tokens'], ['Network fee', 'Shown in your wallet', true]]} />
        : <Lines rows={[[`You get ${quote}`, `about ${m.fmt(review.estQuote)}`], [`You get ${name}`, m.fmtPaired(review.estPaired).replace(/^(?=\d)/, 'about ')], ['Worth together', worth == null ? 'Unavailable' : `about $${m.fmt(worth)}`], ['Goes to', 'Your wallet', true]]} />}
      <p className="text-[14px] leading-[1.5]" style={{ color: 'var(--mw-ink-3)' }}>If prices move against you by more than {SLIPPAGE_TOLERANCE_BPS / 100}% before it’s sent, it stops and nothing moves.</p>
      <button onClick={() => void (review.kind === 'deposit' ? m.confirmDeposit() : m.confirmWithdraw())} className="ew-btn">{review.kind === 'deposit' ? `Put ${m.fmt(review.amountAtomic)} ${quote} to work` : 'Take it out'}</button>
    </div>
  )

  const n = Number(m.amount) || 0, has = m.wallet ? Number(m.wallet.dollars) / 10 ** m.quoteDecimals : null
  const short0 = m.isConnected && has != null && n > has
  const dollars = m.testMoney && m.isConnected && has != null && has < Math.max(n, 1)
  return (
    <div className="ew-stack">
      <div className="ew-seg"><button aria-pressed={tab === 'in'} onClick={() => setTab('in')}>Earn</button><button aria-pressed={tab === 'out'} onClick={() => setTab('out')}>Take out</button></div>
      {tab === 'in' ? (closed || (m.metaState !== 'loading' && !m.canDeposit)) ? (
        <><h2 className="text-[22px]">{m.metaState === 'unavailable' ? 'We can’t reach this market' : 'Closed to new money'}</h2><p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>{m.metaState === 'unavailable' ? 'Nothing has moved. Try again in a moment.' : 'You can still take out anything you have here.'}</p>{m.metaState === 'unavailable' && <button onClick={m.loadMeta} className="ew-btn">Try again</button>}</>
      ) : (
        <>
          <label className="grid gap-1 grid-cols-[minmax(0,1fr)]"><span className="flex justify-between text-[14px]" style={{ color: 'var(--mw-ink-3)' }}><span>How much?</span>{has != null && <span>You have {has.toLocaleString('en-US', { maximumFractionDigits: 2 })} {quote}</span>}</span>
            <span className="flex items-center gap-2 rounded-[15px] px-4 bg-[#F1F4FD]"><input inputMode="decimal" autoComplete="off" placeholder="0" value={m.amount} onChange={(e) => m.setAmount(sanitizeAmountInput(e.target.value))} className="font-display flex-1 min-w-0 bg-transparent border-0 outline-none text-[38px] h-[70px]" /><b className="font-semibold">{quote}</b></span></label>
          <div className="flex gap-2 flex-wrap">{[10, 50, 100].map((v) => <button key={v} onClick={() => m.setAmount(String(v))} className="ew-btn-2 !min-h-[38px] !px-4 !text-[14px]">{v}</button>)}</div>
          <Lines rows={[['Earns from', m.lends ? 'Trading fees and lending' : 'Trading fees'], ['Getting out', m.lends ? 'In both tokens, when the lender can pay' : 'Any time, in both tokens']]} />
          {dollars && (
            <div className="rounded-[15px] p-4 text-[14.5px] leading-[1.5]" style={{ background: 'var(--mw-pale)' }}>
              <b className="font-semibold">{has === 0 ? `You’ll need some test ${quote}.` : `You need more test ${quote}.`}</b> It’s free and has no value.{m.testMoney!.maker ? ` This market uses ${m.testMoney!.maker}’s test ${quote}, so other test ${quote} won’t work here.` : ''}
              {m.testMoney!.mint ? (m.wallet!.gas > 0n ? <button onClick={() => void m.getTestDollars()} className="block mt-2 font-semibold underline cursor-pointer bg-transparent border-0 p-0" style={{ color: '#1F3BE0' }}>Get 1,000 test {quote}</button> : <a href={m.testMoney!.gas} target="_blank" rel="noreferrer" className="block mt-2 font-semibold underline" style={{ color: '#1F3BE0' }}>First, get free test ETH for the network fee</a>)
                : <a href={m.testMoney!.dollars} target="_blank" rel="noreferrer" className="block mt-2 font-semibold underline" style={{ color: '#1F3BE0' }}>Get test {quote} from its maker</a>}
            </div>
          )}
          <button onClick={() => void m.reviewDeposit()} disabled={m.metaState === 'loading' || (m.isConnected && (n <= 0 || short0))} className="ew-btn !min-h-[52px]">{m.metaState === 'loading' ? 'Loading…' : !m.isConnected ? 'Connect to start' : n <= 0 ? 'Enter an amount' : short0 ? `More than you have` : 'Review'}</button>
        </>
      ) : !m.isConnected ? (
        <><p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>Connect your wallet to see what you have here.</p><button onClick={m.connect} className="ew-btn">Connect</button></>
      ) : m.posState === 'loading' ? <p className="flex items-center gap-3 text-[15px]"><Spinner />Looking for what you have here</p>
      : m.posState === 'failed' ? <><p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>We can’t read what you have here right now. Nothing has moved.</p><button onClick={() => void m.fetchPosition()} className="ew-btn">Try again</button></>
      : !m.hasPos ? <p className="text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>You have nothing in {name} yet.</p> : (
        <>
          <span className="text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>How much of it?</span>
          <div className="ew-seg">{[25, 50, 75, 100].map((p) => <button key={p} aria-pressed={m.pct === p} onClick={() => m.setPct(p)}>{p === 100 ? 'All' : `${p}%`}</button>)}</div>
          <p className="text-[14.5px] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>You’ll get some {quote} and some {name}. You’ll see both amounts before you say yes.</p>
          <button onClick={() => void m.reviewWithdraw()} className="ew-btn !min-h-[52px]">Review</button>
        </>
      )}
    </div>
  )
}
