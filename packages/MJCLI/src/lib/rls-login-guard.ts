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
import { BuildMetadataSyncSqlServerPoolConfig, type LoadMJConfig } from '@memberjunction/metadata-sync';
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
  readonly CouldNotVerify?: boolean;
  readonly CatalogWarning?: string;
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
  readonly DbInstanceName?: string;
  readonly CoreSchema?: string;
  readonly CommandKind?: 'migrate' | 'sync-push';
}

function formatSyncPushLoginRefusalError(
  loginName: string,
  activePolicyCount: number,
  bypassRoleName: string
): string {
  return (
    `Database login '${loginName}' is NOT exempt from Row-Level Security while ${activePolicyCount} MJ RLS polic(ies) are active. ` +
    `\`mj sync push\` connects with MetadataSync credentials (\`DB_USERNAME\` / \`DB_PASSWORD\` or \`dbUsername\` / \`dbPassword\` in \`mj.config.cjs\`) ` +
    `and must run using your dedicated CodeGen ('${bypassRoleName}') login — never add a runtime MJAPI login to '${bypassRoleName}' ` +
    `(doing so makes MJAPI refuse startup). ` +
    `Point \`mj sync push\` at your bypass login for this command (for example: \`DB_USERNAME="$CODEGEN_DB_USERNAME" DB_PASSWORD="$CODEGEN_DB_PASSWORD" mj sync push ...\`, ` +
    `or point \`MJ_CONFIG_FILE\` at a bypass-login config), or drop RLS policies first with \`mj rls reconcile --mode off\`.`
  );
}

function formatUnverifiableCatalogError(
  loginName: string,
  coreSchema: string,
  catalogWarning: string,
  bypassRoleName: string,
  commandKind: 'migrate' | 'sync-push'
): string {
  const remediation =
    commandKind === 'sync-push'
      ? `Run \`mj sync push\` with your dedicated CodeGen ('${bypassRoleName}') login by setting \`DB_USERNAME\` and \`DB_PASSWORD\` ` +
        `(for example: \`DB_USERNAME="$CODEGEN_DB_USERNAME" DB_PASSWORD="$CODEGEN_DB_PASSWORD" mj sync push ...\`), ` +
        `or grant \`GRANT VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${loginName}];\` so policy checks can inspect \`sys.security_policies\`.`
      : `Run \`mj migrate\` using a '${bypassRoleName}' login that holds VIEW DEFINITION on [${coreSchema}] ` +
        `(check \`CODEGEN_DB_USERNAME\` / \`CODEGEN_DB_PASSWORD\` or run \`GRANT VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${loginName}];\`).`;
  return (
    `Could not verify active Row-Level Security policies as login '${loginName}' (${catalogWarning}). ` +
    `Refusing \`mj ${commandKind === 'sync-push' ? 'sync push' : 'migrate'}\` fail-closed. ${remediation}`
  );
}

/**
 * Dedicated error thrown when a CLI command refuses execution because active database RLS
 * policies exist (or cannot be verified) and the command's configured login lacks bypass exemption.
 */
export class RLSLoginExemptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RLSLoginExemptionError';
  }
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
  const commandKind = creds.CommandKind ?? 'migrate';
  const coreSchema = creds.CoreSchema || '__mj';
  const params: DbConnectionParams = {
    Dialect: isPG ? 'postgres' : 'mssql',
    Host: creds.DbHost,
    port: creds.DbPort,
    Database: creds.DbDatabase,
    User: creds.User,
    Password: creds.Password,
    encrypt: creds.DbEncrypt,
    trustServerCertificate: creds.DbTrustServerCertificate,
    ...(creds.DbInstanceName ? { instanceName: creds.DbInstanceName } : {}),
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
          coreSchema
        );

    const hasActivePolicies = state.ActivePolicyCount > 0;
    if (state.CatalogWarning) {
      return {
        HasActivePolicies: hasActivePolicies,
        ActivePolicyCount: state.ActivePolicyCount,
        IsLoginExempt: state.LoginExempt,
        CurrentLoginName: state.LoginName,
        BypassRoleName: bypassRoleName,
        CouldNotVerify: true,
        CatalogWarning: state.CatalogWarning,
        ErrorMessage: formatUnverifiableCatalogError(
          state.LoginName,
          coreSchema,
          state.CatalogWarning,
          bypassRoleName,
          commandKind
        ),
      };
    }

    if (hasActivePolicies && !state.LoginExempt) {
      const errorMessage =
        commandKind === 'sync-push'
          ? formatSyncPushLoginRefusalError(state.LoginName, state.ActivePolicyCount, bypassRoleName)
          : FormatRLSLoginExemptionError(state, platform, bypassRoleName, 'active-policies');
      return {
        HasActivePolicies: true,
        ActivePolicyCount: state.ActivePolicyCount,
        IsLoginExempt: false,
        CurrentLoginName: state.LoginName,
        BypassRoleName: bypassRoleName,
        ErrorMessage: errorMessage,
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
      CommandKind: 'migrate',
    },
    bypassRoleName
  );
}

/**
 * Validates the `dbUsername` / `dbPassword` credentials that `mj sync push`
 * (`@memberjunction/metadata-sync`) actually connects with (#7509), using MetadataSync's
 * exact SQL Server pool/TLS/instance configuration builder (`BuildMetadataSyncSqlServerPoolConfig`).
 */
export async function CheckSyncPushLoginRLSExemption(
  syncConfig: Pick<
    SyncMJConfig,
    'dbPlatform' | 'dbHost' | 'dbPort' | 'dbDatabase' | 'dbUsername' | 'dbPassword' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'dbInstanceName' | 'mjCoreSchema'
  >,
  bypassRoleName = 'mj_rls_bypass'
): Promise<RLSLegacyLoginCheckResult> {
  const isPG = String(syncConfig.dbPlatform ?? 'sqlserver').toLowerCase() === 'postgresql';
  if (isPG) {
    return CheckCredentialsRLSExemption(
      {
        DbPlatform: 'postgresql',
        DbHost: syncConfig.dbHost,
        DbPort: syncConfig.dbPort,
        DbDatabase: syncConfig.dbDatabase,
        User: syncConfig.dbUsername,
        Password: syncConfig.dbPassword,
        CoreSchema: syncConfig.mjCoreSchema,
        CommandKind: 'sync-push',
      },
      bypassRoleName
    );
  }

  const mssqlConfig = BuildMetadataSyncSqlServerPoolConfig(syncConfig);
  return CheckCredentialsRLSExemption(
    {
      DbPlatform: 'sqlserver',
      DbHost: mssqlConfig.server,
      DbPort: mssqlConfig.port,
      DbDatabase: mssqlConfig.database ?? syncConfig.dbDatabase,
      User: mssqlConfig.user ?? syncConfig.dbUsername,
      Password: mssqlConfig.password ?? syncConfig.dbPassword,
      DbEncrypt: mssqlConfig.options?.encrypt,
      DbTrustServerCertificate: mssqlConfig.options?.trustServerCertificate,
      DbInstanceName: mssqlConfig.options?.instanceName,
      CoreSchema: syncConfig.mjCoreSchema,
      CommandKind: 'sync-push',
    },
    bypassRoleName
  );
}
