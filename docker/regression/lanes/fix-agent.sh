#!/usr/bin/env bash
# Starts one fix agent on the failure package of one test. The agent works in a new worktree
# and branch, can only read the package and this checkout, makes no commit, and writes verdict.json and pr-body.md next to the package:
# test-results/lanes/<run id>/fixes/<T number>/.
#
# Usage (from the repo root):
#   bash docker/regression/lanes/fix-agent.sh --package <path to failures/T###>
#
# Environment:
#   FIX_AGENT_MODEL     model of the agent (default opus)
#   FIX_AGENT_EFFORT    effort of the agent (default medium)
#   FIX_AGENT_MINUTES   time limit of the agent (default 60)
# Exit code: 0 the agent wrote a verdict, 1 it wrote none, 2 the agent could not start.
set -uo pipefail

LANES="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$LANES/../../.." && pwd)"

PACKAGE=""
while [ $# -gt 0 ]; do
    case "$1" in
        --package) PACKAGE="$2"; shift 2 ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done
[ -f "$PACKAGE/issue.md" ] && [ -f "$PACKAGE/test.json" ] || { echo "ERROR: $PACKAGE is not a failure package" >&2; exit 2; }
PACKAGE="$(cd "$PACKAGE" && pwd)"
LANE_DIR="$(cd "$PACKAGE/../.." && pwd)"
[ -f "$LANE_DIR/llm-lane.json" ] || { echo "ERROR: no llm-lane.json in $LANE_DIR" >&2; exit 2; }

read_json() { node -e 'const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; console.log(v ?? "")' "$1" "$2"; }
TEST_NAME="$(read_json "$PACKAGE/test.json" name)"
COMMIT="$(read_json "$LANE_DIR/llm-lane.json" commit)"
OUTPUT="$LANE_DIR/fixes/$(basename "$PACKAGE")"
BRANCH="$(node "$LANES/fix-agent.mjs" branch --test "$TEST_NAME")" || exit 2
MAIN_CHECKOUT="$(dirname "$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)")"
WORKTREE="$MAIN_CHECKOUT/.claude/worktrees/$BRANCH"

if [ -e "$WORKTREE" ] || git -C "$REPO" show-ref --verify --quiet "refs/heads/$BRANCH"; then
    echo "ERROR: the branch or worktree $BRANCH exists already — one fix attempt per test" >&2
    exit 2
fi
git -C "$REPO" worktree add -b "$BRANCH" "$WORKTREE" "$COMMIT" > /dev/null || exit 2
mkdir -p "$OUTPUT"
echo "Fix agent for $TEST_NAME"
echo "  worktree: $WORKTREE"
echo "  output:   $OUTPUT"

DIRTY=()
[ -n "$(git -C "$REPO" status --porcelain | head -1)" ] && DIRTY=(--dirty)
node "$LANES/fix-agent.mjs" prompt --test "$TEST_NAME" --package "$PACKAGE" --output "$OUTPUT" \
    --worktree "$WORKTREE" --source "$REPO" ${DIRTY[@]+"${DIRTY[@]}"} > "$OUTPUT/prompt.md" || exit 2

# perl gives the time limit: macOS has no `timeout` command. Background commands are off:
# `claude -p` does not exit while one is active, so a wait loop that never ends uses the full limit.
(cd "$WORKTREE" && CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 perl -e 'alarm shift; exec @ARGV' "$(( ${FIX_AGENT_MINUTES:-60} * 60 ))" \
    claude -p "$(cat "$OUTPUT/prompt.md")" \
        --model "${FIX_AGENT_MODEL:-opus}" --effort "${FIX_AGENT_EFFORT:-medium}" \
        --permission-mode acceptEdits \
        --add-dir "$OUTPUT" \
        --allowedTools Read Grep Glob Edit Write Skill "Read(/$PACKAGE/**)" "Read(/$REPO/**)" \
            "Bash(git status:*)" "Bash(git diff:*)" "Bash(git log:*)" "Bash(git show:*)" "Bash(git grep:*)" \
            "Bash(ls:*)" "Bash(find:*)" "Bash(grep:*)" "Bash(unzip:*)" "Bash(mkdir:*)" \
            "Bash(pnpm:*)" "Bash(npx vitest:*)" "Bash(npx mj diag:*)" "Bash(node:*)" \
        --disallowedTools "Bash(git commit:*)" "Bash(git push:*)" "Bash(docker:*)" \
        > "$OUTPUT/agent.log" 2>&1)
echo "  agent exit code: $?"

git -C "$WORKTREE" status --short > "$OUTPUT/changed-files.txt"
git -C "$WORKTREE" diff > "$OUTPUT/fix.diff"
VERDICT="$(node "$LANES/fix-agent.mjs" verdict --output "$OUTPUT")"
echo "  verdict: $VERDICT"
echo "  changed files: $(wc -l < "$OUTPUT/changed-files.txt" | tr -d ' ')"
case "$VERDICT" in no-verdict*) exit 1 ;; esac
