# Usage (WSL, from the repo root): source scripts/wsl-env.sh
# Node 22 from nvm; every cache and temp file stays on the drive that holds the repo.
. "$HOME/.nvm/nvm.sh"
nvm use --silent
export npm_config_cache="$PWD/.cache/npm"
export XDG_CACHE_HOME="$PWD/.cache/xdg"
export TMPDIR="$PWD/.cache/tmp"
mkdir -p "$npm_config_cache" "$XDG_CACHE_HOME" "$TMPDIR"
