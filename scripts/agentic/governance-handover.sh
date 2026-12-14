#!/usr/bin/env bash
set -euo pipefail
# Sourceable T15.2-style guard; even successful confirmation never enables public sends.
confirm_governance_broadcast() {
  [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Export DEPLOYER_PRIVATE_KEY for an explicit broadcast' >&2; return 2; }
  local confirmation
  echo 'Type exactly: BROADCAST BASE SEPOLIA'
  IFS= read -r confirmation || return 2
  [ "$confirmation" = 'BROADCAST BASE SEPOLIA' ] || { echo 'Confirmation mismatch; no broadcast' >&2; return 2; }
  echo 'Public broadcasts disabled by T29; use the local fork rehearsal.' >&2
  return 2
}
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
[ "$#" -le 1 ] || { echo 'Unexpected arguments' >&2; exit 2; }
cd "$ROOT"
case "${1:-}" in
  --broadcast) confirm_governance_broadcast; exit 2 ;;
  --fork)
    unset DEPLOYER_PRIVATE_KEY ANTHROPIC_API_KEY
    # Includes current-policy propose -> Safe accept, with owner/pendingOwner checks.
    export AGENTIC_GOVERNANCE_FORK=true
    export BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com
    export BASE_RPC_URL=https://base-rpc.publicnode.com
    exec node node_modules/vitest/vitest.mjs run tests/agentic/governance-fork.test.ts --no-file-parallelism --maxWorkers=1 --reporter=verbose ;;
  '') ;;
  *) echo 'Usage: governance-handover.sh [--fork|--broadcast]' >&2; exit 2 ;;
esac
unset DEPLOYER_PRIVATE_KEY ANTHROPIC_API_KEY
# Forge simulation only, in an isolated root so Forge cannot auto-load a worktree .env.
PROPOSAL_ROOT="$(mktemp -d /tmp/mw-governance.XXXXXX)"
trap 'rm -rf "$PROPOSAL_ROOT"' EXIT
cp "$ROOT/foundry.toml" "$PROPOSAL_ROOT/foundry.toml"
ln -s "$ROOT/contracts-v4" "$PROPOSAL_ROOT/contracts-v4"
cd "$PROPOSAL_ROOT"
forge script contracts-v4/script/agentic/GovernanceHandover.s.sol:GovernanceHandover --root "$PROPOSAL_ROOT" --rpc-url "${BASE_SEPOLIA_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
