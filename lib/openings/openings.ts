// Market openings — the event where an issuer's team puts up its token at a named price and the community
// pairs USDC alongside it. Design approved 2026-12-18; no opening contract exists yet, so the only opening
// here is a labelled example. Shared (non-client) module so server pages can read it.

export type OpeningPhase = 'upcoming' | 'open' | 'opened' | 'missed'

export type Opening = {
  slug: string
  name: string
  symbol: string
  kind: string
  blurb: string
  example: boolean
  phase: OpeningPhase
  /** Price the team names for its token, in USDC. */
  price: number
  /** Tokens the team commits. Sets the most USDC that can pair: teamTokens × price. */
  teamTokens: number
  /** USDC paired so far. */
  matched: number
  backers: number
  /** Needed to open: both must be met by the close. */
  minFill: number
  minBackers: number
  /** Most one wallet can bring. */
  walletCap: number
  lockDays: number
  committedOn: string
  closesOn: string
  unlocksOn: string
  recent: { who: string; amount: number }[]
}

export const OPENINGS: Opening[] = [
  {
    slug: 'northfield-solar',
    name: 'Northfield Solar',
    symbol: 'NFS',
    kind: 'Community energy',
    blurb: 'A fictional community solar co-op, used to show how an opening works. The team behind it wants a market for its token without selling it off to a few large buyers.',
    example: true,
    phase: 'open',
    price: 0.1,
    teamTokens: 1_000_000,
    matched: 62_400,
    backers: 148,
    minFill: 30_000,
    minBackers: 25,
    walletCap: 5_000,
    lockDays: 90,
    committedOn: '15 Dec 2026',
    closesOn: '22 Dec 2026',
    unlocksOn: '22 Mar 2027',
    recent: [
      { who: '0x7a3c…91fe', amount: 500 },
      { who: '0x19d0…4b2a', amount: 2_000 },
      { who: '0xc4e8…0d17', amount: 150 },
      { who: '0x52bb…e6a3', amount: 1_200 },
      { who: '0x0f91…7c44', amount: 75 },
    ],
  },
]

export const getOpening = (slug: string) => OPENINGS.find((o) => o.slug === slug)

/** Everything the page shows, derived from one opening. */
export function openingNumbers(o: Opening) {
  const cap = o.teamTokens * o.price
  const fill = Math.min(o.matched / cap, 1)
  const needFill = o.minFill / cap
  const fillMet = o.matched >= o.minFill
  const backersMet = o.backers >= o.minBackers
  return { cap, fill, needFill, fillMet, backersMet, willOpen: fillMet && backersMet }
}

/** What a backer ends up holding if the market opens: half stays USDC, half becomes the token at the price. */
export function pairPreview(o: Opening, usdc: number) {
  const amount = Math.max(0, Math.min(usdc, o.walletCap))
  return { amount, usdcPart: amount / 2, tokenPart: amount / 2 / o.price, capped: usdc > o.walletCap }
}
