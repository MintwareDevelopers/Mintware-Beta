#!/usr/bin/env bash
# Runs the December 2026 self-audit: one Codex pass per area, one after another.
# Usage: bash docs/developers/audits/2026-12-self-audit/run.sh [area ...]
set -u
mkdir -p "$(dirname "$0")/logs"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
OUT="$ROOT/docs/developers/audits/2026-12-self-audit"
export PATH="$HOME/.foundry/bin:$PATH"

scope() {
  case "$1" in
    contracts-engine) echo "contracts-v4/src/vaults/** (MarketEngine core, lifecycle module, policy, owned-pool engine, yield adapters, marks) and contracts-v4/src/lib/** shared math/settlement libraries, plus their off-chain callers in lib/marketEngine and lib/earn." ;;
    contracts-rwa-payments) echo "contracts-v4/src/rwa/** (RWA wrapper, appraisal hook), contracts-v4/src/payments/** (payment gateway, yield vault), and the weighted distributor contract, plus their off-chain callers in lib/rwa and lib/rewards/vault." ;;
    offchain-money) echo "Every off-chain path that moves or accounts for value: lib/gateway, lib/cards, lib/org, lib/treasury, lib/x402, lib/vaults, lib/rewards, lib/pools, lib/web3, and the cron routes under app/api/(rewards)/cron. Focus on transaction/database atomicity, idempotency, signer seats, and fail-closed defaults." ;;
    api-auth) echo "All HTTP routes under app/api/** and their auth: lib/web2/routeHandler.ts, lib/auth/**, lib/security/**, proxy.ts, signed-message builders in lib/web3. Check every route's auth mode, input validation, rate limits and error leakage." ;;
    agentic) echo "The agentic system: lib/agentic/**, app/api/agentic/**, scripts/agentic/**, and .github/workflows/agentic-*.yml. Focus on authorization, approvals, leases, prompt-injection surfaces, and anything that could reach signing or execution." ;;
    database) echo "supabase/migrations/** and docs/schema.sql: RLS on every table, grants, views (security_invoker), SECURITY DEFINER functions, search_path, and how app code calls them (.from()/.rpc())." ;;
    services) echo "The Rust services in services/edge-auth and services/relayer: auth, signing, holds, idempotency, error handling, panics, and config fail-closed behaviour. Run cargo test and cargo clippy -- -D warnings in each." ;;
    platform) echo "Platform-wide: next.config.* (CSP, headers), client components that request wallet signatures, Privy/wagmi setup, package.json dependencies (from the lockfile; no network), CI workflows under .github/, vercel.json, and committed secrets anywhere in the tree or git history (report path/commit only, never values)." ;;
    claims) echo "Truthfulness: compare config/deployments.json, .claude/STATE.md, docs/, and public page copy under app/ (marketing, /legal, /risk-disclosures, /audit, /proof) against what the code actually does. Flag any claim of safety, yield, custody, audit status or liveness the code or records do not support." ;;
    *) echo "unknown area" ; return 1 ;;
  esac
}
ORDER=(contracts-engine contracts-rwa-payments offchain-money api-auth agentic database services platform claims)
if [ $# -gt 0 ]; then AREAS=("$@"); else AREAS=("${ORDER[@]}"); fi

for area in "${AREAS[@]}"; do
  if [ -s "$OUT/$area.findings.json" ]; then echo "skip $area (done)"; continue; fi
  echo "=== $area started $(date -u +%FT%TZ)"
  codex exec \
    -C "$ROOT" \
    -s workspace-write \
    -c approval_policy='"never"' \
    -c model_reasoning_effort='"high"' \
    -o "$OUT/$area.summary.txt" \
    "Read docs/developers/audits/2026-12-self-audit/BRIEF.md and follow it exactly.
AREA SLUG: $area
AREA SCOPE: $(scope "$area")" \
    > "$OUT/logs/$area.log" 2>&1
  rc=$?
  echo "=== $area finished $(date -u +%FT%TZ) exit=$rc"
done
echo "ALL DONE"
