'use client'

// /app/rwas/[unit] — one asset's page, built from one live read of its market (useRwaUnit). One page with tabs
// (Overview · Trading · Record), never several pages about the same asset. Sections follow proven patterns (Mobbin):
//   • the property header follows Zillow's listing: a big image, the price large, key numbers, then fact chips;
//   • the price band follows Uniswap's price-range screen: a shaded band with the lowest/highest price boxes under it;
//   • what the market can take follows usage meters (Unify): label, bar, figure on the right;
//   • opening follows a setup guide (Copilot): "x of 5 done", the step list, the current step explained beside it;
//   • the issuer's checks are rows with status pills (7shifts).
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


/** One asset's page: the listing header, then tabs (Zillow listing pattern: one page, tabs, never three pages). */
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
      {/* THE PROPERTY — Zillow listing pattern */}
      <section className={`${WRAP} pt-[clamp(20px,2.5vw,32px)]`}>
        <Link href="/app/rwas" className="text-[14.5px] font-semibold no-underline" style={INK3}>← Real-world assets</Link>
        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>Property</span>
          <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Example</span>
          {unit && unit.source !== 'undeployed' && <LiveDot block={unit.block} failed={failed} label={base.chainName} />}
        </div>
        <div className="mt-5 grid gap-8 items-start min-[980px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Parcel />
          <div>
            <h1 className="text-[clamp(40px,4.6vw,64px)] leading-[1] text-balance">{base.name}</h1>
            <p className="mt-2 text-[16px]" style={INK3}>Fictional land parcel · {base.symbol} · {base.chainName} test network</p>
            {d ? <>
              <div className="mt-6 font-display text-[clamp(40px,4.4vw,56px)] leading-none">{money(d.appraisal)}<span className="text-[20px] ml-2" style={INK3}>per unit</span></div>
              <p className="mt-2 text-[15px]" style={INK2}>Appraised value{snap}</p>
              <dl className="mt-6 grid grid-cols-3 gap-4 pt-5" style={{ borderTop: '1px solid #E0E6F6' }}>
                <KeyNum v={money(d.price)} k={`Market price${snap}`} />
                <KeyNum v={units(d.assetUnits)} k="Units in the market" />
                <KeyNum v={money(d.assetValue + d.dollars)} k="Market size" />
              </dl>
            </> : <div className="mt-6"><ReadState unit={unit} failed={failed} /></div>}
            {status && <span className={`mt-6 inline-flex rounded-full px-3.5 py-1.5 text-[14px] font-semibold ${STATUS_CLS[status.tone]}`}>{status.t}</span>}
            {h && (
              <ul className="mt-6 grid grid-cols-2 gap-2 p-0 list-none">
                <Chip icon="M4 17V8l6-4 6 4v9zM8 17v-5h4v5">Land parcel</Chip>
                <Chip icon="M10 3a7 7 0 100 14 7 7 0 000-14zM10 6v4l3 2">Appraised {shortDate(h.observedAt)}</Chip>
                <Chip icon="M4 7h11l-3-3M16 13H5l3 3">Trading fee {h.coreFeePips / 10000}%</Chip>
                <Chip icon="M10 3l6 2.5V10c0 4-2.5 6-6 7.5C6.5 16 4 14 4 10V5.5z">Approved traders only</Chip>
              </ul>
            )}
          </div>
        </div>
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
        {/* PRICE BAND — Uniswap price-range pattern */}
        <section className={SECTION_FIRST}>
          <h2 className={H2}>The price stays near the appraisal</h2>
          <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
            Inside the tight band a trade pays {h.coreFeePips / 10000}%; further out it pays {h.specFeePips / 10000}%. A trade that would push the
            price past the outer band is refused, unless it moves the price back toward the appraisal.
          </p>
          <Rails d={d} />
        </section>

        {/* WHAT THE MARKET CAN TAKE — usage-meter pattern */}
        <section className={SECTION}>
          <h2 className={H2}>What a trade could do today</h2>
          <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>A market can only pay out what it holds. This one holds plenty of property and very few dollars.</p>
          <div className={`mt-8 ${CARD} !p-0 overflow-hidden`}>
            <Meter title="Buying units" body="What the market can hand to a buyer" value={d.assetValue} max={d.assetValue + d.dollars} figure={`${units(d.assetUnits)} units · ${money(d.assetValue)}${snap}`} tone="#2746FF" />
            <Meter title="Selling units" body={d.dollars < 1 ? 'Too few dollars to pay a seller yet' : 'What the market can pay a seller'} value={d.dollars} max={d.assetValue + d.dollars} figure={`${money(d.dollars)}${snap}`} tone="#FF8F6B" divider />
          </div>
        </section>

        {/* OPENING — setup-guide pattern */}
        <section className={SECTION}>
          <h2 className={H2}>Where this market is in opening</h2>
          <Opening unit={unit} d={d} />
        </section>

        {/* RULES — appraisal clock + status-pill rows */}
        <section className={`${SECTION} grid gap-6 items-stretch min-[900px]:grid-cols-2`}>
          <div className={CARD}>
            <h3 className="text-[26px]">The appraisal</h3>
            <p className="mt-2 text-[15px]" style={INK2}>Set by the issuer, dated, and only allowed to change in small steps.</p>
            <AppraisalClock observedAt={h.observedAt} validUntil={d.validUntil} now={now} />
          </div>
          <div className={CARD}>
            <h3 className="text-[26px]">The issuer’s checks{snap}</h3>
            <p className="mt-2 text-[15px]" style={INK2}>Every trader needs the issuer’s permission. Shares in the market are non-transferable.</p>
            <ul className="mt-4 p-0 list-none">
              <Row label="The market may hold the property token" ok={h.permissions.engineWrapper} yes="Allowed" no="Not allowed" />
              <Row label="The market may add liquidity" ok={h.permissions.engineLiquidity} yes="Allowed" no="Not allowed" />
              <Row label="Trading" ok={h.permissions.swappingEnabled} yes="On" no="Off" />
              <Row label="Emergency pause" ok={!h.paused} yes="Off" no="On" />
            </ul>
          </div>
        </section>

        {/* WHERE THE MONEY IS */}
        <section className={SECTION}>
          <h2 className={H2}>Where the money is</h2>
          <Holdings d={d} symbol={base.symbol} />
        </section>
      </>}

      {tab === 'trading' && unit?.engine && h && <TradingTab unit={unit} connected={!!address} snap={snap} symbol={base.symbol} />}

      {tab === 'record' && <RecordTab slug={base.slug} />}

      <section className={`${WRAP} pt-[clamp(48px,6vw,80px)]`}>
        <div className="rounded-[24px] p-7 max-sm:p-5 flex flex-wrap items-center justify-between gap-4" style={{ background: '#E9EEFD' }}>
          <div><h3 className="text-[24px]">New to real-world asset markets?</h3><p className="mt-1 text-[15px]" style={INK2}>What these tokens are, why they rarely trade, and what Mintware adds.</p></div>
          <Link href="/app/rwas/how" className="ew-btn">How RWA markets work</Link>
        </div>
        <Disclosure chainName={base.chainName} symbol={base.symbol} />
      </section>
    </div>
  )
}

/** Trading tab: who may trade or add liquidity, read live per wallet, and how money comes back out. */
function TradingTab({ unit, connected, snap, symbol }: { unit: RwaUnitLive; connected: boolean; snap: string; symbol: string }) {
  const p = unit.hook!.permissions, e = unit.engine!, d = derive(unit)
  return <>
    <section className={SECTION_FIRST}>
      <h2 className={H2}>Who can trade</h2>
      <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
        The issuer approves every trader and every liquidity provider. The checks run on the network on every trade, not in this app.
      </p>
      <div className="mt-8 grid gap-6 items-stretch min-[900px]:grid-cols-2">
        <div className={CARD}>
          <h3 className="text-[26px]">Your wallet{snap}</h3>
          {connected ? (
            <ul className="mt-4 p-0 list-none">
              <Row label="Your trading permission" ok={p.accountSwap} yes="Allowed" no="Not allowed" />
              <Row label="Your liquidity permission" ok={p.accountLiquidity} yes="Allowed" no="Not allowed" />
            </ul>
          ) : <p className="mt-2 text-[15px]" style={INK2}>Connect a wallet to read your permissions and shares.</p>}
          <p className="mt-5 text-[14.5px] leading-[1.55]" style={INK3}>Approval comes from the issuer. On this test network the issuer is a test fixture.</p>
        </div>
        <div className={CARD}>
          <h3 className="text-[26px]">How a trade works</h3>
          <ol className="mt-4 grid gap-3 p-0 list-none text-[15.5px]" style={INK2}>
            {['You swap through Uniswap’s permissioned router.', 'The hook checks your approval, a fresh appraisal and the price band.', `The ${symbol} token checks you can receive it.`].map((t, i) => (
              <li key={t} className="flex gap-3"><span className="w-6 h-6 rounded-full grid place-items-center shrink-0 text-[12px] font-semibold" style={{ background: '#E6ECFF', color: '#1F3BE0' }}>{i + 1}</span>{t}</li>
            ))}
          </ol>
        </div>
      </div>
    </section>
    <section className={SECTION}>
      <h2 className={H2}>Adding liquidity and taking it out</h2>
      <p className="mt-4 max-w-[40em] text-[18px] leading-[1.5]" style={INK2}>
        Approved holders put in property units and dollars, and get shares in the whole market. Shares are non-transferable. Full in-kind exits need no appraisal: you get your share of the property units and dollars back.
      </p>
      {d && <Holdings d={d} symbol={symbol} />}
      <dl className="mt-6 grid gap-4 grid-cols-2 min-[760px]:grid-cols-3">
        <Fact k="Market value" v={e.nav == null ? 'Unavailable — appraisal may be stale' : money(Number(e.nav) / 1e6)} />
        <Fact k="Shares issued" v={`${units(Number(e.supply) / 1e18)} · one non-transferable share class`} />
        <Fact k="Your shares" v={e.shares == null ? (connected ? 'Unavailable' : 'Connect a wallet to see') : units(Number(e.shares) / 1e18)} />
      </dl>
      <p className="mt-4 text-[14.5px] leading-[1.55]" style={INK3}>Incomplete delivery needs a valid grace-period mark and keeps shares for the value not delivered. The issuer’s transfer rules still apply.</p>
    </section>
  </>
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

function Chip({ icon, children }: { icon: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-[14.5px]" style={{ background: '#EEF2FE' }}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="#1F3BE0" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
      {children}
    </li>
  )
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

function Opening({ unit, d }: { unit: RwaUnitLive; d: Derived }) {
  const e = unit.engine!, h = unit.hook!
  const balanced = d.dollars >= d.assetValue * 0.25
  const need = Math.max(0, d.assetValue - d.dollars)
  const steps: { t: string; done: boolean; detail: string }[] = [
    { t: 'Market set up', done: e.activated, detail: 'The engine and its pool are live on the test network.' },
    { t: 'Issuer approved the market', done: h.permissions.engineWrapper && h.permissions.engineLiquidity, detail: 'The issuer lets the market hold its token and add liquidity. Without both, the market can’t take in new money.' },
    { t: 'Property units in', done: d.assetUnits > 0, detail: 'The first property units go into the market, so there is something for buyers.' },
    { t: 'Dollars in', done: balanced, detail: `The market needs dollars before it can pay anyone selling. About ${money(need)} would match the property side. This is where an issuer’s team and its holders can put dollars in together, and both earn from the trading that follows.` },
    { t: 'Trading opens', done: h.permissions.swappingEnabled && !h.paused, detail: 'The issuer switches trading on, and approved traders can buy and sell.' },
  ]
  const done = steps.filter((s) => s.done).length
  const current = steps.findIndex((s) => !s.done)
  const focus = steps[current] ?? steps[steps.length - 1]
  return (
    <div className={`mt-8 ${CARD} !p-0 overflow-hidden`}>
      <div className="px-7 pt-6 pb-5 max-sm:px-5 flex items-center justify-between gap-4" style={{ borderBottom: '1px solid #E0E6F6' }}>
        <b className="text-[17px] font-semibold">{done} of {steps.length} done</b>
        <div className="flex-1 max-w-[320px] h-[8px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }}><div className="h-full rounded-full" style={{ width: `${(done / steps.length) * 100}%`, background: '#2746FF' }} /></div>
      </div>
      <div className="grid min-[860px]:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <ol className="m-0 p-4 list-none" style={{ borderRight: '1px solid #E0E6F6' }}>
          {steps.map((s, i) => (
            <li key={s.t} className="flex items-center gap-3 rounded-[12px] px-3 py-3 text-[15.5px]" style={i === current ? { background: '#EEF2FE', fontWeight: 600 } : undefined}>
              <span className="w-6 h-6 rounded-full grid place-items-center shrink-0 text-[12px] font-semibold" style={s.done ? { background: '#2746FF', color: '#fff' } : i === current ? { boxShadow: 'inset 0 0 0 2px #2746FF', color: '#1F3BE0' } : { boxShadow: 'inset 0 0 0 1.5px #C9D2EE', color: 'var(--mw-ink-3)' }}>{s.done ? '✓' : i + 1}</span>
              <span style={s.done ? { color: 'var(--mw-ink-3)', textDecoration: 'line-through' } : undefined}>{s.t}</span>
            </li>
          ))}
        </ol>
        <div className="p-7 max-sm:p-5">
          {current >= 0 && <span className="rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Next step</span>}
          <h3 className="mt-3 text-[28px] leading-[1.1]">{current >= 0 ? focus.t : 'Open for approved traders'}</h3>
          <p className="mt-3 text-[16.5px] leading-[1.55] max-w-[38em]" style={INK2}>{current >= 0 ? focus.detail : 'Every opening step is done.'}</p>
          {current >= 0 && focus.t === 'Dollars in' && (
            <div className="mt-6 max-w-[460px]">
              <div className="flex justify-between text-[14px]" style={INK3}><span>Dollars {money(d.dollars)}</span><span>Property {money(d.assetValue)}</span></div>
              <div className="mt-2 flex h-[12px] rounded-full overflow-hidden" style={{ background: 'var(--mw-well)' }}>
                <div style={{ width: `${Math.max(1, (d.dollars / (d.dollars + d.assetValue)) * 100)}%`, background: '#FF8F6B' }} />
                <div className="flex-1" style={{ background: '#2746FF' }} />
              </div>
            </div>
          )}
        </div>
      </div>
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
