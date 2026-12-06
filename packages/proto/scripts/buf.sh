#!/usr/bin/env bash
# Runs a buf command for this package, or skips cleanly while the package has
# no .proto files yet (buf fails on an empty module).
#   scripts/buf.sh lint | generate | breaking --against <input>
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "$(find . -name '*.proto' -not -path './node_modules/*' -print -quit)" ]; then
  echo "@clipboard/proto: no .proto files yet; skipping 'buf $1'."
  exit 0
fi

exec yarn buf "$@"
