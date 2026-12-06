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
if git ls-files -z | grep -zv '^\.ci/scripts/leak-check\.sh$' | grep -zv '^\.yarn/' |
  xargs -0 grep -nIiE "$pattern" --; then
  echo "leak-check: internal references found (see above). Remove them before committing." >&2
  status=1
fi

if [ "$status" -eq 0 ]; then
  echo "leak-check: ok"
fi
exit "$status"
