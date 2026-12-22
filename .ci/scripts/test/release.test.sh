#!/usr/bin/env bash
source "$(dirname "$0")/testing.sh"

# A registry: $TMP/registry/<tag> holds the image's digest. $TMP/registry-down makes every read fail.
fake docker <<'BASH'
case "$*" in
  "buildx imagetools inspect "*)
    [ ! -e "$TMP/registry-down" ] || [ "${4##*:}" != "$(cat "$TMP/registry-down")" ] || { echo "ERROR: 503 Service Unavailable" >&2; exit 1; }
    [ -e "$TMP/registry/${4##*:}" ] || { echo "ERROR: $4: not found" >&2; exit 1; }
    printf '"%s"' "$(cat "$TMP/registry/${4##*:}")" ;;
  "buildx imagetools create "*)
    while [ $# -gt 1 ]; do [ "$1" != -t ] || new=$2; shift; done
    cp "$TMP/registry/${1##*:}" "$TMP/registry/${new##*:}" ;;
  *) echo "unexpected: docker $*" >&2; exit 1 ;;
esac
BASH
# $TMP/checks holds what the jq filter of release.sh prints: one "<name> <status> <conclusion>" a line.
fake gh <<'BASH'
case "$*" in
  *check-runs*) cat "$TMP/checks" ;;
  "release view "*) [ -e "$TMP/release" ] || { echo "release not found" >&2; exit 1; } ;;
  "release create "*) touch "$TMP/release" ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
BASH

git init -q -b main "$TMP/repo"
cd "$TMP/repo" || exit 1
git config user.name test
git config user.email test@example.com
git config commit.gpgsign false
git config tag.gpgsign false
git commit -q --allow-empty -m one
git tag v0.1.0
git update-ref refs/remotes/origin/main main
git checkout -q -b other
git commit -q --allow-empty -m two
git tag v0.2.0
commit=$(git rev-parse 'v0.1.0^{commit}')

reset() {
  rm -rf "$TMP"/{registry,registry-down,release}
  mkdir "$TMP/registry"
  echo sha256:one >"$TMP/registry/sha-$commit"
  printf 'check completed success\ndocker completed success\n' >"$TMP/checks"
}
nothing_made() { ! called "imagetools create" && ! called "release create"; }
released() { [ -e "$TMP/registry/0.1.0" ] && [ -e "$TMP/release" ]; }

reset
run "$scripts/release.sh" v0.1.0
check releases_the_tested_image '[ $code = 0 ] && released'
check keeps_the_digest 'called "docker buildx imagetools create --prefer-index=false -t $IMAGE:0.1.0 $IMAGE:sha-$commit"'
check writes_release_notes 'called "gh release create v0.1.0 --repo nwebxyz/clipboard --verify-tag --generate-notes"'
check asks_about_the_right_commit 'called "commits/$commit/check-runs"'

run "$scripts/release.sh" v0.1.0
check safe_to_run_twice '[ $code = 0 ] && nothing_made'

reset
touch "$TMP/release"
run "$scripts/release.sh" v0.1.0
check keeps_a_release_made_by_hand '[ $code = 0 ] && released && ! called "release create"'

for tag in 0.1.0 v0.1 v0.1.0-rc.1 v0.1.0.1 latest; do
  reset
  run "$scripts/release.sh" "$tag"
  check "rejects_other_tags ($tag)" '[ $code = 1 ] && [ ! -s "$CALLS" ]'
done

reset
run "$scripts/release.sh" v0.2.0
check needs_a_commit_on_main '[ $code = 1 ] && says "isn'"'"'t on main" && nothing_made'

reset
git -c user.name=test tag -a -m note v0.3.0 v0.1.0
run "$scripts/release.sh" v0.3.0
check accepts_an_annotated_tag '[ $code = 0 ] && called "$IMAGE:sha-$commit"'

for job in check docker; do
  reset
  sed -i.bak "s/^$job .*/$job in_progress none/" "$TMP/checks"
  run "$scripts/release.sh" v0.1.0
  check "waits_for_ci ($job)" '[ $code = 1 ] && says "Re-run this when it finishes" && nothing_made'

  reset
  sed -i.bak "s/^$job .*/$job completed failure/" "$TMP/checks"
  run "$scripts/release.sh" v0.1.0
  check "needs_green_ci ($job failed)" '[ $code = 1 ] && says "failure" && nothing_made'

  reset
  sed -i.bak "/^$job /d" "$TMP/checks"
  run "$scripts/release.sh" v0.1.0
  check "needs_green_ci ($job missing)" '[ $code = 1 ] && says "$job" && nothing_made'
done

reset
rm "$TMP/registry/sha-$commit"
run "$scripts/release.sh" v0.1.0
check never_builds '[ $code = 1 ] && says "Re-run image.yml" && nothing_made && ! called "docker build "'

reset
echo sha256:other >"$TMP/registry/0.1.0"
run "$scripts/release.sh" v0.1.0
check never_replaces_a_version '[ $code = 1 ] && says "sha256:other" && nothing_made'

reset
echo 0.1.0 >"$TMP/registry-down"
run "$scripts/release.sh" v0.1.0
check stops_when_it_cannot_tell_if_the_version_exists '[ $code = 1 ] && says "503" && nothing_made'

exit "$failed"
