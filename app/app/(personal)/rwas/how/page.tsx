import Link from 'next/link'
import { FlowDiagram } from '@/components/ui2/FlowDiagram'
import { RWA_STACK, RWA_STACK_CONTRACTS, RWA_STACK_DISCLOSURE } from '@/lib/rwa/units'

// /app/rwas/how — the general explainer for real-world asset markets: the basics first, then the mechanics.
// Static and light-only. The example parcel is the worked example, linked once.

const WRAP = 'max-w-[1160px] mx-auto px-8 max-[900px]:px-5'
const EY = 'text-[15px] font-medium text-ink-mid'
const H2 = 'text-ink text-[clamp(30px,3.6vw,48px)] leading-[1.04]'

const BASICS = [
  { t: 'What an RWA token is', d: 'A token that stands for a share of something real, like a parcel of land. The issuer holds the asset, decides who may own the token and publishes a dated appraisal of its value.' },
  { t: 'Why most never trade', d: 'A sale needs someone on the other side. Most asset tokens have no pool and no regular buyers, so holders are stuck until the issuer finds one.' },
  { t: 'What Mintware adds', d: 'A market for each asset: one shared pool, priced near the issuer’s appraisal, open only to traders the issuer approves. People who add to the pool share its trading fees.' },
]

const RULES: { k: string; t: string; d: string }[] = [
  { k: 'Band', t: 'Trades stay near the appraisal', d: 'Trades stay inside the outer band or narrow the gap toward the appraisal. Fees use the pre-swap band, with a lower fee in the core.' },
  { k: 'Gap-closing', t: 'Corrections still need permission', d: 'With a fresh appraisal and trading enabled, a permitted trade outside the band must narrow the gap on the same side. Crossing beyond the opposite boundary is refused.' },
  { k: 'Appraisal limits', t: 'Appraisal changes have limits', d: 'Each appraisal update is step-capped, rate-limited and bounded by a rolling 24-hour drift cap.' },
  { k: 'Timelocks', t: 'No instant changes', d: 'Rotating the appraisal keeper or changing the band config waits 48 hours once the pool is live.' },
  { k: 'In-kind exits', t: 'Full exits need no appraisal', d: 'A full in-kind exit works even after appraisal grace. Incomplete delivery needs a valid grace-period mark and preserves shares for the undelivered value. Issuer transfer restrictions still apply.' },
  { k: 'Pause', t: 'Guardian brake, exits stay open', d: 'A guardian can pause trading. Pool removal ignores the pause and permission revocation; delivery remains subject to the property token’s transfer rules.' },
]

export default function RwaHow() {
  return (
    <div className="text-ink">
      <section>
        <div className={`${WRAP} pt-10 pb-10`}>
          <Link href="/app/rwas" className="text-[14.5px] font-semibold no-underline" style={{ color: 'var(--mw-ink-3)' }}>← Real-world assets</Link>
          <h1 className="mt-6 max-w-[16ch] text-[clamp(44px,5.6vw,80px)] leading-[.98] text-balance">How real-world asset markets work</h1>
          <p className="mt-6 max-w-[38em] text-[clamp(18px,1.7vw,21px)] leading-[1.5]" style={{ color: 'var(--mw-ink-2)' }}>
            A token can stand for land, a building or a fund. Making the token is the easy part. Giving it a market where people can actually buy and sell is the hard part, and that is what Mintware does.
          </p>
        </div>
      </section>

      {/* THE BASICS — three plain answers before any mechanics */}
      <section>
        <div className={`${WRAP} py-12 grid gap-5 min-[900px]:grid-cols-3`}>
          {BASICS.map((b) => (
            <div key={b.t} className="rounded-[22px] mw-raise p-7">
              <h2 className="text-[26px] leading-[1.1]">{b.t}</h2>
              <p className="mt-3 text-[16px] leading-[1.55]" style={{ color: 'var(--mw-ink-2)' }}>{b.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* WORKED EXAMPLE */}
      <section>
        <div className={`${WRAP} py-4`}>
          <Link href="/app/rwas/wcp7" className="rounded-[24px] p-7 max-sm:p-5 flex flex-wrap items-center justify-between gap-4 no-underline text-ink" style={{ background: '#E9EEFD' }}>
            <div><h3 className="text-[24px]">See it with an example</h3><p className="mt-1 text-[15px]" style={{ color: 'var(--mw-ink-2)' }}>Willow Creek Parcel 7, a fictional land parcel whose market is set up on a test network.</p></div>
            <span className="ew-btn">Open the example</span>
          </Link>
        </div>
      </section>

      <section>
        <div className={`${WRAP} py-12`}>
          <h2 className={H2}>Built on the standard</h2>
          <FlowDiagram className="mt-7" steps={RWA_STACK.map((layer) => ({
            label: layer.label,
            n: <span className={`inline-flex rounded-full px-2 py-1 font-geist text-[11.5px] font-semibold ${layer.status === 'Live on testnet' ? 'bg-[#E3F4EA] text-[#0F7A43]' : 'bg-white text-ink-mid'}`}>{layer.status}</span>,
            sub: <span className="grid gap-1.5">{layer.lines.map((line) => <span key={line}>{line}</span>)}</span>,
          }))} />
          <p className="mt-5 max-w-[78ch] text-[13px] leading-[1.6] text-ink-mid">{RWA_STACK_DISCLOSURE}</p>
          <p className="mt-3 text-[14px] font-medium text-ink-mid">The property engine is live on Base Sepolia: activated and seeded. Trading is not enabled yet.</p>
          <ul aria-label="Live contracts on Base Sepolia" className="mt-6 grid gap-3 sm:grid-cols-2">
            {RWA_STACK_CONTRACTS.map((contract) => (
              <li key={contract.name}>
                <a href={`${contract.explorer}/address/${contract.address}`} target="_blank" rel="noopener noreferrer" className="mw-raise-sm block rounded-2xl p-4 text-peri-deep hover:underline focus-visible:outline-2 focus-visible:outline-offset-4">
                  <span className="text-[13px] font-semibold">{contract.name} ↗</span>
                  <span className="mt-1 block break-all font-geist-mono text-[11px] text-ink-mid">{contract.address}</span>
                  <span className="mt-1 block text-[11px] text-ink-soft">{contract.explorer.includes('blockscout') ? 'Blockscout' : 'BaseScan'} · Base Sepolia</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* THE UNIT — structure diagram */}
      <section>
        <div className={`${WRAP} py-12`}>
          <div className={EY}>The liquidity unit</div>
          <h2 className={`${H2} mt-1.5`}>One engine, one pool, one share class</h2>
          <div className="mt-8 grid grid-cols-[1fr_1.3fr_1fr] items-center gap-4 max-[900px]:grid-cols-1">
            <Box tone="teal" title="Liquidity providers" lines={['Issuer liquidity permission required', 'Contribute property tokens and USDC', 'Receive non-transferable shares', 'Exit with assets in kind']} />
            <div className="rounded-[24px] border-2 border-[rgba(39, 70, 255,0.35)] bg-white p-6 shadow-[0_18px_48px_-26px_rgba(59,58,143,0.35)]">
              <div className="text-center text-[14px] font-semibold text-peri-deep">The owned engine</div>
              <div className="mt-4 grid grid-cols-2 gap-2 text-center text-[12.5px]">
                <div className="rounded-[12px] bg-[#E9EEFD] px-3 py-4 text-[#1F3BE0]"><div className="font-semibold">Idle adapters</div><div className="mt-0.5 text-[11.5px]">Property + USDC</div></div>
                <div className="rounded-[12px] bg-[rgba(39, 70, 255,0.14)] px-2 py-4 text-peri-deep"><div className="font-semibold">Pool</div><div className="mt-0.5 text-[11.5px]">Direct v4 position</div></div>
              </div>
              <div className="mt-2 rounded-[12px] bg-[rgba(232,138,103,0.14)] px-3 py-3 text-center text-[12.5px] text-[#B4532A]"><span className="font-semibold">One share class</span> · proportional holdings</div>
              <div className="mt-4 text-center text-[12px] text-ink-soft">Dated appraisal · band · issuer permissions</div>
            </div>
            <Box tone="coral" title="Verified traders" lines={['Issuer swap permission required', 'Universal Router + Permit2', 'Fresh appraisal and trading enabled', 'Token checks recipients on receipt']} />
          </div>
        </div>
      </section>

      {/* RULES */}
      <section>
        <div className={`${WRAP} py-12`}>
          <div className={EY}>Rules the chain enforces</div>
          <h2 className={`${H2} mt-1.5`}>Anchored to the appraisal, by code</h2>
          <div className="mt-7 grid grid-cols-3 gap-4 max-[900px]:grid-cols-2 max-[600px]:grid-cols-1">
            {RULES.map((r) => (
              <div key={r.k} className="rounded-[20px] mw-raise p-6">
                <div className="text-[14px] font-semibold text-peri-deep">{r.k}</div>
                <h3 className="mt-2 text-[20px]">{r.t}</h3>
                <p className="mt-1.5 text-[13.5px] leading-[1.55] text-ink-mid">{r.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SPLIT OF RESPONSIBILITY */}
      <section>
        <div className={`${WRAP} py-12 grid grid-cols-2 gap-5 max-[820px]:grid-cols-1`}>
          <div className="rounded-[22px] mw-raise p-7">
            <div className={EY}>The issuer keeps</div>
            <ul className="mt-4 grid gap-2.5 text-[14px] text-ink-mid">
              {['The offering and holder eligibility', 'Liquidity and trading permissions', 'The token’s transfer rules', 'Dated appraisal observations and reports'].map((t) => <li key={t} className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-coral2-deep" />{t}</li>)}
            </ul>
          </div>
          <div className="rounded-[22px] mw-raise p-7">
            <div className={EY}>Mintware provides</div>
            <ul className="mt-4 grid gap-2.5 text-[14px] text-ink-mid">
              {['The owned engine and appraisal-banded pool', 'Per-token idle custody adapters', 'Shared engine reads at one chain block', 'Non-transferable shares and in-kind exits'].map((t) => <li key={t} className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-peri" />{t}</li>)}
            </ul>
          </div>
        </div>
      </section>

      {/* HONEST STATUS */}
      <section>
        <div className={`${WRAP} py-10`}>
          <div className={EY}>Before real value</div>
          <span className="mt-3 inline-flex rounded-full bg-white px-2 py-1 text-[11.5px] font-semibold text-ink-mid">Roadmap</span>
          <p className="mt-3 max-w-[78ch] text-[14px] leading-[1.6] text-ink-mid">
            Before any real asset: an external audit of the engine and hook, review of venue and holder eligibility,
            integration with the issuer&apos;s production token, and a production deployment.
          </p>
          <Link href="/app/rwas/wcp7?tab=record" className="mt-4 inline-flex text-[13.5px] font-semibold text-peri-deep no-underline hover:underline">See the example’s contracts and record</Link>
        </div>
      </section>

    </div>
  )
}

function Box({ tone, title, lines }: { tone: 'teal' | 'coral'; title: string; lines: string[] }) {
  const c = tone === 'teal' ? 'border-[#D6DFFB] text-[#1F3BE0]' : 'border-[rgba(232,138,103,0.45)] text-[#B4532A]'
  return (
    <div className={`rounded-[22px] border bg-white p-6 ${c}`}>
      <div className="text-[16px] font-semibold">{title}</div>
      <ul className="mt-3 grid gap-1.5 text-[13.5px] text-ink-mid">
        {lines.map((l) => <li key={l}>{l}</li>)}
      </ul>
    </div>
  )
}
