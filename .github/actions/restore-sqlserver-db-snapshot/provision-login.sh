#!/usr/bin/env bash
# Only for the disposable integration SQL Server container. These two CI login
# passwords match integration.yml. Never use the provisioning login for MJAPI.
set -euo pipefail

login=$1
case "$login" in
  mj_rls_codegen)
    password='MjCodegen!Str0ngP@ss1'
    grants="
      ALTER ROLE [db_owner] ADD MEMBER [mj_rls_codegen];
      IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NOT NULL
        ALTER ROLE [mj_rls_bypass] ADD MEMBER [mj_rls_codegen];"
    ;;
  mj_api_svc)
    password='MjApiSvc!Str0ngP@ss1'
    grants="
      GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[__mj] TO [mj_api_svc];
      GRANT VIEW DEFINITION ON DATABASE::[test] TO [mj_api_svc];
      ALTER ROLE [cdp_UI] ADD MEMBER [mj_api_svc];
      ALTER ROLE [cdp_Developer] ADD MEMBER [mj_api_svc];
      ALTER ROLE [cdp_Integration] ADD MEMBER [mj_api_svc];"
    ;;
  *) echo "::error::Unknown CI database principal"; exit 1 ;;
esac

sqlcmd=(docker run --rm --network local-net mcr.microsoft.com/mssql-tools
        /opt/mssql-tools/bin/sqlcmd -S sql -b)
# RESTORE brings database users and their old SIDs, but logins live in master.
# ALTER USER preserves existing role memberships and grants on the restored user.
if ! "${sqlcmd[@]}" -U SA -P 'VeryStr0ngP@ssw0rd' -Q "
    IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'$login')
      CREATE LOGIN [$login] WITH PASSWORD = N'$password', CHECK_POLICY = OFF;
    USE [test];
    IF DATABASE_PRINCIPAL_ID(N'$login') IS NULL
      CREATE USER [$login] FOR LOGIN [$login];
    ELSE IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'$login' AND sid <> SUSER_SID(N'$login'))
    BEGIN
      ALTER USER [$login] WITH LOGIN = [$login];
      PRINT 'Repaired restored user mapping for $login';
    END;
    $grants"; then
  echo "::error::Could not provision $login on [test]."
  echo "SQL Server provisioning failed for \`$login\`." >> "$GITHUB_STEP_SUMMARY"
  exit 1
fi

# Prove the actual account can open [test] before the migration retry boundary.
if ! "${sqlcmd[@]}" -U "$login" -P "$password" -d test -Q "
    IF USER_NAME() <> N'$login' THROW 51000, 'Unexpected database user', 1;"; then
  echo "::error::Login check failed for $login on [test]."
  echo "SQL Server login check failed for \`$login\`." >> "$GITHUB_STEP_SUMMARY"
  exit 1
fi
echo "Verified SQL Server login for $login on [test]."
