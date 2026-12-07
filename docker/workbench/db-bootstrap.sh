#!/bin/bash
# ─── MJ Database Bootstrap ──────────────────────────────────────────────────
# Creates the MJ database and runs MJ's Skyway migrations (via `mj migrate`) to
# set up the full schema.
#
# Usage:
#   db-bootstrap                    # Uses DB_DATABASE from environment (default: MJ_Workbench)
#   db-bootstrap MyCustomDB         # Creates and migrates a specific database
#   db-bootstrap --migrate-only     # Skip creation, just run migrations
#
set -e

DB_NAME="${1:-${DB_DATABASE:-MJ_Workbench}}"
MIGRATE_ONLY=false

if [ "$1" = "--migrate-only" ]; then
    MIGRATE_ONLY=true
    DB_NAME="${DB_DATABASE:-MJ_Workbench}"
fi

MJ_DIR="/workspace/MJ"
SQL_HOST="${DB_HOST:-sql-claude}"
SQL_USER="${DB_USER:-sa}"
SQL_PASS="${DB_PASSWORD:-Claude2Sql99}"

echo ""
echo "  MJ Database Bootstrap"
echo "  ─────────────────────────────────────────"
echo "  Server:   $SQL_HOST"
echo "  Database: $DB_NAME"
echo "  ─────────────────────────────────────────"
echo ""

# ─── Create database if it doesn't exist ─────────────────────────────────────
if [ "$MIGRATE_ONLY" = false ]; then
    echo "Checking if database '$DB_NAME' exists..."
    RESULT=$(sqlcmd -S "$SQL_HOST" -U "$SQL_USER" -P "$SQL_PASS" -C -h -1 -Q "SET NOCOUNT ON; SELECT COUNT(*) FROM sys.databases WHERE name = '$DB_NAME'" 2>/dev/null | tr -d '[:space:]')

    if [ "$RESULT" = "0" ]; then
        echo "  Creating database '$DB_NAME'..."
        sqlcmd -S "$SQL_HOST" -U "$SQL_USER" -P "$SQL_PASS" -C -Q "CREATE DATABASE [$DB_NAME]"
        echo "  Database created."
    else
        echo "  Database '$DB_NAME' already exists."
    fi
    echo ""
fi

# ─── Run migrations via MJ's Skyway engine (`mj migrate`) ────────────────────
if [ -d "$MJ_DIR" ]; then
    echo "Running migrations (mj / Skyway)..."
    cd "$MJ_DIR"

    # Ensure the .env points to the right database — `mj migrate` reads DB connection
    # and baseline config from mj.config.cjs / .env in this directory.
    if [ -f .env ]; then
        # Update DB_DATABASE in .env if different
        if grep -q "^DB_DATABASE=" .env; then
            sed -i "s/^DB_DATABASE=.*/DB_DATABASE=$DB_NAME/" .env
        else
            echo "DB_DATABASE=$DB_NAME" >> .env
        fi
    fi

    echo "Provisioning non-exempt MJAPI (mj_api_svc) and bypass CodeGen (mj_rls_codegen) logins..."
    sqlcmd -S "$SQL_HOST" -U "$SQL_USER" -P "$SQL_PASS" -C -b -Q "
        IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mj_rls_codegen')
            CREATE LOGIN [mj_rls_codegen] WITH PASSWORD = N'${SQL_PASS}', CHECK_POLICY = OFF;
        IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mj_api_svc')
            CREATE LOGIN [mj_api_svc] WITH PASSWORD = N'${SQL_PASS}', CHECK_POLICY = OFF;
        USE [$DB_NAME];
        IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mj_rls_codegen')
            CREATE USER [mj_rls_codegen] FOR LOGIN [mj_rls_codegen];
        ALTER ROLE [db_owner] ADD MEMBER [mj_rls_codegen];
        IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NOT NULL
            ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_codegen];
        IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mj_api_svc')
            CREATE USER [mj_api_svc] FOR LOGIN [mj_api_svc];
    "
    echo ""

    # Use MJ's Skyway engine (the current, supported migration path) rather than the
    # raw Flyway CLI. Skyway leaves unknown ${...} template content in migration SQL
    # literal; raw Flyway treats it as an unresolved placeholder and aborts (e.g.
    # "No value provided for placeholder: ${dateFns.format(rangeStart, 'MMM d, yyyy')}").
    # The globally-installed `mj` CLI auto-selects the highest baseline from the
    # migrations folder — no need to pass baselineVersion/url/user explicitly.
    DB_USERNAME=mj_rls_codegen DB_PASSWORD="$SQL_PASS" \
        CODEGEN_DB_USERNAME=mj_rls_codegen CODEGEN_DB_PASSWORD="$SQL_PASS" \
        mj migrate 2>&1 || {
        echo ""
        echo "  Migration failed. Check the mj migrate output above for details."
        echo "  Common issues:"
        echo "    - SQL Server not ready: wait a few seconds and retry"
        echo "    - Schema conflicts: check if __mj schema already has a different baseline"
        echo "    - Stale global CLI: run 'npm update -g @memberjunction/cli'"
        exit 1
    }

    # Finalize bypass + runtime schema grants after migrations create __mj, mj_rls_bypass, and cdp_* roles.
    sqlcmd -S "$SQL_HOST" -U "$SQL_USER" -P "$SQL_PASS" -C -b -Q "
        USE [$DB_NAME];
        IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NOT NULL
            ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_codegen];
        IF SCHEMA_ID(N'__mj') IS NOT NULL
            GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[__mj] TO [mj_api_svc];
        IF DATABASE_PRINCIPAL_ID(N'cdp_UI') IS NOT NULL ALTER ROLE [cdp_UI] ADD MEMBER [mj_api_svc];
        IF DATABASE_PRINCIPAL_ID(N'cdp_Developer') IS NOT NULL ALTER ROLE [cdp_Developer] ADD MEMBER [mj_api_svc];
        IF DATABASE_PRINCIPAL_ID(N'cdp_Integration') IS NOT NULL ALTER ROLE [cdp_Integration] ADD MEMBER [mj_api_svc];
    "

    cd /workspace
    echo ""
    echo "  Database bootstrap complete!"
else
    echo "  MJ repo not found at $MJ_DIR"
    echo "  Clone it first: git clone --branch next https://github.com/MemberJunction/MJ.git $MJ_DIR"
    exit 1
fi

echo ""
echo "  Next steps:"
echo "    mjapi     # Start MJAPI (default host port :4000)"
echo "    mjui      # Start MJ Explorer (default host port :4200)"
echo ""
