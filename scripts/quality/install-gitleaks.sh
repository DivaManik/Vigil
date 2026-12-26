#!/usr/bin/env bash
# Downloads the pinned gitleaks release for Linux x64 into .cache/tools/gitleaks and checks its hash.
# Run from the repository root.
set -euo pipefail
version=8.30.1
sha256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
dir=.cache/tools/gitleaks
archive="gitleaks_${version}_linux_x64.tar.gz"
mkdir -p "$dir"
curl -sSfL -o "$dir/$archive" "https://github.com/gitleaks/gitleaks/releases/download/v${version}/$archive"
echo "$sha256  $dir/$archive" | sha256sum -c -
tar -xzf "$dir/$archive" -C "$dir" gitleaks
"$dir/gitleaks" version
