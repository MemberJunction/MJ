#!/usr/bin/env bash
# Script lane: replays every test that has a replay script, with the model off, on a stack that
# is up. A test that fails runs one more time. Writes test-results/lanes/<run-id>/script-lane.json.
#
# Usage (from the repo root):
#   bash docker/regression/lanes/script-lane.sh [--tests T001,T002 | --tests '["T171 - ..., ..."]']
#
# Environment:
#   COMPOSE_PROJECT_NAME, COMPOSE_OVERLAYS   as for rerun-from-snapshot.sh
#   APPS_STATUS      the app status file of the stack (default test-results/apps-status.json). A test
#                    whose Open App is not installed is reported as not run. No file: every test runs.
#   LANE_MIN_COVER   the lane stops with exit code 2 when a smaller share of all tests can run (default 0.5)
#   SCRIPT_LANE_HEAL   how a step whose target moved is repaired: deterministic (default, by role
#                      and name, no model), off (no repair) or llm (the model picks the target)
# Exit code: 0 no test failed two times, 1 at least one did, 2 the lane could not run.
set -uo pipefail

LANES="$(cd "$(dirname "$0")" && pwd)"
REGRESSION="$(dirname "$LANES")"
REPO="$(cd "$REGRESSION/../.." && pwd)"

TESTS=""
while [ $# -gt 0 ]; do
    case "$1" in
        --tests) TESTS="$2"; shift 2 ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done

COMMIT="$(git -C "$REPO" rev-parse HEAD)" || exit 2
APPS_STATUS="${APPS_STATUS:-$REGRESSION/test-results/apps-status.json}"
RUN_ID="$(node "$LANES/script-lane.mjs" plan --repo "$REPO" --commit "$COMMIT" --apps-status "$APPS_STATUS" ${LANE_MIN_COVER:+--min-cover "$LANE_MIN_COVER"} ${TESTS:+--tests "$TESTS"})" || exit 2
LANE_DIR="$REGRESSION/test-results/lanes/$RUN_ID"
echo "Script lane run $RUN_ID"

# Replays the given tests from the snapshot. Prints the path of the result file of the run.
replay() {
    local names="$1" log="$2" run_dir
    TEST_NAMES="$names" CU_REPLAY_ALLOW_LLM_FALLBACK=false CU_RECORD_REPLAY_SCRIPT=false CU_REPLAY_HEAL="${SCRIPT_LANE_HEAL:-deterministic}" \
        bash "$REGRESSION/rerun-from-snapshot.sh" > "$log" 2>&1
    run_dir="$(grep -m1 -E '^Run directory: ' "$log" | sed -E 's#^Run directory: /app/test-results/##')"
    [ -n "$run_dir" ] && [ -f "$REGRESSION/test-results/$run_dir/results.json" ] || return 1
    echo "$REGRESSION/test-results/$run_dir/results.json"
}

NAMES="$(node "$LANES/script-lane.mjs" names --repo "$REPO" --run "$RUN_ID")" || exit 2
if [ -z "$NAMES" ]; then
    echo "No selected test has a script."
    node "$LANES/script-lane.mjs" report --repo "$REPO" --run "$RUN_ID"
    exit $?
fi

count() { [ -n "$1" ] && node "$REGRESSION/scripts/lib/test-names.cjs" --count "$1" || echo 0; }

echo "Replaying $(count "$NAMES") tests..."
RESULTS="$(replay "$NAMES" "$LANE_DIR/run1.log")" || { echo "ERROR: the replay run wrote no result file — see $LANE_DIR/run1.log" >&2; exit 2; }

RETRY=""
FAILED="$(node "$LANES/script-lane.mjs" failed --repo "$REPO" --run "$RUN_ID" --results "$RESULTS")" || exit 2
if [ -n "$FAILED" ]; then
    echo "Replaying $(count "$FAILED") failed tests one more time..."
    RETRY="$(replay "$FAILED" "$LANE_DIR/run2.log")" || { echo "ERROR: the second run wrote no result file — see $LANE_DIR/run2.log" >&2; exit 2; }
fi

node "$LANES/script-lane.mjs" report --repo "$REPO" --run "$RUN_ID" --results "$RESULTS" ${RETRY:+--retry "$RETRY"}
