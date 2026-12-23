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

## Platform map and product descriptions (OS step 1, 2026-12-19)

Every product kind is described once in [`lib/platform/kinds.ts`](../../lib/platform/kinds.ts): its states, the
agent checks allowed on it, and its on-chain actions with who may call each (`anyone` / `our_seat` /
`their_role`). The agent registry reads its kind list and allowed checks from there; admission rules (which
reviewed addresses a kind may bind to) stay in `supervisor/registry.ts`. The platform map
([`lib/platform/map.ts`](../../lib/platform/map.ts)) is read from the same reviewed config
(`config/agentic/operations.json` + the wrapped market once deployed), so alerts and the OS take names from it
instead of their own lists. Adding a product = one description + one config entry + its admission rule.

**Openings** were the first kind added this way: `northfield-opening` (Base Sepolia example) runs the read-only
`deadlines` check ([`lib/platform/deadlines.ts`](../../lib/platform/deadlines.ts) +
[`opening-clock.ts`](../../lib/platform/opening-clock.ts)). It reads the opening's dates pinned to one block,
refuses a contract whose runtime code differs from `config/deployments.json`, and raises: a notice in the last 7
days of pairing; an escalation once pairing is over (anyone can `close()`), replaced after the 14-day grace by an
escalation that anyone can `abandon()`; and an issuer notice when the team lock ends. It never signs or sends.
**Keeper (OS step 2, 2026-12-19).** [`lib/platform/keeper.ts`](../../lib/platform/keeper.ts) sends only
actions a description marks `keeper: true` (anyone-callable, no arguments — today the opening's `close()` and
`abandon()`), only to registry-admitted instances on a testnet (or a local fork for rehearsal). Each send is
simulated at the latest block, capped (5 sends/day platform-wide, 500k gas, 0.002 test ETH), recorded as a
`keeper_action` journal row **before** broadcast under a per-instance lock, never repeated while submitted or
confirmed, and verified later (a hash unseen for 6 h with nothing pending is marked failed and may be retried).
The deadlines check calls it only from the Vercel runner, when `AGENTIC_KEEPER_SEND=true` and the dedicated keeper Privy wallet
(`KEEPER_PRIVY_WALLET_ID` / `KEEPER_PRIVY_ADDRESS`, optional `KEEPER_PRIVY_AUTH_KEY`) is configured; it refuses
the gateway/root/RWA seats. **Off by default; no keeper wallet exists yet.** Rehearsal:
`keeper.fork.test.ts` (self-skips without `BASE_SEPOLIA_RPC_URL`). The OS feed and records show keeper sends.
**Holder view (OS step 3, started 2026-12-19).** [`lib/platform/next.ts`](../../lib/platform/next.ts) works out
"what happens next" for a holder from the product's on-chain state, using the same rules as the deadlines check.
Portfolio's "Your openings" section ([`components/openings/OpeningPositions.tsx`](../../components/openings/OpeningPositions.tsx))
lists each live opening the wallet paired into, with that line and the one action it can take (claim, refund,
close). The opening page has a **Take out** (half or all of a holder's market shares, previewed by simulating the
engine's `withdraw`, sent with a 1% minimum-out guard, same as the market page). Not yet: next-step lines on
market positions.
**Governed agents (OS step 4, started 2026-12-19).** [`lib/platform/agents.ts`](../../lib/platform/agents.ts) is the one
list of agents (the console roster and the OS page read it). Each agent has an owner role (`OWNER_ROLES`: Operations,
Issuer, Investor, Risk lead; the founder holds every role until someone is hired), a mode (watch / prepare / act),
its prompt versions, its recorded test-case paths, and numeric gates: ready for more room after 4 weeks and 20
reviewed runs at ≤5% corrections; pull back above 20% (`gateStatus`, which never changes a mode by itself).
[`agents.test.ts`](../../lib/platform/agents.test.ts) fails CI if an agent lacks any of these, if a scheduled or
product skill has no owning agent, or if another module declares its own roster. The console roster shows each
agent's owner, room and gate verdict, measured per agent over 8 weeks from reviewer decisions that name it
(`agentMeasures`; fact decisions → intake, onboarding decisions → wrap). Agents with no reviewed runs read "not
measured" — only intake and wrap have a review step today. Not yet: one shared model gateway, and live AI cost per
feature (all model calls are recorded results today, so cost is truthfully zero).

**Issuer to-do (OS step 3).** [`lib/platform/issuer.ts`](../../lib/platform/issuer.ts) gives an opening's team its
to-do from the same state (`team()`, `teamShares`, `teamSettled`, now read by `lib/openings/read.ts`): waiting on
pairing, close when due, take the tokens back if it missed, the unlock date, then claim (`claimTeam`) and take out.
It shows only to the team's own wallet, on the opening page ("For the team") and in Portfolio. The deadlines check
also tells the issuer when an opening missed and the team hasn't taken its tokens back (`teamRefund`).
Issuer reminders: appraisal-going-stale and team-unlock/refund reminders are live; redemption-waiting reminders exist
in code but need a live wrapper and a redemption watch config. The Northfield example's team is the RWA Privy seat,
so its "For the team" panel isn't reachable from a browser wallet.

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
  bearer token or existing `privy-token` cookie belonging to a user who has linked a wallet listed in
  `AGENTIC_CONSOLE_WALLETS` (comma-separated; empty or malformed closes the console). Off or
  misconfigured returns 404. On, a missing/invalid session or unlisted user gets a data-free sign-in screen
  (`console/sign-in.tsx`) before any store calls; APIs still return 404. The screen exists because the Privy cookie
  is per-host (www and apex differ), SameSite=Strict and short-lived: it renews the token and re-asks the server once. Team roles are NOT used (2026-12-15): they are per
  customer organization, so an org admin must never reach Mintware's operator console.
- The shared `AGENTIC_UI_ENABLED` flag never publishes a page on its own: journey, launch, monitor and review have
  their own layouts requiring their feature flag (`lib/agentic/ui/featureGate.ts`; `tests/agentic/console-only.test.ts`).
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

## Escalation alerts (T53)

- End-of-run delivery is shared by serverless and CLI. Owner opts in with server-only
  `AGENTIC_ALERTS_ENABLED=true` and `AGENTIC_ALERT_WEBHOOK_URL`. Defaults off; no new
  subscription or model calls. Only HTTPS Slack incoming hooks (`hooks.slack.com/services/...`)
  or Discord Slack-compatible hooks (`discord.com` / `discordapp.com`, ending `/slack`)
  are accepted. Credentials in the authority, custom ports, query strings, fragments and
  redirects are refused. Never read, echo, log or commit the configured webhook URL.
- A shared `alert-delivery` lock serializes dispatchers. Each inbox item ID gets at most
  one successful `new` and one successful `cleared` delivery across runs and recurrences.
  Acknowledgment is not clearing. Never-announced already-cleared items are not sent;
  active items present when the owner enables alerts are eligible. Clears require a
  previously delivered new notice. At most 10 requests per run, with `+N more` on the last
  message when the batch overflows; remaining candidates wait for subsequent runs.
- `alert_delivery` events contain only item ID, `alertKind` (`new`/`cleared`), status
  (`delivered`/`failed`), attempts, timestamp, retryability and a fixed reason. The new
  `20261215010057_agentic_alert_delivery.sql` migration retains the latest record per
  item/kind beyond the 14-day history window. It preserves service-only access, RLS,
  append-only storage and bounded-read limits. Apply locally in tests; owner applies remotely.
- Each attempt is journaled as failed/unconfirmed **before** I/O. An HTTP rejection retries
  on the next run, up to three total attempts; successful responses are recorded delivered.
  A timeout, network exception, process crash, or failed confirmation write is ambiguous:
  automatic resend is suppressed to avoid duplicates. Plain incoming webhooks cannot provide
  transactional exactly-once delivery. Inspect the destination and journal before operator
  recovery; never claim delivery from an unconfirmed record or force-unlock a live dispatcher.
  Each request times out after 2 seconds, with a 20-second total dispatch budget; serverless
  delivery uses up to 20 seconds after its existing 270-second work deadline.
- Outbound text uses code-owned title phrases or fixed summaries of known error/title
  prefixes, a fixed market label, the admitted engine ID and the console link. Unknown prose
  gets a generic review prompt: regex redaction alone cannot prove absence of secrets.
  Recipients, evidence, transaction payloads, arbitrary exception text and webhook responses
  never enter messages or delivery records. Engine IDs are used instead of wallet addresses.
- Inbox **Alerts** lists only open, unacknowledged escalations newest first, with delivered,
  not-sent, retry-pending, exhausted or unconfirmed status. Both hosted and local review work
  without a webhook. Existing authenticated acknowledgment controls remain unchanged.
- Local tests mock all alert requests and cover dedupe, clears, acknowledgment, retries,
  batches, concurrent dispatch, durable intent, unsafe text, URL validation, console rendering,
  serverless/CLI integration and retention in local Postgres/PGlite. Preview acceptance remains
  owner-run: see deployments.md. A passing fixture test is not a live receipt.

## Review and sign (T54)

- Hosted `/app/agentic/console/review` and `/review/[id]` require the exact existing
  console gate: `AGENTIC_UI_ENABLED=true`, `AGENTIC_CONSOLE_ENABLED=true`,
  `AGENTIC_STORE=supabase`, verified Privy session and a wallet listed in `AGENTIC_CONSOLE_WALLETS`.
  Local-review cookies do not authorize wallet signing. The console navigation opens Review.
- Preparations originate in ops/appraisal outcomes and local `OpsStore` tasks. The
  supervisor copies awaiting-approval transactions into durable inbox conditions.
  Normal supervisor ops passes may prepare transactions without sending; refresh-only
  passes remain report-only. Hosted review performs a bounded latest-100-runs journal
  read with retained projection history, never a local-file fallback. An action ID hashes
  its inbox identity and complete stored preparation. Changed payloads have new IDs.
- One action per detail screen: summary, named decoded ABI inputs from
  `lib/web3/artifacts/preparedActions.ts`, known target label/address, chain, native value,
  required account, agent reason/evidence, recorded simulation and expiry countdown.
  Unknown selectors, malformed preparations and `executable:false` operator remedies
  are manual steps, never signable. Unsigned Safe-compatible transaction data is shown;
  Safe integration remains deferred.
- POST `.../actions/[id]/simulate` and `.../submitted` share the gate, require same origin,
  bounded strict JSON and the prepared account linked to the verified admin. Simulation
  compares all transaction fields, checks expiry and RPC chain, re-reads the latest block
  and runs pinned `eth_call`, then re-reads the journal to catch supersession during I/O.
  The wallet provider account/chain and local expiry are checked again immediately before
  `sendTransaction`. On this path only the admin's own wallet signs/sends (exception: Privy approval below). Simulation cannot guarantee future mining state or
  prevent a user leaving a wallet confirmation prompt open past expiry.
- Submission accepts only `{txHash}`. A shared journal lock records one `human_action`
  signature per action ID; identical retries succeed and conflicting hashes fail. Wallet
  hashes survive page reloads in local storage so a failed journal request can be retried
  without another send. Late confirmation after expiry is recorded for verification.
  This records a user's claimed transaction, not success or authorization to execute again.
- Before skill cadence checks, each supervisor pass verifies pending hashes with public
  read calls: RPC/transaction chain, receipt status/canonical block, sender, target,
  value and calldata hash. Successful matches become `done`; reverts/mismatches become
  `failed`. Missing receipts/RPC errors remain `submitted`. Updated signature records
  use the same ID and the existing retained `human_action` projection; no new migration.
  Verified success clears the inbox blocker even if a local task is replayed. Receipt
  results appear in `supervisor_run.verifications` and the review page. At most 20 pending
  receipts are considered per pass with a 20-second scheduling budget and 3-second RPC
  request timeouts. A single confirming receipt is used; later deep reorgs are not monitored.
  AGENTIC-02 (2026-12): the queue is least-recently-checked first (a miss re-appends the record with `checkedAt`); a hash with no transaction after 6 h while the sender has no pending nonce becomes `failed`/`transaction_unconfirmed`.
- **Privy approval (2026-12-16, user decision).** `console/privy-signing.ts` lists testnet engines owned by a
  Privy server wallet: today only the Robinhood testnet engine `0xC5d4…D8d8`, owner `0x18AE…663c` (the
  `GATEWAY_ORACLE_PRIVY_*` seat; its guardian is still the deployer). For those, the page shows **Approve and
  send** and `POST .../actions/[id]/approve` takes an empty body from any listed operator. The server checks
  target, sender, testnet and function (`deployLiquidity`/`allocateIdle`), re-checks the stored preparation
  against the committed ops policy (`console/preparationPolicyCheck.ts`, self-audit AGENTIC-03), re-simulates, caps gas, signs with
  Privy (never a raw key), journals the hash under the lock **before** broadcast so an action is sent at most
  once, then verifies the receipt. Agents have no path to this route. Mainnet is refused in code: a real-value
  target needs a second confirmation first.
- Local acceptance tests cover gates, strict bodies, refusal cases, idempotency, receipt
  matches/reverts/mismatches and an unforked Anvil keeper fixture at `127.0.0.1`. The
  fixture enforces the keeper caller and stores the reviewed appraisal tick; it is not
  evidence of production-contract execution. Public-fork tests require separate permission.
- Required live journey remains owner-run: deploy this branch through the normal release
  process, enable the hosted console/runner flags, link the testnet keeper wallet to an
  admin, produce a fresh keeper preparation in the hosted journal, open
  `https://mintware.finance/app/agentic/console/review`, inspect and sign one action on
  the displayed testnet, then run/wait for the next supervisor pass. Confirm the same hash
  shows `done` and retain its explorer receipt plus run ID as acceptance evidence. No
  deployment, remote writes, public broadcast or live-journey completion is implied by
  the local test results.

## Hosted issuer flows (T55)

- Code first, flags off; owner applies the seven earlier migrations, T46, then T55 in the exact order in
  `docs/agentic/hosted-issuer-t55.md`. `scripts/agentic/verify-hosted-issuer.sql` checks catalogs/grants read-only.
- `AGENTIC_STORE=supabase` plus UI, onboarding and dossier flags select hosted issuer pages/APIs. Privy supplies
  identity; current org membership/issuer role is checked in SQL. Only a verified user with a linked
  `AGENTIC_CONSOLE_WALLETS` wallet is an operator (sees/reviews all orgs); an org's own `admin` team role is not
  (self-audit AGENTIC-01, 2026-12-18).
  Disabled flags return 404 before store calls. There is no local-file fallback on Vercel.
- Private bounded document storage, existing asset draft versions and T46 audit events commit through service-only
  RPCs. Issuer answers and intake approval confer no publication, launch, custody or transaction authority.
- Launch packages have three kinds: `hookless` (MarketEngine), `owned_pool` (permissioned RWA) and `opening`
  (`lib/agentic/launch/opening.ts`, Base Sepolia only). An opening's team must equal the issuer wallet the operator
  passes to `prepareLaunchTask` (`issuerWallet`, digest-bound in the stored package); a wallet in model output is
  never trusted on its own. Its validated output is the terms file for `scripts/ops/launch-market-opening.mjs`;
  approval grants no deployment or signing authority. Golden cases: `evals/agentic/launch/opening.ts`.
- After intake approval the operator's issuer page shows an opening checklist (`lib/agentic/issuer/openingChecklist.ts`,
  pure: approved → documents published → wallet and terms entered → package approved) and a "Prepare opening" form.
  `POST /api/agentic/launch/prepare` (operators only, `AGENTIC_LAUNCH_ENABLED` + issuer flags, `lib/agentic/launch/openingIntake.ts`)
  takes the token from the approved intake, USDC from the chain allowlist and the wallet a person typed, then calls
  `prepareLaunchTask`; nothing is created on any refusal. No model call, no signing.
- Hosted publishing (2026-12-22): the issuer states the token type at upload (`instrument` on the upload command;
  default `unknown`, which SQL refuses to review). After intake approval an operator reviews then publishes the draft
  from the issuer page (`DocumentPublish`) via the hosted dossier route, which calls the existing asset store; SQL
  still requires an `agentic_asset_reviewers` grant for the org, a reviewer who didn't author the draft, current
  evidence, and the same reviewer to publish. Issuers keep read-only access to their snapshot. Grants are an owner
  database step; none are provisioned by code. Test: `lib/agentic/issuer/publish.test.ts` (PGlite, real migrations).
- Hosted extraction uses exact labelled quotations and leaves unresolved fields as questions, without paid models
  or claimed chain verification. NAV/issuer-pack uploads remain unvalidated submissions until separate review.
- Local test replay is not live acceptance: the owner must perform the invited issuer → upload → dossier/questions
  → admin console journey on mintware.finance. Larger uploads, arbitrary-prose model extraction and local EVM
  preparation remain explicit limitations documented in the inventory.

## Test RWA wrapper (T57)

Prepared, **not deployed** until Claude broadcasts with the owner-approved T44 pattern.
`contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol` deploys a six-decimal
**Mintware Test Issuer Token (testnet, no value)** and an async wrapper. Issuer and
fee sink are `0x9c646C48a302f4725450669f1218d3FDb3e933AD`; only that issuer can
mint, pause, freeze or change token eligibility. The script rejects all chain IDs
except 84532 and 31337. The fixture's selectors are reused; its unrestricted
fault-injection methods are deliberately not deployed. No changes to protocol source.

Run from the repository root (RPC and keys are supplied by the operator's environment;
never source/read `.env` files). `TEST_WRAPPER_HOLDER` defaults to the deployer;
set it to the chosen test holder before rehearsal and broadcast.

```bash
BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com bash scripts/agentic/deploy-test-wrapper.sh
BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com bash scripts/agentic/deploy-test-wrapper.sh --fork
BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com pnpm exec vitest run lib/agentic/test-wrapper.test.ts --maxWorkers=1 --no-file-parallelism
# Claude only, after reviewing rehearsal; DEPLOYER_PRIVATE_KEY already exported securely:
BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com bash scripts/agentic/deploy-test-wrapper.sh --broadcast
```

Broadcast first simulates, then requires exactly `BROADCAST BASE SEPOLIA WRAPPER`.
The key is read only for signing, never printed or passed as a CLI argument. The shell
uses an isolated Foundry root so Foundry cannot automatically load a workspace `.env`.
Receipts are retained under `tmp/test-wrapper-receipts.*`; simulation receipts are
**not** deployment evidence. Codex must not broadcast publicly; fork tests broadcast
only to an Anvil child bound to 127.0.0.1, without a key. The Solidity fork suite
self-skips without `BASE_SEPOLIA_RPC_URL`; its local variant always runs.

### Receipt activation and daily agents

**Single place to fill real addresses:**
`config/deployments.json → testnet.base-sepolia.MintwareTestRwaWrapper`.
Claude fills wrapper `address`, `underlying`, `holder`, wrapper `deployBlock`,
`deployTx`, both `runtimeCodeHash` / `underlyingCodeHash` (keccak256 of deployed
runtime), and `monitorFromBlock`; then sets `status` to `testnet` after verifying
receipts on 84532. `monitorFromBlock` should be the wrapper deployment block **plus one**:
the underlying then exists at the preceding block even if both creates share a
block. Wait for that next block before the baseline run, before any wrap. Keep that start block fixed to retain complete transfer evidence.
Never copy local fork addresses into the committed record.

`config/agentic/test-wrapper.json` declares daily cadence and the three agents.
`lib/agentic/test-wrapper.ts` is the separate wrapper registry/admission adapter;
it derives monitor, redemption and capital watches from that single record.
It does not admit the wrapper as a MarketEngine or claim pool membership. Pending
records produce an explicit `pending-broadcast` result and make no RPC calls;
incomplete activation, wrong chain, code hash or issuer fails closed.
The standalone watch's `market` is its own identity, not an engine admission.
The embedded redemption source is the local test issuer policy below, not a fetched
third-party attestation; its URL is a label, not a claim of a published document.

No separate scheduler: after the real broadcast the wrapper joins the daily Vercel supervisor run.
Until then, `node --import tsx scripts/agentic/test-wrapper-daily.ts` reports it on demand (read-only:
backing, supply, freeze/pause alerts, redemption queue, holder capital, pinned block; no paid calls).
This wrapper is not a live earning product.

### Live journey acceptance (Claude after public broadcast)

1. Save actual deployment receipts and activate the single record above. Run the
   daily command and retain its JSON/block as baseline evidence.
2. The script already makes the holder/token custody eligible and proposes holder
   admission. Wait the wrapper's **48-hour admission timelock**, then issuer calls
   `confirmAddition(holder)` on the wrapper and `issue(holder,100000000)` on the mock.
3. Holder calls token `approve(wrapper,100000000)`, then wrapper
   `deposit(100000000,holder)` and `requestRedeem(40000000,holder,holder)`.
   Run the daily command again: backing 100000000, pending shares 40000000, holder
   capital position present. Retain request receipt and queue citations.
4. **Test issuer redemption policy: 48 hours notice.** Wait 48 hours after request;
   issuer calls `fulfillRedeem(holder,40000000,40000000)` while fully backed.
   This is an issuer operating policy, **not enforced by the wrapper**. It is separate
   from admission's on-chain timelock. Retain daily output showing claimable reserve.
5. Holder calls `redeem(40000000,holder,holder)`. Daily output must show zero pending,
   zero claimable reserve, one claim of 40000000 and backing 60000000 (assuming no
   other activity). Retain transaction hashes and all daily-run JSON outputs.
6. Verify pause/freeze pass-through in the local rehearsal. Any live control exercise
   is issuer-operated; restore controls and preserve pending/claimable balances.

The local fork journey proves the full agent path with rehearsal receipts; it does
not satisfy the **public-testnet** live journey. Acceptance remains pending until
Claude supplies the real holder request/claim receipts and daily-run evidence.

## Holder wrap / redeem (T59)

- `/app/rwas/wrap/base-test-rwa-wrapper` uses the existing RWA layout and Privy-managed wagmi
  wallet. Exact server-only `AGENTIC_WRAP_UI_ENABLED=true` is required; default is 404. The RWA
  overview lists the wrapper only behind that flag. No new API, server signer, service credentials,
  or hosted-store read. The default-off inventory includes the holder page.
- The explicit wrapper catalog reads the T57 activation record in `config/deployments.json`.
  Only exact `status: "testnet"`, valid distinct wrapper/underlying addresses and a deployment
  block permit actions. The pending-broadcast record renders **Not deployed yet** without mounting
  wallet actions. Unknown wrapper IDs, mainnet and non-testnet entries are refused.
- Balances, backing ratio, admission, underlying pause/freeze, wrapper freeze, request pause,
  redemption mode and pending/claimable amounts come from pinned chain reads. Failed reads disable
  actions. The ABI is copied verbatim from the repository MintwareRwaWrapper artifact into
  `lib/web3/artifacts/mintwareRwaWrapper.ts`; a test checks parity.
- Wrap is two explicit wallet signatures: exact-amount underlying approval, then mint. Instant
  unwrap appears only for Sync mode. Async locks shares via requestRedeem; issuer fulfilment
  earmarks custody backing; holder claim redeems fulfilled shares. All holder transactions use
  `lib/agentic/holder/transactions.ts`, with the holder as payer/controller/owner/receiver, fresh
  state checks, simulation and receipt confirmation. No operator authorization is requested.
- Redemption-agent plain-language status is derived from observed holder queue state. Timeline:
  Requested → Notice period (ends date) → Fulfilled by issuer → Claim. **48-hour notice is issuer
  policy, not contract-enforced.** Dates use the oldest continuously pending controller queue,
  replayed from deployment; partial fulfilment does not restart notice. No completion deadline is
  promised. A partial fulfilled balance can be claimed while remaining shares await fulfilment.
  Request pause does not prevent claims; underlying restrictions can still prevent transfer.
- Labels throughout: TESTNET ONLY / NO VALUE / unaudited. Pending shares remain exposed to backing
  changes. No yield or guarantee claims. The page supports only the explicitly catalogued T57
  wrapper; adding another wrapper requires its deployment entry and reviewed policy/catalog entry.
- Local validation: `pnpm exec tsc --noEmit`; `pnpm exec vitest run lib/agentic/holder
  tests/agentic/default-off.test.ts`; opt-in
  `AGENTIC_HOLDER_ANVIL=true pnpm exec vitest run lib/agentic/holder/holder.anvil.test.ts`.
  The integration test starts its own plain loopback Anvil (no public fork), uses T57's
  `DeployTestRwaWrapper.s.sol` in an isolated root with a sanitized environment and unlocked local
  issuer impersonation, then drives approve → mint → request → issuer partial/full fulfilment →
  claims through the same builders as the page. It never updates public deployment records.

**Live acceptance remains pending; local rehearsal is not the mintware.finance journey.**
After separately authorized T57 activation and hosted release, the owner should:

1. Record actual public testnet receipts in the T57 activation record, enable the server flag, and
   open `https://mintware.finance/app/rwas/wrap/base-test-rwa-wrapper`. Confirm TESTNET / NO VALUE.
2. Use an admitted test holder with test underlying and Base Sepolia gas. Complete **1. Approve
   underlying**, then **2. Mint wX** in that holder's wallet; verify balances and receipt hashes.
3. Request redemption in the same holder wallet. Verify pending shares and the issuer-policy
   notice end. Record the transaction hash and displayed timeline.
4. After the issuer's policy notice, have the issuer fulfil through its separately authorized
   issuer flow. The holder page deliberately exposes no issuer signer. Verify claimable shares
   and underlying on mintware.finance, then **Claim fulfilled amount** in the holder wallet.
5. Verify the holder underlying balance increases, claimable shares clear, and status reports
   completion. Record URL, chain, wrapper, holder, issuer fulfilment hash and holder transaction
   hashes as acceptance evidence. This implementation run performs no hosted release, service
   calls, public-network transactions, or live acceptance claim.

## Issuer wrap setup (T58)

- `/app/rwas/issue` follows the RWA layout, with TESTNET / NO VALUE labels. The exact
  server flag `AGENTIC_WRAP_UI_ENABLED=true` enables it; every other value gives 404
  before admission loading. The default-off unit inventory and production smoke
  inventory include this page. Privy readiness, a signed-in session and a connected
  issuer wallet are required before any checks or signing; wagmi connection alone
  does not count as sign-in. No new API, server signing key or service call.
- Asset check uses `prepareWrapper` / `verifyWrapperEvidence` from Template C on
  repository-owned admissions, then pinned-block chain reads: code/hash, known admin
  identity, metadata, non-rebasing, pause, account freeze, eligibility and transfer
  selector. Failed/malformed reads refuse admission. Zero selectors mean documented
  absence, never automatic inference from a reverted call. The transfer probe is
  issuer → issuer for zero units, not proof of custody eligibility or exact deltas;
  the contract enforces exact transfer deltas when wrapping. Proxies and unreviewed
  administrative powers are outside this setup's admission scope.
- `config/agentic/issuer-wrap-admissions.json` intentionally starts empty. There is no
  public token identity/evidence fabricated from the pending T57 deployment. Before
  a live journey, an operator commits a reviewed entry with `runtimeCodeHash`,
  `adminSelector` (the underlying's address-returning issuer/owner view),
  `reviewedNonUpgradeable: true`, full `WrapperEvidenceSchema` `evidence`, and
  `SourceSchema[]` `sources`. `issuerAdmissions` validates it through `prepareWrapper`.
  Evidence includes issuer, operators, fee sink, restrictions, custody commitment,
  freeze powers, all selectors, non-rebasing and cited redemption/market terms.
  Pin the actual reviewed non-upgradeable runtime; a proxy runtime hash is insufficient.
  Unknown tokens remain refused. This is an operator code-review step, not a browser
  checkbox or user-supplied JSON override. The connected wallet must match both the
  reviewed issuer and the underlying's live admin view.
- Terms fix redemption mode to Async. The issuer chooses a positive whole-hour notice
  and nonzero surplus fee sink, reviews holder disclosures, and affirms custody and
  forced-redemption commitments. Notice is **issuer policy, not contract-enforced**;
  it is retained with the draft and must be copied into the operator's monitoring
  policy. It is not an extra constructor argument. Underlying controls still gate
  exits; issuer fulfilment is required; no settlement guarantee is made.
- Deployment rechecks current chain state, builds constructor args from the checked
  admission plus connected issuer and terms, and estimates gas before invoking
  wagmi `sendTransactionAsync` in the issuer's own wallet. Creation bytecode is the
  offline Solidity 0.8.26 / optimizer 200 / via-IR / no-metadata build; the Anvil test
  rebuilds and compares it. No contract source changes or server signing path.
- Drafts are versioned and scoped by wallet and Base Sepolia in localStorage. Asset,
  terms and submitted hash survive reload; checks and consent never do. A reload
  before submission returns to asset check. A submitted hash locks redeployment and
  can recover its receipt; sender, creation transaction, exact creation bytecode and
  constructor args must match the current reviewed admission and saved terms.
  Reverted deployment unlocks retry. Browser storage is best-effort; preserve the
  displayed hash. There is no cross-device persistence or automatic replacement-tx
  discovery. Rejected signatures can be retried after fresh checks.
- After confirmation, show wrapper address and explicit next steps: issuer authorizes
  underlying custody, proposes operators, waits the separate 48-hour on-chain
  admission timelock, then confirms operators. **Registration for monitoring is an
  operator step in the console**, not an effect of deploying. This ticket does not
  alter console or supervisor code. The existing T57 registry/catalog is specific
  to its reviewed wrapper; a second wrapper requires operator registry/catalog and
  policy support before it can appear in daily runs. Do not silently replace T57's
  record or assume arbitrary new wrappers are already registered.

Validation (local, no .env reads, public RPC, paid services or broadcasts):

```
pnpm exec tsc --noEmit
pnpm exec vitest run lib/agentic/issuer/setup.test.ts components/rwa/IssuerWrap.test.ts tests/agentic/default-off.test.ts
AGENTIC_ISSUER_ANVIL=true pnpm exec vitest run lib/agentic/issuer/setup.anvil.test.ts
```

The opt-in integration starts its own loopback Anvil with Base Sepolia chain ID,
compiles offline from an isolated temporary cwd with sanitized child environment,
deploys a mock underlying, impersonates its issuer, uses the page's check and
transaction builder to deploy the wrapper, authorizes custody/operator admission,
and wraps once. It checks the new issuer, Async mode, fee sink, shares and backing.
It does not represent a hosted browser or public-testnet acceptance run.

### T58 live-journey handoff (not completed by local validation)

1. With separate authorization for hosted release and public testnet, activate an
   actual test underlying and its reviewed admission. Release the page and enable
   `AGENTIC_WRAP_UI_ENABLED=true`; verify the default-off deployment still returns
   404 when disabled. Use `https://mintware.finance/app/rwas/issue`.
2. Sign in with Privy and connect that underlying's issuer wallet on Base Sepolia.
   Enter its address, retain the check results/block, review notice and fee sink,
   reload once to verify resume/recheck, then review and sign deployment in the wallet.
3. Save the public tx hash and new wrapper address; reload and recover confirmation.
   Authorize underlying custody and complete mint-operator admission. Wrap test tokens
   once. Retain all receipts; no real value or mainnet use.
4. Operator: register the **new** wrapper and exact reviewed notice policy in the
   console/registry using the console team's supported workflow. If generic wrapper
   registration is unavailable, acceptance remains blocked on that operator tooling;
   deployment alone is not success. Verify the new address in the console and all
   three agents' daily run (monitor, redemption, capital), preserving run IDs/block
   and reports. Retain URL, issuer, underlying, wrapper and deployment/wrap hashes.
5. Mark live acceptance complete only after those hosted receipts, console evidence
   and daily-run outputs exist. This task's local-only authorization does not permit
   performing that journey, changing hosted flags, or calling Vercel/Privy/Supabase.

## Wrapped-asset market (T60)

`DeployWrappedMarket.s.sol` applies the existing `DeployRwaOwnedPool.s.sol` recipe to
T57 wX: `MintwareOwnedPoolMarketEngine`, official verified PermissionsAdapter,
`MintwareRwaAppraisalHook`, the pinned lifecycle module, policy and two idle adapters.
No new protocol contract. The label is **wX TEST / USDC (testnet)**.

Use **Appraisal mode**, not a spot/Chainlink mark: this synthetic issuer claim has
no independent live feed. Signed underlying valuations must account for backing
per circulating wX; the initial test fixture assumes fully backed 1:1 wX and a
synthetic one-USDC underlying value (both tokens have six decimals, tick zero in
either currency ordering). A backing shortfall or changed redemption liability
requires a new reviewed valuation, not reuse of the initial $1 assumption. Mirror
RWA configuration: 500/1500 core/spec ticks, 1000 maximum step, one-hour minimum
interval, 30-day mark age, seven-day exit grace, dynamic fee and owned LP only.
An in-kind market withdrawal returns **wX and USDC**, without requesting redemption
of wX into underlying X. Underlying redemption remains T57's separate async journey.

Commands (from this worktree):

```sh
bash scripts/agentic/deploy-wrapped-market.sh
bash scripts/agentic/deploy-wrapped-market.sh --fork
bash scripts/agentic/deploy-wrapped-market.sh --broadcast
```

Default is unsigned simulation and refuses the pending T57 record. `--fork` starts
its own loopback Anvil, forks that local chain inside Forge and deploys a fresh T57
wrapper; it has no public upstream. PoolManager and USDC fixtures are installed at
the Base Sepolia addresses only inside that rehearsal. It creates an ephemeral
Ed25519 key outside the repository, invokes `sign-appraisal.mjs`, verifies the T45
canonical signature/document hash (including a tamper rejection), then posts that
hash through the keeper. It tests a funded owned LP, holder deposit, full share burn
and in-kind exit. This is local contract evidence, **not public/UI acceptance**.

For a public dry-run after T57 activation, export `BASE_SEPOLIA_RPC_URL`,
`WRAPPED_MARKET_CHECKER`, `MARKET_LIFECYCLE_MODULE`, `WRAPPED_MARKET_TICK`,
`WRAPPED_MARKET_OBSERVED_AT`, and `WRAPPED_MARKET_REPORT_HASH` from the reviewed T45
valuation. Optionally supply `WRAPPED_MARKET_FACTORY` (official runtime checked).
The wrapper is loaded from `config/deployments.json`; ambient wrapper overrides
are ignored. The owner must hold at least **20.000001 wX and 20 USDC**, plus testnet
gas. One atomic wX verifies the permission adapter, 20 wX + 20 USDC seeds shares,
and up to 10 of each goes into the owned LP. The checker must allow LP activity
for the owner, predicted engine, and test holder before activation. Use an existing
issuer-controlled checker; never deploy the permissionless test checker publicly.
The lifecycle runtime must match the pinned existing installer hash. Failed
preflight/permissions/funding prevents the shell's broadcast stage.

Broadcast requires the owner key already exported as `DEPLOYER_PRIVATE_KEY`, a
successful simulation, chain 84532, and typed phrase exactly:
`BROADCAST BASE SEPOLIA WRAPPED MARKET`. Simulation permits only 84532/31337.
The runner isolates Foundry from workspace dotenv files and preserves receipts
under `tmp/wrapped-market-receipts.*`; distinguish dry-run receipts from real ones.
No public broadcast was authorized for implementation of this ticket.

Post-broadcast handoff (not performed by the implementation run):

1. Fill `MintwareWrappedMarket` in `config/deployments.json` from real receipts:
   engine/wrapper/hook/adapter/factory/module/idle addresses, pool ID, runtime hashes,
   block and tx. Verify T57 wrapper binding, owner, quote and LP permissions. Add
   reviewer identity/date and set status `testnet` only after review. Never copy
   rehearsal addresses. `config/agentic/wrapped-market.json` holds the prepared
   owned-pool admission and monitor/ops/appraisal operation; incomplete activation
   fails closed and pending records make no RPC calls.
2. Register an appraiser public key and its validity window for `wx-test` in the
   wrapped-market policy after owner review. Do not reuse the ephemeral key.
   The dedicated supervisor watchers read this owned pool; they report mark/LP
   health and request owner review, never route it into hookless automated swaps.
   Appraisal posting remains the reviewed T45 signing + keeper submission flow.
3. With **owner OK**, register the real engine/pool in the production market registry:
   `node scripts/ops/register-market-engine.mjs --chain 84532 --engine "$ENGINE" --pool "$POOL_ID" --label 'wX TEST / USDC (testnet)' --apply`.
   Check gateway trust for the deployed owned-engine hash, public agent status and
   registry visibility. Do not replace the existing WETH market. This requires a
   separately authorized production registry write; none was made for T60.
4. Required acceptance: on `/app/markets`, a qualified test user connects on Base
   Sepolia, selects **wX TEST / USDC (testnet)**, approves/deposits small wX + USDC,
   verifies shares, then withdraws all shares in kind. Record deposit/withdraw txs,
   blocks, amounts, resulting balances and the displayed public agent status.
   Underlying redemption must remain untouched. **Acceptance stays open until this
   real browser journey is recorded**; Forge evidence cannot replace it.
5. Run `pnpm exec tsx scripts/agentic/test-wrapper-daily.ts` daily. It now includes
   both the T57 wrapper and T60 market. The market report pins runtime/pool/hook
   identity, freshness and LP permissions, and includes deposit/withdraw tx hashes
   from the latest 43,200 Base blocks (~24h), in chunks. It is read-only, with no
   paid calls. Preserve the acceptance txs separately if older than this window.
   Confirm both journey transactions appear in that day's report and the supervisor
   runs monitor/ops/appraisal for `wrapped-market` before closing acceptance.
