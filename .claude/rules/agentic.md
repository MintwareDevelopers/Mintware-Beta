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
  `AGENTIC_CONSOLE_ENABLED`, `AGENTIC_QUESTIONS_ENABLED`, `AGENTIC_LOCAL_REVIEW` (development mode, loopback host, live launcher and
  its database binding only). Unset in production ⇒ 404 before any database access.
- The T47 GitHub Actions supervisor is scheduled every 15 minutes on main but stays inert (no `SUPABASE_SERVICE_ROLE_KEY` secret by owner choice); the live runner is the daily Vercel cron (T50). Read + prepare only
  (see below). Other agent runs are CLI-driven (`scripts/agentic-*.ts`). The
  `agentic-internal-audit` GitHub workflow is `workflow_dispatch` only.

## Database

Nine `supabase/migrations/*_agentic_*.sql` files (thirteen relations: asset versions/reviewers,
preparation tasks/plans/approvals/attempts/events, fact decisions, monitoring operators/runs/findings/
events, ops journal). **Committed, unapplied in production.** Order when enabling: ship code first, then apply
migrations, then set flags.

## Hosted supervisor journal (T46)

- Local JSONL remains the default. Server-only `AGENTIC_STORE=supabase` or
  `pnpm exec tsx scripts/agentic-supervisor.ts --once --store supabase` selects the existing
  Supabase service client. `--store local` overrides the environment. `--state-dir` still selects
  scratch/cache storage; it does not override the backend. Invalid flags and hosted errors fail
  explicitly, with no local fallback. No new browser/anon/authenticated access.
- `public.agentic_ops_events` stores JSON payloads with canonical SHA-256 digest deduplication,
  UUID identity, database insertion time, and a monotonic sequence for replay (including equal-time
  events). Payloads are capped at 256 KiB of PostgreSQL JSONB text. Client preflight also rejects
  JSON above 256 KiB; PostgreSQL's representation is authoritative near the boundary.
  Metadata indexes cover `(entry, created_at)` and `run_id`. Deny-all RLS, revoked direct grants,
  service-only append/read/lock RPCs, and an UPDATE/DELETE refusal trigger protect the journal.
- `entries({latestRuns: 100})` includes the latest runs (including interrupted runs), non-run
  history from the last 14 days, and latest inbox items, source conditions, per-entry/skill cadence,
  weekly delivery state, and human action identities regardless of age. First inbox/source records
  preserve the local projection’s insertion order. `entries({since: ISO})`
  selects history by **database insertion time** plus those projection inputs. Limits: 1–500 runs,
  5,000 returned events, 8 MiB payload text. Overflow throws `agentic_read_window_exceeded`; it
  never silently truncates inbox state. Measures describe the available window, not lifetime totals.
  Weekly workers receive the selected backend and read from the previous week's start; their
  reports label the bounded history and window-relative citations.
- Locks use append-only acquire/release records serialized by a transaction advisory lock. They
  do not expire or silently transfer ownership. If a process dies, first prove it stopped, then an
  operator can inspect the latest `_journal_lock` row for its scope and release it using
  `agentic_ops_lock(key, recorded_token, true)` with service authority. Never delete journal rows
  or force-unlock a live writer. Internal lock rows are excluded from projections.
- Import with writers stopped and a stable source copy:
  `pnpm exec tsx scripts/agentic-import-journal.ts --journal /path/to/cycles.jsonl` validates only
  (default dry-run; no service client/network). Add `--apply` to copy rows in order. The entire
  file is validated before the first write; interrupted imports can be rerun because digests
  deduplicate. A missing/malformed/oversized source fails. Do not import secrets. Scripts do not
  load `.env` files; supply existing server credentials through the process environment.
- Rollout remains **code → owner-applied migration → flag**. Migration
  `20261214203006_agentic_ops_journal.sql` is committed, **not remotely applied**. This adds no paid
  service, model call, scheduler, cron, contract change, or public status surface. Existing Supabase
  storage quotas still apply; append-only history grows and capacity must be monitored. Local skill
  task artifacts/caches remain local. The local console loader remains unchanged; hosted console
  work is T48, scheduling T47, public status T49.
- Tests: `lib/agentic/ops/supabase-store.postgres.test.ts` applies all nine agentic migrations
  against embedded Postgres and PGlite; each skips only unavailable engine startup. SQL and
  assertion failures fail. It covers privileges/RLS, immutability, idempotency, import replay,
  inbox/acknowledgement parity, distributed lock exclusion, bounded reads, and payload refusal.

## Scheduled supervisor (T47)

- `.github/workflows/agentic-supervisor.yml` runs on `*/15 * * * *` and manual
  `workflow_dispatch`, only on default branch `main`; no PR trigger or PR-head checkout.
  GitHub may delay scheduled runs. Concurrency group `agentic-supervisor` prevents overlap
  without cancelling an active run; job timeout is 10 minutes. Permissions are `contents: read`.
- After the owner applies the T46 journal migration, the owner adds repository secret
  `SUPABASE_SERVICE_ROLE_KEY` and repository variable `NEXT_PUBLIC_SUPABASE_URL`. No signing
  keys or Privy secrets belong in this workflow. Missing either setting prints exactly
  `store unavailable: hosted journal not configured` and exits 0 before skills run.
- `scripts/agentic/scheduled-runner.ts` captures the CLI's
  `--once --refresh --store supabase`, then `--report --store supabase`. Only one summary line
  is published: run UUID, open counts by audience/type, and known entry IDs with
  `ok` / `notice` / `escalation`. Open escalations or failed skills escalate; other open items,
  locks, progress or missing attempts are notices. Acknowledged/cleared/expired items do not
  count as open. Raw stdout/stderr, titles, recipients, wallet addresses and payloads are
  never printed or uploaded. Failures emit a fixed generic line and exit 1; no local fallback.
- Reads use Base Sepolia publicnode and Robinhood testnet public RPCs; no broadcasts or paid
  model calls. GitHub Actions is free for public repos on standard hosted runners. Existing
  Supabase quotas still apply. This commit does not configure credentials, apply migrations
  or activate the schedule before merge to main. Timed-out writers may leave journal locks;
  follow the T46 stopped-writer recovery procedure above before releasing one.

## Hosted team console (T48)

- `/app/agentic/console` requires exact `AGENTIC_UI_ENABLED=true`,
  `AGENTIC_CONSOLE_ENABLED=true`, and `AGENTIC_STORE=supabase`, plus a verified Privy
  bearer token or existing `privy-token` cookie with authoritative admin membership.
  Flags, missing/invalid sessions and other roles return 404 before any store calls. Role cookies
  grant no access. Only the existing admin team role is accepted; the shared RBAC ladder is unchanged (no owner role).
- The verified development local-review gate and its original file loader are unchanged.
  Hosted loading never falls back to local artifacts. One `entries({latestRuns: 100})` read supplies
  inbox, recorded market measures, roster, T35 scorecards and journal governance observations.
  Onboarding packages, demo, local governance files and corrections are available in local review.
  Missing observations stay unavailable; displayed totals describe the bounded journal window.
- `/api/agentic/console/ack` repeats the hosted gate, requires same-origin POST and a bounded,
  strict item-ID body, and reuses the supervisor inbox projection lock. It appends one inbox
  acknowledgement event with the verified actor; the blocker remains active. Lock acquire/release
  records are separate internal journal records. No approval, signing or transaction sending.
- Uses only the existing server-side Supabase service client; no new keys or browser store access.
  Deployment and flag activation remain operator work; T48 does not apply remote migrations.

## Vercel supervisor runner (T50)

- `GET /api/cron/agentic-supervisor` uses `createHandler` bearer auth with `CRON_SECRET`.
  Node runtime, force-dynamic, `maxDuration = 300`. `AGENTIC_RUNNER_ENABLED` defaults off;
  only exactly `true` together with `AGENTIC_STORE=supabase` permits work. Other settings
  return `{ran:false, reason}` without opening a store or contacting RPCs. Bad bearer is 401.
- Vercel invokes it **once a day** (`45 5 * * *`): the project is on Vercel Hobby, which rejects crons that run more than daily. It uses the existing production
  service-role configuration; do not copy keys to GitHub. Enable only one scheduled runner.
  The T47 GitHub workflow is unchanged and no-ops when its required settings are absent.
- A hosted `supervisor-run` lock prevents concurrent Vercel passes. Contention returns
  `{ran:false, reason:'locked'}`. Skills use in-process execution with abortable RPCs and
  deadline checks. The CLI retains its child processes and existing budgets.
- A pass has a 270-second work budget and starts no new skill with less than 60 seconds
  left. The run journal records `complete:false` and `skipped`; subsequent passes use normal
  cadences (no forced refresh). Servicing retains its configured budget (20 seconds default),
  appraisal reads 60 seconds, and weekly calculation 5 seconds. No partial report is delivered.
- Complete servicing scan chunks persist as `servicing_checkpoint` journal events, including
  coverage, block hash and events. Cold invocations reconstruct and validate those checkpoints;
  incomplete chunks are reread. The existing 14-day journal window covers the rolling week;
  missing/expired checkpoints safely trigger a rescan. Skill scratch uses a unique `/tmp`
  directory, removed after the run. Journal size/read limits fail closed, without a local fallback.
- Response and successful logs use exactly T47's allowlisted one-line summary. Errors return
  a fixed message, never exception text. No-op and error responses do not log report contents.
- One daily cron on the existing Hobby plan, with no additional service or subscription. The route lazy-loads
  the supervisor inside the handler: importing it at module load ran Vercel's 8 GB build out of memory.
  Function time counts toward the plan's included usage; existing Vercel/Supabase usage limits
  still apply. Owner manages enablement and usage; this ticket sets no environment variables,
  applies no migrations, and makes no broadcasts or paid model calls.

## Public market status (T49 — default OFF)

- `/app/markets` live cards and `/app/markets/[pool]` live details receive a server-only read behind
  **`AGENTIC_PUBLIC_STATUS_ENABLED === 'true'`**. Off returns null before cache/service-client access;
  no status markup and no database call. Watchlist and retired markets receive no status label.
- `20261214204959_agentic_public_status.sql` is **committed, unapplied**. Its SECURITY DEFINER
  `agentic_public_status()` uses an empty search path and service-role-only EXECUTE. It projects only
  engine, chain ID, check time, allowlisted status/issue code, open escalation count, and appraisal age.
  No payloads, titles, recipients, audiences, internal reasons, or other addresses leave the function.
  The server validates/strips the response again before serialization; nothing calls the journal read RPC.
- New supervisor skill records bind engine/chain even on failure and mark public observations only
  for non-fork runs with the real runner. Older unbound results and fixture/fork runs cannot establish
  public freshness. Latest means journal sequence, matching T46 replay. Price freshness uses ops and
  monitor; RWA uses appraisal. Servicing/credit cannot freshen them. Latest unresolved inbox items
  (including acknowledged escalations) and latest skill conditions/errors prevent an all-clear label.
- A 60-second server cache shares reads across cards/pages, including null results on missing
  function/table or read failure. Discovering absent schema requires the first RPC; it returns no UI
  and no error details, and is not retried per card. No polling, scheduler, paid call, or new service.
- Missing observations, invalid/future times, or observations older than 26 hours (agents run once a day) show
  **Agent checks paused**. Browser time updates also expire an already-open page. Copy uses fixed public
  phrases; price-within-limits requires recorded numeric price evidence. Appraisal age advances from
  the observation. No assurance/guarantee language. Reload/navigation reads through the shared cache.
- Tests: `lib/agentic/public-status.test.ts` (off/no call/render, cache, fresh/stale/issues/missing
  schema, response stripping, chain isolation, copy lint); `public-status.postgres.test.ts` executes
  the actual SQL with PGlite for permissions, ordering, issues/clearing, fork exclusion, age and failure.
  Rollout: code → owner-applied T46/T49 migrations → hosted real supervisor observation → flag.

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

## Holder questions (T56)

- `AGENTIC_QUESTIONS_ENABLED` is server-only and defaults OFF: POST `/api/agentic/questions`
  returns 404 before body/limiter/database work and `/app/markets/[pool]` hides the question box.
  The market detail covers live registered engines, including RWA engines reached through Markets.
  The separate `/app/rwas/*` and `lib/agentic/holder/*` surfaces are intentionally untouched.
- Public JSON `{engine, question}` only; no login, wallet, email or identity field. Plain English text,
  1–300 characters, with a streaming 2 KiB body ceiling. Links, email/wallet/IP/postal-address patterns,
  phone-number patterns, markup, control/invisible characters and non-ASCII text are refused without
  storage. This conservative filter is not a general personal-data detector: the UI also asks visitors
  to leave out personal details. Only the question and market/routing metadata are journaled.
- Rules only: servicing `answer()` accepts reviewed public sentences as well as its original report.
  It still uses the existing classifier, closed vocabulary, citation requirement and copy checks.
  No model, live chain read, personal holdings, internal decision reasons or raw reports are exposed.
- Migration `20261214215600_agentic_holder_questions.sql` is committed, **not remotely applied**.
  It adds `agentic_question_reviewed_facts`: engine/chain-bound answer text, servicing fact ID,
  source label/HTTPS URL/content SHA-256, reviewer, review time and expiry. Only the database owner
  can publish/revoke these records after reviewing the exact text and source. The application has
  neither table access nor publication privileges. No facts are seeded or claimed reviewed by this
  change. `agentic_question_facts` returns only currently reviewed, unexpired public fields.
  Use `status`, `appraisal`, `fees:<id>`, `wrapper-exit:<id>` or `administrator-nav` IDs as appropriate;
  the source must substantiate the entire sentence. Re-review time-sensitive facts before expiry.
- Missing facts or unclear/out-of-vocabulary questions call the service-only
  `agentic_holder_question` RPC. It checks the active verified registry binding again, then atomically
  writes `holder_question`, `inbox_source` and `inbox` records. The console displays an operations
  `ask`; its existing acknowledgement path works. No notifications are sent. The visitor sees
  “We've passed this to the team. We'll get back to you.” Follow-up is in the team workflow; the
  anonymous form collects no return contact and cannot promise a direct personal reply.
- A transaction advisory lock enforces **200 routed questions per engine per UTC day** across
  instances (three bounded journal records per question). Answered/refused questions are not stored.
  Journal retention/read limits remain T46's; operators must monitor append-only history growth.
- `createHandler` uses `auth: none`, quiet diagnostics and `rateLimit` of **5/minute**, a dedicated
  prefix, disabled Redis analytics and an HMAC of the IP as its short-lived limiter key. Raw IPs never
  enter Redis keys, application logs or the journal on this route. `failClosed: true` deliberately
  returns generic 503 on missing/invalid Redis config, exceptions or SDK timeout; exceeding the
  limit returns 429. Existing routes retain default fail-open semantics.
- T61 code-side URL handling: trim whitespace/surrounding quotes, turn a bare `*.upstash.io` REST
  hostname into HTTPS, and reject non-HTTPS, credential-bearing or path/query URLs. Select URL/token
  from the same Upstash/KV/Storage environment family. A `redis://` connection URL is not a REST URL.
  Production environment repair/verification is **not performed** by this ticket (no secrets read).
- Rollout: owner applies T46 then T56, publishes at least one genuinely reviewed public fact for an
  active registered engine, configures a working Upstash REST URL/token, then enables the flag.
  For the acceptance journey, logged out on that engine's `/app/markets/[pool]`, ask
  “What is the market status?” with a reviewed `status` fact; verify its source label/link. Then ask
  “Why is the moon purple?”; verify the routed message and, as an authorized team member, the new
  operations ask in the hosted console. TESTNET only; this is not investment advice.
- Local verification: `app/api/agentic/questions/route.test.ts` runs both logged-out request paths
  against the actual migration in PGlite, with synthetic reviewed facts and mocked Redis/registry.
  It tests privacy, permissions, expiry, cap, acknowledgement/reconciliation, validation and limiter
  failures. This is a local integration journey, **not a production browser acceptance claim**.
