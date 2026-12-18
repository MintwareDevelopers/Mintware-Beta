# Database Schema (Supabase)

Source of truth: `docs/schema.sql`

## MarketEngine tables (current)

The former LP Gateway position, fee-ledger, alert, snapshot, and cost-basis tables were dropped on 2026-10-29.
The retained MarketEngine tables are `gateway_instances` (including MarketEngine address/code-hash columns),
`gateway_instance_history`, `gateway_pool_requests`, and `market_engine_tx_events`. Registry/history/request
names retain the `gateway_` prefix for compatibility. Positions are read from the engine on-chain; transaction
events are receipt-verified and idempotent. See migration `20261028000003_remove_lp_gateway.sql` and
`20261028000002_market_engine_registry.sql`.

## Referral Tables

**`wallet_profiles`**
- `address` (pk), `ref_code`, `last_seen_at`

**`referral_records`**
- `referrer`, `referred`, `ref_code`, `status` (`pending` | `active`)

**`referral_stats`** — VIEW
- `address`, `ref_code`, `ref_link`, `tree_size`, `tree_quality`, `sharing_score`

**`waitlist`**
- Waitlist signups from landing page

## Campaign Engine Tables

**`pending_rewards`**
- `campaign_id`, `tx_hash`, `reward_type`, `amount_usd` (capped $10k), `wallet`
- `claimable_at`, `status` (`locked` | `claimable` | `claimed`)
- Unique: `(campaign_id, tx_hash, reward_type)` — campaign-scoped, prevents double-crediting

**`distributions`**
- `campaign_id`, `epoch_number`, `merkle_root`, `ipfs_cid`, `tx_hash`
- `deadline` (bigint, nullable) — required for v2 claim; 500 returned if null
- `status`: `pending → published → finalized`

**`epoch_state`**
- `campaign_id`, `total_points`, `status` (`active` | `settling` | `complete`)
- Unique partial index on `campaign_id where status = 'active'`
- `updated_at` auto-maintained by trigger

**`activity`**
- `campaign_id`, `tx_hash`, `wallet`, `action_type`, `points`
- **Unique: `(wallet, tx_hash, action_type)` — NOT campaign-scoped.** Any per-campaign idempotency
  key must therefore encode the campaign id *inside* `tx_hash` (see `holdSnapshot.ts` — `hold:<campaignId>:<epoch>:<date>`).
- `action_type` CHECK: `trade | referral_trade | subscribe | hold | referral_subscribe`
  (RWA action types added in `20260728000002`).

**`participants`**
- Joined wallets per campaign

**`campaigns`** (Supabase-side)
- Includes `closed` (bool) and `closed_at` columns
- `contract_address` — set after contract deploy
- RWA incentive layer: `surface` (`defi`|`rwa`), `linked_deal_id` (→ `vault_deals`), `duration_match_days` (`20260728000001`)

**`token_pool_deductions`** — idempotency guard for token-pool swap deductions
- PK: `(campaign_id, tx_hash)` — one deduction per swap tx
- Written atomically by `deduct_token_pool_reward_idempotent(campaign_id, tx_hash, required_usd)` RPC,
  which guards the pool decrement so concurrent/replay same-tx requests can't drain the pool twice
  (returns `'ok'|'duplicate'|'insufficient'|'not_found'`). Supersedes the non-idempotent
  `deduct_token_pool_reward()` in the swap-reward hot path (`swapHook.ts` → `processTokenPool`).

**`swap_quotes`** — server-recorded LI.FI quotes (audit HIGH #6/#7)
- `id` (uuid pk), `wallet`, `chain_id`, `sell_token`, `buy_token`, `sell_amount`, `amount_usd`
  (server-computed from LI.FI `estimate.fromAmountUSD`), `fee_bps`, `referrer`, `expires_at` (30-min TTL)
- `/api/swap/quote` persists it + returns `mw_quote_id`; `swap-event` uses the recorded `amount_usd`
  (wallet-bound) instead of the client value. Migration `20260809000002`.

## Applied Migrations

- `supabase/migrations/20260317000001_campaign_engine_schema.sql` — pending_rewards, distributions, epoch_state
- `pending_rewards` composite unique index (campaign-scoped)
- `campaigns.closed` + `campaigns.closed_at` columns
- `activity` unique constraint: `(wallet, tx_hash, action_type)` (migration `20260319000003`)
- `distributions.deadline` bigint column (nullable, backward compat)
- `20260728000001_rwa_incentive_surface.sql` — `campaigns.surface` / `linked_deal_id` / `duration_match_days` (applied)
- `20260728000002_activity_action_types.sql` — widens `activity.action_type` CHECK for RWA (`subscribe`/`hold`/`referral_subscribe`)
- `20260728000003_credit_hold_points.sql` — campaign-scoped unique index `(campaign_id, tx_hash, wallet, action_type)` + atomic idempotent `credit_hold_points()` RPC (guard-insert + participant-increment in one tx; ON CONFLICT DO NOTHING → no double-credit). The global `(wallet, tx_hash, action_type)` index stays for the DeFi path.
- `20260818000001_org_tenancy.sql` — `orgs` (name/slug/owner_wallet/treasury_vault_address —
  the last is nullable and set manually by an operator after a real Foundry deploy, never by app
  code) and `org_members` (email-invited → wallet-accepted → `OrgMembership` EAS attestation).
  Deliberately flat — no tier/role weighting. Design doc:
  `docs/developers/attribution-trust-graph-spec.md` §9a. Routes: `POST /api/orgs`,
  `POST /api/orgs/[id]/invite`, `POST /api/orgs/accept`.
- `20260819000002_matched_vault_config.sql` — adds nullable `social_vaults.match_target_usdc`
  (numeric) + `activation_threshold_bps` (int, 1–10000 CHECK) for **community-matched launch
  vaults** (`vault_kind='matched'`, written by `POST /api/vaults/matched`). `vault_kind` is free
  text (no CHECK) so `'matched'` inserts alongside `'defi'`/`'treasury'`. RLS unchanged (writes
  are service-role only). Powers the launch flow at `/app/liquidity/launch`.
- `20260819000001_rls_backfill_hardening.sql` — **security: enables RLS (deny-all) on the 19
  tables that shipped WITHOUT it after the original hardening pass** — the money-path tables
  (`swap_quotes`, `token_pool_deductions`, `vault_lp_positions`, `vault_weighted_epochs`),
  `orgs`/`org_members`/`waitlist` (PII/emails), the `ai_agent_*`/`ai_*` scoring + oracle-signature
  tables, `vault_rebalance_proposals`, and the shelved RWA tables. **Exception (verified in production
  2026-12-18):** `ai_agent_profiles` and `ai_agent_scores` also carry dashboard-created `SELECT` policies
  for role `public` ("AI agent profiles/scores are publicly readable"), so the anon key can read them
  (the public agent leaderboard data); no insert/update/delete policy exists, so writes stay denied. No
  migration creates these policies. `ai_agent_leaderboard` is `security_invoker` (`20261218000030`), so it
  follows those policies. Deny-all is safe because all are
  accessed **only** via server routes on the service-role client (BYPASSRLS); none are read by the
  browser. **RLS is the only gate** — Supabase applies no REVOKE, so default anon grants otherwise
  allow direct PostgREST read/write. ⚠ Core tables (`campaigns`/`wallet_profiles`/`referral_records`/
  `participants`) live in `docs/schema.sql` (dashboard-managed, NOT a migration) — verify their prod
  RLS with the query in the migration's footer; the repo cannot confirm it.
- `20260828000002_x402_settle_events.sql` — **`x402_settle_events`** table: best-effort log of every
  x402 settle attempt (`payer`, `payee`, `resource`, `network`, `asset`, `amount_atomic`, `provider`
  — `'direct'|'relayer'|'oracle'|'deferred'`, `success`, `tx_hash`, `error_reason`, `hold_id`).
  Written from the two `Facilitator.settle()` implementations (`lib/x402/facilitator.ts`
  `YpnFacilitator`, `lib/x402/directFacilitator.ts` `DirectFacilitator`) via the fire-and-forget
  `lib/x402/settleLog.ts#logSettleEvent` — the single choke point every settle call funnels
  through regardless of route (`/api/x402/settle`, `/score`, `/scores`). Before this, no settle
  outcome was persisted anywhere; the result was serialized straight into the HTTP response and
  discarded. Pure observability today — nothing reads it yet. Deny-all RLS (service-role only,
  mirrors `20260819000001`). See memory `attribution_review_2026_08_28` for why (prerequisite for
  an eventual agent-reputation "behavior"/"contribution" signal, if that gets built).
- `20260829000001_treasury_spend_ledger.sql` — **`treasury_spend_events`** table: the unified
  org-treasury spend ledger, one row per spend across ALL rails. Columns: `org_id` (FK orgs),
  `spend_type` (`'vendor_pay'|'payroll'|'card_swipe'|'x402'|'deposit'|'withdraw'`), `provider`,
  `provider_event_ref` (+ partial UNIQUE `(provider, provider_event_ref)` for idempotency),
  `batch_id` (groups a payroll run), `initiated_by`+`initiator_role`, `from_wallet`, `to_wallet`,
  `amount_atomic_usdc` (text, uint256-safe), `asset`, `chain_id`, `category`, `memo`, `status`
  (`'recorded'|'settled'|'failed'`), `settled`, `settle_tx`, `receipt_status`, `shares_burned`,
  `error_reason`, `latency_ms`, `created_at`, `settled_at`. **Reconciliation rule:** a row is only
  marked `settled` after its tx mines with `receipt.status === 'success'` (mirrors
  `lib/org/settleSwipe.ts`; a reverted tx never reads as paid). Union of the two proven schemas
  (`card_swipe_events` tenancy/idempotency/settle-triplet + `x402_settle_events` observability/actor
  indexes) plus the `spend_type` discriminator. Written by `lib/treasury/spendLog.ts`
  (`recordSpendEvents`/`markSpendSettled`/`markSpendFailed`/`spentTodayAtomic`); vendor pay + payroll
  (`/api/orgs/[id]/pay`) record here today (cards/x402/deposits join in the reporting-feed follow-up).
  Deny-all RLS, service-role only (mirrors `20260819000001`). Closes the gap where vendor pay +
  payroll persisted nothing. See memory `treasury_spend_ledger`.
- `20260824000001_x402_standing_permits.sql` — **`x402_standing_permits`** table: the agent twin of
  the `org_cards` permit columns (`20260819000003`). Payer-keyed store of a standing EIP-712
  `DelegatedSpendPermit` (columns `payer`, `gateway`, `chain_id`, `permit_user`,
  `max_daily_spend_usdc`, `nonce`, `deadline`, `signature`) so an x402 agent — who need NOT be an org
  member — registers ONE permit and every pay-per-call settle reuses it. Unique `(payer, gateway)`;
  re-registering upserts (newest wins). **Deny-all RLS** (service-role only, mirrors
  `20260819000001`) — written by `POST /api/x402/permit`, read by `/api/x402/settle` via
  `lib/x402/permitStore.ts`; never browser-read. The permit is verified against the SAME scheme the
  card flow uses (`lib/org/spendPermit.ts` — domain `Mintware Payment Gateway`/`2.0`, typehash
  `DelegatedSpendPermit(address user,uint256 maxDailySpendUSDC,uint256 nonce,uint256 deadline)`).
- `20261028000002_market_engine_registry.sql` — adds MarketEngine verification fields to `gateway_instances`
  and creates `market_engine_tx_events`; positions remain chain-derived.
- `20261028000003_remove_lp_gateway.sql` — drops legacy position, cost-basis, snapshot, alert, and fee-ledger
  tables/views and the associated RPCs. It preserves the curation/registry/history tables and card-spend data.
- Historical Gateway fee-ledger migrations describe objects subsequently removed; they are not the current schema.
- `20261028000001_drop_dead_tables.sql` — **cleanup (Disk IO / memory pressure on the Free instance):** drops 18
  relations nothing on `main` references — `participants`, `campaign_leaderboard` (view), `campaign_payouts`,
  `epoch_state`, `swap_events`, `swap_quotes`, `token_pool_deductions`, `vault_deals`/`vault_issuers`/
  `vault_deal_documents`/`vault_redemptions`/`vault_seeding`, `seed_contributions`, `team_seeds`,
  `ai_campaign_volume`, `ai_volume_campaigns`, `auth_nonces`, `wallet_activity` — plus the uncalled campaign-era
  functions over them, and the `campaigns.linked_deal_id` FK (column kept). No CASCADE: any outside dependency
  aborts the whole migration. Sections above describing these tables are historical. `campaigns`, `activity`,
  `distributions`, `pending_rewards` and the vault reward tables stay until their code is deleted.


## Agentic hosted ops journal (T46 — committed, unapplied)

`20261214203006_agentic_ops_journal.sql` adds **`public.agentic_ops_events`**:
UUID `id` primary key, monotonic identity `sequence`, `created_at` database insertion timestamp,
generated text `entry` / `skill` / `kind` / `run_id`, unique SHA-256 `digest`, and object `payload`
JSONB capped at 262,144 bytes of JSONB text. Indexes include `(entry, created_at)`, `run_id`,
insertion time, and projection keys. Replay uses sequence, not payload timestamps.

Append-only: UPDATE/DELETE refusal trigger, no direct table or sequence grants, deny-all RLS.
Only service role may execute `agentic_ops_append`, `agentic_ops_entries`, `agentic_ops_lock`;
all use a fixed empty search path. No anon/authenticated reads or RPC grants. Lock state is also
append-only in this table, excluded from application projections. Reads preserve latest projection
inputs with bounded history and refuse results over 5,000 events / 8 MiB rather than truncate.

Default stays local JSONL. Owner rollout: **code → migration → `AGENTIC_STORE=supabase`**.
No remote migration application is part of this ticket. See [agentic.md](agentic.md) for import,
read-window semantics, limits, recovery, and test commands.

## Agentic public status (T49 — committed, unapplied)

`20261214204959_agentic_public_status.sql` adds no table. It adds a partial journal index for
engine/chain/skill/sequence and the read-only **`public.agentic_public_status()`** SECURITY DEFINER
function with fixed empty search path. EXECUTE is revoked from PUBLIC/anon/authenticated and granted
only to service_role. Existing deny-all journal table permissions are unchanged.

Return columns: `engine text`, `chain_id integer`, `checked_at timestamptz`, `status text`,
`issue_code text`, `open_escalations integer`, `appraisal_age_secs double precision`. Status and issue
codes are fixed CASE outputs, never journal text. No raw payloads, titles, audience/recipient details,
or addresses other than engines are returned. Latest explicit public engine-bound supervisor results
use sequence ordering; unresolved inbox projections include acknowledged escalations. Ops/monitor
or appraisal freshness cannot be renewed by servicing. Historical unbound and local-fork observations
do not qualify. Price-within-limits requires numerical snapshot evidence; stale/invalid checks pause.

Server read gated by `AGENTIC_PUBLIC_STATUS_ENABLED` (exactly `true`, default off), cached 60 seconds.
Off makes no DB call. Missing function/table is discovered by the first RPC and cached as no display.
The UI expires observations after 26 hours even while open. Migration is **not remotely applied**;
rollout remains code → owner-applied migrations → real hosted observation → flag. Local SQL tests use
PGlite and the existing full agentic migration suite; see [agentic.md](agentic.md).
