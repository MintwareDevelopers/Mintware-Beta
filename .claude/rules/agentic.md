# Agent layer (`lib/agentic`) — testnet-only, default OFF

**One home** for the agent layer's surfaces, flags, migrations and test rules. Public local setup:
[`docs/agentic/README.md`](../../docs/agentic/README.md).

## What it is

Policy-bounded agents that read admitted markets and reviewed documents, prepare bounded actions and
record every decision for human review: monitoring, capital operations (re-centre / harvest / recall,
sized to pool depth), RWA appraisal preparation (trusted appraiser keys only), asset onboarding, holder
servicing, NAV reporting, a supervisor with one routed inbox, a read-only operator console, an MCP
server, and a go-live preflight/rehearsal (`pnpm agentic:golive`). **Testnet-only, unaudited,
internal-audit-only.** Inclusion in source does not establish deployment, enablement or approval to
handle real value. No paid model calls: evals run on recorded fixtures.

## Surfaces and gates (all default OFF)

- Pages under `/app/agentic` (capital, console, dossier, inbox, journey/prepare, journey/[taskId],
  launch, monitor, onboarding, ops, review) share a server layout that returns **404** unless
  `AGENTIC_UI_ENABLED` is exactly `true` or a verified development local-review session exists.
  Per-page gates remain. The UI switch grants no API access.
- POST routes under `/api/agentic` (dossier, journey, launch, monitor, monitor/run, onboarding, review)
  each have their own server-only flag: `AGENTIC_DOSSIER_ENABLED`, `AGENTIC_JOURNEY_ENABLED`,
  `AGENTIC_LAUNCH_ENABLED`, `AGENTIC_MONITOR_ENABLED`, `AGENTIC_ONBOARDING_ENABLED` (+ local token/origin),
  `AGENTIC_CONSOLE_ENABLED`, `AGENTIC_LOCAL_REVIEW` (development mode, loopback host, live launcher and
  its database binding only). Unset in production ⇒ 404 before any database access.
- No cron or scheduler. Agent runs are CLI-driven (`scripts/agentic-*.ts`). The
  `agentic-internal-audit` GitHub workflow is `workflow_dispatch` only.

## Database

Seven `supabase/migrations/*_agentic_*.sql` files (twelve relations: asset versions/reviewers,
preparation tasks/plans/approvals/attempts/events, fact decisions, monitoring operators/runs/findings/
events). **Committed, unapplied in production.** Order when enabling: ship code first, then apply
migrations, then set flags.

## Contracts

Agentic-era contract changes (keeper bounds, `MintwareMarketPolicy`, protocol and adapter-yield fees,
multi-venue yield adapter, `MintwareRwaWrapper` incl. async redemption, liquid-asset mode for the
appraisal hook) are **internal-audit-only and testnet-only**. No new deployment is claimed by this code;
`config/deployments.json` remains deployment truth.

## Tests

- Fork tests send only to owned Anvil on `127.0.0.1`; public RPCs are read-only; never `--broadcast`.
  Run serially (`--no-file-parallelism`). Partial `forge build`s use isolated out/cache dirs under
  ignored `tmp/`.
- Third-party documents are never committed: `node scripts/agentic/fetch-sources.mjs` fetches them by
  pinned hash into ignored `tmp/agentic-sources/`; dependent suites skip explicitly when the cache is
  missing and fail on a hash mismatch.
- Build check: `pnpm build --webpack` with all agentic flags unset, then
  `node scripts/agentic/smoke-default-off.mjs`.

**Base Sepolia live-price market (2026-12-14).** Owner broadcast T15.2/T15.3 succeeded (20/20 transactions): engine `0x582eB19E98E6EfA732C1D8065984dF5a8baF2ff6`, live Chainlink ratio mark, fee-200 / spacing-4 USDC/WETH pool `0x19f6446b131e273224f1ab9ade160960c47e174a3ef7ad1e00276717a377d45f`, seeded with `NEW_MARKET_SEED_USDC=10000000` and ~0.00695 WETH over ±1200 ticks. `NEW_MARKET_GAS_TIP_WEI=50000000` was used for the gas-funding priority margin (default remains 1 gwei). T44 records receipt provenance and read-only runtime verification in `config/deployments.json` and points agent trust/operations at this engine; the old engine has supply 0 and remains superseded, exit-available. Testnet, internal-audit-only; production Supabase registration remains an owner decision.

## RWA appraisal (2026-12-14)

The Base Sepolia RWA engine's fictional test property `wcp7-fixture` was re-appraised at 100.00 USDC per unit
(tick 230280 → 230270, keeper tx `0xe10d78f6682588537537574e7481909f416a13d773aa98f84b6652beafe35f7b`), from a
**synthetic testnet valuation** signed by the testnet appraiser key now listed in
`config/agentic/appraisal-policy.json` (`Mintware testnet appraiser (sample)`, validFrom 1797278000). The private
key lives outside the repo; `scripts/agentic/sign-appraisal.mjs` creates keys and signs reports. A real asset
needs its own real appraiser key; never reuse this sample key for one.
