#!/usr/bin/env bash
# Never source env files or trace commands containing credentials.
set +x
set -euo pipefail
confirm_test_wrapper_broadcast() {
  [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Export DEPLOYER_PRIVATE_KEY for broadcast' >&2; return 2; }
  local confirmation
  echo 'Type exactly: BROADCAST BASE SEPOLIA WRAPPER'
  IFS= read -r confirmation || return 2
  [ "$confirmation" = 'BROADCAST BASE SEPOLIA WRAPPER' ] || { echo 'Confirmation mismatch; no broadcast' >&2; return 2; }
}
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
export TEST_WRAPPER_BROADCAST=false
[ "$#" -le 1 ] || { echo 'Unexpected arguments' >&2; exit 2; }
mode="${1:-}"
case "$mode" in ''|--fork|--broadcast) ;; *) echo 'Usage: deploy-test-wrapper.sh [--fork|--broadcast]' >&2; exit 2;; esac
RPC="${BASE_SEPOLIA_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
# Isolated root prevents Foundry automatically loading a workspace .env file.
WORK="$(mktemp -d /tmp/mw-test-wrapper.XXXXXX)"
cleanup() {
  if [ -d "$WORK/broadcast" ]; then
    mkdir -p "$ROOT/tmp"
    receipts="$(mktemp -d "$ROOT/tmp/test-wrapper-receipts.XXXXXX")"
    cp -R "$WORK/broadcast" "$receipts/"
    echo "Receipts (check dry-run vs broadcast): $receipts"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT
cp "$ROOT/foundry.toml" "$WORK/foundry.toml"
ln -s "$ROOT/contracts-v4" "$WORK/contracts-v4"
cd "$WORK"
if [ "$mode" = '--fork' ]; then
  unset DEPLOYER_PRIVATE_KEY
  export BASE_SEPOLIA_RPC_URL="$RPC"
  bash -c 'forge test --root "$1" --match-path "**/DeployTestRwaWrapper.t.sol" -vv' _ "$WORK"
  exit
fi
# Forge alone cannot broadcast without --broadcast; signing key is not read in simulation.
bash -c 'forge script contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol:DeployTestRwaWrapper --root "$1" --rpc-url "$2"' _ "$WORK" "$RPC"
if [ "$mode" = '--broadcast' ]; then
  confirm_test_wrapper_broadcast
  export TEST_WRAPPER_BROADCAST=true
  bash -c 'forge script contracts-v4/script/agentic/DeployTestRwaWrapper.s.sol:DeployTestRwaWrapper --root "$1" --rpc-url "$2" --broadcast --slow' _ "$WORK" "$RPC"
fi
echo 'Claude follow-up: fill config/deployments.json MintwareTestRwaWrapper from REAL receipts; follow T57 live journey in .claude/rules/agentic.md.'
