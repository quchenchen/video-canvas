#!/usr/bin/env bash
# 独立运行，避免改动工作树里的版本与发布说明。
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/fork-release.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
echo 0.8.5-fork.1 > VERSION
printf '## [0.8.5-fork.10]\nother\n## [0.8.5-fork.1] - 2026-12-20\nnotes\n## [0.8.5]\nold\n' > CHANGELOG.md
bash "$script" v0.8.5-fork.1-rc.1 > rc
grep -Fxq 'image_tag=0.8.5-fork.1-rc.1' rc
grep -Fxq 'channel=testing' rc
grep -Fxq 'notes' release-notes.md
! grep -Eq 'other|old' release-notes.md || exit 1
bash "$script" v0.8.5-fork.1 > stable
grep -Fxq 'channel=latest' stable
for bad in v0.8.5 v0.8.5-fork.2 v0.8.5-fork.1junk v0.8.5-fork.1-rc.0; do
  if bash "$script" "$bad" 2>/dev/null; then exit 1; fi
done
echo '## [0.8.5-fork.10]' > CHANGELOG.md
if bash "$script" v0.8.5-fork.1 2>/dev/null; then exit 1; fi
