#!/usr/bin/env bash
# 同一提交先标记候选版，验收后再标记正式版。VERSION 保留正式目标版本。
set -euo pipefail
tag="${1:?missing release tag}"
if [[ ! "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+-fork\.[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$ ]]; then
  echo "Invalid fork release tag" >&2
  exit 1
fi
version="${BASH_REMATCH[1]}"
channel=latest
if [[ -n "${BASH_REMATCH[2]:-}" ]]; then channel=testing; fi
if [[ "$(cat VERSION)" != "$version" ]]; then
  echo "Tag and VERSION differ" >&2
  exit 1
fi
awk -v heading="## [$version]" '
  $1 == "##" && found { exit }
  $1 " " $2 == heading { found=1 }
  found { print }
  found && NF && $1 != "##" { body=1 }
  END { if (!body) exit 1 }
' CHANGELOG.md > release-notes.md
printf 'image_tag=%s\nchannel=%s\n' "${tag#v}" "$channel"
