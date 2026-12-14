#!/bin/bash
# Form Generator Entrypoint — One-Shot CodeGen Container
#
# Runs the same DB bring-up as db-setup (create DB, run Flyway migrations)
# and then runs `mj codegen` to generate Angular entity-form components into a
# host bind-mount. It does not install the Open Apps: their entity classes and
# forms ship in the app packages, so the output covers MJ's own schema only.
#
# The compose file mounts:
#   ./.docker-generated/MJExplorer-forms → /app/packages/MJExplorer/src/app/generated
#
# So codegen's `Angular` output (configured in mj.config.cjs to write to
# ./packages/MJExplorer/src/app/generated) ends up on the host where the
# explorer build's `COPY` can overlay it.
#
# This service runs OUTSIDE the regular regression run (compose profile:
# gen-forms). After it exits the stack is torn down with `down -v`, so the
# populated DB does not leak into the regression run.
set -e

SCRIPTS=/app/docker/regression/scripts

echo ""
echo "  MJ Form Generator (codegen for entity forms)"
echo "  ─────────────────────────────────────────"
echo ""

# Step 1: CREATE DATABASE
echo "Step 1: Creating database..."
node "$SCRIPTS/bootstrap-db.cjs"
echo ""

echo "Step 2: Running MJ migrations..."
node /app/packages/MJCLI/bin/run.js migrate
# Provision dedicated non-dbo bypass login (`mj_rls_codegen`) in db_owner + mj_rls_bypass so
# `mj codegen` passes CheckCLILoginRLSExemption under default-on native DB RLS.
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
        const cgPass = (process.env.CODEGEN_DB_PASSWORD || process.env.DB_PASSWORD || "TestPassword123!").replace(/\x27/g, "\x27\x27");
        await pool.request().batch(`
            IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N\x27mj_rls_codegen\x27)
                CREATE LOGIN [mj_rls_codegen] WITH PASSWORD = N\x27${cgPass}\x27, CHECK_POLICY = OFF;
        `);
        await pool.request().batch(`
            USE [${dbName}];
            IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N\x27mj_rls_codegen\x27)
                CREATE USER [mj_rls_codegen] FOR LOGIN [mj_rls_codegen];
            ALTER ROLE [db_owner] ADD MEMBER [mj_rls_codegen];
            IF DATABASE_PRINCIPAL_ID(N\x27mj_rls_bypass\x27) IS NOT NULL
                ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_codegen];
        `);
        await pool.close();
    })().catch(e => { console.error(e); process.exit(1); });
'
echo "  ✓ Migrations complete"
echo ""

# Codegen writes Angular entity-form components into
# ./packages/MJExplorer/src/app/generated/, which is bind-mounted to
# ./.docker-generated/MJExplorer-forms/ on the host. That's the whole point
# of this container.
echo "Step 3: Running CodeGen to generate Angular entity forms..."
DB_USERNAME=mj_rls_codegen DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="${CODEGEN_DB_PASSWORD:-$DB_PASSWORD}" \
    node /app/packages/MJCLI/bin/run.js codegen
echo "  ✓ CodeGen complete"
echo ""

# Sanity check: confirm forms were written to the bind-mount.
GENERATED_DIR="/app/packages/MJExplorer/src/app/generated"
ENTITY_COUNT=$(find "$GENERATED_DIR" -mindepth 1 -maxdepth 2 -type d 2>/dev/null | wc -l | tr -d ' ')
FILE_COUNT=$(find "$GENERATED_DIR" -name '*.ts' 2>/dev/null | wc -l | tr -d ' ')
echo "  Generated $ENTITY_COUNT entity directories, $FILE_COUNT .ts files in $GENERATED_DIR"

if [ "$FILE_COUNT" -lt 3 ]; then
    echo "  WARNING: codegen produced very few files — verify mj.config.cjs Angular output paths"
fi

echo ""
echo "  ═══════════════════════════════════════════"
echo "  Form generation complete!"
echo "  ═══════════════════════════════════════════"
echo ""
