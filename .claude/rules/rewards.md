# Rewards & Campaign Engine

> **⛔ CAMPAIGNS SHELVED (2026-08-12).** The Campaign Engine described in most of this file —
> Token Reward Pools, Points Campaigns, epoch distribution, `pending_rewards`, `distributions`,
> the claim flow, and the campaign crons — was **removed from the platform** (archived to
> `docs/archive/campaigns/` + branch `archive/campaigns-surface`; Supabase tables retained but
> unwritten). **Treat every "Campaign" section below as historical.** The still-live rewards path
> is the **universal pipeline** (`lib/rewards/universal/*`) —
> see the final section and `.claude/STATE.md`. Live crons: [`deployments.md`](deployments.md).

## Two Campaign Types

| | Token Reward Pool | Points Campaign |
|---|---|---|
| Created by | Anyone (self-serve) | Whitelisted teams only |
| Reward trigger | Per swap transaction | Per epoch distribution |
| Score multipliers | No | Yes — Attribution + Sharing |
| Platform fee | 2% per tx | Flat sponsorship fee (B2B) |
| Pool | Depletes until empty | Fixed, epoch-split |
| Access | Open | `min_score` gated |

## Score Multipliers (Points Campaign only)

| Percentile | Attribution | Sharing |
|---|---|---|
| 0–33% | 1.0× | 1.0× |
| 34–66% | 1.25× | 1.15× |
| 67–100% | 1.5× | 1.3× |

Combined = `attribution_multiplier × sharing_multiplier` (max 1.95×)
Applied at point-credit time in `processPoints` (`swapHook.ts`) when `use_score_multiplier = true`.
**Not** applied at payout calculation time (audit fix C2).

## Campaign Actions

| Action | Points | Frequency |
|---|---|---|
| `trade` | 8 | Once per calendar day |
| `referral_trade` | 8 | Per referred wallet per trading day |

## Epoch Reward Formula

```
wallet_payout = (epoch_pool / epoch_count) × (wallet_points / total_points) × combined_multiplier
```

## Supabase Tables (Campaign Engine)

**`pending_rewards`** — Token Reward Pool per-tx reward locks
- Unique index: `(campaign_id, tx_hash, reward_type)` — prevents double-crediting (campaign-scoped)
- `claimable_at = now() + claim_duration_mins`
- Status: `locked → claimable → claimed`
- `amount_usd` capped at $10k

**`distributions`** — Points Campaign Merkle epoch distribution records
- `merkle_root`, `ipfs_cid`, `tx_hash`, `deadline` (bigint, nullable)
- Status: `pending → published → finalized`

**`epoch_state`** — Current epoch window + running point accumulator
- Unique partial index on `campaign_id where status = 'active'` — enforces one active epoch
- Status: `active → settling → complete`

**`activity`** — Per-action point credit ledger
- Unique constraint: `(campaign_id, tx_hash, wallet, action_type)`

**`participants`** — Joined wallets per campaign

## Claim Flow (v2)

1. `/api/claim` fetches `deadline` from `distributions.deadline` — returns 500 if null (no fallback)
2. Oracle signs EIP-712 `{ campaignId, epochNumber, merkleRoot, deadline }`
3. `ClaimCard.tsx` passes `BigInt(deadline)` as 5th of 7 params to `claim()`
4. "Claim All (N)" batch button when 2+ claimable rewards share a contract (`batchClaim`)
5. `/api/claim/mark-claimed` — Bearer-auth, marks `pending_rewards` as claimed

## Cron Jobs (Vercel Hobby — max once/day)

| Path | Schedule |
|---|---|
| `/api/cron/epoch-end` | `0 1 * * *` |
| `/api/cron/pool-settle` | `0 2 * * *` |
| `/api/treasury/sweep` | `0 3 * * *` |
| `/api/cron/vault-epoch-close` | `0 0 * * 1` (Monday) |
| `/api/cron/rwa-hold-snapshot` | `0 0 * * 1` (Monday) |

RWA incentive layer (see `docs/developers/rwa-incentive-layer.md`): campaigns carry `surface` (`defi`|`rwa`).
New `action_type`s `subscribe`/`hold`/`referral_subscribe`. `hold` credit runs off the weekly
`rwa-hold-snapshot` cron (`lib/rewards/holdSnapshot.ts`): `points = rate × vRWA_held × 7d × attribution × duration-match`,
opt-in via `actions.hold`. Permissionless — NO KYC gate; eligibility lives in the wrapped token.

Universal reward settlement now has its own pipeline: `trade_signals` ingestion, epoch close, and distribution bridge. Keep the hot path thin, do the allocation math off-chain, and make cron route responses JSON-safe because `BigInt` values from sync ranges will otherwise 500 under `NextResponse.json`.

## Archived weighted vault rewards

The weighted distributor, signer base, epoch-close cron, weighted-claim route and their exclusive app helpers were removed in T1 (2026-12-19, owner decision 5). Git history retains the implementation; historical database migrations remain. The standalone attribution-snapshot route and its shared helper remain. Engine LP fees accrue in share NAV; they do not fund a separate weighted distributor.
