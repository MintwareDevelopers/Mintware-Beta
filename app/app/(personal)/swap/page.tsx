'use client'

// =============================================================================
// /app/swap — cross-chain LI.FI swap (Mineral).
//
//   • The trade core is the real <SwapWidget/> (LI.FI fee-injection), front and centre.
//   • Under it, three short tips and the other way to put a token to work
//     (providing liquidity to a market).
//   • The one real-money surface in an otherwise testnet app (Ethereum, Base, Arbitrum mainnet), so it says so
//     above the widget.
//
// Campaigns were shelved (2026-08-12) — this is a plain swap, no campaign context, points, or reward
// crediting. The human-facing "Attribution score" framing was removed 2026-08-28 (see
// attribution_review_2026_08_28 memory).
// =============================================================================

import { Suspense } from 'react'
import Link from 'next/link'
import { SwapWidget } from '@/components/rewards/swap/SwapWidget'
import { Ribbon } from '@/components/site/Ribbon'

// Uniswap and Base both give the trade one centred card and nothing competing with it; the ribbon behind the card
// is the page's one brand moment. What used to sit in a side column is now three short lines under the card.
const TIPS: [string, string][] = [
  ['Pick what you trade', 'The network, the token you pay with and the token you want.'],
  ['Review before signing', 'The route and every fee show here before your wallet opens.'],
  ['Keep a little gas', 'Leave some of the network’s own token to pay the network fee.'],
]

function SwapContent() {
  return (
    <div className="relative font-geist text-ink overflow-x-clip">
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[220px] h-[560px] opacity-60 max-sm:hidden">
        <Ribbon variant="band" className="w-full h-full" />
      </div>
      <div className="relative max-w-[760px] mx-auto px-6 max-sm:px-4 pt-[clamp(32px,5vw,64px)] pb-16">
        <h1 className="text-[clamp(40px,5vw,64px)] leading-[1] text-center">Swap</h1>
        <p className="mt-3 text-[17px] leading-[1.5] text-center" style={{ color: 'var(--mw-ink-2)' }}>Change one token for another. Every fee shows before you sign.</p>

        <div className="mt-8 max-w-[520px] mx-auto rounded-[28px] overflow-hidden bg-white" style={{ boxShadow: '0 40px 80px -36px rgba(26,47,176,.55),0 0 0 1px #E3E9F8' }}>
          <Suspense fallback={<SwapSkeleton />}>
            <SwapWidget />
          </Suspense>
        </div>

        <p className="mt-4 flex items-center justify-center gap-2 text-[14px] text-center" style={{ color: 'var(--mw-ink-2)' }} role="note">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: '#FF8F6B' }} aria-hidden="true" />
          Real money on Ethereum, Base and Arbitrum. Markets use test money.
        </p>

        <ul className="mt-10 grid gap-5 min-[640px]:grid-cols-3 p-0 list-none">
          {TIPS.map(([t, d]) => (
            <li key={t}><b className="block text-[15px] font-semibold">{t}</b><span className="block mt-1 text-[14px] leading-[1.5]" style={{ color: 'var(--mw-ink-3)' }}>{d}</span></li>
          ))}
        </ul>

        <Link href="/app/markets" className="mt-10 flex items-center justify-between gap-4 rounded-[20px] px-5 py-4 no-underline" style={{ background: '#E9EEFD', color: 'var(--mw-ink)' }}>
          <span><b className="block text-[16px] font-semibold">Rather earn from it?</b><span className="block text-[14px]" style={{ color: 'var(--mw-ink-3)' }}>Put dollars into a market and share its trading fees.</span></span>
          <span className="ew-btn !min-h-[42px] !px-4 shrink-0">See markets</span>
        </Link>
      </div>
    </div>
  )
}

export default function SwapPage() {
  // View-public: the swap widget renders for everyone; connecting is prompted at
  // trade time (connect-on-action), consistent with the public vault browse.
  return (
    <>
      <Suspense fallback={<PageFallback />}>
        <SwapContent />
      </Suspense>
    </>
  )
}

function PageFallback() {
  return (
    <div className="min-h-[60vh] font-geist flex items-center justify-center text-ink-soft text-[14px]">
      Loading swap…
    </div>
  )
}

function SwapSkeleton() {
  return (
    <div className="h-[480px] flex items-center justify-center text-ink-soft text-[14px] mw-shimmer" style={{ background: 'var(--mw-well)' }}>
      Loading swap…
    </div>
  )
}
