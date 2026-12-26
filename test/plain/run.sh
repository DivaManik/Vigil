#!/usr/bin/env bash
# Usage (WSL, from anywhere): bash test/plain/run.sh [forge test args]
# Needs the root `npm install` (for forge-std). Fork tests run only with VIGIL_FORK=1.
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/wsl-env.sh
export PATH="$HOME/.foundry/bin:$PATH"
FOUNDRY_CONFIG="$PWD/test/plain/foundry.toml" forge test --root "$PWD" "$@"
