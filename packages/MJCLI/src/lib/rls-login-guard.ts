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
import type { LoadMJConfig } from '@memberjunction/metadata-sync';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { OpenConnection, type DbConnectionParams } from '../baseline/connection.js';
import type { MJConfig } from '../config.js';

type SyncMJConfig = NonNullable<ReturnType<typeof LoadMJConfig>>;

export interface RLSLegacyLoginCheckResult {
  readonly HasActivePolicies: boolean;
  readonly ActivePolicyCount: number;
  readonly IsLoginExempt: boolean;
  readonly CurrentLoginName: string;
  readonly BypassRoleName: string;
  readonly ErrorMessage?: string;
}

/**
 * Normalized credential bag accepted by {@link CheckCredentialsRLSExemption}.
 * Used both by `mj migrate` (`codeGenLogin` / `codeGenPassword`) and by `mj sync push`
 * (`dbUsername` / `dbPassword`, which `@memberjunction/metadata-sync` connects with).
 */
export interface CLIRLSLoginCheckCredentials {
  readonly DbPlatform?: 'sqlserver' | 'postgresql' | string;
  readonly DbHost: string;
  readonly DbPort?: number;
  readonly DbDatabase: string;
  readonly User: string;
  readonly Password: string;
  readonly DbEncrypt?: boolean;
  readonly DbTrustServerCertificate?: boolean;
  readonly CoreSchema?: string;
}

/**
 * Dedicated error thrown when a CLI command refuses execution because active database RLS
 * policies exist and the command's configured login lacks bypass exemption.
 */
export class RLSLoginExemptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RLSLoginExemptionError';
  }
}

/**
 * Normalizes MetadataSync string booleans (`'Y' | 'N' | 'true' | 'false'`) or native booleans
 * into the boolean flags expected by {@link OpenConnection}.
 */
export function ParseMetadataSyncBooleanFlag(value: string | boolean | undefined, defaultValue: boolean = false): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes' || normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'n' || normalized === 'no' || normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return defaultValue;
}

/**
 * Checks whether the supplied database login is exempt from active MJ RLS policies.
 */
export async function CheckCredentialsRLSExemption(
  creds: CLIRLSLoginCheckCredentials,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  const isPG = String(creds.DbPlatform ?? 'sqlserver').toLowerCase() === 'postgresql';
  const platform: 'sqlserver' | 'postgresql' = isPG ? 'postgresql' : 'sqlserver';
  const params: DbConnectionParams = {
    Dialect: isPG ? 'postgres' : 'mssql',
    Host: creds.DbHost,
    port: creds.DbPort,
    Database: creds.DbDatabase,
    User: creds.User,
    Password: creds.Password,
    encrypt: creds.DbEncrypt,
    trustServerCertificate: creds.DbTrustServerCertificate,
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
          creds.CoreSchema || '__mj'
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

/**
 * Validates the `codeGenLogin` / `codeGenPassword` credentials used by `mj migrate`.
 */
export async function CheckCLILoginRLSExemption(
  config: Pick<
    MJConfig,
    'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'codeGenLogin' | 'codeGenPassword' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'coreSchema'
  >,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  return CheckCredentialsRLSExemption(
    {
      DbPlatform: config.dbPlatform,
      DbHost: config.dbHost,
      DbPort: config.dbPort,
      DbDatabase: config.dbDatabase,
      User: config.codeGenLogin,
      Password: config.codeGenPassword,
      DbEncrypt: config.dbEncrypt,
      DbTrustServerCertificate: config.dbTrustServerCertificate,
      CoreSchema: config.coreSchema,
    },
    bypassRoleName
  );
}

/**
 * Returns true when a database host targets Azure SQL (`database.windows.net` or a subdomain),
 * rejecting untrusted substring matches like `evil.database.windows.net.attacker.com`.
 */
export function IsAzureSqlHost(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const trimmed = host.trim().toLowerCase().replace(/^\[/, '');
  // Strip optional `:port` or trailing `]` / `.` without matching substrings beyond the host label.
  const withoutPort = trimmed.replace(/\]?(?::\d+)?$/, '').replace(/\.$/, '');
  return withoutPort === 'database.windows.net' || withoutPort.endsWith('.database.windows.net');
}

/**
 * Validates the `dbUsername` / `dbPassword` credentials that `mj sync push`
 * (`@memberjunction/metadata-sync`) actually connects with (#7509).
 */
export async function CheckSyncPushLoginRLSExemption(
  syncConfig: Pick<
    SyncMJConfig,
    'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'dbUsername' | 'dbPassword' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'mjCoreSchema'
  >,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  return CheckCredentialsRLSExemption(
    {
      DbPlatform: syncConfig.dbPlatform,
      DbHost: syncConfig.dbHost,
      DbPort: syncConfig.dbPort,
      DbDatabase: syncConfig.dbDatabase,
      User: syncConfig.dbUsername,
      Password: syncConfig.dbPassword,
      DbEncrypt: ParseMetadataSyncBooleanFlag(syncConfig.dbEncrypt, true) || IsAzureSqlHost(syncConfig.dbHost),
      DbTrustServerCertificate: ParseMetadataSyncBooleanFlag(syncConfig.dbTrustServerCertificate, false),
      CoreSchema: syncConfig.mjCoreSchema,
    },
    bypassRoleName
  );
}
