#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
case "${1:-all}" in
  forge) "${FORGE_BIN:-$HOME/.foundry/bin/forge}" test --match-path 'contracts-v4/test/audit32/PolicyInvariant.t.sol' --threads 1 ;;
  echidna) echidna contracts-v4/test/audit32/PolicyHarness.sol --contract PolicyHarness --config scripts/agentic/audit32/echidna.yaml --format text ;;
  medusa)
    # Medusa resolves compilation paths relative to its configuration file.
    config=$(mktemp "$PWD/.t32-medusa.XXXXXX")
    trap 'rm -f "$config"' EXIT
    cp scripts/agentic/audit32/medusa.json "$config"
    medusa fuzz --config "$config"
    ;;
  all) "$0" forge; "$0" echidna; "$0" medusa ;;
  *) echo 'usage: fuzz.sh [all|forge|echidna|medusa]' >&2; exit 2 ;;
esac
