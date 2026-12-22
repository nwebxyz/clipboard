#!/usr/bin/env bash
# Says if an image is in the registry, as exists=true|false in $GITHUB_OUTPUT.
#   image-exists.sh <image>
# Any error counts as missing: before the first push, the registry answers "forbidden" and not "not found".
set -euo pipefail

if docker buildx imagetools inspect "${1:?usage: image-exists.sh <image>}" >/dev/null 2>&1; then
  echo "exists=true" >>"$GITHUB_OUTPUT"
else
  echo "exists=false" >>"$GITHUB_OUTPUT"
fi
