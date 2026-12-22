# shellcheck shell=bash disable=SC2034,SC2016
# Sourced by the *.test.sh files. Fake commands go first on PATH and log every call to $CALLS.
set -uo pipefail

scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/bin"
export TMP CALLS="$TMP/calls" PATH="$TMP/bin:$PATH"
export GITHUB_REPOSITORY=nwebxyz/clipboard GITHUB_OUTPUT="$TMP/output"
export IMAGE=ghcr.io/nwebxyz/clipboard-api
failed=0

# fake <command> <<'BASH' ... BASH: the body runs with the command's arguments, after they are logged.
fake() {
  {
    printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s $*" >>"$CALLS"\n' "$1"
    cat
  } >"$TMP/bin/$1"
  chmod +x "$TMP/bin/$1"
}

# run <command> [args]: sets $code and $out (stdout and stderr).
run() {
  : >"$CALLS"
  : >"$GITHUB_OUTPUT"
  out=$("$@" 2>&1)
  code=$?
}

# check <test name> <condition as bash>
check() {
  if eval "$2"; then
    echo "ok   $1"
  else
    echo "FAIL $1"
    printf '     expected: %s\n     exit code: %s\n     output: %s\n     calls:\n%s\n' "$2" "$code" "$out" "$(sed 's/^/       /' "$CALLS")"
    failed=1
  fi
}

says() { [[ "$out" == *"$1"* ]]; }
called() { grep -qF -- "$1" "$CALLS"; }
output() { [ "$(cat "$GITHUB_OUTPUT")" = "$1" ]; }
