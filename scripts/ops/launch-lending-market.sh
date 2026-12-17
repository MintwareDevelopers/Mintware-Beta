#!/usr/bin/env bash
# Signed by a Privy server wallet; no private key is typed. See launch-lending-market.mjs.
#   PRIVY_ENV_FILE=<path> ./scripts/ops/launch-lending-market.sh [--broadcast]
set -euo pipefail
cd "$(dirname "$0")/../.."
exec node "--env-file=${PRIVY_ENV_FILE:?set PRIVY_ENV_FILE to the env file with the Privy settings}" scripts/ops/launch-lending-market.mjs "$@"
