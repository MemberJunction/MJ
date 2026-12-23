import { cosmiconfigSync } from 'cosmiconfig';
import type { SkywayConfig, DatabaseProvider, DatabaseDialect, ProviderTransaction } from '@memberjunction/skyway-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simpleGit, SimpleGit } from 'simple-git';
import { z } from 'zod';
import { mergeConfigs, parseBooleanEnv } from '@memberjunction/config';
import { resolveDbPlatformFromEnv } from '@memberjunction/generic-database-provider';
import { BuildPgPasswordSource, BuildPgSslConfig, ResolvePgAuthMode, type PgSslConfig } from '@memberjunction/postgresql-dataprovider';
import { DEFAULT_MIGRATION_REQUEST_TIMEOUT_MS } from './lib/migration-timeout';

export type MJConfig = z.infer<typeof mjConfigSchema>;

/** Credential profile required by a CLI command: DDL/schema-owner (`codegen`) or runtime data access (`runtime`). */
export type CredentialMode = 'codegen' | 'runtime';

/** Options controlling credential validation in {@link GetValidatedConfig}. */
export interface GetValidatedConfigOptions {
  CredentialMode?: CredentialMode;
}

const MJ_REPO_URL = 'https://github.com/MemberJunction/MJ.git';

// Resolve dbPlatform from env once, up-front, so dbPort can default sensibly
// per dialect. The shared helper in @memberjunction/global is the single
// source of truth for env → dbPlatform resolution across MJCLI, MJServer,
// and CodeGenLib — no parallel implementations. It reads DB_PLATFORM (matches
// the `dbPlatform` config key) and throws on unrecognized non-empty values.
const ENV_DB_PLATFORM = resolveDbPlatformFromEnv();

const DEFAULT_CLI_CONFIG = {
  dbPlatform: ENV_DB_PLATFORM ?? ('sqlserver' as const),
  dbHost: process.env.DB_HOST ?? 'localhost',
  dbPort: process.env.DB_PORT ? parseInt(process.env.DB_PORT) : (ENV_DB_PLATFORM === 'postgresql' ? 5432 : 1433),
  dbDatabase: process.env.DB_DATABASE ?? '',
  dbEncrypt: process.env.DB_ENCRYPT !== undefined ? parseBooleanEnv(process.env.DB_ENCRYPT) : true,
  dbTrustServerCertificate: parseBooleanEnv(process.env.DB_TRUST_SERVER_CERTIFICATE),
  dbUsername: process.env.DB_USERNAME ?? '',
  dbPassword: process.env.DB_PASSWORD ?? '',
  codeGenLogin: process.env.CODEGEN_DB_USERNAME ?? '',
  codeGenPassword: process.env.CODEGEN_DB_PASSWORD ?? '',
  dbRequestTimeout: process.env.MJ_MIGRATION_REQUEST_TIMEOUT ? parseInt(process.env.MJ_MIGRATION_REQUEST_TIMEOUT) : undefined,
  coreSchema: '__mj',
  cleanDisabled: true,
  baselineOnMigrate: true,
  transactionMode: 'per-migration' as const,
  mjRepoUrl: MJ_REPO_URL,
  mjRepoBranch: 'main',
  migrationsLocation: 'filesystem:./migrations',
};

const explorer = cosmiconfigSync('mj', { searchStrategy: 'global' });
const searchResult = explorer.search(process.cwd());

// Merge user config with DEFAULT_CLI_CONFIG to support minimal config
// This allows database fields to come from environment variables
const mergedConfig: any = searchResult?.config
  ? mergeConfigs(DEFAULT_CLI_CONFIG, searchResult.config)
  : DEFAULT_CLI_CONFIG;

// Create a result object with merged config for backward compatibility
const result = searchResult
  ? { ...searchResult, config: mergedConfig }
  : { config: mergedConfig, filepath: '', isEmpty: false };

// Schema placeholder configuration for cross-schema references
const schemaPlaceholderSchema = z.object({
  schema: z.string(),
  placeholder: z.string(),
});

// Schema for dynamic package entries managed by `mj app install/remove`
const dynamicPackageEntrySchema = z.object({
  PackageName: z.string(),
  // Server entries carry a named startup export invoked after import. Client
  // entries are pure side-effect imports (their @RegisterClass decorators fire on
  // load), so StartupExport is optional and unset for the client array.
  StartupExport: z.string().optional(),
  // Written by `mj app install`; hand-authored entries (see @memberjunction/dynamic-packages
  // README) need not carry it, and the loader treats it as optional — so must this schema, or
  // every getValidatedConfig() command aborts with a misleading "credentials missing" error.
  AppName: z.string().optional(),
  Enabled: z.boolean().default(true),
  // Hand-authored per-process scoping, read by @memberjunction/dynamic-packages: process IDs
  // (or prefixes — `cli:sync` covers every `mj sync` command) the entry loads in / never loads in.
  Processes: z.array(z.string()).optional(),
  ExcludeProcesses: z.array(z.string()).optional(),
});

// Schema for top-level `publicPages` entries managed by `mj app install/remove/enable/disable`.
// Read by `mj codegen manifest --open-app-client-bootstrap` and `mj explorer postbuild`.
// A page has a `Slug`. An error page has `Role: 'error'` and a `Scope` in its place.
export const PublicPageEntrySchema = z.object({
  AppName: z.string(),
  Slug: z.string().optional(),
  Role: z.literal('error').optional(),
  Scope: z.string().optional(),
  PackageName: z.string(),
  ExportName: z.string(),
  Title: z.string().optional(),
  Description: z.string().optional(),
  SubPaths: z.boolean().optional(),
  Enabled: z.boolean().default(true),
});

// Schema for Open App configuration section
const openAppsConfigSchema = z.object({
  github: z.object({
    token: z.string().optional(),
    /** Per-repository token overrides keyed by GitHub repo URL */
    tokens: z.record(z.string(), z.string().optional()).optional(),
  }).optional(),
  registries: z.array(z.object({
    name: z.string(),
    url: z.string().url(),
    token: z.string().optional(),
  })).optional(),
  codeGenExclusions: z.object({
    includeAppSchemas: z.boolean().default(false),
    overrideApps: z.array(z.string()).default([]),
  }).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  /** Path to server workspace relative to repo root (default: auto-detected — 'packages/MJAPI', else 'apps/MJAPI') */
  serverPackagePath: z.string().optional(),
  /** Path to client workspace relative to repo root (default: auto-detected — 'packages/MJExplorer', else 'apps/MJExplorer') */
  clientPackagePath: z.string().optional(),
  /** Package manager to use: 'npm' | 'pnpm' | 'yarn' (default: auto-detected from lockfile) */
  packageManager: z.enum(['npm', 'pnpm', 'yarn']).optional(),
  /** Version strategy for deps: 'semver' | 'catalog' | 'workspace' | 'auto' (default: 'auto') */
  versionStrategy: z.enum(['semver', 'catalog', 'workspace', 'auto']).optional(),
  /** Additional workspace targets beyond the primary server/client pair */
  additionalTargets: z.array(z.object({
    Path: z.string(),
    Role: z.enum(['server', 'client']),
  })).optional(),
  /** Extra placeholders merged into migration SQL substitution (e.g. { mjSchema: '__mj' }) */
  migrationPlaceholders: z.record(z.string(), z.string()).optional(),
}).optional();

// Schema for dynamic packages section.
// `server` is consumed by @memberjunction/server-bootstrap at MJAPI boot (B1).
// `client` is consumed by `mj codegen manifest --open-app-client-bootstrap`, which
// appends a side-effect import per entry to MJExplorer's class-registrations manifest.
export const DynamicPackagesSchema = z.object({
  server: z.array(dynamicPackageEntrySchema).optional(),
  client: z.array(dynamicPackageEntrySchema).optional(),
  // Per-process on/off switch keyed by process ID or prefix (`{ 'cli:codegen': 'none' }`);
  // the most specific key wins. MJ_DYNAMIC_PACKAGES / --no-app-packages override it.
  // Values are validated by the loader's own parser (which also accepts the env-var synonyms
  // `off`/`skip`/`0`/`on`/`1`/…, and warns on anything else), not narrowed here — a stricter
  // schema than the loader turns a harmless typo into a hard failure of unrelated commands.
  policy: z.record(z.string(), z.string()).optional(),
}).optional();

/** @deprecated Use {@link DynamicPackagesSchema}. */
export const dynamicPackagesSchema = DynamicPackagesSchema;

// Schema for database-dependent config (required fields)
const mjConfigSchema = z.object({
  dbHost: z.string().default('localhost'),
  dbDatabase: z.string().min(1),
  dbPort: z.number({ coerce: true }).default(1433),
  dbPlatform: z.enum(['sqlserver', 'postgresql']).default('sqlserver'),
  dbUsername: z.string().optional(),
  dbPassword: z.string().optional(),
  codeGenLogin: z.string().min(1),
  codeGenPassword: z.string().min(1),
  migrationsLocation: z.string().optional().default('filesystem:./migrations'),
  dbEncrypt: z.coerce.boolean().default(true),
  dbTrustServerCertificate: z.coerce.boolean().default(false),
  dbRequestTimeout: z.number({ coerce: true }).optional(),
  coreSchema: z.string().optional().default('__mj'),
  cleanDisabled: z.boolean().optional().default(true),
  mjRepoUrl: z.string().url().catch(MJ_REPO_URL),
  // Default branch fetched when no explicit tag is given. `main` is the published-code
  // branch; `next` is integration-only and never a default migrate/install target.
  mjRepoBranch: z.string().optional().default('main'),
  // Concrete release tag pinned by `mj install` so a bare `mj migrate` (no --tag)
  // targets the same version as the installed code. Absent for monorepo developers,
  // who fall back to the local `migrationsLocation`.
  mjRepoVersion: z.string().optional(),
  baselineVersion: z.string().optional(),
  baselineOnMigrate: z.boolean().optional().default(true),
  outOfOrder: z.boolean().optional().default(false),
  transactionMode: z.enum(['per-run', 'per-migration']).optional().default('per-migration'),
  // Startup mode for engine pre-warm during provider bootstrap ('full' | 'task').
  // CLI commands default to 'task' (no pre-warm; engines lazy-load on first touch);
  // MJ_STARTUP_MODE overrides per invocation (highest precedence).
  startup: z.object({
    mode: z.enum(['full', 'task']).optional(),
  }).optional(),
  SQLOutput: z.object({
    schemaPlaceholders: z.array(schemaPlaceholderSchema).optional(),
  }).passthrough().optional(),
  openApps: openAppsConfigSchema,
  dynamicPackages: DynamicPackagesSchema,
  publicPages: z.array(PublicPageEntrySchema).optional(),
  additionalSchemaInfo: z.string().optional(),
});

// Schema for runtime database commands (accepts runtime DB_USERNAME/DB_PASSWORD or CODEGEN_DB_* fallback)
const mjRuntimeConfigSchema = mjConfigSchema.extend({
  codeGenLogin: z.string().optional().default(''),
  codeGenPassword: z.string().optional().default(''),
});

// Schema for non-database commands (all fields optional)
const mjConfigSchemaOptional = z.object({
  dbHost: z.string().optional(),
  dbDatabase: z.string().optional(),
  dbPort: z.number({ coerce: true }).optional(),
  dbPlatform: z.enum(['sqlserver', 'postgresql']).optional(),
  dbUsername: z.string().optional(),
  dbPassword: z.string().optional(),
  codeGenLogin: z.string().optional(),
  codeGenPassword: z.string().optional(),
  migrationsLocation: z.string().optional().default('filesystem:./migrations'),
  dbEncrypt: z.coerce.boolean().default(true),
  dbTrustServerCertificate: z.coerce.boolean().default(false),
  dbRequestTimeout: z.number({ coerce: true }).optional(),
  coreSchema: z.string().optional().default('__mj'),
  cleanDisabled: z.boolean().optional().default(true),
  mjRepoUrl: z.string().url().catch(MJ_REPO_URL),
  mjRepoBranch: z.string().optional().default('main'),
  // Concrete release tag pinned by `mj install` so a bare `mj migrate` (no --tag)
  // targets the same version as the installed code. Absent for monorepo developers,
  // who fall back to the local `migrationsLocation`.
  mjRepoVersion: z.string().optional(),
  baselineVersion: z.string().optional(),
  baselineOnMigrate: z.boolean().optional().default(true),
  outOfOrder: z.boolean().optional().default(false),
  transactionMode: z.enum(['per-run', 'per-migration']).optional().default('per-migration'),
  // Same startup section as the validated schema — see comment there.
  startup: z.object({
    mode: z.enum(['full', 'task']).optional(),
  }).optional(),
  SQLOutput: z.object({
    schemaPlaceholders: z.array(schemaPlaceholderSchema).optional(),
  }).passthrough().optional(),
  openApps: openAppsConfigSchema,
  dynamicPackages: DynamicPackagesSchema,
  publicPages: z.array(PublicPageEntrySchema).optional(),
  additionalSchemaInfo: z.string().optional(),
});

// Don't validate at module load - let commands decide when they need validated config
export const Config = result?.config as MJConfig | undefined;

/** @deprecated Use {@link Config}. */
export const config = Config;

/**
 * The discovered mj.config.cjs BEFORE any Zod parse, plus its path. The dynamic-package loader
 * needs the raw object (a parsed config keeps only the keys its schema names) and the file path
 * (the resolution anchor for packages the host, not the CLI, declares).
 */
export const GetRawConfig = (): { config: Record<string, unknown> | undefined; configFilePath?: string } => ({
  config: result?.config as Record<string, unknown> | undefined,
  configFilePath: result?.filepath || undefined,
});

/** @deprecated Use {@link GetRawConfig}. */
export const getRawConfig = GetRawConfig;

/**
 * Get validated config for commands that require database connection.
 *
 * Defaults to `'codegen'` mode (requires `CODEGEN_DB_USERNAME` / `CODEGEN_DB_PASSWORD` for DDL).
 * Pass `{ CredentialMode: 'runtime' }` for operational commands that prefer `DB_USERNAME` (or its alias `DB_USER`) / `DB_PASSWORD`
 * and fall back to `CODEGEN_DB_USERNAME` / `CODEGEN_DB_PASSWORD` when runtime credentials are unset.
 */
export const GetValidatedConfig = (options?: GetValidatedConfigOptions): MJConfig => {
  const mode: CredentialMode = options?.CredentialMode ?? 'codegen';
  if (mode === 'runtime') {
    const parsedConfig = mjRuntimeConfigSchema.safeParse(result?.config);
    const fieldEnvMap: Record<string, string> = {
      dbHost: 'DB_HOST',
      dbPort: 'DB_PORT',
      dbDatabase: 'DB_DATABASE',
      dbUsername: 'DB_USERNAME',
      dbPassword: 'DB_PASSWORD',
    };

    if (!parsedConfig.success) {
      const issues = parsedConfig.error.issues.map(i => {
        const field = i.path.join('.');
        const envVar = fieldEnvMap[field];
        return envVar ? `  - ${field} (env: ${envVar})` : `  - ${field}`;
      });
      throw new Error(
        `Database configuration is missing or empty. The following fields are required:\n` +
        `${issues.join('\n')}\n\n` +
        `Set these in your .env file or mj.config.cjs.`
      );
    }

    const data = parsedConfig.data;
    const isPgTokenAuth = data.dbPlatform === 'postgresql' && ResolvePgAuthMode() !== 'password';
    const runtimeUser = data.dbUsername?.trim() || process.env.DB_USER?.trim() || '';
    const runtimePass = data.dbPassword || '';
    const codegenUser = data.codeGenLogin?.trim() || '';
    const codegenPass = data.codeGenPassword || '';

    const missingCreds: string[] = [];
    let resolvedUser = '';
    let resolvedPass = '';

    if (runtimeUser) {
      resolvedUser = runtimeUser;
      resolvedPass = runtimePass;
      if (!isPgTokenAuth && !runtimePass) {
        missingCreds.push('  - dbPassword (env: DB_PASSWORD)');
      }
    } else if (runtimePass) {
      missingCreds.push('  - dbUsername (env: DB_USERNAME)');
    } else if (codegenUser || codegenPass) {
      resolvedUser = codegenUser;
      resolvedPass = codegenPass;
      if (!codegenUser) {
        missingCreds.push('  - dbUsername (env: DB_USERNAME or CODEGEN_DB_USERNAME)');
      }
      if (!isPgTokenAuth && !codegenPass) {
        missingCreds.push('  - dbPassword (env: DB_PASSWORD or CODEGEN_DB_PASSWORD)');
      }
    } else {
      missingCreds.push('  - dbUsername (env: DB_USERNAME)');
      if (!isPgTokenAuth) {
        missingCreds.push('  - dbPassword (env: DB_PASSWORD)');
      }
    }

    if (missingCreds.length > 0) {
      throw new Error(
        `Database credentials are missing or empty. The following fields are required:\n` +
        `${missingCreds.join('\n')}\n\n` +
        `Set DB_USERNAME and DB_PASSWORD (or CODEGEN_DB_USERNAME and CODEGEN_DB_PASSWORD as a fallback) in your .env file or mj.config.cjs.`
      );
    }

    return {
      ...data,
      dbUsername: resolvedUser,
      dbPassword: resolvedPass,
      codeGenLogin: codegenUser,
      codeGenPassword: codegenPass,
    };
  }

  const parsedConfig = mjConfigSchema.safeParse(result?.config);
  if (!parsedConfig.success) {
    const fieldEnvMap: Record<string, string> = {
      dbHost: 'DB_HOST',
      dbPort: 'DB_PORT',
      dbDatabase: 'DB_DATABASE',
      codeGenLogin: 'CODEGEN_DB_USERNAME',
      codeGenPassword: 'CODEGEN_DB_PASSWORD',
    };

    const issues = parsedConfig.error.issues.map(i => {
      const field = i.path.join('.');
      const envVar = fieldEnvMap[field];
      return envVar ? `  - ${field} (env: ${envVar})` : `  - ${field}`;
    });

    throw new Error(
      `Database credentials are missing or empty. The following fields are required:\n` +
      `${issues.join('\n')}\n\n` +
      `Set these in your .env file or mj.config.cjs. ` +
      `If using mj.config.cjs, ensure the field names match exactly (e.g. codeGenLogin, not dbUsername).`
    );
  }
  return parsedConfig.data;
};

/** @deprecated Use {@link GetValidatedConfig}. */
export const getValidatedConfig = GetValidatedConfig;

/**
 * Get optional config for commands that don't require database connection.
 * Returns undefined if no config exists, or partial config if it exists.
 */
export const GetOptionalConfig = (): Partial<MJConfig> | undefined => {
  const parsedConfig = mjConfigSchemaOptional.safeParse(result?.config);
  return parsedConfig.success ? parsedConfig.data : undefined;
};

/** @deprecated Use {@link GetOptionalConfig}. */
export const getOptionalConfig = GetOptionalConfig;

/**
 * Legacy function for backward compatibility with codegen.
 * Validates and returns updated config.
 * Returns undefined silently if config is invalid (command will handle the error).
 */
export const UpdatedConfig = (): MJConfig | undefined => {
  const freshSearchResult = explorer.search(process.cwd());
  // Merge fresh config with DEFAULT_CLI_CONFIG
  const freshMergedConfig: any = freshSearchResult?.config
    ? mergeConfigs(DEFAULT_CLI_CONFIG, freshSearchResult.config)
    : DEFAULT_CLI_CONFIG;

  const maybeConfig = mjConfigSchema.safeParse(freshMergedConfig);
  // Don't log errors here - let the calling command handle validation
  return maybeConfig.success ? maybeConfig.data : undefined;
};

/** @deprecated Use {@link UpdatedConfig}. */
export const updatedConfig = UpdatedConfig;

/**
 * Builds a SkywayConfig from the MJ CLI config and optional overrides.
 *
 * Handles:
 * - Database connection mapping (MJConfig fields → Skyway DatabaseConfig)
 * - Migration location resolution (local dir, remote git tag)
 * - Placeholder mapping (schemaPlaceholders, legacy mjSchema, flyway:defaultSchema)
 * - Baseline configuration
 */
export const GetSkywayConfig = async (
  mjConfig: MJConfig,
  tag?: string,
  schema?: string,
  dir?: string
): Promise<SkywayConfig> => {
  const targetSchema = schema || mjConfig.coreSchema;
  const isPG = mjConfig.dbPlatform === 'postgresql';

  let location = mjConfig.migrationsLocation;

  // When targeting PostgreSQL and no explicit --dir override, swap migrations → migrations-pg.
  // Skip if the path already contains 'migrations-pg' (e.g., user explicitly configured it)
  // so we don't create migrations-pg-pg paths.
  if (isPG && !dir && !location.includes('migrations-pg')) {
    location = location.replace(/\bmigrations\b/, 'migrations-pg');
  }

  if (dir && !tag) {
    location = dir.startsWith('filesystem:') ? dir : `filesystem:${dir}`;
  }
  if (tag) {
    // when tag is set, we want to fetch migrations from the github repo using the tag specified
    // we save those to a tmp dir and set that tmp dir as the migration location
    const tmp = mkdtempSync(tmpdir());
    const branch = /v?\d+\.\d+\.\d+/.test(tag) ? (tag.startsWith('v') ? tag : `v${tag}`) : tag;
    const git: SimpleGit = simpleGit(tmp);
    const sparseDir = isPG ? 'migrations-pg' : 'migrations';
    await git.clone(mjConfig.mjRepoUrl, tmp, ['--sparse', '--depth=1', '--branch', branch]);
    await git.raw(['sparse-checkout', 'set', sparseDir]);

    location = `filesystem:${tmp}`;

    if (dir) {
      const subPath = dir.replace(/^filesystem:/, '').replace(/^\.\//, '');
      location = `filesystem:${tmp}/${subPath}`;
    }
  }

  // Strip filesystem: prefix — Skyway uses plain filesystem paths
  const cleanLocation = location.replace(/^filesystem:/, '');

  // Build placeholders
  const placeholders: Record<string, string> = {};

  // Always provide the flyway:defaultSchema built-in so existing migration SQL works unchanged
  placeholders['flyway:defaultSchema'] = targetSchema;

  const schemaPlaceholders = mjConfig.SQLOutput?.schemaPlaceholders;

  if (schemaPlaceholders && schemaPlaceholders.length > 0) {
    // Use schemaPlaceholders from config (supports BCSaaS and other extensions)
    for (const { schema: schemaName, placeholder } of schemaPlaceholders) {
      const cleanPlaceholder = placeholder.replace(/^\$\{|\}$/g, '');
      // Skip Flyway built-in placeholders (already handled above)
      if (cleanPlaceholder.startsWith('flyway:')) continue;
      placeholders[cleanPlaceholder] = schemaName;
    }
  } else if (schema && schema !== mjConfig.coreSchema) {
    // Legacy behavior: Add mjSchema placeholder for non-core schemas
    placeholders['mjSchema'] = mjConfig.coreSchema;
  }

  const dialect: DatabaseDialect = mjConfig.dbPlatform === 'postgresql' ? 'postgresql' : 'sqlserver';

  const pgSecurity = dialect === 'postgresql' ? await ResolvePostgresMigrationSecurity(mjConfig) : undefined;
  const dbConfig = {
    Dialect: dialect,
    Server: mjConfig.dbHost,
    Port: mjConfig.dbPort,
    Database: mjConfig.dbDatabase,
    User: mjConfig.codeGenLogin,
    Password: mjConfig.codeGenPassword,
    // A token login: Skyway asks the source for each new connection, so a long run never presents
    // a token that expired after the first connection opened.
    ...(pgSecurity?.PasswordSource ? { PasswordProvider: pgSecurity.PasswordSource } : {}),
    Options: {
      Encrypt: mjConfig.dbEncrypt,
      TrustServerCertificate: mjConfig.dbTrustServerCertificate,
      RequestTimeout: mjConfig.dbRequestTimeout ?? DEFAULT_MIGRATION_REQUEST_TIMEOUT_MS,
      ...(pgSecurity?.SSL ? { SSL: pgSecurity.SSL } : {}),
    },
  };

  const provider = await createSkywayProvider(dialect, dbConfig);

  return {
    Database: dbConfig,
    Provider: provider,
    Migrations: {
      Locations: [cleanLocation],
      DefaultSchema: targetSchema,
      // Pass through the user's configured baselineVersion (or undefined).
      // skyway-core's config layer applies its own `?? '1'` default and the
      // resolver treats '1' as the auto-select-highest-baseline sentinel,
      // so MJCLI doesn't need to duplicate that defaulting.
      BaselineVersion: mjConfig.baselineVersion,
      BaselineOnMigrate: mjConfig.baselineOnMigrate,
      OutOfOrder: mjConfig.outOfOrder,
    },
    TransactionMode: mjConfig.transactionMode,
    Placeholders: Object.keys(placeholders).length > 0 ? placeholders : undefined,
  };
};

/** @deprecated Use {@link GetSkywayConfig}. */
export const getSkywayConfig = GetSkywayConfig;

/**
 * Wraps a PostgreSQL Skyway `DatabaseProvider` so pg_dump baseline headers
 * (notably `SET row_security = off;` in `B202607091514__v5.46.x__Baseline.pg.sql`)
 * cannot leak session state across migrations on Skyway's single-connection `pg.Pool`.
 *
 * Without resetting `row_security`, later migrations that access `FORCE ROW LEVEL SECURITY`
 * tables (such as `V202612100305` touching `NotetakerTemplate`) fail under unprivileged
 * non-`BYPASSRLS` managed-host logins with PostgreSQL 42501 (`query would be affected by
 * row-level security policy`).
 */
export function WrapPostgresProviderForSessionReset(provider: DatabaseProvider): DatabaseProvider {
  const wrapTransaction = (txn: ProviderTransaction): ProviderTransaction =>
    new Proxy(txn, {
      get(target, prop) {
        if (prop === 'Execute') {
          return async (sql: string): Promise<void> => {
            await target.Execute(sql);
            // Reset session-scoped GUC after each migration batch completes so per-run mode cannot
            // inherit `row_security = off` from an earlier baseline batch in the same transaction.
            await target.Execute('RESET row_security');
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

  return new Proxy(provider, {
    get(target, prop) {
      if (prop === 'BeginTransaction') {
        return async (): Promise<ProviderTransaction> => {
          const txn = await target.BeginTransaction();
          try {
            await txn.Execute('RESET row_security');
          } catch (err) {
            try {
              await txn.Rollback();
            } catch {
              // Preserve the original failure when best-effort rollback fails.
            }
            throw err;
          }
          return wrapTransaction(txn);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Creates the appropriate Skyway database provider based on the dialect.
 *
 * Requires @memberjunction/skyway-sqlserver or @memberjunction/skyway-postgres
 * to be installed. These are optional peer dependencies — install the one matching
 * your target database platform.
 */
async function createSkywayProvider(dialect: DatabaseDialect, dbConfig: SkywayConfig['Database']): Promise<DatabaseProvider> {
  if (dialect === 'postgresql') {
    try {
      const { PostgresProvider } = await import('@memberjunction/skyway-postgres');
      return WrapPostgresProviderForSessionReset(new PostgresProvider(dbConfig));
    } catch {
      throw new Error(
        'PostgreSQL provider not found. Install @memberjunction/skyway-postgres to use mj migrate with PostgreSQL.'
      );
    }
  } else {
    try {
      const { SqlServerProvider } = await import('@memberjunction/skyway-sqlserver');
      return new SqlServerProvider(dbConfig);
    } catch {
      throw new Error(
        'SQL Server provider not found. Install @memberjunction/skyway-sqlserver to use mj migrate with SQL Server.'
      );
    }
  }
}

/** The result of {@link ResolvePostgresMigrationSecurity}. */
export interface PostgresMigrationSecurity {
  SSL?: Record<string, unknown>;
  PasswordSource?: () => Promise<string>;
}

/**
 * TLS and password for a PostgreSQL migration run, from the shared `PG_SSL_*` and `PG_AUTH_MODE`
 * settings every MJ PostgreSQL client follows.
 *
 * For a token login, `PasswordSource` gives a token each time it is called. Pass it to every client
 * (Skyway as `PasswordProvider`, node-postgres as `password`), so each connection asks for its own.
 */
export async function ResolvePostgresMigrationSecurity(mjConfig: MJConfig): Promise<PostgresMigrationSecurity> {
  const ssl: PgSslConfig = BuildPgSslConfig(mjConfig.dbHost);
  // BuildPgPasswordSource refuses a token login whose TLS does not verify the server.
  const source = BuildPgPasswordSource(ResolvePgAuthMode(), {
    Host: mjConfig.dbHost,
    Port: mjConfig.dbPort ?? 5432,
    User: mjConfig.codeGenLogin ?? '',
    Database: mjConfig.dbDatabase,
  }, ssl);
  // Skyway types its SSL option as a plain record and treats `true` as "TLS, unverified", so pass
  // the object as a record and leave the option out for plain TCP.
  const sslRecord: Record<string, unknown> | undefined = typeof ssl === 'object' && ssl !== null ? Object.fromEntries(Object.entries(ssl)) : undefined;
  return source ? { SSL: sslRecord, PasswordSource: source } : { SSL: sslRecord };
}
