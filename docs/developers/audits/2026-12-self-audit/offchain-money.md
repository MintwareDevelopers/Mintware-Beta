# Self-audit December 2026: offchain-money

## Scope

Commit `12ba2bad30876b19eb909fa03cbc3393755c91d0`, branch `audit/2026-12-self-audit`.

This area covers every off-chain path that moves or accounts for value:

- `lib/gateway`, `lib/cards`, `lib/org`, `lib/treasury`, `lib/x402`, `lib/vaults`, `lib/rewards`, `lib/pools`, `lib/web3`
- the cron routes under `app/api/(rewards)/cron`
- the money routes those libraries serve: `app/api/x402/*`, `app/api/cards/bridge/webhook`, `app/api/orgs/[id]/{pay,cards/*}`, `app/api/gateway/{deposit,withdraw}` and `app/api/(rewards)/treasury/normalize-mev`

The LP Gateway position-manager, harvest and fee-ledger code named in older rules is gone at this commit (`.claude/STATE.md`, "Retired or parked"). `lib/gateway` now holds only the MarketEngine registry, curation, discovery and receipt-verified event recording, and that is what was audited.

Not duplicated here:

- **DATABASE-01 to 04** (bridge webhook ledger RLS, `begin_card_refill`/`end_card_refill` arity and missing card-funding columns, `reconcile_card_reservations` SUM(text)).
- **PLATFORM-01** (org signed-fetch does not bind the payload).
- The weighted-epoch-close cron (`lib/rewards/vault`, `app/api/(rewards)/cron/vault-weighted-epoch-close`). It is in the contracts-rwa-payments area, whose PoC `lib/__self_audit_2026_12__/contracts-rwa-payments.test.ts` already covers unchecked tree persistence and the stale DB epoch number.

## Method

**Read:**

- `.claude/STATE.md`, `BRIEF.md`, and the database, platform and claims findings in this folder.
- Every non-test source file in the scoped directories that signs, submits, or records value. Key files:
  - `bufferRefill.ts`, `bufferMonitor.ts`, `bridgeSweep.ts`, `bridgeReconcile.ts`, `bridgeOnboard.ts`, `bridgeApprove.ts`, `walletSigner.ts`, `cardFundingReader.ts`
  - `bridge.ts`, `bridgeClient.ts`, `sweep.ts`
  - `spendLog.ts`
  - `x402/*`
  - `universal/{settler,distributionBridge,bridgeCron,store}.ts`, `rewards/treasury/sweep.ts`
  - `onchainPublisher.ts`, `oracleSigner.ts`, `oracleKeys.ts`
  - `gateway/{recordAuth,costBasis,registry,curateAuth}.ts`
  - all cron routes, and the relevant migrations (`org_cards` CHECK, `universal_reward_epochs`, `distributions` unique index)

**Ran:** `pnpm exec vitest run lib/__self_audit_2026_12__/offchainMoney`. That is 9 tests: 8 fail as designed (each asserts the safe behaviour) and 1 static precondition passes. The output is saved to `offchain-money.poc-results.txt`.

The PoCs make no network calls and read no env secrets. Wallets are `generatePrivateKey()` throwaways, and every chain write and Supabase call is faked.

## Summary

| ID | Title | Severity | Confidence |
|---|---|---|---|
| OFFCHAIN-MONEY-04 | Universal bridge re-signs one Merkle root under a new epoch after a lost post-sign write | high | confirmed |
| OFFCHAIN-MONEY-01 | x402 serves paid responses before settlement; one unfunded authorization is replayable | medium | confirmed |
| OFFCHAIN-MONEY-02 | x402 "exact" accepts any amount up to the price | medium | confirmed |
| OFFCHAIN-MONEY-03 | Public `/api/x402/settle` makes the root seat pay gas for caller-chosen contracts and networks | medium | confirmed |
| OFFCHAIN-MONEY-08 | Mainnet MEV normalizer executes unvalidated LI.FI calldata, spender and gas price with a raw key | medium | likely |
| OFFCHAIN-MONEY-05 | Bridge refund sweep targets the org treasury with a selector the vault lacks | low | confirmed |
| OFFCHAIN-MONEY-06 | Go-live writes `state='live'`, which the CHECK rejects and refill refuses | low | confirmed |
| OFFCHAIN-MONEY-07 | Treasury pay daily cap fails open and is a non-atomic check-then-insert | low | confirmed |
| OFFCHAIN-MONEY-09 | Universal settler non-atomic writes stall the pipeline | low | likely |
| OFFCHAIN-MONEY-10 | Bridge webhook dedups before processing; a failed refill is never retried | low | likely |
| OFFCHAIN-MONEY-11 | Root seat concentrates refill, x402 gas and root signing; defaults to a shared raw key | low | confirmed |
| OFFCHAIN-MONEY-12 | Legacy treasury sweep marks leaves claimed without a receipt status | info | confirmed |

## Findings

### OFFCHAIN-MONEY-04: Universal bridge re-signs the same root under a new epoch (high, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** The epoch is linked to its distribution row by a guarded write (`distribution_id IS NULL`) before any signature; retries reuse that row's epoch number, unlinked rows carrying the same root are adopted, and the cron resumes linked-but-unpublished epochs. PoC now passes; regressions in `lib/rewards/universal/distributionBridge.test.ts`.

**Evidence.** In `lib/rewards/universal/distributionBridge.ts`:

- Line 135: the only "already bridged" guard is `epoch.distribution_id`.
- Line 154: picks `max(epoch_number)+1`.
- Line 226: `publishDistribution` signs `RootPublication{campaignId, epochNumber, root, deadline}` and stores it with `status='published'` (`onchainPublisher.ts:199,220`).
- Line 237: `distribution_id` is written last, after the signature exists.

`bridgeCron.ts:23` retries every epoch whose `distribution_id` is null, and the universal-pipeline cron runs daily.

**Impact.** If the line-237 update fails, or the process dies between signing and that update, the next run signs the same root for epoch N+1. The distributor's double-claim bitmap is per (campaign, epoch), so every leaf becomes claimable twice. The extra claims draw down the campaign's balance, and later claimants receive nothing. The realistic trigger is a transient DB or network error or a serverless timeout; the attacker only needs to claim.

**Reproduction.** In `offchainMoney.test.ts` "OFFCHAIN-MONEY-04", `publishDistribution` is called for `{epoch:1, root:R}` and then `{epoch:2, root:R}`.

**Fix direction.** Claim the epoch and reserve its `epoch_number` in one guarded write before signing. On retry, reuse the reserved number and stored signature.

### OFFCHAIN-MONEY-01: x402 resource served before settlement, replayable and unfunded (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Paid score routes settle and require success before serving (402 `settlement_failed` otherwise); the settler simulates before broadcasting (no fixed gas).

**Evidence.**

- `require402.ts:86` verifies only structure and signature.
- `directFacilitator.ts:16-31` performs no balance, nonce-state or used-authorization check.
- `score/route.ts:51-54` and `scores/route.ts:72-84` serve, then fire-and-forget `settle`, ignoring its result.
- `directSettler.ts:84` broadcasts with a fixed `gas: 150_000n`, so a reverting transfer is still mined and paid for.

**Impact.**

- Unlimited free paid responses from one signature by an empty wallet, until `validBefore`.
- Every replay burns the root seat's gas (see OFFCHAIN-MONEY-11).

**Reproduction.** The same header is served twice while both settlement writes report `reverted`.

**Fix direction.** Settle and await a successful receipt before serving. Alternatively, reserve `(from, nonce)` durably and check `authorizationState` and `balanceOf` first.

### OFFCHAIN-MONEY-02: "exact" payment accepts any amount up to the price (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Scheme `exact` requires value == maxAmountRequired (`amount_not_exact`).

**Evidence.**

- `protocol.ts:108-109` only checks `0 < value <= maxAmountRequired`.
- The header comment at `scores/route.ts:5` claims the facilitator enforces equality.

**Reproduction.** A 1-atomic-unit authorization buys 50 lookups priced at 500000 (HTTP 200).

**Fix direction.** Require `value == maxAmountRequired` for the exact scheme.

### OFFCHAIN-MONEY-03: Open settle relay paid by the root seat (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Facilitator and settle route pin payTo to the configured payee, asset to canonical USDC and network to the supported list before any chain call; route rate-limited.

**Evidence.**

- `settle/route.ts:17-18` uses `auth: 'none'`, has no `rateLimit`, and takes caller-supplied `paymentRequirements`.
- `DirectFacilitator.settle` does not apply `supportedNetworks`.
- `directSettler.ts:42-44` maps `base` to chain 8453.
- `directSettler.ts:111` accepts any address as the token.
- `directSettler.ts:74` pays gas from `getOracleSigner('root')`.

**Impact.** The attacker signs with their own key over a domain whose `verifyingContract` is their own contract. Each POST then costs Mintware up to 150k gas, including on Base mainnet if the seat is funded there. Draining that seat stops card refills, x402 and reward publication.

**Reproduction.** The writer is invoked for `network:'base'` with an arbitrary asset while only `base-sepolia` is supported. A static check confirms the route has no auth and no rate limit.

**Fix direction.**

- Accept only server-issued requirements, with `payTo` and `asset` pinned to config.
- Enforce the network allowlist in settle.
- Rate-limit the route.
- Pay gas from a dedicated low-balance seat.

### OFFCHAIN-MONEY-08: MEV normalizer trusts LI.FI for spender, calldata and gas price (medium, likely)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** LI.FI quotes are validated: `to`/spender pinned to the Base diamond (other chains refused), tokens/amounts/recipient/min-out checked, gas price from our RPC and capped, every receipt status checked. Key still raw env (ops follow-up).

**Evidence.**

- `normalize-mev` is scheduled daily (`.claude/STATE.md` crons).
- `sweep.ts:380` uses a raw `MEV_TREASURY_PRIVATE_KEY`/`TREASURY_PRIVATE_KEY` on Base mainnet.
- `sweep.ts:467` approves the full balance to `estimate.approvalAddress`.
- `sweep.ts:478` sends `transactionRequest.{to,data,value,gasLimit,gasPrice}` with no allowlist and no minimum-out.
- `sweep.ts:122` sets `skipSimulation=true`.
- `sweep.ts:485,521`: neither receipt status is checked.

**Condition.** The route throws before signing unless a fee-vault address variable is set. Its current value was not checked, by rule.

**Reproduction.** Not reproduced; doing so needs network access.

**Fix direction.**

- Pin the router and spender addresses.
- Use an independent minimum-out and a gas-price cap.
- Check every receipt status.
- Move the key to a Privy seat, or unschedule the route if FeeVault is retired.

### OFFCHAIN-MONEY-05: Refund sweep wiring (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Sweep deposits into the verified card funding vault via `deposit(assets, receiver)`; unset vault skips.

**Evidence.** In `webhook/route.ts`:

- Lines 103, 111 and 119 use `treasury_vault_address`/`treasury_chain_id`, while refill and `cardFundingReader.ts:16` require the separate card-funding vault.
- `sweep.ts:13` encodes `depositUSDC(uint256,uint256,address)` (selector `0xa08fcc1a`), which is absent from `YIELD_VAULT_ABI`.
- `bridgeSweep.ts:55` confirms the approve before sending a deposit that reverts.

**Impact.** With the sweep enabled, each refund leaves a dangling member-to-treasury allowance and the surplus is never swept. The design also points member surplus at the org treasury instead of the member's position. No loss today: the flag is dark.

### OFFCHAIN-MONEY-06: Go-live state mismatch (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Go-live writes `OPEN` and never reopens a closed card.

**Evidence.**

- `onboard/route.ts:141` writes `state:'live'` and ignores the update error.
- The CHECK at `20260819000004_org_card_accounts.sql:28` allows only `OPEN`, `PAUSED` and `CLOSED`.
- `bufferRefill.ts:388` requires `OPEN` for cron and reactive refills.

**Impact.** Onboarding never completes. With a patched schema, refills never run after go-live, so the card declines. Fail-closed.

### OFFCHAIN-MONEY-07: Pay daily cap (low, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Ledger read error refuses (503); cap check and insert are atomic in migration `20261218000027` (not yet applied — pay returns 503 until it is).

**Evidence.**

- `spendLog.ts:135-137` returns `0n` on a query error.
- `pay/route.ts:65` reads the cap and `pay/route.ts:97` inserts in a separate request.
- `pay/route.ts:108` returns `ok:true` even when recording returned `[]`.

**Impact.** Bounded: legs are recorded, not settled, at this commit. The cap is the gate the future settle path will rely on.

**Reproduction.** The fail-open read is reproduced. The race is reasoned, not run against Postgres.

### OFFCHAIN-MONEY-09: Settler atomicity (low, likely)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Settler resumes a half-written epoch idempotently and never rewrites a published root.

**Evidence.**

- `settler.ts:108` inserts the epoch with `status='published'` and its root.
- `settler.ts:154` inserts the allocations.
- `settler.ts:163` marks the signals.
- The `epoch_key` UNIQUE constraint is at `20260401000003...sql:3`.

**Impact.** A failure after line 108 makes every later run throw on the duplicate key, which blocks all later epochs and the bridge step (`universal-pipeline/route.ts:29-30`). If the allocation insert failed, the orphan epoch is bridged with no allocation rows.

### OFFCHAIN-MONEY-10: Webhook dedup before processing (low, likely)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Transient failures release the event id and return 503 so Bridge redelivers (migration `20261218000026`).

**Evidence.**

- `webhook/route.ts:56-65` records the event id first.
- `webhook/route.ts:134-139` always acks 200.
- The backstop cron `card-buffer-refill` is not scheduled (`route.ts:12`, STATE crons).

**Impact.** A transient refill failure is not retried until the next spend, so the buffer can run dry and cards decline.

### OFFCHAIN-MONEY-11: Root seat concentration and default (low, confirmed)

**Status (2026-12-18): open (ops).** Code still defaults `ORACLE_SIGNER_PROVIDER` to `env-key` with the shared `DISTRIBUTOR_PRIVATE_KEY` fallback, contrary to `.claude/rules/deployments.md`; a key-custody decision.

**Evidence.**

- `oracleSigner.ts:49` defaults to `env-key`.
- `oracleKeys.ts:30-33` falls back to the shared `DISTRIBUTOR_PRIVATE_KEY`/`ORACLE_PRIVATE_KEY`.
- One `root` seat is used at `bufferRefill.ts:424`, `directSettler.ts:74` and `onchainPublisher.ts:168`.

**Impact.** This seat is the blast radius for OFFCHAIN-MONEY-01 and 03.

### OFFCHAIN-MONEY-12: Legacy treasury sweep receipt status (info, confirmed)

**Evidence.**

- `cron/treasury/sweep/route.ts:156-162` marks leaves claimed regardless of `receipt.status`.
- Line 135 fabricates a deadline that cannot match the signed deadline.

The route is unscheduled and serves shelved campaign tables.

## Checked and found sound

- **Card refill core (`bufferRefill.ts`).** The design holds given the RPCs DATABASE-02 says are missing from committed SQL; at this commit it fails closed:
  - An ambiguous outcome (hash present, hashless, or pending) blocks new refill ids.
  - Hashless recovery reads `refillDone`.
  - The deficit is re-synced after the lease.
  - The destination is re-verified against `bufferOf`.
  - Rate room is refunded only on a proven revert or pre-submit exit.
  - A token-fenced release is used.
- **Buffer balance sync (`bufferMonitor.ts`).** The destination comes from on-chain `bufferOf`, not the DB, and a binding mismatch is refused. The treasury vault and Treasury-marker vaults are rejected as funding sources (`cardFundingReader.ts`).
- **Bridge webhook authentication.** HMAC over the raw body with constant-time compare, a 300 s freshness window checked after the HMAC, fail-closed when the secret is unset, and a refund-reversal sign that is handled.
- **Bridge allowance.** Capped by days × cap, the buffer-headroom multiple, and a $50k hard max, with receipt confirmation before `bridge_approved_at`. The spender comes from config only.
- **EIP-3009 verification** binds from, to, value, window and nonce under the USDC domain, with strict hex shapes. The weakness is what happens around it (01–03), not the signature check itself.
- **MarketEngine deposit/withdraw recording.**
  - The signed `txHash`/`pool` must equal the body, replay is keyed on the message (malleability-safe), and the receipt is read on the registry chain and must have succeeded.
  - The event must come from a verified registry engine and name the caller.
  - The `tx_hash` primary key gives idempotency.
  - Cost basis refuses to guess (reports incomplete) and is display-only.
- **Curator auth** uses a canonical message bound to action, candidate and issuedAt, against an allowlist that is empty by default.
- **Weighted-epoch signing** fails closed on missing or out-of-range percentiles and binds vaultId and epoch in the digest. Cron persistence issues are left to the contracts-rwa-payments area.
- **Universal settler policy** must sum to 10000 bps and requires a valid treasury address (fail-closed).
- **`onchainPublisher` treasury auto-claim** fails closed when the signer is not the treasury.

## Coverage limits

- No network access. LI.FI behaviour (08), RPC `eth_fillTransaction` handling, and the live values of `ORACLE_SIGNER_PROVIDER`, `X402_SETTLE_PROVIDER`, `FEE_VAULT_ADDRESS`, `UNIVERSAL_DISTRIBUTOR_ADDRESS` and the card flags were not observed. Severity assumes they may be set, as `.claude/STATE.md` and the cron list indicate.
- Viem's behaviour of skipping gas estimation when `gas` is supplied, which makes reverting x402 settles still broadcast, was confirmed from `node_modules/viem/_esm/actions/wallet/prepareTransactionRequest.js:144`. It was not run against a node.
- The archived `MintwareDistributor` contract is not in the repo. The per-(campaign, epoch) claim bitmap behind 04 is taken from `.claude/rules/smart-contracts.md` and the ABI in `onchainPublisher.ts`.
- The DB races (07, 09) were not run against a real Postgres. The fakes reproduce the control flow only.
- `lib/vaults`, `lib/pools`, `lib/gateway/discovery.ts`/`sparkline.ts` and `lib/web3` artifacts were skimmed only: they are read-only, ABI data, or data-feed code with no value movement. No findings.
