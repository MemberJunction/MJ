#!/bin/bash
# Test Runner Entrypoint
#
# Runs the regression suite end-to-end:
#   1. Forwards localhost:4200 → mjexplorer:4200 (secure context for Auth0)
#   2. Syncs application + test metadata
#   3. Seeds the test user + roles + apps + favorites via SQL safety-net
#   4. Pre-flight diagnostics (MJAPI, nginx, socat, Auth0)
#   5. Runs the regression test suite in parallel (N workers, shared browser contexts)
#   6. Extracts screenshots from DB
#   7. Generates markdown + HTML reports
#
# All non-trivial JavaScript lives in scripts/*.cjs — see scripts/lib/db.cjs
# for the shared mssql connection helper.
set -e

SCRIPTS=/app/docker/regression/scripts

# Map the documented credentials onto the variables the tests actually read.
#
# The 155 regression tests bind {{authUsername}}/{{authPassword}}, which resolve
# from MJ_TEST_VAR_*. The documented Mode A setup asks for TEST_UID/TEST_PWD in
# .env.test, and nothing connected the two — while compose declares each
# MJ_TEST_VAR_* as "${MJ_TEST_VAR_x:-}", so inside the container they were always
# present but empty. Every test therefore submitted blank credentials to Auth0.
# An explicitly-set MJ_TEST_VAR_* still wins; this only fills the gap.
if [ -z "${MJ_TEST_VAR_authUsername:-}" ] && [ -n "${TEST_UID:-}" ]; then
    export MJ_TEST_VAR_authUsername="$TEST_UID"
fi
if [ -z "${MJ_TEST_VAR_authPassword:-}" ] && [ -n "${TEST_PWD:-}" ]; then
    export MJ_TEST_VAR_authPassword="$TEST_PWD"
fi
if [ "${EXPLORER_AUTH_TYPE:-local}" = "local" ]; then
    : # Dev login: each test names its user in its auth binding; no credentials needed.
elif [ -z "${MJ_TEST_VAR_authUsername:-}" ] || [ -z "${MJ_TEST_VAR_authPassword:-}" ]; then
    echo "WARNING: no test credentials. Set TEST_UID/TEST_PWD (or MJ_TEST_VAR_authUsername/"
    echo "         MJ_TEST_VAR_authPassword) in .env.test, or every test will fail at login."
fi

# Register ComputerUseTestDriver with ClassFactory before the CLI runs.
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
echo "  MJ Regression Test Runner"
echo "  ─────────────────────────────────────────"
echo ""

# ─── 1. localhost proxy ──────────────────────────────────────────────────────
# auth0-spa-js only works on secure origins; browsers treat localhost as
# secure but not arbitrary hostnames like "mjexplorer". Forward
# localhost:4200 inside the test-runner container to Explorer. With dev login
# (EXPLORER_AUTH_TYPE=local, the default) the target is dev-auth-proxy in the
# MJAPI network, which logs each test in as its own user and passes all other
# requests to mjexplorer.
if [ "${EXPLORER_AUTH_TYPE:-local}" = "local" ]; then
    EXPLORER_UPSTREAM="mjapi:4200"
else
    EXPLORER_UPSTREAM="mjexplorer:4200"
fi
echo "Starting localhost proxy (localhost:4200 → ${EXPLORER_UPSTREAM})..."
socat TCP-LISTEN:4200,fork,reuseaddr "TCP:${EXPLORER_UPSTREAM}" &
SOCAT_PID=$!
sleep 1
curl -sf http://localhost:4200/ -o /dev/null \
    && echo "  ✓ localhost:4200 is reachable" \
    || echo "  ✗ localhost:4200 NOT reachable"
echo ""

# ─── 2. Application + test metadata ──────────────────────────────────────────
# Skipped entirely in bacpac mode: the imported DB is the customer's own, and
# the user supplies their suite via EXTRA_METADATA_DIRS (pushed in § 2b below).
# Seeding demo apps / the computeruse@ user / the standard 25 tests would be
# wrong against their data.
if [ -z "${BACPAC_FILE:-}" ]; then
# Application sync must run first so that the SQL user-setup can find all
# ApplicationEntity rows (with DefaultForNewUser=1) to create the matching
# UserApplicationEntity rows.
echo "Syncing application metadata..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="applications" 2>&1 || {
    echo "  WARNING: Application metadata sync failed"
}
echo ""

# Test-scoped metadata (docker/regression/test-metadata/: tags, the shared test user with its
# lists, views and notifications) is pushed by db-setup, with the test users, before MJAPI
# starts. This copy is the source of the conversation fixture below.
TEST_METADATA_DIR="$(mktemp -d)/test-metadata"
cp -R /app/test-metadata "$TEST_METADATA_DIR"

# ─── 3. SQL safety-net for test user + roles + apps + favorites ──────────────
# Guarantees the user + both roles exist before the browser authenticates,
# even if mj-sync fails. Also seeds dynamic example data (lists, favorites)
# that reference record IDs from the Open Apps' demo data (MoreCheese people and
# Committees meetings).
echo "Ensuring test user, roles, apps, and example data via SQL..."
node "$SCRIPTS/setup-test-user.cjs" 2>&1 || true
echo ""

# Communication logs a fresh DB never produces (T124). The integration connection
# for T120 is seeded earlier, in db-setup, before MJAPI caches its engine.
echo "Seeding sample communication logs..."
node "$SCRIPTS/seed-sample-data.cjs" communication 2>&1 || {
    echo "  WARNING: Communication log seed failed — T124 will see an empty log"
}
echo ""

# Conversation fixture — seeded AFTER the SQL safety-net above, because it
# resolves the test user by email. Seeds a conversation carrying a completed AI
# message so T100 can exercise the per-message action controls without sending a
# live message and waiting on a real model reply, plus T094's disposable target.
# Seeded in SQL, not pushed: see seed-conversations.cjs for why a push as the
# System user is refused.
echo "Seeding conversation fixture..."
CONVERSATION_FIXTURE="$TEST_METADATA_DIR/conversations/.conversations.json" node "$SCRIPTS/seed-conversations.cjs" 2>&1 || {
    echo "  WARNING: Conversation fixture seed failed — T100 will see an empty chat"
}
echo ""

# Clear the regression suite's baseline-seeded members BEFORE any test push:
# (a) makes the metadata suite-member push authoritative — the baseline seeds
# different PKs for six of the same (SuiteID,TestID) pairs, which would UQ-collide
# and roll back the whole member transaction; and (b) drops suite members holding
# an FK to a Computer Use test that the prune migration already removed
# during db-setup (migrations/v6/V202609181937__v6.2.x__Prune_Pre_Consolidation_ComputerUse_Tests.sql).
echo "Clearing baseline-seeded regression suite members..."
node "$SCRIPTS/clear-baseline-suite-members.cjs" 2>&1 || echo "  WARNING: suite-member clear failed (non-fatal)"
echo ""

# Sync test definitions + suite mapping. Tests must process before suites
# because suites reference tests by name.
# Default metadata/ tree: research-agent tests/suites only. The pre-consolidation
# T01-T25 are pruned by a migration during db-setup, not from here.
echo "Syncing test metadata..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="tests" 2>&1 || {
    echo "  WARNING: Test metadata sync failed"
}
echo ""
echo "Syncing test suites..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="test-suites" 2>&1 || {
    echo "  WARNING: Suite metadata sync failed"
}
echo ""

# Regression tests + suite live in the opt-in metadata-optional sibling root
# (kept out of the base instance, like integration-test). directoryOrder pushes
# tests before the suite so @lookup suite members resolve.
REGRESSION_META_DIR="$(prepare_metadata_dir "metadata-optional/regression-test")"
echo "Syncing regression tests + suite from ${REGRESSION_META_DIR}..."
node /app/packages/MJCLI/bin/run.js sync push --dir="$REGRESSION_META_DIR" 2>&1 || {
    echo "  WARNING: Regression metadata sync failed"
}
echo ""
fi  # end: standard (non-bacpac) metadata seeding

# ─── 2b. Extra metadata directories ──────────────────────────────────────────
# Optional: extra metadata directories pushed in addition to the MJ metadata.
# EXTRA_METADATA_DIRS=/app/byo-tests,/app/byo-suites would push two extra dirs
# of test + suite JSON before running the suite. Used by Mode D overlays that
# need to seed app-specific tests (e.g., the BYO example app) without making
# them part of the core MJ metadata.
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

# ─── 3b. Database snapshot ───────────────────────────────────────────────────
# Made one time, after all seeds and before the first test. rerun-from-snapshot.sh
# restores it, so that a repeat run on this stack starts from the same data.
echo "Database snapshot..."
node "$SCRIPTS/db-snapshot.cjs" create 2>&1 || echo "  WARNING: no snapshot — rerun-from-snapshot.sh cannot restore"
echo ""

# ─── 4. Pre-flight diagnostics ───────────────────────────────────────────────
# Probes MJAPI/nginx/socat/Auth0 + records a memory snapshot. Writes to
# /tmp/preflight.json (we move it into $RUN_DIR after creating it below).
echo "Running pre-flight diagnostics..."
node "$SCRIPTS/preflight-checks.cjs" 2>&1
echo ""

# ─── 4b. Archive destination pre-flight ─────────────────────────────────────
# When ARCHIVE_DB_DATABASE is set, validate the destination MJ instance up
# front so we fail fast (~5s) instead of discovering misconfiguration after
# the 10-minute suite. Tracks success in ARCHIVE_PREFLIGHT_OK so § 8 below can
# decide whether to attempt the push.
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

# Each run writes into its own timestamped folder so runs don't overwrite
# each other. Structure:
#   test-results/run-YYYYMMDDTHHMMSSZ/{results.json,report.md,report.html,
#                                     diagnostics.json,preflight.json,
#                                     screenshots/}
# A "latest" symlink always points at the most recent run.
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
RUN_DIR="/app/test-results/run-${TIMESTAMP}"
mkdir -p "$RUN_DIR/screenshots"
echo "Run directory: $RUN_DIR"
echo ""

# Move pre-flight diagnostics into the run directory.
[ -f /tmp/preflight.json ] && mv /tmp/preflight.json "$RUN_DIR/preflight.json"

# ─── 5. Background health monitor ────────────────────────────────────────────
# Probes MJAPI/nginx/socat every 10s, writes diagnostics.json into RUN_DIR.
echo "Starting background health monitor..."
RUN_DIR="$RUN_DIR" node "$SCRIPTS/health-monitor.cjs" &
MONITOR_PID=$!
echo "  Health monitor PID: $MONITOR_PID"
echo ""

# ─── 6. Run the suite ────────────────────────────────────────────────────────
# Disable set -e so we can capture screenshots + reports on failure.
#
# TEST_SUITE_NAME defaults to "MJ Explorer Regression Suite" but Mode D
# overlays (e.g., the BYO example app) override this to point at their own
# suite — e.g., TEST_SUITE_NAME="BYO Regression Suite".
WORKERS=${MAX_PARALLEL_WORKERS:-4}
SUITE_NAME="${TEST_SUITE_NAME:-MJ Explorer Regression Suite}"

# Optional world-manifest.json variable substitution (fails closed on invalid manifest or unknown {{world.*}} keys).
if [ -n "${WORLD_MANIFEST_PATH:-}" ]; then
    SUITE_NAME="$(node "$WORLD_VARS_HELPER" --world-manifest "${WORLD_MANIFEST_PATH}" --input "${SUITE_NAME}")"
fi
echo "Running '${SUITE_NAME}' (${WORKERS} parallel workers)..."

# Optional --oracles-module arg (Phase 5). Lets BYO Mode D / Mode C adopters
# ship custom IOracle implementations alongside their tests.
ORACLES_ARGS=()
if [ -n "${ORACLES_MODULE:-}" ]; then
    if [ -f "$ORACLES_MODULE" ]; then
        ORACLES_ARGS=(--oracles-module "$ORACLES_MODULE")
        echo "  Custom oracle module: $ORACLES_MODULE"
    else
        echo "  WARNING: ORACLES_MODULE=$ORACLES_MODULE not found — skipping"
    fi
fi

# SCRIPTED_LOGIN=true logs in one time with a script and starts each browser context
# from that session. Replay scripts need this: with no model in the run, nothing
# else logs in. When the login fails, each worker logs in for itself as before.
if [ "${SCRIPTED_LOGIN:-false}" = "true" ] && [ -z "${MJ_TEST_AUTH_STATE_FILE:-}" ]; then
    echo "Logging in one time for all browser contexts..."
    if NODE_OPTIONS= node "$SCRIPTS/login-once.cjs" /tmp/mj-auth-state.json; then
        export MJ_TEST_AUTH_STATE_FILE=/tmp/mj-auth-state.json
    else
        echo "  WARNING: scripted login failed — each worker logs in for itself"
    fi
fi

# TEST_NAMES (JSON array or legacy comma-separated exact test names) runs only those tests of the suite.
source "$SCRIPTS/lib/test-names.sh"
build_test_name_args

set +e
node /app/packages/MJCLI/bin/run.js test suite --name "${SUITE_NAME}" \
    --format json \
    --output "$RUN_DIR/results.json" \
    --parallel \
    --max-parallel "$WORKERS" \
    "${ORACLES_ARGS[@]}" \
    "${TEST_ARGS[@]}"
EXIT_CODE=$?
set -e

# Stop the health monitor.
echo ""
echo "Stopping health monitor..."
kill $MONITOR_PID 2>/dev/null
wait $MONITOR_PID 2>/dev/null || true

# ─── 7. Extract screenshots + generate reports ───────────────────────────────
echo ""
echo "Extracting screenshots..."
RUN_DIR="$RUN_DIR" node "$SCRIPTS/extract-screenshots.cjs" 2>&1 \
    || echo "  WARNING: Screenshot extraction failed"

echo ""
echo "Generating markdown report..."
RUN_DIR="$RUN_DIR" node "$SCRIPTS/generate-md-report.cjs" 2>&1

echo ""
echo "Generating HTML screenshot gallery..."
RUN_DIR="$RUN_DIR" TIMESTAMP="$TIMESTAMP" node "$SCRIPTS/generate-html-report.cjs" 2>&1

# ─── 8. Optional archive: pull this suite-run + children + push to archive MJ ─
# Shared with the remote entrypoint — see scripts/archive-run.sh for the full
# env-var contract. Sourced so it runs in this shell with RUN_DIR / SCRIPTS /
# ARCHIVE_PREFLIGHT_OK / TEST_SUITE_NAME / EXTRA_METADATA_DIRS already set.
source "$SCRIPTS/archive-run.sh"

# Maintain a "latest" symlink pointing at this run's directory.
# `mj test compare --from-json docker/regression/test-results` discovers
# all run-* folders automatically (no need to reference "latest" explicitly).
ln -sfn "run-${TIMESTAMP}" /app/test-results/latest \
    || echo "  WARNING: Could not create latest symlink"

echo ""
echo "Run directory: $RUN_DIR"
echo "  results.json       → $RUN_DIR/results.json"
echo "  report.md          → $RUN_DIR/report.md"
echo "  report.html        → $RUN_DIR/report.html  (open in a browser)"
echo "  screenshots/       → $RUN_DIR/screenshots/"
echo "  diagnostics.json   → $RUN_DIR/diagnostics.json  (health monitor log)"
echo "  preflight.json     → $RUN_DIR/preflight.json    (pre-flight checks)"
echo "  latest symlink     → /app/test-results/latest → run-${TIMESTAMP}"
exit $EXIT_CODE
