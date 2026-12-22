#!/usr/bin/env bash
# Says if this run's commit is still the newest on main, as newest=true|false in $GITHUB_OUTPUT. Two merges in a
# row can finish building in either order, and the older one must not be announced last. Needs gh and GH_TOKEN.
set -euo pipefail

newest=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)

if [ "$newest" = "$GITHUB_SHA" ]; then
  echo "newest=true" >>"$GITHUB_OUTPUT"
else
  echo "main is at $newest now: its own run announces that image, not this one"
  echo "newest=false" >>"$GITHUB_OUTPUT"
fi
