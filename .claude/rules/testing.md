# Testing

TypeScript tests use Vitest. Forge contract tests are under `contracts-v4/test/`. The generated Vitest suite list
below is derived from source; do not hand-edit it.

## Requested verification commands

- `pnpm exec tsc --noEmit -p .`
- `pnpm exec vitest run`
- `pnpm exec eslint <edited .ts/.tsx files>`

Do not interpret historical test counts in archived reports as current results. Testnet deployment does not mean
contracts are audited; external audit gates real value.

## T13 static analysis (2026-12-20)

The commands, tool versions, reviewed source manifest, finding dispositions and validation results
live in [the T13 static-analysis report](../../docs/developers/audits/2026-12-static-analysis.md).

## T12 hygiene regressions (2026-12-20)

The seven stale self-audit failures are now corrected-behaviour regressions, not expected failures:
`self-audit-2026-12/EngineSelfAudit.t.sol` protects spot value on one/repeated round trips, rejects
unauthorized recall while paused, and delivers the zero-transfer-reverting token on full exit.
`RwaPayFindings.t.sol` and `RwaPaymentsPoC.t.sol` check reduced surcharge payouts, exact share burns,
and preservation of the other holder's claim. No Solidity regression was deleted.
`review-t11/T11bReview.t.sol` now asserts actual fee collection for a healthy 400k-gas ERC-4626 source,
with unit/fuzz gain and fee-rate coverage, principal conservation and no duplicate fee.
The existing quantity-exit unit/fuzz/invariant suites retain their 4M withdrawal limit: larger harvest
allowances reserve gas for the outer operation, so failing reads cannot consume its probe/delivery budget.
`payments/EarnScriptVerification.t.sol` covers pending/matured/applied/revoked role verification,
bootstrap admin roles, and decimal-aware deployment guards at 6/18 decimals and fuzzed 0–36 decimals.
The existing appraisal source suites cover permissionless relay/refresh after removing the keeper API;
the config-timelock regression remains. `MWPauseDuration.PauseDurationNotReady` is the canonical error;
the unused duplicate in `MWGuardianPausable` was removed. Its event declarations remain intentional
engine ABI entries for events emitted via the delegated library. Pool-initialization vestigials were
already removed by T10; historical contract snapshots remain unchanged.
TypeScript coverage checks gas floors and higher estimates in unsigned plans, appraisal preparation,
and NAV preparation without obsolete on-chain keeper reads. Production gas/role facts live in the
smart-contracts, RWA and payments rules; T11 sizes/results below are historical.

Validation: the whole-project `forge build --sizes` passes; the full non-fork/non-self-audit
Forge run passes 885 tests across 113 suites;
the self-audit pattern passes all 13 tests. The unchanged quantity-exit invariant completes
256 runs / 128,000 calls with zero reverts. The normal-withdrawal gas sweep measures a minimum
successful limit of 1,257,031 and 508,787 gas used. Focused TypeScript coverage passes 174 tests,
including the constructor ABI guard; `pnpm exec tsc --noEmit` passes. The edited app hooks retain
three pre-existing `react-hooks/set-state-in-effect` lint errors and one pre-existing ref-cleanup
warning; those unrelated effects were not changed.

T12 production runtime sizes (`forge build --sizes`, optimizer 200/via-IR):

| Contract | Runtime bytes | Change from T11b | EIP-170 headroom |
|---|---:|---:|---:|
| `MintwareRwaAppraisalHook` | 22,816 | −406 | 1,760 |
| `MintwareMarketLifecycleModule` | 24,021 | −3 | 555 |
| `MintwareMarketEngine` | 21,846 | +47 | 2,730 |
| `MintwareOwnedPoolMarketEngine` | 23,028 | +47 | 1,548 |
| `MintwareOpeningMarketEngine` | 22,495 | +47 | 2,081 |

Core and `MWGuardianPausable` are abstract and have no deployable runtime. Current lifecycle pin and
artifact procedure remain in `docs/developers/rwa-on-engine.md`; historical deployment hashes are unchanged.

## T11/T11b unreadable-adapter quantity exits (2026-12-20)

Behaviour and accepted transfer limits are specified in
[`lp-gateway.md`](lp-gateway.md#unreadable-adapter-quantity-exits-t11-2026-12-20).
New coverage:

- `review-t11/T11Review.t.sol`: T11b converts the healthy-source issue into priced deposit/exit
  regressions for 60k–500k valuation gas, including cold/warm storage and 256-run fuzzing with
  deposit non-dilution assertions. Ordinary NAV/deposits/maxWithdrawable are also checked above
  the 1M exit-only budget. The original transaction-gas sweep remains, supplemented by a 500k
  healthy-source sweep at both storage temperatures; every successful exit must avoid recovery.
  `test_LIMIT_paused_source_blocks_entire_exit` asserts atomic rollback on both full and partial
  exits when balance reads and share transfers are paused, and successful exit after resumption.
- `lib/agentic/ops/fee-policy.test.ts`: the T11 failure was a stale T10 allowlist hash, not a live
  snapshot discrepancy. T11b refreshes the allowlist from compiled runtime and checks the artifact
  against the engine constructor pin and checked-in creation hex before testing recognition and
  rejection at a fixed snapshot block. Historical deployed-module recognition remains unchanged.
- `market-engine/AdapterFractionExit.t.sol`: exact source-share quantities under reverting,
  gas-exhausting, 128 KiB and odd-length source valuation reads (256-run fuzz); partial/short redemption,
  exhausted block caps, frozen underlying, failed balance reads, vault/self boundaries, and Idle
  principal/cash conservation (256-run fuzz).
- `market-engine/MarketEngineQuantityExit.t.sol`: exact LP/idle/source-share delivery with either
  or both adapters unreadable; paused exits with an unavailable mark; source-share-only exits;
  unchanged strict deposits/allocation; underlying minimum rollback; combined transfer failure
  rollback; proportional remaining high-water marks. The quantity invariant runs the pinned
  256 × 500 campaign, records failed withdrawals/non-dilution violations outside catch boundaries,
  and requires at least one successful exit. Every quantity assertion uses exact cross-products,
  with no rounding tolerance.
- `opening/OpeningQuantityExit.t.sol`: both currency orders, fuzzed exits through the opening
  share/fee checkpoint during the team lock, with an unreadable adapter, unavailable mark and pause.
  Existing T4/T9 invariants retain their original assertions and budgets.
- `review-t10/T10Pins.t.sol`: refresh the expected lifecycle pin, verify the constructor-created
  recovery runtime and checked-in creation hex, reject substituted recovery code, and enforce both
  direct-call guards. `MarketEngineSize.t.sol` also checks the recovery helper's EIP-170 ceiling.
- `audit32/ExitAvailabilityReview.t.sol` replaces its obsolete assertion that unreadable NAV
  blocks exits with exact quantity delivery/full-burn assertions. Its separate PoolManager-failure
  test is unchanged: T11 does not remove that dependency.
- Existing mock adapters implement the expanded interface; payment mocks explicitly return
  incomplete because Earn does not call quantity exits. Existing readable-path assertions are unchanged.

Runtime sizes with optimizer 200/via-IR (Core and interfaces are abstract):

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareMarketEngine` | 21,799 | 2,777 |
| `MintwareOpeningMarketEngine` | 22,448 | 2,128 |
| `MintwareOwnedPoolMarketEngine` | 22,981 | 1,595 |
| `MintwareMarketLifecycleModule` | 24,024 | 552 |
| `MintwareMarketRecoveryModule` | 2,670 | 21,906 |
| `MintwareERC4626YieldAdapter` | 7,134 | 17,442 |
| `MintwareIdleYieldAdapter` | 3,682 | 20,894 |
| `MintwareMultiVenueYieldAdapter` | 9,893 | 14,683 |

`MWAdapterCall` and `MWAdapterYieldStorage` each have a 3-byte internal-library stub; neither
requires deployment. Core and interfaces have no deployable runtime.

The engine's existing per-leg self-call boundaries use fixed return copies, and delegatecall error
handling is shared, to retain the 1,500-byte engine reserve without relaxing optimizer settings.
The lifecycle module creates the recovery helper automatically; no linked-library setup is needed.
Core remains abstract. No deployment, broadcast, key handling or commit is part of this ticket.

T11b focused verification: **28 tests passed** across the review, adapter/quantity-exit and pin suites,
including the original gas sweep, separate cold/warm 500k-source sweeps, and the 256 × 500
quantity invariant (**128,000 calls, zero reverts**). The cold/warm sweeps are separate tests to
stay within Foundry's per-test gas ceiling without dropping any gas points or assertions.
The unrestricted `forge build --sizes` passed with the runtimes above; the required
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed **876 tests across
110 suites**, with zero failures/skips. The engine-headroom script, context sync/check and
`git diff --check` also passed. No RPC fork suite or deployment was run.

T11b application verification: `pnpm exec tsc --noEmit`, targeted ESLint and all **5 fee-policy
tests** pass, including the compiled-runtime recognition regression. The full `pnpm test` run is
**not green in this sandbox**: 2,507 passed, 603 skipped, 4 failed, with two unhandled local-listener
errors. `console/corrections.test.ts` is denied a tsx IPC listener (`listen EPERM`);
`console/actions-anvil.test.ts` and `console/privy-signing.test.ts` time out after localhost listeners
are denied (`listen EPERM`); `wrapped-market-fork.test.ts` reports Anvil exiting at startup.
These unrelated tests remain unchanged. A full Vitest rerun in an environment permitting local
TCP/IPC listeners is still required; the pnpm-test completion gate is not claimed as passed.

T11 verification (before the T11b follow-up): unrestricted `forge build --sizes` passed. The required
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed **866 tests across
108 suites**, with zero failures/skips. The focused recovery/pin suites passed **20 tests**,
including five 256-run fuzz tests and the 128,000-call quantity invariant with zero reverts.
`pnpm exec tsc --noEmit`, the engine-headroom script, context sync/check and `git diff --check`
passed. A final NatSpec rounding clarification is non-executable; production sizes and both module
pins/creation hex are verified against the resulting source. No fork/RPC suites were executed.

## T10 engine headroom (2026-12-20)

Setup and recenter extraction is specified in [`smart-contracts.md`](smart-contracts.md#engine-lifecycle-extraction-t10-2026-12-20).
`MarketEngineSize.t.sol` and `scripts/agentic/check-engine-sizes.mjs` now require **at least 1,500 bytes**
of EIP-170 headroom in each engine. The Solidity size test also checks the module's EIP-170 ceiling.
Core and V4PoolVault are abstract and have no deployable runtime. Optimizer 200/via-IR settings are unchanged.

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareMarketEngine` | 21,965 | 2,611 |
| `MintwareOwnedPoolMarketEngine` | 23,031 | 1,545 |
| `MintwareOpeningMarketEngine` | 22,614 | 1,962 |
| `MintwareMarketLifecycleModule` | 23,339 | 1,237 |

`MarketLifecycleDelegateCall.t.sol` adds seven tests (four fuzzed): owner-only setup, one-time
adapter binding and exact activation logs, adapter-NAV error preservation, self-only fallback
bridges, direct-call/storage-slot rejection, permissionless recenter at the cooldown boundary
(including pause rejection and exact event data), and atomic rollback of liquidity/range/NAV/shares
when minimum liquidity cannot be met. Existing direct-call coverage also includes setup/activation.
The existing keeper/48-hour governance, owned-pool freshness, opening, callback and exit tests
retain their strictness. Compiled engine ABIs differ only by the three explicitly retired base entries.

T10 verification:

- Unrestricted `forge build --sizes`: passed; the final source-only size check confirms the table above.
- `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'`: **842 passed, 0 failed,
  0 skipped across 101 suites**, using the default build directory and unchanged fuzz/invariant budgets.
- Focused lifecycle suite: **12 passed**, including all six fuzz tests at 256 runs each.
- `pnpm exec tsc --noEmit`, the five `lib/agentic/ops/fee-policy.test.ts` Vitest tests,
  `node scripts/agentic/check-engine-sizes.mjs`, `pnpm context:sync` (six AUTO blocks) and
  `git diff --check`: passed. Default-build module runtime hash and creation bytecode match the
  source pin and checked-in hex exactly.
- No fork/RPC runs, deployments, broadcasts or commits. Historical deployed hashes remain historical.

## T9b/T9c rounding and invariant suites (2026-12-20)

T9c verification is complete. T9's strict spot assertions remain unchanged; the Core valuation change is
specified in [the LP rules](lp-gateway.md). The lifecycle module, codehash pins and checked-in creation
hex have no T9b/T9c changes. There are no deployment, ABI or TypeScript changes in this ticket. The size-check script is aligned
with the EIP-170 test below.

- `market-engine/MarketEngineSpotInvariant.t.sol`: the preserved T9 handler runs with both mock and real
  ERC-4626 adapters, independent marks/swaps, three deposit shapes, spot-value ghosts, backing and
  unusable-mark exits. The strict E3 assertion has no tolerance. Its pinned 256 × 500 budget is unchanged.
- `market-engine/MarketEngineSpotRounding.t.sol` retains the original exact spot regression.
  `review-t9/T9SpotRounding.t.sol` now asserts no gain for scaling, mark-gap and repeated low-price cases,
  plus fuzzed quote/asset/dual deposits with marks below, equal to and above spot, 6/18 decimal
  combinations and both currency orders. Only an explicitly checked
  one-wei zero-share refusal is allowed in the scaling sweep; every larger contribution must execute.
- `rwa/OwnedPoolInvariant.t.sol`: both virtual-currency orderings with the real appraisal hook,
  permissioned router, owned engine and Idle adapters. Test EIP-712 appraisals move independently within
  configured cadence/drift bounds. Checks strict spot round trips, per-leg pro-rata exit limits, full
  exits after appraisal expiry, share conservation and physical/virtual backing. Snapshot-isolated
  redemption of every holder checks actual token deliveries against backing, including stale-price exits.
- `opening/OpeningInvariant.t.sol`: both token orderings, independently tracked retained original shares
  and cumulative fee entitlement, transfers back, later adds, burns, unclaimed positions, team lock and
  unlock, and strict add/withdraw spot round trips. A separate lifecycle campaign drives commitments,
  close versus 14-day abandonment, and refunds; fuzzed stuck openings must refund every backer in full.
- `invariant/adapters/AdapterFullExitInvariant.t.sol`: real Idle and ERC-4626 adapters, both ordinary and
  fee-charging sources. Snapshot-isolated probes compare promises with actual full withdrawals, then
  drain capped balances across blocks. Supply/yield/withdrawal ghosts bound outstanding claims. Idle
  deposit caps may close while exits remain available. Full-exit tests also run as money fuzz properties.

The new owned/opening/adapter campaigns use explicit default budgets of **64 runs × 64 calls**, with
`fail_on_revert = true` on each concrete test contract (Foundry does not inherit the base
function annotations), selected handler actions and deterministic non-vacuity witnesses. The existing
T9 spot and other invariant budgets are unchanged; the deep profile still widens campaigns. Generated
inputs stay inside the documented action domain; unexpected refusals and money-rule failures are errors.

The preserved `MarketEngineInvariant` T9 change keeps swaps independent of mark updates. Its historical
fixed keeper replay still refreshes marks explicitly. Its four-unit fairness ceiling is unchanged;
entry precision changes the share supply, so the replay no longer requires that three units be insufficient.
`MarketEngineEntryMark` now checks holder-favourable issuance and strict spot non-gain instead of unchanged
share counts at mark == spot. Partial-exit and callback regressions use actual pro-rata claims, including
matching the real transfer amount in the failure mock; conservation assertions remain strict and existing
tolerances are not widened. The capped partial-exit test compares against a healthy-recipient control.
The recall-surplus regression selects a nearby share amount that still produces a rounding surplus, and
continues to require that surplus and verify that it stays in backing.

T9c preserved strict minimized regressions for the two-stage spot-price rounding case and an opening
add/withdraw that returned one excess atomic quote unit. The opening handler now keeps escrowed original
eligibility intact when an unclaimed backer transfers/burns received shares, and distinguishes accrued
escrow rewards from rewards currently claimable before `claim()`. Its deterministic regression covers
that sequence. The lowest-price rig bounds raw assets below PoolManager's int128 settlement limit.
The adapter capped-drain bound scales with outstanding assets, including in the deep profile.
The 6/6-decimal low-price campaign uses an admitted ~$0.001 asset. A separate regression asserts the
existing lifecycle refusal when one whole asset is worth less than one raw quote unit (~$1e-9 with a
6-decimal quote); this guard was not changed. 18/18 campaigns reach ~$1e-15 within settlement limits.
At T9c, `MarketEngineSize.t.sol` and `scripts/agentic/check-engine-sizes.mjs` checked the EIP-170
ceiling after the precision correction consumed the former 300-byte reserve. T10 supersedes that
threshold with a 1,500-byte reserve.

Final T9c verification (2026-12-20):

- `forge build --sizes`: passed with optimizer 200 and via-IR. Abstract Core has no deployable runtime;
  the table lists its three concrete engines and the unchanged pinned module.
- `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'`: **830 passed, 0 failed, 0 skipped,
  across 100 suites**. Strict spot campaigns passed at 256 × 500 with zero handler reverts; the new
  owned/opening/adapter campaigns passed at 64 × 64 with zero unexpected reverts.
- `node scripts/agentic/check-engine-sizes.mjs`, `pnpm exec tsc --noEmit`, `pnpm context:sync` and
  `git diff --check`: passed. Lifecycle creation-hex/codehash regressions passed in the full suite.

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareMarketEngine` | 23,360 | 1,216 |
| `MintwareOwnedPoolMarketEngine` | 24,473 | 103 |
| `MintwareOpeningMarketEngine` | 24,006 | 570 |
| `MintwareMarketLifecycleModule` (unchanged) | 19,320 | 5,256 |

No failing money invariant remained at T9c. Its owned engine had only 103 bytes of spare runtime capacity
(the T10 extraction below supersedes these sizes).
The existing below-one-raw-quote-unit entry guard remains as described above; full exits do not depend
on that guard or a usable price. No fork/RPC runs, deployments, broadcasts or commits were made.

## T7b bounded outside reads and CREATE2 buffers (2026-12-19)

`review-t7/T7Review.t.sol` replaces the ISSUE/MEASURE gas observations with complete-exit assertions
under a 1.5M gas allowance in both token orderings: gas-exhausting feeds, large revert data and mocked
oversized successful/reverted responses. A 256-run money fuzz property per ordering compares both
in-kind payouts, share burns and remaining supply against the healthy-feed control. Incomplete-exit
coverage checks unavailable/stale and out-of-band refusal followed by recovery; the apply-delay case
checks that the pending proposal survives.

`MWBoundedMarkRead.t.sol` checks the forwarded gas budget, exact response lengths, canonical uint64 and
address words, missing code and revert handling, plus unchanged valid prices/timestamps (including zero
values, which remain for callers to validate). Appraisal integration checks bounded complete exits and
readiness fallback; liquid integration checks the existing fallback/block policy and liquidity removal.
The Chainlink outage/recovery and opening apply tests now expect `MarkUnavailable` when an outside call
reverts: discarding the provider's revert payload is intentional. Their freshness and recovery checks remain.
The T5 liquid differential suite now asserts that exact revert-data difference against its frozen pre-T5
reference, with a deterministic case and both existing fuzz properties; successful mark values, readiness,
fee/block behavior and callback return/revert comparisons remain unchanged.

All six remaining first-party hook mining loops now reuse one 85-byte buffer, matching the orchestrator's
`DeployWrappedMarket` change. `HookSaltBuffer.t.sol` fuzzes preimage equivalence for successive salts and
checks constant allocation across 100,000 candidates. Candidate order, permission masks, collision checks
and search bounds are unchanged; the same deployer and init code select the same salt. Hook source changes
naturally change init code and may select a different salt. `MarketEngineReserve.t.sol` has only one CREATE2
address calculation, so it needs no buffer refactor. Fork fixtures compile but require RPC to execute.

T7b runtime sizes (`forge build --sizes`, EIP-170 limit 24,576 bytes):

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareOpeningHook` | 8,820 | 15,756 |
| `MintwareRwaAppraisalHook` | 23,222 | 1,354 |
| `MintwareLiquidHook` | 11,899 | 12,677 |
| `MWBoundedMarkRead` (internal library; stub only) | 3 | 24,573 |
| `MintwareOpeningMarketEngine` (unchanged) | 23,786 | 790 |

Core, engines and lifecycle module/pin/creation hex are unchanged by T7b. Recorded deployment hashes
remain historical; no deployment or commit was made.

Validation: the required `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed
**727 tests across 81 suites**, with no failures/skips, at the pinned 256-run fuzz/invariant settings.
The complete-exit regressions enforce the 1.5M allowance inside the test; Forge's reported whole-test gas
also includes setup and is not the withdrawal cost. `forge build --sizes`, `pnpm exec tsc --noEmit`,
context sync/check, deployment-ledger check and `git diff --check` passed. The lifecycle pin and checked-in
creation hex match in the existing regression. Fork suites were compiled, not executed.

## T7 opening mark switch (2026-12-19)

`opening/OpeningMarkSwitch.t.sol` adds 25 cases per token ordering (50 total), including two fuzz
properties per ordering at 256 runs. It covers the admin/open gates, exact 48-hour delay, cancel/reproposal,
one-way routing, apply-time code/orientation/decimal checks, all freshness failures, raw-quote band
boundaries and an engine-specific one-basis-point band. Price movement during the delay cannot install
an incompatible mark; rejection preserves the spot route and pending proposal. Source timestamps pass
through unchanged. Tests exercise adds before/after switching, post-switch stale/out-of-band deposit
refusal, complete exits under stale/reverting/out-of-band marks, paused exits and isolated failed legs.
Existing tests are unchanged.

The band fuzz checks acceptance against the raw-quote formula. The money fuzz checks entrant round-trip
value and incumbent backing at both spot and mark, with an absolute one-raw-quote-unit allowance for the
core's existing NAV flooring (one micro-USDC, independent of position size). Checking each raw token leg
for non-increase would be incorrect because share rounding can shift dust between the two legs.

T7 runtime sizes (`forge build --sizes`, EIP-170 limit 24,576 bytes):

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareOpeningHook` | 8,828 | 15,748 |
| `MintwareOpeningMarketEngine` | 23,786 | 790 |
| `MintwareMarketOpening` (NatSpec only) | 20,988 | 3,588 |

The router lives in the hook; the opening engine adds only a read-only valuation-config view. Core and
the lifecycle module/pin/creation hex are unchanged by T7. Deployment notes retain historical hashes and
record that the example installation remains spot-only.

Validation: the required `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed
**698 tests across 77 suites**, with no failures/skips, including the lifecycle pin/creation-hex test.
`forge build --sizes`, `pnpm exec tsc --noEmit`, context sync/check, deployment-ledger check and
`git diff --check` passed. No commits or deployments were made.

## T6b RWA source regressions (2026-12-19)

`review-t6/T6Review.t.sol` runs 15 cases per quote orientation (30 total), converting the three issue
proofs into regressions:
clamped convergence with freshness gating, permissionless refresh/relay, and atomic source admission
with retained observations. Additional checks cover exact step boundaries, same-round convergence
without expiry renewal, cadence/drift waits, older-round rejection, invalid source admission, signed
rotation expiry, and fee collection/full exits while paused or stale. The non-keeper signed-relay
refusal now asserts acceptance; ordering and nonce refusals remain covered.

The clamped-walk fuzz varies direction, distance and step size and checks exact convergence in
`ceil(distance / step)` successful refreshes with daily spacing. `rwa/AppraisalSources.t.sol`'s
rolling-window model now accounts for clamped oracle movement across reversals and overlapping
24-hour windows; signed moves remain unclamped. Source fixtures provide a valid price at apply time,
and rotation tests assert retention instead of clearing. `OwnedPoolRegressions` replaces the obsolete
keeper-only relay refusal with permissionless acceptance while retaining step/cadence checks.

Validation: `forge build --sizes` passed; the required
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed **634 tests in 73 suites**
with no failures/skips, including lifecycle runtime pin and creation-hex checks. Fuzz cases use
256 runs. `pnpm exec tsc --noEmit`, context sync/check, deployment-ledger check and `git diff --check`
passed. Only the appraisal hook production contract changed; its current size is recorded in the RWA spec.

## T4b opening regressions (2026-12-19)

`review-t4/T4Review.t.sol` runs 18 cases per token ordering (36 total). The review's four
"what held up" cases are unchanged. The previous successful finite-cap opening test now checks
rejection of that configuration; the opening fixture's accepted limit is uncapped. Other review
cases now assert reserve rotations cannot block closing/claiming/adding, donations cannot veto
opening, and later adds cannot receive the team's fee bonus.

New units cover independent USDC refunds with failed share delivery, one-time refunds in both
outcomes, permanent initial-unit retirement (including self/zero/return transfers and later adds),
actual burns on partial delivery, and stranded bonus preservation through unlock. Three fuzz tests
per ordering (256 runs each) check refund/share claim order, donations to either token at the engine
or adapter, and fee solvency/class bounds with delayed claims, transfers and withdrawals. The fee
fuzz asserts aggregate payouts <= escrow, later holders <= plain pro-rata, and retained original
positions >= plain pro-rata, independently for both fee legs.

T4b `forge build --sizes` passes:

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareMarketOpening` | 20,988 | 3,588 |
| `MintwareOpeningMarketEngine` | 23,516 | 1,060 |
| `MintwareOwnedPoolMarketEngine` | 24,265 | 311 |
| `MintwareMarketEngine` | 23,152 | 1,424 |
| `MintwareOpeningHook` (unchanged) | 5,206 | 19,370 |

Core is abstract; its only T4b change makes the reserve check overridable. Removing that check from
opening engines saves 133 runtime bytes despite the amount-aware fee callback. The lifecycle
runtime matches the existing pin and its compiled creation bytes match the checked-in hex.
The required `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` run passes
**542 tests across 66 suites**, with zero failures/skips. `pnpm exec tsc --noEmit`,
`pnpm context:sync`, and `git diff --check` pass. No deployment, commit, key handling or UI change.

## T4 opening coverage (2026-12-19)

`opening/MarketOpening.t.sol` runs **48 cases in each token ordering (96 total)**. Three fuzz tests
per ordering cover fill/refund conservation, fee conservation and claim ordering, and the unlock split
with team claims before/after the first post-lock swap (256 runs each). Unit cases cover each engine
binding bound, immutable adapter hashes, oversubscription and batched close, exact refund funding,
no early open, delayed/repeated fee claims (including fractional carry), share transfers, withdrawals,
later adds, independent fee legs, mark-independent complete exits, and the one-shot post-open pause.
The size test checks all three opening contracts against EIP-170.

Former first-come, early-open and shared-team-fee tests now assert T4 behavior. The stuck-open refund
fixture uses a failed token transfer because the guardian cannot pause before opening. The Base Sepolia
fork fixture now expects fee escrow rather than lock-period fees in engine NAV; it was updated but not run.

T4 verification: `forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passes
**506 tests across 64 suites**, with zero failures/skips. `pnpm exec tsc --noEmit` passes;
`pnpm context:sync` confirms all six AUTO blocks are current.

T4 `forge build --sizes` passes with these runtime sizes:

| Contract | Runtime bytes | EIP-170 headroom |
|---|---:|---:|
| `MintwareMarketOpening` | 20,436 | 4,140 |
| `MintwareOpeningHook` | 5,206 | 19,370 |
| `MintwareOpeningMarketEngine` | 23,649 | 927 |

The fixed share-ledger callback uses compact ABI encoding to avoid duplicating large generated call
sequences in the engine's inlined mint/burn/transfer paths. Core and the lifecycle module were not
changed by T4; the existing module hash and creation hex remain valid. TypeScript checking and
`pnpm context:sync` pass. No deploys, broadcasts, key handling or UI changes were made.

## T3 governance coverage (2026-12-19)

`MarketEngineGovernance.t.sol`, `WithdrawCapGovernance.t.sol`, `PaymentGovernance.t.sol` and
`OwnedGovernance.t.sol` cover two-step ownership/no-renounce, delay boundaries, cancellation,
replacement proposals, instant tightening, unauthorized callers and the gateway's existing
pause/unpause behavior, including rejection of direct module configuration through the engine fallback.
Five fuzz tests check effective timeout/cap direction, full engine exits
with paused/stale valuation, cap replenishment through a full adapter exit, and authorized refills
to the registered buffer. MultiVenue adds an ownership regression; Idle and policy retain their
existing two-step/no-renounce tests.

Existing ERC-4626 cap tests now wait and apply the cap; the engine invariant handler accepts
ownership; the gateway invariant handler applies its relayer grant. Fork fixtures make the same
handoff/grant changes but still require their external fork setup. These changes preserve the
original tests' active paths under the new governance timing. Payment ABI tests check the new
control functions and exact compiled ABI parity.

T3 verification: the required non-fork/non-self-audit Forge command passed **459 tests across 63
suites**, with zero failures/skips. T3 adds 18 tests (five fuzzed at 256 runs). TypeScript, targeted
ESLint and the seven payment-ABI/fee-policy Vitest tests passed; `pnpm context:sync` found all six AUTO
blocks current. Repeated time/block advances in new tests use Foundry's explicit getters to avoid
Solidity's within-transaction caching of `block.timestamp`/`block.number`.

The unrestricted `forge build --sizes` also passed. Runtime bytes for changed deployable contracts:

| Contract | Runtime bytes |
|---|---:|
| `MintwareMarketEngine` | 23,152 |
| `MintwareOwnedPoolMarketEngine` | 24,265 |
| `MintwareOpeningMarketEngine` | 23,300 |
| `MintwareMarketLifecycleModule` | 19,118 |
| `MintwareYieldVault` | 10,053 |
| `MintwarePaymentGateway` | 8,247 |
| `MintwareERC4626YieldAdapter` | 4,040 |
| `MintwareRwaAppraisalHook` | 23,399 |

The owned engine retains **311 bytes** of EIP-170 headroom; the existing 300-byte reserve test and
`check-engine-sizes.mjs` both pass unchanged. Shared bases are abstract, and `MWPauseDuration` is
internal to the existing lifecycle module (no new library linking). The module runtime matches every
current-source pin and the checked-in creation hex. Historical deployed hashes remain unchanged.
No fork/RPC tests, deployments or broadcasts were performed.

## T13b — Earn zero-supply high-water mark (2026-12-20)

`contracts-v4/test/review-t13/YieldVaultEmptyDonationFee.t.sol` converts the reviewer PoC into 11
regressions, including two fuzz tests at 256 runs each. The fee basis and rounding bounds are specified
in the [Earn rules](payments-ypn.md#earn-vault).

The required non-fork/non-self-audit Forge command passes **896 tests across 114 suites**, with zero
failures/skips. `forge build --sizes` passes: `MintwareYieldVault` runtime is **10,158 bytes**, formerly
**10,053 bytes** (**+105 bytes**, **14,418 bytes** of EIP-170 headroom). `pnpm context:sync` and
`git diff --check` pass. No TS/ABI/script or pinned codehash/creation-hex change was needed.

## CI flow (2026-12-15)

- **Changed areas** decides which slow jobs a PR needs. **Foundry** runs only when contracts (or CI) change;
  **Agent run (Vercel-style)** only when agent code, config, cron routes or dependencies change. Pushes to
  `main` always run everything. A job skipped this way counts as passing for required checks.
- **Agent run (Vercel-style)** = `node --import tsx scripts/agentic/vercel-smoke.ts`: the daily agent run's
  serverless path with `VERCEL=1`, read-only against live testnets, throwaway journal, no secrets. It fails on
  code errors and only warns on network/time-budget classes. Added after three Vercel-only failures in two
  days (RPC rejection, build memory, the #590 local-store guard) all passed every other check.

## MarketEngine and payment contract suites

MarketEngine tests are in `contracts-v4/test/market-engine/`; Earn and refill gateway tests are in
`contracts-v4/test/payments/`. Current source names and test inventory are discoverable with `rg --files
contracts-v4/test`.

T1 removed only distributor-specific unit/invariant suites, RWAPAY-07 cases from the mixed Solidity
regression/self-audit files, and the exclusive weighted-epoch Vitest suites. The remaining engine, Earn,
gateway and wrapper tests stay in place. No retained money rule changed, so no new behavioral tests were
added. The hook-constructor source scan tolerates tracked files deleted from the working tree.
The final T1 source was built against an isolated HEAD baseline with the same Foundry settings: all 42
retained source artifacts have identical creation/runtime bytecode, including the engine variants and
lifecycle module. The module still matches the pinned hash and checked-in creation hex.

For this cleanup, run `forge build --sizes`, `forge test --no-match-path
'contracts-v4/test/{self-audit-*,fork}/*'`, `pnpm exec tsc --noEmit` and `pnpm test`.
Run Forge through `bash -c` with `$HOME/.foundry/bin` on PATH and redirect output to a file to avoid the
shell hook. Full Vitest verification needs local socket permissions for Anvil and subprocess IPC.

T1 verification in the restricted workspace (2026-12-19): `forge build --sizes` passed; the requested
non-fork/non-self-audit Forge run passed all 448 tests across 60 suites (zero failures/skips), including
the existing fuzz/invariant coverage. TypeScript, targeted ESLint and context checks passed. `pnpm test` reported 2,492 passed, 603 skipped and four failed: `corrections`,
`wrapped-market-fork`, `actions-anvil` and `privy-signing`. Local IPC/TCP listeners were denied
(`EPERM`; standalone Anvil also returned `Operation not permitted`). These tests remain enabled;
a full green Vitest run still requires an environment that permits those local listeners.

<!-- AUTO:test-suites -->
<!-- generated by scripts/context-sync.mjs — do not edit by hand -->
299 Vitest suites:
- `app/api/(rewards)/auth/connect/route.test.ts`
- `app/api/(rewards)/cron/agentic-supervisor/route.test.ts`
- `app/api/(rewards)/cron/card-buffer-refill/route.test.ts`
- `app/api/(rewards)/cron/gateway-discover/route.test.ts`
- `app/api/(rewards)/cron/universal-distribution-bridge/route.test.ts`
- `app/api/(rewards)/cron/universal-epoch-close/route.test.ts`
- `app/api/(rewards)/cron/universal-pipeline/route.test.ts`
- `app/api/(web2)/attribution/score-v2/route.test.ts`
- `app/api/(web2)/profile/avatar/route.test.ts`
- `app/api/(web3)/agents/register/erc8004Owner.test.ts`
- `app/api/(web3)/agents/register/route.test.ts`
- `app/api/agentic/dossier/[assetId]/route.test.ts`
- `app/api/agentic/journey/[taskId]/route.test.ts`
- `app/api/agentic/launch/[taskId]/route.test.ts`
- `app/api/agentic/monitor/route.test.ts`
- `app/api/agentic/monitor/run/route.test.ts`
- `app/api/agentic/onboarding/[assetId]/route.test.ts`
- `app/api/agentic/review/[assetId]/route.test.ts`
- `app/api/cards/bridge/webhook/route.test.ts`
- `app/api/deck/unlock/route.test.ts`
- `app/api/gateway/activity/route.test.ts`
- `app/api/gateway/chain-feed/route.test.ts`
- `app/api/gateway/curate/route.test.ts`
- `app/api/gateway/deposit/route.test.ts`
- `app/api/gateway/discover/route.test.ts`
- `app/api/gateway/markets/route.test.ts`
- `app/api/gateway/meta/route.test.ts`
- `app/api/gateway/position/precision.test.ts`
- `app/api/gateway/position/route.test.ts`
- `app/api/gateway/position/stale.test.ts`
- `app/api/gateway/positions/route.test.ts`
- `app/api/gateway/sparklines/route.test.ts`
- `app/api/gateway/withdraw/route.test.ts`
- `app/api/x402/permit/route.test.ts`
- `app/api/x402/scores/route.test.ts`
- `app/api/x402/settle/route.test.ts`
- `app/app/agentic/amount-pages.test.ts`
- `app/app/agentic/capital/page.test.ts`
- `app/app/agentic/console/alerts-panel.test.ts`
- `app/app/agentic/console/operations-view.test.ts`
- `app/app/agentic/console/page.test.ts`
- `app/app/os/pages.test.ts`
- `lib/__self_audit_2026_12__/agentic-issuer-admin.test.ts`
- `lib/__self_audit_2026_12__/agentic-verify-starvation.test.ts`
- `lib/__self_audit_2026_12__/apiAuthIntegrity.test.ts`
- `lib/__self_audit_2026_12__/apiAuthX402.test.ts`
- `lib/__self_audit_2026_12__/offchainMoney.test.ts`
- `lib/agentic/amount-display.test.ts`
- `lib/agentic/amounts.test.ts`
- `lib/agentic/appraisal/appraisal.test.ts`
- `lib/agentic/appraisal/configured-read-process.test.ts`
- `lib/agentic/appraisal/configured-read-serverless.test.ts`
- `lib/agentic/appraisal/fork.test.ts`
- `lib/agentic/appraisal/signature.test.ts`
- `lib/agentic/assetRepository.test.ts`
- `lib/agentic/assetStorage.postgres.test.ts`
- `lib/agentic/canonical.test.ts`
- `lib/agentic/capabilities.test.ts`
- `lib/agentic/capital/capital.test.ts`
- `lib/agentic/capital/wrapper.test.ts`
- `lib/agentic/cardops/cardops.test.ts`
- `lib/agentic/cardops/fees.test.ts`
- `lib/agentic/cardops/fork.test.ts`
- `lib/agentic/console/action-route.test.ts`
- `lib/agentic/console/actions-anvil.test.ts`
- `lib/agentic/console/actions.test.ts`
- `lib/agentic/console/bundle.test.ts`
- `lib/agentic/console/capture.test.ts`
- `lib/agentic/console/console.test.ts`
- `lib/agentic/console/corrections.test.ts`
- `lib/agentic/console/hosted.test.ts`
- `lib/agentic/console/load.test.ts`
- `lib/agentic/console/operations.test.ts`
- `lib/agentic/console/policy-check.test.ts`
- `lib/agentic/console/privy-signing.test.ts`
- `lib/agentic/credit/credit.test.ts`
- `lib/agentic/credit/fork.test.ts`
- `lib/agentic/credit/state.test.ts`
- `lib/agentic/demo/artifacts.test.ts`
- `lib/agentic/demo/cli.test.ts`
- `lib/agentic/demo/demo.test.ts`
- `lib/agentic/demo/fork.test.ts`
- `lib/agentic/demo/hook-constructor.test.ts`
- `lib/agentic/demo/martelinvest.test.ts`
- `lib/agentic/demo/open-console.test.ts`
- `lib/agentic/demo/run.test.ts`
- `lib/agentic/domain.test.ts`
- `lib/agentic/dossier/eval.test.ts`
- `lib/agentic/dossier/identity.test.ts`
- `lib/agentic/dossier/run.test.ts`
- `lib/agentic/dossier/verify.test.ts`
- `lib/agentic/evidence.test.ts`
- `lib/agentic/facts/decision-db.test.ts`
- `lib/agentic/facts/decisions-eval.test.ts`
- `lib/agentic/facts/extension.test.ts`
- `lib/agentic/facts/extract.test.ts`
- `lib/agentic/facts/facts.test.ts`
- `lib/agentic/facts/notices.test.ts`
- `lib/agentic/facts/polish.test.ts`
- `lib/agentic/facts/repository.test.ts`
- `lib/agentic/facts/review.test.ts`
- `lib/agentic/facts/role-scope.test.ts`
- `lib/agentic/facts/shapes.test.ts`
- `lib/agentic/facts/tense.test.ts`
- `lib/agentic/facts/tolerance.test.ts`
- `lib/agentic/golive/fork.test.ts`
- `lib/agentic/golive/golive.test.ts`
- `lib/agentic/golive/preflight.test.ts`
- `lib/agentic/holder/holder.anvil.test.ts`
- `lib/agentic/holder/holder.test.ts`
- `lib/agentic/issuer/access.test.ts`
- `lib/agentic/issuer/hosted.test.ts`
- `lib/agentic/issuer/publish.test.ts`
- `lib/agentic/issuer/setup.anvil.test.ts`
- `lib/agentic/issuer/setup.test.ts`
- `lib/agentic/journey/explain.test.ts`
- `lib/agentic/journey/faithful.test.ts`
- `lib/agentic/journey/fork.test.ts`
- `lib/agentic/journey/journey.test.ts`
- `lib/agentic/journey/quote.test.ts`
- `lib/agentic/journey/tasks.test.ts`
- `lib/agentic/launch/artifact.test.ts`
- `lib/agentic/launch/facts.test.ts`
- `lib/agentic/launch/freshness.test.ts`
- `lib/agentic/launch/liquid.test.ts`
- `lib/agentic/launch/opening.test.ts`
- `lib/agentic/launch/openingIntake.test.ts`
- `lib/agentic/launch/owned.test.ts`
- `lib/agentic/launch/review.test.ts`
- `lib/agentic/launch/validate.test.ts`
- `lib/agentic/local-review/client.test.ts`
- `lib/agentic/local-review/data.test.ts`
- `lib/agentic/local-review/database.test.ts`
- `lib/agentic/local-review/export.test.ts`
- `lib/agentic/local-review/fork.test.ts`
- `lib/agentic/local-review/page.test.ts`
- `lib/agentic/local-review/session.postgres.test.ts`
- `lib/agentic/local-review/session.test.ts`
- `lib/agentic/local-send.test.ts`
- `lib/agentic/markets.live.test.ts`
- `lib/agentic/markets.test.ts`
- `lib/agentic/mcp/bundle.test.ts`
- `lib/agentic/mcp/fork.test.ts`
- `lib/agentic/mcp/runtime.test.ts`
- `lib/agentic/mcp/server.test.ts`
- `lib/agentic/modelGateway.test.ts`
- `lib/agentic/monitor/checks.test.ts`
- `lib/agentic/monitor/db.test.ts`
- `lib/agentic/monitor/journey.test.ts`
- `lib/agentic/monitor/liquid.test.ts`
- `lib/agentic/monitor/live.test.ts`
- `lib/agentic/monitor/monitor.postgres.test.ts`
- `lib/agentic/monitor/read.test.ts`
- `lib/agentic/monitor/repository.test.ts`
- `lib/agentic/monitor/wrapper.test.ts`
- `lib/agentic/nav/fork.test.ts`
- `lib/agentic/nav/nav.test.ts`
- `lib/agentic/onboarding/fork.test.ts`
- `lib/agentic/onboarding/issuer-pack.test.ts`
- `lib/agentic/onboarding/onboarding.test.ts`
- `lib/agentic/onboarding/wrapper.fork.test.ts`
- `lib/agentic/onboarding/wrapper.test.ts`
- `lib/agentic/ops/band-remedy.test.ts`
- `lib/agentic/ops/depth.test.ts`
- `lib/agentic/ops/fee-policy.test.ts`
- `lib/agentic/ops/fork.test.ts`
- `lib/agentic/ops/keeper.test.ts`
- `lib/agentic/ops/live-mark-fork.test.ts`
- `lib/agentic/ops/multi-venue-fork.test.ts`
- `lib/agentic/ops/new-pool-fork.test.ts`
- `lib/agentic/ops/ops.test.ts`
- `lib/agentic/ops/reserve-match-fork.test.ts`
- `lib/agentic/ops/reserve-policy.test.ts`
- `lib/agentic/ops/robinhood-fork.test.ts`
- `lib/agentic/ops/store-errors.test.ts`
- `lib/agentic/ops/store-vercel.test.ts`
- `lib/agentic/ops/supabase-store.postgres.test.ts`
- `lib/agentic/ops/supabase-store.test.ts`
- `lib/agentic/ops/venues.test.ts`
- `lib/agentic/ops/yield-fee-fork.test.ts`
- `lib/agentic/os/model.test.ts`
- `lib/agentic/public-status.postgres.test.ts`
- `lib/agentic/public-status.test.ts`
- `lib/agentic/redemption/redemption.test.ts`
- `lib/agentic/redemption/report.test.ts`
- `lib/agentic/rpc.test.ts`
- `lib/agentic/servicing/intent.test.ts`
- `lib/agentic/servicing/read.test.ts`
- `lib/agentic/servicing/scan.test.ts`
- `lib/agentic/servicing/servicing.test.ts`
- `lib/agentic/sources.test.ts`
- `lib/agentic/supervisor/alerts.test.ts`
- `lib/agentic/supervisor/bundled-runtime.test.ts`
- `lib/agentic/supervisor/cardops-fork.test.ts`
- `lib/agentic/supervisor/clean-run.test.ts`
- `lib/agentic/supervisor/completeness.test.ts`
- `lib/agentic/supervisor/errors.test.ts`
- `lib/agentic/supervisor/isolation.test.ts`
- `lib/agentic/supervisor/launch.test.ts`
- `lib/agentic/supervisor/ops-fork.test.ts`
- `lib/agentic/supervisor/public-status-binding.test.ts`
- `lib/agentic/supervisor/serverless.test.ts`
- `lib/agentic/supervisor/supervisor.test.ts`
- `lib/agentic/supervisor/weekly-integration.test.ts`
- `lib/agentic/supervisor/weekly.test.ts`
- `lib/agentic/taskRepository.test.ts`
- `lib/agentic/tasks.postgres.test.ts`
- `lib/agentic/test-wrapper.test.ts`
- `lib/agentic/wrapped-market-active.test.ts`
- `lib/agentic/wrapped-market-fork.test.ts`
- `lib/agentic/wrapped-market.test.ts`
- `lib/attribution/calibration.test.ts`
- `lib/attribution/legacyShape.test.ts`
- `lib/attribution/providers/chainalysis.test.ts`
- `lib/attribution/providers/etherscan.test.ts`
- `lib/attribution/providers/nansen.test.ts`
- `lib/attribution/providers/referrals.test.ts`
- `lib/attribution/providers/zerion.test.ts`
- `lib/attribution/score.test.ts`
- `lib/attribution/sybil.test.ts`
- `lib/auth/gate.test.ts`
- `lib/auth/rbac.test.ts`
- `lib/auth/requireTeam.test.ts`
- `lib/auth/session.test.ts`
- `lib/cards/bridge.test.ts`
- `lib/cards/bridgeClient.test.ts`
- `lib/cards/bridgeFlow.test.ts`
- `lib/cards/bufferConfig.test.ts`
- `lib/cards/bufferPolicy.test.ts`
- `lib/cards/bufferSizing.test.ts`
- `lib/cards/bufferTuning.test.ts`
- `lib/cards/onboard.test.ts`
- `lib/cards/sweep.test.ts`
- `lib/chains/marketChains.test.ts`
- `lib/earn/chainFeed.test.ts`
- `lib/earn/problem.test.ts`
- `lib/gateway/costBasis.test.ts`
- `lib/gateway/curateAuth.test.ts`
- `lib/gateway/discovery.test.ts`
- `lib/gateway/lending.test.ts`
- `lib/gateway/marketEngine.test.ts`
- `lib/gateway/riskScore.test.ts`
- `lib/gateway/sparkline.test.ts`
- `lib/marketEngine/gas.test.ts`
- `lib/openings/takeout.fork.test.ts`
- `lib/org/bridgeApprove.test.ts`
- `lib/org/bridgeSweep.test.ts`
- `lib/org/bufferMonitor.test.ts`
- `lib/org/bufferRefill.test.ts`
- `lib/org/bufferTuner.test.ts`
- `lib/org/cardAgentSchema.pglite.test.ts`
- `lib/org/inviteKey.test.ts`
- `lib/org/orgOperation.test.ts`
- `lib/org/provenCaller.test.ts`
- `lib/org/standing.test.ts`
- `lib/org/treasuryReader.test.ts`
- `lib/platform/agents.test.ts`
- `lib/platform/issuer.test.ts`
- `lib/platform/keeper.fork.test.ts`
- `lib/platform/keeper.test.ts`
- `lib/platform/next.test.ts`
- `lib/platform/platform.test.ts`
- `lib/pools/manifest.test.ts`
- `lib/profile/avatarUpload.test.ts`
- `lib/rewards/eas.test.ts`
- `lib/rewards/referral/utils.test.ts`
- `lib/rewards/treasury/sweep.test.ts`
- `lib/rewards/universal/distributionBridge.test.ts`
- `lib/rewards/universal/epochAllocator.test.ts`
- `lib/rewards/universal/indexer.test.ts`
- `lib/rewards/universal/settler.test.ts`
- `lib/rewards/universal/store.test.ts`
- `lib/rewards/universal/universalPipeline.test.ts`
- `lib/rewards/vault/attributionSnapshot.test.ts`
- `lib/rwa/demo.test.ts`
- `lib/rwa/read.test.ts`
- `lib/security/csp.test.ts`
- `lib/security/proxy.test.ts`
- `lib/treasury/spendCap.pglite.test.ts`
- `lib/web2/quoteSnapshot.test.ts`
- `lib/web2/routeHandler.bearerBypass.test.ts`
- `lib/web2/routeHandler.errorRedaction.test.ts`
- `lib/web2/routeHandler.redisLog.test.ts`
- `lib/web2/routeHandler.test.ts`
- `lib/web2/router/adapters.test.ts`
- `lib/web2/router/fee.test.ts`
- `lib/web2/router/index.test.ts`
- `lib/web2/router/internalQuote.test.ts`
- `lib/web2/router/internalize.test.ts`
- `lib/web2/router/listing.test.ts`
- `lib/web2/router/pickBest.test.ts`
- `lib/web2/router/quoterReader.test.ts`
- `lib/web2/swapParams.test.ts`
- `lib/web3/signedActionMessages.test.ts`
- `lib/x402/directFacilitator.test.ts`
- `lib/x402/directSettler.test.ts`
- `lib/x402/no-attribution-in-spend.test.ts`
- `lib/x402/protocol.test.ts`
- `lib/x402/require402.test.ts`
<!-- /AUTO:test-suites -->

## Forge

Use `pnpm forge:test` (or the repository's current Forge script) for Solidity tests. Fork tests may require the
specific RPC URL named by the suite; never read `.env` files to discover credentials or configuration.
