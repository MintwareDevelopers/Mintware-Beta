# Smart contracts

## December 2026 audit package

The current-source audit handoff is [the scope and evidence package](../../docs/developers/audits/2026-12-audit-scope.md)
and [the role map and chain custody targets](../../docs/developers/audits/2026-12-role-map.md).
They include measured non-comment source counts, trust/accepted limits, test evidence, compiler/module
pins, and per-power delays with recommended Safe holders. Current testnet installations predate this
source and require redeployment; these documents do not attest to live role or bytecode state.

## Current product contracts

| Contract | Current behavior |
|---|---|
| `MintwareMarketEngine` / `MintwareMarketEngineCore` | One curated Uniswap v4 pool per engine; one quote-valued `MWMS` share; one- or two-token deposits with minimum shares; resting liquidity band plus per-token adapters; fresh mark and spot-deviation checks for deposits; guarded recenter; pro-rata in-kind withdrawals with minimum outputs. See [`lp-gateway.md`](lp-gateway.md). |
| `MintwareMarketLifecycleModule` | Pinned setup, recenter, callback/keeper support, pause-timeout transitions and quantity-exit routing; constructor creates its codehash-checked recovery helper. |
| `MintwareYieldVault` | ERC-4626 `mwEARN` vault over one yield adapter. Pause blocks deposits/mints only; exits can pay available liquidity while unpaid shares remain. |
| `MintwarePaymentGateway` | Relayer-only Earn-share refill to a member's registered buffer wallet. No merchant settlement or spend-from-NAV entry point. |
| `MintwareIdleYieldAdapter` | Custody-only adapter; assets remain held and do not earn yield. Used by the Robinhood testnet MarketEngine. |
| `MintwareERC4626YieldAdapter` | Shared lending adapter for ERC-4626 sources, including Aave static-aToken wrappers and Morpho vaults. `asset()` must match the engine/Earn underlying; NAV uses fee-net `previewRedeem`, exits redeem shares best-effort. |
| `MintwareMultiVenueYieldAdapter` | Retained; no decision to remove or deploy it. Child venues can use the ERC-4626 adapter. |
| `AIAttribution` v3 | Fundless attestation ledger on Base mainnet; the only current mainnet contract entry. |
| `MintwareMarketOpening` / `MintwareOpeningHook` / `MintwareOpeningMarketEngine` | Current opening source (T7, 2026-12-19): deadline-based pro-rata fills/refunds, bounded batched close, community-only trading fees during the team lock (at least 90 days), bounded engine setup, and one post-open guardian pause with one-day public resume. Original fill positions alone receive the team fee bonus; later adds receive plain pro-rata. Refunds are independently claimable. Opening engines ignore reserve caps and require uncapped principal. The hook starts at pool spot and can switch once to an outside mark after 48 hours; see the spec for admission and exit rules. The recorded example is an older testnet deployment. Spec: `docs/developers/market-opening-spec.md`. |
| `MintwareRwaAppraisalHook` and RWA demo contracts | Appraisal-only permissioned pool hook and dated mark; liquid mode is now a separate contract. Testnet demonstration only; not a production asset or valuation service. |
| `MintwareLiquidHook` | Open-pool oracle-anchored fees, extracted in T5; T18 adds stock-session fees, a bounded calendar-timed reopen surcharge and bounded swap-only corporate-action and issuer-flag pauses (T18b). T18c allows one issuer restart after grace between observed false readings; bounds and limitations live in the stock-lane spec. No issuer permission or appraisal surface. Generic `MintwareMarketEngine` accepts this hook or a hookless pool; owned RWA engines retain the appraisal hook. No deployment recorded. |
| `MintwareMarketSessions` / `RobinhoodStockMarketMark` | T17 stock reference calendar and direct-feed per-token stock/USDG mark. Open stock pools use the generic engine and liquid hook; no stock wrapper. Session-aware freshness, sequencer checks and corporate-action deposit gating; complete exits remain price-free. Specification and operating limits: `docs/developers/rwa-on-engine.md#stock-lane`. No deployment recorded. |

## Engine withdrawal gas (T12, 2026-12-20)

An ordinary withdrawal needs a gas **limit of approximately 1.26M**, despite consuming approximately
0.51M gas. The EIP-150 guard requires the complete 1M exit-decision probe budget to be available;
an undersized limit reverts instead of selecting quantity recovery. Integrators must submit
`max(estimatedGas, 1_400_000)` for engine `withdraw` calls. This is a floor, not an upper bound:
expensive sources, hooks or recovery paths require their larger estimates. The app's market/opening
writes and unsigned journey plans apply this floor without changing payout minimums.

Each adapter's best-effort yield crystallisation can use **up to 5M gas**, including the before/after
NAV reads and adapter withdrawal. It grows beyond the original 700k allowance only while retaining
**3M gas** for the outer operation; lower-gas calls retain the original allowance. This keeps a
failing harvest from consuming the 4M quantity-exit regression's probe and delivery budget. The nested withdrawal uses the remaining bounded
budget instead of the old 500k cap. Failure rolls back only that adapter's harvest. The independent
exit decision probe and price-free complete in-kind exit rules remain unchanged.

## Outside-source reads in hooks (T7b, 2026-12-19)

`MintwareOpeningHook`, `MintwareRwaAppraisalHook` and `MintwareLiquidHook` use
`MWBoundedMarkRead` for outside price reads, asset/quote identity and sequencer admission. Each `staticcall` forwards at most **150,000 gas**, with no automatic output copy. Only exact
32-byte address or 64-byte price/timestamp responses are copied; failures, short/oversized data and
non-canonical address/uint64 words are unavailable. Revert payloads are never copied. The budget leaves
room for composed ratio/TWAP sources with cold underlying-feed and sequencer reads, while limiting gas
forwarded to one optional price read to 10% of the 1.5M complete-exit regression allowance. The existing
ratio-adapter integration tests exercise successful reads through the cap. Adapters exceeding the budget
are unavailable and must be checked before admission; the cap does not certify arbitrary provider
implementations. T18 stock-status reads, one-time stock-config admission and calendar reopen lookup
are documented in `docs/developers/rwa-on-engine.md#stock-hook-session-fees-t18-2026-12-22`;
none enter liquidity add/remove/collection callbacks.

Successful prices and original timestamps are unchanged. Existing freshness, band, appraisal movement
and liquid fee fallback/block policies still apply. Complete exits remain unpausable, in-kind and isolated
per leg. Opening-specific incomplete-exit and apply-delay limits live in
`docs/developers/market-opening-spec.md#accepted-limits`. Core and engines are unchanged by T7b.

## Roles and governance (T3, 2026-12-19)

This table describes current source, not the immutable historical testnet deployments. Every Ownable
contract under `contracts-v4/src` uses OpenZeppelin `Ownable2Step`; `renounceOwnership` always reverts.
`MWGuardianPausable` routes timeout state transitions through the codehash-pinned lifecycle module
using `MWPauseDuration`; owner checks and the storage-slot argument stay inside the base. The engine
fallback does not expose that module entry point. All ten state-changing lifecycle module entry points reject
calls on the module itself via a constructor-initialized namespaced storage flag; delegatecalls use the
engine's unset slot. This keeps runtime bytecode address-independent for the shared codehash pin.
Pure/view helpers remain directly callable. On an instant timeout update, `MaxPauseDurationCancelled`
is emitted only if a proposal (including a pending zero timeout) is discarded, before `MaxPauseDurationSet`.
Explicit cancellation behavior is unchanged. There is no new linked-library deployment dependency.
`transferOwnership` only nominates a successor; that address must call `acceptOwnership`. Nominating
zero cancels the handoff without clearing the current owner. Existing proposals remain available to the
accepted owner, who can cancel them; ownership transfer does not shorten their delay.

| Contract / role | Authority and timing |
|---|---|
| All engine variants / owner | Adapter binding, activation, allocation/deployment, guardian assignment and manual unpause. `setMaxPauseDuration` applies a shorter nonzero timeout instantly; a longer timeout or `0` (disable auto-heal) proposes a change at +48 h. `applyMaxPauseDuration` applies after the deadline; `cancelMaxPauseDuration` cancels. Default stays 30 days. Re-enabling from `0` is instant. |
| Engine / guardian | Instant pause of new risk; cannot manually unpause. Anyone may unpause after the effective nonzero timeout. Pause never gates withdrawals, harvest or fee claims. |
| Engine / keeper | Identity rotation waits 48 h; operations stay bounded by policy. |
| `MintwareMarketPolicy` / owner | Ownable2Step, no renounce; existing fee/keeper/reserve governance remains loosen after 48 h, tighten instantly. |
| `MintwareYieldVault` / owner | Ownable2Step, no renounce; deposit/mint pause and unpause, one-time gateway and empty-vault policy binding. Exits remain unpausable. |
| `MintwareERC4626YieldAdapter` / owner | Ownable2Step, no renounce; one-time vault binding. `setPerBlockWithdrawCap` proposes lower exit throughput at +48 h; `applyPerBlockWithdrawCap` applies, `cancelPerBlockWithdrawCap` cancels. Raising the cap or setting `0` (unlimited) is instant. Moving from unlimited to any finite cap is delayed. |
| `MintwareIdleYieldAdapter` / owner | Ownable2Step, no renounce; one-time vault binding and instant deposit-cap changes. There is no withdrawal cap. |
| `MintwareMultiVenueYieldAdapter` / owner, curator | Ownable2Step, no renounce; existing venue trust delay and curator limits unchanged. Venue caps restrict new lending; there is no per-block withdrawal cap. |
| `MintwareRwaAppraisalHook` / owner | Ownable2Step, no renounce. Select SignedAppraisal/appraiser or Oracle/feed once before initialization; thereafter `proposePriceSource` → `applyPriceSource` waits 48 h, with `cancelPriceSource`. Re-proposing restarts the delay; apply/cancel require the current owner. Config delays remain; age/grace freeze at pinning. Source changes preserve the old checkpoint/expiry and drift/cadence until a new checkpoint. Oracle apply requires a valid live price within one step and the remaining rolling drift budget. |
| RWA hook / registered appraiser | EOA or ERC-1271 signs EIP-712 price/tick, hook, chain, timestamp, validity, nonce, report hash and source generation. No transaction authority required; identity changes use the source timelock. |
| RWA hook / anyone | Relay authenticated initial/subsequent signed appraisals or call `refreshOracle`. Oracle updates clamp to one step; both paths enforce cadence and rolling 24 h drift. Signed times strictly increase and nonces remain single-use per source epoch. Oracle convergence may reuse a still-valid feed time without extending expiry. There is no hook keeper state or rotation API. |
| RWA hook / guardian, owner | Guardian or owner pauses trading; owner resumes. Removal/collection and complete in-kind exits stay available without any mark, including during a source transition. |
| `MintwareLiquidHook` / owner, guardian | Ownable2Step, no renounce. Owner initializes once within the reference core band and sets guardian. Liquid and stock-session configs each apply instantly before initialization, then require owner proposal/confirmation at +48 h; replacement restarts that proposal’s delay and ownership handoff preserves it. Guardian or owner pauses swaps; only owner clears the manual pause. Stock action windows and observed issuer flags independently pause swaps only until their bounded deadlines (T18b); acknowledgment remains required for deposits, never for swap resumption. Anyone can persist issuer-flag observation; first-observation swap semantics and immutable bounds are specified in the stock-lane spec. Stock price/session failures always fall back to fees; legacy blocking flags cannot veto stock swaps. Liquidity add/remove/collection ignore all pauses and mark/session states. Fee policy: `docs/developers/rwa-on-engine.md#stock-hook-session-fees-t18-2026-12-22`; legacy policy/constructor: `#liquid-hook-split-t5-2026-12-19`. |
| `MintwareMarketSessions` / owner | Ownable2Step, renounce disabled. Ordinary closures require start ≥ now +48 h. Emergency closures require start ≥ now and immediately subtract only calendar session-time totals; never extend freshness or change session/navigation queries. The T17e mark no longer consumes those totals. Removal of either kind waits 48 h, bound to interval and closure kind. Weekly windows/DST replacements use content-bound propose/apply at +48 h. All removal/schedule proposals expire seven days after ETA (inclusive deadline); replacement restarts and handoff preserves delays. Arrays/work bounded; no custody/exit authority. |
| `RobinhoodStockMarketMark` / anyone + owner | T17e: direct validated feed reads, immutable feeds/absolute price bounds, session-aware freshness, sequencer and corporate-action checks. Only corporate-action observation/acknowledgment state remains; ordinary feed changes need no transaction. Every engine deposit independently checks pool spot against the mark; caps and guardian pause bound the accepted simultaneous-wrong-feed-and-pool residual. Full exits remain price-free. Operating semantics: `docs/developers/rwa-on-engine.md#stock-lane`. Owner (Ownable2Step, renounce disabled) may drop named required probes after 48 h; supported selectors remain inspected. Proposals expire seven days after ETA; replacement restarts, cancellation clears, handoff preserves ETA. No feed rotation, custody or exit authority. |
| `MintwareRwaWrapper` / issuer | Not Ownable: existing propose/accept issuer rotation waits 48 h; no renounce entry point. Allowlist additions wait 48 h; removal/freeze is instant. |
| `MintwarePaymentGateway` / admin | AccessControl, not Ownable. `grantRole` for relayer/pauser queues a +48 h proposal; `applyRoleGrant` applies and `cancelRoleGrant` cancels. `revokeRole` is instant and clears any pending grant. Role self-renunciation also clears a pending grant. Constructor bootstrap grants and admin-role grants retain their existing immediate behavior. |
| Gateway / relayer | Refill only from a member's Earn shares to that member's registered buffer, subject to caps and pause. |
| Gateway / pauser | Both pause and unpause refills instantly, with no auto-heal. This intentionally differs from the engine guardian; direct Earn exits remain available. |
| `MintwareMarketOpening` / admin; `MintwareOpeningHook` | Opening uses an immutable admin, not Ownable; hook has no owner. After open, that admin alone may propose/apply/cancel the hook's one-way outside mark with a 48-hour delay; replacement restarts it. Apply checks orientation, cached token decimals, source freshness and the engine's exact spot band. The hook preserves source timestamps; no fallback or second switch exists. Engine binding checks fee policy, contribution/uncapped-principal/position limits and constructor-allowlisted adapter runtime hashes. Engine owner is the opening; its guardian slot stays zero. The configured guardian can consume one post-open pause through `pauseEngine`; anyone can `resumeEngine` after one day (or use engine auto-heal). No arbitrary owner forwarding or guardian replacement. |

For the two numeric controls, setters replace pending proposals and restart the full delay; an instant
or unchanged setting clears a pending proposal. Only the current owner may apply/cancel. Gateway role
proposals are independent per role/account, re-proposing restarts the delay, and apply/cancel requires the
current role admin. Already-active grants are a no-op.

Withdrawal caps have no permanent-zero state: `0` is unlimited, every finite cap is positive, and consumed
capacity resets each block. On the readable value-withdrawal path, full exits can take multiple transactions; very small caps can still make them
slow. The T11 quantity path caps only redemption, never the source-share transfer (see `lp-gateway.md`). The 48 h notice leaves the old throughput available before a reduction. Source illiquidity/token
restrictions can still limit delivery independently of the cap; unserved shares remain with the holder.

## Engine lifecycle extraction (T10, 2026-12-20)

`configureAdapters`, `activate` and `recenter` use the pinned lifecycle module through delegatecall.
Engine wrappers retain ownership, reentrancy, pause and product-specific checks; setup remains
owner-only and recenter remains permissionless with the same cooldown, range and spot bounds.
The engine persists adapter bindings and activation after successful validation. Recenter uses
compiler-derived `_activeUnlockHash` and `lastRecenterAt` slots supplied only by its wrapper; the
existing authenticated PoolManager callback persists liquidity and ticks. No inherited storage
layout is duplicated in the module.

Two self-only fallback selectors, `lifecycleCheckSpot()` and `lifecycleCollectFees()`, preserve
Core's virtual price path and fee accounting. External callers receive `InvalidConfiguration`;
the fallback still forwards only the five keeper selectors to the module. The price bridge uses
`_readPrices`, including owned-pool freshness checks, never the more permissive exit-price path.
Recenter rechecks spot/range after fee collection and spot after mutation; failures roll back the
whole operation. These internal bridges do not add entries to the engine ABI.

The unused `poolInitialized()` getter, `PoolInitialized` event and `PoolAlreadyInitialized` error
are removed. These are the only engine ABI removals; no repository consumer used them. Core and
V4PoolVault remain abstract. There is no proxy storage migration: this is new-deployment source,
and historical deployments keep their original code. Current sizes and verification belong in
[`testing.md`](testing.md#t10-engine-headroom-2026-12-20); the installer module pin is documented in
[`rwa-on-engine.md`](../../docs/developers/rwa-on-engine.md).

## Deployment status

MarketEngine and Earn deployments are testnet-only and unaudited; external audit gates real value. The current
deployment record is [`config/deployments.json`](../../config/deployments.json), which also marks retained legacy
deployments as deprecated. Source files or historical deployments do not establish that a feature is current.

## Retired and parked systems

The LP Gateway PositionManager/Staging system and its stage/deploy/harvest/compound/restake mechanics are retired.
Arc/CCTP, Lithic, spend-in-place YPN, Treasury senior/junior issuance, matched launch, lock tiers, and live ULV/JIT/MEV
claims are also retired or parked. MarketEngine V3/JIT is parked. Do not use these as descriptions of the current
product. Dated audit and design documents remain historical records.

T1 (2026-12-19) archived `MintwareWeightedDistributor` and its exclusive `MWTimelockedOracleSigner` base in git history, with their deploy script and tests. `MWV4HookPermissions` and unreachable position/settlement helpers (including `jitRange` and `jitLiquidity`) were removed. The kept libraries retain `modifyAssets` and its `modify` helper, asset settlement, exact-output swap settlement and their payment/receipt helpers.

T2 (2026-12-19) removed `AaveV3YieldAdapter`, its exclusive interfaces, ABI artifact and direct-pool tests. Aave now uses the existing ERC-4626 adapter over a static-aToken wrapper; wrapper shares are static while the wrapper holds rebasing receipts. Unit and fuzz coverage in `MintwareERC4626StaticAToken.t.sol` checks funded rebasing yield, fee-net exits, illiquidity recovery and isolation of another holder's claim. The former direct-pool ENGINE-04 supply-cap tests were removed with the retired implementation; ERC-4626 deposit capacity comes from the wrapper's `maxDeposit`.

## Forge

- Solidity sources: `contracts-v4/src/`
- Tests: `contracts-v4/test/`
- Run `pnpm exec vitest run` for the TypeScript suite; Forge command details are in [`testing.md`](testing.md).

**Deposit rounding (T9c, 2026-12-20).** Core `deposit` values existing holdings with the non-quote spot price
rounded up and the depositor's contribution with the floored price, so a deposit→withdraw round trip never gains at
pool spot (strict invariant `MarketEngineSpotInvariant`). Measured depositor cost: 0–3 raw units for 6-decimal
quotes (all shipped markets). Accepted limit: an 18-decimal quote with an asset priced ≲1e-10 quote loses
~0.08–0.12% per deposit because a WAD price keeps only ~6 significant digits there; valuing existing NAV straight
from `sqrtPriceX96` would fix it if that market type is ever offered (review: `test/review-t9/T9cLoss.t.sol`).
