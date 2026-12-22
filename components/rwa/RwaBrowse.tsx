'use client'

// /app/rwas — the real-world-asset section in one page: the two lanes (open stock pools, wrapped real assets), the
// markets, then how wrapping works, how an opening sale fills and the rules every market enforces. The old
// /app/rwas/how explainer was folded in here; next.config.mjs redirects it to #wrapping.

import Link from 'next/link'
import { RWA_UNITS, type RwaUnitDefinition } from '@/lib/rwa/units'
import { useRwaUnit, rwaStatus, STATUS_CLS } from './useRwaUnit'
import { Disclosure } from './RwaVisuals'
import { Parcel, derive, money, units } from './RwaAsset'
import { Lanes, Opening, Rules, StatusAndContracts, Wrapping } from './RwaExplainer'

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5 max-[640px]:px-3'
const INK2 = { color: 'var(--mw-ink-2)' }
const INK3 = { color: 'var(--mw-ink-3)' }

export function RwaBrowse({ wrapper }: { wrapper?: 'pending' | 'live' | null }) {
  return (
    <div className="text-ink">
      <section className={`${WRAP} pt-[clamp(28px,4vw,56px)]`}>
        <h1 className="text-[clamp(44px,5.4vw,76px)] leading-[.98] text-balance max-w-[16ch]">Real assets, with a market you can trade</h1>
        <p className="mt-5 max-w-[38em] text-[clamp(18px,1.6vw,20px)] leading-[1.5]" style={INK2}>
          Turning an asset into a token is the easy part. Mintware gives each one a market. Tokenized stocks trade openly, around the clock. Land, notes
          and other real assets are wrapped first, so anyone can hold and trade them while every wrapped token stays backed one for one.
        </p>
        <nav aria-label="On this page" className="mt-7 flex flex-wrap gap-2.5">
          {[['#markets', 'Markets'], ['#wrapping', 'How wrapping works'], ['#opening', 'Filling the sale'], ['#rules', 'Rules']].map(([href, t]) => (
            <a key={href} href={href} className="rounded-full px-4 py-2 text-[14.5px] font-semibold no-underline" style={{ background: '#EEF2FE', color: '#1F3BE0' }}>{t}</a>
          ))}
        </nav>
      </section>

      <section id="lanes" className={`${WRAP} pt-[clamp(40px,5vw,64px)]`}>
        <h2 className="text-[clamp(26px,2.6vw,34px)]">Two ways an asset trades</h2>
        <Lanes />
      </section>

      <section id="markets" className={`${WRAP} pt-[clamp(56px,7vw,96px)]`}>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-[clamp(26px,2.6vw,34px)]">Markets</h2>
          <span className="text-[15px]" style={INK3}>Test networks only</span>
        </div>
        <ul className="mt-6 grid gap-6 p-0 list-none min-[700px]:grid-cols-2 min-[1040px]:grid-cols-3">
          {RWA_UNITS.map((u) => <AssetCard key={u.slug} u={u} />)}
          {wrapper && <WrapperCard pending={wrapper === 'pending'} />}
          <li className="mw-raise h-full min-h-[320px] rounded-[24px] p-7 flex flex-col">
            <span className="self-start rounded-full px-3 py-1 text-[13px] font-semibold bg-[#E6ECFF] text-peri-deep">Being built</span>
            <h3 className="mt-5 text-[24px]">Stock markets</h3>
            <p className="mt-2 text-[15.5px]" style={INK2}>Open pools for tokenized stocks, unwrapped and tradeable by anyone, with fees that follow market sessions.</p>
            <p className="mt-auto pt-6 text-[14px]" style={INK3}>Stock tokens already trade on Robinhood Chain today.</p>
          </li>
          <li>
            <Link href="/issuers" className="h-full min-h-[320px] rounded-[24px] p-7 flex flex-col justify-end no-underline text-ink" style={{ background: '#E9EEFD', boxShadow: 'inset 0 0 0 1.5px #C9D7FF' }}>
              <span className="w-12 h-12 rounded-full grid place-items-center bg-white text-[26px]" style={{ color: '#2746FF' }} aria-hidden="true">+</span>
              <h3 className="mt-5 text-[24px]">Have an asset?</h3>
              <p className="mt-2 text-[15.5px]" style={INK2}>Wrap your token, set how it is priced, and give it a market of its own.</p>
              <span className="mt-4 font-semibold text-[15.5px]" style={{ color: '#1F3BE0' }}>Bring an asset</span>
            </Link>
          </li>
        </ul>
      </section>

      <Wrapping />
      <Opening />
      <Rules />
      <StatusAndContracts />

      <section className={`${WRAP} pt-8`}>
        <Disclosure chainName={RWA_UNITS[0].chainName} symbol={RWA_UNITS[0].symbol} />
      </section>
    </div>
  )
}

/** One asset as a listing card (Zillow result card): picture, appraisal large, one facts line, status. */
function AssetCard({ u }: { u: RwaUnitDefinition }) {
  const { unit } = useRwaUnit(u.slug)
  const d = unit ? derive(unit) : null
  const status = rwaStatus(unit)
  return (
    <li>
      <Link href={`/app/rwas/${u.slug}`} className="mw-raise mw-lift block h-full rounded-[24px] overflow-hidden no-underline text-ink">
        <div className="relative">
          <Parcel caption={false} />
          <span className="absolute top-3 left-3 rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Example</span>
        </div>
        <div className="p-6">
          <div className="font-display text-[30px] leading-none">{d ? money(d.appraisal) : '—'}<span className="text-[15px] ml-1.5" style={INK3}>per unit</span></div>
          <p className="mt-2 text-[15px]" style={INK2}>{d ? <>Market {money(d.price)} · {units(d.assetUnits)} units</> : 'Reading the market'}</p>
          <h3 className="mt-3 text-[19px] font-semibold">{u.name}</h3>
          <p className="mt-0.5 text-[14.5px]" style={INK3}>Land parcel · {u.chainName}</p>
          {status && <span className={`mt-4 inline-flex rounded-full px-3 py-1 text-[13px] font-semibold ${STATUS_CLS[status.tone]}`}>{status.t}</span>}
        </div>
      </Link>
    </li>
  )
}

/** The issuer test wrapper, listed only while its UI flag is on. */
function WrapperCard({ pending }: { pending: boolean }) {
  return (
    <li className="mw-raise h-full rounded-[24px] p-7 flex flex-col">
      <span className="self-start rounded-[7px] px-2.5 py-1 text-[13px] font-semibold" style={{ background: 'var(--mw-coral-bg)', color: 'var(--mw-coral-ink)' }}>Test token</span>
      <h3 className="mt-5 text-[22px]">Test issuer wrapper</h3>
      <p className="mt-2 text-[15px]" style={INK2}>{pending ? 'Not deployed yet.' : 'Wrap and redeem a mock issuer token on Base Sepolia. No value.'}</p>
      <div className="mt-auto pt-6"><Link href="/app/rwas/wrap/base-test-rwa-wrapper" className="ew-btn">Wrap and redeem</Link></div>
    </li>
  )
}
