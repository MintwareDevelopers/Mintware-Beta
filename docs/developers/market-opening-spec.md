# Market opening — contracts

Current source: T7b, 2026-12-19. The 2026-12-18 Base Sepolia example is an older, immutable installation;
its addresses and historical runtime hashes remain in `config/deployments.json` (`MarketOpening_Example_*`).
The opening, hook and engine must be deployed together from current source to use this model. No deployment
was performed for T4, T4b, T7 or T7b. Testnet only; external audit gates real value.

Owner decision 4 in `contracts-pre-audit-plan.md` supersedes the 2026-12-18 first-come cap and shared team fees:
pro-rata fills, at least 90 days of locked team shares, and community-only trading fees throughout that lock.
Owner decision 3 adds a one-way, timelocked switch from pool spot to an outside price after open.
There is no launch-fee schedule or minimum-backer count.

## Integration: engine withdrawal gas

For `MintwareOpeningMarketEngine.withdraw` (and the other engine variants), submit a gas limit of
`max(estimatedGas, 1_400_000)`. An ordinary withdrawal needs approximately **1.26M available gas**
while consuming about **0.51M**: the EIP-150 guard reserves the full 1M exit-decision probe allowance.
A lower limit can revert even when it exceeds observed gas used. Expensive sources/hooks and recovery
may need more than the floor; preserve higher estimates. This changes neither token minimums nor
unpausable, in-kind, price-independent complete exits. Canonical gas policy:
[smart-contracts.md](../../.claude/rules/smart-contracts.md#engine-withdrawal-gas-t12-2026-12-20).

## What happens

1. **Commit.** The team sends its tokens and the pool is created at the team's named price in the same
   transaction. The hook refuses every other initializer. The token value at that price defines the USDC cap.
2. **Engine fixed.** The admin binds the engine and its two adapters once, before anyone pairs. The bounds
   below are checked on-chain. The engine cannot subsequently be replaced.
3. **Pair.** Anyone commits USDC until `closesAt`, subject to the per-wallet limit on total commitments.
   Contributions may exceed the cap; the whole requested amount is accepted or the call reverts.
   Reaching the cap does **not** open early: allowing the entire advertised window is necessary for pro-rata
   participation, and there is no retained reason for early open.
4. **Close.** Anyone calls `close()` after the deadline. Below the minimum, or without an engine, everyone
   claims a full refund. Otherwise each backer's fill is:
   - At/below cap: `filled = committed`.
   - Above cap: `filled = floor(committed * cap / totalCommitted)`.
   - The backer gets `committed - filled` back in USDC through `claim()` or independently through
     `claimRefund()`. The refund flag is separate from share settlement: failed share delivery cannot
     block a refund, and taking the refund first preserves the share claim without paying twice.

   Above cap, each call processes at most 100 distinct backers, recording `closeCursor` and `totalFilled`;
   anyone repeats `close()` until all fills are summed. No external calls occur in the summing loop. Pairing
   is already closed and claims wait for the final outcome. The final call deposits **the sum of rounded
   fills**, not the nominal cap. Thus all refunds are funded, including the final claimant's rounding unit;
   `sum(filled) <= cap` and `filled + refund == committed`. If rounding leaves the actual matched amount
   below `minFill`, everyone receives a full refund instead.

   On success, matched USDC and the corresponding team tokens enter the engine at the named price, the
   portfolio is deployed full-range, and unused team tokens return to the team. Shares split by contributed
   value, approximately half team and half community. Each backer gets
   `floor(communityShares * filled / totalFilled)`. Share rounding dust stays in the opening, with no sweep
   or final-claimant bonus. USDC rounding dust is refunded to its original backer.

   If genuine opening failures persist, `abandon()` remains permissionless 14 days after the deadline.
   It is separate from `close()`, so starving an open of gas cannot trigger a refund fallback. The guardian
   has no pre-open pause authority and therefore cannot create such a failure.
5. **After.** Backers claim shares and can withdraw through the engine at any time, in kind and per leg.
   The team's shares remain in the opening until `unlocksAt`, at least 90 days after successful open.
   No owner, admin or guardian can release them early. Trading fees during the lock go only to eligible
   community shares, through the separate ledger below. After the lock they stay in engine NAV and accrue
   to every share, including the team's, whether or not the team has claimed yet.
6. **Adding later.** `add(quoteIn, maxTokenIn, minShares)` takes money in the pool's current mix. New shares
   earn only their plain pro-rata share of future lock-period fees; they never acquire initial-backer
   bonus eligibility. The caller's token and share limits protect the add; share issuance
   uses pool spot until the outside-mark switch. Afterwards the engine requires a fresh outside mark
   within its spot band and applies its existing conservative mark/spot entry valuation.

## Fee ledger and ordering

All lock-period trading fees leave engine NAV. For each fee leg and checkpoint, with collected/earned
fees `F` and pre-change supply `S`, the ledger records two downward-rounded Q128 indices:

- **Plain:** `floor(F * Q128 / S)` per share. Every non-team share earns this part, including later adds
  and transferred shares. The team's locked shares are held in the opening and receive no plain payout.
- **Initial-backer bonus:** `floor(floor(F * teamShares / S) * Q128 / initialSharesRemaining)` per eligible
  initial unit. This assigns the team's foregone portion only to the original pro-rata fill positions.
  With zero eligible units, this portion stays unclaimable in escrow.

Bonus eligibility belongs to the original claim position, not to a transferable share token. Initial units
are created by the pro-rata fill; unclaimed positions participate from opening. A share claim credits both
historical indices and records the backer's initial units. Subsequent outgoing transfers and actual share
burns retire `min(amount, initialUnits)` permanently, **initial units first**, even if the holder also owns
later-added shares. Already earned fees remain with the sender; the recipient receives only future plain
fees. Transfers back and adds never restore units. Self-transfers and zero transfers retire nothing. A
partial-delivery exit retires only the shares actually burned. Remaining original units share future team
fees; once none remain, later adders cannot claim that portion. Initial share-rounding dust remains in the
eligible denominator but has no claimant.

The opening reads V4 position liquidity and fee growth without reading a mark or calling either token or
adapter. It checkpoints both indices and settles accounts before every engine share mint, burn or transfer
and before every pool liquidity change. The engine callback includes the actual moved/burned amount.
Accounts preserve sub-unit remainders across both fee components, claims and transfers. Index/payout
rounding is downward; residual fees have no sweep path. Claiming early cannot increase entitlement, and
waiting cannot take fees earned by someone else's shares.

The hook intercepts fees from liquidity operations and mints V4 ERC-6909 PoolManager claims to the opening.
It does not transfer underlying tokens on an exit's fee checkpoint. `claimTradingFees(firstToken)` redeems one
fee leg independently; a failed payout rolls back only that claim, preserving its debt. It attempts harvest,
but a failed harvest cannot prevent claiming an already fully funded claim. A backer may claim earned fees after
withdrawing all shares. An initial backer claims its shares first to establish its individual fee entitlement.

The first swap at or after `unlocksAt` freezes the pre-lock fee-growth boundary **before** that swap. A share
or liquidity change at/after unlock also freezes it if no swap has done so. The next collection splits fees
using this frozen growth and the pool position's last collection checkpoint. Thus no keeper must transact
at the exact unlock second, and late harvest or team-claim ordering cannot move lock-period fees to the team.
Post-lock trading fees use ordinary engine accounting, including any configured protocol fee.

## Bounded setup and guardian

`setEngine` retains its opening/owner/mark/quote/full-range/empty-supply checks and additionally requires:

- The policy is owned by this opening, **or** its current protocol fee is zero and it has no pending nonzero
  fee increase. Failures use `BadPolicy`.
- `principalCap == type(uint256).max` (`PrincipalMustBeUncapped`). Both deposit and liquidity deployment
  check NAV; requiring an uncapped engine avoids donation-sensitive close failures at either stage. The
  opening commitment cap and per-wallet limit still apply. This also leaves later adds without a NAV cap.
- `minInitialContribution <= minFill` (`InitialContributionTooHigh`).
- `maxPositionBps == 10000` (`PositionMustBeFullRange`).
- Both adapters have nonempty runtime code whose hash is in the constructor's fixed allowlist
  (`AdapterNotAllowed(adapter)`). Asset/vault bindings are still checked by the engine. Runtime hashes include
  token-specific immutables; the deploy script creates unbound idle adapters first, pins their hashes, then
  binds their vaults to the new engine. There is no allowlist setter.

Opening engines override the reserve check with a no-op. Policy reserve parameters 7/8/9, including
future rotations or tightening, cannot block closing, share claims, transfers or adds. The opening is
the only minter; imposing the policy reserve seat on it adds a veto without protecting a separate reserve
participant. This removes the trust dependency without requiring a dedicated opening-owned policy, and
removes the reserve-check path from opening-engine runtime. Other engine variants retain their checks.

The opening exposes no arbitrary engine-owner forwarding, policy configuration, ownership transfer or
keeper grant. The engine's guardian slot stays zero. The configured guardian can call the opening's
`pauseEngine()` **once, after open**. The call consumes the authority before pausing; it cannot be renewed.
The fixed timeout is one day. Anyone can call `resumeEngine()` after that day, or use the engine's public
`unpauseAfterTimeout()`. Neither route permits another guardian pause. Withdrawals and fee claims are never
paused. This provides one emergency interruption without a close veto or an indefinite post-open veto.

## Contracts (`contracts-v4/src/opening/`)

| Contract | Role |
|---|---|
| `MintwareMarketOpening` | Escrow, batched pro-rata close, refunds, bounded setup/pause, team lock, fee indices and claims, adds in pool mix. |
| `MintwareOpeningHook` | Initialization/liquidity access, trading gate, lock-boundary checkpoint and fee interception; spot-to-outside mark router. Permissions mask `0x2f83`. |
| `MintwareOpeningMarketEngine` | Opening-only mints, reserve-check exemption, configuration-limit view and amount-aware share-change fee checkpoint. |

The pool uses a fixed 1% LP fee, tick spacing 200 and a full-range position; it needs no recentering.
Current measured runtime sizes and test results belong in `.claude/rules/testing.md`. T7 changes the hook
router and adds only `openingMarkConfig()` to the opening engine. Core and the lifecycle module, including
its pinned runtime hash/creation hex, are unchanged by T7.

## Price source and one-way switch (T7)

A new token starts without an outside price, so `MintwareOpeningHook` reports pool spot. Every new share
comes through the opening and every add uses the pool's current mix. The engine's immutable `nonQuoteMark`
remains the hook throughout; the hook routes reads to the outside source once switched.

Only the opening's immutable `admin` can call these hook methods, and a proposal requires a successfully
opened market:

- `proposeExternalMark(candidate)` records an `IMarketAssetMark` and `externalMarkValidAfter = now + 48 hours`.
  Replacing a proposal, including with the same candidate, restarts the full delay. Zero/no-code addresses,
  the hook itself, and mismatched asset/quote identities are rejected.
- `cancelExternalMark()` clears the pending source and deadline; it never changes the active mark.
- `applyExternalMark()` requires a pending proposal and the full delay. It revalidates code and identities,
  and checks current token decimals against the engine's cached asset/quote decimals (both at most 18).
  The candidate must return a nonzero WAD price and a nonzero, non-future observation timestamp no older
  than the engine's `maxMarkAge`. It then runs the lifecycle module's **same** spot-band guard used for entry,
  with the engine's immutable band, decimals and pool orientation. For one whole asset token, in raw quote
  units, `abs(poolQuote - markedQuote) <= floor(markedQuote * bandBps / 10000)`; neither value may be zero.
  These are apply-time checks, including any price movement during the delay. Failure reverts atomically,
  leaving spot active and the proposal available for retry or cancellation.

A successful apply clears the proposal and permanently sets `externalMark`. No second source or return to
spot is possible. Propose/cancel/apply emit `ExternalMarkProposed`, `ExternalMarkCancelled` and
`ExternalMarkApplied`; the active source, pending source and deadline are public.

`IMarketAssetMark` has no feed-decimals getter: its interface mandates **quote whole tokens per whole asset
token, scaled by 1e18**, in the declared orientation. A Chainlink-style wrapper or long-window TWAP adapter
must normalize its feed to that format. The apply checks validate token units and current numerical
compatibility, not feed quality or independence. The hook forwards both outside price and original source
timestamp unchanged. It never refreshes a stale timestamp or silently falls back to spot. Outside-source
reads use the shared hook resource bounds specified in `.claude/rules/smart-contracts.md`; unavailable
responses do not become synthetic prices.

After switching, adds retain the current-mix requirement and caller limits, but share issuance uses the
engine's existing conservative mark/spot valuation and requires a fresh, in-band mark. A later stale,
reverting or divergent feed can stop new deposits; a successful apply only proves compatibility at that
moment. Swaps, fee checkpoints and complete in-kind withdrawals gain no mark gate. Complete exits remain
unpausable. With readable adapters, per-leg isolation and incomplete-delivery accounting are unchanged.
T11 adds [quantity recovery](../../.claude/rules/lp-gateway.md#unreadable-adapter-quantity-exits-t11-2026-12-20)
for an unreadable adapter: each bucket pays the floored share fraction, including transferable source shares,
and all requested engine shares burn. The opening fee checkpoint still runs on that burn. This path needs
no price; a simultaneous blocked token/LP delivery rolls back the transaction to preserve the unpaid claim.

## Accepted limits

- **Issuer freezes and paused lending sources.** The shared engine's
  [accepted delivery limits](../../.claude/rules/lp-gateway.md#accepted-limits) apply to opening exits too.
- **Team float is not locked.** Team tokens held outside the pool, including unused tokens returned on open,
  are not locked and can be sold into the pool. The contract locks only the team's engine shares.
- **Setup trust remains bounded, not eliminated.** The deployer chooses the constructor adapter allowlist
  and the admin chooses the engine/adapters from that envelope. Runtime checks do not prove constructor
  settings, external vault safety or an arbitrary engine's honest implementation; verify bytecode and terms.
- **Policy governance.** An external zero-fee policy can later change fees through its existing 48-hour
  governance. It cannot take intercepted lock-period trading fees, but it can affect adapter yield and
  post-lock trading fees. Reserve settings have no enforcement effect on opening engines, even after
  rotation. An opening-owned policy has no forwarded configuration path.
- **Wallet limit is per address.** One person can split wallets. Many backers require multiple close calls;
  anyone can advance them. Extremely small pro-rata fills round to zero and are fully refunded.
- **Bonus eligibility is not transferable.** Outgoing shares retire initial eligibility first. Later adds
  never earn more than plain pro-rata, including after all initial backers exit. The team portion then
  stays in escrow. Owner decision (2026-12-21): this is intended. The escrowed team portion has
  no release path, to NAV or anyone else, after the unlock; it is not a pending design choice. A team wallet that participated in the original fill is indistinguishable from another
  original backer; per-person identity enforcement is outside this contract.
- **No engine NAV cap.** The opening cap bounds initial commitments filled, not donations or later adds.
  Donations can change the portfolio mix, but cannot trigger a principal-cap veto.
- **Rounding has no beneficiary.** Share/index dust and the team portion with no eligible initial holder remain
  unclaimable; nobody receives a final-claimant bonus, and the team/admin cannot sweep them.
- **Idle fees can be added at a pushed price.** After unlock, `add` may deploy collected idle fees. A pushed
  price can capture a small part of that idle balance; normal fee balances are small relative to a 1% swap.
- **Outside-source trust.** The admin chooses the feed, including its freshness policy and any provider
  governance. Admission cannot prove a Chainlink wrapper or TWAP is independent or correctly operated.
  The switch is irreversible; source failure can block adds but cannot impose a price on a complete exit.
- **Incomplete exits need a fresh, in-band active mark.** Pool spot before the switch, the outside source
  afterwards, when one token transfer or adapter leg cannot deliver fully. After switching, stale or
  unavailable outside prices cause `ExitMarkUnavailable` until the source recovers; a fresh price outside
  the engine's band instead causes the existing `PoolMarkDeviationExceeded` until spot and mark agree
  within that band. Complete exits and fee-ledger checkpoints are unaffected and do not require a mark.
- **Applying the outside mark can be delayed by swaps.** Anyone can push spot outside the admission band
  before `applyExternalMark`, paying the pool's 1% swap fee. Apply then reverts and the proposal survives;
  the admin can retry when the live source and spot meet the band check.
- **Plain tokens only.** Fee-on-transfer tokens are refused; rebasing tokens are unsupported. Permissioned
  assets need issuer controls and belong to a later stage.

## Tests

`contracts-v4/test/opening/MarketOpening.t.sol` runs every case in both token orderings. Coverage includes
unit and fuzz fill/refund conservation, oversubscription, bounded close, no early open, setup bounds,
community-only fees, delayed claims, transfers and withdrawals, later adds, exact/late unlock and team-claim
ordering, independent fee legs, mark-independent complete exits, and the one-shot guardian/auto-heal path.
Former first-come, early-open and shared-team-fee assertions now exercise the approved behavior. The stuck
opening refund test uses an unavailable token, since a pre-open guardian pause is no longer possible.
The Base Sepolia fork fixture is updated for fee escrow but requires its external RPC to run.

`contracts-v4/test/review-t4/T4Review.t.sol` converts the independent review cases into regressions for
reserve immunity, donation-tolerant opening, and exclusion of adders from the team bonus. The review's
"what held up" tests remain unchanged. Added cases cover independent refunds, permanent eligibility
retirement, actual burns on partial delivery, and fuzzed donations and fee splits in both token orderings.
The fee fuzz checks payouts against escrow, adders against plain pro-rata, and retained initial positions
against their plain pro-rata minimum.

`contracts-v4/test/opening/OpeningMarkSwitch.t.sol` runs both token orderings with an 18-decimal asset and
6-decimal quote. Units cover admin/phase gates, exact 48-hour admission, cancellation/replacement, one-way
routing, apply-time identities/decimals/freshness/band (including raw-unit boundaries and a custom engine
band), unchanged observation times, deposits across the switch, and complete exits with stale/reverting/
out-of-band marks and a paused engine. A failed token leg preserves the other payout and unburned shares.
Fuzz tests compare admission with the raw-quote band formula and check round-trip value and incumbent
backing at both spot and mark across the switch, with an absolute one-raw-quote-unit tolerance for the
existing core NAV rounding (one micro-USDC here). Existing opening tests remain unchanged.
