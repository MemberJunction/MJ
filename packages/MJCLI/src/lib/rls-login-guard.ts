/**
 * W2 CLI RLS bypass-login preflight guard.
 *
 * Refuses `mj migrate` and `mj sync push` when the target database currently has active MJ
 * Row-Level Security policies (`sp_rls_*` on SQL Server, `pol_rls_*` on PostgreSQL) and the
 * database login the command writes with is NOT exempt (`mj_rls_bypass` member, or PostgreSQL
 * `BYPASSRLS` / `SUPERUSER`). Delegates catalog & login introspection to the canonical provider
 * method per dialect (single source of truth).
 *
 * The two commands write with different logins, and the guard is only meaningful when it checks
 * the one the command will actually use:
 * - `mj migrate` connects as `codeGenLogin` (`CODEGEN_DB_USERNAME`). That is the default here.
 * - `mj sync push` connects as MetadataSync's `dbUsername` (`DB_USERNAME`). Its caller passes that
 *   login explicitly, from {@link ResolveSyncPushGuardLogin}.
 */
import { FormatRLSLoginExemptionError, type RLSLiveEnforcementState } from '@memberjunction/generic-database-provider';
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

/** The database login a guard check connects as: the one the guarded command will write with. */
export interface RLSGuardLogin {
  readonly User: string;
  readonly Password: string;
}

/**
 * The login `mj sync push` writes with, taken from the configuration MetadataSync itself loads
 * (`LoadMJConfig()` in `@memberjunction/metadata-sync`), so the guard checks the same login the
 * push opens its connection pool as.
 *
 * Throws when that configuration has no username. The message does not mention Row-Level Security,
 * so `mj sync push` lets the push's own bootstrap report the missing setting instead of failing
 * the guard on a login nobody will use.
 */
export function ResolveSyncPushGuardLogin(syncConfig: { dbUsername?: string; dbPassword?: string } | null | undefined): RLSGuardLogin {
  if (!syncConfig?.dbUsername) {
    throw new Error('Metadata sync database login (dbUsername / DB_USERNAME) is not configured.');
  }
  return { User: syncConfig.dbUsername, Password: syncConfig.dbPassword ?? '' };
}

type GuardConfig = Pick<
  MJConfig,
  'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'codeGenLogin' | 'codeGenPassword' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'coreSchema'
>;

type GuardLoginState = Pick<RLSLiveEnforcementState, 'LoginName' | 'LoginExempt' | 'ActivePolicyCount' | 'GrantBypassHint'>;

/** Connects as `login` and reads who it is, whether it is exempt, and how many policies it can see. */
async function introspectAsLogin(config: GuardConfig, login: RLSGuardLogin, bypassRoleName: string): Promise<GuardLoginState> {
  const isPG = config.dbPlatform === 'postgresql';
  const params: DbConnectionParams = {
    Dialect: isPG ? 'postgres' : 'mssql',
    Host: config.dbHost,
    port: config.dbPort,
    Database: config.dbDatabase,
    User: login.User,
    Password: login.Password,
    encrypt: config.dbEncrypt,
    trustServerCertificate: config.dbTrustServerCertificate,
  };

  const conn = await OpenConnection(params);
  try {
    const queryRunner = async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
      return conn.query<T>(sql);
    };
    return isPG
      ? await PostgreSQLDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner, bypassRoleName)
      : await SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(queryRunner, bypassRoleName, config.coreSchema || '__mj');
  } finally {
    await conn.close();
  }
}

/**
 * Checks whether the login a CLI command writes with is exempt from the database's active MJ RLS
 * policies.
 *
 * When `login` is not the CodeGen login, two connections are made. Exemption is read as `login`,
 * because role membership is a fact about the connected login. The active-policy count is also read
 * as the CodeGen login and the higher of the two is used: an application login usually lacks
 * `VIEW DEFINITION` on SQL Server, sees no rows in `sys.security_policies`, and would report zero
 * active policies on a database that enforces dozens.
 *
 * @param config CLI configuration: where to connect, plus the CodeGen login.
 * @param bypassRoleName Database role that grants RLS bypass.
 * @param login The login to check. Omit for commands that write as the CodeGen login
 *   (`mj migrate`); pass the command's own login when it differs (`mj sync push`).
 */
export async function CheckCLILoginRLSExemption(
  config: GuardConfig,
  bypassRoleName = 'mj_rls_bypass',
  login?: RLSGuardLogin,
): Promise<RLSLegacyLoginCheckResult> {
  const platform: 'sqlserver' | 'postgresql' = config.dbPlatform === 'postgresql' ? 'postgresql' : 'sqlserver';
  const codeGenLogin: RLSGuardLogin = { User: config.codeGenLogin, Password: config.codeGenPassword };
  const writerLogin = login ?? codeGenLogin;

  const writerState = await introspectAsLogin(config, writerLogin, bypassRoleName);
  let activePolicyCount = writerState.ActivePolicyCount;
  if (writerLogin.User !== codeGenLogin.User) {
    const catalogState = await introspectAsLogin(config, codeGenLogin, bypassRoleName);
    activePolicyCount = Math.max(activePolicyCount, catalogState.ActivePolicyCount);
  }

  const hasActivePolicies = activePolicyCount > 0;
  const result = {
    HasActivePolicies: hasActivePolicies,
    ActivePolicyCount: activePolicyCount,
    IsLoginExempt: writerState.LoginExempt,
    CurrentLoginName: writerState.LoginName,
    BypassRoleName: bypassRoleName,
  };
  if (hasActivePolicies && !writerState.LoginExempt) {
    const reported = { ...writerState, ActivePolicyCount: activePolicyCount };
    return { ...result, ErrorMessage: FormatRLSLoginExemptionError(reported, platform, bypassRoleName, 'active-policies') };
  }
  return result;
}
