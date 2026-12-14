#!/usr/bin/env bash
# Local EVM only. No fork RPC or broadcast, no environment-file sourcing.
set -euo pipefail
cd "$(dirname "$0")/../../.."
[[ $# == 0 ]] || { echo 'No arguments accepted'; exit 2; }
forge_bin="${HOME}/.foundry/bin/forge"
mkdir -p docs/agentic/audit/evidence
"$forge_bin" --version > docs/agentic/audit/evidence/forge-version.txt
"$forge_bin" test --threads 1 --match-path 'contracts-v4/test/{market-engine,rwa,payments,invariant/adapters}/*.t.sol' --json > docs/agentic/audit/evidence/forge-contracts.json
"$forge_bin" test --threads 1 --match-path 'contracts-v4/test/MultiVenue*.t.sol' --json > docs/agentic/audit/evidence/forge-multivenue.json
"$forge_bin" test --threads 1 --match-path 'contracts-v4/test/MintwareMultiVenueYieldAdapter.t.sol' --json > docs/agentic/audit/evidence/forge-router.json
node scripts/agentic/check-engine-sizes.mjs > docs/agentic/audit/evidence/sizes.txt

python3 scripts/agentic/audit32/compact-forge.py docs/agentic/audit/evidence/forge-contracts.json docs/agentic/audit/evidence/forge-multivenue.json docs/agentic/audit/evidence/forge-router.json
