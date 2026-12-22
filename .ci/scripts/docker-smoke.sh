#!/usr/bin/env bash
# Starts an API image the way a self-hoster would (Redis, blobs on a new
# volume, nothing else set) and checks that it works. Needs Docker:
#   docker build --target api -t clipboard-api:smoke .
#   .ci/scripts/docker-smoke.sh clipboard-api:smoke
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

image="${1:?usage: docker-smoke.sh <image>}"
name="clipboard-smoke-$$"
api="$name-api"

cleanup() {
  docker rm -fv "$api" "$name-redis" >/dev/null 2>&1 || true
  docker volume rm "$name-blobs" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  printf 'docker-smoke: %s\n' "$*" >&2
  printf -- '--- last lines of the API log\n' >&2
  docker logs "$api" 2>&1 | tail -n 30 >&2 || true
  exit 1
}

docker network create "$name" >/dev/null
docker run -d --name "$name-redis" --network "$name" redis:7 >/dev/null
docker run -d --name "$api" --network "$name" -p 127.0.0.1::8080 \
  -e REDIS_URL="redis://$name-redis:6379" \
  -e STORAGE_DISK_PATH=/data/blobs \
  -v "$name-blobs:/data/blobs" \
  "$image" >/dev/null

healthy=false
for _ in $(seq 1 30); do
  [ "$(docker inspect -f '{{.State.Running}}' "$api")" = true ] || fail "the API exited on start"
  # Fails when the container exits right here: the next round reports it.
  address=$(docker port "$api" 8080/tcp 2>/dev/null | head -n 1) || true
  if curl -fsS -o /dev/null "http://$address/health" 2>/dev/null; then
    healthy=true
    break
  fi
  sleep 1
done
[ "$healthy" = true ] || fail "GET /health didn't answer 200 within 30 seconds"

[ "$(docker exec "$api" id -u)" != 0 ] || fail "the API runs as root"

docker exec "$api" sh -c 'touch /data/blobs/.smoke && rm /data/blobs/.smoke' ||
  fail "the API's user can't write to /data/blobs"

want=$(find services/api/migrations/postgres -type f | wc -l | tr -d ' ')
have=$(docker exec "$api" sh -c 'find /app/services/api/migrations/postgres -type f | wc -l' | tr -d ' ')
[ "$have" = "$want" ] || fail "the image has $have PostgreSQL migrations, the repo has $want"

docker stop -t 10 "$api" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$api")
[ "$code" = 0 ] || fail "the API didn't stop cleanly within 10 seconds (exit code $code)"

echo "docker-smoke: $image works"
