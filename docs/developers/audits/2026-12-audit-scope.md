# December 2026 contract audit scope

T14 source package, 2026-12-20. This inventory covers the **working-tree source**, including earlier
uncommitted pre-audit tickets, not just HEAD or the assessment's `93624f611` baseline. Freeze a commit
and rerun the commands below before handing the package to an auditor. No contract, deployment or
key was changed for that documentation ticket. T17 (2026-12-21) adds the stock session calendar
and Robinhood stock mark to the inventory. T17e (2026-12-22) simplifies the mark to direct feed reads
under owner decision 9. T18 (2026-12-22) adds session-aware liquid-hook fees and a bounded calendar
reopen lookup; current stock evidence is recorded below.

Read with the [owner decisions and ticket rules](../contracts-pre-audit-plan.md),
[current-source role map](2026-12-role-map.md), and [static-analysis record](2026-12-static-analysis.md).
The [assessment](2026-12-contract-suite-assessment.md) §§3, 4 and 7 are historical motivation; its
old roles, line counts, module hash and test gaps are not the current-source specification.

**Deployment boundary:** current recorded testnet installations predate this source and must be
redeployed as coherent installs before relying on these behaviors. This package does not attest to
live owners, roles, settings or bytecode. Base Sepolia (84532) is the current test target. Mainnet is
an audit-gated target, not a deployment claim; credit remains off-chain.

## In-scope source and measured line counts

All project-owned Solidity under `contracts-v4/src`, except the explicitly parked MultiVenue adapter,
is included below: contracts, abstract bases, interfaces and internal libraries. Counts are physical
lines containing non-whitespace Solidity after stripping comments, including braces/imports/pragmas;
inline code survives, comment-only and blank lines do not. A multi-line comment is not counted once
per interior line. This is a reproducible source-size measure, not compiler statements or audit effort.

Run from repository root (Python 3 standard library only):

```sh
python3 - <<'PYCOUNT'
from pathlib import Path
import re
# Preserve strings (including comment-like text); remove comments but preserve newlines.
tokens = re.compile('"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|//[^\\n]*|/\\*[\\s\\S]*?\\*/')
excluded = {'vaults/MintwareMultiVenueYieldAdapter.sol'}
total = 0
for path in sorted(Path('contracts-v4/src').rglob('*.sol')):
    name = path.relative_to('contracts-v4/src').as_posix()
    if name in excluded:
        continue
    source = tokens.sub(lambda m: '\n' * m[0].count('\n') if m[0].startswith(('//', '/*')) else m[0], path.read_text())
    count = sum(bool(line.strip()) for line in source.splitlines())
    total += count
    print(f'{name}: {count}')
print(f'TOTAL: {total}')
PYCOUNT
```

Paths below are relative to `contracts-v4/src/`.

| In-scope file | Non-blank, non-comment lines |
|---|---:|
| [lib/MWAdapterCall.sol](../../../contracts-v4/src/lib/MWAdapterCall.sol) | 14 |
| [lib/MWAdapterYieldStorage.sol](../../../contracts-v4/src/lib/MWAdapterYieldStorage.sol) | 9 |
| [lib/MWBoundedMarkRead.sol](../../../contracts-v4/src/lib/MWBoundedMarkRead.sol) | 30 |
| [lib/MWExactTransfer.sol](../../../contracts-v4/src/lib/MWExactTransfer.sol) | 48 |
| [lib/MWGuardianPausable.sol](../../../contracts-v4/src/lib/MWGuardianPausable.sol) | 70 |
| [lib/MWMarketShareMath.sol](../../../contracts-v4/src/lib/MWMarketShareMath.sol) | 75 |
| [lib/MWMarketValuation.sol](../../../contracts-v4/src/lib/MWMarketValuation.sol) | 38 |
| [lib/MWPauseDuration.sol](../../../contracts-v4/src/lib/MWPauseDuration.sol) | 30 |
| [lib/MWTimelockedRiskParams.sol](../../../contracts-v4/src/lib/MWTimelockedRiskParams.sol) | 55 |
| [lib/MWV4PositionEngine.sol](../../../contracts-v4/src/lib/MWV4PositionEngine.sol) | 30 |
| [lib/MWV4PositionMath.sol](../../../contracts-v4/src/lib/MWV4PositionMath.sol) | 42 |
| [lib/MWV4Settlement.sol](../../../contracts-v4/src/lib/MWV4Settlement.sol) | 73 |
| [lib/MWV4TickSpacing.sol](../../../contracts-v4/src/lib/MWV4TickSpacing.sol) | 7 |
| [opening/MintwareMarketOpening.sol](../../../contracts-v4/src/opening/MintwareMarketOpening.sol) | 505 |
| [opening/MintwareOpeningHook.sol](../../../contracts-v4/src/opening/MintwareOpeningHook.sol) | 208 |
| [opening/MintwareOpeningMarketEngine.sol](../../../contracts-v4/src/opening/MintwareOpeningMarketEngine.sol) | 51 |
| [payments/IYieldVault.sol](../../../contracts-v4/src/payments/IYieldVault.sol) | 7 |
| [payments/MintwarePaymentGateway.sol](../../../contracts-v4/src/payments/MintwarePaymentGateway.sol) | 208 |
| [payments/MintwareYieldVault.sol](../../../contracts-v4/src/payments/MintwareYieldVault.sol) | 258 |
| [rwa/MintwareLiquidHook.sol](../../../contracts-v4/src/rwa/MintwareLiquidHook.sol) | 418 |
| [rwa/MintwareRwaAppraisalHook.sol](../../../contracts-v4/src/rwa/MintwareRwaAppraisalHook.sol) | 579 |
| [rwa/MintwareRwaWrapper.sol](../../../contracts-v4/src/rwa/MintwareRwaWrapper.sol) | 401 |
| [vaults/ChainlinkUsdRatioMarketMark.sol](../../../contracts-v4/src/vaults/ChainlinkUsdRatioMarketMark.sol) | 102 |
| [vaults/IMarketAdapterBinding.sol](../../../contracts-v4/src/vaults/IMarketAdapterBinding.sol) | 7 |
| [vaults/IMarketAssetMark.sol](../../../contracts-v4/src/vaults/IMarketAssetMark.sol) | 6 |
| [vaults/IYieldAdapter.sol](../../../contracts-v4/src/vaults/IYieldAdapter.sol) | 10 |
| [vaults/MintwareERC4626YieldAdapter.sol](../../../contracts-v4/src/vaults/MintwareERC4626YieldAdapter.sol) | 187 |
| [vaults/MintwareIdleYieldAdapter.sol](../../../contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol) | 92 |
| [vaults/MintwareMarketEngine.sol](../../../contracts-v4/src/vaults/MintwareMarketEngine.sol) | 22 |
| [vaults/MintwareMarketEngineCore.sol](../../../contracts-v4/src/vaults/MintwareMarketEngineCore.sol) | 843 |
| [vaults/MintwareMarketLifecycleModule.sol](../../../contracts-v4/src/vaults/MintwareMarketLifecycleModule.sol) | 531 |
| [vaults/MintwareMarketPolicy.sol](../../../contracts-v4/src/vaults/MintwareMarketPolicy.sol) | 88 |
| [vaults/MintwareMarketRecoveryModule.sol](../../../contracts-v4/src/vaults/MintwareMarketRecoveryModule.sol) | 80 |
| [vaults/MintwareOwnedPoolMarketEngine.sol](../../../contracts-v4/src/vaults/MintwareOwnedPoolMarketEngine.sol) | 52 |
| [vaults/MintwareV4PoolVault.sol](../../../contracts-v4/src/vaults/MintwareV4PoolVault.sol) | 20 |
| [vaults/MintwareMarketSessions.sol](../../../contracts-v4/src/vaults/MintwareMarketSessions.sol) | 322 |
| [vaults/RobinhoodStockMarketMark.sol](../../../contracts-v4/src/vaults/RobinhoodStockMarketMark.sol) | 308 |
| **Total: 37 files** | **5,826** |

T18 reran the count recipe: the total includes the prior Earn change (258 lines), both stock-lane
source files and the session-aware hook. Older runtime/test tables below remain dated T14 evidence.

Third-party `contracts-v4/lib` dependencies (OpenZeppelin, Uniswap v4 core, permissioned periphery,
permissions adapters/factory, routers and Permit2) are dependency trust boundaries, not included in
these line totals or a claim of re-audit. Their Mintware integration remains in scope. Dependency
pins and the separate real-router test profile are recorded in
[rwa-on-engine.md](../rwa-on-engine.md#source-pins-and-routing-proof). Scripts and tests are review
and reproduction evidence, not additional deployed production contracts in the line total.

## Contract responsibilities

**MintwareMarketEngineCore.** Abstract two-asset share ledger and custody engine for one v4 pool.
It values entry conservatively against mark and spot, accounts for fees and adapter yield, manages
liquidity and in-kind withdrawals, and dispatches authenticated callbacks and fixed lifecycle operations.
A complete exit has no price dependency; incomplete value delivery retains an unpaid share claim.

**MintwareMarketEngine.** Concrete engine for a hookless pool or the separately admitted liquid hook.
It validates constructor bindings and pins the lifecycle runtime; its transferable shares represent
one pool portfolio, not a borrowing or collateral facility.

**MintwareOwnedPoolMarketEngine.** Concrete permissioned RWA engine using the appraisal hook and
underlying assets behind virtual pool currencies. Shares are non-transferable; new risk checks
permissions and appraisal freshness. Idle swaps are disabled, while removal and complete exits do
not acquire appraisal or trading-pause gates.

**MintwareOpeningMarketEngine.** Concrete opening-controlled engine that mints only through its
opening, exempts the opening from policy reserve-seat limits, and checkpoints the opening fee ledger
on share changes. It shares the core exit implementation and lifecycle pin.

**MintwareV4PoolVault.** Abstract base holding the PoolManager/pool key, range, liquidity and shared
pause/reentrancy state. It supplies the manager-only boundary inherited by the engine; it is not a
separate user vault or independently deployed product.

**MintwareMarketLifecycleModule.** Fixed delegatecall implementation for setup, activation, recenter,
PoolManager callback work, adapter moves/yield crystallisation, bounded keeper operations, pause-duration transitions and quantity-exit
routing. Stateful entry points reject direct calls; engine wrappers retain caller/product checks.
Its constructor creates the recovery helper, whose runtime is checked before use.

**MintwareMarketRecoveryModule.** Fixed helper for bounded adapter-read probes and quantity recovery.
Operations run in engine context through the lifecycle route, preserving remaining holders’ yield
high-water marks in shared namespaced storage; it is not an upgrade administrator or independent
custodian. Unreadable valuation can select pro-rata asset/source-share delivery instead of pricing.

**MintwareMarketPolicy.** Shared per-chain, per-engine settings for protocol fees (ceiling 20%), fee
recipient, keeper limits and reserve seat. Governance distinguishes tightening from delayed loosening;
its owner therefore affects every bound market and Earn vault, not only a single install.

**MintwareIdleYieldAdapter.** Vault-bound custody adapter holding underlying without lending. Deposit
capacity is owner-controlled; withdrawals have no configured throughput cap, and quantity recovery
pays the holder's fraction of underlying balances.

**MintwareERC4626YieldAdapter.** Vault-bound adapter over an immutable ERC-4626 source with matching
underlying, including Aave static-aToken wrappers or Morpho vaults. NAV uses fee-net redemption
previews, ordinary withdrawals are best-effort and throughput-limited, and quantity recovery can
transfer source shares when redemption is unavailable. It does not certify the external source.

**ChainlinkUsdRatioMarketMark.** Immutable asset/USD divided by quote/USD mark adapter, normalizing
to quote-per-whole-asset WAD and preserving the older observation time. Feed validity, staleness and
sequencer recovery checks constrain admission; it has no local owner or feed-rotation setter.

**MintwareMarketSessions / RobinhoodStockMarketMark.** Bounded governance-maintained UTC weekly/DST/
closure calendar and direct-feed per-token stock/USDG mark. Calendar loosening waits 48 h; ordinary
closure additions need at least 48 h notice. Emergency closures only subtract calendar session-time
totals without extending freshness; the mark no longer consumes those totals. Schedule/removal
proposals expire seven days after ETA. Immutable feeds, absolute bounds, age and quote-mode settings,
L2 sequencer checks, required issuer probes and corporate-action settlement constrain deposits.
Only corporate-action observation/acknowledgment retains state; ordinary prices require no writes.
Required-probe drops wait 48 h with expiry; supported selectors remain inspected. The mark preserves
original source times and never reapplies the issuer UI multiplier. Engine deposits require the
independent spot/mark cross-check; simultaneous wrong feed and pool prices remain an accepted risk,
bounded by engine caps and guardian pause. Complete in-kind exits remain price-free. Neither stock
contract controls custody or exit callbacks. See the [stock-lane specification](../rwa-on-engine.md#stock-lane).

**MintwareMarketOpening.** Team/community escrow coordinating commitment, deadline-based pro-rata
fills, bounded close batches, independent refunds, engine setup, later matched adds and at least a
90-day team-share lock. Its separate two-leg fee ledger assigns lock-period fees to community holders,
with initial-backer bonus eligibility retired on outgoing shares.

**MintwareOpeningHook.** Pool initialization/liquidity gate and lock-boundary fee interceptor, routing
v4 fee claims to the opening. It initially supplies spot as the mark; the opening admin can perform
one irreversible outside-source switch after 48 hours and live compatibility checks.

**MintwareRwaAppraisalHook.** Permissioned RWA pool hook and dated mark using either authenticated
appraiser reports or an admitted outside oracle. It enforces observation freshness, cadence, per-step
and rolling absolute drift, permission checks, swap bands and fees; owner source/config changes follow
the documented delays. Full removal/collection does not require a price.

**MintwareLiquidHook.** Separate open-pool hook with oracle-anchored dynamic fees. Stock marks
select a five-entry session fee/band table and a bounded directional reopen surcharge; unavailable
price/session reads always fail open to fees. Corporate-action pending gates only swaps and follows
the mark signal independently of manual pause. Legacy non-stock marks retain optional unavailable/
outside-band blocking. Bounded outside reads never enter add/remove/fee-collection callbacks.

**MintwareRwaWrapper.** Custody-backed wrapper with issuer-controlled admission/freeze and sync or
async redemption selected at construction. Async fulfilment reserves existing backing for claims;
unfulfilled shares bear losses, and surplus recovery mints only to the fixed fee sink. Native issuer
restrictions and issuer fulfilment remain trust dependencies.

**MintwareYieldVault.** Single-asset ERC-4626 Earn vault over one adapter, with fee accrual and
best-effort redemption. An exiting holder bears its own source surcharge; unpaid shares remain.
Owner pause gates deposits/mints only; a bound gateway may redeem only to the registered destination.

**MintwarePaymentGateway.** Role-controlled refill rail from a member's Earn shares to their delayed,
registered buffer destination. Asset-decimal-aware member/global daily caps bound delivered assets;
it has no merchant settlement or spend-from-NAV facility. Gateway pause never gates direct Earn exits.

**MWGuardianPausable.** Abstract two-step ownership and guardian pause base inherited by engines.
It keeps withdrawals outside the pause gate and supports public timeout recovery; timeout changes
use the pinned module with owner checks and compiler-derived storage position retained in the base.

**MWTimelockedRiskParams.** Abstract numeric proposal/confirmation/cancellation mechanism used by
the gateway. It supplies the 48-hour delay while the inheriting implementation defines validation,
instant-change direction and caller authority; it has no independently held admin role.

**Shared libraries and interfaces.** `MWPauseDuration` supplies timeout transitions.
`MWAdapterCall`, `MWBoundedMarkRead` and
`MWAdapterYieldStorage` supply bounded calls and shared yield state. `MWMarketShareMath` and
`MWMarketValuation` implement shares/value arithmetic; `MWV4PositionMath`, `MWV4TickSpacing`,
`MWV4PositionEngine`, `MWV4Settlement` and `MWExactTransfer` implement position math, alignment,
settlement and exact transfer accounting. `IMarketAdapterBinding`, `IYieldAdapter`, `IMarketAssetMark`
and `IYieldVault` define the cross-contract custody/mark/refill boundaries. None has an independent
operating seat beyond inherited authority described in the role map.

## Trust model

Users trust the immutable install (engine, modules, pool, policy, hook and bound adapters) and the
external token, PoolManager and yield-source implementations. Binding checks are not a proof of
provider solvency, immutable proxy implementation, honest valuation or issuer compliance. Adapters
have full custody of their allocated assets. Deployment review must validate source bytecode,
constructor terms, dependency pins and native custody permissions before activation.

Governance owners choose setup and capital operations; policy governance controls shared fee/risk
terms. Guardians halt new risk, keepers execute constrained operations, and permissionless harvest,
fee claims and recenter have fixed destinations/bounds. Operational automation does not gain owner
powers merely by preparing calldata. The [role map](2026-12-role-map.md) specifies exact delays and
recommended Safe/operational seats, including immediate-power exceptions.

Marks are trusted valuation inputs, not guaranteed realizable prices. Signed RWA appraisers attest
observations; permissionless relayers cannot choose a replacement value. External oracle operators
and governance remain trusted. Opening spot has no independent provenance; outside-source admission
checks compatibility, not independence. Issuers can restrict native asset movement and async wrapper
fulfilment. No source freshness or governance pause is added to a complete in-kind engine exit;
actual delivery still depends on transferable/readable assets and available pool custody.

## Test evidence and the properties asserted

These are executable assertions under each suite's handlers, mocks, bounds and tolerances, not
formal proofs of every possible external token/source. Default Foundry settings are 256 fuzz runs
and 256 invariant runs × 500 calls, `fail_on_revert = false`; individual test NatSpec overrides
(including 64 × 64 campaigns with `fail-on-revert = true`) take precedence. The deep profile increases
budgets. Non-vacuity assertions and explicit realized-exit probes matter as much as the view checks.

Test links below are relative to `contracts-v4/test/`.

| Suite | Property exercised / evidence boundary |
|---|---|
| [market-engine/MarketEngineInvariant.t.sol](../../../contracts-v4/test/market-engine/MarketEngineInvariant.t.sol) | E1/E2/E4/E5/E6: pro-rata exit/deposit fairness at the mark, fee conservation without principal loss, NAV bounded by held marked assets, keeper rolling/reserve limits and exit availability; handler-based campaign. |
| [market-engine/MarketEngineSpotInvariant.t.sol](../../../contracts-v4/test/market-engine/MarketEngineSpotInvariant.t.sol) | E3 strict nonprofitable spot round trips with a lagging mark; incumbent backing and full exits. Uses real Idle/ERC-4626 adapters with modeled sources; does not require synchronizing mark to every swap. |
| [market-engine/MarketEngineReserveInvariant.t.sol](../../../contracts-v4/test/market-engine/MarketEngineReserveInvariant.t.sol) | E7: reserve caps on successful inflows, exits independent of reserve terms; non-vacuity on both operations. |
| [rwa/OwnedPoolInvariant.t.sol](../../../contracts-v4/test/rwa/OwnedPoolInvariant.t.sol) | Owned engine plus real appraisal hook in both currency orders: bounded appraisal/trade/deposit sequences, strict spot round trips, all-holder backing and stale-mark exits. |
| [opening/OpeningInvariant.t.sol](../../../contracts-v4/test/opening/OpeningInvariant.t.sol) | O1: escrow/fill/refund/share conservation, team lock and retained original fee entitlements in both orders; separate refund campaign and terminal claim checks. |
| [invariant/adapters/AdapterFullExitInvariant.t.sol](../../../contracts-v4/test/invariant/adapters/AdapterFullExitInvariant.t.sol) | Real Idle, plain ERC-4626 and fee-bearing ERC-4626 adapters: realized withdrawals back reported value, caps recover across blocks, donation/deposit/withdraw conservation; underlying sources are mocks. |
| [invariant/adapters/ERC4626AdapterInvariant.t.sol](../../../contracts-v4/test/invariant/adapters/ERC4626AdapterInvariant.t.sol) | No free value, no overstated totalAssets and best-effort nonreverting withdrawals under the modeled plain/fee-bearing sources. |
| [payments/MintwareYieldVaultInvariant.t.sol](../../../contracts-v4/test/payments/MintwareYieldVaultInvariant.t.sol) | Y1: claims backed, another holder’s claim does not fall on exit, supply equals tracked balances, including source liquidity limits. |
| [payments/MintwarePaymentGatewayInvariant.t.sol](../../../contracts-v4/test/payments/MintwarePaymentGatewayInvariant.t.sol) | G1: each refill respects effective caps at execution, daily ledgers sum and stay below immutable ceiling, current destination and other-holder protection; 6/8/18 decimals. Later tightening may be below already-delivered amounts. |
| [rwa/MintwareRwaWrapperAsyncInvariant.t.sol](../../../contracts-v4/test/rwa/MintwareRwaWrapperAsyncInvariant.t.sol) | W1: pending/claimable queue and reserve/backing accounting across requests, fulfilment, claims and modeled loss; nonzero request/claim activity. |
| [audit32/PolicyInvariant.t.sol](../../../contracts-v4/test/audit32/PolicyInvariant.t.sol) | P1: fee ceiling and delayed/instant policy transitions under bounded randomized configuration. |
| [market-engine/MarketEngineCore.t.sol](../../../contracts-v4/test/market-engine/MarketEngineCore.t.sol) | Core entry/exit, pause and custody unit regressions; complements stateful accounting campaigns. |
| [market-engine/MarketEngineEntryMark.t.sol](../../../contracts-v4/test/market-engine/MarketEngineEntryMark.t.sol) | Conservative mark/spot entry and nonprofitable round-trip regression; rounding edges also in MarketEngineSpotRounding.t.sol. |
| [market-engine/MarketEngineFee.t.sol](../../../contracts-v4/test/market-engine/MarketEngineFee.t.sol) | Trading/protocol fee accounting and fee recipient behavior; yield high-water-mark fairness also in MarketEngineYieldFairness.t.sol. |
| [market-engine/MarketEngineQuantityExit.t.sol](../../../contracts-v4/test/market-engine/MarketEngineQuantityExit.t.sol) | Price-free recovery from unreadable adapter views, bounded-call/gas behavior and preservation of unpaid claims on unavailable delivery. |
| [market-engine/AdapterFractionExit.t.sol](../../../contracts-v4/test/market-engine/AdapterFractionExit.t.sol) | Pro-rata underlying/source-share quantity delivery, illiquid/fee sources and fraction rounding. |
| [opening/OpeningQuantityExit.t.sol](../../../contracts-v4/test/opening/OpeningQuantityExit.t.sol) | Opening fee checkpoint and share burn remain correct on quantity recovery; undeliverable combined recovery preserves claims. |
| [audit32/ExitAvailabilityReview.t.sol](../../../contracts-v4/test/audit32/ExitAvailabilityReview.t.sol) | Readable-path partial exits and per-leg delivery isolation; complements October PartialExit and StaleMark regressions. |
| [market-engine/MarketEngineGovernance.t.sol](../../../contracts-v4/test/market-engine/MarketEngineGovernance.t.sol) | Engine two-step ownership, guardian/timeout governance and delayed risk increases. |
| [WithdrawCapGovernance.t.sol](../../../contracts-v4/test/WithdrawCapGovernance.t.sol) | ERC-4626 adapter throughput decreases wait 48 h; increases/unlimited are immediate, including replacement/cancellation and owner handoff. |
| [payments/PaymentGovernance.t.sol](../../../contracts-v4/test/payments/PaymentGovernance.t.sol) | Earn ownership and gateway role-grant timing, revoke/cancel and role distinctions. |
| [opening/MarketOpening.t.sol](../../../contracts-v4/test/opening/MarketOpening.t.sol) | Unit/fuzz fills/refunds, setup bounds, team lock, independent fee legs, eligibility, later adds and one-shot guardian in both currency orders. |
| [opening/OpeningMarkSwitch.t.sol](../../../contracts-v4/test/opening/OpeningMarkSwitch.t.sol) | One-way 48 h switch, source orientation/decimals/freshness/band checks, unchanged timestamps, complete exits with bad marks and fuzzed entry fairness (documented raw-unit tolerance). |
| [rwa/OwnedPoolEngine.t.sol](../../../contracts-v4/test/rwa/OwnedPoolEngine.t.sol) | Permissioned custody/settlement, LP and swap access, band behavior and price-independent removal. |
| [rwa/OwnedPoolRegressions.t.sol](../../../contracts-v4/test/rwa/OwnedPoolRegressions.t.sol) | Current-source install/creation-hex and owned-pool accounting/permission regressions. |
| [rwa/OwnedGovernance.t.sol](../../../contracts-v4/test/rwa/OwnedGovernance.t.sol) | Owned-hook/adapter ownership and governance behavior. |
| [rwa/AppraisalSources.t.sol](../../../contracts-v4/test/rwa/AppraisalSources.t.sol) | Signed/oracle functional validation, source-generation/nonce/observation binding, expiry, 48 h changes, cadence/step/rolling drift and complete exits; unit and fuzz, both orders. |
| [rwa/LiquidHook.t.sol](../../../contracts-v4/test/rwa/LiquidHook.t.sol) | Dynamic-fee direction/interpolation/caps, unavailable-mark policy, governance boundaries and liquidity availability; unit and fuzz. |
| [MWBoundedMarkRead.t.sol](../../../contracts-v4/test/MWBoundedMarkRead.t.sol) | Outside-read gas/return-size/ABI bounds and unavailable-result handling. |
| [MintwareERC4626StaticAToken.t.sol](../../../contracts-v4/test/MintwareERC4626StaticAToken.t.sol) | Static-aToken model with funded rebasing yield, fee-net exits, source illiquidity and other-holder isolation; unit and fuzz, not live Aave proof. |
| [payments/MintwareYieldVaultRedeemSurcharge.t.sol](../../../contracts-v4/test/payments/MintwareYieldVaultRedeemSurcharge.t.sol) | Y2: source exit surcharge belongs to the exiting holder, not remaining holders. |
| [payments/MintwarePaymentGatewayRiskParams.t.sol](../../../contracts-v4/test/payments/MintwarePaymentGatewayRiskParams.t.sol) | Delayed effective cap increases and immediate tightening/zero-default handling, clipping and day buckets. |
| [payments/MintwarePaymentGatewayDecimals.t.sol](../../../contracts-v4/test/payments/MintwarePaymentGatewayDecimals.t.sol) | Cap scaling uses underlying decimals, 0–36 supported; malformed/unavailable metadata rejected, immutable cached units; unit and fuzz. |
| [rwa/MintwareRwaWrapper.t.sol](../../../contracts-v4/test/rwa/MintwareRwaWrapper.t.sol) | Synchronous backing, admission/freeze and exact transfers; async queue/fulfilment edge cases also in MintwareRwaWrapperAsync.t.sol. |
| [market-engine/MarketLifecycleDelegateCall.t.sol](../../../contracts-v4/test/market-engine/MarketLifecycleDelegateCall.t.sol) | Stateful direct-call refusal, wrapper authorization, shared storage/pause transitions and checked-in creation-hex guard behavior. |
| [review-t10/T10Pins.t.sol](../../../contracts-v4/test/review-t10/T10Pins.t.sol) | Compiled lifecycle runtime pin, runtime deployed from creation hex and constructor-created recovery runtime consistency. |
| [market-engine/MarketEngineSize.t.sol](../../../contracts-v4/test/market-engine/MarketEngineSize.t.sol) | S1: all engine variants retain ≥1,500 bytes EIP-170 headroom; lifecycle and recovery each fit 24,576 bytes. |

Additional unit/review suites live beside these files, including `review-t4` through `review-t11`,
October partial-exit/recall/drift/stale regressions, valuation, keeper, reserve, adapter and Earn fee tests.
The retained [MultiVenue invariant](../../../contracts-v4/test/invariant/adapters/MultiVenueAdapterInvariant.t.sol)
checks modeled conservation/NAV/withdrawals but does **not** bring that adapter into this audit.
Fork suites require external RPC and are excluded from the required local command. The real Universal
Router integration is a separate `permissioned_router` profile; a passing local command is not evidence
of live routing, issuer onboarding, oracle availability or deployed-source parity.

### Supplemental suite index

These unit/fuzz/review suites support the properties above; passing them is bounded regression
evidence rather than a new universal invariant. Parked-product and symbolic-only targets are labelled.

| Test file | Assertion scope |
|---|---|
| [HookSaltBuffer.t.sol](../../../contracts-v4/test/HookSaltBuffer.t.sol) | CREATE2 candidate generation preserves results with reused memory; long searches keep memory bounded (unit/fuzz tooling evidence). |
| [MintwareERC4626YieldAdapter.t.sol](../../../contracts-v4/test/MintwareERC4626YieldAdapter.t.sol) | Asset/vault binding, two-step ownership, conservative fee-net NAV, source capacity, caps and best-effort redemption. |
| [MintwareIdleYieldAdapter.t.sol](../../../contracts-v4/test/MintwareIdleYieldAdapter.t.sol) | Exact custody, donation-independent principal cap, zero operations, clamped withdrawal and one-time owner-controlled vault binding. |
| [MintwareMultiVenueYieldAdapter.t.sol](../../../contracts-v4/test/MintwareMultiVenueYieldAdapter.t.sol) | Parked: weights/trust/caps, buffer custody, best-effort venue withdrawal and owner/vault controls. |
| [MultiVenueEngine.t.sol](../../../contracts-v4/test/MultiVenueEngine.t.sol) | Parked: engine integration with buffer/healthy venue, trust/revocation and bounded reported NAV. |
| [MultiVenueNavCorruptionPoC.t.sol](../../../contracts-v4/test/MultiVenueNavCorruptionPoC.t.sol) | Parked regression: reported child NAV constrained by principal/yield band while real losses pass through. |
| [audit-2026-10-31/PartialExit.t.sol](../../../contracts-v4/test/audit-2026-10-31/PartialExit.t.sol) | Unpaid value retains shares, failed first token does not prevent readable second-leg delivery, repeated partial exits conserve marked claims (unit/fuzz). |
| [audit-2026-10-31/RecallSurplus.t.sol](../../../contracts-v4/test/audit-2026-10-31/RecallSurplus.t.sol) | Adapter recall rounding surplus remains accounted and does not block liquid exits. |
| [audit-2026-10-31/RollingDrift.t.sol](../../../contracts-v4/test/audit-2026-10-31/RollingDrift.t.sol) | Rolling 24-hour absolute drift charges reversals and expires each move separately; fuzz compares with movement model. |
| [audit-2026-10-31/StaleMark.t.sol](../../../contracts-v4/test/audit-2026-10-31/StaleMark.t.sol) | Complete exit succeeds with a stale mark. |
| [audit-2026-12-lows/SelfAuditLowsRegression.t.sol](../../../contracts-v4/test/audit-2026-12-lows/SelfAuditLowsRegression.t.sol) | Recall authority, zero-transfer token isolation, actual gateway burn events and live-quote wrapper fulfilment floors. |
| [audit32/CallbackTriage.t.sol](../../../contracts-v4/test/audit32/CallbackTriage.t.sol) | Callback/reentrancy and mid-call donation accounting across engine, Earn and parked MultiVenue surfaces. |
| [audit32/EarnSurchargeReview.t.sol](../../../contracts-v4/test/audit32/EarnSurchargeReview.t.sol) | Direct and gateway redemption charge the exiting holder’s source surcharge. |
| [audit32/PolicyFormal.t.sol](../../../contracts-v4/test/audit32/PolicyFormal.t.sol) | Symbolic check_* targets for delayed increases, instant decreases and ceiling rejection. **Not executed by forge test; no Halmos success claimed.** |
| [market-engine/MarketEngineKeeper.t.sol](../../../contracts-v4/test/market-engine/MarketEngineKeeper.t.sol) | Keeper authorization, action/rolling/cooldown/slippage/reserve bounds and policy failure isolation from exits/harvest/recall. |
| [market-engine/MarketEngineOwnedKeeper.t.sol](../../../contracts-v4/test/market-engine/MarketEngineOwnedKeeper.t.sol) | Owned-pool fees and keeper operations use underlying asset ordering/decimals and permissions. |
| [market-engine/MarketEngineOwnedReserve.t.sol](../../../contracts-v4/test/market-engine/MarketEngineOwnedReserve.t.sol) | Owned reserve caps use underlying quote units; permission checks and exits retain intended behavior. |
| [market-engine/MarketEngineReserve.t.sol](../../../contracts-v4/test/market-engine/MarketEngineReserve.t.sol) | Reserve ratio/absolute boundaries, post-transfer checks, delayed atomic identity rotation and exit independence. |
| [market-engine/MarketEngineSpotRounding.t.sol](../../../contracts-v4/test/market-engine/MarketEngineSpotRounding.t.sol) | Strict quote-side round-trip rounding regression at pool spot. |
| [market-engine/MarketEngineValuation.t.sol](../../../contracts-v4/test/market-engine/MarketEngineValuation.t.sol) | Fuzz equivalence of extracted valuation guard. |
| [market-engine/MarketEngineYieldFairness.t.sol](../../../contracts-v4/test/market-engine/MarketEngineYieldFairness.t.sol) | Invariant/fuzz: principal and another holder’s yield are not charged on a holder exit; either exit order around accrual. |
| [market-engine/MarketPolicy.t.sol](../../../contracts-v4/test/market-engine/MarketPolicy.t.sol) | Fee/keeper/reserve direction, recipient delay, engine isolation, ceilings and two-step ownership. |
| [payments/EarnScriptVerification.t.sol](../../../contracts-v4/test/payments/EarnScriptVerification.t.sol) | Deployment/verifier role proposal/application phases and defaults scale for 6/18 and fuzzed supported decimals; offline evidence only. |
| [payments/MintwareYieldVault.t.sol](../../../contracts-v4/test/payments/MintwareYieldVault.t.sol) | ERC-4626 entry/exit, deposit-only pause, illiquidity retaining shares, surcharge and gateway destination checks in modeled scenarios. |
| [payments/MintwareYieldVaultFee.t.sol](../../../contracts-v4/test/payments/MintwareYieldVaultFee.t.sol) | High-water-mark gain/loss/recovery, preview/fee accounting, policy failures and fuzzed fee conservation under suite setup. |
| [review-t10/T10Diff.t.sol](../../../contracts-v4/test/review-t10/T10Diff.t.sol) | Setup/activation/recenter equivalence to frozen reference and module/bridge caller restrictions (unit/fuzz). |
| [review-t11/T11Review.t.sol](../../../contracts-v4/test/review-t11/T11Review.t.sol) | Healthy gas-heavy sources retain priced exits, insufficient probe gas refuses rather than selecting recovery, fraction fairness; documents paused-source delivery limit. |
| [review-t11/T11bReview.t.sol](../../../contracts-v4/test/review-t11/T11bReview.t.sol) | Cold/warm probe thresholds, over-budget recovery, gas-limit versus gas-used distinction and heavy-source yield crystallisation (unit/fuzz). |
| [review-t4/T4Review.t.sol](../../../contracts-v4/test/review-t4/T4Review.t.sol) | Opening reserve immunity, uncapped principal/donation tolerance, independent refunds and correct bonus retirement/fee splits (unit/fuzz). |
| [review-t4/T4bReview.t.sol](../../../contracts-v4/test/review-t4/T4bReview.t.sol) | Opening follow-up: claim/refund ordering, permanent original-unit retirement, retained-original fee solvency and donation-tolerant close (unit/fuzz). |
| [review-t5/T5LiquidDiff.t.sol](../../../contracts-v4/test/review-t5/T5LiquidDiff.t.sol) | Liquid split equivalence for initialization, fee/block/MEV/pause/config behavior and new hook binding; bounded failure-return behavior intentionally differs. |
| [review-t6/T6Review.t.sol](../../../contracts-v4/test/review-t6/T6Review.t.sol) | Functional source validation, oracle convergence, source continuity/expiry, observation ordering and source-generation checks. |
| [review-t6/T6bReview.t.sol](../../../contracts-v4/test/review-t6/T6bReview.t.sol) | Oracle walk/sequencer/convergence boundaries and observations about relay ordering/cadence/drift; does not establish real-world appraisal quality. |
| [review-t7/T7Review.t.sol](../../../contracts-v4/test/review-t7/T7Review.t.sol) | Outside-mark failure resource bounds, complete-exit and fee availability; records incomplete-exit dependency and apply-time spot-band delay. |
| [review-t7/T7bReview.t.sol](../../../contracts-v4/test/review-t7/T7bReview.t.sol) | Exact ABI response sizes/canonical words and a cold ratio provider fitting the bounded mark-read budget. |
| [review-t9/T9SpotRounding.t.sol](../../../contracts-v4/test/review-t9/T9SpotRounding.t.sol) | Spot round-trip nonprofit across decimal/price scales and repeated deposits; unit/fuzz boundaries. |
| [review-t9/T9cLoss.t.sol](../../../contracts-v4/test/review-t9/T9cLoss.t.sol) | Measures conservative rounding loss at ordinary/extreme prices; evidence for the accepted precision limit, not zero-loss guarantee. |
| [rwa/MintwareRwaWrapperAsync.t.sol](../../../contracts-v4/test/rwa/MintwareRwaWrapperAsync.t.sol) | Queue cancellation/fulfilment/reserves, operators, freezes, claims, shortfall order and exact-transfer rollback (unit/fuzz). |

A concurrent T13 review added
[`YieldVaultEmptyDonationFee.t.sol`](../../../contracts-v4/test/review-t13/YieldVaultEmptyDonationFee.t.sol)
during T14 validation. It characterizes Earn bootstrap fee accounting; it is not a universal
no-principal-fee invariant or an accepted-limit decision. Review its disposition as part of source
freeze; passing characterization assertions alone do not establish audit readiness.

## Accepted limits (collected from the product specifications)

These are disclosed boundaries, not findings waived by the auditor. The linked specification remains
the behavioral home; this is the audit package's consolidated index.

- [Market opening accepted limits](../market-opening-spec.md#accepted-limits): only team **engine shares**
  are locked; outside/returned team tokens can be sold. Wallet limits and original-backer eligibility
  are per address, not per person. Constructor allowlists and bounded setup still require implementation
  and source review. Many backers need multiple close calls; tiny fills round to full refunds. Initial
  cap does not cap later NAV/donations/adds. Share/fee dust and orphaned bonus remain unsweepable.
  Bonus eligibility is nontransferable and retires initial units first. External zero-fee policy can
  later impose delayed fees on yield/post-lock trading, but not intercepted lock fees. Post-unlock
  deployment of idle fees at a pushed price can expose a small idle balance. Plain nonrebasing,
  non-fee-on-transfer tokens only. Outside-source choice is trusted and irreversible; swaps can delay
  apply by moving spot outside its admission band. A source failure can stop adds. Incomplete priced
  exits need a fresh in-band active mark; **complete exits do not**.
- [RWA model and price sources](../rwa-on-engine.md#model): native issuer custody/recipient restrictions
  are separate from pool permission flags. Nontransferable engine shares are not collateral. A full
  exit cannot bypass an issuer freeze, unreadable ERC-20 balance, blocked source-share transfer or
  unavailable LP delivery. Incomplete readable exits require the grace mark; incomplete quantity
  recovery rolls back to preserve claims. Signed reports/outside feeds require trusted provenance;
  interface conformance does not prove heartbeat/identity/sequencer correctness. Oracle cache
  convergence takes bounded steps and cannot extend observation expiry; divergence stops new risk.
  [Liquid mode](../rwa-on-engine.md#liquid-hook-split-t5-2026-12-19) charges by pre-swap direction,
  allows a toward trade to cross the reference, has no post-swap band constraint, and may charge maximum
  fees instead of blocking an unavailable mark according to configuration. RWA wrapper async
  fulfilment and native permission controls remain issuer dependencies; no seizure/NFT fallback exists.
- [Smart-contract rules](../../../.claude/rules/smart-contracts.md): complete withdrawals are unpausable,
  in-kind and price-independent, not a promise of immediate underlying liquidity. Finite adapter
  throughput caps can require many transactions; source-share transfer on quantity recovery is not
  subject to that redemption cap. An ordinary exit needs about 1.26M available gas despite about 0.51M
  used; submit `max(estimate, 1_400_000)` and retain larger estimates. Bounded hook reads allow 150k gas
  per call; incompatible providers are unavailable. Best-effort adapter crystallisation has bounded
  gas and may fail independently. Conservative entry rounding costs 0–3 raw quote units in measured
  6-decimal markets; an 18-decimal quote with asset price ≲1e-10 quote has measured ~0.08–0.12% deposit
  loss from WAD precision. Testnet and unaudited status persists until external review and redeployment.
- [Payments/Earn rules](../../../.claude/rules/payments-ypn.md): yield is not guaranteed; illiquid
  redemption leaves unpaid shares. Gateway caps are token quantities, not dollar values, and use
  cached underlying decimals (0–36). Tightening below already-used allowance blocks new refills
  without rewriting historical ledgers. Gateway pause/caps do not gate direct vault exits. Destination
  changes wait 48 h. Bridge/Stripe cards remain pre-enable; this gateway is refill-only and is not
  merchant settlement or spend-from-NAV.

## Compiler, runtime pins and reproduction

The root [foundry.toml](../../../foundry.toml) default profile uses **solc 0.8.26**, **via-IR**, optimizer
**enabled with 200 runs**, **bytecode_hash = "none"**, and **cbor_metadata = false**. Do not use the
unoptimized `test` profile to reproduce deployment bytecode. Remappings and dependency checkouts must
match the repository. Record Foundry version and resolved EVM target with the final frozen artifact;
`evm_version` is not explicitly pinned in this config. T14 used Foundry 1.8.0
(commit `61ae26af36320d4fa1020f7db53785885e29eeb5`); the compiled artifact records
`0.8.26+commit.8a97fa7a` and EVM target `cancun`.

The current lifecycle runtime hash is
`0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1`.
All three concrete engine constructors pass this expected hash to Core, which checks the configured
module's runtime codehash. Lifecycle's recovery getter also checks helper runtime hash
`0xdd76e825da26f108540bda1eb62b63ef5f8765b4ecfbc5793ef37c0d113f1db1`.
The source/installer pin home is [rwa-on-engine.md](../rwa-on-engine.md#canonical-installer).

[`T10Pins.t.sol`](../../../contracts-v4/test/review-t10/T10Pins.t.sol) deploys compiled lifecycle code,
checks the runtime pin and recovery helper, deploys the checked-in
[`MintwareMarketLifecycleModuleV2.creation.hex`](../../../contracts-v4/script/data/MintwareMarketLifecycleModuleV2.creation.hex)
and compares both runtimes.
[`OwnedPoolRegressions.t.sol`](../../../contracts-v4/test/rwa/OwnedPoolRegressions.t.sol) separately
compares that hex byte-for-byte with compiled creation code. The lifecycle delegatecall
suite additionally checks the direct-call guard from that hex. Build metadata is disabled to avoid
remapping discovery changing the pin. If source changes alter these bytes, refresh the hex from
`contracts-v4/out/MintwareMarketLifecycleModule.sol/MintwareMarketLifecycleModule.json`'s
`bytecode.object`, update engine/installer/verifier/rehearsal pins and their tests together using the
existing repository flow, then rerun the size/pin suites. T14 changes no pin or hex. Historical chain
hashes stay historical in `config/deployments.json`; no source pin certifies those installations.

Required local checks (redirect Forge output because the shell hook mangles it):

```sh
bash -c 'export PATH="$HOME/.foundry/bin:$PATH"; forge build --sizes > /tmp/t14-build.txt 2>&1'
cat /tmp/t14-build.txt
bash -c 'export PATH="$HOME/.foundry/bin:$PATH"; forge test --no-match-path "contracts-v4/test/{self-audit-*,fork}/*" > /tmp/t14-test.txt 2>&1'
cat /tmp/t14-test.txt
pnpm context:sync
pnpm context:check
```

`pnpm exec tsc --noEmit` is required when TS/ABIs/scripts change; none changes in T14. The source-size
script above is embedded documentation, not a changed runtime/tooling file. Check EIP-170 for all
production runtimes, not just engines. T14 verification results are recorded below.

## T14 local validation (2026-12-20)

`forge build --sizes` completed successfully with the compiler settings above. No Solidity changed
in T14, so there are no touched-contract size deltas. Current in-scope deployable product runtimes
from that build are listed for the audit handoff; abstract contracts/internal-library stubs are not
independently deployed products. Every listed runtime is below EIP-170's 24,576-byte limit.

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `ChainlinkUsdRatioMarketMark` | 1,915 | 22,661 |
| `MintwareERC4626YieldAdapter` | 7,134 | 17,442 |
| `MintwareIdleYieldAdapter` | 3,682 | 20,894 |
| `MintwareLiquidHook` | 11,899 | 12,677 |
| `MintwareMarketEngine` | 21,846 | 2,730 |
| `MintwareMarketLifecycleModule` | 24,021 | 555 |
| `MintwareMarketOpening` | 20,988 | 3,588 |
| `MintwareMarketPolicy` | 3,699 | 20,877 |
| `MintwareMarketRecoveryModule` | 2,670 | 21,906 |
| `MintwareOpeningHook` | 8,820 | 15,756 |
| `MintwareOpeningMarketEngine` | 22,495 | 2,081 |
| `MintwareOwnedPoolMarketEngine` | 23,028 | 1,548 |
| `MintwarePaymentGateway` | 8,595 | 15,981 |
| `MintwareRwaAppraisalHook` | 22,816 | 1,760 |
| `MintwareRwaWrapper` | 13,752 | 10,824 |
| `MintwareYieldVault` | 10,053 | 14,523 |

The three engines satisfy the additional ≥1,500-byte headroom test. Lifecycle is the narrowest
remaining runtime margin (555 bytes); future code changes must recheck it as well as the engines.
The build emits existing compiler/lint warnings and warnings about `etherscan`/`rpc_endpoints` config
keys; successful build does not mean lint-clean or RPC-verified.

The initial required non-fork/non-self-audit test run passed **885 tests in 113 suites**, zero failures
or skips. The required command was rerun after the concurrent T13 file appeared:
**888 tests in 114 suites passed, zero failures or skips**, including its three characterization tests. No tests were added or changed by T14: behavior is unchanged.
The documented count command was executed and matched every inventory row; all audit-document
relative file links resolve. `pnpm context:sync`, `pnpm context:check` and `git diff --check` pass.
TypeScript validation is not applicable (no TS/ABI/script changes). Fork/RPC, deep and symbolic
campaigns were not run. No broadcasts, keys, deployments or commits were involved.

Open handoff items: freeze the reviewed working tree, resolve concurrent T13 review disposition,
and choose/verify chain-specific Safe and operator addresses before redeployment. `RTK.md` referenced
by the supplied AGENTS instruction was absent from this checkout and its parent directories.

## T17e stock-lane simplification (2026-12-22)

Owner decision 9 removes the stock mark's local movement memory after three repair rounds left
ordinary reopen gaps blocking deposits. `latestMark()` now reads feeds directly; the existing real
engine cross-check, caps and guardian pause govern deposit exposure. The rationale and accepted
simultaneous-wrong-feed-and-pool residual live in the [stock-lane specification](../rwa-on-engine.md#stock-lane).
Only `RobinhoodStockMarketMark` production source changes in T17e. `MintwareMarketSessions`, engines,
hooks, lifecycle/recovery modules, pinned hashes and creation hex are unchanged. No deployment,
config address, UI, TypeScript, checked-in ABI or installer changes.

Removed intentionally: movement-only F4/G1/G2/H1 regressions, `StockMovementSequence.t.sol`, movement
and re-anchor cases in the shared suites, and the entire `contracts-v4/test/review-t17d/` I1 review
suite. These asserted machinery the owner explicitly retired. Earlier stock movement evidence is
superseded by this direct-feed behavior; no movement protection is claimed.

Retained and adapted:
- F1 auto-switch, inclusive pre/post window, strict stock-feed settlement and unannounced/reverted
  multiplier cases now use permissionless `acknowledgeCorporateAction()`. Only F1 action state is
  retained. A regression preserves the acknowledged settle boundary when issuer effective time is absent.
- F2 closure notice, freshness and calendar/expiry cases; emergency closures remain tightening-only
  calendar operations and never extend mark freshness. Calendar source is unchanged.
- F3 independent quote updates on quiet stock feeds, quote validity/absolute bounds, original source
  timestamps, decimals, session/24x7 freshness, sequencer grace, required/optional probes and gas budgets.
- Required-probe drops: authorization, 48 h delay, seven-day expiry including the deadline, replacement,
  cancellation and ownership handoff. Supported selectors remain inspected.
- Real-pool exits while issuer actions, stale/mismatched prices, missing probes, emergency closures or
  engine/hook pauses prevent new risk. Full exits remain unpausable, in-kind and per-leg isolated.

New integration evidence uses a real engine, liquid hook, PoolManager, idle adapters and an actual
v4 swap to the feed price at reopen. Fresh 5% and 20% gaps deposit immediately; fuzzing covers both
up/down gaps. Separate unit/fuzz integration cases require `PoolMarkDeviationExceeded` for feed/spot
disagreement beyond the configured band and preserve user balances and share supply on rejection.
Ordinary direct-read tests also verify that feed updates need no acknowledgment and cannot advance
the corporate-action baseline. All fuzz cases use the repository's 256-run budget.

G3's real-token cold-read fork test is retained unchanged: with `ROBINHOOD_TESTNET_RPC_URL` it uses
the 150,000-gas hook budget and requires caller-side usage below 140,000. F1's real-token fork also
remains opt-in; both self-skip without that RPC. Local F1 and mock cold-read coverage always run.

`forge build --sizes` passes on the final T17e source (existing repository lint/config warnings remain):

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `RobinhoodStockMarketMark` (changed) | 7,791 | 16,785 |
| `MintwareMarketSessions` (unchanged) | 8,718 | 15,858 |

The build also measures the stock fixture contracts: `StockToken` 2,782 bytes, `StockFeed` 626 bytes,
and `HeavyProbeToken` 269 bytes. No pinned module or creation hex changed.

The final required command
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passes **956 tests across
124 suites, zero failures, two skipped opt-in forks** (958 total). Stock coverage is **58 passed,
zero failures, two skipped across nine suites**. The final F1 acknowledgment cases, reopen/spot-band
unit and fuzz integration tests, and existing module/creation-hex pin checks all pass. No live RPC
or deep-profile run was performed.

`pnpm exec tsc --noEmit`, `pnpm context:sync`, `pnpm context:check`, relative documentation links and
`git diff --check` pass. No deployment, broadcast, key operation or commit was performed.

Current authority is in the [role map](2026-12-role-map.md#stock-calendar-and-mark-t17e) and canonical
rules. Verified feed/calendar selection, immutable bounds, action windows, quote mode and issuer
selector requirements remain installation decisions. No production settings are selected by T17e.

## T18 session-aware stock hook (2026-12-22)

Production changes are limited to `MintwareLiquidHook` and a read-only `latestOpen` helper on
`MintwareMarketSessions`. The latter finds actual reopen boundaries even without any closed-session
trade. The stock mark, engines, lifecycle/recovery modules and pinned creation hex are unchanged.
No deployment or configuration address changed. Detailed economics, defaults and operating limits
live in the [stock hook specification](../rwa-on-engine.md#stock-hook-session-fees-t18-2026-12-22);
configuration and pause authority live in the [canonical governance rules](../../../.claude/rules/smart-contracts.md#roles-and-governance-t3-2026-12-19).

The hook discovers the immutable stock calendar/feed mode at construction, applies five session
fee/band profiles with bounded surcharges, and enforces fail-open stock trading despite legacy
blocking flags. Reopening uses calendar time and a post-reopen observation, with a capped toward-only
fee. A positive corporate-action pending signal pauses swaps alone; clearing it automatically resumes
the hook unless manually paused. T17's permissionless corporate-action acknowledgment remains required
for changed multipliers; T18 does not change the mark or perform that transaction inside a swap.

New evidence:

- `stock/StockLiquidHook.t.sol`: session fee interpolation and widths, all five profiles, total/reopen
  bounds and expiry (256-run fuzzing); stale/zero fallback by session; malformed/reverting/exhausted
  outside reads; corporate pause/resume and independent manual pause; stock initialization band;
  pre-initialization config, replacement ETA, ownership handoff, authorization and invalid configs.
- `stock/MintwareMarketSessions.t.sol`: actual reopen boundaries across contiguous open labels,
  holidays, adjacent closures, DST and emergency-closure independence; fuzz comparison with a
  second-by-second reference around reopen. Existing calendar tests remain.
- `stock/StockLiquidHookInvariant.t.sol`: real v4 PoolManager and settlement routers, both feed
  modes, 12 seeded state classes plus randomized time jumps/manual pause. Every action donates LP
  fees, collects a positive amount of both tokens, fully removes the position and re-adds it in the
  same mark/session state. Failures are persisted, and counters/coverage assertions prevent discarded
  reverts or vacuous success. Default campaign: 256 runs × 500 calls = 128,000 actions.

No existing behavior tests were removed or relaxed. The non-stock hook suite and the existing
stock engine integration tests remain the regression boundary for legacy policies and price-free exits.

Final `forge build --sizes` passes (existing repository lint/config warnings remain):

| Changed production contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareLiquidHook` | 15,931 | 8,645 |
| `MintwareMarketSessions` | 8,937 | 15,639 |

The required `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` command passes
**972 tests across 126 suites, zero failures, two existing opt-in fork skips** (974 total).
The new stock liquidity invariant passes **256 runs / 128,000 calls / zero reverts**; all 11 stock-hook
unit/fuzz cases and the existing module-runtime/creation-hex pin regression pass. No live RPC or
deep-profile run was performed.

The session table fits inside the hook; no companion deployment is required. The unchanged stock
mark remains 7,791 bytes. `pnpm exec tsc --noEmit`, context sync/check, relative documentation links
and `git diff --check` pass. No TypeScript, checked-in ABI, script, UI, deployment, broadcast, key or
commit changes were made for T18.

The stock-reference default parameters still require installation/economic review; no production
feed or parameter choice is approved by this ticket. Session/mark liveness cannot guarantee issuer
ERC-20 transfer availability, and entry-direction fees can apply to a trade that crosses the mark.

## Out of scope and optional budget cuts

- `MintwareMultiVenueYieldAdapter`: retained pending an owner decision; not deployed or admitted to
  this audit. Its unit/invariant tests remain in the local test command. Do not install it under the
  resulting audit claim without a separate review. Its roles are documented for boundary clarity.
- `contracts-ai/src/AIAttribution.sol`: separate fundless mainnet product and separate audit scope;
  this package makes no claim about its current live owner/oracle state.
- Archived weighted distributor/oracle-signer base and direct Aave adapter; git history is the archive.
  Credit/collateral/liquidation, Pendle, retired payment rails, frontend/off-chain agents and historical
  fixtures are outside this production Solidity scope.
- **Optional RWA cut — planning estimate ~1,000 lines:** remove the owned engine, appraisal hook and
  RWA wrapper product from the audit/deployment claim together. Shared Core/modules/libraries remain
  in scope for other engines. Permissioned adapter/router integrations would then also be deferred.
- **Optional liquid + Chainlink mark cut — planning estimate ~390 lines:** defer `MintwareLiquidHook`
  and `ChainlinkUsdRatioMarketMark`. This removes their deployment/admission from the audited offer,
  not their source from this ticket. Hookless/opening/RWA paths must not claim those sources audited.
  Constructor imports still compile; a future scope cut must explicitly review reachable shared code.

The estimates above came from the earlier assessment and are **not current measured savings**.
Current measured RWA file total: **1,032 non-comment lines**.
Current measured Liquid + Chainlink file total: **520 non-comment lines**.
Neither optional cut is applied by T14; the complete inventory above is the default audit scope.
