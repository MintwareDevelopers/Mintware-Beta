# Database self-audit — 2026-12-17

## Scope

Commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`, worktree `audit/2026-12-self-audit`.

Reviewed `supabase/migrations/**` and `docs/schema.sql` for table RLS, grants, view execution rights, function privileges/search paths, and their `.from()`/`.rpc()` application boundaries. The current stream contains **91 top-level migrations**, plus the reference schema; ten archived migrations were excluded from current-state conclusions. The reconciled static inventory contains **59 declared public tables not subsequently removed**, 30 removed relation names (including dashboard-only names), 63 function definitions including replacements, and three executable view definitions. These are source counts, not a production catalog or a claim that every retained table is an active product.

Boundary tracing included `lib/web2/supabase.ts`, `routeHandler.ts`, organization/card routes and libraries, current MarketEngine routes/registry, referral/profile and agent-attribution routes, reward callers, and agentic repositories/access helpers. Retired Gateway/campaign findings were excluded. The sole retired-provider routine discussed below is still invoked by the current refill cron.

Reference records: [context dossier](database-context/DOSSIER.md), [function records](database-context/FUNCTIONS.md), [reconciled inventory](database-context/catalog-inventory.json), and [machine-readable findings](database.findings.json).

## Method

Read the brief, `.claude/STATE.md`, `CLAUDE.md`, relevant schema/security/API/architecture rules, and `/Users/nicolasrobinson/.claude/RTK.md` after finding no repository-local `RTK.md`. Used the audit-context-building skill for an independent factual SQL inventory, then traced application callers and checked suspected defects against actual migration definitions.

Used scoped `rg` searches for creation/alteration/drop statements, policies, privileges, function options, client constructors and application calls. Reconciled later replacements and October removals rather than treating every historical statement as current. Reviewed available round4/closeout records, September off-chain reviews/context, August round3/round4 assessments, and final audit closeout. The brief-named October open-gate register and `audits/round3/` dossier directory were not present. None of the four findings below was identified as the same still-open object-level finding in the available prior material; `prior_ref` is therefore null. The old round4 fee-ledger view issue is a related pattern, but concerns different, now-retired views.

Ran this offline command:

```sh
node --test docs/developers/audits/2026-12-self-audit/database.poc.test.mjs
```

[Test source](database.poc.test.mjs) imports the installed PGlite engine directly: no dotenv/Vite configuration, environment files, application network clients, production systems, broadcasts, or paid APIs. It applies 21 selected historical migrations and every December migration to an in-memory fixture, using synthetic records. It explicitly models the default public-schema grants documented at `supabase/migrations/20260819000001_rls_backfill_hardening.sql:4`. It does **not** assume these grants were verified in production.

Result: **11 tests, 4 control tests passed, 7 expected failing assertions, zero skipped**. The seven failures represent four findings, with four separate schema-compatibility checks for DATABASE-02. Full output: [database.poc-results.txt](database.poc-results.txt). No source, existing tests, configuration or migration was modified.

## Summary table

| ID | Severity | Confidence | Finding |
|---|---|---|---|
| DATABASE-01 | medium | confirmed | Bridge webhook replay ledger lacks RLS and grant restrictions |
| DATABASE-02 | medium | confirmed | Committed schema is incompatible with current card and agent callers |
| DATABASE-03 | low | confirmed | AI leaderboard view bypasses base-table deny-all RLS |
| DATABASE-04 | info | confirmed | Current refill cron invokes `SUM(text)` reconciler |

**Counts: critical 0; high 0; medium 2; low 1; info 1.** Confirmed means demonstrated against checked-in SQL with the stated local fixture assumptions. It does not mean production exposure was confirmed.

## Findings

### DATABASE-01 — Bridge webhook replay ledger lacks RLS and grant restrictions

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Migration `20261218000001` (deny-all RLS + revokes). Not yet applied to Supabase.

**Severity:** medium. **Confidence:** confirmed locally; deployment unknown.

**Evidence.** `supabase/migrations/20260827000002_bridge_card_rail_hardening.sql:14` creates `bridge_webhook_events(event_id, seen_at)` without enabling RLS or revoking grants. It postdates the August 19 backfill; no later scoped migration closes the gap. The documented default grants are at `supabase/migrations/20260819000001_rls_backfill_hardening.sql:4`. The current webhook inserts the event ID at `app/api/cards/bridge/webhook/route.ts:57` and treats unique violation `23505` as a successful replay acknowledgement at line 59, before looking up the card or reconciling its balance.

**Impact.** With those defaults, anonymous callers can read event IDs/timestamps and corrupt the replay ledger. An already-claimed matching ID suppresses processing of that legitimate delivery; deleting IDs removes the database's duplicate-delivery barrier. Predicting future provider IDs was not demonstrated. Reprocessing still requires an authentic signed delivery within the verifier's freshness window (`app/api/cards/bridge/webhook/route.ts:39`), so this is not signature forgery or demonstrated fund theft. The card rail is pre-enable in `.claude/STATE.md`; its feature flag does not itself restrict direct database access if this table has been deployed.

**Reproduction.** `DATABASE-01` in the offline test applies the actual table migration and documented grants. An `anon` session reads, inserts, updates and deletes one synthetic row each; the expected-denial assertion fails. A service-role claim for the anonymously preclaimed synthetic ID then receives `23505`, matching the handler's suppression branch. No real event, card, endpoint or account is used.

**Suggested fix direction.** Add deny-all RLS and explicit PUBLIC/anon/authenticated revocations, preserving the service role's required table privileges. Verify the table under each exposed role in a migration-level regression test.

### DATABASE-02 — Committed schema is incompatible with current card and agent callers

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Migrations `20261218000002`/`_000003` add the caller-required columns, refill lease RPCs and grants. Not yet applied to Supabase.

**Severity:** medium. **Confidence:** confirmed source/SQL incompatibility; deployed schema unknown.

**Evidence.** This groups missing database changes for active application contracts:

- `orgs` is defined at `supabase/migrations/20260818000001_org_tenancy.sql:22`; neither card-funding column is added anywhere in scoped SQL. `lib/org/bufferRefill.ts:59` and `lib/org/requireActiveCaller.ts:31` select `card_funding_vault_address` and `card_funding_chain_id`.
- The latest committed `begin_card_refill` at `supabase/migrations/20260826000004_card_buffer_reaudit_fixes.sql:25` accepts only card ID, amount and clock. `lib/org/bufferRefill.ts:265` sends seven named arguments, adding a lease token, refill ID, member wallet and trigger. The SQL does not insert a durable attempt as the caller assumes at line 258.
- The latest `end_card_refill` at that migration's line 15 accepts card ID/refund and returns `void`; the older one-argument overload remains as well. Calls at `lib/org/bufferRefill.ts:280` and line 538 pass a lease token and require a boolean ownership result. The source-change trigger assumed at line 334 is also absent from the scoped migrations.
- `ai_agent_profiles` has only four fields at `supabase/migrations/20260325000001_ai_attribution_schema.sql:7`. Current registration always writes `metadata_url` at `app/api/(web3)/agents/register/route.ts:80`, plus optional name/description/services/status fields. No scoped migration creates these columns. The metadata route selects them at `app/api/(web3)/agents/[address]/erc8004-metadata/route.ts:18`.

**Impact.** A database built from these declarations fails the funding reads and refuses both new refill RPC signatures. The shared card access helper converts a failed org query to “org not found” (`lib/org/requireActiveCaller.ts:34`); refill instead fails closed with configuration/lock errors (`lib/org/bufferRefill.ts:62`, line 293). Agent registration returns 500 when its profile write fails (`app/api/(web3)/agents/register/route.ts:91`). This blocks the documented refill enablement path and makes restoration/preview compatibility depend on undocumented changes. The safe failure prevents a claim of an immediately reachable double-refill exploit: merely removing arguments from the caller would discard required safety semantics and is not an adequate fix. No live outage is asserted.

**Reproduction.** Offline tests `DATABASE-02a`–`02d` use the actual migration catalog. The exact funding SELECT and metadata write raise `42703`; both exact named-argument refill calls raise `42883`. Every December migration is applied too, excluding a later checked-in replacement as an explanation. Application error handling was traced statically; no HTTP/PostgREST instance was exercised.

**Suggested fix direction.** Commit the missing changes: funding configuration and source-change protection; token-owned lease acquisition/release, atomic attempt insertion and explicit permissions; obsolete-overload cleanup; and AI metadata columns. Exercise the real named-argument contracts against migrated SQL before enabling the card rail. Reconcile any dashboard-applied changes into versioned migrations rather than treating their existence as established here.

### DATABASE-03 — AI leaderboard view bypasses base-table deny-all RLS

**Status (2026-12-18): fixed and applied.** Migration `20261218000030` sets `security_invoker` and revokes writes; applied to production 2026-12-18. In production the base tables are not deny-all: dashboard-created `SELECT` policies for `public` make `ai_agent_profiles` and `ai_agent_scores` intentionally readable by the anon key (public leaderboard data), and with no write policies anon cannot modify them. The view now follows those policies, so anon reads through it are by design.

**Severity:** low. **Confidence:** confirmed under documented grants and privileged migration ownership.

**Evidence.** `supabase/migrations/20260325000001_ai_attribution_schema.sql:63` creates `ai_agent_leaderboard` as a plain view. The backfill enables RLS on the source tables at `supabase/migrations/20260819000001_rls_backfill_hardening.sql:46`, but no scoped statement gives this view `security_invoker` or restricts its grants. The separate September view-hardening migration applies only to retired Gateway views.

**Impact.** The service-only database boundary stated by the backfill is incomplete: a privileged-owner view still exposes its rows to anon even while base reads return nothing. **The selected fields are already intentionally public** through `app/api/(web3)/agents/leaderboard/route.ts:8`, which selects the same view without authentication. The join/ranking view is not automatically updatable. Consequently no additional sensitive-data disclosure or write bypass was established, and the severity is defense in depth.

**Reproduction.** `DATABASE-03` applies the actual view and backfill, inserts a synthetic score as the fixture owner, then reads as anon. The base table returns zero rows and the view returns one; the expected-RLS assertion fails.

**Suggested fix direction.** Set `security_invoker` and revoke direct public-role view access if the server API is the intended boundary, retaining service SELECT. If direct public access is intentional, make the exception and explicit projection part of the documented access model.

### DATABASE-04 — Current refill cron invokes a reconciler that aggregates text

**Severity:** info. **Confidence:** confirmed.

**Evidence.** `card_swipe_events.amount_atomic_usdc` is `text` at `supabase/migrations/20260819000003_card_swipe_events_and_permits.sql:42`. `supabase/migrations/20260826000004_card_buffer_reaudit_fixes.sql:71` passes it directly to `SUM`; no later scoped statement changes the type. The current refill cron calls this RPC and discards its result/error at `app/api/(rewards)/cron/card-buffer-refill/route.ts:62`.

**Impact.** When enabled, the cron issues an invalid SQL call for every selected card. Any retained legacy reservations cannot be released by this function. Its predicate is Lithic-only; that product is retired, and no active Bridge money impact is shown. This is included only because current code still invokes it, as permitted by the brief's retired-code exception.

**Reproduction.** `DATABASE-04` calls the actual function as service role against an empty swipe table. PostgreSQL raises `42883: function sum(text) does not exist` before row filtering. This is not an infrastructure failure or a missing-fixture-column error.

**Suggested fix direction.** Remove the unused call if legacy reservations are no longer reconciled. Otherwise migrate/validate the numeric representation, aggregate it correctly, and check the returned RPC error.

## Checked and found sound

- **RLS declaration coverage.** Static inventory reconciled all declared retained public tables; the only one without any enable statement is DATABASE-01. The local fixture additionally checks RLS on 19 private tables spanning organizations/cards, agent scores, rewards, router and MarketEngine. Other retained tables include intentionally public SELECT policies and historical surfaces; “RLS enabled” does not imply private reads.
- **Current MarketEngine data boundary.** Registry, request/history and transaction tables enable RLS with no public mutation policies (`20260906000002_lp_gateway_registry.sql`, `20260908000001_gateway_registry_history.sql`, `20261028000002_market_engine_registry.sql:41`). The history trigger rejects UPDATE/DELETE. Current deposit/withdraw routes insert receipt-derived events through the service client; positions remain chain-derived. This is not a fresh audit of all chain-verification logic.
- **Card invoker functions are not definer bypasses.** Legacy reserve/refill/onboarding functions omit fixed paths and retain default PUBLIC execution, but execute as the caller. Local anon/authenticated calls cannot see the protected card rows and return `no_buffer`/false; direct org writes fail RLS. No caller-controlled SQL/search-path setter was found in the traced app boundary. Their missing path hardening alone does not establish privilege escalation.
- **Agentic definer privileges.** After all December replacements/renames, every installed SECURITY DEFINER function in the fixture has a fixed empty search path and denies anon/authenticated EXECUTE. All 15 agentic data tables deny direct privileges even to service role. Renamed fact-access and validation helpers remain internal; no publicly callable definer with an uncontrolled application-relation path was found.
- **Agentic identity and tenancy.** Asset/task/fact repositories derive actors through `authenticateAssetActor`/verified Privy state; issuer wallets/admin identity are derived by `lib/agentic/issuer/access.ts:9`. SQL rechecks tenant membership/reviewer/operator grants. Local outsider calls to asset, monitor and issuer entry points fail; an authorized issuer owner succeeds. The service credential remains a trusted principal capable of supplying identities; these checks do not isolate a stolen service credential from every tenant.
- **Journal and public projection.** Direct service-role journal DELETE/TRUNCATE fail; even owner UPDATE is rejected by the append-only trigger. Append/read/lock functions are service-only. `agentic_public_status` returns a fixed projection and is not directly executable by public roles despite its name (`20261215220000_agentic_public_status_visitor_view.sql:82`). No raw journal payload is selected into that projection.
- **App client and sensitive org reads.** `lib/web2/supabase.ts:28` rejects browser construction of the service singleton and supplies no user cookies. Private roster reads require a signed owner at `app/api/orgs/[id]/members/route.ts:25`; card listing uses the active-member/owner gate and an explicit non-secret projection. Browser referral reads go through a public server endpoint; the optional direct browser use is Realtime subscription, not privileged DML.
- **Avatar policy.** The scoped storage policy grants SELECT only for `bucket_id='avatars'` (`20260908000010_profile_avatars_storage.sql:32`). No public write policy is introduced. Storage platform defaults and successful provisioning remain unverified.
- **Historical defects not re-reported.** Old Gateway fee views were explicitly hardened, then named for removal. The old non-agentic `increment_earned_usd` SECURITY DEFINER function is subsequently replaced and all overloads named for removal. Retired campaign/RWA/Gateway definitions are not treated as currently exposed merely because their creation files remain.

## Coverage limits

- No production catalog, role inheritance, grant defaults, schema exposure, RLS policies, function owners, migration history, Storage state, or dashboard changes were queried. `.claude/STATE.md` describes agentic migrations as unapplied and the card rail as pre-enable; other rules contain differing deployment statements. Source presence and prior audit assertions are not current deployment evidence.
- `docs/schema.sql` is reference-only and last catalog-confirmed in March. `referral_stats`, `sync_referral_counts`, `touch_wallet_last_seen` and other dashboard-managed objects lack executable definitions (`docs/schema.sql:20`, line 96). Their paths, owner rights, grants and trigger behavior cannot be cleared by this review.
- This was not a successful empty-database replay of the complete migration history. Historical baseline objects are absent; card permits migration `20260819000003` depends on `org_cards` created by `000004`; `20260828000002` is reused by two filenames. The local fixture deliberately creates `org_cards` before its dependent migration and supplies a minimal `distributions` FK target. These adaptations are explicit in the test and do not repair production files.
- `psql`, `postgres` and `docker` were not available on PATH. PGlite provided local PostgreSQL semantics; no separate server, PostgREST transport, multiconnection race, production transaction or end-to-end webhook was exercised. Arbitrary deployment owners/default grants may differ from the stated fixture.
- Tests cover named controls and failure cases, not exhaustive app routes, policy combinations, performance, all concurrency interleavings, or every domain rule in agentic JSON. Unrestricted SQL clients, compromised service keys and custom dashboard functions need separate deployment review.
- The requested October open-gate register and `audits/round3/` directory were unavailable. Available historical material was used; no claim of complete prior-finding deduplication is made.
- Secret files and values were not opened or scanned. Existing untracked audit artifacts from other areas were left intact. Only new database audit files were created under the permitted report directory.
