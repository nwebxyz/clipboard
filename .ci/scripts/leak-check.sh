#!/usr/bin/env bash
# Fails when tracked files contain local-only material or internal references
# that must not be published in this (soon open-source) repository.
# This script is the ONLY file allowed to spell out the patterns below.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

status=0

if git ls-files | grep -E '^(docs/superpowers/|\.superpowers/)'; then
  echo "leak-check: local-only planning files are tracked (see above). Remove them from git." >&2
  status=1
fi

pattern='nweb\.app|nweb\.ai|run\.app|terraform'
# Search the index (what would be committed), so files deleted from the
# working tree can't make grep error out and hide a match.
# git grep exits 0 = match, 1 = no match, anything else = error.
set +e
git grep --cached -nIiE "$pattern" -- . ':!.ci/scripts/leak-check.sh' ':!.yarn/'
rc=$?
set -e
if [ "$rc" -eq 0 ]; then
  echo "leak-check: internal references found (see above). Remove them before committing." >&2
  status=1
elif [ "$rc" -ne 1 ]; then
  echo "leak-check: git grep failed (exit $rc)." >&2
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "leak-check: ok"
fi
exit "$status"
