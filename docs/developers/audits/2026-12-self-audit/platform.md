# Platform self-audit — December 2026

## Scope (files and commit)

Audited commit: `8a38d52e1813fdf79caacaafec8f6319e9da44c7`, branch `audit/2026-12-self-audit`. Local audit date: 2026-12-17. This is an offline source review, not an external certification or a production verification.

Covered `next.config.mjs`, `proxy.ts`, `lib/security/csp.ts`, `app/layout.tsx`; live wallet providers and wagmi configuration; client message/transaction signing in Personal and Team, with the relevant server verification and contract return semantics followed across boundaries; root `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`; all five `.github/workflows/*.yml`, `.github/dependabot.yml`; `vercel.json` and its ignored-build script; and a locations-only scan of committed text across locally available git refs.

Wallet context and specific callers are indexed in [platform-wallet-context.md](platform-wallet-context.md). The main paths include `components/earn/useMarket.ts`, `components/rewards/{swap,profile,referral}`, `hooks/{useQuote,useSwap}.ts`, `lib/web2/providers/lifi.ts`, `lib/org/signedFetch.ts`, and the live `app/app/org` pages. Server boundaries include `lib/web2/routeHandler.ts`, `lib/auth/session.ts`, MarketEngine record authorization, profile/referral handlers, and organization routes. The vault redemption implementation was read only to assess client result reporting.

Retired LP Gateway mechanics, Arc/Lithic, archived product implementations, and default-off agent transaction execution were not reported as live functionality. Historic code remains relevant to secret-exposure history. The current CI workflows were reviewed as requested, including their default-off or unconfigured behavior. Other self-audit files were already present; they were not changed.

## Method (what ran and what was read)

- Read the brief, `.claude/STATE.md`, `CLAUDE.md`, and the architecture, deployment, security and Web3 rules. The audit-context-building skill supplied a delegated, read-only wallet-flow map. Checked claims against current code instead of accepting status prose as deployment proof.
- Consulted the September off-chain reviews, round4 disposition, closeout money-path and replay records, and the archived round3 consolidated/disposition records for historical context. The specified `2026-10-26-v1-open-gate-register.md` and earlier audit-context dossiers were not found in the tracked tree. Round3 now resides under `docs/archive/retired-mechanics/`; it was read only to avoid rediscovering prior issues as new. PLATFORM-01 explicitly references HO-12/R-6 and distinguishes the now-bound MarketEngine record flow from the organization helper.
- Searched signing entry points, followed message builders to verifiers, and checked transaction submission versus receipt and post-state handling. Inspected installed wagmi/viem code to establish hash-return and receipt-status behavior without network documentation.
- Ran existing `lib/security/csp.test.ts` and `lib/security/proxy.test.ts` with the audit-only [config](platform-vitest.config.mjs), disabled env-file loading/cache, and a minimal inherited environment. Command: `env -i PATH="$PATH" HOME="$HOME" CI=true node node_modules/vitest/vitest.mjs run --config docs/developers/audits/2026-12-self-audit/platform-vitest.config.mjs --configLoader runner`. **13 tests passed in 2 files.** Evidence: [platform-tests.log](platform-tests.log). These test the CSP builder/proxy function, not deployed Next routing or browser enforcement.
- Parsed the committed pnpm lockfile with the locally installed YAML parser. **97 direct declarations match their lockfile specifiers; 2,029 package entries all have integrity hashes; no custom tarball/git/directory resolutions were found.** Resolved inventory and deprecation notices: [platform-lockfile.json](platform-lockfile.json). Representative locked versions: Next 16.4.6, React/React DOM 19.2.4, Privy React 3.18.0, Privy server-auth 1.32.5, wagmi 3.5.0 and viem 2.47.4.
- Ran `osv-scanner scan source --offline --offline-vulnerabilities --no-resolve --lockfile=pnpm-lock.yaml --format=json`. It extracted 2,029 packages but exited **127** because the offline npm vulnerability database is unavailable. See [platform-osv.log](platform-osv.log). No advisory database was downloaded and no network audit was run. Historical advisory counts are not represented as current findings.
- Inspected all workflow triggers, permissions, checkout references, credential persistence, secret-bearing steps, install modes, audit behavior and the Vercel build/cron configuration. Did not dispatch workflows or inspect secret settings.
- Ran [platform-secret-scan.py](platform-secret-scan.py): Gitleaks default rules over unique historical text blobs, with raw contents fed in memory to fully redacted stdin scanning. Only path/line/rule/commit metadata is written. Environment and recognizable key-file paths are excluded before blob reads. No raw scanner matches are published or saved.

No existing source, tests, configuration or migrations were changed. No new exploit PoCs were produced, no wallets signed, and no network, database mutation, RPC broadcast, transaction or paid API was used.

## Summary table

**0 critical · 0 high · 3 medium · 2 low · 1 info.** Static code evidence is distinguished from reproduced behavior; unexercised user journeys are marked likely.

| ID | Severity | Confidence | Issue |
|---|---|---|---|
| PLATFORM-01 | medium | likely | Organization signatures omit the requested operation details |
| PLATFORM-02 | medium | likely | Stale swap quotes can reach the wallet after trade inputs change |
| PLATFORM-03 | medium | likely | Team funding and control screens report unverified transaction outcomes |
| PLATFORM-04 | low | likely | Embedded-wallet provisioning cannot retry within the provider lifetime |
| PLATFORM-05 | low | confirmed | Privileged CI jobs execute actions referenced by mutable tags |
| PLATFORM-06 | info | confirmed | Live server authentication remains on a deprecated Privy SDK |

## Findings

### PLATFORM-01 — Organization signatures omit the requested operation details

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Org requests sign a canonical operation (org path, action, method, payload hash, expiry); every org route incl. create/accept rebuilds and strict-compares it. Durable nonce table is a follow-up.

**Severity:** medium. **Confidence:** likely.

**Evidence:** `lib/org/signedFetch.ts:15`; `app/app/org/[slug]/(guarded)/roles/page.tsx:49`; `app/app/org/[slug]/(guarded)/roles/page.tsx:71`; `app/api/orgs/[id]/members/route.ts:37`; `app/api/orgs/[id]/members/route.ts:47`; `app/api/orgs/[id]/members/route.ts:56`; `lib/web2/routeHandler.ts:318`; `lib/web2/routeHandler.ts:334`.

The shared live Team helper signs only action and issuedAt. Organization, HTTP method, member, role and other mutation parameters are outside the signed message. The member roster read and role update even declare the same action. The verifier checks signer, action and timestamp but does not bind the omitted intent or consume a one-time authorization.

**Impact:** An otherwise valid recent authorization does not prove consent to the particular organization operation being performed. If such a proof is disclosed or obtained outside its intended context, owner-authorized roster changes and other same-action changes are possible within that signer's existing scope. This is not arbitrary signature forgery. The current pay route records plans only, so direct treasury theft is not established.

**Reproduction:** Not reproduced end-to-end: no authorization reuse, signing, database mutation or network requests were performed. Static trace: signedOrgFetch -> roles page -> members POST/PATCH -> createHandler signed-message branch. The signed schema and route action collision are directly visible; deployed impact remains unverified.

**Suggested fix direction:** Sign and verify a canonical operation containing domain, organization, distinct read/write action, method, relevant payload hash, expiry and a server-issued one-time nonce. Compare the exact signed operation before any mutation and consume authorization durably.

**Prior reference:** HO-12 / R-6 (shared signed-message binding and replay backlog; this is the live organization instance)

### PLATFORM-02 — Stale swap quotes can reach the wallet after trade inputs change

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Quotes carry an input snapshot and generation id; stale responses are dropped; execution re-checks inputs, account and chain before approval and submission.

**Severity:** medium. **Confidence:** likely.

**Evidence:** `hooks/useQuote.ts:79`; `hooks/useQuote.ts:95`; `hooks/useQuote.ts:132`; `hooks/useQuote.ts:153`; `components/rewards/swap/SwapWidget.tsx:215`; `components/rewards/swap/SwapWidget.tsx:232`; `hooks/useSwap.ts:105`; `lib/web2/providers/lifi.ts:134`.

Quote effects retain the old quote, do not pass cancellation to the LI.FI request, and publish every completion without checking the current request generation. Cleanup only clears the debounce timer. An older completion can replace a newer quote and clear loading. Confirmation combines current inputs with this quote; execution does not bind the quote to the current amount, tokens, account or chain, and sends using walletClient.chain rather than checking _txReq.chainId.

**Impact:** Normal response reordering or wallet/input changes can present and request signing of a transaction for an earlier trade. Depending on native value, existing allowance and router checks, this may spend an earlier amount, execute a different trade, or revert and cost gas. The wallet still requires approval; no silent transfer or demonstrated loss is claimed.

**Reproduction:** Not reproduced in a mounted browser or against a chain. Static async-lifecycle trace covers quote issuance, unconditional completion, confirmation and transaction submission. No transaction calldata or offensive reproduction harness was generated.

**Suggested fix direction:** Give each quote an immutable input/account/chain snapshot and generation ID; abort requests and discard stale completions, clearing the old quote immediately. Freeze the reviewed snapshot and revalidate it against the active wallet and chain before approval and submission.

**Prior reference:** None identified in the available prior reports.

### PLATFORM-03 — Team funding and control screens report unverified transaction outcomes

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Fund and control/setup wait for receipts, require status success, and report actual results (Withdraw event, owner read-back).

**Severity:** medium. **Confidence:** likely.

**Evidence:** `app/app/org/[slug]/(guarded)/fund/page.tsx:72`; `app/app/org/[slug]/(guarded)/fund/page.tsx:75`; `app/app/org/[slug]/(guarded)/fund/page.tsx:97`; `app/app/org/[slug]/(guarded)/fund/page.tsx:98`; `app/app/org/[slug]/(guarded)/control/setup/page.tsx:105`; `contracts-v4/src/payments/MintwareYieldVault.sol:192`; `contracts-v4/src/payments/MintwareYieldVault.sol:207`.

The fund page announces supplied/withdrawn immediately after writeContractAsync returns a transaction hash. It does not wait for approval or operation receipts. Its withdrawal success amount comes from the input, including a claim that everything was withdrawn, while the current vault deliberately permits partial redemption. The control setup page waits for a receipt but never checks its status before claiming multisig ownership is in place.

**Impact:** Pending, reverted or partially fulfilled operations appear complete. Users can rely on inaccurate balances or believe treasury ownership changed when it did not. Immediate balance refresh can remain stale. These are currently testnet Earn/Team paths; no production monetary loss or contract-level accounting defect was demonstrated.

**Reproduction:** Not reproduced with a wallet or live EVM. Static trace was checked against locally installed wagmi writeContract (returns hash) and viem waitForTransactionReceipt (resolves a receipt regardless of status), plus the current vault redemption implementation.

**Suggested fix direction:** Track submitted, pending, reverted and confirmed states separately; wait for a successful approval receipt before deposit. Use successful operation receipts, Withdraw events and refreshed balances to report actual results, and read back owner after transfer. Preserve unresolved transactions instead of encouraging duplicate submissions.

**Prior reference:** None identified in the available prior reports.

### PLATFORM-04 — Embedded-wallet provisioning cannot retry within the provider lifetime

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** Provisioning retries up to 3 times per user; `createOnLogin` stays off.

**Severity:** low. **Confidence:** likely.

**Evidence:** `components/web2/providers.tsx:36`; `components/web2/providers.tsx:139`; `components/web2/providers.tsx:143`; `components/web2/providers.tsx:144`; `components/web2/providers.tsx:199`.

Automatic creation is disabled, and the manual effect sets provisioningRef before the request. The ref is never cleared after failure or keyed/reset when the authenticated user changes. A transient failure or another walletless user in the same provider lifetime cannot trigger automatic provisioning again.

**Impact:** Email onboarding can leave a signed-in user without a usable wallet until a reload or another manual connection flow. No key exposure or loss of existing wallet funds is implied.

**Reproduction:** Not reproduced against Privy. Static effect inspection confirms the component-lifetime latch and missing reset; SDK remount behavior and actual user journey were not exercised.

**Suggested fix direction:** Track provisioning by authenticated user ID, reset state on logout/user change, and permit a bounded retry after failure with a clear user-visible retry action. Keep duplicate creation protection scoped to an in-flight request and confirmed wallet existence.

**Prior reference:** None identified in the available prior reports.

### PLATFORM-05 — Privileged CI jobs execute actions referenced by mutable tags

**Status (2026-12-18): fixed on `audit/2026-12-self-audit`.** All workflow actions pinned to commit SHAs.

**Severity:** low. **Confidence:** confirmed.

**Evidence:** `.github/workflows/context-autosync.yml:13`; `.github/workflows/context-autosync.yml:26`; `.github/workflows/context-autosync.yml:31`; `.github/workflows/agentic-supervisor.yml:21`; `.github/workflows/agentic-supervisor.yml:25`; `.github/workflows/agentic-supervisor.yml:26`; `.github/workflows/agentic-supervisor.yml:36`.

The write-capable context autosync job and service-role-capable supervisor job resolve third-party actions using moving major-version tags rather than immutable commit SHAs. The package lockfile does not cover these action sources.

**Impact:** A compromised upstream action/tag could execute changed code in a job with repository-write authority or later access to a configured database service credential. This is a conditional supply-chain hardening gap, not evidence that any referenced action is compromised. The supervisor has no credential if it has not been configured.

**Reproduction:** Confirmed by offline YAML inspection of uses references and job permissions/secret declarations. No workflow was dispatched and no upstream tag compromise was simulated.

**Suggested fix direction:** Pin actions in privileged workflows to reviewed full commit SHAs and let Dependabot propose explicit updates. Continue narrow job permissions and step-scoped secrets; review any remaining remotely installed tools similarly.

**Prior reference:** None identified in the available prior reports.

### PLATFORM-06 — Live server authentication remains on a deprecated Privy SDK

**Severity:** info. **Confidence:** confirmed.

**Evidence:** `package.json:54`; `pnpm-lock.yaml:47`; `pnpm-lock.yaml:2166`; `pnpm-lock.yaml:2168`; `lib/auth/session.ts:54`.

The committed lockfile resolves @privy-io/server-auth 1.32.5 and records its deprecation in favor of @privy-io/node. The live server session verifier still dynamically imports the deprecated package.

**Impact:** Authentication maintenance depends on a deprecated package. This is a support and migration concern only; no particular vulnerability, missing patch or authentication bypass was established from offline evidence.

**Reproduction:** Confirmed by parsing the committed lockfile and tracing the live session import. OSV extracted 2,029 packages but could not evaluate advisories because the offline npm database was absent.

**Suggested fix direction:** Plan a tested migration to the supported Privy server SDK, checking token-verification and signer behavior against the actual replacement version. Until then, record ownership of this dependency and run advisory checks when an approved offline database is available.

**Prior reference:** None identified in the available prior reports.

## Checked and found sound

These conclusions apply to the inspected implementation and tests, not unknown production settings.

- **Nonce construction and main page policy:** `lib/security/csp.ts:42` generates 16 random bytes using `crypto.getRandomValues`; production script policy uses nonce plus strict-dynamic without unsafe-inline or unsafe-eval (`:53`). `proxy.ts:141` overwrites inbound nonce/CSP hints with generated values; `app/layout.tsx:75` reads the request nonce and forces per-request rendering. The tests check freshness, policy restrictions, framing and forwarding. API/static HTML policies are separate in `next.config.mjs:139`. The static HTML unsafe-inline exception is intentional; no reachable HTML injection was established.
- **Browser defense headers and RPC hosts:** `next.config.mjs:126` sets frame denial, nosniff, referrer, HSTS and permissions restrictions on regular pages; production browser source maps and framework disclosure are disabled. The public treasury badge is deliberately frameable. All four wagmi RPC origins (`lib/web3/wagmi.ts:15`) occur in the CSP allowlist; the Robinhood origins remain permitted for MarketEngine clients. Round3 F-10's arbitrary Supabase-project connect allowance remains replaced with a specific project. This does not make CSP a universal exfiltration barrier: image hosts remain broad by design.
- **MarketEngine recording and profile/referral intent binding:** the live MarketEngine client waits for successful receipts and signs transaction/pool fields (`components/earn/useMarket.ts:169`, `:189`). `lib/gateway/recordAuth.ts:25` compares the signed fields; the routes verify engine receipt/events and handle duplicate ledger records. The per-process replay cache is not claimed to be a durable nonce store. Profile and referral mutation handlers rebuild their full canonical messages. These safeguards are why PLATFORM-01 is scoped to the organization helper instead of every wallet signature.
- **Swap approval and final receipt checks:** `hooks/useSwap.ts:120` uses bounded approval calculations, checks approval success and checks final swap receipt status (`:130`, `:154`). It simulates before submission (`:144`). These checks reduce failed transaction risk but do not bind a route to the currently reviewed trade; PLATFORM-02 remains separate.
- **Privy identity is not equivalent to UI cookies:** provider role cookies are routing hints. `lib/auth/session.ts:49` fails closed when the SDK/client is unavailable, and its server session verification is separate from the soft UI gate. Embedded wallet creation is explicitly manual; PLATFORM-04 concerns recovery of that manual flow, not key custody.
- **CI boundaries:** normal CI declares contents-read and uses frozen lockfiles; context autosync is limited to same-repository PRs rather than forks. No pull_request_target workflow was found. Supervisor is main-only, has a timeout/concurrency policy, disables persisted checkout credentials and exposes its configured service credential only in its run step. This does not eliminate upstream-action trust (PLATFORM-05). Dependency audit in `ci.yml:257` is explicitly advisory, so green CI is not evidence of zero advisories. Branch protection and required-check settings cannot be established offline.
- **Vercel configuration:** no credential literal is required by `vercel.json`; cron paths/schedules and the build command are explicit. The ignored-build script checks commit existence and builds on same-commit redeploy; type checking is skipped only when VERCEL is 1 (`next.config.mjs:50`), with a separate CI Typecheck job (`.github/workflows/ci.yml:93`). Whether that job blocks deployment requires remote settings, not source inference. The script falls back to HEAD's parent when no previous deploy SHA is supplied; first-deployment behavior was not exercised.
- **Lockfile controls:** all root manifest declarations match the committed resolution inputs and every package entry carries integrity metadata. Integrity pins bytes, not package trust or absence of vulnerabilities. Deprecated transitive packages are listed in the inventory; they are not automatically treated as exploitable defects.

## Coverage limits

- The required `RTK.md` reference could not be resolved in the worktree, checked parent directories, or searched local instruction directories. No substitute instructions were invented.
- No production, preview, browser wallet, Privy tenant, Vercel settings, GitHub branch protection, cloud credential validity, Supabase data, RPC state or deployed contracts were examined. All user-journey and configuration-dependent impacts remain unverified; this review is not a claim of deployed exploitability.
- The three medium findings and provisioning issue are static traces, without end-to-end reproductions. No failing exploit test accompanies them. The 13 passing tests cover existing CSP/proxy unit behavior only; they do not validate the wallet findings, actual response headers, nonce hydration, SDK popups, or middleware matcher behavior.
- CSP matcher exceptions for prefetch and asset-like paths (`proxy.ts:201`), combined config/proxy header ordering, badge response headers and framework normalization require a separate local browser/build verification. No blanket claim that every HTTP response carries the nonce policy is made.
- A current offline vulnerability database was unavailable. No CVE, patched-version, exploitability or supply-chain-compromise claim is made from package versions alone. No dependency install, framework build or whole-repository test suite was performed.
- Historical prior-work coverage is limited to documents available locally. The requested October open-gate register and earlier context dossiers were absent. The September/round3 records include retired systems and were used as context only.
- Secret scanning is pattern-based and cannot establish credential validity, ownership, rotation or completeness. Environment and recognizable key files are deliberately never read. Binary and oversized blobs, unreferenced/reflog-only objects, submodule repositories, untracked local files, provider-side history, GitHub logs/artifacts and remote refs absent locally are outside the scan. Git object traversal supplies representative paths rather than every historical rename. Only locations are retained; scanner candidates require confidential owner-side triage.

### Secret scan result

The scan completed across **2,548 commits**, **52,625 unique text blobs** and **517,437,969 bytes** from local refs. It skipped **469 binary blobs**, **30 blobs larger than 5 MB**, and **27 recognizable sensitive paths** before reading their contents. The exclusion list includes two environment-example paths plus key fixtures, a historical deployment-keypair path and conservatively excluded key-helper filenames. These are exclusions, not confirmed leaks.

Gitleaks returned **572 candidate observations** (549 generic-api-key, 13 private-key-marker and 10 JWT matches), corresponding to 388 unique path/line/rule locations across historical versions. Vendored dependencies, fixtures, documentation and public chain identifiers can match these rules; the count is **not a count of exposed secrets**. No first-party private-key-marker hit was identified among the scanned candidates. Key files themselves were excluded, so that does not establish absence of committed keys.

A first-party candidate needing confidential owner triage is `.claude/settings.local.json:75`, `:76`, `:77`, at the change touching the historical blob `e6df20e8c0c260cbe905a7bfdfe808f5a40f07ca`. JWT-shaped data alone cannot establish whether these are public anonymous keys, privileged credentials, fixtures, expired or rotated values. It was not opened, decoded, displayed or tested by the reviewer. No credential exposure finding is promoted from that untriaged pattern alone.

Sensitive-path metadata also identifies `target/deploy/mintware_distributor_sol-keypair.json` at path-change commit `b42fff76f3cca77931b9f5858e375737c54f7649` and `evals/agentic/appraisal/fixture-key.pem` at path-change commit `ea9c50f6475452c678a4947db78cecb51f87965b`. Their contents were deliberately not read, and neither is tracked at the audited HEAD. These locations require owner review of whether any non-fixture key ever needed rotation.

Complete locations-only outputs: [platform-secret-locations.json](platform-secret-locations.json) and [platform-secret-index.md](platform-secret-index.md). Neither contains match text or secret values. Owners should classify candidates privately and revoke/rotate any actual nonpublic credential; deleting its latest file is insufficient to remove history exposure. This scan cannot certify a secret-free repository.
