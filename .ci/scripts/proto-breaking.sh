#!/usr/bin/env bash
# Checks packages/proto for breaking changes against main.
# Uses origin/main when available (CI, fresh clones), else a local main.
# Skips with a message when neither has packages/proto yet.
# PROTO_BREAKING_ALLOWED=true still lists breaking changes but doesn't fail: CI sets it from the PR label
# proto-breaking-allowed, only for breaking changes before the first release.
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

# grep -c reads the whole listing (grep -q could exit early, and under pipefail
# git's SIGPIPE would then look like "no .proto files" and skip silently).
proto_count=$(git ls-tree -r --name-only "$ref" -- packages/proto | grep -c '\.proto$' || true)
if [ "$proto_count" -eq 0 ]; then
  echo "proto-breaking: ${ref} has no .proto files yet; nothing to compare against. Skipping."
  exit 0
fi

echo "proto-breaking: comparing against ${ref}"
if [ "${PROTO_BREAKING_ALLOWED:-}" = "true" ]; then
  # Still list what breaks, so reviewers see exactly what the label lets through.
  packages/proto/scripts/buf.sh breaking --against "../../.git#branch=${ref},subdir=packages/proto" || true
  echo "proto-breaking: breaking changes allowed for this PR (label proto-breaking-allowed). Not failing."
  exit 0
fi
packages/proto/scripts/buf.sh breaking --against "../../.git#branch=${ref},subdir=packages/proto"
