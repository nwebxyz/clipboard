#!/usr/bin/env bash
# Puts an image of the API on our development instance (Cloud Run). image.yml runs it for every merge to main.
#   deploy-dev.sh <image tag>
# The log is public, so it shows nothing gcloud says: no address, and no reason when the deploy fails.
set -euo pipefail

tag="${1:?usage: deploy-dev.sh <image tag>}"
: "${GCP_DEPLOY_PROJECT:?}" "${GCP_DEPLOY_REGION:?}" "${GCP_DEPLOY_SERVICE:?}" "${GCP_DEPLOY_IMAGE:?}"

gcloud run services update "$GCP_DEPLOY_SERVICE" --project "$GCP_DEPLOY_PROJECT" \
  --region "$GCP_DEPLOY_REGION" --image "$GCP_DEPLOY_IMAGE:$tag" --quiet >/dev/null 2>&1 || {
  echo "deploy-dev: the deploy failed. This log is public, so the reason is only in Google Cloud." >&2
  exit 1
}

echo "deploy-dev: the development instance runs $tag"
