/**
 * W2 CLI RLS bypass-login preflight guard.
 *
 * Refuses `mj migrate` and `mj sync push` when the target database currently has active MJ
 * Row-Level Security policies (`sp_rls_*` on SQL Server, `pol_rls_*` on PostgreSQL) and the
 * configured database login is NOT exempt (`mj_rls_bypass` member, or PostgreSQL `BYPASSRLS` /
 * `SUPERUSER`). Explains the SQL Server `dbo` limitation explicitly.
 */
import { OpenConnection, type DbConnectionParams } from '../baseline/connection';
import type { MJConfig } from '../config';

export interface RLSLegacyLoginCheckResult {
  readonly HasActivePolicies: boolean;
  readonly ActivePolicyCount: number;
  readonly IsLoginExempt: boolean;
  readonly CurrentLoginName: string;
  readonly BypassRoleName: string;
  readonly ErrorMessage?: string;
}

export async function CheckCLILoginRLSExemption(
  config: Pick<
    MJConfig,
    'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'codeGenLogin' | 'codeGenPassword' | 'dbEncrypt' | 'dbTrustServerCertificate'
  >,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  const isPG = config.dbPlatform === 'postgresql';
  const params: DbConnectionParams = {
    Dialect: isPG ? 'postgres' : 'mssql',
    Host: config.dbHost,
    port: config.dbPort,
    Database: config.dbDatabase,
    User: config.codeGenLogin,
    Password: config.codeGenPassword,
    encrypt: config.dbEncrypt,
    trustServerCertificate: config.dbTrustServerCertificate,
  };

  const escapedRole = bypassRoleName.replace(/'/g, "''");
  const conn = await OpenConnection(params);
  try {
    if (isPG) {
      const rows = await conn.query<{
        active_policies: string | number;
        current_user_name: string;
        is_exempt: boolean;
      }>(
        `SELECT
            (SELECT COUNT(*) FROM pg_catalog.pg_policy WHERE polname LIKE 'pol_rls_%') AS active_policies,
            current_user::text AS current_user_name,
            (
                COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user), FALSE)
                OR (
                    EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${escapedRole}')
                    AND pg_has_role(current_user, '${escapedRole}', 'MEMBER')
                )
            ) AS is_exempt;`
      );
      const row = rows[0];
      const count = Number(row?.active_policies ?? 0);
      const login = row?.current_user_name ?? 'unknown';
      const isExempt = Boolean(row?.is_exempt);
      if (count > 0 && !isExempt) {
        return {
          HasActivePolicies: true,
          ActivePolicyCount: count,
          IsLoginExempt: false,
          CurrentLoginName: login,
          BypassRoleName: bypassRoleName,
          ErrorMessage:
            `Database login '${login}' is NOT exempt from Row-Level Security while ${count} MJ RLS polic(ies) are active. ` +
            `Grant role '${bypassRoleName}' (e.g. GRANT "${bypassRoleName}" TO "${login}") or BYPASSRLS to your migration/sync login, ` +
            `or drop RLS policies first with \`mj rls reconcile --mode off\`.`,
        };
      }
      return {
        HasActivePolicies: count > 0,
        ActivePolicyCount: count,
        IsLoginExempt: isExempt,
        CurrentLoginName: login,
        BypassRoleName: bypassRoleName,
      };
    }

    const rows = await conn.query<{
      active_policies: number;
      current_user_name: string;
      is_exempt: number;
    }>(
      `SELECT
          (SELECT COUNT(*) FROM sys.security_policies WHERE name LIKE N'sp_rls_%' AND is_enabled = 1) AS active_policies,
          USER_NAME() AS current_user_name,
          CASE WHEN IS_MEMBER(N'${escapedRole}') = 1 THEN 1 ELSE 0 END AS is_exempt;`
    );
    const row = rows[0];
    const count = Number(row?.active_policies ?? 0);
    const login = row?.current_user_name ?? 'unknown';
    const isExempt = Number(row?.is_exempt ?? 0) === 1;
    if (count > 0 && !isExempt) {
      const dboNote =
        login.toLowerCase() === 'dbo'
          ? ` Note: on SQL Server, 'dbo' (including 'sa' and db_owner logins mapped to dbo) is NOT a member of user-defined roles and cannot be added to [${bypassRoleName}]; create a dedicated non-dbo CodeGen/migration database user, grant it DDL/DML permissions, and run ALTER ROLE [${bypassRoleName}] ADD MEMBER [<user>].`
          : ` Run ALTER ROLE [${bypassRoleName}] ADD MEMBER [${login}].`;
      return {
        HasActivePolicies: true,
        ActivePolicyCount: count,
        IsLoginExempt: false,
        CurrentLoginName: login,
        BypassRoleName: bypassRoleName,
        ErrorMessage:
          `Database user '${login}' is NOT a member of [${bypassRoleName}] while ${count} SQL Server RLS security polic(ies) are active.${dboNote} ` +
          `Alternatively, drop RLS policies first with \`mj rls reconcile --mode off\`.`,
      };
    }
    return {
      HasActivePolicies: count > 0,
      ActivePolicyCount: count,
      IsLoginExempt: isExempt,
      CurrentLoginName: login,
      BypassRoleName: bypassRoleName,
    };
  } finally {
    await conn.close();
  }
}
