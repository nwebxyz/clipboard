#!/usr/bin/env bash
# Puts an image of the API on our development instance (Cloud Run). image.yml runs it for every merge to main.
#   deploy-dev.sh <image tag>
# The log is public, so it shows no address. Where it deploys comes from repository secrets, which GitHub hides.
set -euo pipefail

tag="${1:?usage: deploy-dev.sh <image tag>}"
: "${GCP_DEPLOY_PROJECT:?}" "${GCP_DEPLOY_REGION:?}" "${GCP_DEPLOY_SERVICE:?}" "${GCP_DEPLOY_IMAGE:?}"

if ! log=$(gcloud run services update "$GCP_DEPLOY_SERVICE" --project "$GCP_DEPLOY_PROJECT" \
  --region "$GCP_DEPLOY_REGION" --image "$GCP_DEPLOY_IMAGE:$tag" --quiet 2>&1); then
  echo "deploy-dev: the deploy failed" >&2
  { grep '^ERROR' <<<"$log" || echo "gcloud gave no reason"; } | sed -E 's#https?://[^[:space:]]+#(address hidden)#g' >&2
  exit 1
fi

echo "deploy-dev: the development instance runs $tag"
