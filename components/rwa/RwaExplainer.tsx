'use client'

// The explainer half of /app/rwas (formerly /app/rwas/how): the two lanes, how wrapping works, how an opening fills,
// and the rules every market follows. Every claim is checked against the contracts:
//   • wrapping   → contracts-v4/src/rwa/MintwareRwaWrapper.sol
//   • openings   → contracts-v4/src/opening/MintwareMarketOpening.sol + docs/developers/market-opening-spec.md
//   • price rules → contracts-v4/src/rwa/MintwareRwaAppraisalHook.sol + docs/developers/rwa-on-engine.md
//   • stock lane → contracts-v4/src/rwa/MintwareLiquidHook.sol (owner decision 9: stocks go in unwrapped)

import { useState } from 'react'
import { RWA_STACK_CONTRACTS } from '@/lib/rwa/units'

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5 max-[640px]:px-3'
const SECTION = `${WRAP} pt-[clamp(64px,8vw,112px)]`
const H2 = 'text-[clamp(30px,3.6vw,48px)] leading-[1.04] text-balance'
const LEDE = 'mt-4 max-w-[40em] text-[18px] leading-[1.5]'
const INK2 = { color: 'var(--mw-ink-2)' }
const INK3 = { color: 'var(--mw-ink-3)' }
const CARD = 'mw-raise rounded-[24px] p-7 max-sm:p-5'

export type Lane = { key: 'stocks' | 'wrapped'; tag: string; title: string; lede: string; points: string[]; status: string; live: boolean }
export const LANES: Lane[] = [
  {
    key: 'stocks', tag: 'Open lane', title: 'Tokenized stocks',
    lede: 'Stock tokens go into an open pool as they are. No wrapper and no approval list: anyone can trade them, around the clock.',
    points: [
      'Trades 24/7, with fees that follow the stock market’s sessions.',
      'Priced against an outside price feed. Fees rise as the pool moves away from it.',
      'Anyone can add to the pool and share the trading fees.',
    ],
    status: 'Being built', live: false,
  },
  {
    key: 'wrapped', tag: 'Wrapped lane', title: 'Land, notes and other real assets',
    lede: 'The issuer’s token is wrapped one for one. The wrapped token is open: anyone can buy it, hold it, trade it and add it to the market.',
    points: [
      'Every wrapped token is backed by a unit of the issuer’s token held in the wrapper.',
      'Priced near a signed, dated appraisal or an outside price feed, inside a band.',
      'The issuer controls only the edges: who wraps in and who redeems out.',
    ],
    status: 'Live on testnet', live: true,
  },
]

/** The two lanes, side by side. */
export function Lanes() {
  return (
    <ul className="mt-8 grid gap-6 p-0 list-none min-[900px]:grid-cols-2">
      {LANES.map((l) => (
        <li key={l.key} className={`${CARD} flex flex-col`} style={l.key === 'wrapped' ? { background: 'linear-gradient(170deg,#FFFFFF 0%,#EEF2FE 100%)' } : undefined}>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[14px] font-semibold" style={{ color: '#1F3BE0' }}>{l.tag}</span>
            <span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${l.live ? 'bg-[#E3F4EA] text-[#0F7A43]' : 'bg-[#E6ECFF] text-peri-deep'}`}>{l.status}</span>
          </div>
          <h3 className="mt-4 text-[clamp(26px,2.6vw,34px)] leading-[1.08]">{l.title}</h3>
          <p className="mt-3 text-[16.5px] leading-[1.55]" style={INK2}>{l.lede}</p>
          <ul className="mt-5 grid gap-3 p-0 list-none text-[15.5px]" style={INK2}>
            {l.points.map((p) => <li key={p} className="flex gap-3"><span className="mt-2 w-2 h-2 rounded-full shrink-0" style={{ background: l.key === 'wrapped' ? '#2746FF' : '#FF8F6B' }} />{p}</li>)}
          </ul>
        </li>
      ))}
    </ul>
  )
}

const WRAP_STEPS: { n: string; t: string; d: string }[] = [
  { n: '1', t: 'The issuer’s token', d: 'The issuer tokenizes the asset with its own holder rules, for example an ERC-3643 token for a land note.' },
  { n: '2', t: 'Wrapped one for one', d: 'An approved minter, usually the issuer or its distributor, puts tokens into the wrapper and receives the same number of wrapped tokens. Each new minter waits 48 hours before it can mint.' },
  { n: '3', t: 'Traded by anyone', d: 'The wrapped token moves freely. Anyone can buy it, hold it or add it to the market. A pause or freeze on the issuer’s token does not stop wrapped tokens changing hands.' },
  { n: '4', t: 'Redeemed for the asset', d: 'Hand wrapped tokens back to get the issuer’s token, sent to an address the issuer’s rules allow. Redemption is either immediate or queued, depending on the asset.' },
]

/** How wrapping works: four steps, then backing and the two redemption modes. */
export function Wrapping() {
  return (
    <section id="wrapping" className={SECTION}>
      <h2 className={H2}>How wrapping opens up a real asset</h2>
      <p className={LEDE} style={INK2}>
        Real-asset tokens usually come with holder rules that stop them trading freely. The wrapper holds the issuer’s token and issues a wrapped
        token against it, one for one. The issuer’s rules apply when tokens go in and come out. In between, the wrapped token trades openly.
      </p>
      <ol className="mt-10 grid gap-4 p-0 list-none min-[760px]:grid-cols-2 min-[1080px]:grid-cols-4">
        {WRAP_STEPS.map((s, i) => (
          <li key={s.n} className="relative mw-raise rounded-[22px] p-6" style={i === 2 ? { background: '#E9EEFD', boxShadow: 'inset 0 0 0 1.5px #C9D7FF' } : undefined}>
            <span className="w-9 h-9 rounded-full grid place-items-center text-[15px] font-semibold" style={i === 2 ? { background: '#2746FF', color: '#fff' } : { background: '#E6ECFF', color: '#1F3BE0' }}>{s.n}</span>
            <h3 className="mt-4 text-[21px] leading-[1.15]">{s.t}</h3>
            <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>{s.d}</p>
          </li>
        ))}
      </ol>

      <div className="mt-6 grid gap-6 min-[900px]:grid-cols-3">
        <div className={CARD}>
          <h3 className="text-[22px]">Fully backed</h3>
          <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>
            The wrapper only mints against tokens it actually receives, and checks the exact amount arrived. Each wrapped token redeems for one
            of the issuer’s tokens. If backing ever fell short, every holder would be paid in proportion, not first come, first served.
          </p>
        </div>
        <div className={CARD}>
          <h3 className="text-[22px]">Immediate or queued redemption</h3>
          <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>
            <b className="font-semibold text-ink">Immediate:</b> redeem and receive the issuer’s token in the same transaction.{' '}
            <b className="font-semibold text-ink">Queued:</b> for assets that settle off-chain. You request, the issuer fulfils at the live rate
            from tokens already in the wrapper, then you claim. You can cancel a request that hasn’t been fulfilled.
          </p>
        </div>
        <div className={CARD}>
          <h3 className="text-[22px]">What the issuer controls</h3>
          <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>
            Who may mint, and who may receive the issuer’s token on the way out. The issuer can freeze a specific wrapped-token address only if
            that switch was turned on when the wrapper was created. Wrapping doesn’t change the legal rules that apply to the asset.
          </p>
        </div>
      </div>
    </section>
  )
}

const OPEN_STEPS: { t: string; d: string }[] = [
  { t: 'The team commits', d: 'The team puts in its tokens and names the starting price. At that price, the tokens set the cap on how many dollars the sale can match.' },
  { t: 'The window opens', d: 'Anyone commits USDC until the deadline, up to a per-wallet limit. Commitments can go past the cap. Reaching the cap does not close the window early, so everyone gets the full time.' },
  { t: 'Every backer is filled pro rata', d: 'After the deadline, anyone can close the sale. If more than the cap came in, everyone is filled by the same fraction, and the unfilled part comes back as a USDC refund. Below the minimum, everyone gets a full refund.' },
  { t: 'The market opens', d: 'Matched dollars and the matching team tokens go into the market at the named price. Unused team tokens go back to the team. Shares split by value, about half team and half community.' },
  { t: 'The team is locked for 90 days', d: 'The team’s shares stay in the sale contract for at least 90 days, and nobody can release them early. All trading fees during the lock go to the community.' },
  { t: 'The engine keeps the market liquid', d: 'After the lock, fees go to every share, the team’s included. Backers can take their share out in kind at any time, during the lock or after it.' },
]

/** Filling the sale: the opening timeline and a pro-rata worked example. */
export function Opening() {
  return (
    <section id="opening" className={SECTION}>
      <h2 className={H2}>Filling the sale</h2>
      <p className={LEDE} style={INK2}>
        A new asset has no market yet, so it opens with a sale. The team brings the asset, backers bring the dollars, and each backer gets the same
        fair share when more money arrives than the sale can take.
      </p>
      <div className="mt-10 grid gap-8 items-start min-[980px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ol className="m-0 p-0 list-none">
          {OPEN_STEPS.map((s, i) => (
            <li key={s.t} className="relative pl-12 pb-7 last:pb-0">
              {i < OPEN_STEPS.length - 1 && <span className="absolute left-[15px] top-9 bottom-0 w-[2px]" style={{ background: '#D6DFFB' }} />}
              <span className="absolute left-0 top-0 w-8 h-8 rounded-full grid place-items-center text-[14px] font-semibold" style={i === 4 ? { background: '#FF8F6B', color: '#fff' } : { background: '#2746FF', color: '#fff' }}>{i + 1}</span>
              <h3 className="text-[21px] leading-[1.2]">{s.t}</h3>
              <p className="mt-1.5 text-[15.5px] leading-[1.55]" style={INK2}>{s.d}</p>
            </li>
          ))}
        </ol>
        <div className="grid gap-6 min-[980px]:sticky min-[980px]:top-24">
          <ProRata />
          <div className={CARD}>
            <h3 className="text-[22px]">Why the community earns during the lock</h3>
            <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>
              The team’s share of trading fees goes to the original backers for the whole lock. If every original backer leaves, that portion stays in
              the sale contract. It is never paid to the team or anyone else.
            </p>
          </div>
          <p className="text-[14px] leading-[1.55]" style={INK3}>
            The sale contract is built and tested on test networks for plain tokens. Using it for wrapped real assets is the next stage.
          </p>
        </div>
      </div>
    </section>
  )
}

const money0 = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

/** Worked pro-rata example (mirrors close(): filled = floor(committed × cap / total), refund = committed − filled). */
export function ProRata() {
  const cap = 100_000, yours = 10_000
  const [total, setTotal] = useState(150_000)
  const ratio = total > cap ? cap / total : 1
  const filled = Math.floor(yours * ratio), refund = yours - filled
  return (
    <div className={CARD}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[22px]">Worked example</h3>
        <span className="text-[14px]" style={INK3}>Cap {money0(cap)}</span>
      </div>
      <label className="mt-5 block">
        <span className="flex justify-between text-[15px]" style={INK2}><span>Total committed by everyone</span><b className="font-semibold text-ink">{money0(total)}</b></span>
        <input type="range" min={40_000} max={400_000} step={10_000} value={total} onChange={(e) => setTotal(Number(e.target.value))}
          className="mt-3 w-full accent-[#2746FF]" aria-label="Total committed by everyone" />
      </label>
      <p className="mt-4 text-[15px]" style={INK2}>You commit {money0(yours)}. {total > cap ? <>The sale is {(total / cap).toFixed(1)}× oversubscribed, so everyone is filled {Math.round(ratio * 100)}%.</> : <>The sale is under its cap, so everyone is filled in full.</>}</p>
      <div className="mt-4 flex h-[14px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }} role="img" aria-label={`Filled ${money0(filled)}, refunded ${money0(refund)}`}>
        <div style={{ width: `${(filled / yours) * 100}%`, background: '#2746FF' }} />
        <div style={{ width: `${(refund / yours) * 100}%`, background: '#FF8F6B' }} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-4">
        <div><dt className="text-[13.5px]" style={INK3}>Goes into the market</dt><dd className="font-display text-[26px] leading-none mt-1">{money0(filled)}</dd></div>
        <div><dt className="text-[13.5px]" style={INK3}>Refunded to you</dt><dd className="font-display text-[26px] leading-none mt-1">{money0(refund)}</dd></div>
      </dl>
      <p className="mt-4 text-[13px]" style={INK3}>Illustrative numbers. Fills round down; any rounding remainder is refunded to the backer it came from.</p>
    </div>
  )
}

const RULES: { t: string; d: string }[] = [
  { t: 'The price stays near the appraisal', d: 'Each wrapped market trades inside a band around its appraisal or price feed. Trades near it pay a lower fee. A trade that would push the price past the outer band is refused, unless it moves the price back toward the appraisal.' },
  { t: 'Appraisals are signed, dated and capped', d: 'A registered appraiser signs each appraisal, or an outside feed supplies it. Every update moves the price only a limited step, and total movement in any 24 hours is capped.' },
  { t: 'No overnight rule changes', d: 'Changing the price source, the appraiser or the band settings waits 48 hours once the market is live, in public.' },
  { t: 'You can always get out', d: 'Taking your full share of a market out, in kind, needs no appraisal and can’t be paused. You receive the asset and the dollars your share stands for.' },
]

/** The rules every market enforces on-chain. */
export function Rules() {
  return (
    <section id="rules" className={SECTION}>
      <h2 className={H2}>Rules the contracts enforce</h2>
      <p className={LEDE} style={INK2}>These run on the network on every trade. Neither the issuer nor Mintware can switch them off on the spot.</p>
      <ul className="mt-8 grid gap-4 p-0 list-none min-[760px]:grid-cols-2">
        {RULES.map((r) => (
          <li key={r.t} className={CARD}>
            <h3 className="text-[22px]">{r.t}</h3>
            <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>{r.d}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Honest status and the live contracts, kept small. */
export function StatusAndContracts() {
  return (
    <section id="status" className={SECTION}>
      <div className="grid gap-6 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div>
          <h2 className="text-[clamp(26px,2.6vw,34px)]">Before real value</h2>
          <p className="mt-3 text-[15.5px] leading-[1.55]" style={INK2}>
            Everything here runs on test networks with valueless test tokens. Before any real asset: an external audit of the contracts, review of
            each asset’s holder rules, the issuer’s production token, and a production deployment.
          </p>
        </div>
        <ul aria-label="Live contracts on Base Sepolia" className="grid gap-3 p-0 list-none sm:grid-cols-2">
          {RWA_STACK_CONTRACTS.map((c) => (
            <li key={c.name}>
              <a href={`${c.explorer}/address/${c.address}`} target="_blank" rel="noopener noreferrer" className="mw-raise-sm block rounded-[18px] p-4 no-underline text-ink">
                <span className="text-[14px] font-semibold">{c.name} ↗</span>
                <span className="mt-1 block break-all font-geist-mono text-[11.5px]" style={INK3}>{c.address}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
