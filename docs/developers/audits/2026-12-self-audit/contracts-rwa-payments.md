# Self-audit 2026-12 — contracts-rwa-payments

## Scope

Commit `12ba2bad30876b19eb909fa03cbc3393755c91d0` (branch `audit/2026-12-self-audit`).

- `contracts-v4/src/rwa/MintwareRwaWrapper.sol` (sync and async ERC-7540 style wrapper)
- `contracts-v4/src/rwa/MintwareRwaAppraisalHook.sol` (appraisal and liquid modes)
- `contracts-v4/src/payments/MintwareYieldVault.sol`, `MintwarePaymentGateway.sol`, `IYieldVault.sol`
- `contracts-v4/src/MintwareWeightedDistributor.sol` (+ `lib/MWGuardianPausable.sol`, `lib/MWTimelockedOracleSigner.sol`)
- Off-chain callers: `lib/rwa/*`, `lib/rewards/vault/*`, `app/api/(rewards)/cron/vault-weighted-epoch-close/route.ts`,
  `app/api/(rewards)/vault/weighted-claim/route.ts`, migration `20260807000002_weighted_epoch_schema.sql`.
- Context checked against `.claude/STATE.md`: Earn vault + refill gateway are current products (testnet, pre-enable card);
  the RWA appraisal hook is in the Base Sepolia owned-pool demo (installation pending); the weighted distributor
  is not listed in `config/deployments.json`, but its cron is scheduled in `vercel.json`. Treasury issuance, Arc and
  Lithic paths were out of scope.

## Method

- Line-by-line read of every contract in scope and of the off-chain pipeline that signs and submits epoch roots.
- Read the existing tests (`contracts-v4/test/payments/MintwareYieldVault.t.sol`, `contracts-v4/test/rwa/*`) to
  learn intended invariants. RWAPAY-01 contradicts an invariant the repo's own test states for `withdraw()`.
- Forge PoCs: `contracts-v4/test/self-audit-2026-12/RwaPayFindings.t.sol` (new) and `RwaPaymentsPoC.t.sol` (from an
  earlier attempt, re-run and re-verified). Command:
  `forge test --out docs/developers/audits/2026-12-self-audit/rwa-payments-forge-out --cache-path docs/developers/audits/2026-12-self-audit/rwa-payments-forge-cache --match-path 'contracts-v4/test/self-audit-2026-12/RwaPay*' -vv`
  → output in `contracts-rwa-payments-forge-poc2.txt`. Every finding test fails as expected; the control test passes.
- Vitest PoCs: `lib/__self_audit_2026_12__/rwaPayWeightedEpoch.test.ts` (signing and submission fully mocked; no key
  material, no network) → `contracts-rwa-payments-vitest2.txt`, 4/4 fail as expected.
- Searched prior audits (`docs/developers/audits/`) for these issues; found no prior reference.

## Summary

| ID | Title | Severity | Confidence |
|---|---|---|---|
| RWAPAY-01 | Earn `redeem()`/refill socialise source exit surcharges to remaining holders | medium | confirmed |
| RWAPAY-02 | `Refilled` event reports requested shares, not burned shares | low | confirmed |
| RWAPAY-03 | Epoch-close cron reports success without receipt or persistence check; proofs can be lost | medium | confirmed |
| RWAPAY-04 | Per-leaf `Math.round` lets signed totals exceed the pot (close reverts) | low | confirmed |
| RWAPAY-05 | Cron never reconciles epoch number; stale signatures; possible proof overwrite | low | likely |
| RWAPAY-06 | Wrapper exact-quote `fulfillRedeem` griefable by donation during shortfall | low | confirmed |
| RWAPAY-07 | Distributor owner can pause through the claim window and sweep allocations | low | confirmed |
| RWAPAY-08 | Oracle role docs (`root`) disagree with code (`weight`) for weighted close | info | confirmed |

Counts: critical 0 · high 0 · medium 2 · low 5 · info 1.

## Findings

### RWAPAY-01 — Earn redeem()/gatewayRedeem() socialise source exit surcharges (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `redeem`/`gatewayRedeem` burn exactly `shares_` and cut the payout by the source cost above those shares' value; remaining holders unharmed. Tests in `MintwareYieldVaultRedeemSurcharge.t.sol`.

**Evidence.** `MintwareYieldVault.redeem` (`:192-206`) and `_redeemFor` (`:219-227`) set `target = min(previewRedeem(shares_), liquid)`,
call `_pull(target)`, which measures `cost = cashUsed + (sourceBefore - sourceAfter)` (`:243`), then convert cost to
`burned` (`:198`, `:225`) and **cap** `burned` at `shares_` (`:199`, `:226`). If the source debits more NAV than it
delivers, `burned` would exceed `shares_`. The cap drops the excess, and remaining holders absorb it. `withdraw()`
instead burns the cost-based shares (`:178-180`) and reverts if the owner lacks them. The repo's own test
`test_withdraw_source_surcharge_does_not_reduce_remaining_holders_value` states the property that redeem breaks.

**Impact.** Bounded value transfer to every redeemer and every card-refill member, equal to the source's exit
cost. PoC: with a 1% surcharge, Alice redeeming half her position cut Bob's 1000-unit claim to 996.67. A full redeem
or a refill shows the same effect. It needs a source whose exit debit exceeds delivered value, for example
non-linear exit pricing, an adapter rounding against the vault, or a source fee not reflected in `previewRedeem`.
The production `MintwareERC4626YieldAdapter` values via `previewRedeem`, which is linear for a standard
fee-charging 4626 source, so realistic magnitude depends on the curated source.

**Reproduction.** `RwaPayEarnTest::test_RWAPAY01_{partial,full}_redeem_*`, `test_RWAPAY01_refill_*` fail;
`test_control_withdraw_charges_exiter` passes.

**Fix direction.** Size the pull so cost-derived shares never exceed `shares_` (reduce target, or revert as `withdraw` does).

### RWAPAY-02 — Refilled event overstates burned shares (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `Refilled` reports the measured share burn.

`MintwarePaymentGateway.refill` sets `burned = shares` (`:115`) before `gatewayRedeem` (`:116`), which burns fewer
shares when liquidity is short. The event (`:120`) reported 500e9 shares against 100e9 actually burned in the PoC.
Off-chain ledgers driven by the event will drift. Fix: emit the measured balance delta.

### RWAPAY-03 — Epoch-close cron: no receipt, no persistence check, non-reproducible tree (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Cron saves the tree first (tx_hash null), checks every DB error, simulates, waits for a successful receipt, then records tx_hash and advances the counter; claim route serves only confirmed epochs.

`route.ts:130` submits and gets a hash, never waits for a receipt, and `:141` upserts the claim index without reading
`error`. `:156` then counts the vault as closed. If persistence fails after a successful on-chain close, the committed
root has no served proofs. The tree cannot be rebuilt, because `daysHeld` derives from `Date.now()` (`:97`) and
percentiles are fetched live. A reverted close is still recorded as closed. Rewards would be swept to the
funder-of-record after 90 days. Pre-enable today: the distributor is undeployed and no code writes
`vault_lp_positions`. PoC: `rwaPayWeightedEpoch.test.ts` "RWAPAY-03".

### RWAPAY-04 — Rounded leaves exceed the funded pot (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Largest-remainder allocation never exceeds the funded pot.

`toWei` uses `Math.round` per leaf (`twoTokenMerkleBuilder.ts:42`). Three LPs splitting a 2-wei pot get 1 wei each
(total 3). Float scaling by `10**18` loses precision above 2^53. The pot comes from DB floats (`route.ts:120`), not
on-chain `pot0/pot1`. The contract's C5 check (`MintwareWeightedDistributor.sol:256`) reverts `OverAllocated`, so this
is a liveness issue, not a loss.

### RWAPAY-05 — Epoch number never reconciled; possible proof overwrite (low, likely)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Counter advances after a confirmed close; a confirmed epoch is never re-signed; unresolved pending rows stop for an operator.

No code updates `social_vaults.current_epoch`, `fees0/fees1`, or `epoch_ends_at`, and the cron ignores `epoch_ends_at`.
The contract increments `currentEpoch` on close (`:267`), so every run after the first signs a stale epoch
(`InvalidOracleSignature` on-chain). Funds funded into later epochs cannot be swept, because `sweep` requires `closed`;
manual oracle signing is the only recovery. If a submission for the stale epoch still returns a hash (the prior tx
still pending, or an RPC path that does not simulate), the upsert on `(vault_id, epoch_number)` (`:153`) replaces the
confirmed epoch's proofs. The PoC shows the overwrite with the submit step mocked. With viem's default gas
estimation, a reverting close throws instead, hence "likely".

### RWAPAY-06 — Exact-quote fulfil griefable during shortfall (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `fulfillRedeem`'s third argument is now a floor; the live quote is reserved, so donations can't grief it.

`fulfillRedeem` requires `assets == convertToAssets(shares)` (`MintwareRwaWrapper.sol:336`). In a shortfall,
`totalAssets()` is the raw `balanceOf` minus the reserve (`:156`, `:280`). A 2-unit transfer from any eligible holder
front-runs the issuer's tx and makes it revert `InvalidAmount`. It delays redemptions exactly when backing is impaired.

### RWAPAY-07 — Pause consumes the claim window; owner can sweep allocations (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Paused time is metered; an epoch's sweep waits expiry + pause time since close.

`claim` (`:280`) and `sweep` (`:322`) are both `whenNotPaused`, while `expiry` keeps running. The owner can call
`setMaxPauseDuration(0)` instantly, which disables `unpauseAfterTimeout`, pause past expiry, then unpause and
`sweep`. Sweep sends `pot - claimed`, including allocated leaves, to `funder` (`:335`). The PoC claim then reverts
`AlreadySwept`. This is a privileged-role abuse path beyond the documented protective kill-switch.

### RWAPAY-08 — Signer role mismatch (info)

`lib/web3/oracleKeys.ts:15` says the `root` role signs WeightedDistributor closes. The orchestrator uses `weight`
(`weightedEpochOrchestrator.ts:121`).

## Checked and found sound

- **Earn vault share math.** VIRTUAL=1000 offset with `+1` asset term resists donation/first-depositor inflation (existing
  test plus reading). The performance fee only charges above a high-water mark, and `feeTerms` is a bounded fail-open
  staticcall (30k gas, return-size and ceiling checks), so a broken policy cannot block exits. `setFeePolicy` is
  one-time and only allowed on an empty vault. Pending fee shares are included in previews, and every mutator accrues first.
- **Earn illiquidity.** `_pull` measures received cash by balance delta, swallows adapter reverts, and burns only
  cost-backed shares, so unpaid shares stay with the holder. The allowance refund in `redeem` uses the
  pre-spend value correctly.
- **Gateway.** Only the gateway can `registerDestination`, and it must equal the member's own `bufferOf`, set by the
  member with a 48-hour delay. `gatewayRedeem` only burns the named member's shares to that destination. Refill IDs are
  single-use, and caps count delivered assets, with a post-check `delivered <= remaining`. Cap raises are
  timelocked (`MWTimelockedRiskParams`) and decreases are instant. `revokeBuffer` leaving `destinationOf` stale is
  harmless because `refill` gates on `bufferOf`.
- **RWA wrapper.** Deposits mint 1:1 only when fully backed (`_backed`), with exact balance-delta checks on both sides.
  Surplus only goes to `feeSink` via `recover()`, computed against reserve plus unfulfilled supply. Sync exits are
  pro-rata with floor on redeem and ceil on withdraw. Async fulfil reserves backing at an exact on-chain quote (no
  preferential rate), claims burn the wrapper-held shares, and dust is returned to unreserved backing. Issuer rotation
  and allowlist additions are 48-hour timelocked, and `issuerEpoch` invalidates pending additions. All mutators are
  `nonReentrant`. Underlying control reads are strict (32-byte, 0/1 only).
- **Appraisal hook.** Pool binding is one-shot and checked against the verified permissions adapter, the pinned pool id and
  the engine's tokens and mark. Init requires owner, a fresh appraisal and an in-core init price. Liquidity adds are
  vault-only and permission-checked, and removals are never freshness-gated. Swaps require an allowed wrapper, an
  allowed principal, a fresh appraisal and no pause. `afterSwap` rejects any swap ending outside the spec band unless
  it narrows the gap on the same side. Keeper moves are bounded per step, per interval and by a rolling 24-hour
  absolute-drift sum; the binary-search checkpoint math handles window expiry correctly. Config and keeper changes
  are 48-hour timelocked after binding, and age and grace are frozen at pinning. Observation timestamps are
  strictly increasing and not in the future.
- **Distributor.** EIP-712 digest binds vaultId and epochNumber, and the domain binds chain and contract. Totals must be
  <= the balance-delta-credited pot. Claims are per-wallet once and capped by signed totals, blocked after sweep. Leaves
  are double-hashed (no second-preimage with internal nodes). Registration is allowlisted, and oracle rotation is
  48-hour timelocked.
- **lib/rwa.** Read-only, block-pinned reads after `verifyMarketEngine`; no signing or writes.

## Coverage limits

- No fork tests and no live RPC. The appraisal hook was reviewed by reading only; no new PoC exercised its V4 swap
  paths (the existing `OwnedPoolEngine`/`LiquidHook` suites cover them, and were not re-run here).
- RWAPAY-01's real-world magnitude depends on the curated yield source; it was not tested against a real ERC-4626 source.
- RWAPAY-05's overwrite branch depends on viem/RPC gas-estimation behaviour, which was not exercised live.
- Liquid-mode hook fee logic (fail-open fallback, toward-fee classification at entry, no post-swap band in liquid
  mode) is documented behaviour and was not stress-tested.
- `lib/org/bufferRefill.ts` (the off-chain refill orchestrator) and `lib/agentic/*` appraisal keepers call into these
  contracts but belong to other areas. They were not audited here.
- No Slither/Aderyn run.
