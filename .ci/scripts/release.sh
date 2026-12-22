#!/usr/bin/env bash
# Releases the API image of a tagged commit: gives the image CI built for it the version as a second tag.
#   release.sh <tag, e.g. v0.1.0>
# Never builds: a release is the image made when its commit reached main. Never moves a version. Safe to run again.
# Needs the repo with its history, IMAGE, GITHUB_REPOSITORY, gh with GH_TOKEN, and docker logged in to the registry.
set -euo pipefail

tag="${1:?usage: release.sh <tag>}"

fail() {
  echo "release: $*" >&2
  exit 1
}

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "$tag isn't a release tag such as v0.1.0"
version="${tag#v}"

commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") || fail "there is no tag $tag"
git merge-base --is-ancestor "$commit" origin/main || fail "$tag is on $commit, which isn't on main"

# ── CI passed on this commit ─────────────────────────────────────────────────
runs=$(gh api "repos/$GITHUB_REPOSITORY/commits/$commit/check-runs?filter=latest&per_page=100" --jq \
  '.check_runs[] | select(.app.slug == "github-actions") | [.name, .status, .conclusion // "none"] | join(" ")')

for job in check docker; do
  found=false
  while read -r name status conclusion; do
    [ "$name" = "$job" ] || continue
    found=true
    [ "$status" = completed ] || fail "the CI job $job is still running on $commit. Re-run this when it finishes"
    [ "$conclusion" = success ] || fail "the CI job $job ended with $conclusion on $commit"
  done <<<"$runs"
  [ "$found" = true ] || fail "the CI job $job didn't run on $commit"
done

# ── The version becomes another name of the same image ───────────────────────
digest() { docker buildx imagetools inspect "$1" --format '{{json .Manifest.Digest}}' | tr -d '"'; }

built="$IMAGE:sha-$commit"
released="$IMAGE:$version"

want=$(digest "$built") || fail "can't read $built. Re-run image.yml for that commit, then this"

if have=$(digest "$released" 2>&1); then
  [ "$have" = "$want" ] || fail "$released already exists as $have, and this commit's image is $want. Release a new version"
  echo "release: $released exists already"
elif [[ "$have" == *"not found"* ]]; then
  # --prefer-index=false copies the manifest as it is, so the digest stays the same.
  docker buildx imagetools create --prefer-index=false -t "$released" "$built"
else
  fail "can't tell if $released exists: $have"
fi

if ! gh release view "$tag" --repo "$GITHUB_REPOSITORY" >/dev/null 2>&1; then
  gh release create "$tag" --repo "$GITHUB_REPOSITORY" --verify-tag --generate-notes
fi

echo "release: $released is $want"
