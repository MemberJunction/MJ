#!/usr/bin/env bash
# Runs the regression suite on one target: builds a stack from the source of the target, with its
# own compose project and host ports, then runs the script lane and the LLM lane of that source.
#
# Usage (from the repo root):
#   bash docker/regression/lanes/run-target.sh --target next|edge|lts [--source <dir>]
#        [--lanes script,llm|script|llm|none] [--no-build] [--no-fetch] [--down]
#
#   next   the head of origin/next, tolerant app install
#   edge   the newest v*-edge.* tag, strict app install
#   lts    the head of the newest origin/lts/* branch, strict app install
#
#   --source    a checkout to use as it is. Without it, the command keeps its own worktree of the
#               target in REGRESSION_TARGETS_DIR and moves it to the source of the target. Files
#               that a run changed in that worktree are replaced.
#   --no-build  use the images that exist; the stack still starts with a new database
#   --down      remove the stack at the end. Without it the stack stays up for the fix agent.
#
# Environment:
#   GITHUB_TOKEN             for the app install in the image build
#   REGRESSION_TARGETS_DIR   home of the worktrees (default ~/.cache/mj-regression-targets)
#   TARGET_OVERLAYS          extra compose files for the stack, separated by spaces
#
# The lanes write their results in the source: docker/regression/test-results/lanes/<run-id>. The
# record of each target run is in docker/regression/test-results/targets/<target>/.
# Exit code: 0 no test failed two times, 1 at least one did, 2 the target could not run.
set -uo pipefail

LANES="$(cd "$(dirname "$0")" && pwd)"
REGRESSION="$(dirname "$LANES")"
REPO="$(cd "$REGRESSION/../.." && pwd)"

TARGET="" SOURCE="" LANE_LIST="script,llm" BUILD=true FETCH=true DOWN=false
while [ $# -gt 0 ]; do
    case "$1" in
        --target) TARGET="$2"; shift 2 ;;
        --source) SOURCE="$2"; shift 2 ;;
        --lanes) LANE_LIST="$2"; shift 2 ;;
        --no-build) BUILD=false; shift ;;
        --no-fetch) FETCH=false; shift ;;
        --down) DOWN=true; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done
[ -n "$TARGET" ] || { sed -n '2,7p' "$0" >&2; exit 2; }

if $FETCH; then
    git -C "$REPO" fetch --quiet --tags origin || { echo "ERROR: git fetch failed" >&2; exit 2; }
fi
read -r REF PROJECT STRICT <<< "$(node "$LANES/run-target.mjs" plan --repo "$REPO" --target "$TARGET")"
[ -n "${PROJECT:-}" ] || exit 2

if [ -z "$SOURCE" ]; then
    SOURCE="${REGRESSION_TARGETS_DIR:-$HOME/.cache/mj-regression-targets}/$TARGET"
    if [ -e "$SOURCE/.git" ]; then
        git -C "$SOURCE" checkout --quiet --force --detach "$REF" || exit 2
    else
        mkdir -p "$(dirname "$SOURCE")"
        git -C "$REPO" worktree add --quiet --detach "$SOURCE" "$REF" || exit 2
    fi
fi
SOURCE="$(cd "$SOURCE" && pwd)" || exit 2
SRC="$SOURCE/docker/regression"
COMMIT="$(git -C "$SOURCE" rev-parse HEAD)" || exit 2
echo "Target $TARGET: $REF ($COMMIT) in $SOURCE, compose project $PROJECT"

for tool in lanes/script-lane.sh lanes/llm-lane.sh scripts/lib/open-apps-status.cjs; do
    [ -f "$SRC/$tool" ] || { echo "ERROR: the source of the target does not have docker/regression/$tool. The lane tools are not in $REF." >&2; exit 2; }
done
if [ ! -f "$SRC/.env.test" ]; then
    [ -f "$REGRESSION/.env.test" ] || { echo "ERROR: no docker/regression/.env.test" >&2; exit 2; }
    cp "$REGRESSION/.env.test" "$SRC/.env.test" && chmod 600 "$SRC/.env.test"
fi

mkdir -p "$SRC/test-results/targets/$TARGET"
PORTS="$SRC/test-results/targets/ports-$TARGET.override.yml"
node "$LANES/run-target.mjs" overlay --repo "$REPO" --target "$TARGET" > "$PORTS" || exit 2
OVERLAYS="$PORTS ${TARGET_OVERLAYS:-}"
FILES=(-f "$SRC/docker-compose.test.yml")
for file in $OVERLAYS; do FILES+=(-f "$file"); done
FORMS=(docker compose -p "$PROJECT-forms" "${FILES[@]}" --env-file "$SRC/.env.test" --profile gen-forms)
STACK=(docker compose -p "$PROJECT" "${FILES[@]}" --env-file "$SRC/.env.test" --profile full)

"${FORMS[@]}" down -v > /dev/null 2>&1
"${STACK[@]}" down -v || exit 2
if $BUILD; then
    echo "Building the stack..."
    "${FORMS[@]}" run --build --rm form-generator || { echo "ERROR: the form generator failed" >&2; exit 2; }
    "${FORMS[@]}" down -v > /dev/null 2>&1
    "${STACK[@]}" build || { echo "ERROR: the image build failed" >&2; exit 2; }
fi
echo "Starting the stack..."
OPEN_APPS_STRICT="$STRICT" TEST_SUITE_NAME="MJ Explorer Regression Suite" TEST_NAMES="T001 - Login Smoke" "${STACK[@]}" up -d \
    || { echo "ERROR: the stack did not start. See: docker logs $PROJECT-db-setup-1" >&2; exit 2; }
"${STACK[@]}" wait test-runner > /dev/null || { echo "ERROR: the login test of the new stack failed" >&2; exit 2; }

export COMPOSE_PROJECT_NAME="$PROJECT" COMPOSE_OVERLAYS="$OVERLAYS"
LOG="$SRC/test-results/targets/$TARGET/$(date -u +%Y%m%d-%H%M)"
SCRIPT_RUN="" SCRIPT_EXIT="" LLM_EXIT=""
case ",$LANE_LIST," in *,script,*)
    bash "$SRC/lanes/script-lane.sh" 2>&1 | tee "$LOG-script-lane.log"
    SCRIPT_EXIT="${PIPESTATUS[0]}"
    SCRIPT_RUN="$(sed -n -E 's/^Script lane run (.+)$/\1/p' "$LOG-script-lane.log" | head -1)" ;;
esac
case ",$LANE_LIST," in *,llm,*)
    if [ -n "$SCRIPT_RUN" ]; then
        bash "$SRC/lanes/llm-lane.sh" --from "$SCRIPT_RUN" 2>&1 | tee "$LOG-llm-lane.log"
    else
        bash "$SRC/lanes/llm-lane.sh" --all 2>&1 | tee "$LOG-llm-lane.log"
    fi
    LLM_EXIT="${PIPESTATUS[0]}" ;;
esac

node "$LANES/run-target.mjs" record --out "$LOG.json" --target "$TARGET" --ref "$REF" --commit "$COMMIT" --project "$PROJECT" \
    --script-run "$SCRIPT_RUN" --script-exit "$SCRIPT_EXIT" --llm-exit "$LLM_EXIT"
echo "Record of the run: $LOG.json"
$DOWN && "${STACK[@]}" down -v

for code in "$SCRIPT_EXIT" "$LLM_EXIT"; do [ "$code" = "2" ] && exit 2; done
# A test that the script lane failed and the LLM lane passed is not a failure of the target.
if [ -n "$LLM_EXIT" ]; then exit "$LLM_EXIT"; fi
exit "${SCRIPT_EXIT:-0}"
