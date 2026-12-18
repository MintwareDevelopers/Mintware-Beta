'use client'

// /app/openings/[slug] — one market opening: the team puts up its token at a named price, the community pairs
// USDC alongside it until the close. Patterns from Mobbin:
//   • the layout follows GoFundMe's campaign page: the story on the left, a sticky panel on the right with the
//     amount raised against the goal, the main action, then recent supporters;
//   • the "ends on" chip and bar under the title follow PayPal's fundraiser page;
//   • the steps are a real sequence (commit → pair → open or refund → team unlock), so they are numbered.
// The fill bar carries the one thing a crowdfund bar doesn't: the mark where the market is able to open.

import { useState } from 'react'
import Link from 'next/link'
import { openingNumbers, pairPreview, type Opening } from '@/lib/openings/openings'

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5 max-[640px]:px-3'
const INK2 = { color: 'var(--mw-ink-2)' }
const INK3 = { color: 'var(--mw-ink-3)' }
const CARD = 'mw-raise rounded-[24px] p-7 max-sm:p-5'
const H2 = 'text-[clamp(26px,2.8vw,36px)] leading-[1.08]'

const usd = (n: number, d = 0) => `$${n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`
const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })

const PHASE: Record<Opening['phase'], { label: string; style: React.CSSProperties }> = {
  upcoming: { label: 'Opens soon', style: { background: 'var(--mw-well)', color: 'var(--mw-ink-2)' } },
  open: { label: 'Pairing open', style: { background: '#E6ECFF', color: '#1F3BE0' } },
  opened: { label: 'Market open', style: { background: '#E6ECFF', color: '#1F3BE0' } },
  missed: { label: 'Did not open · refunded', style: { background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' } },
}

export function OpeningPage({ o }: { o: Opening }) {
  const n = openingNumbers(o)
  const steps = [
    { t: 'The team puts up its tokens', d: `${num(o.teamTokens)} ${o.symbol} at ${usd(o.price, 2)} each, committed ${o.committedOn}. That sets the most USDC that can pair: ${usd(n.cap)}.` },
    { t: 'The community pairs USDC', d: `Anyone can bring USDC until ${o.closesOn}, up to ${usd(o.walletCap)} per wallet. The USDC waits in the opening and is not used until the close.` },
    { t: 'The market opens, or everyone is refunded', d: `If at least ${usd(o.minFill)} from ${o.minBackers} people comes in, the pool is created at ${usd(o.price, 2)} and filled in one step. If not, everyone gets their USDC back in full.` },
    { t: 'The team’s lock ends', d: `The team’s half stays locked for ${o.lockDays} days, until ${o.unlocksOn}, with no early release for anyone. Until then the community earns all of the trading fees.` },
  ]

  return (
    <div className="text-ink">
      {/* HEADER — PayPal fundraiser: title, status chips, then the story */}
      <section className={`${WRAP} pt-[clamp(20px,2.5vw,32px)]`}>
        <Link href="/app/markets" className="text-[14.5px] font-semibold no-underline" style={INK3}>← Markets</Link>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={PHASE[o.phase].style}>{PHASE[o.phase].label}</span>
          {o.example && <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Example</span>}
          <span className="text-[14px]" style={INK3}>{o.kind} · closes {o.closesOn}</span>
        </div>
        <h1 className="mt-4 text-[clamp(40px,5vw,68px)] leading-[1] text-balance">{o.name} is opening its market</h1>
        <p className="mt-5 max-w-[40em] text-[clamp(17px,1.6vw,20px)] leading-[1.5]" style={INK2}>
          The team is putting up {num(o.teamTokens)} {o.symbol} at {usd(o.price, 2)} each. Bring USDC to pair alongside them. If enough people join by {o.closesOn}, the market opens and you earn all of its trading fees until the team’s lock ends.
        </p>
      </section>

      <section className={`${WRAP} pt-10 pb-6 grid gap-8 items-start min-[980px]:grid-cols-[minmax(0,1.45fr)_minmax(340px,1fr)]`}>
        {/* RIGHT PANEL first in the DOM on phones: the action comes before the story */}
        <aside className="min-[980px]:order-2 min-[980px]:sticky min-[980px]:top-24">
          <PairPanel o={o} />
        </aside>

        <div className="min-[980px]:order-1 grid gap-6">
          {/* HOW IT RUNS — a real sequence, so numbered */}
          <div className={CARD}>
            <h2 className={H2}>How this opening runs</h2>
            <ol className="mt-6 grid gap-5">
              {steps.map((s, i) => {
                const done = i === 0 || (i === 1 && o.phase !== 'upcoming' && o.phase !== 'open') || (i === 2 && o.phase === 'opened')
                const now = (i === 1 && o.phase === 'open') || (i === 0 && o.phase === 'upcoming')
                return (
                  <li key={s.t} className="grid grid-cols-[36px_1fr] gap-4">
                    <span className="h-9 w-9 rounded-full grid place-items-center text-[15px] font-semibold"
                      style={now ? { background: '#2746FF', color: '#fff' } : done ? { background: '#E6ECFF', color: '#1F3BE0' } : { background: 'var(--mw-well)', color: 'var(--mw-ink-3)' }}>
                      {done ? '✓' : i + 1}
                    </span>
                    <div>
                      <h3 className="text-[18px] font-semibold leading-[1.3]">{s.t}{now && <span className="ml-2 align-middle rounded-[6px] px-2 py-0.5 text-[12.5px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Now</span>}</h3>
                      <p className="mt-1 text-[15.5px] leading-[1.55]" style={INK2}>{s.d}</p>
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>

          {/* WHAT YOU END UP HOLDING — the one plain statement about pairing */}
          <div className={CARD}>
            <h2 className={H2}>What you end up holding</h2>
            <p className="mt-4 text-[16px] leading-[1.6]" style={INK2}>
              Your USDC doesn’t sit still. When the market opens, your USDC becomes half USDC and half {o.symbol}, bought at the opening price of {usd(o.price, 2)}. As people trade, the mix changes: if {o.symbol} falls you hold more of it, if it rises you hold less. You can take your share out at any time, in both tokens.
            </p>
          </div>

          {/* THE TERMS — the facts behind the panel */}
          <div className={CARD}>
            <h2 className={H2}>The terms</h2>
            <dl className="mt-5 grid gap-3 min-[640px]:grid-cols-2">
              <Term k="Opening price" v={`${usd(o.price, 2)} per ${o.symbol}`} />
              <Term k="Team puts up" v={`${num(o.teamTokens)} ${o.symbol}`} />
              <Term k="Most USDC that can pair" v={usd(n.cap)} />
              <Term k="Needed to open" v={`${usd(o.minFill)} from ${o.minBackers} people`} />
              <Term k="Most per wallet" v={usd(o.walletCap)} />
              <Term k="Team lock" v={`${o.lockDays} days, until ${o.unlocksOn}`} />
              <Term k="Trading fees until then" v="All to the community" />
              <Term k="Mintware’s share of fees" v="Not set yet" />
            </dl>
            <p className="mt-5 text-[14.5px] leading-[1.55]" style={INK3}>
              If more than {usd(n.cap)} comes in, everyone is scaled back by the same share and gets the rest back, so getting in first wins nothing. Any of the team’s tokens that aren’t matched go back to the team.
            </p>
          </div>

          {/* OPENING DAY — the protections, briefly */}
          <div className={CARD}>
            <h2 className={H2}>Opening day</h2>
            <ul className="mt-5 grid gap-4">
              <Point t="Created and filled in one step" d={`Nobody can set up the pool first at another price. It starts at ${usd(o.price, 2)} with all the paired USDC in it.`} />
              <Point t="No trades in the first block" d="Bots can’t buy in the same moment the pool appears." />
              <Point t="A higher fee for the first minutes" d="Early trades pay a higher fee that falls back to normal. It goes to the people in the pool, so quick flips pay the community." />
            </ul>
          </div>

          {/* ABOUT */}
          <div className={CARD}>
            <h2 className={H2}>About {o.name}</h2>
            <p className="mt-4 text-[16px] leading-[1.6]" style={INK2}>{o.blurb}</p>
          </div>
        </div>
      </section>

      <section className={`${WRAP} pb-16`}>
        {o.example && (
          <p className="text-[13px] text-ink-soft">
            Example only. {o.name} and {o.symbol} are fictional and the figures are made up to show how an opening works. No opening contract is live yet, and none of this can be paired today.
          </p>
        )}
      </section>
    </div>
  )
}

/** GoFundMe's sticky panel: amount against the goal, the action, then recent supporters. */
function PairPanel({ o }: { o: Opening }) {
  const n = openingNumbers(o)
  const [input, setInput] = useState('500')
  const p = pairPreview(o, Number(input.replace(/,/g, '')) || 0)
  const open = o.phase === 'open'

  return (
    <div className="mw-raise rounded-[24px] p-6 max-sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[34px] font-semibold leading-none tabular-nums">{usd(o.matched)}</span>
        <span className="text-[14.5px]" style={INK3}>of {usd(n.cap)}</span>
      </div>
      <p className="mt-2 text-[14.5px]" style={INK2}>paired by {num(o.backers)} people · closes {o.closesOn}</p>

      <FillBar fill={n.fill} need={n.needFill} met={n.willOpen} />
      <p className="mt-3 text-[14px] leading-[1.5]" style={INK2}>
        {n.willOpen
          ? `Enough to open: past ${usd(o.minFill)} from ${o.minBackers} people.`
          : `Opens at ${usd(o.minFill)} from ${o.minBackers} people. Below that by ${o.closesOn}, everyone is refunded.`}
      </p>

      <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line, rgba(11,20,64,.08))' }}>
        <label htmlFor="pair-usdc" className="text-[14.5px] font-semibold">USDC to pair</label>
        <div className="mt-2 flex items-center rounded-[14px] px-4 h-[52px]" style={{ background: 'var(--mw-well)' }}>
          <input id="pair-usdc" inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)}
            className="w-full bg-transparent text-[20px] font-semibold tabular-nums outline-none" aria-describedby="pair-preview" />
          <span className="text-[15px] font-semibold" style={INK3}>USDC</span>
        </div>
        <div id="pair-preview" className="mt-3 grid gap-1.5 text-[14.5px]">
          <div className="flex justify-between"><span style={INK3}>Stays as USDC</span><span className="tabular-nums">{usd(p.usdcPart, 2)}</span></div>
          <div className="flex justify-between"><span style={INK3}>Becomes {o.symbol}</span><span className="tabular-nums">{num(p.tokenPart)} {o.symbol}</span></div>
          {p.capped && <p className="text-[13.5px]" style={{ color: 'var(--mw-coral-ink)' }}>The most one wallet can bring is {usd(o.walletCap)}.</p>}
        </div>
        <button type="button" disabled={!open || o.example} className="ew-btn mt-5 w-full justify-center disabled:opacity-55 disabled:cursor-not-allowed">
          Pair USDC
        </button>
        {o.example && <p className="mt-2.5 text-[13.5px] text-center" style={INK3}>Example — pairing opens once the opening contract is on testnet.</p>}
      </div>

      <div className="mt-6 border-t pt-5" style={{ borderColor: 'var(--mw-line, rgba(11,20,64,.08))' }}>
        <h3 className="text-[15px] font-semibold">Recent{o.example ? ' (example)' : ''}</h3>
        <ul className="mt-3 grid gap-2.5">
          {o.recent.map((r) => (
            <li key={r.who} className="flex justify-between text-[14.5px]">
              <span className="font-mono text-[13.5px]" style={INK2}>{r.who}</span>
              <span className="tabular-nums">{usd(r.amount)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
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
