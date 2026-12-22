#!/usr/bin/env bash
# Everything CI checks, in order, failing fast. Run it locally before pushing:
#   .ci/scripts/check.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

step() { printf '\n==> %s\n' "$*"; }

step "Install (immutable lockfile)"
yarn install --immutable

step "Script tests"
.ci/scripts/deploy-dev.test.sh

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

step "Integration tests (Redis, PostgreSQL and MongoDB from docker-compose; needs Docker)"
docker compose up -d --wait redis postgres mongo
yarn test:integration

printf '\nAll checks passed.\n'
