/**
 * User-provided configuration for a MemberJunction install.
 *
 * Configuration values are gathered via a layered resolution chain:
 * 1. **Defaults** — {@link InstallConfigDefaults} provides base values.
 * 2. **Environment variables** — {@link resolveFromEnvironment} reads `MJ_INSTALL_*` env vars.
 * 3. **Config file** — {@link loadConfigFile} reads a JSON file (`--config <path>`).
 * 4. **Programmatic** — `RunOptions.Config` or `CreatePlanInput.Config`.
 * 5. **Interactive prompts** — the {@link ConfigurePhase} emits `prompt` events;
 *    in `--yes` mode, remaining gaps are filled with defaults.
 *
 * The fully resolved config is written to `.env`, `mj.config.cjs`, and
 * Explorer `environment.ts` files by the configure phase.
 *
 * @module models/InstallConfig
 * @see ConfigurePhase — resolves and writes configuration files.
 * @see InstallConfigDefaults — default values for optional fields.
 * @see resolveFromEnvironment — reads config from `MJ_INSTALL_*` env vars.
 * @see loadConfigFile — reads config from a JSON file.
 * @see mergeConfigs — merges multiple partial configs (later wins).
 */
import fs from 'node:fs/promises';
import type { PackageManagerType } from './PackageManager.js';
export interface InstallConfig {
  // ── Database platform ────────────────────────────────────────────────

  /**
   * Database platform (default: `'sqlserver'`). Decides the default port, the
   * setup script the database phase generates and runs, and — for
   * `'postgresql'` — the `DB_PLATFORM` / `dbPlatform` settings written to `.env`
   * and `mj.config.cjs`. Set with `MJ_INSTALL_DB_PLATFORM`.
   */
  DatabasePlatform: 'sqlserver' | 'postgresql';

  // ── Database ──────────────────────────────────────────────────────────

  /** Database hostname or IP address (default: `"localhost"`). */
  DatabaseHost: string;

  /** Database TCP port (default: `1433` for SQL Server, `5432` for PostgreSQL). */
  DatabasePort: number;

  /** Target database name (common value: `"MemberJunction"`; no auto-applied default). */
  DatabaseName: string;

  /** Whether to trust self-signed TLS certificates (SQL Server only; common for local dev instances). */
  DatabaseTrustCert: boolean;

  // ── CodeGen credentials ───────────────────────────────────────────────

  /**
   * SQL login used by `mj codegen` and `mj migrate` to read/write schema metadata.
   * Granted `db_owner` and `mj_rls_bypass` on SQL Server (schema owner + `mj_rls_bypass`
   * on PostgreSQL) (common value: `"MJ_CodeGen"`; no auto-applied default).
   */
  CodeGenUser: string;

  /** Password for the CodeGen SQL login. */
  CodeGenPassword: string;

  // ── MJAPI credentials ────────────────────────────────────────────────

  /**
   * SQL login used by MJAPI at runtime for least-privilege data access.
   * On SQL Server, `mj-db-setup.sql` grants the MJ runtime roles (`cdp_UI`,
   * `cdp_Developer`, `cdp_Integration`), `VIEW DEFINITION ON SCHEMA::[__mj]`,
   * and explicit `OBJECT_ID`-guarded grants for UEP, System-only objects,
   * base tables read by shipped queries, and runtime `ExecuteSQL` base tables,
   * while removing `db_datareader` and
   * `db_datawriter` (note: the v5.46 baseline migration adds those two roles to
   * `MJ_Connect` during `mj migrate`, so the installer reconciles and verifies
   * the API login's grants immediately after migrating). Never granted
   * `db_owner` or `mj_rls_bypass` (common value: `"MJ_Connect"`; no auto-applied default).
   */
  APIUser: string;

  /** Password for the MJAPI SQL login. */
  APIPassword: string;

  // ── Database administrator (optional, used once) ──────────────────────

  /**
   * A SQL login with rights to create databases and logins (for example `sa`).
   * When the database and the two logins above are not set up yet, the database
   * phase signs in with this login and runs `mj-db-setup.sql` itself. It is used
   * only for that one step and is never written to `.env`, the install state, or
   * the diagnostic report. Interactive installs ask for it when it is needed.
   */
  DatabaseAdminUser?: string;

  /** Password for {@link DatabaseAdminUser}. Never persisted. */
  DatabaseAdminPassword?: string;

  // ── Ports ─────────────────────────────────────────────────────────────

  /** TCP port for the MJAPI GraphQL server (default: `4000`). */
  APIPort: number;

  /** TCP port for the MJExplorer Angular dev server (default: `4200` for distribution, `4201` for monorepo). */
  ExplorerPort: number;

  // ── Install mode ──────────────────────────────────────────────────────

  /**
   * Installation mode selection.
   * - `'distribution'` (default) — Downloads the lightweight bootstrap ZIP containing
   *   only MJAPI, MJExplorer, GeneratedEntities, and GeneratedActions as workspace
   *   packages. All `@memberjunction/*` packages come from npm.
   * - `'monorepo'` — Downloads the full MemberJunction source repository. Use this
   *   if you need to work on MJ framework code itself.
   */
  InstallMode: 'distribution' | 'monorepo';

  // ── Package manager ───────────────────────────────────────────────────

  /**
   * Package manager used to install and build the workspace.
   * - `'pnpm'` (default) — matches the era-6 platform manifest.
   * - `'npm'` — explicit override for environments that cannot add pnpm.
   *
   * There is no silent fallback: preflight hard-fails when the configured
   * package manager is not on PATH, so installs stay deterministic.
   */
  PackageManager: PackageManagerType;

  // ── Auth provider ─────────────────────────────────────────────────────

  /**
   * Authentication provider selection.
   * - `'entra'` — Microsoft Entra (MSAL) authentication.
   * - `'auth0'` — Auth0 authentication.
   * - `'local'` — Local development mock JWT authentication (localhost only, never for production).
   * - `'none'` — skip authentication setup (default for fresh installs).
   */
  AuthProvider: 'entra' | 'auth0' | 'local' | 'none';

  /**
   * Provider-specific configuration values (e.g., TenantID, ClientID, Domain).
   * Keys vary by {@link AuthProvider}:
   * - Entra: `TenantID`, `ClientID`
   * - Auth0: `Domain`, `ClientID`, `ClientSecret`
   */
  AuthProviderValues?: Record<string, string>;

  // ── AI API keys (optional) ────────────────────────────────────────────

  /** OpenAI API key for AI features. Leave blank to skip. */
  OpenAIKey?: string;

  /** Anthropic API key for AI features. Leave blank to skip. */
  AnthropicKey?: string;

  /** Mistral API key for AI features. Leave blank to skip. */
  MistralKey?: string;

  /** Google Gemini API key for AI features. Leave blank to skip. */
  GeminiKey?: string;

  /**
   * Base64-encoded 32-byte encryption key used for MJ field-level encryption.
   * If omitted, the installer will generate one automatically.
   */
  BaseEncryptionKey?: string;

  // ── New user creation (optional) ──────────────────────────────────────

  /**
   * Optional new user to create in the MJ database during install.
   * Populated interactively when the user opts in, or via `--config`.
   */
  CreateNewUser?: {
    /** Login username (defaults to email if left blank). */
    Username: string;
    /** Email address for the new user. */
    Email: string;
    /** First name. */
    FirstName: string;
    /** Last name. */
    LastName: string;
  };
}

/**
 * Partial configuration that can be loaded from a `--config` JSON file
 * or passed programmatically. Fields not present are prompted for
 * interactively during the {@link ConfigurePhase}; in `--yes` mode each
 * of those prompts resolves to its own default instead of being asked.
 */
export type PartialInstallConfig = Partial<InstallConfig>;

/**
 * Defaults applied before any prompting.
 *
 * Only fields that a phase **before** `configure` reads belong here. Anything
 * whose only default is a prompt fallback must NOT be listed: `CreatePlan`
 * spreads this object into the config, so a value here makes
 * `ConfigurePhase`'s `config.X = config.X ?? await prompt(...)` guard
 * permanently non-nullish and the prompt can never fire. `DatabaseTrustCert`
 * defaulted to `false` here, which is why interactive installs silently wrote an
 * empty `DB_TRUST_SERVER_CERTIFICATE` and failed `migrate` against every
 * self-signed (Docker, local) SQL Server — see #4562.
 *
 * The removed fields are still defaulted, twice over: every pre-`configure`
 * consumer carries its own `?? 'localhost'` / `?? 1433` / `?? 4000` / `?? 4200`
 * fallback, and each prompt passes the same value as its own default, so
 * `--yes` installs are unchanged.
 */
export const InstallConfigDefaults: PartialInstallConfig = {
  AuthProvider: 'none',
  InstallMode: 'distribution',
  PackageManager: 'pnpm',
};

// ── Environment variable mapping ──────────────────────────────────────────

/**
 * Maps `MJ_INSTALL_*` environment variables to {@link InstallConfig} fields.
 *
 * Used internally by {@link resolveFromEnvironment}.
 */
const ENV_VAR_MAP: ReadonlyArray<{
  EnvVar: string;
  Field: keyof InstallConfig;
  Parse: (value: string) => unknown;
}> = [
  { EnvVar: 'MJ_INSTALL_DB_PLATFORM',       Field: 'DatabasePlatform', Parse: (v) => ParseDatabasePlatform(v) },
  { EnvVar: 'MJ_INSTALL_DB_HOST',           Field: 'DatabaseHost',     Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_DB_PORT',           Field: 'DatabasePort',     Parse: (v) => parseInt(v, 10) },
  { EnvVar: 'MJ_INSTALL_DB_NAME',           Field: 'DatabaseName',     Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_DB_TRUST_CERT',     Field: 'DatabaseTrustCert', Parse: parseBooleanEnv },
  { EnvVar: 'MJ_INSTALL_CODEGEN_USER',      Field: 'CodeGenUser',      Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_CODEGEN_PASSWORD',  Field: 'CodeGenPassword',  Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_API_USER',          Field: 'APIUser',          Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_API_PASSWORD',      Field: 'APIPassword',      Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_DB_ADMIN_USER',     Field: 'DatabaseAdminUser',     Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_DB_ADMIN_PASSWORD', Field: 'DatabaseAdminPassword', Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_API_PORT',          Field: 'APIPort',          Parse: (v) => parseInt(v, 10) },
  { EnvVar: 'MJ_INSTALL_EXPLORER_PORT',     Field: 'ExplorerPort',     Parse: (v) => parseInt(v, 10) },
  { EnvVar: 'MJ_INSTALL_AUTH_PROVIDER',     Field: 'AuthProvider',     Parse: (v) => v as InstallConfig['AuthProvider'] },
  { EnvVar: 'MJ_INSTALL_OPENAI_KEY',        Field: 'OpenAIKey',        Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_ANTHROPIC_KEY',     Field: 'AnthropicKey',     Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_MISTRAL_KEY',       Field: 'MistralKey',       Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_GEMINI_KEY',        Field: 'GeminiKey',        Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_BASE_ENCRYPTION_KEY', Field: 'BaseEncryptionKey', Parse: (v) => v },
  { EnvVar: 'MJ_INSTALL_MODE',              Field: 'InstallMode',       Parse: (v) => v as InstallConfig['InstallMode'] },
  { EnvVar: 'MJ_INSTALL_PACKAGE_MANAGER',   Field: 'PackageManager',    Parse: (v) => v as InstallConfig['PackageManager'] },
];

/**
 * Auth-provider-specific environment variable mappings.
 *
 * These are resolved separately because they populate the nested
 * {@link InstallConfig.AuthProviderValues} record.
 */
const AUTH_ENV_VAR_MAP: ReadonlyArray<{
  EnvVar: string;
  Key: string;
}> = [
  { EnvVar: 'MJ_INSTALL_ENTRA_TENANT_ID',      Key: 'TenantID' },
  { EnvVar: 'MJ_INSTALL_ENTRA_CLIENT_ID',      Key: 'ClientID' },
  { EnvVar: 'MJ_INSTALL_AUTH0_DOMAIN',          Key: 'Domain' },
  { EnvVar: 'MJ_INSTALL_AUTH0_CLIENT_ID',       Key: 'ClientID' },
  { EnvVar: 'MJ_INSTALL_AUTH0_CLIENT_SECRET',   Key: 'ClientSecret' },
];

/**
 * Parse a database platform name. Accepts exactly the values MemberJunction's
 * own `DB_PLATFORM` accepts — `sqlserver` or `postgresql`, any case — so the
 * installer never writes a value MJAPI, CodeGen, or `mj migrate` would reject.
 *
 * @param value - Raw value from `MJ_INSTALL_DB_PLATFORM` or a config file.
 * @returns The normalized platform.
 * @throws When the value is anything else.
 */
export function ParseDatabasePlatform(value: string): InstallConfig['DatabasePlatform'] {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'sqlserver' || normalized === 'postgresql') {
    return normalized;
  }
  throw new Error(`Invalid database platform '${value}'. Use 'sqlserver' or 'postgresql'.`);
}

/**
 * Parse a string environment variable as a boolean.
 *
 * Accepts `'true'`, `'1'`, `'yes'` (case-insensitive) as truthy;
 * everything else is falsy.
 */
function parseBooleanEnv(value: string): boolean {
  return ['true', '1', 'yes'].includes(value.toLowerCase());
}

// ── Public functions ──────────────────────────────────────────────────────

/**
 * Read `MJ_INSTALL_*` environment variables and return a partial config.
 *
 * Only fields with a corresponding env var set are included. Fields without
 * an env var are omitted (not set to `undefined`), so they won't override
 * values from earlier layers in the config chain.
 *
 * @returns A partial config containing only the fields that have env vars set.
 *
 * @example
 * ```bash
 * export MJ_INSTALL_DB_HOST=prod-sql.example.com
 * export MJ_INSTALL_DB_NAME=MemberJunction
 * export MJ_INSTALL_CODEGEN_PASSWORD=secret123
 * ```
 * ```typescript
 * const envConfig = resolveFromEnvironment();
 * // { DatabaseHost: 'prod-sql.example.com', DatabaseName: 'MemberJunction', CodeGenPassword: 'secret123' }
 * ```
 */
export function ResolveFromEnvironment(): PartialInstallConfig {
  const config: PartialInstallConfig = {};

  for (const mapping of ENV_VAR_MAP) {
    const value = process.env[mapping.EnvVar];
    if (value !== undefined && value !== '') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (config as Record<string, unknown>)[mapping.Field] = mapping.Parse(value);
    }
  }

  // Resolve auth provider values from dedicated env vars
  const authValues: Record<string, string> = {};
  let hasAuthValues = false;
  for (const mapping of AUTH_ENV_VAR_MAP) {
    const value = process.env[mapping.EnvVar];
    if (value !== undefined && value !== '') {
      authValues[mapping.Key] = value;
      hasAuthValues = true;
    }
  }
  if (hasAuthValues) {
    config.AuthProviderValues = authValues;
  }

  return config;
}

/** @deprecated Use {@link ResolveFromEnvironment}. */
export function resolveFromEnvironment(): PartialInstallConfig {
  return ResolveFromEnvironment();
}

/** Canonical PascalCase keys accepted in `install.config.json`. */
const KNOWN_KEYS: ReadonlySet<string> = new Set<string>([
  'DatabasePlatform', 'DatabaseHost', 'DatabasePort', 'DatabaseName', 'DatabaseTrustCert',
  'DatabaseAdminUser', 'DatabaseAdminPassword',
  'CodeGenUser', 'CodeGenPassword', 'APIUser', 'APIPassword',
  'APIPort', 'ExplorerPort', 'AuthProvider', 'AuthProviderValues',
  'OpenAIKey', 'AnthropicKey', 'MistralKey', 'GeminiKey', 'BaseEncryptionKey', 'InstallMode', 'CreateNewUser',
  'PackageManager',
]);

/**
 * Aliases for legacy camelCase keys that shipped in pre-5.34 `install.config.json`
 * templates. The newer installer expects {@link KNOWN_KEYS} (PascalCase), but
 * we accept these too so existing user-authored config files don't silently
 * fall through to defaults.
 *
 * Maps `legacyKey` → canonical `PascalCaseKey`.
 */
const LEGACY_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  dbUrl: 'DatabaseHost',
  dbPort: 'DatabasePort',
  dbDatabase: 'DatabaseName',
  dbTrustServerCertificate: 'DatabaseTrustCert',
  codeGenLogin: 'CodeGenUser',
  codeGenPwD: 'CodeGenPassword',
  mjAPILogin: 'APIUser',
  mjAPIPwD: 'APIPassword',
  graphQLPort: 'APIPort',
  openAIAPIKey: 'OpenAIKey',
  anthropicAPIKey: 'AnthropicKey',
  mistralAPIKey: 'MistralKey',
  geminiAPIKey: 'GeminiKey',
});

/**
 * Legacy auth-provider-related keys that translate into a nested
 * {@link InstallConfig.AuthProviderValues} object on the canonical side.
 */
const LEGACY_AUTH_KEYS: ReadonlySet<string> = new Set([
  'authType', 'msalWebClientId', 'msalTenantId',
  'auth0ClientId', 'auth0ClientSecret', 'auth0Domain',
]);

/**
 * Legacy new-user-creation keys that translate into a nested
 * {@link InstallConfig.CreateNewUser} object on the canonical side.
 */
const LEGACY_USER_KEYS: ReadonlySet<string> = new Set([
  'createNewUser', 'userName', 'userEmail', 'userFirstName', 'userLastName',
]);

/**
 * Load a JSON config file and return it as a partial install config.
 *
 * Accepts both the canonical PascalCase keys ({@link InstallConfig}) and a
 * curated set of legacy camelCase aliases for backward compatibility with
 * `install.config.json` files written against pre-5.34 docs.
 *
 * Throws when the file is present but **no** recognized keys are found —
 * this catches the "I copied the old template and edited values but the
 * installer silently ignored everything" failure mode that was previously
 * a silent default-fallthrough.
 *
 * @param filePath - Absolute or relative path to the JSON config file.
 * @returns A partial config containing the fields recognized from the file.
 * @throws If the file cannot be read, contains invalid JSON, isn't an object,
 *         or contains keys but none are recognized.
 *
 * @example
 * ```typescript
 * const fileConfig = await loadConfigFile('./install.config.json');
 * ```
 */
export async function LoadConfigFile(filePath: string): Promise<PartialInstallConfig> {
  const raw = await fs.readFile(filePath, 'utf-8');
  const parsed: unknown = JSON.parse(raw);

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Config file must contain a JSON object, got ${Array.isArray(parsed) ? 'array' : typeof parsed}`);
  }

  const input = parsed as Record<string, unknown>;
  const config: PartialInstallConfig = {};
  const authValues: Record<string, string> = {};
  const newUser: Partial<NonNullable<InstallConfig['CreateNewUser']>> = {};
  let createNewUserOptIn = false;
  let recognized = 0;
  const unknownKeys: string[] = [];

  for (const key of Object.keys(input)) {
    const value = input[key];

    // 1. Canonical PascalCase key
    if (KNOWN_KEYS.has(key)) {
      (config as Record<string, unknown>)[key] = key === 'DatabasePlatform' ? ParseDatabasePlatform(String(value)) : value;
      recognized++;
      continue;
    }

    // 2. Direct legacy alias (1:1 rename, no value transformation)
    if (Object.prototype.hasOwnProperty.call(LEGACY_KEY_ALIASES, key)) {
      const canonicalKey = LEGACY_KEY_ALIASES[key];
      (config as Record<string, unknown>)[canonicalKey] = canonicalizeLegacyValue(canonicalKey, value);
      recognized++;
      continue;
    }

    // 3. Legacy auth keys → AuthProviderValues / AuthProvider
    if (LEGACY_AUTH_KEYS.has(key)) {
      applyLegacyAuthKey(key, value, config, authValues);
      recognized++;
      continue;
    }

    // 4. Legacy CreateNewUser keys → nested object
    if (LEGACY_USER_KEYS.has(key)) {
      if (key === 'createNewUser') {
        createNewUserOptIn = stringIsYes(value);
      } else if (typeof value === 'string') {
        applyLegacyUserKey(key, value, newUser);
      }
      recognized++;
      continue;
    }

    unknownKeys.push(key);
  }

  if (unknownKeys.length > 0) {
    // Surface typos / unsupported keys (e.g. `explorerPort` when only
    // MJ_INSTALL_EXPLORER_PORT env var is wired up) instead of silently
    // dropping them — which is the failure mode that bit Bug #7.
    console.warn(
      `Config file at ${filePath} has ${unknownKeys.length} unrecognized key(s): ${unknownKeys.join(', ')}. ` +
      `These will be ignored. Check for typos or consult the supported schema.`
    );
  }

  if (Object.keys(authValues).length > 0) {
    config.AuthProviderValues = { ...(config.AuthProviderValues ?? {}), ...authValues };
  }
  if (createNewUserOptIn && (newUser.Email || newUser.Username)) {
    config.CreateNewUser = {
      Username: newUser.Username ?? newUser.Email ?? '',
      Email: newUser.Email ?? '',
      FirstName: newUser.FirstName ?? '',
      LastName: newUser.LastName ?? '',
    };
  }

  if (Object.keys(input).length > 0 && recognized === 0) {
    throw new Error(
      `Config file at ${filePath} contains ${Object.keys(input).length} key(s) but none are recognized. ` +
      `Expected PascalCase keys like DatabaseHost, APIPort, AuthProvider. ` +
      `See docs at packages/MJInstaller/install-in-minutes-new.md ("Config File Format") for the supported schema, ` +
      `or check the install.config.json template at the repository root.`
    );
  }

  return config;
}

/** @deprecated Use {@link LoadConfigFile}. */
export async function loadConfigFile(filePath: string): Promise<PartialInstallConfig> {
  return LoadConfigFile(filePath);
}

/**
 * Some legacy keys carry string-encoded values ("Y"/"N") where the canonical
 * field is a boolean. Translate them in-place when we map.
 */
function canonicalizeLegacyValue(canonicalKey: string, value: unknown): unknown {
  if (canonicalKey === 'DatabaseTrustCert' && typeof value === 'string') {
    return stringIsYes(value);
  }
  return value;
}

/** Apply a single legacy auth-related key to the building config. */
function applyLegacyAuthKey(
  key: string,
  value: unknown,
  config: PartialInstallConfig,
  authValues: Record<string, string>
): void {
  if (key === 'authType' && typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (upper === 'MSAL' || upper === 'ENTRA') {
      config.AuthProvider = 'entra';
    } else if (upper === 'AUTH0') {
      config.AuthProvider = 'auth0';
    } else if (upper === 'LOCAL') {
      config.AuthProvider = 'local';
    } else if (upper === 'NONE' || value === '') {
      config.AuthProvider = 'none';
    }
    return;
  }
  if (typeof value !== 'string') return;
  switch (key) {
    case 'msalWebClientId': authValues.ClientID = value; break;
    case 'msalTenantId':    authValues.TenantID = value; break;
    case 'auth0ClientId':   authValues.ClientID = value; break;
    case 'auth0ClientSecret': authValues.ClientSecret = value; break;
    case 'auth0Domain':     authValues.Domain = value; break;
  }
}

/** Apply a single legacy CreateNewUser-related key to the building object. */
function applyLegacyUserKey(
  key: string,
  value: string,
  newUser: Partial<NonNullable<InstallConfig['CreateNewUser']>>
): void {
  switch (key) {
    case 'userName':      newUser.Username  = value; break;
    case 'userEmail':     newUser.Email     = value; break;
    case 'userFirstName': newUser.FirstName = value; break;
    case 'userLastName':  newUser.LastName  = value; break;
  }
}

/** "Y"/"y"/"yes"/"true"/"1" → true; anything else → false. */
function stringIsYes(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return false;
  const lower = value.trim().toLowerCase();
  return lower === 'y' || lower === 'yes' || lower === 'true' || lower === '1';
}

/**
 * Merge multiple partial configs into one. Later sources override earlier ones.
 *
 * Only fields that are explicitly present (not `undefined`) in a source
 * override the corresponding field from earlier sources. The
 * `AuthProviderValues` record is shallow-merged (keys from later sources
 * override keys from earlier sources, but unmentioned keys are preserved).
 *
 * @param sources - Partial configs in priority order (lowest first).
 * @returns A single merged partial config.
 *
 * @example
 * ```typescript
 * const merged = mergeConfigs(
 *   InstallConfigDefaults,          // lowest priority
 *   resolveFromEnvironment(),       // env vars override defaults
 *   await loadConfigFile('c.json'), // file overrides env vars
 *   runOptions.Config ?? {},        // CLI overrides file
 * );
 * ```
 */
export function MergeConfigs(...sources: PartialInstallConfig[]): PartialInstallConfig {
  const result: PartialInstallConfig = {};

  for (const source of sources) {
    for (const key of Object.keys(source) as (keyof InstallConfig)[]) {
      const value = source[key];
      if (value === undefined) continue;

      if (key === 'AuthProviderValues' && typeof value === 'object' && value !== null) {
        // Shallow-merge AuthProviderValues
        result.AuthProviderValues = {
          ...result.AuthProviderValues,
          ...(value as Record<string, string>),
        };
      } else {
        (result as Record<string, unknown>)[key] = value;
      }
    }
  }

  return result;
}

/** @deprecated Use {@link MergeConfigs}. */
export function mergeConfigs(...sources: PartialInstallConfig[]): PartialInstallConfig {
  return MergeConfigs(...sources);
}
