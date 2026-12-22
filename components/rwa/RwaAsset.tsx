'use client'

// /app/rwas/[unit] — one asset's page, built from one live read of its market (useRwaUnit). It leads with the price and
// the ways in and out (buy/sell, provide liquidity, take your share out), so the asset reads as a market, not a list
// of gates. Eligibility is honest but secondary. Tabs: Overview · Record (?tab=). Patterns (Mobbin):
//   • the header follows Zillow's listing: a big image, the price large, key numbers;
//   • getting in and out follows an exchange order ticket, three columns with a live state each;
//   • the price band follows Uniswap's price-range screen; depth follows usage meters (Unify).
// Prices come from pool ticks: Uniswap orders the pair by address, so which side is the dollar is known.

import Link from 'next/link'
import { useAccount } from 'wagmi'
import { RWA_QUOTE_ASSET, RWA_STACK, RWA_STACK_CONTRACTS, RWA_UNITS, ASSET_TABS, getUnit, type AssetTab } from '@/lib/rwa/units'
import { useRwaUnit, rwaStatus, STATUS_CLS, type RwaUnitLive } from './useRwaUnit'
import { LiveDot, ReadState, Disclosure, observedDate } from './RwaVisuals'

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5 max-[640px]:px-3'
const H2 = 'text-[clamp(30px,3.6vw,48px)] leading-[1.04]'
const SECTION = `${WRAP} pt-[clamp(64px,8vw,112px)]`
const SECTION_FIRST = `${WRAP} pt-[clamp(40px,5vw,64px)]`
const INK2 = { color: 'var(--mw-ink-2)' }
const INK3 = { color: 'var(--mw-ink-3)' }
const CARD = 'mw-raise rounded-[24px] p-7 max-sm:p-5'

export const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const pct = (n: number, d = 1) => `${n > 0 ? '+' : ''}${(n * 100).toFixed(d)}%`
export const units = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 })
const shortDate = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** Everything the page shows, derived once from the live read. */
export function derive(u: RwaUnitLive) {
  const e = u.engine, h = u.hook
  if (!e || !h) return null
  const quote = e.balances.find((b) => b.token.toLowerCase() === RWA_QUOTE_ASSET)
  const asset = e.balances.find((b) => b.token.toLowerCase() !== RWA_QUOTE_ASSET)
  if (!quote || !asset) return null
  const total = (b: typeof quote) => (Number(b.engine) + Number(b.idle)) / 10 ** b.decimals
  const quoteIs0 = RWA_QUOTE_ASSET < asset.token.toLowerCase()
  const scale = 10 ** (asset.decimals - quote.decimals)
  const priceAt = (tick: number) => (quoteIs0 ? scale / 1.0001 ** tick : 1.0001 ** tick * scale)
  const appraisal = Number(h.priceWad) / 1e18
  const rel = (tick: number) => priceAt(tick) / priceAt(h.appraisalTick) - 1
  const dollars = total(quote), assetUnits = total(asset), assetValue = assetUnits * appraisal
  const price = priceAt(h.spotTick)
  return {
    appraisal, price, gap: price / appraisal - 1, dollars, assetUnits, assetValue,
    // Tick bands are symmetric in ticks, not in price, so each edge is computed on its own side.
    coreLo: Math.min(rel(h.appraisalTick + h.coreBandTicks), rel(h.appraisalTick - h.coreBandTicks)),
    coreHi: Math.max(rel(h.appraisalTick + h.coreBandTicks), rel(h.appraisalTick - h.coreBandTicks)),
    outerLo: Math.min(rel(h.appraisalTick + h.specBandTicks), rel(h.appraisalTick - h.specBandTicks)),
    outerHi: Math.max(rel(h.appraisalTick + h.specBandTicks), rel(h.appraisalTick - h.specBandTicks)),
    validUntil: h.observedAt + h.maxAgeSecs,
  }
}
type Derived = NonNullable<ReturnType<typeof derive>>


/** One asset's page: the listing header and the ways in and out first, then Overview · Record tabs. */
export function RwaAsset({ slug, tab = 'overview' }: { slug: string; tab?: AssetTab }) {
  const base = getUnit(slug) ?? RWA_UNITS[0]
  const { address } = useAccount()
  const { unit, failed, now } = useRwaUnit(base.slug, 12_000, address)
  const status = rwaStatus(unit)
  const d = unit ? derive(unit) : null
  const h = unit?.hook ?? null
  const snap = unit?.source === 'cached' ? ' at snapshot' : ''

  return (
    <div className="text-ink">
      {/* THE ASSET — Zillow listing pattern */}
      <section className={`${WRAP} pt-[clamp(20px,2.5vw,32px)]`}>
        <Link href="/app/rwas" className="text-[14.5px] font-semibold no-underline" style={INK3}>← Real-world assets</Link>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>Land parcel</span>
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Example</span>
          {unit && unit.source !== 'undeployed' && <LiveDot block={unit.block} failed={failed} label={base.chainName} />}
        </div>
        <div className="mt-5 grid gap-8 items-start min-[980px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <Parcel />
          <div>
            <h1 className="text-[clamp(40px,4.6vw,64px)] leading-[1] text-balance">{base.name}</h1>
            <p className="mt-2 text-[16px]" style={INK3}>Fictional land parcel · {base.symbol} · {base.chainName} test network</p>
            {d ? <>
              <div className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-display text-[clamp(40px,4.4vw,56px)] leading-none">{money(d.price)}</span>
                <span className="text-[17px]" style={INK3}>market price per unit{snap}</span>
              </div>
              <p className="mt-2 text-[15.5px]" style={INK2}>{pct(d.gap, 2)} from the appraisal of {money(d.appraisal)}{h ? `, dated ${shortDate(h.observedAt)}` : ''}</p>
              <dl className="mt-6 grid grid-cols-3 gap-4 pt-5" style={{ borderTop: '1px solid #E0E6F6' }}>
                <KeyNum v={money(d.assetValue + d.dollars)} k={`Market size${snap}`} />
                <KeyNum v={units(d.assetUnits)} k="Units in the market" />
                <KeyNum v={h ? `${h.coreFeePips / 10000}%` : '—'} k="Fee near the appraisal" />
              </dl>
            </> : <div className="mt-6"><ReadState unit={unit} failed={failed} /></div>}
            {status && <span className={`mt-6 inline-flex rounded-full px-3.5 py-1.5 text-[14px] font-semibold ${STATUS_CLS[status.tone]}`}>{status.t}</span>}
          </div>
        </div>
        {h && unit && <InOut unit={unit} symbol={base.symbol} />}
      </section>

      {/* TABS */}
      <nav aria-label="Asset sections" className={`${WRAP} mt-[clamp(40px,5vw,64px)]`}>
        <div className="flex gap-1 overflow-x-auto" style={{ borderBottom: '1px solid #E0E6F6' }}>
          {ASSET_TABS.map(([key, label]) => (
            <Link key={key} href={key === 'overview' ? `/app/rwas/${base.slug}` : `/app/rwas/${base.slug}?tab=${key}`} scroll={false} aria-current={tab === key ? 'page' : undefined}
              className="px-4 py-3 text-[16px] font-semibold no-underline whitespace-nowrap -mb-px"
              style={tab === key ? { color: '#0B1440', borderBottom: '2.5px solid #2746FF' } : { color: 'var(--mw-ink-3)', borderBottom: '2.5px solid transparent' }}>{label}</Link>
          ))}
        </div>
      </nav>

      {tab === 'overview' && d && h && unit && <>
        {/* WHAT YOU HOLD */}
        <section className={SECTION_FIRST}>
          <h2 className={H2}>What a share of this market is</h2>
          <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
            Liquidity providers own the whole market together: its {base.symbol} units, its dollars and the trading fees it earns, in proportion to their
            shares. Shares in this market are non-transferable; you take your share out in kind.
          </p>
          <Holdings d={d} symbol={base.symbol} />
          <dl className="mt-6 grid gap-4 grid-cols-2 min-[760px]:grid-cols-3">
            <Fact k={`Market value${snap}`} v={unit.engine!.nav == null ? 'Unavailable — appraisal may be stale' : money(Number(unit.engine!.nav) / 1e6)} />
            <Fact k="Shares issued" v={units(Number(unit.engine!.supply) / 1e18)} />
            <Fact k="Your shares" v={unit.engine!.shares == null ? (address ? 'Unavailable' : 'Connect a wallet to see') : units(Number(unit.engine!.shares) / 1e18)} />
          </dl>
        </section>

        {/* PRICE BAND — Uniswap price-range pattern */}
        <section className={SECTION}>
          <h2 className={H2}>The price stays near the appraisal</h2>
          <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
            Inside the tight band a trade pays {h.coreFeePips / 10000}%; further out it pays {h.specFeePips / 10000}%. A trade that would push the
            price past the outer band is refused, unless it moves the price back toward the appraisal.
          </p>
          <Rails d={d} />
        </section>

        {/* DEPTH — usage-meter pattern */}
        <section className={SECTION}>
          <h2 className={H2}>How much the market can take</h2>
          <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
            A market pays out from what it holds. The {base.symbol} side is in; the dollar side fills as liquidity providers add USDC.
          </p>
          <div className={`mt-8 ${CARD} !p-0 overflow-hidden`}>
            <Meter title="For buyers" body={`${base.symbol} the market can hand over`} value={d.assetValue} max={d.assetValue + d.dollars} figure={`${units(d.assetUnits)} units · ${money(d.assetValue)}${snap}`} tone="#2746FF" />
            <Meter title="For sellers" body={d.dollars < 1 ? 'Fills as providers add USDC' : 'USDC the market can pay out'} value={d.dollars} max={d.assetValue + d.dollars} figure={`${money(d.dollars)}${snap}`} tone="#FF8F6B" divider />
          </div>
          <Progress unit={unit} d={d} />
        </section>

        {/* APPRAISAL + WHO CAN TRADE */}
        <section className={`${SECTION} grid gap-6 items-stretch min-[900px]:grid-cols-2`}>
          <div className={CARD}>
            <h3 className="text-[26px]">The appraisal</h3>
            <p className="mt-2 text-[15px]" style={INK2}>Signed and dated, and only allowed to move in small, capped steps.</p>
            <AppraisalClock observedAt={h.observedAt} validUntil={d.validUntil} now={now} />
          </div>
          <Eligibility unit={unit} connected={!!address} snap={snap} />
        </section>
      </>}

      {tab === 'record' && <RecordTab slug={base.slug} />}

      <section className={`${WRAP} pt-[clamp(48px,6vw,80px)]`}>
        <div className="rounded-[24px] p-7 max-sm:p-5 flex flex-wrap items-center justify-between gap-4" style={{ background: '#E9EEFD' }}>
          <div><h3 className="text-[24px]">How wrapping and opening sales work</h3><p className="mt-1 text-[15px]" style={INK2}>The two lanes, wrapping one for one, and how a sale fills pro rata.</p></div>
          <Link href="/app/rwas#wrapping" className="ew-btn">Read how it works</Link>
        </div>
        <Disclosure chainName={base.chainName} symbol={base.symbol} />
      </section>
    </div>
  )
}

/** The ways in and out, before anything else (exchange order-ticket pattern, informational). */
function InOut({ unit, symbol }: { unit: RwaUnitLive; symbol: string }) {
  const h = unit.hook!
  const tradingOn = h.permissions.swappingEnabled && !h.paused
  const rows: { t: string; d: string; state: string; on: boolean }[] = [
    { t: `Buy or sell ${symbol}`, d: `Swap USDC for ${symbol} units, or back, at the market price inside the band.`, state: tradingOn ? 'Open' : 'Opens when trading starts', on: tradingOn },
    { t: 'Provide liquidity', d: `Add ${symbol} and USDC in the market’s mix. You get a share of the whole market and its trading fees.`, state: h.permissions.engineLiquidity ? 'Accepting liquidity' : 'Not accepting yet', on: h.permissions.engineLiquidity },
    { t: 'Take your share out', d: 'Your full share comes back in kind, as units and dollars. No appraisal needed, and it can’t be paused.', state: 'Always open', on: true },
  ]
  return (
    <div className={`mt-10 ${CARD} !p-0 overflow-hidden`}>
      <div className="px-7 pt-6 pb-4 max-sm:px-5"><h2 className="text-[clamp(24px,2.4vw,30px)]">Getting in and out</h2></div>
      <ul className="m-0 p-0 list-none grid min-[900px]:grid-cols-3">
        {rows.map((r, i) => (
          <li key={r.t} className="px-7 py-6 max-sm:px-5 flex flex-col" style={{ borderTop: '1px solid #E0E6F6', borderLeft: i > 0 ? '1px solid #E0E6F6' : undefined }}>
            <span className={`self-start rounded-full px-3 py-1 text-[13px] font-semibold ${r.on ? 'bg-[#E3F4EA] text-[#0F7A43]' : 'bg-[#E6ECFF] text-peri-deep'}`}>{r.state}</span>
            <h3 className="mt-4 text-[21px]">{r.t}</h3>
            <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>{r.d}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Who can trade, kept honest and secondary: the market's switches and the connected wallet, explained. */
function Eligibility({ unit, connected, snap }: { unit: RwaUnitLive; connected: boolean; snap: string }) {
  const h = unit.hook!, p = h.permissions
  return (
    <div className={CARD}>
      <h3 className="text-[26px]">Who can trade{snap}</h3>
      <p className="mt-2 text-[15px] leading-[1.55]" style={INK2}>
        This test market was set up before the wrapper, on Uniswap’s permissioned pools, so it checks an issuer allowlist on each trade. Markets
        built on the wrapper trade openly.
      </p>
      <ul className="mt-4 p-0 list-none">
        {connected && <Row label="Your trading permission" ok={p.accountSwap} yes="Allowed" no="Not allowed" />}
        {connected && <Row label="Your liquidity permission" ok={p.accountLiquidity} yes="Allowed" no="Not allowed" />}
        <Row label="Trading" ok={p.swappingEnabled} yes="On" no="Not started" />
        <Row label="Emergency pause" ok={!h.paused} yes="Off" no="On" />
      </ul>
      {!connected && <p className="mt-3 text-[14.5px]" style={INK3}>Connect a wallet to read your own permissions and shares.</p>}
      <details className="mt-3 text-[14.5px]" style={INK3}>
        <summary className="cursor-pointer font-semibold" style={{ color: '#1F3BE0' }}>How a trade is checked</summary>
        <ol className="mt-3 grid gap-2 pl-5">
          <li>You swap through Uniswap’s permissioned router.</li>
          <li>The market checks the allowlist, a fresh appraisal and the price band.</li>
          <li>The property token checks you can receive it. Approval comes from the issuer; here it is a test fixture.</li>
        </ol>
      </details>
    </div>
  )
}

/** Record tab: the contracts, what each layer is, and the earlier test run. */
function RecordTab({ slug }: { slug: string }) {
  return <>
    <section className={SECTION_FIRST}>
      <h2 className={H2}>What it runs on</h2>
      <ul className="mt-8 grid gap-4 p-0 list-none min-[860px]:grid-cols-3">
        {RWA_STACK.map((l) => (
          <li key={l.label} className={CARD}>
            <span className="rounded-full px-3 py-1 text-[13px] font-semibold" style={{ background: '#E6ECFF', color: '#1F3BE0' }}>{l.status}</span>
            <h3 className="mt-4 text-[22px]">{l.label}</h3>
            {l.lines.map((t) => <p key={t} className="mt-1.5 text-[15px]" style={INK2}>{t}</p>)}
          </li>
        ))}
      </ul>
    </section>
    <section className={SECTION}>
      <h2 className={H2}>The contracts</h2>
      <ul className="mt-8 grid gap-3 p-0 list-none sm:grid-cols-2">
        {RWA_STACK_CONTRACTS.map((c) => (
          <li key={c.name}>
            <a href={`${c.explorer}/address/${c.address}`} target="_blank" rel="noopener noreferrer" className="mw-raise-sm block rounded-[18px] p-5 no-underline text-ink">
              <span className="text-[16px] font-semibold">{c.name} ↗</span>
              <span className="mt-1 block break-all font-geist-mono text-[12.5px]" style={INK3}>{c.address}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
    <section className={SECTION}>
      <Link href={`/app/rwas/proof?unit=${slug}`} className={`${CARD} flex flex-wrap items-center justify-between gap-4 no-underline text-ink`}>
        <div><h3 className="text-[24px]">The earlier test run</h3><p className="mt-1 text-[15px]" style={INK2}>Every transaction from the previous model, deploy to exit. Kept as a record; separate from this market.</p></div>
        <span className="ew-btn-2">Open the record</span>
      </Link>
    </section>
  </>
}

function Fact({ k, v }: { k: string; v: string }) {
  return <div className="rounded-[16px] px-5 py-4" style={{ background: '#fff', boxShadow: '0 0 0 1px #E3E9F8' }}><dt className="text-[13.5px]" style={INK3}>{k}</dt><dd className="mt-1 text-[17px] font-semibold">{v}</dd></div>
}

function KeyNum({ v, k }: { v: string; k: string }) {
  return <div><dd className="font-display text-[clamp(20px,2vw,26px)] leading-none">{v}</dd><dt className="mt-1.5 text-[13.5px]" style={INK3}>{k}</dt></div>
}

/** The parcel itself: an isometric plot with field rows, drawn in brand colours. */
export function Parcel({ caption = true }: { caption?: boolean }) {
  return (
    <figure className="m-0 rounded-[28px] overflow-hidden" style={{ background: 'linear-gradient(170deg,#F6F8FF 0%,#E3EAFE 100%)', boxShadow: '0 40px 80px -40px rgba(26,47,176,.5),0 0 0 1px #E3E9F8' }}>
      <svg viewBox="0 0 560 360" className="w-full h-auto block" role="img" aria-label="Illustration of the example land parcel">
        <defs>
          <linearGradient id="pf" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#D6E0FF" /><stop offset="1" stopColor="#EEF2FE" /></linearGradient>
          <linearGradient id="pr" x1="0" x2="1"><stop offset="0" stopColor="#2746FF" /><stop offset=".6" stopColor="#6AA5FF" /><stop offset="1" stopColor="#FFC9B4" /></linearGradient>
        </defs>
        <path d="M0 250 C120 220 200 300 330 262 S520 205 560 225 V360 H0Z" fill="url(#pr)" opacity=".18" />
        <path d="M280 52 490 170 280 288 70 170Z" fill="url(#pf)" />
        <path d="M70 170v22l210 118v-22Z" fill="#B8C8FF" /><path d="M490 170v22L280 310v-22Z" fill="#94ADFF" />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <path key={i} d={`M${105 + i * 24} ${190 - i * 13.4} l${168} ${94}`} stroke="#fff" strokeOpacity=".8" strokeWidth="3" strokeLinecap="round" />)}
        <path d="M280 52 490 170 280 288 70 170Z" fill="none" stroke="#2746FF" strokeWidth="2" strokeDasharray="8 7" />
        <g transform="translate(176 162)"><path d="M0 20 20 9l20 11v22L20 53 0 42Z" fill="#2746FF" /><path d="M0 20 20 31v22L0 42Z" fill="#4D68FF" /><path d="M20 31 40 20v22L20 53Z" fill="#1F3BE0" /><path d="M-3 20 20 6l23 14-23 13Z" fill="#0B1440" opacity=".85" /></g>
        <g transform="translate(352 120)"><path d="M0 0c0-16 26-16 26 0 0 14-13 28-13 28S0 14 0 0Z" fill="#FF8F6B" /><circle cx="13" cy="1" r="4.5" fill="#fff" /></g>
        {[[408, 210], [430, 198], [452, 186]].map(([x, y], i) => <g key={i} transform={`translate(${x} ${y})`}><circle r="9" fill="#2A9E8A" opacity=".18" /><circle r="5" fill="#2746FF" opacity=".55" /></g>)}
      </svg>
      {caption && <figcaption className="px-5 pb-4 text-[13px]" style={INK3}>Fictional parcel, drawn for the example</figcaption>}
    </figure>
  )
}

/** Price band: shaded outer and tight bands, the appraisal line and a dot at today’s price, with the lowest and highest
 *  price boxes underneath (Uniswap price-range pattern). */
function Rails({ d }: { d: Derived }) {
  const extent = Math.max(Math.abs(d.outerLo) * 1.3, d.outerHi * 1.3, Math.abs(d.gap) * 1.15, 0.01)
  const x = (p: number) => Math.min(97, Math.max(3, 50 + (p / extent) * 50))
  return (
    <div className="mt-10 mw-raise rounded-[28px] p-8 max-sm:p-5" role="img" aria-label={`Market price ${money(d.price)}, ${pct(d.gap, 2)} from the appraisal of ${money(d.appraisal)}. Tight band ${pct(d.coreLo, 0)} to ${pct(d.coreHi, 0)}; outer band ${pct(d.outerLo, 0)} to ${pct(d.outerHi, 0)}.`}>
      <div className="relative h-[150px] rounded-[18px] overflow-hidden" style={{ background: 'var(--mw-ground)' }}>
        <div className="absolute inset-y-0" style={{ left: `${x(d.outerLo)}%`, right: `${100 - x(d.outerHi)}%`, background: '#E3EAFE' }} />
        <div className="absolute inset-y-0" style={{ left: `${x(d.coreLo)}%`, right: `${100 - x(d.coreHi)}%`, background: '#C9D7FF' }} />
        {[d.outerLo, d.coreLo, d.coreHi, d.outerHi].map((p, i) => <div key={i} className="absolute inset-y-0 w-[2px]" style={{ left: `${x(p)}%`, background: i === 1 || i === 2 ? '#2746FF' : '#8FA8FF' }} />)}
        <div className="absolute inset-y-0 border-l-2 border-dashed" style={{ left: `${x(0)}%`, borderColor: '#0B1440' }} />
        <span className="absolute top-3 -translate-x-1/2 text-[12.5px] font-semibold rounded-[8px] px-2 py-0.5 bg-white" style={{ left: `${x(0)}%` }}>Appraisal {money(d.appraisal)}</span>
        <div className="absolute bottom-5 -translate-x-1/2 flex flex-col items-center" style={{ left: `${x(d.gap)}%` }}>
          <span className="rounded-[10px] px-2.5 py-1 text-[13px] font-semibold text-white whitespace-nowrap" style={{ background: '#0B1440' }}>Now {money(d.price)}</span>
          <span className="mt-2 w-[22px] h-[22px] rounded-full bg-white" style={{ boxShadow: '0 0 0 6px rgba(255,143,107,.35), inset 0 0 0 3px #FF8F6B' }} />
        </div>
        <span className="absolute bottom-3 text-[12px]" style={{ left: `${x(d.outerLo)}%`, transform: 'translateX(6px)', color: 'var(--mw-ink-3)' }}>Outer band</span>
        <span className="absolute bottom-3 text-[12px] max-sm:hidden" style={{ right: `${100 - x(d.outerHi)}%`, transform: 'translateX(-6px)', color: 'var(--mw-ink-3)' }}>Outer band</span>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-4 min-[760px]:grid-cols-4">
        <PriceBox k="Lowest price allowed" v={money(d.appraisal * (1 + d.outerLo))} s={`${pct(d.outerLo)} · outer band`} />
        <PriceBox k="Tight band from" v={money(d.appraisal * (1 + d.coreLo))} s={pct(d.coreLo)} />
        <PriceBox k="Tight band to" v={money(d.appraisal * (1 + d.coreHi))} s={pct(d.coreHi)} />
        <PriceBox k="Highest price allowed" v={money(d.appraisal * (1 + d.outerHi))} s={`${pct(d.outerHi)} · outer band`} />
      </div>
    </div>
  )
}
function PriceBox({ k, v, s }: { k: string; v: string; s: string }) {
  return <div className="rounded-[16px] px-4 py-3.5" style={{ background: 'var(--mw-ground)' }}><div className="text-[13.5px]" style={INK3}>{k}</div><div className="font-display text-[24px] mt-1 leading-none">{v}</div><div className="text-[13px] mt-1" style={INK3}>{s}</div></div>
}

function Meter({ title, body, value, max, figure, tone, divider }: { title: string; body: string; value: number; max: number; figure: string; tone: string; divider?: boolean }) {
  const w = max > 0 ? Math.max(value > 0 ? 1.2 : 0, (value / max) * 100) : 0
  return (
    <div className="px-7 py-6 max-sm:px-5 grid gap-x-8 gap-y-3 items-center min-[760px]:grid-cols-[minmax(0,240px)_minmax(0,1fr)_auto]" style={divider ? { borderTop: '1px solid #E0E6F6' } : undefined}>
      <div><b className="block text-[17px] font-semibold">{title}</b><span className="block text-[14px] mt-0.5" style={INK3}>{body}</span></div>
      <div className="h-[12px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }}><div className="h-full rounded-full" style={{ width: `${w}%`, background: tone }} /></div>
      <span className="font-display text-[20px] whitespace-nowrap min-[760px]:text-right">{figure}</span>
    </div>
  )
}

/** Opening progress as one compact line of steps (no checklist wall): what is done and what comes next. */
function Progress({ unit, d }: { unit: RwaUnitLive; d: Derived }) {
  const e = unit.engine!, h = unit.hook!
  const steps: { t: string; done: boolean }[] = [
    { t: 'Market set up', done: e.activated },
    { t: 'Issuer approved the market', done: h.permissions.engineWrapper && h.permissions.engineLiquidity },
    { t: 'Units in', done: d.assetUnits > 0 },
    { t: 'Dollar side in', done: d.dollars >= d.assetValue * 0.25 },
    { t: 'Trading on', done: h.permissions.swappingEnabled && !h.paused },
  ]
  const next = steps.find((s) => !s.done)
  return (
    <div className="mt-6 rounded-[20px] px-6 py-5 max-sm:px-4" style={{ background: 'var(--mw-ground)' }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="text-[16px] font-semibold">{next ? <>Opening · next: {next.t.toLowerCase()}</> : 'Open'}</b>
        <span className="text-[14px]" style={INK3}>{steps.filter((s) => s.done).length} of {steps.length} steps done</span>
      </div>
      <ol className="mt-4 m-0 p-0 list-none grid gap-2 grid-cols-5 max-[700px]:grid-cols-1">
        {steps.map((s) => (
          <li key={s.t} className="flex items-center gap-2 text-[14px] min-[701px]:flex-col min-[701px]:items-start">
            <span className="h-[6px] w-full rounded-full max-[700px]:w-6 shrink-0" style={{ background: s.done ? '#2746FF' : s === next ? '#FF8F6B' : 'var(--mw-well)' }} />
            <span style={s.done ? INK3 : undefined}>{s.t}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function AppraisalClock({ observedAt, validUntil, now }: { observedAt: number; validUntil: number; now: number }) {
  const span = Math.max(1, validUntil - observedAt), used = Math.min(1, Math.max(0, (now - observedAt) / span)), left = validUntil - now
  const daysLeft = Math.max(0, Math.round(left / 86400)), total = Math.round(span / 86400)
  return (
    <div className="mt-6">
      <div className="flex items-baseline justify-between gap-4">
        <span className="font-display text-[34px] leading-none">{left > 0 ? `${daysLeft} days` : 'Expired'}</span>
        <span className="text-[14px]" style={INK3}>{left > 0 ? `left of ${total}` : 'new trades stop until a fresh appraisal'}</span>
      </div>
      <div className="mt-3 h-[10px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }}>
        <div className="h-full rounded-full" style={{ width: `${used * 100}%`, background: left > 0 ? '#2746FF' : '#FF8F6B' }} />
      </div>
      <p className="mt-3 text-[13.5px]" style={INK3}>Set <time dateTime={new Date(observedAt * 1000).toISOString()}>{observedDate(observedAt)}</time></p>
    </div>
  )
}

function Row({ label, ok, yes, no }: { label: string; ok: boolean | null; yes: string; no: string }) {
  return (
    <li className="flex items-center justify-between gap-4 py-3.5 text-[16px]" style={{ borderTop: '1px solid #E0E6F6' }}>
      <span>{label}</span>
      <span className="rounded-full px-3 py-1 text-[13px] font-semibold shrink-0" style={ok == null ? { background: 'var(--mw-well)', color: 'var(--mw-ink-3)' } : ok ? { background: '#E6ECFF', color: '#1F3BE0' } : { background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>{ok == null ? 'Unavailable' : ok ? yes : no}</span>
    </li>
  )
}

function Holdings({ d, symbol }: { d: Derived; symbol: string }) {
  const total = d.assetValue + d.dollars, a = total > 0 ? (d.assetValue / total) * 100 : 0
  return (
    <div className={`mt-8 ${CARD}`}>
      <div className="flex h-[22px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }}>
        <div style={{ width: `${a}%`, background: '#2746FF' }} /><div style={{ width: `${Math.max(d.dollars > 0 ? 0.8 : 0, 100 - a)}%`, background: '#FF8F6B' }} />
      </div>
      <div className="mt-5 grid gap-5 min-[640px]:grid-cols-2">
        <div className="flex items-start gap-3"><span className="mt-1.5 w-3 h-3 rounded-full shrink-0" style={{ background: '#2746FF' }} /><div><b className="font-semibold text-[17px]">{units(d.assetUnits)} {symbol}</b><span className="block text-[14px]" style={INK3}>about {money(d.assetValue)} at the appraisal</span></div></div>
        <div className="flex items-start gap-3"><span className="mt-1.5 w-3 h-3 rounded-full shrink-0" style={{ background: '#FF8F6B' }} /><div><b className="font-semibold text-[17px]">{money(d.dollars)} in USDC</b><span className="block text-[14px]" style={INK3}>to pay people selling units</span></div></div>
      </div>
    </div>
  )
}
