'use client'

// /app/openings/[slug] — one market opening: the team puts up its token at a named price, the community pairs
// USDC alongside it until the close. Patterns from Mobbin:
//   • the layout follows GoFundMe's campaign page: the story on the left, a sticky panel on the right with the
//     amount raised against the goal, the main action, then recent supporters;
//   • the "ends on" chip and bar under the title follow PayPal's fundraiser page;
//   • the steps are a real sequence (commit → pair → open or refund → team unlock), so they are numbered.
// The fill bar carries the one thing a crowdfund bar doesn't: the mark where the market is able to open.
// A live opening reads every number from its contract (useOpening); nothing on the page is estimated.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { liveView, openingNumbers, pairPreview, type Opening, type OpeningView } from '@/lib/openings/openings'
import { useOpening, type TakeOutQuote } from './useOpening'
import { openingTeamTodo } from '@/lib/platform/issuer'

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5 max-[640px]:px-3'
const INK2 = { color: 'var(--mw-ink-2)' }
const INK3 = { color: 'var(--mw-ink-3)' }
const CARD = 'mw-raise rounded-[24px] p-7 max-sm:p-5'
const H2 = 'text-[clamp(26px,2.8vw,36px)] leading-[1.08]'
const CORAL = { background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }
const BLUE = { background: '#E6ECFF', color: '#1F3BE0' }
const FAUCET = 'https://faucet.circle.com'

const usd = (n: number, d = 0) => `$${n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`
const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })
const money = (n: number) => usd(n, n % 1 === 0 ? 0 : 2)

const PHASE: Record<OpeningView['phase'], { label: string; style: React.CSSProperties }> = {
  upcoming: { label: 'Opens soon', style: { background: 'var(--mw-well)', color: 'var(--mw-ink-2)' } },
  open: { label: 'Pairing open', style: BLUE },
  opened: { label: 'Market open', style: BLUE },
  missed: { label: 'Did not open · refunded', style: CORAL },
}

type State = ReturnType<typeof useOpening>

export function OpeningPage({ o }: { o: Opening }) {
  const s = useOpening(o)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => { const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000); return () => clearInterval(t) }, [])
  const v: OpeningView | null = o.live ? (s.live ? liveView(s.live, now) : null) : (o.sample ?? null)

  return (
    <div className="text-ink">
      <section className={`${WRAP} pt-[clamp(20px,2.5vw,32px)]`}>
        <Link href="/app/markets" className="text-[14.5px] font-semibold no-underline" style={INK3}>← Markets</Link>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          {v && <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={v.due ? CORAL : PHASE[v.phase].style}>{v.due ? 'Pairing over' : PHASE[v.phase].label}</span>}
          {o.example && <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={CORAL}>Example</span>}
          {o.live && <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-well)', color: 'var(--mw-ink-2)' }}>Test network</span>}
          {v && <span className="text-[14px]" style={INK3}>{o.kind} · {v.phase === 'open' && !v.due ? 'closes' : 'closed'} {v.closesOn}</span>}
        </div>
        <h1 className="mt-4 text-[clamp(40px,5vw,68px)] leading-[1] text-balance">{o.name} is opening its market</h1>
        {v ? (
          <p className="mt-5 max-w-[40em] text-[clamp(17px,1.6vw,20px)] leading-[1.5]" style={INK2}>
            The team is putting up {num(v.teamTokens)} {o.symbol} at {usd(v.price, 2)} each. Bring USDC to pair alongside them. If at least {money(v.minFill)} comes in by {v.closesOn}, the market opens: the team can’t leave for {v.lockDays} days, and you can leave any time.
          </p>
        ) : (
          <p className="mt-5 text-[17px]" style={INK3}>{s.failed ? 'We can’t reach the test network right now. Try again in a moment.' : 'Reading the opening from the test network…'}</p>
        )}
      </section>

      {v && (
        <section className={`${WRAP} pt-10 pb-6 grid gap-8 items-start min-[980px]:grid-cols-[minmax(0,1.45fr)_minmax(340px,1fr)]`}>
          {/* The action comes before the story on phones */}
          <aside className="min-[980px]:order-2 min-[980px]:sticky min-[980px]:top-24">
            <PairPanel o={o} v={v} s={s} now={now} />
          </aside>
          <Story o={o} v={v} />
        </section>
      )}

      <section className={`${WRAP} pb-16`}>
        {o.example && (
          <p className="text-[13px] text-ink-soft">
            {o.name} and {o.symbol} are fictional. {o.live
              ? <>This opening runs on Base Sepolia, a test network: the USDC and {o.symbol} are test tokens with no value. The contracts have had an internal review, not an external audit. <a href={`${o.live.explorer}/address/${o.live.opening}`} target="_blank" rel="noopener noreferrer" className="underline">See the opening contract</a>.</>
              : 'The figures are sample figures to show how an opening works.'}
          </p>
        )}
      </section>
    </div>
  )
}

function Story({ o, v }: { o: Opening; v: OpeningView }) {
  const steps = [
    { t: 'The team puts up its tokens', d: `${num(v.teamTokens)} ${o.symbol} at ${usd(v.price, 2)} each. That sets the most USDC that can pair: ${money(v.cap)}.` },
    { t: 'The community pairs USDC', d: `Anyone can bring USDC until ${v.closesOn}, up to ${money(v.walletCap)} per wallet. It waits in the opening and isn’t used until the close. Once ${money(v.cap)} is in, pairing stops.` },
    { t: v.phase === 'missed' ? 'It didn’t open, so everyone was refunded' : 'The market opens, or everyone is refunded', d: `If at least ${money(v.minFill)} comes in, the pool is created at ${usd(v.price, 2)} and filled in one step. If not, everyone gets their USDC back in full.` },
    { t: 'The team’s lock ends', d: `The team’s half stays locked for ${v.lockDays} days after opening${v.unlocksOn ? `, until ${v.unlocksOn}` : ''}, with no early release for anyone. Everyone else can take their share out at any time.` },
  ]
  const current = v.phase === 'upcoming' ? 0 : v.phase === 'open' ? (v.due ? 2 : 1) : v.phase === 'opened' ? 3 : -1
  const doneUpTo = v.phase === 'missed' ? 2 : current - 1

  return (
    <div className="min-[980px]:order-1 grid gap-6">
      <div className={CARD}>
        <h2 className={H2}>How this opening runs</h2>
        <ol className="mt-6 grid gap-5">
          {steps.map((st, i) => {
            const done = i <= doneUpTo, now = i === current
            return (
              <li key={st.t} className="grid grid-cols-[36px_1fr] gap-4">
                <span className="h-9 w-9 rounded-full grid place-items-center text-[15px] font-semibold"
                  style={now ? { background: '#2746FF', color: '#fff' } : done ? BLUE : { background: 'var(--mw-well)', color: 'var(--mw-ink-3)' }}>
                  {done ? '✓' : i + 1}
                </span>
                <div>
                  <h3 className="text-[18px] font-semibold leading-[1.3]">{st.t}{now && <span className="ml-2 align-middle rounded-[6px] px-2 py-0.5 text-[12.5px] font-semibold" style={CORAL}>Now</span>}</h3>
                  <p className="mt-1 text-[15.5px] leading-[1.55]" style={INK2}>{st.d}</p>
                </div>
              </li>
            )
          })}
        </ol>
      </div>

      <div className={CARD}>
        <h2 className={H2}>What you end up holding</h2>
        <p className="mt-4 text-[16px] leading-[1.6]" style={INK2}>
          Your USDC doesn’t sit still. When the market opens, your USDC becomes half USDC and half {o.symbol}, bought at the opening price of {usd(v.price, 2)}. As people trade, the mix changes: if {o.symbol} falls you hold more of it, if it rises you hold less. You can take your share out at any time, in both tokens.
        </p>
      </div>

      <div className={CARD}>
        <h2 className={H2}>The terms</h2>
        <dl className="mt-5 grid gap-3 min-[640px]:grid-cols-2">
          <Term k="Opening price" v={`${usd(v.price, 2)} per ${o.symbol}`} />
          <Term k="Team puts up" v={`${num(v.teamTokens)} ${o.symbol}`} />
          <Term k="Most USDC that can pair" v={money(v.cap)} />
          <Term k="Needed to open" v={money(v.minFill)} />
          <Term k="Most per wallet" v={money(v.walletCap)} />
          <Term k="Team lock" v={v.unlocksOn ? `Until ${v.unlocksOn}` : `${v.lockDays} days after opening`} />
          <Term k="Trading fee" v="1%, shared by everyone in the pool" />
          <Term k="Mintware’s share of fees" v="None" />
        </dl>
        <p className="mt-5 text-[14.5px] leading-[1.55]" style={INK3}>
          Pairing stops once {money(v.cap)} is in, and the market can open early. Any of the team’s tokens that aren’t matched go back to the team. Fees go to every share alike, the team’s included.
        </p>
      </div>

      <div className={CARD}>
        <h2 className={H2}>Opening day</h2>
        <ul className="mt-5 grid gap-4">
          <Point t="Created and filled in one step" d={`Nobody can set up the pool first at another price. It starts at ${usd(v.price, 2)} with all the paired USDC in it.`} />
          <Point t="No trading before it opens" d="The pool exists from the moment the team commits, but nobody can trade in it or add to it until the opening opens it." />
          <Point t="Anyone can add later" d="After opening, new money goes in at the pool’s current mix of USDC and the token, so everyone’s share stays fair whatever the price." />
        </ul>
      </div>

      <div className={CARD}>
        <h2 className={H2}>About {o.name}</h2>
        <p className="mt-4 text-[16px] leading-[1.6]" style={INK2}>{o.blurb}</p>
      </div>
    </div>
  )
}

/** GoFundMe's sticky panel: amount against the goal, the action, then recent supporters. */
function PairPanel({ o, v, s, now }: { o: Opening; v: OpeningView; s: State; now: number }) {
  const n = openingNumbers(v)
  const [input, setInput] = useState('10')
  const p = pairPreview(v, Number(input.replace(/,/g, '')) || 0)
  const acct = s.live?.account ?? null
  const paid = acct ? Number(acct.paid) / 1e6 : 0
  const usdcHeld = acct ? Number(acct.usdc) / 1e6 : null
  const canPair = !!o.live && v.phase === 'open' && !v.due
  const claimable = acct && !acct.settled && Number(acct.paid) > 0 && (v.phase === 'opened' || v.phase === 'missed')

  return (
    <div className="mw-raise rounded-[24px] p-6 max-sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[34px] font-semibold leading-none tabular-nums">{money(v.matched)}</span>
        <span className="text-[14.5px]" style={INK3}>of {money(v.cap)}</span>
      </div>
      <p className="mt-2 text-[14.5px]" style={INK2}>paired by {num(v.backers)} {v.backers === 1 ? 'person' : 'people'} · {v.phase === 'open' && !v.due ? 'closes' : 'closed'} {v.closesOn}</p>

      <FillBar fill={n.fill} need={n.needFill} met={n.willOpen} />
      <p className="mt-3 text-[14px] leading-[1.5]" style={INK2}>
        {v.phase === 'opened' ? 'It reached its target and the market is open.'
          : v.phase === 'missed' ? 'It didn’t reach its target, so everyone gets their USDC back.'
          : n.willOpen ? `Enough to open: past ${money(v.minFill)}.`
          : `Opens at ${money(v.minFill)}. Below that by ${v.closesOn}, everyone is refunded.`}
      </p>

      {canPair && (
        <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
          <label htmlFor="pair-usdc" className="text-[14.5px] font-semibold">USDC to pair</label>
          <div className="mt-2 flex items-center rounded-[14px] px-4 h-[52px]" style={{ background: 'var(--mw-well)' }}>
            <input id="pair-usdc" inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)} disabled={s.busy}
              className="w-full bg-transparent text-[20px] font-semibold tabular-nums outline-none" aria-describedby="pair-preview" />
            <span className="text-[15px] font-semibold" style={INK3}>USDC</span>
          </div>
          <div id="pair-preview" className="mt-3 grid gap-1.5 text-[14.5px]">
            <div className="flex justify-between"><span style={INK3}>Stays as USDC</span><span className="tabular-nums">{usd(p.usdcPart, 2)}</span></div>
            <div className="flex justify-between"><span style={INK3}>Becomes {o.symbol}</span><span className="tabular-nums">{num(p.tokenPart)} {o.symbol}</span></div>
            {p.capped && <p className="text-[13.5px]" style={{ color: 'var(--mw-coral-ink)' }}>The most one wallet can bring is {money(v.walletCap)}.</p>}
          </div>
          <button type="button" disabled={s.busy || (!!s.address && p.amount <= 0)} onClick={() => s.pair(String(p.amount))}
            className="ew-btn mt-5 w-full justify-center disabled:opacity-55 disabled:cursor-not-allowed">
            {s.address ? 'Pair USDC' : 'Connect to pair'}
          </button>
          {s.address && (
            <p className="mt-2.5 text-[13.5px] text-center" style={INK3}>
              {paid > 0 ? `You’ve paired ${money(paid)} of your ${money(v.walletCap)}. ` : ''}
              {usdcHeld != null && <>You have {money(usdcHeld)} test USDC. </>}
              <a href={FAUCET} target="_blank" rel="noopener noreferrer" className="underline">Get test USDC</a>
            </p>
          )}
        </div>
      )}

      {o.live && v.due && (
        <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
          <h3 className="text-[15px] font-semibold">{n.willOpen ? 'Ready to open' : 'Ready to refund'}</h3>
          <p className="mt-1 text-[14px] leading-[1.5]" style={INK2}>
            {n.willOpen ? 'Pairing is over. Anyone can open the market now, in one step.' : 'Pairing is over without enough to open. Anyone can close it so everyone can take their USDC back.'}
          </p>
          <button type="button" disabled={s.busy} onClick={() => s.close()} className="ew-btn mt-4 w-full justify-center disabled:opacity-55">
            {n.willOpen ? 'Open the market' : 'Close and refund'}
          </button>
        </div>
      )}

      {o.live && claimable && (
        <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
          <h3 className="text-[15px] font-semibold">{v.phase === 'opened' ? 'Your share is ready' : 'Your USDC is ready to come back'}</h3>
          <p className="mt-1 text-[14px]" style={INK2}>You paired {money(paid)}.</p>
          <button type="button" disabled={s.busy} onClick={() => s.claim()} className="ew-btn mt-4 w-full justify-center disabled:opacity-55">
            {v.phase === 'opened' ? 'Claim your share' : 'Get your USDC back'}
          </button>
        </div>
      )}

      {o.live && <TeamPanel v={v} s={s} now={now} />}

      {o.live && acct && BigInt(acct.shares) > 0n && <TakeOut o={o} s={s} />}

      {o.live && <Progress o={o} s={s} />}

      <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
        <h3 className="text-[15px] font-semibold">Recent</h3>
        {v.recent.length === 0 ? (
          <p className="mt-2 text-[14px]" style={INK3}>Nobody has paired yet.</p>
        ) : (
          <ul className="mt-3 grid gap-2.5">
            {v.recent.map((r, i) => (
              <li key={`${r.who}-${i}`} className="flex justify-between text-[14.5px]">
                <span className="font-mono text-[13.5px]" style={INK2}>{r.who}</span>
                <span className="tabular-nums">{money(r.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** The issuer's team: its to-do for this opening, from the same rules the agents use. Shown only to the team's
 *  wallet. Closing and taking out have their own panels, so this only adds the team's claim. */
function TeamPanel({ v, s, now }: { v: OpeningView; s: State; now: number }) {
  const l = s.live
  if (!l) return null
  const todo = openingTeamTodo(v, l, s.address ?? undefined, BigInt(l.account?.shares ?? '0'), now)
  if (!todo || todo.action === 'close' || todo.action === 'take_out') return null
  return (
    <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
      <p className="text-[13.5px] font-semibold" style={INK3}>For the team</p>
      <h3 className="mt-1 text-[15px] font-semibold">{todo.title}</h3>
      <p className="mt-1 text-[14px] leading-[1.5]" style={INK2}>{todo.detail}</p>
      {todo.action === 'commit' && (
        <button type="button" disabled={s.busy} onClick={() => s.commit()} className="ew-btn mt-4 w-full justify-center disabled:opacity-55">
          Put up your tokens
        </button>
      )}
      {todo.action === 'claim_team' && (
        <button type="button" disabled={s.busy} onClick={() => s.claimTeam()} className="ew-btn mt-4 w-full justify-center disabled:opacity-55">
          {v.phase === 'missed' ? 'Take your tokens back' : 'Claim your share'}
        </button>
      )}
    </div>
  )
}

/** Where a move is, and where the money is if it stopped. */
/** Holders leave any time: a pro-rata share of the market, paid in both tokens. Previewed by simulation first. */
function TakeOut({ o, s }: { o: Opening; s: State }) {
  const held = Number(BigInt(s.live?.account?.shares ?? '0')) / 1e18
  const [quote, setQuote] = useState<{ fraction: 1 | 0.5; q: TakeOutQuote } | null>(null)
  const [reading, setReading] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  async function preview(fraction: 1 | 0.5) {
    setReading(true); setUnreadable(false)
    try { const q = await s.quoteTakeOut(fraction); setQuote(q ? { fraction, q } : null) }
    catch { setQuote(null); setUnreadable(true) }
    finally { setReading(false) }
  }
  return (
    <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line)' }}>
      <h3 className="text-[15px] font-semibold">Your market shares</h3>
      <p className="mt-1 text-[14px] leading-[1.5]" style={INK2}>{held.toLocaleString('en-US', { maximumFractionDigits: 4 })} shares, earning trading fees. Take some or all out whenever you want; you get your part of the market in USDC and {o.symbol}.</p>
      <div className="mt-3 flex gap-2">
        {([0.5, 1] as const).map((f) => (
          <button key={f} type="button" disabled={s.busy || reading} onClick={() => void preview(f)} aria-pressed={quote?.fraction === f}
            className="ew-btn-2 flex-1 justify-center disabled:opacity-55">{f === 1 ? 'All' : 'Half'}</button>
        ))}
      </div>
      {unreadable && <p role="alert" className="mt-3 text-[13.5px]" style={{ color: 'var(--mw-coral-ink)' }}>We couldn’t work out what you’d get right now. Nothing was sent. Try again in a moment.</p>}
      {quote && (
        <div className="mt-3 grid gap-1.5 text-[14.5px]">
          <div className="flex justify-between"><span style={INK3}>You get about</span><span className="tabular-nums">{usd(Number(quote.q.usdc) / 1e6, 2)} USDC</span></div>
          <div className="flex justify-between"><span style={INK3}>and</span><span className="tabular-nums">{(Number(quote.q.token) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 4 })} {o.symbol}</span></div>
          <p className="text-[13px]" style={INK3}>If prices move more than 1% before it goes through, nothing happens and you keep your shares.</p>
          <button type="button" disabled={s.busy} onClick={() => void s.takeOut(quote.q).then(() => setQuote(null))} className="ew-btn mt-2 w-full justify-center disabled:opacity-55">
            Take out {quote.fraction === 1 ? 'all' : 'half'}
          </button>
        </div>
      )}
    </div>
  )
}

function Progress({ o, s }: { o: Opening; s: State }) {
  const label: Partial<Record<State['step'], string>> = {
    switch: 'Switching your wallet to Base Sepolia…', approve: 'Approve test USDC in your wallet…',
    wallet: 'Confirm in your wallet…', sending: 'Sending…',
  }
  if (s.step === 'idle') return null
  const link = s.hash && o.live ? <a href={`${o.live.explorer}/tx/${s.hash}`} target="_blank" rel="noopener noreferrer" className="underline">See it on the explorer</a> : null
  if (s.step === 'done') return <p className="mt-4 text-[14px]" role="status" style={{ color: '#1F3BE0' }}>Done. {link}</p>
  if ((s.step === 'problem' || s.step === 'late') && s.problem) {
    return (
      <div className="mt-4 rounded-[14px] p-4" role="alert" style={CORAL}>
        <p className="text-[14.5px] font-semibold">{s.problem.title}</p>
        <p className="mt-1 text-[13.5px]">{s.problem.money}. {s.problem.note}.</p>
        <p className="mt-1 text-[13.5px]">{s.problem.body} {link}</p>
      </div>
    )
  }
  return <p className="mt-4 text-[14px]" role="status" style={INK2}>{label[s.step]}</p>
}

/** The fill bar, with a mark where the market is able to open. */
export function FillBar({ fill, need, met }: { fill: number; need: number; met: boolean }) {
  const pctFill = Math.round(fill * 100), pctNeed = Math.round(need * 100)
  return (
    <div className="mt-5" role="img" aria-label={`${pctFill}% paired. The market can open at ${pctNeed}%.`}>
      <div className="relative h-3 rounded-full" style={{ background: 'var(--mw-well)' }}>
        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${pctFill}%`, background: '#2746FF' }} />
        <div className="absolute -top-1.5 -bottom-1.5 w-[3px] rounded-full" style={{ left: `calc(${pctNeed}% - 1.5px)`, background: met ? '#0B1440' : '#FF8F6B' }} />
      </div>
      <div className="relative mt-2 h-5 text-[12.5px] font-semibold" style={INK3}>
        <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${pctNeed}%` }}>Opens here</span>
        <span className="absolute right-0">{pctFill}%</span>
      </div>
    </div>
  )
}

function Term({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-[16px] p-4" style={{ background: 'var(--mw-well)' }}>
      <dt className="text-[13.5px]" style={INK3}>{k}</dt>
      <dd className="mt-1 text-[16.5px] font-semibold">{v}</dd>
    </div>
  )
}

function Point({ t, d }: { t: string; d: string }) {
  return (
    <li>
      <h3 className="text-[17px] font-semibold">{t}</h3>
      <p className="mt-1 text-[15.5px] leading-[1.55]" style={INK2}>{d}</p>
    </li>
  )
}
