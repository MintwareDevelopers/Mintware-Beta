# Self-audit 2026-12 — area `contracts-engine`

## Scope

Commit `12ba2bad30876b19eb909fa03cbc3393755c91d0` (branch `audit/2026-12-self-audit`).

- `contracts-v4/src/vaults/MintwareMarketEngineCore.sol`, `MintwareMarketEngine.sol`,
  `MintwareOwnedPoolMarketEngine.sol` (engine side only; the RWA appraisal hook belongs to the RWA area),
  `MintwareMarketLifecycleModule.sol`, `MintwareMarketPolicy.sol`, `MintwareV4PoolVault.sol`,
  `IMarketAdapterBinding.sol`, `IMarketAssetMark.sol`, `IYieldAdapter.sol`, `ChainlinkUsdRatioMarketMark.sol`,
  `MintwareIdleYieldAdapter.sol`, `MintwareERC4626YieldAdapter.sol`, `AaveV3YieldAdapter.sol`,
  `MintwareMultiVenueYieldAdapter.sol` (lighter pass).
- `contracts-v4/src/lib/*`: `MWMarketShareMath`, `MWMarketValuation`, `MWExactTransfer`, `MWV4PositionEngine`,
  `MWV4PositionMath`, `MWV4Settlement`, `MWV4TickSpacing`, `MWGuardianPausable` (others read for usage only).
- Off-chain callers: `lib/marketEngine/{math,amountInput}.ts`, `lib/earn/*`, and the money path that uses them
  (`components/earn/useMarket.ts`, read only).

Status per `.claude/STATE.md`: MarketEngine is the live V1 liquidity product, testnet only (Robinhood Chain testnet
and Base Sepolia, including the Base Sepolia WBTC/USDC lending market), unaudited, with fixed marks on the
deployed instances.

## Method

- Read `.claude/STATE.md`, `CLAUDE.md`, `.claude/rules/lp-gateway.md` (now the MarketEngine reference) and the
  existing engine tests (`contracts-v4/test/market-engine/*`, `audit-2026-10-31/*`, `audit32/*`) to avoid
  re-reporting fixed items (MW-01..MW-05, T2a/T2b).
- Line-by-line review of the engine core, lifecycle module, policy, adapters and shared libraries.
- Wrote and ran Forge PoCs: `contracts-v4/test/self-audit-2026-12/EngineSelfAudit.t.sol`, reusing the
  repository's own `MarketEngineFixture` (real v4 `PoolManager`, real engine core and lifecycle module).
  Command: `forge test --match-path 'contracts-v4/test/self-audit-2026-12/Engine*' -vv` — 4 passed, 0 failed.

## Summary

| ID | Title | Severity | Confidence |
|---|---|---|---|
| ENGINE-01 | Deposit at the mark, withdraw in kind: round trips take the mark–spot gap from existing holders | medium | confirmed |
| ENGINE-02 | `recallIdle` is permissionless and not pause-gated: anyone can empty the lending/yield adapters | low | confirmed |
| ENGINE-03 | Zero-value recipient probe means a token that reverts on 0-transfers can never be withdrawn | low | confirmed |
| ENGINE-04 | `AaveV3YieldAdapter.maxSuppliable` overstates headroom near the supply cap, reverting user deposits | low | likely |
| ENGINE-05 | Engine owner is single-step `Ownable` with `renounceOwnership` enabled | info | confirmed |
| ENGINE-06 | `sanitizeAmountInput` reads "1,000" as 1.000 | info | confirmed |

## Findings

### ENGINE-01 — Deposit at the mark, withdraw in kind: round trips take the mark–spot gap from existing holders

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Entries priced holder-favourably: contribution at min(mark, spot), existing NAV at max(mark, spot). Regression tests in `contracts-v4/test/market-engine/MarketEngineEntryMark.t.sol`. Residual: spot can be pushed toward a stale mark at swap cost.

- **Severity:** medium (bounded per episode by `maxSpotMarkDeviationBps`; repeatable whenever mark ≠ real price)
- **Confidence:** confirmed (PoC)
- **Evidence:**
  - `MintwareMarketEngineCore.sol:330-370` — a deposit's contribution is the received tokens valued at the
    external mark (`_navAt`/`_navFrom` → `_value0/_value1` at `price0/price1` from `_readPrices`), and shares are
    `contribution × supply / navBefore`. The only spot check is `_assertPoolSpotNearMark`
    (`MintwareMarketLifecycleModule.sol:437-446`), which accepts any spot within `maxSpotMarkDeviationBps` of the mark.
  - `MintwareMarketEngineCore.sol:579-704` — a complete withdrawal is pro-rata **in kind** and uses no mark at all.
  - The invariant suite measures deposit fairness in *marked* NAV per share
    (`contracts-v4/test/market-engine/MarketEngineInvariant.t.sol:307`), so it cannot see dilution in real value.
- **Impact:** when the mark overvalues the non-quote token relative to the market (pool spot) by up to the band,
  anyone can deposit only that token, receive shares priced at the mark, and immediately withdraw a pro-rata basket
  that includes quote tokens at their true value. The gain is paid by existing holders. With mark +4% over a 1:1
  spot, one 100-unit round trip returned 101.30 units (+1.3%) and the existing holder's 200-unit position fell to
  198.70. Looping 20 times atomically (no fee, no delay, flash-loan friendly) at +4.9% took 4.34 units (≈2.2% of
  the pool) from the holder. The symmetric case (mark undervalues the token) is exploited by depositing quote.
  Deployed instances use fixed marks (one-year max age), so the gap grows with ordinary market movement until it
  hits the band; a lagging Chainlink-style mark (`ChainlinkUsdRatioMarketMark`) gives the same opportunity during
  fast moves. Loss per episode is roughly `gap × quote-side share of NAV`, capped near the band (5% in the fixture
  and deployment configs).
- **Reproduction:** `contracts-v4/test/self-audit-2026-12/EngineSelfAudit.t.sol`
  `EngineMarkBandArbitragePoC::test_ENGINE01_singleRoundTripProfitsAtHoldersExpense` and
  `::test_ENGINE01_repeatedRoundTripsDrainHolders`; `forge test --match-path 'contracts-v4/test/self-audit-2026-12/Engine*' -vv`.
- **Fix direction:** price entries conservatively against the holder: value the deposited asset at
  `min(mark, spot)` and existing NAV at `max(mark, spot)` (or charge an entry fee ≥ the band), and/or add a
  minimum holding period / same-block deposit-withdraw restriction; tighten `maxSpotMarkDeviationBps` and avoid
  fixed marks on markets accepting outside capital. Add an invariant that measures holder value at pool spot.

### ENGINE-02 — `recallIdle` is permissionless and not pause-gated

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `recallIdle` restricted to owner, confirmed keeper or self; the agentic runner simulates/sends it from that seat or prepares it for review.

- **Severity:** low
- **Confidence:** confirmed (PoC)
- **Evidence:** `MintwareMarketEngineCore.sol:392-403` has `nonReentrant` only — no `onlyOwnerOrSelf`, no
  `whenNotPaused`. Its sibling `allocateIdle` (`:379`) is owner/keeper only. The NatSpec that describes recall
  ("Request best-effort return of adapter assets…", `:405`) is attached to `_swapIdleExactIn` instead, so the
  intended access level is undocumented.
- **Impact:** any address can move every adapter balance back into idle engine cash, repeatedly and while the
  engine is paused. On the Base Sepolia lending market this removes the USDC from Aave until the owner or keeper
  re-allocates (keeper actions are rate-limited by policy), so yield can be griefed to near zero at gas cost.
  It also spends adapters' per-block withdraw caps, which can make other users' withdrawals in the same block
  incomplete (they retain shares; no loss). No principal is lost — NAV is unchanged.
- **Reproduction:** `EngineRecallIdlePoC::test_ENGINE02_strangerCanRecallAllAdapterCapital` (same command).
- **Fix direction:** restrict `recallIdle` to `onlyOwnerOrSelf` (withdrawals already recall their own share), or
  document it as intentionally public and rate-limit it.

### ENGINE-03 — Zero-value recipient probe blocks tokens that revert on 0-transfers

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Zero-value probe removed; exits rely on isolated real-amount transfers.

- **Severity:** low (requires such a token in a curated pool)
- **Confidence:** confirmed (PoC)
- **Evidence:** `MintwareMarketEngineCore.sol:671-678` calls `_exitTransferAvailable`, which does
  `this.payExact(token, recipient, 0)` (`:765-767`, `MWExactTransfer.safeTransferExact` with amount 0). For a token
  that reverts on zero-value transfers this probe always fails, so `payout` for that token is set to 0 on every
  exit. The constructor (`:143-226`) does not reject such tokens.
- **Impact:** the holder's share of that token can never be withdrawn. In the PoC the quote leg pays out, shares
  for the other leg are retained, and every later attempt reverts `ZeroAmount`; 100 tokens stay locked. If both
  pool tokens had this behaviour, every exit would revert.
- **Reproduction:** `EngineZeroTransferTokenPoC::test_ENGINE03_zeroTransferRevertingLegIsNeverDelivered`.
- **Fix direction:** skip the probe and rely on the isolated `payExact` of the real amount (already wrapped in
  `_payExitBucket`), or probe only when `payout != 0` with the actual amount; add a curation check for the quirk.

### ENGINE-04 — `AaveV3YieldAdapter.maxSuppliable` overstates headroom near the supply cap

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Headroom follows Aave's cap check (scaled supply + accruedToTreasury × income); unreadable data gives 0. Mock-verified only.

- **Severity:** low
- **Confidence:** likely (not reproduced; needs an Aave fork near cap)
- **Evidence:** `AaveV3YieldAdapter.sol:163-174` compares the cap with `aToken.totalSupply()`. Aave v3's supply-cap
  validation also counts `reserve.accruedToTreasury` (scaled, at the next liquidity index), so true headroom is
  smaller. `MintwareMarketEngineCore._allocateDeposit` (`:809-814`) supplies `min(amount, maxSuppliable())` inside
  `deposit`, so an over-estimate makes Aave revert `SUPPLY_CAP_EXCEEDED` and the whole user deposit reverts instead
  of leaving the surplus idle as intended.
- **Impact:** deposits of the lent token fail while the reserve is within `accruedToTreasury` of its cap (the
  repository already hit a capped Aave test reserve for WBTC). No loss of funds.
- **Reproduction:** not reproduced: no Aave fork RPC used in this run.
- **Fix direction:** include `accruedToTreasury` (via `getReserveData`) in the headroom calculation, or wrap the
  deposit-time adapter supply so a failed supply leaves the amount idle.

### ENGINE-05 — Engine owner is single-step `Ownable` with renounce enabled

**T3 source remediation (2026-12-19):** engine ownership now comes from `Ownable2Step` in
`MWGuardianPausable`, with renounce disabled. Auto-heal weakening waits 48 h. Current governance
semantics and exceptions are recorded in [the roles table](../../../../.claude/rules/smart-contracts.md#roles-and-governance-t3-2026-12-19).
The evidence below describes the pre-ticket source; existing deployments have not changed.

- **Severity:** info
- **Confidence:** confirmed (inspection)
- **Evidence:** `MWGuardianPausable.sol:26` (`Ownable, Pausable`), inherited by `MintwareV4PoolVault.sol:14`; no
  `renounceOwnership` override in `MintwareMarketEngine*.sol`. `MintwareMarketPolicy.sol:30` and every adapter
  disable renounce and use `Ownable2Step`.
- **Impact:** a mistaken `transferOwnership`/`renounceOwnership` permanently removes adapter binding, liquidity
  deployment, keeper configuration and unpause. Exits are not owner-gated, so funds stay withdrawable; a paused
  engine would reopen only via `unpauseAfterTimeout` (and never if `maxPauseDuration` was set to 0).
- **Fix direction:** use `Ownable2Step` and disable renounce, matching the policy and adapters.

### ENGINE-06 — `sanitizeAmountInput` reads "1,000" as 1.000

- **Severity:** info
- **Confidence:** confirmed (inspection, deterministic)
- **Evidence:** `lib/marketEngine/amountInput.ts:3-5` — one comma and no period is always treated as a decimal
  separator, so a US-formatted "1,000" becomes `1.000` while "1,000,000" becomes `1000000`.
- **Impact:** the user is asked to put in 1 instead of 1,000 (the review step shows the parsed amount); no loss.
- **Fix direction:** treat a comma followed by exactly three digits as ambiguous and ask, or reject commas.

## Checked and found sound

- **Unlock binding:** `_executeUnlock`/`_unlockCallback` (`MintwareMarketEngineCore.sol:769-789, 869-874`) bind the
  callback to the exact encoded action by hash, reject nested unlocks and non-PoolManager callers.
- **Module delegatecall surface:** the fallback (`:254-269`) forwards only the five keeper selectors; the module is
  pinned by runtime codehash in the constructor; `executeCallback`/`adapterMove` are reachable only from internal
  delegatecalls with engine-chosen arguments. Calling the module directly touches only its own empty storage.
- **Self-call entry points** (`removeLiquidityForExit`, `recallForExit`, `payExact`, `readPricesForExit`) all
  require `msg.sender == address(this)`; the engine never calls itself with caller-chosen adapters/tokens.
- **Share math / inflation:** no virtual offset, but `minSharesOut` must be nonzero and the UI derives it from a
  simulation with 1% tolerance, so a donation front-run makes the victim revert rather than receive dust shares.
  Bootstrap shares include pre-existing donations only for the first depositor.
- **Fee accounting:** `_cash` excludes `feesOwed`; exit payouts are capped at `_cash`; adapter-yield fees use a
  high-water mark that does not tax principal and retains loss history proportionally; fees crystallized during
  an exit are excluded from the pro-rata base (`:638-641`).
- **Exit isolation:** LP removal, adapter recall and each recipient transfer are isolated behind self-call
  try/catch; incomplete delivery burns `ceil(shares × deliverable fraction)` or the measured NAV reduction and
  requires a fresh mark and spot within band; complete delivery needs no mark (regression `StaleMark.t.sol`).
  Burn happens after transfers but share transfers during a token callback only make `_burn` revert.
- **Exact transfers:** `MWExactTransfer` rejects fee-on-transfer and sender-surcharge tokens on deposit and payout.
- **Policy timelocks:** loosening fee/caps/recipient/reserve needs 48 h; tightening is instant; `renounceOwnership`
  disabled; reserve rotation pushes atomically to the engine.
- **Keeper bounds:** per-action, rolling 24 h and interval caps, slippage bounded relative to the mark, and a
  post-action liquid-reserve check; keeper identity change is 48 h timelocked and only the owner can configure it.
- **Recenter:** permissionless but cooldown-, edge- and move-bounded, requires spot within band before and after
  fee collection, and asserts the price did not move inside the unlock. A push-to-edge-then-revert sandwich
  re-adds only the removed amounts, so recentered liquidity is not larger than before and the round trip is not
  profitable for the attacker in the closed-form analysis (griefing of fee income only).
- **`ChainlinkUsdRatioMarketMark`:** positive answers, nonzero rounds, future-timestamp rejection, oldest-of-two
  timestamp, optional L2 sequencer uptime + grace period. Engine applies `maxMarkAge`.
- **Adapters:** one-time `setVault`, `onlyVault`, never-revert withdraw (`MintwareERC4626YieldAdapter` wraps the
  whole read-then-redeem; `MintwareIdleYieldAdapter` uses a raw call), fee-net 4626 NAV, idle cap tracked on
  principal not balance.
- **Off-chain math:** `applyToleranceBps` is integer and bounds-checked; deposit and withdraw both send nonzero
  per-leg minimums derived from a fresh simulation.

## Coverage limits

- Only the new PoC file was run; the existing Forge suite (and its invariant campaigns) was not re-run in this
  session. No fork tests (no RPC), so ENGINE-04 is reasoned from Aave v3's supply-cap check, not reproduced.
- `MintwareMultiVenueYieldAdapter` received a lighter read; prior PoCs (`MultiVenueNavCorruptionPoC.t.sol`) were
  taken as context, not re-verified.
- The RWA appraisal hook and permissions adapter that `MintwareOwnedPoolMarketEngine` depends on were not audited
  here (RWA area). Withdraw recipients of the owned engine are not allowlist-checked by the engine itself; the
  underlying token's own transfer rules were not examined.
- No static analysers (Slither/Aderyn) were run. A full `forge build` was not repeated; compilation reused the
  existing `contracts-v4/out` cache.
