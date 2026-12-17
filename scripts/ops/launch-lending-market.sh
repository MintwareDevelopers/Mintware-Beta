#!/usr/bin/env bash
# Launch the Base Sepolia WBTC/USDC test market that lends its spare dollars on Aave.
#
#   ./scripts/ops/launch-lending-market.sh               check it against the live test network, send nothing
#   ./scripts/ops/launch-lending-market.sh --broadcast   open it for real on the TEST network
#
# --broadcast asks for a typed confirmation, then forge asks for the owner key at a hidden prompt. The key is
# never read from a file or the environment, and never printed. Costs a little test ETH; every token used is free.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
export PATH="$HOME/.foundry/bin:$PATH"
RPC="${LAUNCH_RPC_URL:-https://base-sepolia-rpc.publicnode.com}"
OWNER=0x9c646C48a302f4725450669f1218d3FDb3e933AD
MODE="${1:-}"
case "$MODE" in ''|--broadcast) ;; *) sed -n '2,10p' "$0"; exit 2 ;; esac

run() { forge script contracts-v4/script/LaunchLendingMarket.s.sol:LaunchLendingMarket --rpc-url "$RPC" --sender "$OWNER" "$@"; }

echo "· checking against the live test network (nothing is sent)"
out="$(run 2>&1)" || { echo "$out" | tail -25; echo "✗ the check failed, so nothing was sent"; exit 1; }
echo "$out" | grep -E '^  [a-z_]+ |Estimated (total gas|amount)' || true
echo "$out" | grep -q LAUNCH_OK || { echo "✗ the check did not finish"; exit 1; }
echo "· owner has $(cast balance "$OWNER" --ether --rpc-url "$RPC" 2>/dev/null) test ETH for fees"
[ "$MODE" = --broadcast ] || { echo "✓ ready. Nothing was sent. Addresses above are predictions, not a live market."; exit 0; }

echo; echo "This opens a NEW market on the Base TEST network. Existing markets are not touched."
printf 'Type exactly OPEN TEST MARKET: '; IFS= read -r ok || exit 2
[ "$ok" = 'OPEN TEST MARKET' ] || { echo '✗ not confirmed, nothing sent'; exit 2; }
mkdir -p tmp
log="$(mktemp "$ROOT/tmp/lending-market.XXXXXX")"
run --broadcast --slow --interactives 1 2>&1 | tee "$log"
grep -q 'ONCHAIN EXECUTION COMPLETE' "$log" || { echo "✗ it stopped part way. Don't run it again; keep $log"; exit 1; }
v() { awk -v k="$1" '$1==k {print $2; exit}' "$log"; }
echo; echo "✓ open. Next, check the listing (add --apply to list it):"
echo "MARKET_ENGINE_CODEHASHES_84532=$(v codehash) MARKET_ENGINE_OWNER_84532=$OWNER MARKET_ENGINE_QUOTE_ASSET_84532=0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f node --env-file=.env.local scripts/ops/register-market-engine.mjs --chain 84532 --engine $(v engine) --pool $(v pool_id) --label 'WBTC / USDC'"
