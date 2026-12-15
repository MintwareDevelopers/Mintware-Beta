#!/usr/bin/env bash
set +x
set -euo pipefail
confirm_wrapped_market_broadcast() {
  local confirmation
  echo 'Type exactly: BROADCAST BASE SEPOLIA WRAPPED MARKET'
  IFS= read -r confirmation || return 2
  [ "$confirmation" = 'BROADCAST BASE SEPOLIA WRAPPED MARKET' ] || { echo 'Confirmation mismatch; no broadcast' >&2; return 2; }
}
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
[ "$#" -le 1 ] || exit 2
mode="${1:-}"
case "$mode" in ''|--fork|--broadcast) ;; *) echo 'Usage: deploy-wrapped-market.sh [--fork|--broadcast]' >&2; exit 2;; esac
export WRAPPED_MARKET_BROADCAST=false
if [ "$mode" = '--fork' ]; then
  # The test deploys a fresh T57 wrapper. No pending-record/address override is accepted.
  cd "$ROOT"
  exec pnpm exec vitest run lib/agentic/wrapped-market-fork.test.ts --maxWorkers=1 --no-file-parallelism
fi
export WRAPPED_MARKET_WRAPPER="$(node - "$ROOT/config/deployments.json" <<'JS'
const fs = require('node:fs');
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).testnet['base-sepolia'].MintwareTestRwaWrapper;
if (d.status !== 'testnet' || d.chainId !== 84532 || !/^0x[0-9a-fA-F]{40}$/.test(d.address ?? '') || /^0x0{40}$/.test(d.address)) {
  console.error('T57 pending-broadcast or invalid: deploy/record wrapper first; --fork rehearses with a fresh local wrapper.'); process.exit(2);
}
console.log(d.address);
JS
)"
export WRAPPED_MARKET_OWNER=0x9c646C48a302f4725450669f1218d3FDb3e933AD
RPC="${BASE_SEPOLIA_RPC_URL:-http://127.0.0.1:8545}"
WORK="$(mktemp -d /tmp/mw-wrapped-market.XXXXXX)"
cleanup() {
  if [ -d "$WORK/broadcast" ]; then
    mkdir -p "$ROOT/tmp"
    local receipts
    receipts="$(mktemp -d "$ROOT/tmp/wrapped-market-receipts.XXXXXX")"
    cp -R "$WORK/broadcast" "$receipts/"
    echo "Receipts (distinguish simulation from sends): $receipts"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT
cp "$ROOT/foundry.toml" "$WORK/foundry.toml"
ln -s "$ROOT/contracts-v4" "$WORK/contracts-v4"
cd "$WORK"
chain="$(cast chain-id --rpc-url "$RPC")"
case "$chain" in 84532|31337) ;; *) echo 'Only chains 84532/31337 allowed' >&2; exit 2;; esac
bash -c 'forge script contracts-v4/script/agentic/DeployWrappedMarket.s.sol:DeployWrappedMarket --root "$1" --rpc-url "$2"' _ "$WORK" "$RPC"
if [ "$mode" = '--broadcast' ]; then
  [ "$chain" = 84532 ] || { echo 'Public mode requires Base Sepolia' >&2; exit 2; }
  [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Export owner signing key for explicit broadcast' >&2; exit 2; }
  confirm_wrapped_market_broadcast
  export WRAPPED_MARKET_BROADCAST=true
  bash -c 'forge script contracts-v4/script/agentic/DeployWrappedMarket.s.sol:DeployWrappedMarket --root "$1" --rpc-url "$2" --broadcast --slow' _ "$WORK" "$RPC"
fi
