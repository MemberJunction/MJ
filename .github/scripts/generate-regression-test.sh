#!/usr/bin/env bash
# Starts one Claude Code agent that adds or updates regression tests for the UI changes of the
# current branch. No questions, no commit. The new tests are left in the checkout for review.
#
# Usage (from the repo root):
#   bash .github/scripts/generate-regression-test.sh [--base origin/next] [--max 2] [--dry-run]
#
# --dry-run prints the prompt and starts no agent.
# Environment: GENERATE_MODEL (default opus), GENERATE_EFFORT (default medium),
#              GENERATE_MINUTES (default 30).
# Output: docker/regression/test-results/generate/<time>/{prompt.md,agent.log,report.md,changed-files.txt}
# Exit code: 0 the agent wrote a report, 1 it wrote none, 2 the agent could not start.
set -uo pipefail

SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
REPO="$(git -C "$SCRIPTS" rev-parse --show-toplevel)"

BASE="origin/next"; MAX=2; DRY_RUN=false
while [ $# -gt 0 ]; do
    case "$1" in
        --base) BASE="$2"; shift 2 ;;
        --max) MAX="$2"; shift 2 ;;
        --dry-run) DRY_RUN=true; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 2 ;;
    esac
done
git -C "$REPO" rev-parse --verify --quiet "$BASE" > /dev/null || { echo "ERROR: unknown base ref $BASE" >&2; exit 2; }

OUTPUT="$REPO/docker/regression/test-results/generate/$(date -u +%Y%m%d-%H%M%S)"
PROMPT="$(node "$SCRIPTS/generate-regression-test.mjs" --base "$BASE" --max "$MAX" --report "$OUTPUT/report.md")" || exit 2
if [ "$DRY_RUN" = true ]; then
    echo "$PROMPT"
    exit 0
fi

mkdir -p "$OUTPUT"
echo "$PROMPT" > "$OUTPUT/prompt.md"
echo "Regression test agent on $(git -C "$REPO" branch --show-current) against $BASE"
echo "  output: $OUTPUT"

# perl gives the time limit: macOS has no `timeout` command. Background commands are off:
# `claude -p` does not exit while one is active, so a wait loop that never ends uses the full limit.
(cd "$REPO" && CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1 perl -e 'alarm shift; exec @ARGV' "$(( ${GENERATE_MINUTES:-30} * 60 ))" \
    claude -p "$PROMPT" \
        --model "${GENERATE_MODEL:-opus}" --effort "${GENERATE_EFFORT:-medium}" \
        --permission-mode acceptEdits \
        --add-dir "$OUTPUT" \
        --allowedTools Read Grep Glob Edit Write Skill \
            "Bash(git status:*)" "Bash(git diff:*)" "Bash(git log:*)" "Bash(git show:*)" "Bash(git merge-base:*)" \
            "Bash(ls:*)" "Bash(find:*)" "Bash(grep:*)" \
            "Bash(node .claude/skills/author-regression-test/scripts/related-tests.mjs:*)" \
            "Bash(pnpm mj test regression new:*)" "Bash(node .github/scripts/check-regression-suite.mjs:*)" \
        --disallowedTools "Bash(git commit:*)" "Bash(git push:*)" "Bash(docker:*)" \
        < /dev/null > "$OUTPUT/agent.log" 2>&1)
echo "  agent exit code: $?"

git -C "$REPO" status --short -- metadata-optional/regression-test > "$OUTPUT/changed-files.txt"
echo "  changed files: $(wc -l < "$OUTPUT/changed-files.txt" | tr -d ' ')"
[ -f "$OUTPUT/report.md" ] || { echo "  the agent wrote no report" >&2; exit 1; }
echo "  report: $OUTPUT/report.md"
