#!/usr/bin/env bash
# Everything CI checks, in order, failing fast. Run it locally before pushing:
#   .ci/scripts/check.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

step() { printf '\n==> %s\n' "$*"; }

step "Install (immutable lockfile)"
yarn install --immutable

step "Leak check"
.ci/scripts/leak-check.sh

step "Protobuf lint"
yarn workspace @clipboard/proto lint

step "Codegen"
yarn codegen

step "Typecheck"
yarn typecheck

step "ESLint"
yarn lint

step "Prettier"
yarn format:check

step "Tests"
yarn test

printf '\nAll checks passed.\n'
