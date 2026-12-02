#!/bin/bash
# Database Setup Entrypoint — One-Shot Init Container
#
# Two modes:
#   • Bacpac mode (BACPAC_FILE set): import a real MJ database via SqlPackage,
#     optionally upgrade it (migrate + codegen) to the current build, push the
#     Computer Use prompts. The user supplies their own suite via the
#     test-runner's EXTRA_METADATA_DIRS. See scripts/import-bacpac.cjs.
#   • Standard mode (default): build the DB from scratch, as below.
#
# Standard mode runs sequentially, then exits. Steps must run in order because
# each one assumes the previous one has succeeded:
#
#   1. CREATE DATABASE (scripts/bootstrap-db.cjs)
#   2. Run Flyway migrations (`mj migrate`)
#   3. Run CodeGen (`mj codegen`)
#   3b. Database step of the Open Apps in open-apps.json (`mj app install
#       --database-only`, via scripts/open-apps.cjs). The images ran the package step.
#       The demo data (MoreCheese and its BizApps dependencies) comes from here, so
#       every seed that reads app data runs after this step.
#   4. Push application metadata (the baseline migration only seeds 2 of ~20)
#   5. Push prompt metadata (refreshes Computer Use controller/judge templates
#      if their .template.md files have changed)
#   6. Seed the sample integration connection
#   7. Create the test users: the shared one and one for each regression test
#
# Inline JavaScript steps live in scripts/*.cjs — see scripts/lib/db.cjs for
# the shared mssql connection helper.
#
# Exits 0 on success, non-zero on any failure.
set -e

SCRIPTS=/app/docker/regression/scripts

echo ""
echo "  MJ Database Setup"
echo "  ─────────────────────────────────────────"
echo ""

DB_NAME="${DB_DATABASE:-MemberJunction_Test}"

if [ -n "${BACPAC_FILE:-}" ]; then
    # ─── Bacpac mode ─────────────────────────────────────────────────────────
    # Import a real MJ database instead of building from scratch. The user
    # supplies their own test suite (EXTRA_METADATA_DIRS, pushed by the
    # test-runner), so we skip the Open Apps + the standard app/test seeding.
    echo "Step 1: Importing bacpac (BACPAC_FILE=$BACPAC_FILE)..."
    node "$SCRIPTS/import-bacpac.cjs"
    echo ""

    if [ "${BACPAC_UPGRADE:-true}" != "false" ]; then
        # Skyway baselineOnMigrate + the imported flyway_schema_history means
        # migrate applies only versions newer than the bacpac's state, bringing
        # the schema up to the current MJ build that Explorer/MJAPI expect.
        echo "Step 2: Upgrading imported DB — running MJ migrations..."
        node /app/packages/MJCLI/bin/run.js migrate
        echo "  ✓ Migrations complete"
        echo ""

        echo "Step 3: Running CodeGen (regenerate views/procs/metadata to match current code)..."
        node /app/packages/MJCLI/bin/run.js codegen
        echo "  ✓ CodeGen complete"
        echo ""
    else
        echo "Step 2-3: Upgrade disabled (BACPAC_UPGRADE=false) — using imported DB as-is"
        echo ""
    fi

    # Computer Use controller/judge prompts must exist in the tested DB for the
    # test engine to run. Non-fatal: an as-is current-version bacpac may already
    # carry them.
    echo "Step 4: Syncing prompts metadata (Computer Use controller/judge templates)..."
    node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="prompts" 2>&1 || {
        echo "  WARNING: Prompts metadata sync failed — Computer Use prompts may be stale/missing"
    }
    echo ""

    echo "  ═══════════════════════════════════════════"
    echo "  Database setup complete (bacpac mode)!"
    echo "  Database: $DB_NAME (imported from $BACPAC_FILE)"
    echo "  Upgrade:  ${BACPAC_UPGRADE:-true}"
    echo "  ═══════════════════════════════════════════"
    echo ""
    exit 0
fi

# ─── Standard mode (build from scratch) ──────────────────────────────────────
# Step 1: CREATE DATABASE
echo "Step 1: Creating database..."
node "$SCRIPTS/bootstrap-db.cjs"
echo ""

# Step 2: MJ Flyway migrations
echo "Step 2: Running MJ migrations..."
node /app/packages/MJCLI/bin/run.js migrate
echo "  ✓ Migrations complete"
echo ""

# Step 3: CodeGen — generates entity classes, views, stored procedures, and
# the matching EntityField metadata rows.
# CodeGen handles the __mj_CreatedAt/__mj_UpdatedAt/__mj_DeletedAt EntityField
# rows itself via ensureSpecialDateEntityFieldsExist (see CodeGenLib's
# manage-metadata.ts) — no post-codegen patching is required. The Open Apps'
# schemas are in excludeSchemas, so CodeGen does not touch them; their entity
# classes and forms ship in the app packages.
echo "Step 3: Running CodeGen..."
node /app/packages/MJCLI/bin/run.js codegen
echo "  ✓ CodeGen complete"
echo ""

# Step 3b: Open Apps — schemas, migrations (with their data) and app records. The database
# is new on every `up`, so no app is installed yet. An empty open-apps.json does nothing.
echo "Step 3b: Installing the database step of the pinned Open Apps..."
node "$SCRIPTS/open-apps.cjs" database
echo "  ✓ Open Apps database step complete"
echo ""

# Step 4: Sync application metadata (baseline migration only seeds 2 of ~20 apps)
echo "Step 4: Syncing application metadata..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="applications" 2>&1 || {
    echo "  WARNING: Application metadata sync failed — apps may be limited"
}
echo "  ✓ Application metadata sync complete"
echo ""

# Step 5: Sync prompts metadata
# Migration-seeded prompt records become stale as soon as a .template.md file
# changes. Re-pushing here ensures the regression run uses the current
# templates (e.g., new Computer Use action types).
echo "Step 5: Syncing prompts metadata (refreshes Computer Use controller/judge templates)..."
node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="prompts" 2>&1 || {
    echo "  WARNING: Prompts metadata sync failed — Computer Use prompts may be stale"
}
echo "  ✓ Prompts metadata sync complete"
echo ""

# Step 6: Seed an integration connection with entity/field maps (T120). Runs here,
# before MJAPI starts, because the Integrations app reads IntegrationEngineBase —
# which MJAPI caches, so rows inserted after it loads stay invisible.
echo "Step 6: Seeding sample integration connection..."
node "$SCRIPTS/seed-sample-data.cjs" integration 2>&1 || {
    echo "  WARNING: Integration seed failed — T120 will see an empty Integrations app"
}
echo ""

# Step 7: Test users. MJAPI reads the users one time at start, and dev login finds a user
# only in that cache, so every test's user is made here and not in the test-runner.
# The shared test user comes first: its lists are the source of the per-test list copies.
# The push runs from a writable copy, because it writes primaryKey/sync blocks into its files.
echo "Step 7: Creating the test users..."
TEST_METADATA_DIR="$(mktemp -d)/test-metadata"
cp -R /app/test-metadata "$TEST_METADATA_DIR"
node /app/packages/MJCLI/bin/run.js sync push --dir="$TEST_METADATA_DIR" --include="tags,companies,skills,employees,users" 2>&1 || {
    echo "  WARNING: Test user metadata sync failed — the SQL setup still makes the user"
}
node "$SCRIPTS/fix-employee-bcmids.cjs" 2>&1
node "$SCRIPTS/setup-test-user.cjs" 2>&1
node "$SCRIPTS/setup-per-test-users.cjs"
node "$SCRIPTS/setup-lane-user.cjs"
echo "  ✓ Test users ready"
echo ""

echo "  ═══════════════════════════════════════════"
echo "  Database setup complete!"
echo "  Database: $DB_NAME"
echo "  Schema: __mj (MJ core) + the Open Apps in open-apps.json (demo data)"
echo "  ═══════════════════════════════════════════"
echo ""
