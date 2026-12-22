#!/usr/bin/env bash
# Tests of the scripts that publish images and releases. No network, no accounts, no Docker.
set -uo pipefail
cd "$(dirname "$0")" || exit 1

status=0
for test in *.test.sh; do
  echo "== $test"
  bash "$test" || status=1
done
exit "$status"
