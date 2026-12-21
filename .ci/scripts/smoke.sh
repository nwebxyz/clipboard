#!/usr/bin/env bash
# Smoke tests: real Chromium tabs, as anonymous users, against the real API,
# Redis and storage (e2e/, see e2e/CLAUDE.md). Needs Node, Yarn and Docker.
#
#   .ci/scripts/smoke.sh                         # the happy suite on disk, then on s3
#   .ci/scripts/smoke.sh disk                    # one suite
#   .ci/scripts/smoke.sh disk -- -g "Extend"     # anything after -- goes to Playwright
#
# Builds the API and the web app once, serves the web app, then for each suite
# starts what it needs from e2e/compose.yml and the API with e2e/env/<suite>.env,
# runs the tests and stops it all again. Every suite runs; the script fails if
# any did. Its ports and compose project are its own (e2e/CLAUDE.md), so a
# development stack on the default ports is left alone.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

API_URL=http://localhost:18080
WEB_PORT=15173
WEB_OUT=e2e/.web
LOGS=e2e/.logs

suites=()
playwright_args=()
while (($#)); do
  if [[ $1 == -- ]]; then
    shift
    playwright_args=("$@")
    break
  fi
  suites+=("$1")
  shift
done
((${#suites[@]})) || suites=(disk s3)
for suite in "${suites[@]}"; do
  [[ -f e2e/env/$suite.env ]] || {
    echo "No suite '$suite': e2e/env/$suite.env doesn't exist" >&2
    exit 2
  }
done

step() { printf '\n==> %s\n' "$*"; }
# Its own project, named here: a COMPOSE_PROJECT_NAME in the shell would win
# over the file's `name:`, and `down --remove-orphans` would then remove that
# project's containers. Every profile, so that `down` removes the s3 suite's
# RustFS too; `up` starts only the services it names.
compose() { docker compose -p clipboard-smoke -f e2e/compose.yml --profile s3 "$@"; }

api_pid=
web_pid=

# Starts a command in the background, in a process group of its own, so that
# stopping it also stops what it started (yarn starts vite, for one). Only
# these: the tests stay in the script's group, so Ctrl-C stops the run.
# Sets bg_pid.
start_bg() {
  local log=$1
  shift
  set -m
  "$@" >"$log" 2>&1 &
  bg_pid=$!
  set +m
}

stop() {
  local pid=$1
  [[ -n $pid ]] || return 0
  kill -TERM -- "-$pid" 2>/dev/null || true
  for _ in $(seq 50); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.2
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
}

cleanup() {
  stop "$api_pid"
  stop "$web_pid"
  compose down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Waits until `url` answers at all (any HTTP status), while `pid` still runs.
wait_for() {
  local name=$1 url=$2 pid=$3 log=$4
  for _ in $(seq 120); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "$name stopped while starting. The end of $log:" >&2
      tail -n 40 "$log" >&2
      return 1
    fi
    curl -s -o /dev/null --max-time 2 "$url" && return 0
    sleep 0.5
  done
  echo "$name didn't answer at $url within 60s. The end of $log:" >&2
  tail -n 40 "$log" >&2
  return 1
}

step "Install (immutable lockfile)"
yarn install --immutable

step "Codegen"
yarn codegen

step "Chromium for Playwright"
if [[ ${CI:-} == true ]]; then
  yarn workspace @clipboard/e2e exec playwright install --with-deps chromium
else
  yarn workspace @clipboard/e2e exec playwright install chromium
fi

step "Build the API"
yarn workspace @clipboard/api build

step "Build the web app against $API_URL"
# Values from the environment win over the repo's .env files, so a local .env
# with login on can't change what's tested.
VITE_API_URL=$API_URL VITE_AUTH_PROVIDER=none \
  yarn workspace @clipboard/web exec vite build --outDir "../../$WEB_OUT" --emptyOutDir

rm -rf "$LOGS"
mkdir -p "$LOGS"

step "Serve the web app on http://localhost:$WEB_PORT"
start_bg "$LOGS/web.log" env VITE_API_URL=$API_URL VITE_AUTH_PROVIDER=none \
  yarn workspace @clipboard/web exec vite preview --outDir "../../$WEB_OUT" \
  --port "$WEB_PORT" --strictPort
web_pid=$bg_pid
wait_for "The web app" "http://localhost:$WEB_PORT/" "$web_pid" "$LOGS/web.log"

# One suite's steps. Called from run_suite, where `set -e` doesn't apply (bash
# ignores it in a function whose caller tests the result), so every step that
# can fail ends the suite itself.
suite_steps() {
  local suite=$1
  local env_file=e2e/env/$suite.env
  local services=(redis)
  [[ $suite == s3 ]] && services+=(rustfs)

  step "Suite $suite: services"
  compose up -d --wait "${services[@]}" || return 1
  rm -rf e2e/.data
  mkdir -p e2e/.data
  if [[ $suite == s3 ]]; then
    SMOKE_ENV_FILE=$env_file yarn workspace @clipboard/e2e setup:s3 || return 1
  fi

  step "Suite $suite: the API"
  # Only the suite's file and what Node needs: a variable exported in this
  # shell would otherwise win over the file.
  start_bg "$LOGS/api-$suite.log" env -i PATH="$PATH" HOME="$HOME" \
    node --env-file="$env_file" services/api/dist/main.js
  api_pid=$bg_pid
  wait_for "The API" "$API_URL/" "$api_pid" "$LOGS/api-$suite.log" || return 1

  step "Suite $suite: tests"
  local status=0
  SMOKE_ENV_FILE=$env_file PLAYWRIGHT_HTML_OUTPUT_DIR="playwright-report/$suite" \
    yarn workspace @clipboard/e2e smoke --output "test-results/$suite" \
    ${playwright_args[@]+"${playwright_args[@]}"} || status=$?
  # Ctrl-C or a stop reaches Playwright too, which exits 130 or 143: stop the
  # whole run there, not just this suite. (A shell trap alone isn't enough:
  # bash skips it when the child it waited for handled the signal itself.)
  if ((status == 130 || status == 143)); then
    exit "$status"
  fi
  return "$status"
}

# Runs a suite, then stops its API and removes its services however it ended,
# so the next suite starts clean.
run_suite() {
  local status=0
  suite_steps "$1" || status=$?
  stop "$api_pid"
  api_pid=
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  return "$status"
}

failed=()
for suite in "${suites[@]}"; do
  run_suite "$suite" || failed+=("$suite")
done

if ((${#failed[@]})); then
  printf '\nSmoke tests failed: %s (reports in e2e/playwright-report, logs in %s)\n' \
    "${failed[*]}" "$LOGS" >&2
  exit 1
fi
printf '\nSmoke tests passed: %s\n' "${suites[*]}"
