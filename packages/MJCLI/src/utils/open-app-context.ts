/**
 * Shared context builder for MJ Open App CLI commands.
 *
 * Constructs the OrchestratorContext needed by the engine's install/upgrade/remove
 * functions, using the MJ entity framework (Metadata, RunView, BaseEntity). The
 * backing data provider is db-generic and is bootstrapped by MetadataSync's shared
 * provider lifecycle (`initializeProvider`), which selects SQL Server (default) or
 * PostgreSQL from the configured platform — so `mj app …` and `mj sync` share ONE
 * provider-init implementation, and the engine's platform-aware install/migration
 * paths receive a provider whose `Dialect.PlatformKey` matches the real database.
 */
import ora from 'ora-classic';
import { IsInteractiveRun } from '../lib/interactive-guard.js';
import { input, confirm, select, password } from '@inquirer/prompts';
import { createRequire } from 'node:module';
import { BaseEngineSweeper, UserInfo, type DatabaseProviderBase } from '@memberjunction/core';
import { GetServerPrincipal, ResolveRLSEnforcementRolloutConfig, UserCache } from '@memberjunction/generic-database-provider';
import { initializeProvider, cleanupProvider } from '@memberjunction/metadata-sync';
import type { GitHubClientOptions, GitHubTokenSource } from '@memberjunction/open-app-engine';
import { GetOptionalConfig, GetRawConfig, GetValidatedConfig, ResolvePostgresMigrationSecurity, type CredentialMode } from '../config.js';

type ResolvedConfig = ReturnType<typeof GetValidatedConfig>;

/** Options for initializing the shared CLI database provider. */
export interface ProviderInitOptions {
  CredentialMode?: CredentialMode;
}

// ─────────────────────────────────────────────────────────────────────────────
// Provider initialization — delegated to MetadataSync's shared, db-generic
// provider lifecycle (lazy singleton; SQL Server or PostgreSQL). It builds +
// registers the provider and, on both platforms, populates UserCache (PG via its
// vwUsers/vwUserRoles bootstrap) — so getSystemUserInfo() reads UserCache uniformly.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Initializes (or returns the already-initialized) MJ data provider for the
 * configured platform, by adapting MJCLI's config to the `MJConfig` shape that
 * MetadataSync's shared `initializeProvider` consumes.
 */
export async function EnsureProviderInitialized(options?: ProviderInitOptions): Promise<DatabaseProviderBase> {
  const credentialMode: CredentialMode = options?.CredentialMode ?? 'codegen';
  const config = options?.CredentialMode
    ? GetValidatedConfig({ CredentialMode: credentialMode })
    : GetValidatedConfig();
  return initializeProvider(toMJConfig(config, credentialMode));
}

/**
 * Adapts MJCLI's `ResolvedConfig` to MetadataSync's `MJConfig`, selecting runtime
 * (`dbUsername`/`dbPassword`) or DDL (`codeGenLogin`/`codeGenPassword`) credentials
 * according to `credentialMode`.
 */
function toMJConfig(config: ResolvedConfig, credentialMode: CredentialMode) {
  const useRuntimeCreds = credentialMode === 'runtime' && Boolean(config.dbUsername);
  return {
    dbPlatform: config.dbPlatform,
    dbHost: config.dbHost,
    dbPort: config.dbPort,
    dbDatabase: config.dbDatabase,
    dbUsername: useRuntimeCreds ? config.dbUsername! : config.codeGenLogin,
    dbPassword: useRuntimeCreds ? (config.dbPassword ?? '') : config.codeGenPassword,
    dbEncrypt: config.dbHost.includes('.database.windows.net') ? 'Y' : 'N',
    dbTrustServerCertificate: config.dbTrustServerCertificate ? 'Y' : 'N',
    // Plumb the configured request timeout through to the shared provider pool so
    // long-running `mj app …` operations (e.g. remove dropping a large schema) don't
    // hit mssql's 15s default. Without this, RequestTimeout only reached the migration
    // runner and never the pool that executes the schema DROPs.
    dbRequestTimeout: config.dbRequestTimeout,
    mjCoreSchema: config.coreSchema ?? '__mj',
    // Pass the startup section through so initializeProvider's mode resolution
    // (CLI default 'task') can honor an explicit mj.config.cjs startup.mode.
    startup: config.startup,
    // The runtime login has no policy bypass, so its sessions must carry the user identity.
    ...(credentialMode === 'runtime' ? { RLSEnforcementRolloutConfig: ResolveRLSEnforcementRolloutConfig(GetRawConfig().config) } : {}),
  };
}

/** Active verbose spinner created by {@link BuildOrchestratorContext}, stopped on teardown. */
let activeVerboseSpinner: ReturnType<typeof ora> | undefined;

/**
 * Closes shared database connections, stops active CLI spinners, and cancels background
 * refresh/sweeper timers so Node's event loop can exit cleanly.
 */
export async function CloseConnectionPool(): Promise<void> {
  if (activeVerboseSpinner) {
    activeVerboseSpinner.stop();
    activeVerboseSpinner = undefined;
  }
  UserCache.Instance.StopStalenessChecks();
  BaseEngineSweeper.Instance.Stop();
  await cleanupProvider();
}

/** @deprecated Use {@link CloseConnectionPool}. */
export async function closeConnectionPool(): Promise<void> {
  return CloseConnectionPool();
}

// ─────────────────────────────────────────────────────────────────────────────
// System User
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolves the system user for Open App operations.
 * Falls back to Owner user, then first active user if no system user exists.
 */
function getSystemUserInfo(): UserInfo {
  // UserCache is populated by initializeProvider on BOTH platforms (PG via its
  // vwUsers/vwUserRoles bootstrap), so the same lookup works regardless of backend.
  // Active system user, else lowest-ID active Owner. Never an arbitrary user.
  const principal = GetServerPrincipal();
  if (principal) {
    return principal;
  }

  throw new Error('No active system user or Owner found in UserCache. Cannot determine a user for Open App operations.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Builds a context user for CLI commands.
 * Initializes the MJ runtime and returns the system user.
 */
export async function BuildContextUser(options?: ProviderInitOptions): Promise<UserInfo> {
  await EnsureProviderInitialized(options);
  return getSystemUserInfo();
}

/** @deprecated Use {@link BuildContextUser}. */
export async function buildContextUser(options?: ProviderInitOptions): Promise<UserInfo> {
  return BuildContextUser(options);
}

/**
 * Builds the full OrchestratorContext for install/upgrade/remove/disable/enable commands.
 */
export async function BuildOrchestratorContext(
  command: ContextLogger,
  verbose?: boolean,
  interactive: boolean = true,
): Promise<OrchestratorContextShape> {
  const config = GetValidatedConfig();
  const provider = await EnsureProviderInitialized();
  const contextUser = getSystemUserInfo();
  // PostgreSQL: the install's migration run and metadata refresh follow the shared PG_SSL_* and
  // PG_AUTH_MODE settings, like `mj migrate`.
  const pgSecurity = config.dbPlatform === 'postgresql' ? await ResolvePostgresMigrationSecurity(config) : undefined;

  return {
    ...buildPackageStepFields(config, command, verbose, interactive),
    ContextUser: contextUser,
    DatabaseProvider: provider,
    DatabaseConfig: {
      Host: config.dbHost,
      Port: config.dbPort,
      Database: config.dbDatabase,
      User: config.codeGenLogin,
      Password: config.codeGenPassword,
      Encrypt: config.dbEncrypt,
      TrustServerCertificate: config.dbTrustServerCertificate,
      RequestTimeout: config.dbRequestTimeout,
      ...(pgSecurity?.SSL ? { SSL: pgSecurity.SSL } : {}),
      ...(pgSecurity?.PasswordSource ? { PasswordSource: pgSecurity.PasswordSource } : {}),
    },
  };
}

/**
 * Builds the context for the package step of `mj app install --packages-only` and
 * `mj app upgrade --packages-only`. Reads mj.config.cjs without requiring database settings and
 * opens no database connection, so it works in a Docker build where no database exists.
 */
export function BuildPackageStepContext(
  command: ContextLogger,
  verbose?: boolean,
  interactive: boolean = true,
): PackageStepContextShape {
  return buildPackageStepFields(GetOptionalConfig() ?? {}, command, verbose, interactive);
}

/** The command methods the context builders report through. */
type ContextLogger = { log: (msg: string) => void; warn: (msg: string | Error) => void };

/** The context fields that need no database: config paths, GitHub options, MJ version and callbacks. */
function buildPackageStepFields(
  config: Partial<ResolvedConfig>,
  command: ContextLogger,
  verbose: boolean | undefined,
  interactive: boolean,
): PackageStepContextShape {
  return {
    GitHubOptions: BuildGitHubOptions(config),
    RepoRoot: process.cwd(),
    MJVersion: getMJVersion(),
    ServerPackagePath: config.openApps?.serverPackagePath,
    ClientPackagePath: config.openApps?.clientPackagePath,
    PackageManager: config.openApps?.packageManager,
    VersionStrategy: config.openApps?.versionStrategy,
    // Zod infers object fields as optional; runtime schema validates they're present
    AdditionalTargets: config.openApps?.additionalTargets as Array<{ Path: string; Role: 'server' | 'client' }> | undefined,
    MJCoreSchema: config.coreSchema ?? '__mj',
    MigrationPlaceholders: config.openApps?.migrationPlaceholders,
    Callbacks: buildCallbacks(command, verbose, interactive),
  };
}

/**
 * Progress callbacks for the engine. Prompt callbacks are added only when this run may prompt:
 * their absence tells in-process hook modules (e.g. a setup wizard) to use env/defaults instead
 * of blocking on @inquirer (which errors in CI). `interactive` is the per-command opt-out
 * (--non-interactive); IsInteractiveRun() is the global rule.
 */
function buildCallbacks(command: ContextLogger, verbose: boolean | undefined, interactive: boolean): PackageStepContextShape['Callbacks'] {
  const spinner = verbose ? ora() : undefined;
  if (spinner) {
    activeVerboseSpinner?.stop();
    activeVerboseSpinner = spinner;
  }
  const wantPrompts = interactive && IsInteractiveRun();
  return {
    OnProgress: (phase: string, message: string) => spinner?.start(`[${phase}] ${message}`),
    OnSuccess: (phase: string, message: string) => spinner?.succeed(`[${phase}] ${message}`),
    OnError: (phase: string, message: string) => command.warn(`[${phase}] ${message}`),
    OnWarn: (phase: string, message: string) => command.warn(`[${phase}] ${message}`),
    OnLog: (message: string) => command.log(message),
    // The spinner is paused so a prompt renders cleanly.
    ...(wantPrompts
      ? {
          OnPromptInput: async (message: string, opts?: { default?: string }) => {
            spinner?.stop();
            return await input({ message, default: opts?.default });
          },
          OnPromptConfirm: async (message: string, opts?: { default?: boolean }) => {
            spinner?.stop();
            return await confirm({ message, default: opts?.default });
          },
          OnPromptSelect: async (message: string, choices: Array<{ name: string; value: string }>) => {
            spinner?.stop();
            return await select({ message, choices });
          },
          OnPromptPassword: async (message: string) => {
            spinner?.stop();
            return await password({ message, mask: true });
          },
        }
      : {}),
  };
}

/** @deprecated Use {@link BuildOrchestratorContext}. */
export async function buildOrchestratorContext(
  command: { log: (msg: string) => void; warn: (msg: string | Error) => void },
  verbose?: boolean,
  interactive: boolean = true,
): Promise<OrchestratorContextShape> {
  return BuildOrchestratorContext(command, verbose, interactive);
}

/**
 * Structural type matching OrchestratorContext from the engine.
 * Defined here to avoid a compile-time import of the engine package.
 */
interface OrchestratorContextShape extends PackageStepContextShape {
  ContextUser: UserInfo;
  DatabaseProvider: DatabaseProviderBase;
  DatabaseConfig: {
    Host: string;
    Port: number;
    Database: string;
    User: string;
    Password: string;
    TrustedConnection?: boolean;
    Encrypt?: boolean;
    TrustServerCertificate?: boolean;
    RequestTimeout?: number;
    SSL?: Record<string, unknown>;
  };
}

/**
 * Structural type matching PackageStepContext from the engine.
 * Defined here to avoid a compile-time import of the engine package.
 */
interface PackageStepContextShape {
  GitHubOptions: {
    Token?: string;
    TokenMap?: Record<string, string>;
  };
  RepoRoot: string;
  MJVersion: string;
  ServerPackagePath?: string;
  ClientPackagePath?: string;
  PackageManager?: 'npm' | 'pnpm' | 'yarn';
  VersionStrategy?: 'semver' | 'exact' | 'catalog' | 'workspace' | 'auto';
  AdditionalTargets?: Array<{ Path: string; Role: 'server' | 'client' }>;
  MJCoreSchema?: string;
  MigrationPlaceholders?: Record<string, string>;
  Callbacks?: {
    OnProgress?: (phase: string, message: string) => void;
    OnSuccess?: (phase: string, message: string) => void;
    OnError?: (phase: string, message: string) => void;
    OnWarn?: (phase: string, message: string) => void;
    OnLog?: (message: string) => void;
    OnPromptInput?: (message: string, opts?: { default?: string }) => Promise<string>;
    OnPromptConfirm?: (message: string, opts?: { default?: boolean }) => Promise<boolean>;
    OnPromptSelect?: (message: string, choices: Array<{ name: string; value: string }>) => Promise<string>;
    OnPromptPassword?: (message: string) => Promise<string>;
  };
}

/**
 * Filters a token map from config, removing entries where the env var resolved to undefined.
 * This happens when mj.config.cjs references process.env.SOME_TOKEN but the var isn't set.
 */
/**
 * Builds the GitHub client options every `mj app *` command should use: the default token PLUS the
 * per-repo `TokenMap`.
 *
 * Shared so no command can build a partial `{ Token }` of its own. A command that omits `TokenMap`
 * silently loses access to any private repo whose token is configured per-repo rather than globally
 * — and for a read-only check that shows up as "up to date" (a 404 is indistinguishable from
 * "no releases"), not as an error.
 */
export function BuildGitHubOptions(config: {
  openApps?: { github?: { token?: string; tokens?: Record<string, string | undefined> } };
}): GitHubClientOptions {
  const configToken = config.openApps?.github?.token;
  const envToken = process.env.GITHUB_TOKEN;
  // Recorded so a "cannot read this repository" message names the token that was actually used:
  // a config token silently beats GITHUB_TOKEN, so exporting a fresh one changes nothing.
  const tokenSource: GitHubTokenSource | undefined = configToken != null ? 'Config' : envToken != null ? 'Environment' : undefined;
  return {
    Token: configToken ?? envToken,
    TokenMap: filterDefinedTokens(config.openApps?.github?.tokens),
    TokenSource: tokenSource,
  };
}

/** @deprecated Use {@link BuildGitHubOptions}. */
export function buildGitHubOptions(config: {
  openApps?: { github?: { token?: string; tokens?: Record<string, string | undefined> } };
}): GitHubClientOptions {
  return BuildGitHubOptions(config);
}

function filterDefinedTokens(tokens: Record<string, string | undefined> | undefined): Record<string, string> | undefined {
  if (!tokens) return undefined;
  const filtered: Record<string, string> = {};
  for (const [url, token] of Object.entries(tokens)) {
    if (token) {
      filtered[url] = token;
    }
  }
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

// createRequire is needed because getMJVersion uses require.resolve() to locate
// package.json files. This package is ESM ("type": "module"), so the CommonJS
// `require` global is not available at runtime on Node 22+. createRequire
// provides a CJS-compatible resolver scoped to this file's URL.
const require = createRequire(import.meta.url);

/** Reads the current MJ version. Tries @memberjunction/core first, then local MJGlobal. */
function getMJVersion(): string {
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');

  // Try installed @memberjunction/core (works for all project layouts)
  try {
    const corePkgPath = require.resolve('@memberjunction/core/package.json');
    const pkgJson: { version: string } = JSON.parse(readFileSync(corePkgPath, 'utf-8'));
    return pkgJson.version;
  } catch { /* not found */ }

  // Fall back to local monorepo MJGlobal
  try {
    const raw: string = readFileSync(resolve(process.cwd(), 'packages/MJGlobal/package.json'), 'utf-8');
    const pkgJson: { version: string } = JSON.parse(raw);
    return pkgJson.version;
  } catch {
    throw new Error(
      'Could not determine MJ version. Ensure @memberjunction/core is installed or packages/MJGlobal/package.json exists.'
    );
  }
}
