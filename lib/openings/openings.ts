// Market openings — the event where an issuer's team puts up its token at a named price and the community
// pairs USDC alongside it. Shared (non-client) module so server pages can read it.
// An opening with `live` set reads every number from its contract on chain (lib/openings/read.ts, through
// `liveView`). `sample` numbers are only for an opening with no contract, and the page labels them.

import { openingPrice, type OpeningLive } from './read'

export type OpeningPhase = 'upcoming' | 'open' | 'opened' | 'missed'

/** Where a live opening's contract is. Addresses match config/deployments.json (MarketOpening_Example_*). */
export type OpeningLiveConfig = { chainId: 84532; opening: `0x${string}`; deployBlock: number; explorer: string }

/** Everything the page shows about one opening, in dollars and whole tokens. */
export type OpeningView = {
  phase: OpeningPhase
  price: number
  teamTokens: number
  cap: number
  matched: number
  backers: number
  minFill: number
  walletCap: number
  lockDays: number
  closesAt: number | null
  closesOn: string
  unlocksOn: string | null
  /** Pairing is over (deadline passed or cap reached) but nobody has closed it yet. */
  due: boolean
  recent: { who: string; amount: number }[]
}

export type Opening = {
  slug: string
  name: string
  symbol: string
  kind: string
  blurb: string
  /** Fictional issuer: label it as an example even when the contract is live. */
  example: boolean
  live?: OpeningLiveConfig
  /** Shown only when there is no live contract; always labelled as sample figures. */
  sample?: OpeningView
}

export const OPENINGS: Opening[] = [
  {
    slug: 'northfield-solar',
    name: 'Northfield Solar',
    symbol: 'NFS',
    kind: 'Community energy',
    blurb: 'A fictional community solar co-op, used to show how an opening works. This opening runs for real on Base Sepolia, a test network, with test USDC that has no value.',
    example: true,
    live: { chainId: 84532, opening: '0xF5d7d5bcECD6C0372921466523a91E9A120f444E', deployBlock: 73479923, explorer: 'https://sepolia.basescan.org' },
  },
]

export const getOpening = (slug: string) => OPENINGS.find((o) => o.slug === slug)

const day = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** The page's view of a live opening, straight from the contract read. */
export function liveView(l: OpeningLive, now: number): OpeningView {
  const cap = Number(l.cap) / 1e6, matched = Number(l.total) / 1e6
  const phase: OpeningPhase = l.phase === 'pairing' ? 'open' : l.phase === 'opened' ? 'opened' : l.phase === 'missed' ? 'missed' : 'upcoming'
  return {
    phase,
    price: openingPrice(l.sqrtPriceX96, l.quote, l.token),
    teamTokens: Number(BigInt(l.teamTokens) / 10n ** 18n),
    cap, matched, backers: l.backers,
    minFill: Number(l.minFill) / 1e6, walletCap: Number(l.walletCap) / 1e6,
    lockDays: Math.round(l.lockSeconds / 86400),
    closesAt: l.closesAt, closesOn: day(l.closesAt),
    unlocksOn: l.unlocksAt ? day(l.unlocksAt) : null,
    due: l.phase === 'pairing' && (now >= l.closesAt || l.total === l.cap),
    recent: l.recent.map((r) => ({ who: `${r.who.slice(0, 6)}…${r.who.slice(-4)}`, amount: Number(r.amount) / 1e6 })),
  }
}

/** Fill, the opening mark, and whether the market is able to open. */
export function openingNumbers(v: OpeningView) {
  const fill = v.cap > 0 ? Math.min(v.matched / v.cap, 1) : 0
  const needFill = v.cap > 0 ? v.minFill / v.cap : 0
  return { cap: v.cap, fill, needFill, willOpen: v.matched >= v.minFill, room: Math.max(0, v.cap - v.matched) }
}

/** What a backer ends up holding if the market opens: half stays USDC, half becomes the token at the price. */
export function pairPreview(v: OpeningView, usdc: number) {
  const amount = Math.max(0, Math.min(usdc, v.walletCap))
  return { amount, usdcPart: amount / 2, tokenPart: v.price > 0 ? amount / 2 / v.price : 0, capped: usdc > v.walletCap }
}
