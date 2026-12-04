/**
 * W2 CLI RLS bypass-login preflight guard.
 *
 * Refuses `mj migrate` and `mj sync push` when the target database currently has active MJ
 * Row-Level Security policies (`sp_rls_*` on SQL Server, `pol_rls_*` on PostgreSQL) and the
 * configured database login is NOT exempt (`mj_rls_bypass` member, or PostgreSQL `BYPASSRLS` /
 * `SUPERUSER`). Delegates catalog & login introspection to the canonical provider method per
 * dialect (single source of truth).
 */
import { FormatRLSLoginExemptionError } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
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
    'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'codeGenLogin' | 'codeGenPassword' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'coreSchema'
  >,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  const isPG = config.dbPlatform === 'postgresql';
  const platform: 'sqlserver' | 'postgresql' = isPG ? 'postgresql' : 'sqlserver';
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

  const conn = await OpenConnection(params);
  try {
    const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
      return conn.query<T>(sql);
    };
    const state = isPG
      ? await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner, bypassRoleName)
      : await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
          queryRunner,
          bypassRoleName,
          config.coreSchema || '__mj'
        );

    const hasActivePolicies = state.ActivePolicyCount > 0;
    if (hasActivePolicies && !state.LoginExempt) {
      return {
        HasActivePolicies: true,
        ActivePolicyCount: state.ActivePolicyCount,
        IsLoginExempt: false,
        CurrentLoginName: state.LoginName,
        BypassRoleName: bypassRoleName,
        ErrorMessage: FormatRLSLoginExemptionError(state, platform, bypassRoleName, 'active-policies'),
      };
    }

    return {
      HasActivePolicies: hasActivePolicies,
      ActivePolicyCount: state.ActivePolicyCount,
      IsLoginExempt: state.LoginExempt,
      CurrentLoginName: state.LoginName,
      BypassRoleName: bypassRoleName,
    };
  } finally {
    await conn.close();
  }
}
