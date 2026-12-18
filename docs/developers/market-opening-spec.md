# Market opening — contracts

Status: merged 2026-12-18 (PR #627). One example opening installed on Base Sepolia the same day by
`scripts/ops/launch-market-opening.mjs` (Privy-signed, fork-rehearsed by
`contracts-v4/test/fork/MarketOpeningBaseSepoliaFork.t.sol`); addresses in `config/deployments.json`
(`MarketOpening_Example_*`). Testnet only; external audit gates real value.

Owner decisions (2026-12-18): revive community-matched openings as a small stage in front of the shared
MarketEngine, not by restoring the deleted `MintwareMatchedLiquidityVault` (on `archive/2026-10-pre-engine`).
Keep the build simple: no fee redirect, no price tracker, no launch-fee schedule, no minimum-backer count,
a hard cap. Every vault stays fluid in and out.

## What happens

1. **Commit.** The team sends its tokens and the pool is created at the team's named price in the same
   transaction. The hook refuses every other initializer, so nobody can create the pool first at another
   price (the archived vault's HIGH-1 finding, solved by the hook instead of a price check).
2. **Engine fixed.** The admin binds the engine and its two adapters once. This must happen before anyone
   pairs, so backers can see exactly where their money will go; it can never be changed.
3. **Pair.** Anyone sends USDC until the close, up to a per-wallet limit. A hard cap: once the cap is
   reached, pairing stops and the market can open early. A payment that would pass the cap takes only what
   fits.
4. **Close** (anyone, after the deadline or once the cap is reached):
   - Below the minimum, or no engine bound: everyone, team included, claims back exactly what they sent.
   - Otherwise, in one transaction: the matched USDC and the team's tokens at the named price go into the
     engine, the whole balance goes into a full-range position, trading switches on, and unused team tokens
     go back to the team. Shares split by value: half team, half community.
   - If the open keeps failing (for example the engine is paused at the close), anyone may switch the
     opening to refunds once 14 days have passed after the deadline. This is a separate call rather than an
     automatic fallback inside `close`, so nobody can force refunds by starving the open of gas.
5. **After.** Backers claim shares and can leave at any time through the engine's in-kind, pro-rata
   withdraw. The team's shares stay in the opening until `unlocksAt` (at least 90 days). No owner, admin or
   guardian path releases them early. Trading fees accrue to every share alike, team included.
6. **Adding later.** `add(quoteIn, maxTokenIn, minShares)` takes new money in the pool's current mix. The
   share count is the payer's fraction of what is already there, so it does not depend on the pool price.
   The payer's `maxTokenIn` and `minShares` stop a pushed price from overcharging them, the same as any
   Uniswap add-liquidity.

## Contracts (`contracts-v4/src/opening/`)

| Contract | Size | Role |
|---|---|---|
| `MintwareMarketOpening` | 13.6 KB | Escrow, hard cap, refunds, the refund way-out when an open is stuck, one-step open, team lock, claims, add in the pool's mix. |
| `MintwareOpeningHook` | 3.9 KB | Only the opening creates the pool; only the engine adds liquidity; no trading before open. Reports pool spot as the engine's mark. |
| `MintwareOpeningMarketEngine` | 23.3 KB | The shared engine core, unchanged. Requires this opening's hooked pool, and mints shares only to the opening. |

No change to `MintwareMarketEngineCore`. The pool uses a fixed 1% fee (tick spacing 200) and a full-range
position, so it never needs recentering. The engine's owner is the opening, which exposes no owner powers
beyond setup; the admin is the engine's guardian, so it can pause new money, never exits.

## Why the mark can be pool spot here

The engine values deposits with a mark. A new token has no outside price, so the hook reports pool spot.
That is safe only because every new share comes through the opening, and every opening deposit is in the
pool's current mix, which gives the same share count at any price. Exits that deliver in full need no mark.

## Accepted limits

- **Admin trust at setup.** The admin chooses the engine and adapters. They are fixed before any money is
  paired and are publicly visible; the app should verify the engine's bytecode before showing an opening.
- **Wallet limit is per address.** One person can split across wallets.
- **Idle fees can be added at a pushed price.** `add` deploys everything idle, including collected fees.
  Someone who pushes the price first could take a small slice of that idle balance; pushing a 1% pool costs
  more than that for ordinary fee balances.
- **Incomplete exits use pool spot.** Only when a token transfer to the recipient fails or an adapter
  cannot pay in full; the idle adapters always pay in full.
- **Plain tokens only.** Fee-on-transfer tokens are refused; rebasing tokens are not supported. Permissioned
  assets (property) need the issuer allowlist and come as a later step.

## Tests

`contracts-v4/test/opening/MarketOpening.t.sol`: 27 cases run twice (USDC sorting first and second),
54 in total. Pool rules, setup order, wallet limit, hard cap, refunds, the refund way-out when an open is stuck, one-step open, early open at the
cap, claims and immediate exit, the team lock to the second, fees shared, adding in the mix, the payer's
limit under a pushed price, and pause stopping adds but never exits.
