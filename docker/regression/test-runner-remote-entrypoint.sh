#!/bin/bash
# Test Runner Entrypoint — REMOTE-TARGET MODE
#
# Used when the test-runner targets a remote URL (Mode B/C/D) instead of the
# local 5-container MJ stack. Strips everything that assumes a local DB:
#   - localhost socat shim (target is reachable directly at MJ_TEST_VAR_baseUrl)
#   - mj sync push for applications/test-user/tests/suites
#   - setup-test-user.cjs (no local DB to provision)
#
# Still does:
#   - Run the regression suite (variable-templated via MJ_TEST_VAR_*)
#   - Extract screenshots (uses the LOCAL ephemeral docker DB for TestRunOutput)
#   - Generate markdown + HTML reports
#   - Optional archive push to a destination MJ instance
#
# Required env vars (set by load-target-profile.cjs on the host):
#   MJ_TEST_VAR_baseUrl       — target app URL ({{baseUrl}} substitution)
#   MJ_TEST_VAR_allowedDomains — JSON array string for {{allowedDomains}}
#   TEST_SUITE_NAME           — suite to execute (e.g. "MJ Explorer Regression Suite")
#
# Optional:
#   MJ_TEST_VAR_authUsername / authPassword / authDomains
#   EXTRA_METADATA_DIRS       — comma-separated dirs of test/suite JSON to push
#   ARCHIVE_DB_DATABASE       — destination DB for the archive flow (+ ARCHIVE_DB_*)
#
set -e

SCRIPTS=/app/docker/regression/scripts

export NODE_OPTIONS="--import /app/bootstrap.mjs"

# Optional world-manifest.json validation & env substitution (fails closed on invalid manifest
# or unknown {{world.*}} keys; completely inert when WORLD_MANIFEST_PATH is unset).
WORLD_VARS_HELPER="$SCRIPTS/lib/world-vars.mjs"
WORLD_SUB_TMP=""
if [ -n "${WORLD_MANIFEST_PATH:-}" ]; then
    echo "Validating world manifest: ${WORLD_MANIFEST_PATH}"
    node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --validate
    if [ -n "${MJ_TEST_VAR_baseUrl:-}" ]; then
        MJ_TEST_VAR_baseUrl="$(node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --input "${MJ_TEST_VAR_baseUrl}")"
        export MJ_TEST_VAR_baseUrl
    fi
    if [ -n "${TEST_SUITE_NAME:-}" ]; then
        TEST_SUITE_NAME="$(node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --input "${TEST_SUITE_NAME}")"
        export TEST_SUITE_NAME
    fi
    if [ -n "${TEST_NAMES:-}" ]; then
        TEST_NAMES="$(node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --input "${TEST_NAMES}")"
        export TEST_NAMES
    fi
    WORLD_SUB_TMP="$(mktemp -d)"
fi

prepare_metadata_dir() {
    local src_dir="$1"
    if [ -n "${WORLD_MANIFEST_PATH:-}" ]; then
        local out_dir
        out_dir="$(mktemp -d -p "$WORLD_SUB_TMP")" || return 1
        node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --dir "$src_dir" --out-dir "$out_dir" >/dev/null || return 1
        echo "$out_dir"
    else
        echo "$src_dir"
    fi
}

echo ""
echo "  MJ Regression Test Runner — REMOTE TARGET MODE"
echo "  ─────────────────────────────────────────────────"
echo "  Target: ${TARGET_PROFILE_NAME:-<unnamed>} (${TARGET_PROFILE_KIND:-unknown kind})"
echo "  Base URL: ${MJ_TEST_VAR_baseUrl:-<not set>}"
echo "  Suite: ${TEST_SUITE_NAME:-<not set>}"
echo ""

# ─── Sanity checks ───────────────────────────────────────────────────────────
if [ -z "${MJ_TEST_VAR_baseUrl:-}" ]; then
    echo "✗ FATAL: MJ_TEST_VAR_baseUrl is not set."
    echo "         Did you forget to pass --target=path/to/target.json?"
    exit 1
fi
if [ -z "${TEST_SUITE_NAME:-}" ]; then
    echo "✗ FATAL: TEST_SUITE_NAME is not set. Either add 'suite' to the target"
    echo "         profile JSON or export TEST_SUITE_NAME directly."
    exit 1
fi

# ─── 1. Test metadata sync (suite definition must exist in the LOCAL DB) ─────
# Even in remote-target mode the test-runner needs a local DB to record
# TestRun/TestRunOutput rows. The MJ stack in Mode B/C/D is NOT running, so
# the runner uses an existing remote DB via its mj.config.cjs (typically the
# same DB as the target's archive destination, or a dedicated runs DB).
#
# Tests + suites still need to be pushed to that DB so `mj test suite --name`
# resolves the suite. If EXTRA_METADATA_DIRS is set, push those too.
echo "Syncing test metadata to results DB..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="tests" 2>&1 || {
    echo "  WARNING: Test metadata sync failed"
}
echo ""

echo "Syncing test suites to results DB..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="test-suites" 2>&1 || {
    echo "  WARNING: Suite metadata sync failed"
}
echo ""

# The MJ Explorer Regression Suite and its tests live in the opt-in
# metadata-optional sibling root, so `--include=test-suites` above no longer
# reaches them. Push that root too, otherwise `mj test suite --name` cannot
# resolve the default suite in remote mode.
REGRESSION_META_DIR="$(prepare_metadata_dir "metadata-optional/regression-test")"
echo "Syncing regression tests + suite to results DB from ${REGRESSION_META_DIR}..."
node /app/packages/MJCLI/bin/run.js sync push --dir="$REGRESSION_META_DIR" 2>&1 || {
    echo "  WARNING: Regression metadata sync failed"
}
echo ""

if [ -n "${EXTRA_METADATA_DIRS:-}" ]; then
    IFS=',' read -ra EXTRA_DIRS <<< "$EXTRA_METADATA_DIRS"
    for EXTRA_DIR in "${EXTRA_DIRS[@]}"; do
        EXTRA_DIR_TRIMMED="$(echo "$EXTRA_DIR" | xargs)"
        if [ -d "$EXTRA_DIR_TRIMMED" ]; then
            PUSH_EXTRA_DIR="$(prepare_metadata_dir "$EXTRA_DIR_TRIMMED")"
            echo "Syncing extra metadata from $PUSH_EXTRA_DIR..."
            node /app/packages/MJCLI/bin/run.js sync push --dir="$PUSH_EXTRA_DIR" 2>&1 || {
                echo "  WARNING: Extra metadata sync from $PUSH_EXTRA_DIR failed"
            }
            echo ""
        else
            echo "  WARNING: EXTRA_METADATA_DIRS entry not found: $EXTRA_DIR_TRIMMED"
        fi
    done
fi

# ─── 1b. Archive destination pre-flight ─────────────────────────────────────
# Mirrors § 4b of test-runner-entrypoint.sh. Fails fast (~5s) if the destination
# is misconfigured, rather than discovering it after the suite finishes.
ARCHIVE_PREFLIGHT_OK=0
if [ -n "${ARCHIVE_DB_DATABASE:-}" ]; then
    echo "Running archive destination pre-flight..."
    if node "$SCRIPTS/archive-preflight.cjs" 2>&1; then
        ARCHIVE_PREFLIGHT_OK=1
    else
        echo "  Archive destination pre-flight FAILED — the archive step will be skipped."
        echo "  Fix the issues above and re-run, or unset ARCHIVE_DB_DATABASE to disable archiving."
    fi
    echo ""
fi

# ─── 2. Per-run output directory ─────────────────────────────────────────────
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
RUN_DIR="/app/test-results/run-${TIMESTAMP}"
mkdir -p "$RUN_DIR/screenshots"
echo "Run directory: $RUN_DIR"
echo ""

# ─── 3. Run the suite ────────────────────────────────────────────────────────
WORKERS=${MAX_PARALLEL_WORKERS:-4}
echo "Running '${TEST_SUITE_NAME}' (${WORKERS} parallel workers) against ${MJ_TEST_VAR_baseUrl}..."

# Optional --oracles-module arg threaded through from the target profile's
# `oraclesModule` field. Lets Mode C adopters plug app-specific IOracle
# implementations without touching TestingFramework.
ORACLES_ARGS=()
if [ -n "${ORACLES_MODULE:-}" ]; then
    if [ -f "$ORACLES_MODULE" ]; then
        ORACLES_ARGS=(--oracles-module "$ORACLES_MODULE")
        echo "  Custom oracle module: $ORACLES_MODULE"
    else
        echo "  WARNING: ORACLES_MODULE=$ORACLES_MODULE not found — skipping"
    fi
fi

# TEST_NAMES (JSON array or legacy comma-separated exact test names) runs only those tests of the suite.
source "$SCRIPTS/lib/test-names.sh"
build_test_name_args

set +e
node /app/packages/MJCLI/bin/run.js test suite --name "${TEST_SUITE_NAME}" \
    --format json \
    --output "$RUN_DIR/results.json" \
    --parallel \
    --max-parallel "$WORKERS" \
    "${ORACLES_ARGS[@]}" \
    "${TEST_ARGS[@]}"
EXIT_CODE=$?
set -e

# ─── 4. Extract screenshots + generate reports ───────────────────────────────
echo ""
echo "Extracting screenshots..."
RUN_DIR="$RUN_DIR" node "$SCRIPTS/extract-screenshots.cjs" 2>&1 \
    || echo "  WARNING: Screenshot extraction failed"

echo ""
echo "Generating markdown report..."
RUN_DIR="$RUN_DIR" node "$SCRIPTS/generate-md-report.cjs" 2>&1

echo ""
echo "Generating HTML report..."
RUN_DIR="$RUN_DIR" TIMESTAMP="$TIMESTAMP" node "$SCRIPTS/generate-html-report.cjs" 2>&1

# ─── 5. Optional archive ─────────────────────────────────────────────────────
# Shared with the full-stack entrypoint — see scripts/archive-run.sh for the
# full env-var contract. Sourced so it runs in this shell with RUN_DIR /
# SCRIPTS / ARCHIVE_PREFLIGHT_OK / TEST_SUITE_NAME / EXTRA_METADATA_DIRS set.
source "$SCRIPTS/archive-run.sh"

# ─── 6. Latest symlink ───────────────────────────────────────────────────────
ln -sfn "run-${TIMESTAMP}" /app/test-results/latest \
    || echo "  WARNING: Could not create latest symlink"

echo ""
echo "Run directory: $RUN_DIR"
echo "  results.json       → $RUN_DIR/results.json"
echo "  report.md          → $RUN_DIR/report.md"
echo "  report.html        → $RUN_DIR/report.html  (open in a browser)"
echo "  screenshots/       → $RUN_DIR/screenshots/"
echo "  latest symlink     → /app/test-results/latest → run-${TIMESTAMP}"
exit $EXIT_CODE
