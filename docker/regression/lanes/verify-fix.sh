#!/usr/bin/env bash
# Verify run of one fix: builds a second stack from the fix worktree, lets a model run the failed
# test on it (no replay script), and records the result in fixes/<T number>/verify.json and
# pr-body.md. The test runs one more time when the first run fails.
#
# Usage (from the repo root of the checkout that made the lane run):
#   bash docker/regression/lanes/verify-fix.sh --fix <path to fixes/T###> [--keep]
#
# --keep leaves the verify stack up. The default removes it with its volumes.
# Environment:
#   VERIFY_PROJECT        compose project of the verify stack (default mj-regression-verify)
#   VERIFY_SQL_PORT, VERIFY_API_PORT, VERIFY_EXPLORER_PORT   host ports (default 21533, 34100, 24300)
#   VERIFY_OVERLAYS       extra compose files for the verify stack, separated by spaces
# Exit code: 0 the test passed, 1 it did not pass, 2 the verify run could not be made,
#            3 the fix needs no verify run (no change, or a verdict with nothing to test).
set -uo pipefail

LANES="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$LANES/../../.." && pwd)"

FIX=""; KEEP=false
while [ $# -gt 0 ]; do
    case "$1" in
        --fix) FIX="$2"; shift 2 ;;
        --keep) KEEP=true; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done
[ -f "$FIX/verdict.json" ] || { echo "ERROR: $FIX has no verdict.json" >&2; exit 2; }
FIX="$(cd "$FIX" && pwd)"
NUMBER="$(basename "$FIX")"
PACKAGE="$(cd "$FIX/../.." && pwd)/failures/$NUMBER"

node "$LANES/verify-fix.mjs" needs --fix "$FIX"
case $? in 0) ;; 3) echo "No verify run: the fix changed nothing that a test run can confirm."; exit 3 ;; *) exit 2 ;; esac

read_json() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]] ?? "")' "$1" "$2"; }
TEST_NAME="$(read_json "$PACKAGE/test.json" name)"
BRANCH="$(node "$LANES/fix-agent.mjs" branch --test "$TEST_NAME")" || exit 2
MAIN_CHECKOUT="$(dirname "$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)")"
WORKTREE="$MAIN_CHECKOUT/.claude/worktrees/$BRANCH"
STACK="$WORKTREE/docker/regression"
[ -f "$STACK/docker-compose.test.yml" ] || { echo "ERROR: no fix worktree at $WORKTREE" >&2; exit 2; }

# The settings file and the generated files are not in git: the fix worktree takes them from this checkout.
cp "$REPO/docker/regression/.env.test" "$STACK/.env.test" || exit 2
if [ ! -d "$STACK/.docker-generated/GeneratedEntities" ]; then
    rm -rf "$STACK/.docker-generated" && cp -R "$REPO/docker/regression/.docker-generated" "$STACK/.docker-generated" || exit 2
fi
node "$LANES/verify-fix.mjs" overlay --sql "${VERIFY_SQL_PORT:-21533}" --api "${VERIFY_API_PORT:-34100}" \
    --explorer "${VERIFY_EXPLORER_PORT:-24300}" > "$FIX/verify.override.yml" || exit 2
OVERLAYS=()
for file in ${VERIFY_OVERLAYS:-}; do
    OVERLAYS+=(-f "$file")
done
COMPOSE=(docker compose -p "${VERIFY_PROJECT:-mj-regression-verify}" -f "$STACK/docker-compose.test.yml"
    -f "$FIX/verify.override.yml" ${OVERLAYS[@]+"${OVERLAYS[@]}"} --env-file "$STACK/.env.test" --profile full)
LOG="$FIX/verify.log"
mkdir -p "$STACK/test-results"

remove_stack() {
    [ "$KEEP" = true ] || "${COMPOSE[@]}" down -v >> "$LOG" 2>&1
}

# Prints the result file of the newest run, or nothing.
latest_results() {
    local run
    run="$(readlink "$STACK/test-results/latest" 2>/dev/null)"
    [ -n "$run" ] && [ -f "$STACK/test-results/$run/results.json" ] && echo "$STACK/test-results/$run/results.json"
}

record() {
    local results="$1"
    node "$LANES/verify-fix.mjs" record --fix "$FIX" --test "$TEST_NAME" --branch "$BRANCH" \
        --run "$(basename "$(dirname "${results:-none/none}")")" ${results:+--results "$results"}
}

echo "Verify run for $TEST_NAME"
echo "  worktree: $WORKTREE"
echo "  log:      $LOG"
echo "[$(date +%H:%M:%S)] Building the images of the fix branch..."
"${COMPOSE[@]}" build > "$LOG" 2>&1 || { echo "ERROR: the image build failed — see $LOG" >&2; exit 2; }

echo "[$(date +%H:%M:%S)] Starting the verify stack and the test..."
export TEST_SUITE_NAME="MJ Explorer Regression Suite"
TEST_NAMES="$(node "$LANES/../scripts/lib/test-names.cjs" --encode "$TEST_NAME")"
export TEST_NAMES
export CU_REPLAY_ALLOW_LLM_FALLBACK=true CU_RECORD_REPLAY_SCRIPT=false
"${COMPOSE[@]}" up -d >> "$LOG" 2>&1 || { echo "ERROR: the verify stack did not start — see $LOG" >&2; remove_stack; exit 2; }
"${COMPOSE[@]}" wait test-runner >> "$LOG" 2>&1
RESULTS="$(latest_results)"

if [ -z "$RESULTS" ] || ! node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).testResults ?? [];
    process.exit(r.some(t => t.testName === process.argv[2] && t.status === "Passed") ? 0 : 1)' "$RESULTS" "$TEST_NAME"; then
    echo "[$(date +%H:%M:%S)] The test did not pass. Running it one more time..."
    "${COMPOSE[@]}" run --rm --no-deps -T test-runner >> "$LOG" 2>&1
    RESULTS="$(latest_results)"
fi

record "$RESULTS"
STATUS=$?
remove_stack
exit $STATUS
