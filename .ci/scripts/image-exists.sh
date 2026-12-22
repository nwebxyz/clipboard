#!/usr/bin/env bash
# Says if an image is in the registry, as exists=true|false in $GITHUB_OUTPUT.
#   image-exists.sh <image>
# Stops on any other answer of the registry: image.yml would build again and replace an image that is there.
set -euo pipefail

if answer=$(docker buildx imagetools inspect "${1:?usage: image-exists.sh <image>}" 2>&1); then
  echo "exists=true" >>"$GITHUB_OUTPUT"
  exit 0
fi

case "$answer" in
  # Before the first push of all, the registry answers "forbidden".
  *"not found"* | *"403 Forbidden"*) echo "exists=false" >>"$GITHUB_OUTPUT" ;;
  *)
    echo "image-exists: can't tell if $1 exists: $answer" >&2
    exit 1
    ;;
esac
