#!/usr/bin/env bash
# Checks packages/proto for breaking changes against main.
# Uses origin/main when available (CI, fresh clones), else a local main.
# Skips with a message when neither has packages/proto yet.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

ref=""
for candidate in origin/main main; do
  if git cat-file -e "${candidate}:packages/proto/buf.yaml" 2>/dev/null; then
    ref="$candidate"
    break
  fi
done

if [ -z "$ref" ]; then
  echo "proto-breaking: main has no packages/proto yet; nothing to compare against. Skipping."
  exit 0
fi

if ! git ls-tree -r --name-only "$ref" -- packages/proto | grep -q '\.proto$'; then
  echo "proto-breaking: ${ref} has no .proto files yet; nothing to compare against. Skipping."
  exit 0
fi

echo "proto-breaking: comparing against ${ref}"
packages/proto/scripts/buf.sh breaking --against "../../.git#branch=${ref},subdir=packages/proto"
