#!/usr/bin/env bash
# LLM lane: runs tests with the model in control of the browser and with recording on, on a
# stack that is up. A test that fails, or passes only after a failed replay, runs one more time on
# the restored database with the model from the first step. New scripts go into the working tree.
# Writes test-results/lanes/<run-id>/llm-lane.json and script-pr-body.md.
#
# Usage (from the repo root), one of:
#   bash docker/regression/lanes/llm-lane.sh --from <script lane run id>
#   bash docker/regression/lanes/llm-lane.sh --all
#   bash docker/regression/lanes/llm-lane.sh --tests T025,T036
#   bash docker/regression/lanes/llm-lane.sh --tests '["T171 - ..., ..."]'   # JSON array for full names with commas
#
# With --all or --tests, a test that has a script is replayed first, with the repair mode of the
# script lane. When the replay fails, the model runs the test, and the second run records its new
# script from a clean start. With --from, every test starts with the model.
#
# Environment:
#   COMPOSE_PROJECT_NAME, COMPOSE_OVERLAYS   as for rerun-from-snapshot.sh
#   APPS_STATUS      the app status file of the stack (default test-results/apps-status.json). A test
#                    whose Open App is not installed is reported as not run. No file: every test runs.
#   LANE_MIN_COVER   the lane stops with exit code 2 when a smaller share of all tests can run (default 0.5)
#   SCRIPT_LANE_HEAL   repair mode of the replay, as for script-lane.sh (default deterministic)
# Exit code: 0 no test failed two times, 1 at least one did, 2 the lane could not run.
set -uo pipefail

LANES="$(cd "$(dirname "$0")" && pwd)"
REGRESSION="$(dirname "$LANES")"
REPO="$(cd "$REGRESSION/../.." && pwd)"
[ $# -gt 0 ] || { sed -n '2,10p' "$0" >&2; exit 2; }

OVERLAYS=()
for file in ${COMPOSE_OVERLAYS:-}; do OVERLAYS+=(-f "$file"); done
COMPOSE=(docker compose -p "${COMPOSE_PROJECT_NAME:-mj-regression}" -f "$REGRESSION/docker-compose.test.yml" ${OVERLAYS[@]+"${OVERLAYS[@]}"} --env-file "$REGRESSION/.env.test" --profile full)

COMMIT="$(git -C "$REPO" rev-parse HEAD)" || exit 2
APPS_STATUS="${APPS_STATUS:-$REGRESSION/test-results/apps-status.json}"
RUN_ID="$(node "$LANES/llm-lane.mjs" plan --repo "$REPO" --commit "$COMMIT" --apps-status "$APPS_STATUS" ${LANE_MIN_COVER:+--min-cover "$LANE_MIN_COVER"} "$@")" || exit 2
LANE_DIR="$REGRESSION/test-results/lanes/$RUN_ID"
echo "LLM lane run $RUN_ID"

IN_STACK_DIR="/app/test-results/lanes/$RUN_ID"

# Runs the given tests with the model. Argument 3 is passed to rerun-from-snapshot.sh; with none,
# the run starts from the snapshot. Prints the path of the result file.
run_tests() {
    local names="$1" log="$2" run_dir
    TEST_NAMES="$names" CU_REPLAY_ALLOW_LLM_FALLBACK=true CU_RECORD_REPLAY_SCRIPT=true CU_REPLAY_HEAL="${SCRIPT_LANE_HEAL:-deterministic}" \
        bash "$REGRESSION/rerun-from-snapshot.sh" ${3:+"$3"} >> "$log" 2>&1
    run_dir="$(grep -E '^Run directory: ' "$log" | tail -1 | sed -E 's#^Run directory: /app/test-results/##')"
    [ -n "$run_dir" ] && [ -f "$REGRESSION/test-results/$run_dir/results.json" ] || return 1
    echo "$REGRESSION/test-results/$run_dir/results.json"
}

# Runs node in a one-off test-runner container. Leading `-e NAME` arguments pass variables.
in_stack() {
    local env_args=()
    while [ "${1:-}" = "-e" ]; do env_args+=(-e "$2"); shift 2; done
    "${COMPOSE[@]}" run --rm --no-deps -T ${env_args[@]+"${env_args[@]}"} --entrypoint node test-runner "$@"
}

# Writes the scripts that the stack holds now to a file in the lane folder.
export_scripts() {
    in_stack /app/docker/regression/scripts/export-replay-scripts.cjs "$IN_STACK_DIR/$1" >> "$LANE_DIR/export.log" 2>&1
}

# Writes the `mj diag` reports of a test's bundle to its failure package.
diag_report() {
    local dir="$IN_STACK_DIR/failures/$1" mj=/app/packages/MJCLI/bin/run.js
    mkdir -p "$LANE_DIR/failures/$1/diag"
    in_stack "$mj" diag inspect "$dir/bundle.mjdiag" --json > "$LANE_DIR/failures/$1/diag/inspect.json" 2>> "$LANE_DIR/diag.log"
    in_stack "$mj" diag slow "$dir/bundle.mjdiag" --threshold 250 > "$LANE_DIR/failures/$1/diag/slow.txt" 2>> "$LANE_DIR/diag.log"
    in_stack "$mj" diag timeline "$dir/bundle.mjdiag" --limit 200 > "$LANE_DIR/failures/$1/diag/timeline.txt" 2>> "$LANE_DIR/diag.log"
}

NAMES="$(node "$LANES/llm-lane.mjs" names --repo "$REPO" --run "$RUN_ID")" || exit 2
[ -n "$NAMES" ] || { echo "No test to run."; exit 0; }

# A test from a script lane run has no script, or its replay failed two times there, so the first
# run starts with the model and records from a clean start.
FIRST_TIER=""
case " $* " in *" --from "*) FIRST_TIER=llm ;; esac

count() { [ -n "$1" ] && node "$REGRESSION/scripts/lib/test-names.cjs" --count "$1" || echo 0; }

echo "Running $(count "$NAMES") tests with the model..."
RESULTS="$(CU_FORCE_TIER="$FIRST_TIER" run_tests "$NAMES" "$LANE_DIR/llm-run1.log")" || { echo "ERROR: the run wrote no result file — see $LANE_DIR/llm-run1.log" >&2; exit 2; }
export_scripts export1.jsonl || { echo "ERROR: the script export failed — see $LANE_DIR/export.log" >&2; exit 2; }

RETRY_ARGS=()
FAILED="$(node "$LANES/llm-lane.mjs" failed --repo "$REPO" --run "$RUN_ID" --results "$RESULTS")" || exit 2
# The driver records no script for a model run that followed a failed replay, because the replay
# changed saved settings and data first. These tests run again with the failed ones.
CLEAN="$(node "$LANES/llm-lane.mjs" clean --repo "$REPO" --run "$RUN_ID" --results "$RESULTS" --log "$LANE_DIR/llm-run1.log")" || exit 2
FAILED_TWICE=""
if [ -n "$CLEAN" ]; then
    echo "Running $(count "$CLEAN") tests one more time on the restored database, with the model from the first step" \
        "($(count "$FAILED") failed, the others passed only after a failed replay)..."
    bash "$REGRESSION/rerun-from-snapshot.sh" --restore-only > "$LANE_DIR/llm-run2.log" 2>&1 \
        || { echo "ERROR: the restore before the second run failed — see $LANE_DIR/llm-run2.log" >&2; exit 2; }
    if [ -n "$FAILED" ]; then
        TEST_NAMES="$FAILED" in_stack -e TEST_NAMES /app/docker/regression/scripts/diag-session.cjs start "$IN_STACK_DIR/sessions.json" >> "$LANE_DIR/diag.log" 2>&1
    fi
    RETRY="$(CU_FORCE_TIER=llm run_tests "$CLEAN" "$LANE_DIR/llm-run2.log" --run-only)" || { echo "ERROR: the second run wrote no result file — see $LANE_DIR/llm-run2.log" >&2; exit 2; }
    export_scripts export2.jsonl || { echo "ERROR: the script export failed — see $LANE_DIR/export.log" >&2; exit 2; }
    if [ -n "$FAILED" ]; then
        FAILED_TWICE="$(node "$LANES/llm-lane.mjs" failed --repo "$REPO" --run "$RUN_ID" --results "$RETRY" --names "$FAILED")" || exit 2
        FAILED_NAMES="$FAILED_TWICE" in_stack -e FAILED_NAMES /app/docker/regression/scripts/diag-session.cjs finish "$IN_STACK_DIR/sessions.json" "$IN_STACK_DIR/failures" >> "$LANE_DIR/diag.log" 2>&1
    fi
    RETRY_ARGS=(--retry "$RETRY" --retry-export "$LANE_DIR/export2.jsonl" --retry-log "$LANE_DIR/llm-run2.log")
fi

node "$LANES/llm-lane.mjs" apply --repo "$REPO" --run "$RUN_ID" --results "$RESULTS" \
    --export "$LANE_DIR/export1.jsonl" --log "$LANE_DIR/llm-run1.log" ${RETRY_ARGS[@]+"${RETRY_ARGS[@]}"}
LANE_EXIT=$?

# One failure package per test that failed two times.
FAILURES=()
if [ -n "$FAILED_TWICE" ]; then
    while IFS= read -r -d '' name; do
        FAILURES+=("$name")
    done < <(TEST_NAMES="$FAILED_TWICE" node "$REGRESSION/scripts/lib/test-names.cjs" --nul TEST_NAMES)
    in_stack /app/docker/regression/scripts/stack-facts.cjs "$IN_STACK_DIR/stack.json" >> "$LANE_DIR/diag.log" 2>&1
fi
for name in ${FAILURES[@]+"${FAILURES[@]}"}; do
    number="${name%% *}"
    if [ -f "$LANE_DIR/failures/$number/bundle.mjdiag" ]; then
        diag_report "$number"
    fi
    COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-mj-regression}" node "$LANES/harvest-failure.mjs" --repo "$REPO" --run "$RUN_ID" --test "$name" \
        || echo "WARNING: no failure package for $name"
done
exit $LANE_EXIT
