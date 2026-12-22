#!/usr/bin/env bash
source "$(dirname "$0")/testing.sh"

# $TMP/error is the registry's answer; without it the image is there.
fake docker <<'BASH'
[ ! -e "$TMP/error" ] || { cat "$TMP/error" >&2; exit 1; }
BASH

run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check image_is_there '[ $code = 0 ] && output exists=true && called "$IMAGE:sha-aaaa"'

echo "ERROR: $IMAGE:sha-aaaa: not found" >"$TMP/error"
run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check image_is_missing '[ $code = 0 ] && output exists=false'

echo "ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 403 Forbidden" >"$TMP/error"
run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check nothing_was_ever_pushed '[ $code = 0 ] && output exists=false'

echo "ERROR: unexpected status from HEAD request to https://ghcr.io/v2/: 503 Service Unavailable" >"$TMP/error"
run "$scripts/image-exists.sh" "$IMAGE:sha-aaaa"
check stops_when_it_cannot_tell '[ $code = 1 ] && output "" && says "503"'

exit "$failed"
