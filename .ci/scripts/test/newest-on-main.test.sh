#!/usr/bin/env bash
source "$(dirname "$0")/testing.sh"

fake gh <<'BASH'
[ -e "$TMP/main" ] || { echo "gh: HTTP 502" >&2; exit 1; }
cat "$TMP/main"
BASH
export GITHUB_SHA=aaaa

echo aaaa >"$TMP/main"
run "$scripts/newest-on-main.sh"
check newest_commit '[ $code = 0 ] && output newest=true && called "repos/nwebxyz/clipboard/commits/main"'

echo bbbb >"$TMP/main"
run "$scripts/newest-on-main.sh"
check main_moved_on '[ $code = 0 ] && output newest=false && says bbbb'

rm "$TMP/main"
run "$scripts/newest-on-main.sh"
check github_error '[ $code = 1 ] && output "" && says "HTTP 502"'

exit "$failed"
