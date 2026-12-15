# Hosted issuer flows (T55)

Code ships first, with flags off. No migration or live journey was executed by this ticket.
The owner applies migrations, verifies grants, provisions the invited issuer, then enables the flags.
This is an intake and review workflow; nothing here signs, moves funds, admits a market, or publishes an asset.

## Owner migration order

Prerequisite: `20260818000001_org_tenancy.sql` and the existing org tenancy hardening must already be applied.
Apply the seven earlier agentic migrations in this exact order (skip only migrations already recorded as applied):

1. `20261209211232_agentic_asset_storage.sql`
2. `20261210131632_agentic_tasks_approvals.sql`
3. `20261210142923_agentic_dossier.sql`
4. `20261210145003_agentic_dossier_review_fixes.sql`
5. `20261211133633_agentic_fact_decisions.sql`
6. `20261211140148_agentic_fact_decision_serialization.sql`
7. `20261211160000_agentic_monitor.sql`

Then apply the T46 dependency `20261214203006_agentic_ops_journal.sql`, followed by the new T55 migration
`20261215000001_agentic_hosted_issuer.sql`. Do not replay these non-idempotent migrations blindly.

In an existing authenticated owner psql session, run:

```sql
\i scripts/agentic/verify-hosted-issuer.sql
```

Every result must be `ok = true`. This script runs a read-only transaction, queries only PostgreSQL catalogs,
checks exact function signatures, table existence, RLS and effective role grants, and prints no data or secrets.
All 15 tables are private even from direct service-role reads; only the 11 designated service RPCs are executable
by service_role. Eight helper functions remain non-callable by that role. Anonymous/authenticated clients have
neither table access nor function execution. The script never loads an environment file or opens a connection.

## Enablement and access

Set `AGENTIC_STORE=supabase`, `AGENTIC_UI_ENABLED=true`, `AGENTIC_ONBOARDING_ENABLED=true`, and
`AGENTIC_DOSSIER_ENABLED=true` only after verification. Enable `AGENTIC_CONSOLE_ENABLED=true` for the admin console.
All flags default off; disabled issuer APIs/pages return 404 before session verification or store calls.
Do not configure a local onboarding token for hosted use.

Privy verification supplies user ID, linked wallet addresses and the authoritative admin role. SQL rechecks
`orgs.owner_wallet` or an active `org_members` row with role `issuer`, `owner` or `admin` on every request.
An email-only pending invitation is insufficient: invitation acceptance must bind the verified wallet and activate
the membership through the existing invite workflow. Revoked, unrelated and other-role members get 404.
The admin Privy role follows T48 and grants operators access across orgs; issuer-supplied roles/actors are ignored.
No new reviewer grants or Privy metadata are provisioned by this ticket.

Entry: `/app/agentic/onboarding`. An invitation/start link is
`/app/agentic/onboarding/test-asset?tenantId=<org UUID>`. The dossier URL uses the same scope:
`/app/agentic/dossier/test-asset?tenantId=<org UUID>`.

Private documents are stored as bounded bytea in `agentic_issuer_documents`, not a public storage bucket:
128 KB/document, 20 documents/asset. TXT and PDF are supported. Downloads recheck org membership; responses
are attachments with private/no-store and nosniff headers. Larger files must be split or deferred to a future
object-storage upload implementation; there is no silent local fallback.

The deterministic intake agent extracts explicitly labelled `field: statement` lines, verifies exact quotations
with the existing dossier verifier, and leaves other fields unknown with open questions. General PDF prose may
therefore produce mostly unknown fields. It makes no model or chain calls. A draft stores supplied token identity
as unverified and instrument as unknown. Each dossier upload creates an immutable existing asset-table version
from that document and regenerates questions; earlier documents/versions are retained. Answers are issuer
assertions for operator review, never proof that silently promotes facts. Concurrent changes require reloading.
Operator approval means intake reviewed; the underlying dossier stays draft, with no publication or signing power.

NAV reports and signed issuer packs can be uploaded, downloaded, inspected and reviewed as private intake documents.
Uploading either does not mean NAV signature validation or counsel approval passed. Existing `intakeNav` and
`checkIssuerPack` validation rules remain unchanged. A NAV hook update still requires the separate operator
preparation and human signing workflow; it is not exposed to issuers.

## File reachability inventory

| Path / operation | Hosted behavior | Local review / limitation |
| --- | --- | --- |
| Onboarding page/API, previously `OnboardingStore` → `tmp/agentic-onboarding/cycles.jsonl`, locks and correction replay | `issuerRepository` → org-scoped flow/document tables; dossier → existing asset RPC; audit changes → T46 atomically | Existing token/loopback local mode retained; no hosted file fallback |
| `OnboardingStore.save/read/decide` for operator-built legacy launch packages | Explicit tenant required in hosted mode; T46 events and locks, full-history bounded read; no correction file side effects | Local CLI fixture build still uses files; hosted intake does not execute launch builds |
| Dossier page/API | Verified session and org scope; existing asset-table drafts projected in flow; issuer read only | Existing local reviewer UI retained; local dossier worker/model fixture captures are not imported by hosted entry points |
| `sources.ts` extraction/cache | Hosted uses in-memory TXT/PDF extraction only, never source-cache reads/writes | Offline corpus and source cache remain local evaluation inputs |
| NAV submissions / issuer pack | Private document table and scoped operator intake review | Signature/counsel validation functions remain pure; file CLI arguments/exports are explicit local tools |
| `nav.approvedHistory`, `nav.attachNav`, servicing report journal | Accept hosted journal; servicing selects `AGENTIC_STORE`; full-history bounded reads fail closed on overflow | `prepareNav` still needs execution task capabilities and local human keeper preparation, not exposed through hosted issuer routes |
| Console onboarding: `docs/agentic/console-onboarding.json`, `tmp/agentic-demo/*/report.json`, local package logs, fact queue/corrections | Hosted loader reads issuer repository across orgs for verified admin; no local loader fallback | Legacy fork demos and fixture catalog remain explicitly local; they are not proof of a hosted intake |
| `OpsStore` filesystem operations | Constructor refuses Vercel; hosted routes select repositories/journal first | CLI fixture/fork/task exports remain local-only |
| `scripts/agentic-onboard.ts`, `scripts/agentic-nav.ts`, `onboarding/fixtures.ts`, fork/build artifact reads | Not reachable from hosted issuer or console onboarding | Offline fixtures, local operator imports and EVM execution preparation cannot be represented as live issuer evidence; not auto-imported |

The hosted intake has its own durable projection, so T46's rolling supervisor window cannot hide old issuer
records. Legacy package/NAV journal consumers request full history and fail closed if the T46 5,000-row/8-MB
limit is reached; scoped journal pagination is a future capacity improvement, not a file fallback.

## Required owner live journey (acceptance remains pending)

1. Apply and verify migrations after code deployment; set flags above. Invite a test issuer, accept the invitation,
   and confirm its active issuer membership is bound to the wallet Privy returns.
2. Sign in as that issuer on mintware.finance. Open the scoped test-asset start link; enter test token identity.
3. Upload a small TXT or PDF. For a reproducible quoted fact use
   `claim: Holders have a contractual claim against the named issuer for redemption.`
4. Confirm the draft dossier, private document download, and unresolved questions appear. Answer a question,
   reload, and verify persistence. Upload a NAV report and issuer pack as additional documents if testing those paths.
5. Sign in as a verified admin, open `/app/agentic/console?area=pipeline` and the decisions inbox. Open the issuer
   review link, inspect documents and answers, return it for evidence or approve intake after all questions are answered.
6. With a second org's issuer, attempt the first org's page/API/document link: expect 404. Disable an issuer flag:
   expect 404. Confirm no fund movement, asset publication, or launch occurred.

Record the test org/asset, time and redacted screenshots/results in the acceptance ticket. Do not claim this local
PGlite replay is the mintware.finance journey.

## Local validation record

- `pnpm exec tsc --noEmit`: passed.
- Onboarding, dossier, NAV, console, asset/task repositories and Postgres suites, hosted journal, servicing,
  issuer replay and default-off test: 304 passed / 79 explicitly skipped (34 files; 8 fully skipped).
- Final changed-path run (issuer, hosted console, dossier route, servicing, default-off): 180 passed.
- `node scripts/eval-nav.mjs`: 23 passed.
- `node scripts/eval-onboarding.mjs` and `node scripts/eval-dossier.mjs --fixture`: invoked but explicitly
  skipped because 47 corpus/answer-key inputs are absent. No fixtures were downloaded and no paid model was used.
- PGlite applies org tenancy and all nine agentic migrations. The test uses the production route, repository and
  SQL boundary with a mocked verified Privy session; rejects network/file reads during the journey; checks
  A/B isolation, admin visibility, private download, stale revisions, revoked membership, atomic audit records,
  rendered console pipeline, and the metadata verification script.
- No deployment, migration application, production access, secret file read, push or PR was performed.
