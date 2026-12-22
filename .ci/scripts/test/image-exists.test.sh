#!/usr/bin/env bash
source "$(dirname "$0")/testing.sh"

fake docker <<'BASH'
[ -e "$TMP/image" ] || { echo "ERROR: $4: not found" >&2; exit 1; }
BASH

touch "$TMP/image"
run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check image_is_there '[ $code = 0 ] && output exists=true && called "$IMAGE:sha-aaaa"'

rm "$TMP/image"
run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check image_is_missing '[ $code = 0 ] && output exists=false'

exit "$failed"
