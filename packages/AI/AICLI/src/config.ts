import { cosmiconfig } from 'cosmiconfig';
import dotenv from 'dotenv';
import path from 'node:path';
import { resolveDbPlatformFromEnv } from '@memberjunction/generic-database-provider';

// Load environment variables
dotenv.config({ quiet: true });

/** Standard TCP port for Microsoft SQL Server when no port is configured. */
const DEFAULT_SQLSERVER_PORT = 1433;
/** Standard TCP port for PostgreSQL when no port is configured. */
const DEFAULT_POSTGRESQL_PORT = 5432;

export interface AICliConfig {
  // Database settings from mj.config.cjs
  dbPlatform?: 'sqlserver' | 'postgresql';  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbHost?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbDatabase?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbPort?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbUsername?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbPassword?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  codeGenLogin?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  codeGenPassword?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbEncrypt?: boolean | string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  dbTrustServerCertificate?: boolean | string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  coreSchema?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  settings?: {
    host?: string;
    port?: number;
    database?: string;
    mjCoreSchema?: string;
  };
  
  // AI CLI specific settings
  aiSettings?: {  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    defaultTimeout?: number;
    outputFormat?: 'compact' | 'json' | 'table';
    logLevel?: 'info' | 'debug' | 'verbose';
    enableChat?: boolean;
    chatHistoryLimit?: number;
  };
}

function resolvePlatform(rawPlatform?: string): 'sqlserver' | 'postgresql' {
  if (rawPlatform) {
    const normalized = rawPlatform.trim().toLowerCase();
    if (normalized === 'sqlserver' || normalized === 'postgresql') {
      return normalized;
    }
    throw new Error(
      `Invalid dbPlatform value '${rawPlatform}'. Must be 'sqlserver' or 'postgresql' (case-insensitive).`
    );
  }
  return resolveDbPlatformFromEnv() ?? 'sqlserver';
}

export async function LoadAIConfig(): Promise<AICliConfig> {
  const explorer = cosmiconfig('mj');
  const result = await explorer.search();
  
  if (!result) {
    throw new Error(`❌ No mj.config.cjs configuration found

Problem: MJ configuration file is missing
Likely cause: You may not be in a MemberJunction workspace directory

Next steps:
1. Ensure you're running from the MJ repository root
2. Verify mj.config.cjs exists in the current directory
3. Check that the config file exports database connection settings

For help configuring MJ, see: https://docs.memberjunction.org`);
  }

  if (result.filepath) {
    dotenv.config({ path: path.join(path.dirname(result.filepath), '.env'), quiet: true });
  }

  const raw: AICliConfig = result.config ?? {};
  const dbPlatform = resolvePlatform(raw.dbPlatform);
  const defaultPort = dbPlatform === 'postgresql' ? DEFAULT_POSTGRESQL_PORT : DEFAULT_SQLSERVER_PORT;
  const envPort = process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : undefined;

  const runtimeUser = raw.dbUsername || process.env.DB_USERNAME || process.env.DB_USER || '';
  const runtimePass = raw.dbPassword || process.env.DB_PASSWORD || '';
  const dbUsername = runtimeUser || raw.codeGenLogin || process.env.CODEGEN_DB_USERNAME || '';
  const dbPassword = runtimeUser
    ? runtimePass
    : (runtimePass || raw.codeGenPassword || process.env.CODEGEN_DB_PASSWORD || '');

  return {
    ...raw,
    dbPlatform,
    dbHost: raw.dbHost || raw.settings?.host || process.env.DB_HOST || 'localhost',
    dbDatabase: raw.dbDatabase || raw.settings?.database || process.env.DB_DATABASE || '',
    dbPort: raw.dbPort || raw.settings?.port || (Number.isFinite(envPort) ? envPort : defaultPort),
    dbUsername,
    dbPassword,
    coreSchema: raw.coreSchema || raw.settings?.mjCoreSchema || process.env.MJ_CORE_SCHEMA || '__mj',
  };
}

/** @deprecated Use {@link LoadAIConfig}. */
export async function loadAIConfig(): Promise<AICliConfig> {
  return LoadAIConfig();
}
