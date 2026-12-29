#!/usr/bin/env bash
# Runs the test-runner again on a stack that is up, from the database snapshot that the
# first test-runner start made. Every run then starts from the same data.
#
# Usage (from the repo root):
#   bash docker/regression/rerun-from-snapshot.sh                  restore, then run
#   bash docker/regression/rerun-from-snapshot.sh --restore-only   restore and start MJAPI
#   bash docker/regression/rerun-from-snapshot.sh --run-only       run on the database as it is
#
# Environment:
#   COMPOSE_PROJECT_NAME   compose project of the stack (default mj-regression)
#   COMPOSE_OVERLAYS       extra compose files, separated by spaces
#   TEST_NAMES, CU_REPLAY_ALLOW_LLM_FALLBACK, ...   passed to the test-runner as on `up`
#
# MJAPI is stopped for the restore and started after it. The containers are stopped and
# started with `docker`, because `docker compose start mjapi` runs db-setup again.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OVERLAYS=()
for file in ${COMPOSE_OVERLAYS:-}; do
    OVERLAYS+=(-f "$file")
done
COMPOSE=(docker compose -p "${COMPOSE_PROJECT_NAME:-mj-regression}" -f "$DIR/docker-compose.test.yml" ${OVERLAYS[@]+"${OVERLAYS[@]}"} --env-file "$DIR/.env.test" --profile full)

container() {
    local id
    id=$("${COMPOSE[@]}" ps -aq "$1")
    [ -n "$id" ] || { echo "ERROR: no $1 container — is the stack up?" >&2; exit 1; }
    echo "$id"
}
PHASE="${1:-all}"
case "$PHASE" in
    all | --restore-only | --run-only) ;;
    *) echo "usage: rerun-from-snapshot.sh [--restore-only | --run-only]" >&2; exit 2 ;;
esac

run_tests() {
    echo "Running the test-runner..."
    "${COMPOSE[@]}" run --rm --no-deps -T test-runner
}

if [ "$PHASE" = "--run-only" ]; then
    run_tests
    exit $?
fi

API=$(container mjapi)
PROXY=$(container dev-auth-proxy)

echo "Stopping MJAPI..."
docker stop "$PROXY" "$API" > /dev/null

echo "Restoring the database..."
"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint node test-runner /app/docker/regression/scripts/db-snapshot.cjs restore

echo "Starting MJAPI..."
docker start "$API" > /dev/null
for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$API")" = "healthy" ] && break
    sleep 5
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$API")" = "healthy" ] || { echo "ERROR: MJAPI is not healthy" >&2; exit 1; }
docker start "$PROXY" > /dev/null

if [ "$PHASE" = "all" ]; then
    run_tests
fi
