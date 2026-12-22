# Mintware contract suite — architecture and logic assessment

Commit assessed: `93624f611` (origin/main, 2026-12-19). Read-only. Scope: `contracts-v4/src/**` (36 files, 6,301 lines)
and `contracts-ai/src/AIAttribution.sol`. Inputs: `.claude/STATE.md`, `.claude/rules/{lp-gateway,rwa-liquidity,smart-contracts}.md`,
`docs/developers/market-opening-spec.md`, `docs/developers/rwa-on-engine.md`, the 2026-12 self-audit
(`docs/developers/audits/2026-12-self-audit/contracts-{engine,rwa-payments}.md`), `config/deployments.json`, deploy scripts.
`docs/developers/target-architecture.md` does not exist on main (it lives on an unmerged docs branch per memory).

Build: compiled the current source in a scratch copy (submodules borrowed from the `self-audit` worktree, same pinned
commits). Forge results are in section 4. No fork tests were run (no RPC). Nothing in the repo was edited.

This is an architecture review, not a bug hunt. Self-audit findings are not repeated unless the fix is incomplete.

---

## 0. Verdict in one paragraph

The core is sound and coherent: one share-issuing `MintwareMarketEngineCore` with three thin, justified
specialisations (hookless/liquid, RWA owned pool, opening), a codehash-pinned lifecycle module, a per-chain policy, and
best-effort `IYieldAdapter` custody. Exits are well-engineered (unpausable, in-kind, isolated per leg, no mark needed
when complete). The problems are at the edges: (1) the intended "one engine per asset = liquidity + collateral + credit"
model is not in the code at all; only liquidity exists, and the RWA engine's shares are non-transferable so they can
never be collateral. (2) Every engine actually holding testnet value predates the 2026-12-18 self-audit fixes. (3) Mark
provenance is the real trust root and it is a keeper-posted number (RWA), pool spot (openings) or a fixed test value
(deployed markets). (4) The opening protects against the team pulling its LP but not against the team selling its other
tokens into the pool. (5) The reward distributor has no producer and the RWA hook carries a second, unrelated "liquid"
product inside it. (6) Roles and timelocks are inconsistent across contracts. None of this is a reason to stop; all
of it should be settled before an external audit is bought.

---

## 1. Inventory

Runtime sizes are from this build (EIP-170 limit 24,576 B).

### 1a. Liquidity engine (product: V1 MarketEngine)

| Contract | Lines | Runtime | Role | Called by | Flow | Deployed? |
|---|---|---|---|---|---|---|
| `vaults/MintwareMarketEngineCore.sol` (abstract) | 987 | — | Shares (`MWMS` ERC-20), deposit/withdraw, NAV, adapters, fee accrual, recenter, unlock dispatch | users, owner, keeper (via fallback→module), opening | all engine flows | via variants |
| `vaults/MintwareMarketEngine.sol` | 33 | 22,751 (1,825 spare) | Third-party hookless pool, or a `MintwareRwaAppraisalHook` in **Liquid** mode (`:20-32`) | `DeployMarketEngine`, `LaunchLendingMarket`, `agentic/NewLivePriceMarket` | (a) | Base Sepolia ×2 live + RH testnet ×1 (+5 superseded) |
| `vaults/MintwareOwnedPoolMarketEngine.sol` | 63 | 23,834 (**742 spare**) | Owned permissioned pool; non-transferable shares (`:40-46`); no idle swap (`:48-50`); appraisal freshness gate (`:52-62`) | `DeployRwaOwnedPool`, `agentic/DeployWrappedMarket` | (c) | Base Sepolia `0xf47c…198c` (2026-10-31) |
| `opening/MintwareOpeningMarketEngine.sol` | 40 | 22,903 | Opening pool; mint only to the opening (`:36-39`) | `DeployMarketOpening` / `launch-market-opening.mjs` | (b) | Base Sepolia example `0xcf26…` (2026-12-18) |
| `vaults/MintwareMarketLifecycleModule.sol` | 470 | 18,675 | Delegatecall target: unlock callbacks, adapter moves + yield fee HWM, keeper (bounded), spot-vs-mark guard, recenter bounds | engine only (pinned codehash `0x2881…2172`) | (a)(b)(c) | Base Sepolia `0xE7A2…` (current hash); RH `0x11Ef…` and RWA `0x84Bd…` are **older** modules |
| `vaults/MintwareMarketPolicy.sol` | 107 | 3,699 | Per-chain governance: protocol fee (≤20%), fee recipient, keeper caps, reserve seat; loosen = 48 h, tighten = instant | engine, lifecycle module, `MintwareYieldVault` | (a)(b)(c)(d) | Base Sepolia `0xEf8b…` (+ one per RWA/opening/lending install) |
| `vaults/MintwareV4PoolVault.sol` (abstract) | 37 | — | Holds `poolManager`, `poolKey`, ticks, guardian pause, reentrancy guard | Core only | — | — |
| `vaults/IMarketAdapterBinding.sol`, `IYieldAdapter.sol`, `IMarketAssetMark.sol` | 11/31/20 | — | Interfaces | — | — | — |
| `vaults/ChainlinkUsdRatioMarketMark.sol` | 130 | 1,915 | Mark = feedA/USD ÷ feedB/USD with sequencer check; immutable, no owner | Base Sepolia engine `0x582e…` | (a) | Base Sepolia `0x3Ab6…` |
| `lib/MWMarketShareMath`, `MWMarketValuation`, `MWV4PositionMath`, `MWV4TickSpacing`, `MWExactTransfer`, `MWV4PositionEngine`, `MWV4Settlement` | 57–136 | inlined | Share math, decimal-aware valuation, liquidity math, exact-transfer checks, PoolManager settlement (incl. PermissionsAdapter virtual-currency funding) | Core / module | — | — |

### 1b. Openings

| Contract | Lines | Runtime | Role | Deployed? |
|---|---|---|---|---|
| `opening/MintwareMarketOpening.sol` | 366 | 13,553 | Escrow, hard cap, refunds, one-step open, team lock, `add` in pool mix | Base Sepolia example `0xF5d7…` |
| `opening/MintwareOpeningHook.sol` | 155 | 3,911 | Only opening initialises; only engine adds; no swaps before open; **reports pool spot as the engine's mark** | Base Sepolia example `0x3d59…` |

### 1c. RWA

| Contract | Lines | Runtime | Role | Deployed? |
|---|---|---|---|---|
| `rwa/MintwareRwaAppraisalHook.sol` | 732 | 23,472 (1,104 spare) | **Two products in one contract** (`Mode {Appraisal, Liquid}`, `:64`): appraisal mode = permission checks + keeper-posted dated appraisal + band + mark; liquid mode = oracle-anchored dynamic fee for an open pool | appraisal mode on Base Sepolia `0x2109…`; liquid mode only in fork tests |
| `rwa/MintwareRwaWrapper.sol` | 428 | 13,752 | Issuer-cooperative 1:1 wrapper (sync or ERC-7540-style async redeem), own allowlist/freeze/issuer rotation | `MintwareTestRwaWrapper` `0xf41A…` (2026-12-15); wrapped market pending |

The RWA stack is three wrappers deep: issuer token → `MintwareRwaWrapper` (optional) → Uniswap `PermissionsAdapter`
→ owned pool. Each layer has its own permission list (wrapper allowlist with 48 h adds, adapter allowlist checker,
issuer token rules). `DeployRwaOwnedPool` skips the wrapper; `agentic/DeployWrappedMarket` uses it.

### 1d. Earn and card refill

| Contract | Lines | Runtime | Role | Deployed? |
|---|---|---|---|---|
| `payments/MintwareYieldVault.sol` | 277 | 9,967 | ERC-4626 `mwEARN` over one adapter; illiquid exits pay what is obtainable; optional performance fee via policy | `AgentParkVault` `0xEa2d…` (date unrecorded); `0x09cd…` (Aug 2026, **pre-rewrite source**, listed twice as `EthCollateralVault` and `MintwareYieldVault`) |
| `payments/MintwarePaymentGateway.sol` | 189 | 7,545 | Relayer redeems a member's Earn shares to the member's own 48 h-registered buffer, daily caps | **not deployed** |
| `payments/IYieldVault.sol` | 18 | — | Gateway↔vault interface (`previewWithdraw` unused) | — |
| `lib/MWTimelockedRiskParams.sol` | 124 | — | 48 h loosen / instant tighten for gateway caps | gateway only |

### 1e. Yield adapters (shared by engine and Earn)

| Contract | Runtime | Ownership | Exit-affecting owner lever | Deployed? |
|---|---|---|---|---|
| `MintwareIdleYieldAdapter` | 2,305 | Ownable2Step, renounce off | none (deposit cap only) | many (every engine + AgentPark) |
| `MintwareERC4626YieldAdapter` | 3,573 | Ownable2Step, renounce off | `setPerBlockWithdrawCap`, instant | not in deployments.json (only `DeployEarnSepolia`) |
| `AaveV3YieldAdapter` | 4,436 | **Ownable single-step, renounce on** | `setPerBlockWithdrawCap`, instant | Base Sepolia lending USDC `0x19C4…` |
| `MintwareMultiVenueYieldAdapter` | 9,777 | Ownable2Step + curator keeper | venue caps/weights instant; trust 48 h | **not deployed** |

### 1f. Rewards and attribution

| Contract | Runtime | Role | Deployed? |
|---|---|---|---|
| `MintwareWeightedDistributor.sol` | 8,438 | Oracle-signed two-token Merkle epochs, funded by anyone via `fundFees` | **not deployed**; cron `vault-weighted-epoch-close` is scheduled anyway |
| `lib/MWTimelockedOracleSigner.sol` | — | 48 h signer rotation | distributor only |
| `lib/MWGuardianPausable.sol` | — | guardian pause, owner unpause, 30-day auto-heal | engine, distributor |
| `contracts-ai/src/AIAttribution.sol` | — | Fundless attestation ledger, Base mainnet `0x11Ef…C421` | live |

### 1g. Dead, orphaned, duplicated

**Dead code (no importer anywhere in src, scripts, tests, app):**
- `lib/MWV4HookPermissions.sol` — masks for `MANAGED_POOL` / `TREASURY_JIT` hooks that were deleted in October.
- `MWV4PositionEngine.{modify*,modifyAndSettle*,collectMeasured,collectDelta}` and `MWV4Settlement.{swapAndSettle}` —
  only `modifyAssets` and `settleSwapDeltaExactOutput` are reached (`MintwareMarketLifecycleModule.sol:310-370`).
  Internal, so no bytecode cost, but they are audit surface and their NatSpec describes retired JIT/ERC-6909 paths.
- `MintwareV4PoolVault`: `PoolInitialized` event, `PoolAlreadyInitialized` error and `poolInitialized` flag are
  vestigial (Core sets the flag to `true` in its constructor, `:206`).

**Orphaned (built, tested, no producer in the current product):**
- `MintwareWeightedDistributor` — written for "reputation-weighted pair vaults" (`:14`), which were deleted. Engine LP
  fees accrue into share NAV and protocol fees go to the policy recipient (`MintwareMarketEngineCore.sol:845-875`);
  nothing funds the distributor. The cron reads `vault_lp_positions`, which no code writes (confirmed:
  only `app/api/(rewards)/cron/vault-weighted-epoch-close/route.ts` references it). Memory also records "pair vaults
  pay pro-rata, not reputation-weighted" and "keep Attribution out of money paths", which this contract's design
  contradicts.
- `MintwareMultiVenueYieldAdapter` — deploy script exists, nothing deployed, no market uses it.
- `MintwareRwaAppraisalHook` liquid mode — only fork-tested; no deployment or installer for an owned liquid pool.

**Duplication — is the split justified?**
- *Three engines over one core*: **justified.** Each variant is 33–63 lines and changes only identity checks,
  mint/transfer rules and mark freshness. The shared lifecycle, NAV and exits are one implementation. The one smell is
  that the generic `MintwareMarketEngine` imports the RWA hook to support liquid mode (`MintwareMarketEngine.sol:4,24-31`).
- *Four yield adapters*: **partly justified.** Idle exists only because Core requires two bound adapters
  (`configureAdapters`, `:285-299`); making adapters optional (engine holds cash) removes it from the LP path. Aave v3
  could be reached through the existing ERC-4626 adapter using Aave's static-aToken 4626 wrapper, deleting a
  4.4 KB contract with weaker ownership. MultiVenue is a separate curator product and should be out of scope until used.
- *Four timelock implementations*, all 48 h: `MintwareMarketPolicy.configure`, `MWTimelockedRiskParams`,
  `MWTimelockedOracleSigner`, and bespoke propose/confirm in the RWA hook and wrapper. Same semantics, four codebases.
- *One hook, two products*: `MintwareRwaAppraisalHook` appraisal vs liquid mode share almost no logic (every callback
  branches on `mode`), and the combined runtime has 1,104 B headroom. Split it.

**Doc drift in source**: `IYieldAdapter` still describes "ULV buffered rehypothecation" and a "swap hot path";
`MintwareIdleYieldAdapter` NatSpec describes the retired PositionManager/staging/A-1 re-credit flow;
`docs/developers/rwa-on-engine.md` says the hook's "former unpermissioned mode … removed", but `Mode.Liquid` is back.

---

## 2. Composition — end-to-end flows

### (a) Third-party pool market — works, with two unstated assumptions

1. **Deploy.** `DeployMarketEngine` / `LaunchLendingMarket`: pool must already be initialised (Core `:199-200`);
   module codehash pinned (`:164`); mark asset/quote must match the pool (`:177-180`). Adapters are deployed with
   `vault = engine`, bound once (`:285-299`), then `activate` checks spot within band and both adapter NAVs readable
   (`:302-314`).
2. **Deposit** (`:325-391`): pulls exact amounts, puts as much as each adapter accepts (`_allocateDeposit`, `:821-826`),
   values the contribution at min(mark, spot) and existing NAV at max(mark, spot) (ENGINE-01 fix, `:372-385`), requires
   spot within `maxSpotMarkDeviationBps` of the mark before and after.
3. **Deploy liquidity** (`:463-538`): owner directly, or keeper through the module with policy caps, interval, slippage
   bound and a post-action liquid-reserve floor (`Module :235-295`). Optional idle swap uses owner/keeper-supplied price
   limit and min-out.
4. **Fees.** Every share or position change first collects LP fees and crystallises adapter yield above a high-water
   mark (`_collectFees`, `:845-861`; `Module :97-145`). Protocol cut ≤ 20% to `feesOwed`, claimable by anyone to the
   policy recipient. The rest stays in NAV for all holders.
5. **Withdraw** (`:601-721`): pro-rata in kind across idle, adapters and liquidity, each leg isolated; complete
   delivery needs no mark; incomplete delivery needs a fresh mark and burns only the delivered fraction. Not pausable.

Interface checks: units are raw token units throughout; valuation floors (`MWMarketValuation.quoteValueRaw`), share
mint floors, partial-exit burn ceils — all holder-favourable. Adapter `withdraw` is "never revert" by contract; the
engine additionally try-wraps it on exits. `_adapterAssets` is fail-closed (`:837-843`), so **an unreadable lender
blocks all deposits and all exits** (documented for the Aave market).

Unstated assumptions:
- **The mark must track the real price, or the market self-locks.** With a fixed mark and a 5% band, once the real
  price drifts more than 5% every deposit, deployment, recenter and incomplete exit reverts
  (`_assertPoolSpotNearMark`). Base Sepolia's first engine died this way (`StaleMark`). All deployed markets except
  `0x582e…` use fixed one-year marks.
- **Keeper value caps are computed at the mark** (`Module :220-233`), not spot; harmless while the band holds.

### (b) Opening → engine — works mechanically; three trust gaps

`setHook` → `commit` (team tokens in; pool initialised at the named price; hook refuses other initialisers) →
`setEngine` (admin binds engine + adapters + guardian, engine activated, `Opening :173-192`) → `pair` (hard cap,
per-wallet cap) → `close` → `_open` deposits matched USDC + team tokens at the named price, deploys everything
full-range, splits shares by value (`:235-258`). Backers `claim`; team `claimTeam` after `unlocksAt`.

Checked and consistent: the engine's owner is the opening, so keeper configuration is impossible
(`keeperConfigure` requires `owner()`); full range means `recenter` can never fire; mint-only-to-opening plus
in-mix `add` makes the spot mark safe for new issuance (as the spec argues).

Gaps:
1. **The 90-day lock locks LP shares, not the team's token float.** Nothing limits the team (or insiders) selling
   tokens they hold outside the opening into the pool after `_open`. The community's USDC is the only counter-side,
   so a dump converts backers' USDC into the team token while the team's locked shares are, if anything, protected.
   This is the main economic risk of the product and it is not stated in the spec's "Accepted limits".
2. **The admin is not "setup only".** `setEngine` checks engine identity, ticks and owner, but not `policy`,
   `principalCap`, `minInitialContribution`, `maxPositionBps` or the adapters' code (`:179-185`). Consequences:
   - The engine's `MintwareMarketPolicy` owner (in `DeployMarketOpening.s.sol:87` that is the admin) can set a 20%
     protocol fee on the pool's trading fees and adapter yield (48 h delay). The spec says "no fee redirect".
   - A `principalCap` or `minInitialContribution` that the match cannot satisfy makes `_open` revert forever; refunds
     then wait 14 days for `abandon`.
   - The guardian (chosen by the admin) can pause the engine at close, which blocks `_open` and forces refunds after
     14 days — a veto. After opening, only the 30-day auto-heal can unpause, because the opening (owner) has no
     `unpause`; the guardian can re-pause indefinitely, freezing `add` (exits remain open).
   - Adapters are only checked for `asset()`/`vault()`; a malicious adapter receives custody of deposits.
3. **The hand-off never leaves the opening pool.** After open, the market keeps the opening hook forever: fixed 1% fee,
   no oracle, and **pool spot remains the engine's mark** (`OpeningHook :105-116`). That is acceptable only while all
   minting stays in-mix through `add`; it means an opened market never "graduates" into a normally-marked engine.

Divergences from the owner model stated in the brief: code uses a **hard cap, first come** (no pro-rata allocation),
and **fees accrue to team shares too** (spec: "Trading fees are shared pro-rata, team included"), whereas the brief
says the community earns fees while the team is locked. The spec documents the owner decision of 2026-12-18; confirm
which is intended.

### (c) RWA: wrapper ↔ owned pool ↔ engine — coherent, with mark provenance as the weak link

Install (`DeployRwaOwnedPool.s.sol`): verify official `PermissionsAdapterFactory` + adapter, deploy hook (CREATE2-mined),
`pinPoolKey`, `initAppraisal`, owner initialises the pool within the core band, deploy the owned engine (validates
hook, adapter mapping, pool id, `OwnedPool :21-35`), `setVault`, bind idle adapters, activate.

Custody: PoolManager holds virtual adapter units; engine and adapters hold the underlying (or the wrapper). Settlement
funds the adapter and calls `wrapToPoolManager` with exact-transfer checks (`MWV4Settlement :40-58`). Consistent with
the doc's "never sort again" rule (Core `:173-176`).

Permissions: new shares need LP permission for engine and recipient (`OwnedPool :42-44`); shares are non-transferable;
removal and fee collection ignore permission and freshness (hook `beforeRemoveLiquidity` checks only the vault).
Exit recipients are not checked by the engine; a non-allowed recipient makes the property leg fail, which turns the
exit into an incomplete one that needs a valid appraisal-plus-grace mark, so after grace expiry the holder must name
an allowed recipient to exit.

Weak links:
- **The mark is whatever the keeper posts.** `postAppraisal` takes a tick, an observation time and a report hash
  (`MintwareRwaAppraisalHook.sol:335-370`). Steps, cadence and rolling 24 h drift are bounded, but there is no appraiser signature,
  attestation or second source. The keeper key is effectively the price oracle for deposits.
- **Owned shares can never be collateral** (non-transferable by design). If credit is to sit on RWA, the collateral
  has to be the wrapper token or the underlying, not the engine share.
- The wrapper's own allowlist/issuer rotation duplicates permission logic that the PermissionsAdapter and the issuer
  already enforce; three lists must stay in sync for a holder to be able to receive, trade and exit.

### (d) Earn ↔ adapters ↔ refill gateway — works; two assumptions

`MintwareYieldVault.deposit` → supply min(amount, `maxSuppliable`) to the adapter, swallowing failure (`:262-276`).
`withdraw` burns cost-measured shares and reverts if short; `redeem` / `gatewayRedeem` pay what is obtainable and,
after RWAPAY-01, cut the payout rather than socialise a source surcharge (`:230-243`). Gateway `refill` caps delivered
assets per member and globally per UTC day, redeems only to the member's own 48 h-registered buffer (`Gateway :95-124`).

Interface match: `IYieldVault` matches the vault's `gatewayRedeem`/`registerDestination`/`convertToShares`. The vault
checks `adapter.asset()` but not `adapter.vault() == this` (it relies on the adapter's `onlyVault` to fail closed).

Assumptions:
- **Gateway caps assume 6-decimal assets.** `DEFAULT_REFILL_CAP = 1e9` and `MAX_REFILL_CAP = 1e12` are raw units
  (`:18-19`); on an 18-decimal asset they are dust.
- **Relayer authority is wide and role grants are instant.** Any `RELAYER_ROLE` holder can redeem any member with a
  registered buffer up to the cap, at any time; `DEFAULT_ADMIN_ROLE` can grant that role with no delay, while cap
  increases wait 48 h. Funds only ever go to the member's own buffer, so this is a liveness/consent issue, not theft.
- The engine also lends idle cash (WBTC/USDC → Aave). "Earn is separate from LP" holds for products, but lending risk
  is inside the LP engine too.

### (e) Rewards — does not compose with anything current

`registerVault` (allowlisted) → `fundFees` (anyone) → `closeEpoch` (oracle-signed root, totals ≤ funded pot) →
`claim` → `sweep` after expiry + paused time. The contract is internally consistent (invariants exist), but no current
contract or job funds it or produces its inputs (see 1g).

---

## 3. Roles and trust

**T3 follow-up (2026-12-19):** the table below is the assessment baseline. Current-source ownership,
auto-heal delays, adapter exit caps and gateway grants are now specified in
[the canonical roles table](../../../.claude/rules/smart-contracts.md#roles-and-governance-t3-2026-12-19).
No existing deployments were changed.

| Contract | Role | Powers | Delay | Notes / inconsistency |
|---|---|---|---|---|
| Engine (all variants) | owner | bind adapters once, activate, allocate/recall idle, deploy liquidity incl. idle swap, unpause, set guardian, **set max pause duration (0 disables auto-heal)**, propose keeper | none (keeper 48 h) | `Ownable` **single-step, renounce enabled** (ENGINE-05, not fixed). Opening engines: owner = opening contract |
| Engine | guardian | pause deposits/allocation/deploy/recenter (never withdraw, harvest, claimFees) | instant | 30-day auto-heal by anyone unless owner set it to 0 |
| Engine | keeper | bounded allocate/deploy via module; direct `recallIdle` | caps from policy | identity change 48 h; bounds tightened instantly |
| Engine | anyone | `harvest`, `recenter` (bounded), `claimFees` (to policy recipient), withdraw own shares | — | |
| `MintwareMarketPolicy` | owner ("must be a Safe") | protocol fee ≤ 20% + recipient, keeper caps, reserve seat | loosen 48 h, tighten instant | Ownable2Step, renounce disabled. **One owner per chain governs fees of every engine and every Earn vault bound to it** |
| Mark sources | Chainlink ratio | none (immutable) | — | sequencer check |
| | RWA appraisal keeper | post appraisal (step, cadence, 24 h drift bounded) | rotation 48 h | **sole price input for RWA deposits**; no signature/attestation |
| | Opening hook | none — reports spot | — | |
| | Fixed test mark | none | — | stale after drift → market locks |
| `MintwareRwaAppraisalHook` | owner | pin pool, set vault once, config (48 h after bind), liquid config (48 h), resume trading, set guardian | 48 h | Ownable2Step |
| | guardian | pause trading | instant | removal/collection never gated |
| `MintwareRwaWrapper` | issuer | allowlist add (48 h), remove/freeze (instant), pause requests, fulfil redemptions, rotate issuer (48 h) | mixed | |
| `MintwareIdleYieldAdapter` | owner | set vault once, deposit cap | instant | Ownable2Step |
| `MintwareERC4626YieldAdapter` | owner | set vault once, **per-block withdraw cap** | **instant** | can throttle every exit; risk-increasing for holders yet untimelocked |
| `AaveV3YieldAdapter` | owner | set vault once, **per-block withdraw cap** | **instant** | **single-step Ownable, renounce enabled** — the self-audit's "every adapter uses Ownable2Step" is not true for this one |
| `MintwareMultiVenueYieldAdapter` | owner / curator | venues, weights, caps instant; trust 48 h | mixed | |
| `MintwareYieldVault` | owner | pause deposits, set gateway once, bind fee policy once (empty vault) | instant | `Ownable` single-step |
| `MintwarePaymentGateway` | admin / relayer / pauser | grant roles (**instant**), caps (loosen 48 h), refill, pause/unpause | mixed | pauser can also unpause; no auto-heal |
| `MintwareWeightedDistributor` | owner / oracle / registrar | registrars, pause, oracle rotation (48 h), sign roots | mixed | single-step Ownable |
| `MintwareMarketOpening` | admin | set hook, set engine (+ adapters, guardian, implicitly policy and caps) | once | effectively a **veto + fee lever** via guardian and policy (section 2b) |
| `AIAttribution` | owner / oracle | registry config, campaigns; oracle rotation 48 h | mixed | Ownable2Step |

Consistency verdict: the *intent* is uniform (fast pause, slow loosening, exits never gated), and exits really are
never owner-gated in the engine. The *implementation* is not: three ownership styles, renounce enabled on the most
powerful contracts (engine, Aave adapter, Earn vault, distributor), and two exit-throttling levers (adapter per-block
caps, `setMaxPauseDuration(0)`) that skip the 48 h rule the policy applies everywhere else.

---

## 4. Invariants — what the suite should hold and what is tested

**T9/T9b/T9c follow-up (2026-12-20):** T9 stopped on a failing strict E3 spot round trip. T9b/T9c's Core
rounding change, additional invariant suites and current verification status are recorded in
[the canonical testing notes](../../../.claude/rules/testing.md#t9bt9c-rounding-and-invariant-suites-2026-12-20).
The table below remains the historical assessment baseline.

Forge (non-fork) results: see "Test run" at the end of this section.

| # | Invariant | Tested by | Status |
|---|---|---|---|
| E1 | Exit never pays a holder more than their pro-rata claim; remaining holders' NAV/share never falls on exit | `market-engine/MarketEngineInvariant.t.sol:371` (I1), `audit-2026-10-31/PartialExit.t.sol` | fuzzed |
| E2 | Deposit never dilutes existing holders **at the mark** | `MarketEngineInvariant.t.sol:307,372` (I2) | fuzzed |
| E3 | Deposit→withdraw round trip never profits **at pool spot** (ENGINE-01) | `market-engine/MarketEngineEntryMark.t.sol` (unit) | **not fuzzed** — I2 still measures marked NAV, and the handler re-syncs the mark to spot after swaps (`:183,326-327`) |
| E4 | Fees conserve; protocol fee never reduces principal; adapter yield fee only above HWM | `:360`, `MarketEngineYieldFairness.t.sol:64`, `MarketEngineFee.t.sol` | fuzzed |
| E5 | NAV ≤ marked assets held | `:373` (I6) | fuzzed |
| E6 | Keeper cannot block exits; rolling caps and reserve floor hold | `:376-377`, `MarketEngineKeeper.t.sol` | fuzzed |
| E7 | Reserve seat caps hold on every inflow; exits ignore reserve terms | `MarketEngineReserveInvariant.t.sol:80-81` | fuzzed |
| E8 | Exits survive stale mark / frozen token / illiquid adapter | `audit-2026-10-31/StaleMark.t.sol`, `audit32/ExitAvailabilityReview.t.sol`, Core unit tests | unit |
| E9 | Engine invariants hold with **real** adapters (Idle/4626/Aave/MultiVenue) | invariants use `EngineTestAdapter` mocks; real adapters only in unit (`MultiVenueEngine.t.sol`) and fork tests | **gap** |
| E10 | Owned-pool engine and opening engine satisfy E1–E7 | `rwa/OwnedPoolEngine.t.sol` (31 unit incl. regressions), `opening/MarketOpening.t.sol` (27×2 unit) | **no invariant suite for either variant** |
| O1 | Opening escrow conservation: quote held = Σ paid − refunds until open; Σ claimed shares ≤ communityShares; team tokens fully returned or deposited | `MarketOpening.t.sol` (unit) | **not fuzzed** |
| H1 | Appraisal moves bounded per step, interval, rolling 24 h absolute drift | `audit-2026-10-31/RollingDrift.t.sol`, `OwnedPoolRegressions` | unit |
| H2 | Swaps never end outside the spec band except gap-closing | `OwnedPoolEngine.t.sol`, `LiquidHook.t.sol` | unit |
| Y1 | Earn: claims backed; other holders' claims never fall on an exit; supply = Σ balances | `payments/MintwareYieldVaultInvariant.t.sol:95-102` | fuzzed |
| Y2 | Earn redeem bears its own source surcharge (RWAPAY-01) | `MintwareYieldVaultRedeemSurcharge.t.sol` | unit |
| G1 | Gateway daily ledgers ≤ effective caps; refills only to current destination; other claims protected | `payments/MintwarePaymentGatewayInvariant.t.sol:127,145` | fuzzed |
| A1 | Adapters: no free value, `totalAssets` not overstated, withdraw never reverts | `invariant/adapters/ERC4626AdapterInvariant.t.sol`, `MultiVenueAdapterInvariant.t.sol` | fuzzed (4626, MultiVenue); **Aave and Idle not fuzzed** |
| W1 | Wrapper conservation, queues, reserves, backing | `rwa/MintwareRwaWrapperAsyncInvariant.t.sol` | fuzzed |
| D1 | Distributor conservation; claims ≤ funding | `MintwareWeightedDistributorInvariant.t.sol` | fuzzed |
| P1 | Policy timelock/tighten properties | `audit32/PolicyInvariant.t.sol` | fuzzed |
| S1 | Every engine variant stays under EIP-170 | `MarketEngineSize.t.sol` | unit |

Missing entirely: a cross-contract invariant that the engine's shares remain redeemable for ≥ their spot value under
an adversarial swapper with a lagging mark (E3 fuzzed); opening escrow and split (O1); owned-engine fuzzing with the
appraisal hook in the loop; Aave and Idle adapter invariants; static analysis (no Slither/Aderyn run on this commit,
per the self-audit's own coverage limits).

**Test run (this assessment, current source, every test outside `test/fork/*`):** **493 passed, 8 failed, 0 skipped.**
The full run finished late; output is in `/private/tmp/claude-501/s/136875974521/scratchpad/forge-test.txt`.
- Every product suite passed, including:
  - market engine: core 16, entry mark 3, fee 14, keeper 10, reserve 10, invariant 9, reserve invariant, yield fairness, size;
  - policy and policy invariants; all adapters plus their invariants; distributor and its invariant;
  - opening 54; Earn and refill 36; RWA 97;
  - the October regressions: partial exit 8, recall surplus 2, rolling drift 5, stale mark 1.
- The 8 failures are all self-audit proof-of-concept tests. They assert the pre-fix exploit still works, so on fixed
  code they should fail:
  - ENGINE-01 ×2: a round trip returns 98.68 against the 101 the test needs to show a profit.
  - ENGINE-02: a stranger's recall is refused (`OwnableUnauthorizedAccount`).
  - ENGINE-03: the awkward token leg is delivered.
  - RWAPAY-01 ×3: the surcharge is not charged to the other holder.
  - RWAPAY-07: the sweep is refused (`EpochNotExpired`).
  They are direct evidence the fixes hold on current source. Flip or delete them so the suite runs green.
- Not run: the fork suites, because they need RPC.

---

## 5. Deployment truth

The self-audit fixes landed in `ec6c64894` and `c72c6b871` on **2026-12-18** and changed
`MintwareMarketEngineCore`, `MintwareYieldVault`, `MintwarePaymentGateway`, `AaveV3YieldAdapter`, `MintwareRwaWrapper`
and `MintwareWeightedDistributor`. The lifecycle module last changed on 2026-12-14; this build reproduces its pinned
runtime hash `0x28815e2f…2172` and matches the checked-in creation hex.

| Deployment | Date | Source vintage | Needs redeploy? |
|---|---|---|---|
| Base Sepolia `MintwareMarketEngine` `0x582e…` (Chainlink mark) | 2026-12-14 | pre-ENGINE-01/02/03 | **yes** (exploitable mark/spot round trip, public `recallIdle`) |
| Base Sepolia lending engine `0x2EF1…` + Aave adapter `0x19C4…` | 2026-12-16 | pre-fixes (engine and Aave `maxSuppliable`) | **yes**, and adapters are fixed per engine so both go |
| Robinhood testnet engine `0xC5d4…` + module `0x11Ef…` | 2026-10-31 | pre-Dec module and pre-fix core | **yes** |
| RWA owned engine `0xf47c…` + module_v3 `0x84Bd…` (hash `0x9fb6…`) + hook `0x2109…` | 2026-10-31 | pre-Dec module, pre-fix core | **yes** (whole install) |
| Opening example (engine `0xcf26…`, opening, hook) | 2026-12-18, block 73,479,923 | likely post-fix (merged after the fixes) | unverified — runtime hashes in `deployments.json` include immutables, so I could not compare without RPC |
| `AgentParkVault` `0xEa2d…` (`MintwareYieldVault`) | not recorded | pre-RWAPAY-01 | yes |
| `0x09cd…` (`EthCollateralVault` = `MintwareYieldVault`) | Aug 2026 | **source deleted/rewritten** (old YPN v1 vault) | retire; `STATE.md` says org treasuries read `MintwareYieldVault` via `lib/org/treasuryReader.ts` — check which address it reads |
| `MintwareTestRwaWrapper` `0xf41A…` | 2026-12-15 | pre-RWAPAY-06 | yes, before any real issuer use |
| `MintwarePaymentGateway`, `MintwareWeightedDistributor`, `MultiVenue`, ERC-4626 adapter | — | — | not deployed |
| `MintwareEthSettlement`, `MintwareTreasuryVaultFactory`/`Registry`/deployers, `MWAmAuction` | Aug 2026 | source deleted | marked `testnet`, not `deprecated` — record drift |
| `AIAttribution` v3, Base mainnet | 2026 | separate repo dir | no change |

---

## 6. Fit to the intended model

| Model statement | Code | Fit |
|---|---|---|
| Non-custodial | Users hold transferable engine shares (owned: non-transferable); exits unpausable and owner-independent | **matches** for exits; custody of adapters is owner-chosen and adapters are full-custody trust |
| One engine **per asset** | One engine **per pool** (pair + fee tier + hook) | diverges in naming; an asset with two pools needs two engines and two share tokens |
| Engine = liquidity + **collateral + credit** | Liquidity (+ idle lending via adapters). **No borrowing, collateral, liquidation or credit code anywhere in `src`.** Off-chain `lib/agentic/credit/*` only monitors external Morpho positions | **missing.** Shares have no on-chain price feed usable by a lender (`totalNav` reverts on a stale mark; not ERC-4626; two-asset). Owned RWA shares are non-transferable so cannot be posted at all |
| Third-party pools hookless, engine just LPs | `MintwareMarketEngine` with `hooks == 0` | **matches** (it also accepts the liquid-mode RWA hook) |
| Pools Mintware owns always carry our hook | Owned RWA → appraisal hook; openings → opening hook; liquid mode exists but undeployed | **matches**, but there are already two unrelated hook contracts and a third combination (permissioned asset opening) is needed and impossible without merging rule sets — V4 allows one hook per pool |
| Engine = capital, hook = pool rules | Mostly. The hook is also the **mark** (RWA appraisal, opening spot), and the engine carries pool-rule logic (spot-band gate, recenter) | **mostly** |
| Opening: escrow, pro-rata, 90-day team lock, community earns fees while locked | Escrow ✓, **hard cap first-come** (not pro-rata), lock ✓ on LP shares only, **team earns fees too**, no team-float control | **partial** (see 2b) |
| New-token mark is a hard gap | Hook reports spot; safe only for in-mix issuance; the market never graduates to an independent mark | **acknowledged gap, unresolved** |
| Earn = single-asset lending, separate from LP | `MintwareYieldVault` ✓; but the LP engine also lends idle via Aave | matches as products |
| Card via prefunded wallet + gateway refill | Gateway refill-only, not deployed | matches design |
| `MintwareWeightedDistributor` is the reward rail | No producer; designed for deleted pair vaults | **does not fit** |
| AIAttribution v3 only mainnet | yes | matches |

What is missing for the model to work:
1. **Mark provenance**: a defined source per asset class — Chainlink-style feeds for listed assets, a *signed*
   appraisal (appraiser key or attestation verified on-chain, not a keeper-posted tick) for RWAs, and a graduation path
   for opened tokens from spot to an external reference.
2. **A collateral surface**: either (i) a transferable, oracle-priced claim (e.g. the RWA wrapper token, or an
   ERC-4626 view over engine shares that returns a conservative min(mark, spot) value and refuses when stale), plus an
   oracle adapter for an external lender (Morpho Blue), or (ii) an on-chain credit module. Today neither exists.
3. **Team-supply discipline for openings** (vesting/sell limits or a disclosed accepted risk).
4. **A reward producer** or the removal of the distributor.

---

## 7. Recommendation — final contract set

Ordered by what unblocks an audit soonest. Sizes are current runtime; effort is rough.

**Keep (audit scope)**
1. `MintwareMarketEngineCore` + `MintwareMarketEngine` + `MintwareOwnedPoolMarketEngine` + `MintwareOpeningMarketEngine`
   (~1,120 lines). Fix ENGINE-05 (Ownable2Step, renounce off). Owned engine has 742 B headroom: move code out before adding anything.
2. `MintwareMarketLifecycleModule`, `MintwareMarketPolicy`, the market libs (`MWMarketShareMath`, `MWMarketValuation`,
   `MWV4PositionMath`, `MWV4TickSpacing`, `MWExactTransfer`, trimmed `MWV4PositionEngine`/`MWV4Settlement`).
3. `MintwareMarketOpening` + `MintwareOpeningHook`, with `setEngine` additionally checking policy (zero-fee or
   opening-owned), `principalCap ≥ 2·cap`, `minInitialContribution ≤ minFill`, `maxPositionBps == 10000`, and adapter
   codehashes (~+40 lines).
4. `MintwareYieldVault`, `MintwarePaymentGateway` (decimals-aware caps; timelocked relayer grants), `MintwareIdleYieldAdapter`,
   `MintwareERC4626YieldAdapter`.
5. `MintwareRwaWrapper` and the **appraisal** half of `MintwareRwaAppraisalHook` (only if RWA is in the first audit).
6. `ChainlinkUsdRatioMarketMark`.

**Merge / reshape**
7. Split `MintwareRwaAppraisalHook` into `MintwareRwaAppraisalHook` (appraisal only) and `MintwareLiquidHook`
   (liquid mode) — or drop liquid mode until an owned liquid pool is planned (~−250 lines from the audited hook).
8. Make engine adapters optional (engine holds cash when unbound) so idle adapters leave the LP path (~+30 lines
   Core, −2 contracts per market).
9. One timelock primitive (`MWTimelockedRiskParams` style) used by policy, gateway, hook, wrapper — later, not blocking.
10. Fold `MintwareV4PoolVault` into Core; drop its vestigial members.

**Delete or park (out of audit scope)**
11. `MWV4HookPermissions` (dead), unused `MWV4PositionEngine`/`MWV4Settlement` functions.
12. `MintwareWeightedDistributor` + `MWTimelockedOracleSigner` + the `vault-weighted-epoch-close` cron — archive
    unless a funded reward rail is decided.
13. `MintwareMultiVenueYieldAdapter` — park until Earn needs multiple venues.
14. `AaveV3YieldAdapter` — replace with the ERC-4626 adapter over Aave's static-aToken wrapper, or bring it to
    Ownable2Step/no-renounce and fork-test it. Either way, decide before the audit.

**Build (to reach the stated model)**
15. Mark provenance: signed appraisal verification for RWA (EIP-712 appraiser signature checked in `postAppraisal`);
    a graduation mark for openings.
16. Collateral surface: conservative share-price view + external-lender oracle adapter, or keep credit off-chain and
    say so in the model.

**Must be true before an external audit**
- Scope frozen to items 1–6 (≈ 4.5–5.5k lines incl. libs) with items 11–14 removed from `src` or excluded explicitly.
- Every deployed engine redeployed from the post-fix source; `deployments.json` drift cleaned (duplicates, deleted-source
  entries marked deprecated); one recorded module hash per chain.
- Role model uniform: Ownable2Step and renounce disabled everywhere; `setMaxPauseDuration` floored/timelocked;
  adapter per-block caps and gateway role grants follow the 48 h loosen rule.
- Opening admin powers bounded on-chain (above) and the team-float risk either mitigated or written into the spec.
- Invariant suites added: E3 at spot, owned engine with the hook in the loop, opening escrow (O1), Aave/Idle adapters;
  engine invariants run once with real adapters.
- Slither and Aderyn run clean or triaged on the frozen commit (Halmos remains blocked on macOS per memory — run in Linux CI).
- A written trust model: who holds owner, guardian, keeper, policy owner, appraisal keeper, issuer, gateway admin and
  relayer on each chain, and which are multisigs.
- Source NatSpec cleaned of retired-product descriptions so auditors do not chase dead paths.

---

## Could not verify

- Opening example and other deployed runtime hashes against current source (immutables embedded; no RPC used).
- `AgentParkVault` deployment date and source vintage (not recorded in `deployments.json`).
- Any live chain state (owners, guardians, policy settings, fees) — no RPC calls were made.
- Fork suites (Aave Sepolia, RWA install, opening fork) — not run.
- Which vault address org treasuries use: `lib/org/treasuryReader.ts` reads a per-org `treasury_vault_address` from Supabase, not a fixed address.
