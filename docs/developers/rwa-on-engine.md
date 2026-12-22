# RWA owned-pool rollout

Branch: `feat/rwa-owned-pool-rollout`, stacked on `feat/rwa-owned-pool-engine` / PR #557.
Base Sepolia only. No keys read, no broadcast, no push. Installation is still pending.

## Model

`MintwareOwnedPoolMarketEngine` owns the direct PoolManager position and reuses the shared
engine NAV, claim ledger, withdrawal and recenter logic. Its runtime has not grown.
`MintwareRwaAppraisalHook` is the appraisal-only permissioned hook and `IMarketAssetMark`.
Its former unpermissioned mode, undated appraisal entrypoints, legacy oracle interface and
vault swap exemption are removed. Every deployment must pin a verified adapter/USDC pool.

The pool sorts adapter and USDC addresses. The engine maps the adapter to its underlying
property asset **without sorting again**. Contributions, NAV, idle adapters and payouts use
that corresponding underlying order. PoolManager holds virtual adapter units; the engine
and idle adapters hold underlying. Settlement measures exact debits/receipts so verification
seed or donations cannot subsidize short funding. `take` burns virtual units and delivers property.

Engine shares are non-transferable. New shares require LP permission for recipient and engine,
plus engine wrapper approval. The pooled engine reports itself through `msgSender()`.
Only it adds/removes liquidity. Adds require current LP/wrapper approval. Removal and collection
ignore permission revocation, checker outages, paused trading, the swap switch and appraisal age.
Recenter is atomic: a refused re-add restores the original position.

Every swap principal needs `SWAP_ALLOWED`. The hook checks wrapper trust before reading the
reported principal. Native issuer transfer eligibility remains separate from these flags.
The adapter, engine, property idle adapter, contributors and payout recipients need native
custody permission. The router's approved principal cannot waive output-recipient restrictions.

Each market selects a signed appraiser or outside oracle before initialization (T6 below).
Authenticated observation time and validity control freshness; publication time controls cadence
and the rolling absolute-movement cap. MW-03 charges reversals and expires each move individually
at 24 hours. Fees use the pre-swap band; trades beyond the outer band must close the gap on the same
side. Guardian pause and stale observations stop new trades. Governance roles and delays live in
[the roles table](../../.claude/rules/smart-contracts.md#roles-and-governance-t3-2026-12-19).

Full in-kind exits need no mark, including after grace. With readable adapters, incomplete delivery
requires a valid grace mark and retains shares for the undelivered claim. An unreadable adapter selects
T11's [quantity exit](../../.claude/rules/lp-gateway.md#unreadable-adapter-quantity-exits-t11-2026-12-20):
Idle pays underlying quantities and ERC-4626 adapters may also deliver source shares. ERC-20 balances
must remain readable and transfers permitted. Issuer freezes or an unavailable LP position still limit
delivery; combined incomplete quantity exits roll back to preserve the claim. No seizure or NFT fallback is added.
The shared engine's [Accepted limits](../../.claude/rules/lp-gateway.md#accepted-limits) cover issuer-frozen
tokens and ERC-4626 sources that pause both balance reads and source-share transfers.

## Liquid hook split (T5, 2026-12-19)

`MintwareLiquidHook` now contains the former `Mode.Liquid` behavior. It has no issuer permissions,
appraisal configuration, appraisal keeper or mode selector. `MintwareRwaAppraisalHook` retains only
its permissioned appraisal behavior. Neither contract has `mode()`.

The liquid constructor is `(poolManager, owner, guardian, mark)`. The appraisal constructor is
`(poolManager, owner, guardian, config)` after T12; callers omit the former keeper, mode and mark arguments.
The hook has no keeper getter or rotation API. Off-chain `expectedKeeper` is a legacy configuration
name for the relay account, not an on-chain role.
Both retain the same Uniswap hook permission bits (`0x2AC0`). CREATE2 installers mine the current
creation code and constructor arguments. No deployment or historical address was changed.

The liquid mark fixes asset/quote identities, token decimals (at most 18), and pool orientation.
On Base and Base Sepolia, admission requires a mark exposing a deployed sequencer uptime feed.
Only the owner may initialize the one dynamic-fee pool, using those exact currencies and a positive
tick spacing, with a fresh reference and an initial tick within the inclusive core band.

Fees are classified from the pre-swap tick and direction:

- At the reference, either direction pays the core fee. Moving toward it pays the toward fee,
  including when already outside the speculative band. A trade classified as toward can cross the mark.
- Moving away within the core pays the core fee; between core and spec, the fee interpolates linearly
  (rounded down) to the spec fee. Beyond spec it pays the maximum, or blocks with `blockOutsideSpec`.
  There is no post-swap price-band check for liquid pools.
- Unavailable, stale, future, zero, reverting or unrepresentable marks use the maximum fee,
  emit `LiquidMarkUnavailable` on a permitted swap, or block with `blockUnavailable`.
- On Base and Base Sepolia only, the optional MEV surcharge uses priority fee above base fee,
  in pips per gwei, capped by `mevCapPips`; the total remains capped by `maxFeePips` (at most 50,000).
  Default surcharge is zero. Defaults remain bands 500/1,500 ticks, fees 500/3,000/10,000/50,000 pips,
  mark age 90,000 seconds, and both blocking switches off.

The governance timing and pause rules are recorded in `.claude/rules/smart-contracts.md`.
`MintwareMarketEngine` validates the liquid hook's manager, initialized pool, assets and external mark;
it no longer imports the appraisal hook. TypeScript admission still requires an explicit hook runtime
codehash and matching engine/pool/mark binding; readers use the liquid API without a mode query.
The permissioned owned-engine path remains bound to the appraisal hook. Neither extraction changes
withdrawals: full exits remain price-independent, in kind, unpausable and isolated per leg.

`rwa/LiquidHook.t.sol` and `fork/AgenticLiquidHook.t.sol` now instantiate the separate hook.
The obsolete WrongMode checks were removed with the appraisal entry points from the liquid ABI.
Unit coverage includes fee edges, mark fallback, MEV scope/caps, timelock replacement and its exact
boundary across owner handoff, initialization boundaries, and liquidity operations under pause plus
an unavailable mark. Fuzz coverage checks fee bounds/direction and interpolation across valid configs.
Fork scenarios are kept compiling; RPC execution is separate from this local ticket validation.

Runtime sizes with the repository's solc 0.8.26 optimizer settings (`forge build --sizes`):

| Contract | Before T5 | After T5 | EIP-170 headroom |
|---|---:|---:|---:|
| `MintwareRwaAppraisalHook` | 23,399 B | 16,434 B | 8,142 B |
| `MintwareLiquidHook` | — | 11,950 B | 12,626 B |
| `MintwareMarketEngine` | 23,152 B | 23,152 B | 1,424 B |

The appraisal hook saves **6,965 B** (29.8%). The generic engine changes only its constructor binding;
its runtime and the lifecycle module pin/creation hex are unchanged by T5.

T5 local validation: `forge build --sizes` passed, including fork compilation;
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed **572 tests in 68 suites**
(no failures/skips), including 18 liquid-hook tests. `pnpm exec tsc --noEmit` and the 53 focused
Vitest tests for hook construction, liquid monitoring and market admission passed.
`pnpm context:sync`, `pnpm context:check` and `git diff --check` passed. Fork RPC scenarios were not run.

## Price sources (T6, 2026-12-19)

The constructor and hook permission bits stay unchanged. `setPriceSource(source, provider)` selects
once before pool initialization: `1` = SignedAppraisal (registered EOA or ERC-1271 appraiser), `2` =
Oracle (an `IMarketAssetMark` with matching underlying asset/quote identities). Oracle selection
requires the key already pinned. Any later provider or source change, including before launch,
uses the 48-hour propose/apply/cancel flow in the canonical roles table. Applying increments
`sourceEpoch` while retaining the previous checkpoint and its original expiry until the next accepted
checkpoint. It does **not** reset cadence, observation ordering, or rolling movement history. Applying
an oracle source reads its current valid price and rejects the switch unless the full move fits both
one step and the remaining rolling drift budget; rejection leaves the source, epoch and pending
proposal unchanged. Admission consumes no movement budget. A signed appraiser has no queryable
current price: its first authenticated checkpoint is checked against the retained tick and history.
Full exits and collection remain available during the transition.

Signed initialization and updates are now:

```solidity
initAppraisal(int24 tick, uint64 observation, bytes32 reportHash,
              uint64 expiry, uint256 nonce, bytes signature)
postAppraisal(int24 tick, uint64 observation, bytes32 reportHash,
              uint64 expiry, uint256 nonce, bytes signature)
```

The EIP-712 domain is `MintwareRwaAppraisalHook`, version `1`, the execution chain ID and hook address.
The exact primary type is:

```text
Appraisal(address hook,uint256 chainId,int24 tick,uint256 priceWad,uint64 timestamp,uint64 validUntil,uint256 nonce,bytes32 reportHash,uint256 sourceEpoch)
```

`timestamp` is `observation`; `validUntil` is `expiry`. `priceWad` is the quote-per-whole-asset value
returned by `priceAtTick(tick)` (the existing decimal/orientation-aware rounded mark). The appraiser
signs this **specific tick and price**, including an intermediate step if movement must be staged;
a relayer cannot derive an unsigned intermediate price from a report. Anyone may relay an authenticated
initial or subsequent appraisal; no keeper role or rotation is required. `appraisalDigest` exposes the
on-chain digest. OpenZeppelin `SignatureChecker` verifies EOAs and ERC-1271 wallets. Nonces are
single-use within a source generation; source generation also prevents old signatures becoming valid
when the same appraiser returns. Report hash must be nonzero; dates must be nonzero, increasing,
not future, and within `maxAppraisalAge`. Expiry must include the submission block and cannot exceed
observation + max age. Failed updates consume neither nonces nor movement budget.

Oracle mode uses permissionless `refreshOracle()` for both initial and subsequent checkpoints. It takes
no price argument. The hook reads the outside feed, checks freshness, converts to virtual PoolKey tick
space, and walks toward it by `min(distance, maxStepTicks)`. Intermediate checkpoints store
`priceAtTick(clampedTick)`; the final checkpoint stores the exact feed price. Cadence and the rolling
24-hour absolute movement budget still apply, including reversals. A budget-exceeding step reverts
until enough movement expires; it is not reduced to the remaining daily budget.

A fixed valid feed reaches the cache in `ceil(distance / maxStepTicks)` successful refreshes, with
cadence and drift waits as needed and only while the feed remains within its age limit. Several steps
may use the same feed timestamp when the live tick still differs from the cache. Older timestamps and
completed same-timestamp repeats are rejected. Intermediate checkpoints retain the source observation
time and `observation + maxAppraisalAge` expiry; relaying cannot renew the feed's validity. Signed
observations remain strictly increasing.

Use `ChainlinkUsdRatioMarketMark` for asset/USD ÷ quote/USD, with the chain's sequencer uptime feed
and recovery grace. It preserves the older of the two observation times. Base/Base Sepolia admission
requires an adapter exposing a deployed `sequencerUptimeFeed`; a thin adapter must provide that
surface and enforce uptime/recovery in `latestMark`. Governance must verify feed identity, pairing,
heartbeat and sequencer implementation; interface conformance alone cannot establish provenance.
Freshness/mark reads recheck live oracle health, so a cached checkpoint cannot hide a sequencer outage.
`isFresh()` additionally requires the live tick to be within one step of the cache (inclusive). Greater
divergence blocks deposits, new risk and band-dependent swaps until the cache catches up. Exit
valuation (`oracleReady` / `latestMark`) does not use this divergence gate. A stale feed/checkpoint blocks new risk; incomplete exits retain the age + grace window, while a
sequencer outage still refuses valuation. Signed freshness ends at `validUntil`, and its incomplete-exit
grace ends at `validUntil + oracleGraceSecs`. Removal/collection never call either source.

Off-chain preparation (`appraisal/cycle.ts`, `nav/service.ts`) consumes an `onchain` signed envelope;
it never obtains an appraiser wallet. An explicit appraiser operation creates that envelope:

```sh
pnpm exec tsx scripts/ops/sign-rwa-appraisal.ts reviewed-input.json signed-envelope.json
```

Input fields are `hook`, numeric `chainId`, `appraiser`, numeric `tick`, decimal strings `priceWad`,
`timestamp`, `validUntil`, `nonce`, `sourceEpoch`, and hex `reportHash`. The output adds `signature`.
Use the existing Privy signer abstraction with `APPRAISAL_ORACLE_PRIVY_WALLET_ID`,
`APPRAISAL_ORACLE_PRIVY_ADDRESS`, optional wallet authorization `APPRAISAL_ORACLE_PRIVY_AUTH_KEY`,
and the existing Privy app credentials. This path always selects Privy; it never falls back to a raw
key. ERC-1271 appraisers can supply their wallet's native signature envelope through the same relay
format. The CLI supports the EOA Privy seat; it does not assemble multisig signatures.

For appraisal preparation, add the envelope as the report file's `onchain` field (or pass
`signedAppraisal` programmatically). NAV CLI inputs likewise accept `onchain`. The preparation checks
scope/price/expiry and simulates the full signature-bearing calldata; the hook is the final verifier
for signer, nonce and generation. The deploy scripts consume public signature material through the
variables below, or select `RWA_PRICE_ORACLE`. Initial signatures must bind the **predicted CREATE2
hook** mined from current bytecode/constructor arguments, chain and sourceEpoch `1`; re-sign if the
prediction changes. Local rehearsals use explicitly test-only ERC-1271 fixtures.

T6b runtime: **23,294 bytes**, leaving **1,282 bytes** below EIP-170 (24,576); initcode is 26,239
bytes. This is the only production contract changed by T6b. Shared engine/lifecycle code and pins are unchanged.

T6b flips the independent review issue proofs into regression tests, including permissionless
submissions, cache convergence, divergence gating, source continuity, drift admission and unpriced
full exits. Current coverage and validation results are in
[the testing rules](../../.claude/rules/testing.md#t6b-rwa-source-regressions-2026-12-19).

`rwa/AppraisalSources.t.sol` adds 26 cases across both virtual-currency orderings: signed EOA/initial
observations, replay/payload/domain/wrong-signer refusals, expiry, ERC-1271 revocation, source
selection/rotation/cancel, initial oracle checkpoints, Chainlink stale/sequencer/recovery checks,
price-independent exits and fuzzed step/cadence/rolling movement accounting on both paths.
Existing owned-pool and rolling-drift fixtures now use a test ERC-1271 appraiser. The expired-mark
regression expects the hook's `AppraisalStale` refusal before the engine's former `StaleMark` error.
TS coverage checks typed payload binding, signer selection, calldata scope/expiry, preparation,
and ABI compatibility. Historical live-fork preparations now assert refusal without an on-chain
signature rather than assuming the removed unsigned posting path.

T6 local validation: `forge build --sizes` passed; the required
`forge test --no-match-path 'contracts-v4/test/{self-audit-*,fork}/*'` passed **604 tests in 71 suites**
(no failures/skips); `pnpm exec tsc --noEmit` and **100 focused Vitest tests in five suites** passed.
Context sync/check, deployment-ledger check and diff whitespace checks passed. The separate local
Anvil action integration test could not bind `127.0.0.1` (`EPERM` under the filesystem/network sandbox);
it remains unverified here. External fork scenarios and live Privy signing were not run.

The existing registered hook remains a historical keeper-priced deployment. T6 requires a new hook
installation and does not retrofit that address. No deployment, broadcast, approval-list/codehash
expansion, or lifecycle-module pin change is part of T6. The checked-in lifecycle creation-hex test
continues to prove its unchanged pin.

## Source pins and routing proof

The existing `contracts-v4/lib/v4-periphery` checkout is unchanged.

| Dependency | Commit |
|---|---|
| v4-periphery-permissioned | `3245c3cb99c48fa1dc2459c3b60abc37d4294aba` |
| v4-hooks-public | `f2aa843e266f8f9b34fdaf94ffb72eda5d9204f9` |
| Universal Router 2.2.0 | `64027f3372aa235734207c4e05667204f6f927e1` |
| Permit2 (router's recursive pin) | `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219` |

`contracts-v4/integration/UniversalRouterOwnedPool.t.sol` exercises command `0x10`, the real
Universal Router dispatcher, permissioned V4 router and Permit2 allowance payment in both
currency orientations. It checks delivery in both directions, unpermitted trader refusal,
untrusted wrapper refusal, missing Permit2 allowance and absence of stranded router funds.
Permit2 uses its pinned upstream `DeployPermit2` helper's precompiled runtime, not a payment mock.

The router dispatch dependencies are initialized under
`contracts-v4/lib/v4-hooks-public/lib/`:

- `https://github.com/Uniswap/v2-core@4dd59067c76dea4a0e8e4bfdda41877a6b16dedc`
- `https://github.com/Uniswap/v3-core@d8b1c635c275d2a9450bd6a78f3fa2484fef73eb`

Run `FOUNDRY_PROFILE=permissioned_router forge test` for the real Universal Router proof.
The default profile targets only `contracts-v4/test`; integration tests live separately.
The ordinary suite exercises the real upstream abstract router via its test-only allowance
entrypoint, with exact permission/band errors and engine custody assertions.

## Canonical installer

Use `contracts-v4/script/DeployRwaOwnedPool.s.sol`. It is separate from the hookless installer
because adapter verification and hook pin/initialize/bind must precede activation. It reads no
private key. `vm.startBroadcast(owner)` records unsigned transactions during a dry-run.

Inputs:

| Variable | Meaning |
|---|---|
| `RWA_OWNER`, `RWA_GUARDIAN` | Issuer governance addresses |
| `RWA_PROPERTY`, `RWA_CHECKER` | Existing issuer token and ERC-165 allowlist checker |
| `RWA_FACTORY` | Optional existing official factory; unset creates one from pinned source |
| `RWA_ADAPTER` | Optional existing adapter from that factory; unset creates one |
| `MARKET_LIFECYCLE_MODULE` | Module with the runtime hash below |
| `RWA_APPRAISAL_TICK` | Virtual adapter/USDC tick, aligned to spacing 60, with ±600 range room |
| `RWA_OBSERVED_AT`, `RWA_REPORT_HASH` | Signed report provenance (ignored for Oracle; set to zero if unused) |
| `RWA_APPRAISER` | Registered EOA/ERC-1271 appraiser for SignedAppraisal |
| `RWA_APPRAISAL_VALID_UNTIL`, `RWA_APPRAISAL_NONCE`, `RWA_APPRAISAL_SIGNATURE` | Public signed initialization envelope; no key |
| `RWA_PRICE_ORACLE` | Optional matching external mark; nonzero selects Oracle instead |

Manager and quote are fixed to Base Sepolia's PoolManager and USDC. Supplied factories must
match the pinned official runtime for that manager. Adapter owner, checker, underlying,
manager and factory mapping are checked. The issuer must allow native adapter custody and
hold the one-unit verification seed before simulation; use an existing pre-enrolled adapter
or pre-enroll the factory's next CREATE address. A verified adapter can be reused explicitly.

Sequence: create/validate factory and adapter → seed/verify → mine and deploy the exact hook
initcode through the deterministic CREATE2 deployer → pin key → select source → authenticate/checkpoint initial observation →
initialize → deploy engine inactive → bind hook → deploy/configure idle adapters → set guardian
and approve engine wrapper. The installer asserts the inactive binding and logs every address.
It never activates or supplies liquidity. Issuer custody/LP approvals, qualified contributors,
trusted Universal Router approval and the swap switch must be reviewed before activation.

Lifecycle runtime pin in all three engines, module installer, verifier and fork rehearsal (T12):
`0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1`.
The checked-in module creation hex is refreshed from the matching compiled artifact too.
T10 moves setup and recenter into the guarded delegatecall module. T11 adds bounded adapter reads
and quantity-exit routing through a constructor-created, codehash-checked recovery helper; see
[the canonical recovery rules](../../.claude/rules/lp-gateway.md#unreadable-adapter-quantity-exits-t11-2026-12-20). Historical deployed modules
retain the addresses/hashes in `config/deployments.json`; current engines require a new module
installation. The build disables bytecode metadata so dependency remapping discovery cannot
change the runtime pin. Regression tests compare creation hex against compiled source, verify
the constructor's direct-call guard, and enforce the engine/module runtime match.

Unsigned commands:

```sh
export PATH="$HOME/.foundry/bin:$PATH"
forge script contracts-v4/script/DeployRwaOwnedPool.s.sol:DeployRwaOwnedPool --rpc-url "$BASE_SEPOLIA_RPC_URL"
# Offline harness using the same installer with fixture issuer/quote and real PoolManager code:
forge script contracts-v4/script/RehearseRwaOwnedPool.s.sol:RehearseRwaOwnedPool
```

The offline harness executes PoolManager construction at its fixture address, preserving the
NoDelegateCall immutable. It is not evidence of live Base Sepolia state or issuer onboarding.

## App and archival boundary

`/api/rwa/unit` reads `RWA_OWNED_ENGINE_ADDRESS` on Base Sepolia. With it unset, the response is
`source: undeployed` and the live UI says **Not deployed yet**. An invalid configuration or cold
RPC failure is unavailable; a previously successful read can be returned as explicitly cached.
No archived state substitutes for a live read. Each snapshot and verification is pinned to one block.

Shared ABI/readers live in `lib/web3/artifacts/marketEngine.ts` and `lib/gateway/marketEngine.ts`.
They expose engine NAV (nullable when marks are unavailable), supply, optional account shares,
underlying/idle/wallet balances and position liquidity/range. RWA reads add dated mark, band,
freshness/grace, pause, swap switch and issuer flags. The UI never extrapolates a return.

Registry verification requires an explicitly approved concrete owned-wrapper runtime through
`MARKET_OWNED_ENGINE_CODEHASHES_84532`, configured owner and quote, canonical USDC, the bound hook,
verified adapter→underlying mapping, matching manager/mark and pool id. Underlying token order
must correspond to virtual pool order. Ordinary engine codehash approval cannot admit this model.
The unit reader explicitly permits inactive inspection; registry admission still requires activation.

Old proof JSON, deployment records and its reader live in `config/rwa-archive/`; the proof page
is visibly archived and keeps its original transaction hashes. Old mock contracts, installer,
live-trade writer and background trading/refresh scripts are removed. The retired writer URL
returns 410. Meaningful refusal, governance, band and MW-03 assertions run against owned pools.

## Original rollout verification (historical)

Validation is local; both pinned router dispatch dependencies are present.

- TypeScript: `pnpm exec tsc --noEmit --incremental false` passes.
- App: `pnpm test` passes, **659 tests across 87 files**.
- Installer: `forge script ...RehearseRwaOwnedPool` passes, engine remains inactive.
- `pnpm context:sync` run; `pnpm context:check` and `git diff --check` pass.
- After `forge clean`, `forge test`: **185 passed, 0 failed, 3 existing fork skips; 188 total
  across 24 suites** (the previous 184 passes plus the installer artifact-consistency regression).
  RPC environment variables were unset. All five MW-03 regressions pass, including the
  sliding-window model fuzz; existing invariant budgets remain 256 runs × 500 calls.
- `forge build --sizes`: **63 reported runtimes, all below EIP-170**. Owned engine **24,169 B**
  (407 B headroom), ordinary engine **23,187 B**, lifecycle module **7,335 B**, hook **16,567 B**.
  Owned-engine initcode is **30,429 B**, below EIP-3860. No engine core/runtime logic was added.
- `FOUNDRY_PROFILE=permissioned_router forge test`: **48 passed, 0 failed, 0 skipped** across
  four suites, also passing after the clean default build. Eight tests exercise Universal Router
  + Permit2; forty repeat imported engine
  behavior tests. These counts are separate from the default suite.

First-party physical source-line diff against `611edbc85457ae2e9a955b13241ccff246b56e72`:
comments/blank lines included; Solidity + TS/TSX; tests, integration proofs and vendored
dependencies excluded. The archived TS reader and installer/rehearsal scripts are included.
Moved proof files are not counted as a source saving. Additional retired MJS scripts are
excluded from these totals.

| Source | Added | Removed | Net |
|---|---:|---:|---:|
| Solidity | 142 | 516 | -374 |
| TypeScript/TSX | 422 | 1,291 | -869 |
| **Total** | **564** | **1,807** | **-1,243** |

Staging was attempted but Git could not create the parent worktree's `index.lock` outside the
writable sandbox. Changes remain uncommitted on the requested branch. No push or broadcast.

### Review notes after T6b (2026-12-19, info only)

- Relay is permissionless, so anyone holding an older, still-valid signed appraisal can post it ahead of a newer
  one. The newer appraisal lands one `minUpdateInterval` later; the mark moves at most one step meanwhile.
  Appraisers should sign with short expiries and give signatures only to the relayer.
- Anyone can spend the rolling 24 h drift budget by refreshing a feed that genuinely oscillates. This affects
  availability of the next move only; nobody can post a price the feed did not publish.
- After switching from oracle to signed appraisals, the cached oracle mark stays fresh until its own
  `validUntil`. Capping it at switch time (`min(validUntil, now + minUpdateInterval)`) is an optional hardening.
