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

# Helper: provision dedicated SQL Server logins for default-on native DB RLS:
#   - mj_rls_codegen (db_owner + mj_rls_bypass) for `mj codegen`
#   - mj_api_svc     (non-exempt runtime login: schema DML/EXECUTE/VIEW DEFINITION + cdp_* roles) for `mjapi`
provision_rls_logins() {
    node -e '
        const sql = require("mssql");
        (async () => {
            const pool = await sql.connect({
                server: process.env.DB_HOST || "sqlserver",
                port: parseInt(process.env.DB_PORT || "1433", 10),
                user: process.env.DB_USERNAME || "sa",
                password: process.env.DB_PASSWORD,
                database: "master",
                options: { trustServerCertificate: true, encrypt: false },
            });
            const dbName = (process.env.DB_DATABASE || "MemberJunction_Test").replace(/]/g, "]]");
            const apiPass = (process.env.MJ_API_DB_PASSWORD || process.env.DB_PASSWORD || "TestPassword123!").replace(/\x27/g, "\x27\x27");
            const cgPass = (process.env.CODEGEN_DB_PASSWORD || process.env.DB_PASSWORD || "TestPassword123!").replace(/\x27/g, "\x27\x27");
            await pool.request().batch(`
                IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N\x27mj_rls_codegen\x27)
                    CREATE LOGIN [mj_rls_codegen] WITH PASSWORD = N\x27${cgPass}\x27, CHECK_POLICY = OFF;
                IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N\x27mj_api_svc\x27)
                    CREATE LOGIN [mj_api_svc] WITH PASSWORD = N\x27${apiPass}\x27, CHECK_POLICY = OFF;
            `);
            await pool.request().batch(`
                USE [${dbName}];
                IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N\x27mj_rls_codegen\x27)
                    CREATE USER [mj_rls_codegen] FOR LOGIN [mj_rls_codegen];
                ALTER ROLE [db_owner] ADD MEMBER [mj_rls_codegen];
                IF DATABASE_PRINCIPAL_ID(N\x27mj_rls_bypass\x27) IS NOT NULL
                    ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_codegen];
                IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N\x27mj_api_svc\x27)
                    CREATE USER [mj_api_svc] FOR LOGIN [mj_api_svc];
                IF SCHEMA_ID(N\x27__mj\x27) IS NOT NULL
                    GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[__mj] TO [mj_api_svc];
                IF SCHEMA_ID(N\x27AssociationDemo\x27) IS NOT NULL
                    GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[AssociationDemo] TO [mj_api_svc];
                IF DATABASE_PRINCIPAL_ID(N\x27cdp_UI\x27) IS NOT NULL ALTER ROLE [cdp_UI] ADD MEMBER [mj_api_svc];
                IF DATABASE_PRINCIPAL_ID(N\x27cdp_Developer\x27) IS NOT NULL ALTER ROLE [cdp_Developer] ADD MEMBER [mj_api_svc];
                IF DATABASE_PRINCIPAL_ID(N\x27cdp_Integration\x27) IS NOT NULL ALTER ROLE [cdp_Integration] ADD MEMBER [mj_api_svc];
            `);
            await pool.close();
        })().catch(e => { console.error(e); process.exit(1); });
    '
}

# Runs a command as the RLS bypass login. `sa` maps to dbo, which is not a member of
# mj_rls_bypass, so the CLI refuses `sa` once RLS policies exist and its SQL goes through them.
as_rls_bypass() {
    DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
        CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" "$@"
}

# Gives mj_api_svc the same rights on each Open App schema (a schema that holds an MJ entity)
# that provision_rls_logins gives it on __mj.
grant_api_app_schemas() {
    as_rls_bypass node -e '
        const sql = require("mssql");
        (async () => {
            const pool = await sql.connect({
                server: process.env.DB_HOST || "sqlserver",
                port: parseInt(process.env.DB_PORT || "1433", 10),
                user: process.env.DB_USERNAME,
                password: process.env.DB_PASSWORD,
                database: process.env.DB_DATABASE || "MemberJunction_Test",
                options: { trustServerCertificate: true, encrypt: false },
            });
            const rows = (await pool.request().query(`
                SELECT DISTINCT SchemaName FROM [__mj].[Entity]
                WHERE SchemaName <> N\x27__mj\x27 AND SCHEMA_ID(SchemaName) IS NOT NULL`)).recordset;
            for (const { SchemaName } of rows) {
                const schema = SchemaName.replace(/]/g, "]]");
                await pool.request().batch(
                    `GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[${schema}] TO [mj_api_svc];`);
            }
            console.log(`  mj_api_svc has rights on ${rows.length} app schemas`);
            await pool.close();
        })().catch(e => { console.error(e); process.exit(1); });
    '
}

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
        provision_rls_logins
        DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
            CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
            node /app/packages/MJCLI/bin/run.js migrate
        provision_rls_logins
        echo "  ✓ Migrations complete"
        echo ""

        echo "Step 3: Running CodeGen (regenerate views/procs/metadata to match current code)..."
        DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
            CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
            node /app/packages/MJCLI/bin/run.js codegen
        echo "  ✓ CodeGen complete"
        echo ""
    else
        provision_rls_logins
        echo "Step 2-3: Upgrade disabled (BACPAC_UPGRADE=false) — using imported DB as-is"
        echo ""
    fi

    # Computer Use controller/judge prompts must exist in the tested DB for the
    # test engine to run. Non-fatal: an as-is current-version bacpac may already
    # carry them. Prompt models refer to AI models and AI configurations by name,
    # and prompts refer to prompt categories by name (e.g. Inbox), so those go in the same push.
    echo "Step 4: Syncing prompts metadata (Computer Use controller/judge templates)..."
    DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
        CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
        node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="ai-models,ai-configurations,prompt-categories,prompts" 2>&1 || {
        echo "  WARNING: Prompts metadata sync failed — Computer Use prompts may be stale/missing"
    }
    echo "Step 4b: Syncing agent metadata (Flow Workflow Base Template and shipped agents)..."
    DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
        CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
        node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="ai-modalities,artifact-types,action-categories,actions,agent-categories,agent-request-types,ai-agent-channels,agent-types,agent-step-types,client-tool-definitions,rubric-scales,rubrics,rubric-publications,agents,ai-skills,ai-agent-skills" 2>&1 || {
        echo "  WARNING: Agent metadata sync failed — shipped Flow templates and agents may be stale/missing"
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
provision_rls_logins
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js migrate
provision_rls_logins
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
as_rls_bypass node /app/packages/MJCLI/bin/run.js codegen
echo "  ✓ CodeGen complete"
echo ""

# Step 3b: Open Apps — schemas, migrations (with their data) and app records. The database
# is new on every `up`, so no app is installed yet. An empty open-apps.json does nothing.
echo "Step 3b: Installing the database step of the pinned Open Apps..."
as_rls_bypass node "$SCRIPTS/open-apps.cjs" database
grant_api_app_schemas
echo "  ✓ Open Apps database step complete"
echo ""

# Step 4: Sync authorization, application, and view-type metadata
echo "Step 4a: Syncing authorization metadata..."
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="authorizations,authorization-roles" 2>&1 || {
    echo "  WARNING: Authorization metadata sync failed — role-gated nav items may be hidden"
}
echo "  ✓ Authorization metadata sync complete"

echo "Step 4b: Syncing application and view-type metadata..."
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="applications,view-types" 2>&1 || {
    echo "  WARNING: Application/view-type metadata sync failed — apps or view types may be limited"
}
echo "  ✓ Application and view-type metadata sync complete"
echo ""

# Step 5: Sync prompts metadata
# Migration-seeded prompt records become stale as soon as a .template.md file
# changes. Re-pushing here ensures the regression run uses the current
# templates (e.g., new Computer Use action types). Prompt models refer to AI
# models and AI configurations by name, and prompts refer to prompt categories
# by name (e.g., Inbox), so those go in the same push.
echo "Step 5: Syncing prompts metadata (refreshes Computer Use controller/judge templates)..."
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="ai-models,ai-configurations,prompt-categories,prompts" 2>&1 || {
    echo "  WARNING: Prompts metadata sync failed — Computer Use prompts may be stale"
}
echo "  ✓ Prompts metadata sync complete"
echo ""

# Step 5b: Sync agent metadata so shipped Flow templates (e.g., Flow Workflow Base Template)
# and agent definitions exist for non-admin workflow instantiation and chat tests.
echo "Step 5b: Syncing agent metadata (Flow Workflow Base Template and shipped agents)..."
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js sync push --dir=metadata --include="ai-modalities,artifact-types,action-categories,actions,agent-categories,agent-request-types,ai-agent-channels,agent-types,agent-step-types,client-tool-definitions,rubric-scales,rubrics,rubric-publications,agents,ai-skills,ai-agent-skills" 2>&1 || {
    echo "  WARNING: Agent metadata sync failed — shipped Flow templates and agents may be stale"
}
echo "  ✓ Agent metadata sync complete"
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
as_rls_bypass node /app/packages/MJCLI/bin/run.js sync push --dir="$TEST_METADATA_DIR" --include="tags,companies,skills,employees,users" 2>&1 || {
    echo "  WARNING: Test user metadata sync failed — the SQL setup still makes the user"
}
as_rls_bypass node "$SCRIPTS/fix-employee-bcmids.cjs" 2>&1
# Not fatal for the shared user: the metadata push above also makes it.
as_rls_bypass node "$SCRIPTS/setup-test-user.cjs" 2>&1 || true
as_rls_bypass node "$SCRIPTS/setup-per-test-users.cjs"
as_rls_bypass node "$SCRIPTS/setup-lane-user.cjs"
echo "  ✓ Test users ready"
echo ""

echo "  ═══════════════════════════════════════════"
echo "  Database setup complete!"
echo "  Database: $DB_NAME"
echo "  Schema: __mj (MJ core) + the Open Apps in open-apps.json (demo data)"
echo "  ═══════════════════════════════════════════"
echo ""
