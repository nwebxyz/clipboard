#!/usr/bin/env bash
# Tests deploy-dev.sh with a fake gcloud. Its log is public, so what it doesn't print matters as much as what it does.
# shellcheck disable=SC2016,SC2329 # check evaluates its condition itself
set -uo pipefail
cd "$(dirname "$0")" || exit 1

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
export PATH="$tmp/bin:$PATH" CALLS="$tmp/calls"
export GCP_DEPLOY_PROJECT=example-dev GCP_DEPLOY_REGION=us-central1 GCP_DEPLOY_SERVICE=dev-api
export GCP_DEPLOY_IMAGE=registry.example.com/api
failed=0

# gcloud <exit code> <line it prints>...
gcloud() {
  printf '%s\n' "${@:2}" >"$tmp/says"
  printf '#!/usr/bin/env bash\necho "$*" >>"$CALLS"\ncat "%s" >&2\nexit %s\n' "$tmp/says" "$1" >"$tmp/bin/gcloud"
  chmod +x "$tmp/bin/gcloud"
}
deploy() { : >"$CALLS" && out=$(./deploy-dev.sh "$@" 2>&1) && code=0 || code=$?; }
says() { [[ "$out" == *"$1"* ]]; }
check() {
  if eval "$2"; then echo "ok   $1"; else
    echo "FAIL $1"
    printf '  expected: %s\n  exit: %s\n  output: %s\n  calls: %s\n' "$2" "$code" "$out" "$(cat "$CALLS")"
    failed=1
  fi
}

gcloud 0 "Service [dev-api] is serving. Service URL: https://dev-api-abc123-uc.a.run.app"
deploy sha-abc
check deploys_that_image '[ $code = 0 ] && [ "$(cat "$CALLS")" = "run services update dev-api --project example-dev --region us-central1 --image registry.example.com/api:sha-abc --quiet" ]'
check prints_no_address '! says run.app && ! says dev-api'

gcloud 1 "Deploying to https://dev-api-abc123-uc.a.run.app" "ERROR: The revision isn't ready. Logs: https://console.example.com/logs?x=dev-api-abc123 for details"
deploy sha-abc
check fails_when_gcloud_fails '[ $code = 1 ]'
check prints_the_error_without_addresses 'says "The revision isn" && says "for details" && ! says https:// && ! says abc123'

gcloud 1 "Killed"
deploy sha-abc
check says_so_when_gcloud_gives_no_reason '[ $code = 1 ] && says "gcloud gave no reason"'

gcloud 0
GCP_DEPLOY_SERVICE="" deploy sha-abc
check says_which_setting_is_missing '[ $code != 0 ] && says GCP_DEPLOY_SERVICE && [ ! -s "$CALLS" ]'

deploy
check needs_an_image_tag '[ $code != 0 ] && says usage && [ ! -s "$CALLS" ]'

exit "$failed"
