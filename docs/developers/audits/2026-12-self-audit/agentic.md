# Self-audit 2026-12 — area: agentic

## Scope

Commit `12ba2bad30876b19eb909fa03cbc3393755c91d0` (branch `audit/2026-12-self-audit`).

- `lib/agentic/**` — focus on `console/` (access, action-route, actions, privy-signing, action-model, hosted),
  `issuer/` (access, repository, model, http), `supervisor/inbox.ts`, `supervisor/human-actions.ts`,
  `ops/execute.ts`, `ops/cycle.ts`, `ops/supabase-store.ts`, `ops/store.ts`, `journey/tasks.ts`, `attempts.ts`,
  `access.ts`, `assetRepository.ts`, `local-review/session.ts`, `chains.ts`, `modelGateway.ts`, `servicing/answers.ts`,
  `mcp/server.ts` (tool list).
- `app/api/agentic/**` (ack, actions/[id]/{approve,simulate,submitted}, dossier, journey, launch, monitor,
  monitor/run, onboarding) and `app/api/(rewards)/cron/agentic-supervisor/route.ts`.
- Agentic SQL read where the code depends on it: `20261210131632_agentic_tasks_approvals.sql`,
  `20261214203006_agentic_ops_journal.sql`, `20261215000001_agentic_hosted_issuer.sql`,
  `20261215010057_agentic_alert_delivery.sql`.
- `.github/workflows/agentic-supervisor.yml`, `.github/workflows/agentic-internal-audit.yml`; `scripts/agentic/*` skimmed for signing/broadcast paths.

## Method

Read `.claude/STATE.md`, `.claude/rules/agentic.md` (trust model: default-off flags, operator wallet allowlist,
Privy approval limited to one testnet engine and two functions, append-only journal, leases) and tested the code
against it. Traced every path that can reach a signature or broadcast (`console/actions.ts approveAction`,
`ops/execute.ts`, `cardops/execute.ts`, demo EVM helpers, shell broadcast scripts), every journal writer, and every
identity source used by agentic routes. Wrote two Vitest PoCs (PGlite with the real migrations, and an in-memory
store with a mocked RPC client). Ran:

- `pnpm exec vitest run lib/__self_audit_2026_12__/agentic` — 2 PoCs fail as expected on current code, 1 control passes.
- `pnpm exec vitest run lib/agentic/console lib/agentic/issuer` — baseline 99 passed / 15 skipped.

No network, no `.env*` access, no model calls, no broadcasts.

## Summary

| ID | Title | Severity | Confidence |
|---|---|---|---|
| AGENTIC-01 | Any customer org admin becomes a global issuer operator (cross-tenant read/review) | high | confirmed (PoC) |
| AGENTIC-02 | 20 never-mined submissions permanently stop receipt verification | medium | confirmed (PoC) |
| AGENTIC-03 | Privy approval trusts journal-stored preparations without policy re-derivation | low | possible |

## Findings

### AGENTIC-01 — Customer org admin is treated as a global issuer operator (high, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** `issuerIdentity` now sets `admin` only when the verified user has linked a wallet listed in `AGENTIC_CONSOLE_WALLETS` (the T48 operator allowlist); the org team role is ignored. PoC now passes; regressions in `lib/agentic/issuer/access.test.ts`.

**Evidence.** `lib/agentic/issuer/access.ts:17` returns `admin: session.role === 'admin'`. `session.role` comes from
`verifyPrivySession` → `activeRole(customMetadata)` (`lib/auth/session.ts:82`, `lib/auth/rbac.ts:76`): the user's
role in *their own active customer org*. In `agentic_issuer_access`
(`supabase/migrations/20261215000001_agentic_hosted_issuer.sql`) `p_admin` bypasses membership for `list` (line 33,
returns all tenants' flows), for the per-tenant check (line 47, covering read/document/start/upload/answer) and is
the only requirement for `review` (line 93). The hosted console intentionally does not use team roles
(`lib/agentic/console/access.ts:14-16`, rules/agentic.md "an org admin must never reach Mintware's operator console")
and passes `admin: true` only after the `AGENTIC_CONSOLE_WALLETS` check (`app/app/agentic/console/page.tsx:23`). The
issuer routes (`app/api/agentic/onboarding/[assetId]/route.ts:12,21,49-52`, `app/api/agentic/dossier/[assetId]/route.ts:22-26`)
and the issuer page (`lib/agentic/issuer/page.tsx:14`) use the team-role flag instead.

**Impact.** When the hosted issuer flags are on, the admin of any customer org can list every issuer intake, download
other tenants' private NAV / issuer-pack / dossier documents, answer their questions, start flows in other tenants and
approve or return other tenants' intake reviews.

**Reproduction.** `lib/__self_audit_2026_12__/agentic-issuer-admin.test.ts`. Org A's owner uploads a NAV document;
a verified user with `role: 'admin'` and only org B's wallet gets HTTP 200 on read, document download (body is
org A's NAV text) and review for tenant A. Expected 404 for all three.

**Fix direction.** Compute the issuer-operator flag from the operator wallet allowlist (`operatorWallets()`), not the
per-org team role; consider enforcing operator identity in SQL.

### AGENTIC-02 — Verification queue starvation by never-mined submissions (medium, confirmed)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Verification takes least-recently-checked first and re-stamps each miss; a hash with no transaction after 6 h while the sender has nothing pending becomes `failed`/`transaction_unconfirmed`.

**Evidence.** `lib/agentic/console/actions.ts:107` verifies only the first 20 `submitted` signature records in
first-seen order; a missing receipt is swallowed (`:122`) and the record stays `submitted`. The journal read keeps the
latest `human_action` per id forever (`20261215010057_agentic_alert_delivery.sql:14-16`). A `submitted` record also
blocks inbox expiry (`lib/agentic/supervisor/inbox.ts:42`) and the action cannot be re-approved (`assertReview` needs
`pending`). Sources of permanent `submitted`: wallet speed-up/cancel (the recorded hash is replaced), dropped
transactions, and Privy approvals whose broadcast fails after the hash is journaled (`actions.ts:90-95`); the Privy
console signer uses the gateway seat and a public-RPC pending nonce (`actions.ts:81`), so contention with other uses of
that wallet can replace transactions.

**Impact.** After 20 stuck records, no later submission is ever verified; blockers stay open, public status can't go
all-clear, and affected actions cannot be re-approved. Liveness only (testnet).

**Reproduction.** `lib/__self_audit_2026_12__/agentic-verify-starvation.test.ts` — the mined, matching 21st submission
stays `submitted` after three passes; the 19-stuck control marks it `done`.

**Fix direction.** Rotate the queue (oldest-checked first) and add a terminal unconfirmed/dropped state after a bounded
age once the sender nonce has advanced.

### AGENTIC-03 — Privy approval does not re-derive the decision from policy (low, possible)

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Approval re-checks the stored preparation against the committed ops policy (`preparationPolicyCheck.ts`) before any signer; re-validation, not full re-derivation.

**Evidence.** Any `{kind:'inbox', item:{type:'prepared', transaction}}` journal event becomes a review action
(`supervisor/inbox.ts:28-31`, `console/actions.ts:11-28`). `approveAction` (`console/actions.ts:69-99`) checks target,
sender, testnet and function (`console/privy-signing.ts:13-19`), simulates, and signs with the Privy wallet. It does not
recompute `decide()` or compare arguments with the committed policy. Service-role holders can append journal events;
that includes the GitHub supervisor job (`.github/workflows/agentic-supervisor.yml`), which runs tag-pinned actions and
installed packages with `SUPABASE_SERVICE_ROLE_KEY` in its environment (PLATFORM-05 covers mutable tags elsewhere).

**Impact.** A service-role compromise could stage a Privy-signed `deployLiquidity`/`allocateIdle` with chosen arguments
on the one testnet engine, needing one operator click on a page that shows the decoded arguments. Defense in depth.

**Reproduction.** Not reproduced end-to-end; code reading.

**Fix direction.** Bind approvals to a supervisor-recorded decision/policy hash and re-verify against a fresh snapshot
before signing; pin workflow actions by SHA.

## Checked and found sound

- **Console gate** (`console/access.ts`): exact flags, non-empty well-formed operator wallet list, verified Privy token,
  linked-wallet match; bad list closes the console. All POST console routes repeat the gate, require exact same-origin
  `Origin` (a missing header fails), stream-bounded bodies and strict zod schemas.
- **Action identity binding**: action id = digest(item id, full preparation); any payload change gives a new id, so an
  approval click cannot be redirected to different calldata. `decodedAction` rejects non-canonical calldata.
- **Privy signing limits**: target/owner pair hard-coded, testnet `kind` required, function allowlist, `value: 0`,
  gas cap, signer address recovered from the signed transaction, hash journaled under the inbox lock before broadcast.
  Concurrent approvals with different fees conflict in `recordSubmission` and do not broadcast; identical ones send the
  same raw tx. Agents have no call path to this route.
- **simulate/submitted**: require the prepared `from` to be linked to the verified session; submitted only records a
  claimed hash; `verifySubmissions` checks chain, canonical block, sender, target, value and calldata hash.
- **Agent execution** (`ops/execute.ts`): owner actions are prepare-only; `executeLocal` requires `127.0.0.1` HTTP with
  no path/query/credentials, chain 31337 and an Anvil client version; operator key is ephemeral; owner cannot be the
  operator. `cardops/execute.ts` uses fixed Anvil test keys only.
- **Journal**: event `kind` must be a non-empty string not starting `_journal_`; `HumanActionSchema` is strict so it
  cannot override `kind`; issuer journal events are server-built (`kind: 'issuer_change'`, `Scope` is `.strict()`).
  Service-only RPCs, deny-all RLS.
- **Task leases** (`agentic_task_worker`): advisory lock + row lock, fence/attempt/worker/lease expiry checked on every
  heartbeat/result/fail; revise/revoke/cancel bump the fence; terminal attempts are never replayed; result provider must
  be `deterministic` with zero cost.
- **Journey/launch routes**: Privy session must hold the claimed wallet; SQL membership; approval bound to revision and
  plan digest; testnet-only chains; fresh simulation quote before recording a result.
- **Local review / local onboarding seams**: development mode, exact loopback host, launcher session file and live PID;
  local onboarding refused on Vercel and needs a ≥32-char token compared in constant time.
- **Cron/monitor runners**: bearer `CRON_SECRET` (constant-time), default-off flags, fixed allowlisted output.
- **Prompt-injection surfaces**: no model call is reachable from routes or crons (`anthropicProvider` needs an explicit
  opt-in and refuses in CI); servicing questions are labelled untrusted and only CLI-routed; alert text uses code-owned
  phrases; issuer documents are served as `application/octet-stream` attachments with `nosniff`.
- **Workflows**: `agentic-supervisor.yml` runs only on `main` (schedule/dispatch), `contents: read`,
  `persist-credentials: false`, secret only in the run step; `agentic-internal-audit.yml` is dispatch-only with no secrets.

## Coverage limits

- Not reviewed in depth: `demo/`, `onboarding/build.ts`, `capital/read.ts`, `facts/*` extraction logic, `appraisal/*`
  signature verification, `holder/` transaction builders, `launch/review.ts`, `monitor/repository.ts` SQL, the
  public-status migrations (left to the database area), and Solidity contracts touched by the agent layer.
- Shell broadcast scripts in `scripts/agentic/` were only checked for key handling patterns, not executed.
- Did not run the full agentic test suite, fork tests (need RPC) or embedded-Postgres suites beyond console/issuer.
- AGENTIC-01 assumes Privy custom metadata grants `admin` to customer org admins, as `lib/auth/rbac.ts` and
  rules/agentic.md describe; how roles are assigned in the Privy dashboard was not verified.
- AGENTIC-03 was not exercised end to end.
