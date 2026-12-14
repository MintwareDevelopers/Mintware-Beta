#!/usr/bin/env bash
# No env files, no implicit broadcast. --fork replays simulation transactions locally.
set -euo pipefail
confirm_new_market_broadcast() {
  [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Export DEPLOYER_PRIVATE_KEY for an explicit broadcast' >&2; return 2; }
  local confirmation
  echo 'Base Sepolia: initialize a NEW pool; seed owner-funded depth; deploy module/mark/engine/adapters; activate; withdraw only owner shares and redeposit.'
  echo 'Old engine stays exit-available. Registry/admission changes are manual follow-ups.'
  echo 'Type exactly: BROADCAST BASE SEPOLIA'
  IFS= read -r confirmation || return 2
  [ "$confirmation" = 'BROADCAST BASE SEPOLIA' ] || { echo 'Confirmation mismatch; no broadcast' >&2; return 2; }
}
# Guard can be tested without invoking the script's --broadcast mode.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
export NEW_MARKET_BROADCAST=false
mode="${1:-}"
[ "$#" -le 1 ] || { echo 'Unexpected arguments' >&2; exit 2; }
case "$mode" in
  '') ;;
  --fork)
    cd "$ROOT"
    export BASE_SEPOLIA_RPC_URL="${BASE_SEPOLIA_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
    unset DEPLOYER_PRIVATE_KEY ANTHROPIC_API_KEY
    exec pnpm exec vitest run lib/agentic/ops/new-pool-fork.test.ts --maxWorkers=1 --no-file-parallelism
    ;;
  --broadcast) [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Export DEPLOYER_PRIVATE_KEY for an explicit broadcast' >&2; exit 2; } ;;
  *) echo 'Usage: new-live-price-market.sh [--fork|--broadcast]' >&2; exit 2 ;;
esac
RPC="${BASE_SEPOLIA_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
PROPOSAL_ROOT="$(mktemp -d /tmp/mw-new-pool.XXXXXX)"
cleanup_new_market() {
  if [ "$mode" = '--broadcast' ] && [ -d "$PROPOSAL_ROOT/broadcast" ]; then
    local receipts
    receipts="$(mktemp -d "$ROOT/tmp/new-pool-receipts.XXXXXX")"
    cp -R "$PROPOSAL_ROOT/broadcast" "$receipts/"
    echo "Preserved simulation/broadcast receipts: $receipts"
  fi
  rm -rf "$PROPOSAL_ROOT"
}
[ "$mode" != '--broadcast' ] || mkdir -p "$ROOT/tmp"
trap cleanup_new_market EXIT
cp "$ROOT/foundry.toml" "$PROPOSAL_ROOT/foundry.toml"
ln -s "$ROOT/contracts-v4" "$PROPOSAL_ROOT/contracts-v4"
cd "$PROPOSAL_ROOT"
echo 'Dry-run preflight: feed identity/age, uninitialized pool, exact seed requirements and owner balances, full exit and migration.'
# Always simulate first; failure (including insufficient balances) prevents public sends.
forge script contracts-v4/script/agentic/NewLivePriceMarket.s.sol:NewLivePriceMarket --root "$PROPOSAL_ROOT" --rpc-url "$RPC"
if [ -n "${NEW_MARKET_ARTIFACT_DIR:-}" ]; then
  mkdir -p "$NEW_MARKET_ARTIFACT_DIR"
  cp -R "$PROPOSAL_ROOT/broadcast" "$NEW_MARKET_ARTIFACT_DIR/"
fi
if [ "$mode" = '--broadcast' ]; then
  echo 'Review the concrete preflight above before authorizing its on-chain execution.'
  confirm_new_market_broadcast
  export NEW_MARKET_BROADCAST=true
  forge script contracts-v4/script/agentic/NewLivePriceMarket.s.sol:NewLivePriceMarket --root "$PROPOSAL_ROOT" --rpc-url "$RPC" --broadcast --slow
fi
cat <<'FOLLOWUPS'
Manual follow-ups AFTER a real broadcast, using actual receipts (never simulation addresses):
- config/deployments.json: engine, live mark, lifecycle module, two adapters, pool key/id, seed custodian and runtime hashes.
- node scripts/ops/register-market-engine.mjs --chain 84532 --engine "$NEW" --pool "$POOL_ID" --label 'WETH / USDC' --apply --replace
- Mark old engine superseded, keep its withdrawal resolution and other holders' shares.
- Commit actual evidence with lib/agentic/admissions.ts, chains.ts trust/pool binding and config/agentic/ops-policy.json.
Rollback: guardian pauses NEW; owner withdraws in kind; OLD remains exit-available. Seed owner can remove its counterparty position.
FOLLOWUPS
