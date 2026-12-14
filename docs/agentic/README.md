# Agentic experiment

Mintware's agent layer reads admitted markets and reviewed documents, prepares bounded actions,
and records decisions for human review. It is **testnet-only, unaudited and internal-audit-only**.
Source code and local demonstrations do not establish deployment or production readiness.

Every `/app/agentic/*` page has a server gate. All agentic flags default OFF. In production,
with flags unset, pages and APIs return 404 before database access. No agentic migrations are
applied by a build or request. The internal audit workflow is manual-only; no scheduler is installed.

Use Node 22, the committed pnpm lockfile, and Foundry for local forks. Install the existing
locked dependencies, then run `pnpm exec vitest run --no-file-parallelism` and
`pnpm build --webpack`. The existing site also requires public Supabase constructor settings for prerendering. An offline
build can use inert placeholders (no agentic flags or real credentials):

```
NODE_OPTIONS=--max-old-space-size=8192 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=build-fixture-only pnpm build --webpack
node scripts/agentic/smoke-default-off.mjs
```

No API key is required for fixture evaluations. For example:
`node scripts/eval-dossier.mjs --fixture`. Never select live-provider mode without separate approval.

Third-party source documents are not distributed. `node scripts/agentic/fetch-sources.mjs`
uses HTTPS GET, verifies pinned hashes and writes only `tmp/agentic-sources/`. Changed pages
are rejected; hashes are never refreshed automatically. Normalized documents and historical
input exports are reconstructed from verified bytes and manifest recipes. Missing captures
explicitly skip document-dependent suites; corrupt captures fail. Dossier, explain, facts and
onboarding evals, document replay demos, and their dependent tests need this cache. Private
evaluation answer keys are also not distributed; those replays need the local development keys.
No held-out data is needed or searched for.

Appraisal reports are accepted only from appraiser public keys listed in committed config; the
default list is empty, so every report is refused. Tests generate ephemeral signing keys at run
time; no private key is committed. Fixture accounts are test-only.

Local review is launched with `node node_modules/tsx/dist/cli.mjs scripts/agentic-local-review.ts`.
It requires local Postgres support and creates its own development session. Its localhost,
process and session checks remain in force. `AGENTIC_UI_ENABLED=true` is a server-only page
switch, not authorization for any API or individual page. API and console flags remain independent.

Fork tests must run serially. Use
`BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com` and
`BASE_RPC_URL=https://base-rpc.publicnode.com`; all test transactions go only to owned Anvil
forks on `127.0.0.1`. Public RPCs are read-only. Never use `--broadcast` for these tests.
Real-Postgres and fork tests require their explicitly documented opt-ins and local runtime support.
