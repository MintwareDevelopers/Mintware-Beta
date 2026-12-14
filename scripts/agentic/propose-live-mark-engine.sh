#!/usr/bin/env bash
# No env files are sourced. A key in the environment never implies broadcast.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
export LIVE_MARK_BROADCAST=false
args=()
case "${1:-}" in
  '') [ "$#" -eq 0 ] || exit 2 ;;
  --broadcast)
    [ "$#" -eq 1 ] || { echo 'Unexpected arguments' >&2; exit 2; }
    [ -n "${DEPLOYER_PRIVATE_KEY:-}" ] || { echo 'Explicit broadcast requires your exported DEPLOYER_PRIVATE_KEY' >&2; exit 2; }
    export LIVE_MARK_BROADCAST=true
    args+=(--broadcast)
    ;;
  *) echo 'Usage: propose-live-mark-engine.sh [--broadcast]' >&2; exit 2 ;;
esac
RPC="${BASE_SEPOLIA_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
cd "$ROOT"
cat <<'PLAN'
T15.1: proposal only; default forge simulation, no activation, migration or registry writes.
Config: Base Sepolia pool 0x033f9c6a29740ff07044ab5e63e2dff909793801a0b1e51496d9963765052937
USDC/WETH; fee 2500; spacing 50; read owner/guardian/range/module/recenter limits from current engine.
maxMarkAge=90000 (max heartbeat 86400 + 3600); deviation=500 bps; position cap=8000 bps;
principal cap=100000000000; minimum initial contribution=1000000; idle custody adapters.
Deploy ETH/USD ÷ USDC/USD ChainlinkUsdRatioMarketMark, engine, two bound adapters; configure guardian.
Expected retained range 197450..199850, edge=600, max move=1200, cooldown=3600.
STOP if Activation simulation reports BLOCKED: a live mark does not move the pool or repair its range.
After owner review of the actual broadcast addresses (simulation addresses are not deployments):
1. Verify code/config/feed rounds, then cast send "$NEW" 'activate()' using the owner wallet.
2. Read OLD=0xC8D6D490Da6Fa4451311464d154A32D876a3679B balanceOf(owner), totalSupply.
   Simulate withdraw(shares,owner,0,0) from owner; derive reviewed minimum receipts (e.g. 99%).
   cast send "$OLD" 'withdraw(uint256,address,uint256,uint256)' "$SHARES" "$OWNER" "$MIN0" "$MIN1"
   Measure owner token balance deltas A0/A1; approve NEW for exactly A0/A1; then:
   cast send "$NEW" 'deposit(uint256,uint256,uint256)' "$A0" "$A1" "$REVIEWED_MIN_SHARES"
   Verify burned shares and actual balances; partial exits require review, never a blind retry.
   Only the owner's shares move; all other holders retain the old exit path.
3. Record actual addresses/adapters/codehash in config/deployments.json; review admissions,
   chains.ts trust and pool binding, and ops-policy.json for the NEW engine.
4. Export MARKET_ENGINE_CODEHASHES_84532, MARKET_ENGINE_OWNER_84532,
   MARKET_ENGINE_QUOTE_ASSET_84532 from verified deployment evidence, then dry-run:
   node scripts/ops/register-market-engine.mjs --chain 84532 --engine "$NEW" --pool 0x033f9c6a29740ff07044ab5e63e2dff909793801a0b1e51496d9963765052937 --label 'WETH / USDC'
   Owner-reviewed registry replacement later adds --apply --replace; keep old generation exit-resolvable.
PLAN
# Foundry automatically reads project .env files. Run in an isolated project root
# containing only the public compiler config and a contracts symlink.
PROPOSAL_ROOT="$(mktemp -d /tmp/mw-live-mark.XXXXXX)"
trap 'rm -rf "$PROPOSAL_ROOT"' EXIT
cp "$ROOT/foundry.toml" "$PROPOSAL_ROOT/foundry.toml"
ln -s "$ROOT/contracts-v4" "$PROPOSAL_ROOT/contracts-v4"
cd "$PROPOSAL_ROOT"
forge script contracts-v4/test/fork/AgenticLiveMarkProposal.s.sol:AgenticLiveMarkProposal --root "$PROPOSAL_ROOT" --rpc-url "$RPC" ${args[@]+"${args[@]}"}
