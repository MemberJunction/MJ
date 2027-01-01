/**
 * Phase E — Configuration
 *
 * Gathers user configuration via prompt events (or reads from `--config` /
 * `--yes` defaults), then generates the three configuration file families:
 *
 * 1. **`.env`** — Database credentials, API keys, port settings, auth config,
 *    and `MJ_BASE_ENCRYPTION_KEY` for field-level encryption.
 *    Written to both the repo root and `packages/MJAPI/.env`.
 * 2. **`mj.config.cjs`** — CodeGen configuration (host, port, database, schema,
 *    optional new user setup, and `encryptionKeys` block).
 * 3. **Explorer environment files** — `environment.ts` and
 *    `environment.development.ts` in `packages/MJExplorer/src/environments/`.
 *
 * **Preserve-vs-patch strategy**: If a configuration file already exists it is
 * preserved, but the installer will patch in `MJ_BASE_ENCRYPTION_KEY` and
 * `encryptionKeys` support if they are missing. This lets users re-run the
 * installer without losing hand-edited configuration while still gaining new
 * required settings.
 *
 * @module phases/ConfigurePhase
 * @see InstallConfig — the full configuration interface.
 * @see InstallConfigDefaults — pre-`configure` defaults read by earlier
 *   phases; most fields prompted for here are not in that set, and in
 *   `--yes` mode each prompt resolves to its own default instead.
 */

import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { InstallerEventEmitter } from '../events/InstallerEvents.js';
import type { InstallConfig, PartialInstallConfig } from '../models/InstallConfig.js';
import { FileSystemAdapter } from '../adapters/FileSystemAdapter.js';

/**
 * Input context for the configure phase.
 *
 * @see ConfigurePhase.Run
 */
export interface ConfigureContext {
  /** Absolute path to the target install directory. */
  Dir: string;
  /** Partial config — missing fields will be prompted for interactively. */
  Config: PartialInstallConfig;
  /** Non-interactive mode — use defaults for missing fields. */
  Yes: boolean;
  /** Event emitter for progress, prompt, and log events. */
  Emitter: InstallerEventEmitter;
  /**
   * When `true`, overwrite existing config files (`.env`, `mj.config.cjs`,
   * `environment.ts`) with installer-generated values instead of preserving them.
   */
  OverwriteConfig?: boolean;
  /**
   * Concrete release tag resolved by the scaffold phase (e.g. `'v5.38.0'`). When
   * provided, it is pinned into `mj.config.cjs` as `mjRepoVersion` so later
   * `mj migrate` runs target the same version as the installed code.
   */
  ResolvedVersion?: string;
}

/**
 * Result of the configure phase.
 *
 * @see ConfigurePhase.Run
 */
export interface ConfigureResult {
  /** Fully resolved configuration (all fields populated). */
  Config: InstallConfig;
  /** Absolute paths of files that were created or patched (not preserved). */
  FilesWritten: string[];
}

/**
 * Phase E — Gathers configuration and generates `.env`, `mj.config.cjs`,
 * and Explorer environment files.
 *
 * @example
 * ```typescript
 * const configure = new ConfigurePhase();
 * const result = await configure.Run({
 *   Dir: '/path/to/install',
 *   Config: { DatabaseHost: 'localhost' },
 *   Yes: false,
 *   Emitter: emitter,
 * });
 * console.log(`Created: ${result.FilesWritten.join(', ')}`);
 * ```
 */

/** The connection values an install cannot run without, by their InstallConfig key. */
const REQUIRED_CONNECTION_KEYS = ['DatabaseHost', 'DatabaseName', 'CodeGenUser', 'CodeGenPassword', 'APIUser', 'APIPassword'] as const;

/**
 * The required connection values left empty after config resolution — what a `--yes` install
 * could not fill from defaults, MJ_INSTALL_* variables, or a config file.
 */
export function FindUnsetRequiredConfig(config: Pick<InstallConfig, (typeof REQUIRED_CONNECTION_KEYS)[number]>): string[] {
  return REQUIRED_CONNECTION_KEYS.filter((key) => !String(config[key] ?? '').trim());
}

export class ConfigurePhase {
  private fileSystem = new FileSystemAdapter();

  /**
   * Execute the configure phase: resolve config, generate files.
   *
   * @param context - Configure input with directory, partial config, mode, and emitter.
   * @returns The fully resolved config and list of files written.
   */
  async Run(context: ConfigureContext): Promise<ConfigureResult> {
    const { Emitter: emitter } = context;
    const overwrite = context.OverwriteConfig ?? false;
    const filesWritten: string[] = [];
    const filesPreserved: string[] = [];

    // Step 1: Gather config values (prompts or defaults)
    emitter.Emit('step:progress', {
      Type: 'step:progress',
      Phase: 'configure',
      Message: 'Gathering configuration...',
    });

    const config = await this.resolveConfig(context.Config, context.Yes, emitter);

    if (overwrite) {
      emitter.Emit('log', {
        Type: 'log',
        Level: 'info',
        Message: 'Overwrite mode enabled — existing config files will be regenerated.',
      });
    }

    // Step 2: .env files — preserve existing, create if missing, patch encryption key
    const envPath = path.join(context.Dir, '.env');
    const mjapiEnvPath = await this.resolveMjapiEnvPath(context.Dir);

    if (!overwrite && await this.fileSystem.FileExists(envPath)) {
      const existingRootEnv = await this.fileSystem.ReadText(envPath);
      let patchedRootEnv = this.ensureEnvVar(
        existingRootEnv,
        'MJ_BASE_ENCRYPTION_KEY',
        config.BaseEncryptionKey ?? ''
      );
      if (config.AuthProvider === 'local') {
        patchedRootEnv = this.ensureEnvVar(patchedRootEnv, 'MJ_DEV_AUTH_ENABLED', 'true');
      }

      if (patchedRootEnv !== existingRootEnv) {
        await this.fileSystem.WriteText(envPath, patchedRootEnv);
        filesWritten.push(envPath);
      } else {
        filesPreserved.push(envPath);
      }

      // If MJAPI .env doesn't exist but root does, copy root → MJAPI
      const mjapiDir = path.dirname(mjapiEnvPath);
      if (await this.fileSystem.DirectoryExists(mjapiDir) && !(await this.fileSystem.FileExists(mjapiEnvPath))) {
        await this.fileSystem.WriteText(mjapiEnvPath, patchedRootEnv);
        filesWritten.push(mjapiEnvPath);
      } else if (await this.fileSystem.FileExists(mjapiEnvPath)) {
        const existingMjapiEnv = await this.fileSystem.ReadText(mjapiEnvPath);
        // Sync DB/auth fields from root to MJAPI — root is the canonical source
        // of database settings (anyone editing them edits root). Without this,
        // MJAPI keeps the original values from initial install and silently
        // fails to connect when the user updates root .env.
        let patchedMjapiEnv = this.syncEnvFieldsFromRoot(existingMjapiEnv, patchedRootEnv);
        patchedMjapiEnv = this.ensureEnvVar(
          patchedMjapiEnv,
          'MJ_BASE_ENCRYPTION_KEY',
          config.BaseEncryptionKey ?? ''
        );
        if (config.AuthProvider === 'local') {
          patchedMjapiEnv = this.ensureEnvVar(patchedMjapiEnv, 'MJ_DEV_AUTH_ENABLED', 'true');
        }

        if (patchedMjapiEnv !== existingMjapiEnv) {
          await this.fileSystem.WriteText(mjapiEnvPath, patchedMjapiEnv);
          filesWritten.push(mjapiEnvPath);
        } else {
          filesPreserved.push(mjapiEnvPath);
        }
      }
    } else {
      await this.writeEnvFile(envPath, config);
      filesWritten.push(envPath);
      const mjapiDir = path.dirname(mjapiEnvPath);
      if (await this.fileSystem.DirectoryExists(mjapiDir)) {
        await this.writeEnvFile(mjapiEnvPath, config);
        filesWritten.push(mjapiEnvPath);
      }
    }

    // Step 2.5: .gitignore — guarantee the secrets just written (.env, .env.*) are
    // git-ignored. Scaffolded MJ projects historically shipped without a .gitignore,
    // so a `git init && git add .` committed real .env credentials into public repos.
    const gitignoreResult = await this.ensureGitignoreProtectsEnv(context.Dir);
    if (gitignoreResult.Written) {
      filesWritten.push(gitignoreResult.Path);
    } else {
      filesPreserved.push(gitignoreResult.Path);
    }

    // Step 3: mj.config.cjs — preserve existing, create if missing, patch encryption + user
    const configCjsPath = path.join(context.Dir, 'mj.config.cjs');
    if (!overwrite && await this.fileSystem.FileExists(configCjsPath)) {
      const existingContent = await this.fileSystem.ReadText(configCjsPath);
      let updatedContent = this.ensureEncryptionKeysBlock(existingContent);

      if (config.CreateNewUser) {
        updatedContent = this.patchNewUserSetup(updatedContent, config.CreateNewUser);
      }

      if (context.ResolvedVersion) {
        updatedContent = this.patchRepoVersion(updatedContent, context.ResolvedVersion);
      }

      if (updatedContent !== existingContent) {
        await this.fileSystem.WriteText(configCjsPath, updatedContent);
        filesWritten.push(configCjsPath);
      } else {
        filesPreserved.push(configCjsPath);
      }
    } else {
      emitter.Emit('step:progress', {
        Type: 'step:progress',
        Phase: 'configure',
        Message: 'Writing mj.config.cjs...',
      });
      await this.writeMjConfigCjs(configCjsPath, config, context.ResolvedVersion);
      filesWritten.push(configCjsPath);
    }

    // Step 3.5: Backfill auth values from any existing .env files into the
    // config so that Explorer environment patching has real values to work
    // with. This covers the case where the root .env was freshly written
    // with empty auth but packages/MJAPI/.env has real credentials from a
    // previous install.
    await this.backfillAuthFromEnv(context.Dir, config);

    // Step 4: Explorer environment files — preserve existing, create if missing
    const envFilesResult = await this.updateExplorerEnvironments(context.Dir, config, emitter, overwrite);
    filesWritten.push(...envFilesResult.Written);
    filesPreserved.push(...envFilesResult.Preserved);

    // Step 4b: Explorer ng serve port — patch the start script if ExplorerPort
    // differs from Angular's default (4200). Without this, `ng serve` ignores
    // the user's configured port and the dev server collides with anything
    // else on 4200.
    const explorerPortPatched = await this.patchExplorerNgServePort(context.Dir, config);
    if (explorerPortPatched) {
      filesWritten.push(explorerPortPatched);
    }

    // Auth-not-configured warning — more specific than the generic defaults warning
    if (config.AuthProvider === 'none') {
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'configure',
        Message: 'Authentication provider is not configured. '
          + 'MJExplorer will NOT start until you set up authentication. '
          + 'To fix: (1) Register an Azure AD (Entra) or Auth0 application, '
          + '(2) Edit packages/MJExplorer/src/environments/environment.ts — '
          + 'set AUTH_TYPE, CLIENT_ID, and TENANT_ID (for Entra) or '
          + 'AUTH_TYPE, AUTH0_DOMAIN, and AUTH0_CLIENTID (for Auth0), '
          + '(3) Update .env with the same credentials for MJAPI.',
      });
    }

    // Summary
    const parts: string[] = [];
    if (filesWritten.length > 0) {
      parts.push(`${filesWritten.length} file(s) created`);
    }
    if (filesPreserved.length > 0) {
      parts.push(`${filesPreserved.length} existing file(s) preserved`);
    }

    emitter.Emit('log', {
      Type: 'log',
      Level: 'info',
      Message: `Configuration complete. ${parts.join(', ')}.`,
    });

    // Only warn about values that really are unset. This fired on every `--yes` install that
    // wrote files — including ones where every value came from MJ_INSTALL_* or --config — so it
    // told users their fully configured install was full of placeholders. Auth has its own
    // warning above.
    const unset = filesWritten.length > 0 && context.Yes ? FindUnsetRequiredConfig(config) : [];
    if (unset.length > 0) {
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'configure',
        Message: `Config files were written with these values unset: ${unset.join(', ')}. `
          + 'Set them in .env (or pass them via MJ_INSTALL_* / --config) before starting services.',
      });
    }

    return { Config: config, FilesWritten: filesWritten };
  }

  // ---------------------------------------------------------------------------
  // Config resolution — prompts for any missing values
  // ---------------------------------------------------------------------------

  /**
   * Resolve a partial config into a fully populated {@link InstallConfig} by
   * prompting for missing values (or using defaults in `--yes` mode).
   *
   * Also generates a `BaseEncryptionKey` if one was not provided.
   *
   * @param partial - Config values already known (from CLI flags, env vars, or config file).
   * @param yes - When `true`, use defaults for all missing fields without prompting.
   * @param emitter - Event emitter used to send prompt events.
   * @returns A fully populated config object.
   */
  private async resolveConfig(
    partial: PartialInstallConfig,
    yes: boolean,
    emitter: InstallerEventEmitter
  ): Promise<InstallConfig> {
    const config = { ...partial };

    // Database platform — asked first because it decides the default port.
    if (!config.DatabasePlatform) {
      if (yes) {
        config.DatabasePlatform = 'sqlserver';
      } else {
        const platformChoice = await this.promptSelect(
          emitter,
          'db-platform',
          'Database platform:',
          [
            { Label: 'SQL Server', Value: 'sqlserver' },
            { Label: 'PostgreSQL', Value: 'postgresql' },
          ],
          'sqlserver'
        );
        config.DatabasePlatform = platformChoice as InstallConfig['DatabasePlatform'];
      }
    }

    const defaultPort = config.DatabasePlatform === 'postgresql' ? 5432 : 1433;

    // Database settings
    config.DatabaseHost = config.DatabaseHost ?? await this.promptInput(
      emitter, 'db-host', 'Database server hostname:', 'localhost', yes
    );
    config.DatabasePort = config.DatabasePort ?? await this.promptPort(
      emitter, 'db-port', 'Database server port:', defaultPort, yes
    );
    config.DatabaseName = config.DatabaseName ?? await this.promptInput(
      emitter, 'db-name', 'Database name:', 'MemberJunction', yes
    );

    // Trusting a self-signed certificate is a SQL Server (tedious) setting.
    config.DatabaseTrustCert = config.DatabasePlatform === 'sqlserver'
      ? (config.DatabaseTrustCert ?? await this.promptConfirm(
        emitter, 'db-trust-cert', 'Trust self-signed server certificate? (common for local instances)', false, yes
      ))
      : false;

    // CodeGen credentials
    config.CodeGenUser = config.CodeGenUser ?? await this.promptInput(
      emitter, 'codegen-user', 'CodeGen database login:', 'MJ_CodeGen', yes
    );
    config.CodeGenPassword = config.CodeGenPassword ?? await this.promptInput(
      emitter, 'codegen-password', 'CodeGen database password:', '', yes
    );

    // MJAPI credentials
    config.APIUser = config.APIUser ?? await this.promptInput(
      emitter, 'api-user', 'MJAPI database login:', 'MJ_Connect', yes
    );
    config.APIPassword = config.APIPassword ?? await this.promptInput(
      emitter, 'api-password', 'MJAPI database password:', '', yes
    );

    // Ports
    config.APIPort = config.APIPort ?? await this.promptPort(
      emitter, 'api-port', 'GraphQL API port:', 4000, yes
    );
    config.ExplorerPort = config.ExplorerPort ?? await this.promptPort(
      emitter, 'explorer-port', 'Explorer UI port:', 4200, yes
    );

    // Auth provider
    if (!config.AuthProvider) {
      if (yes) {
        config.AuthProvider = 'none';
      } else {
        const authChoice = await this.promptSelect(
          emitter,
          'auth-provider',
          'Authentication provider:',
          [
            { Label: 'None (skip auth for now)', Value: 'none' },
            { Label: 'Local Dev (mock JWT — localhost only, never for production)', Value: 'local' },
            { Label: 'Microsoft Entra (MSAL)', Value: 'entra' },
            { Label: 'Auth0', Value: 'auth0' },
          ],
          'none'
        );
        config.AuthProvider = authChoice as InstallConfig['AuthProvider'];
      }
    }

    // Auth provider-specific values
    if (config.AuthProvider === 'entra' || config.AuthProvider === 'auth0') {
      config.AuthProviderValues = config.AuthProviderValues ?? {};
      if (config.AuthProvider === 'entra') {
        config.AuthProviderValues.TenantID = config.AuthProviderValues.TenantID ?? await this.promptInput(
          emitter, 'entra-tenant-id', 'Entra Tenant ID:', '', yes
        );
        config.AuthProviderValues.ClientID = config.AuthProviderValues.ClientID ?? await this.promptInput(
          emitter, 'entra-client-id', 'Entra Web Client ID:', '', yes
        );
        emitter.Emit('warn', {
          Type: 'warn',
          Phase: 'configure',
          Message:
            'Microsoft Entra ID: new installs enable userHandling.requireVerifiedEmail: true. ' +
            'In Entra App Registration -> Token configuration, add BOTH the "email" and "xms_edov" optional claims. ' +
            'If you cannot enable them before first admin sign-in, exempt only your exact tenant issuer URL ' +
            '(verifiedEmailOptionalProviders: ["https://login.microsoftonline.com/<tenant-id>/v2.0"]) — never the broad provider name "azure".',
        });
      } else {
        config.AuthProviderValues.Domain = config.AuthProviderValues.Domain ?? await this.promptInput(
          emitter, 'auth0-domain', 'Auth0 Domain:', '', yes
        );
        config.AuthProviderValues.ClientID = config.AuthProviderValues.ClientID ?? await this.promptInput(
          emitter, 'auth0-client-id', 'Auth0 Client ID:', '', yes
        );
        config.AuthProviderValues.ClientSecret = config.AuthProviderValues.ClientSecret ?? await this.promptInput(
          emitter, 'auth0-client-secret', 'Auth0 Client Secret:', '', yes
        );
      }
    }

    // AI keys (optional, skip in --yes mode)
    if (!yes) {
      config.OpenAIKey = config.OpenAIKey ?? await this.promptInput(
        emitter, 'openai-key', 'OpenAI API Key (leave blank to skip):', '', false
      );
      config.AnthropicKey = config.AnthropicKey ?? await this.promptInput(
        emitter, 'anthropic-key', 'Anthropic API Key (leave blank to skip):', '', false
      );
      config.MistralKey = config.MistralKey ?? await this.promptInput(
        emitter, 'mistral-key', 'Mistral API Key (leave blank to skip):', '', false
      );

      // New user setup (optional)
      const createUser = await this.promptConfirm(
        emitter, 'create-user', 'Create a new user in the database?', false, false
      );
      if (createUser) {
        const email = await this.promptInput(emitter, 'user-email', 'New user email:', '', false);
        const firstName = await this.promptInput(emitter, 'user-first-name', 'First name:', '', false);
        const lastName = await this.promptInput(emitter, 'user-last-name', 'Last name:', '', false);
        const username = await this.promptInput(
          emitter,
          'user-name',
          'Username (leave blank to use email):',
          email,
          false
        );
        config.CreateNewUser = { Email: email, FirstName: firstName, LastName: lastName, Username: username };
      }
    }

    // Encryption key — generate a cryptographically random 256-bit key if not provided
    config.BaseEncryptionKey = config.BaseEncryptionKey ?? this.generateBaseEncryptionKey();

    return config as InstallConfig;
  }

  // ---------------------------------------------------------------------------
  // File generation
  // ---------------------------------------------------------------------------

  /**
   * Ensures the install directory has a `.gitignore` that ignores environment
   * secret files (`.env`, `.env.*`) while keeping the committed `.env.example`.
   *
   * Idempotent: creates the file when absent, and appends only the missing entries
   * when one already exists (never reorders or rewrites the user's existing lines).
   *
   * Fixes the original scaffolding gap where a generated project shipped without a
   * `.gitignore`, so the real `.env` written by this phase could be committed to a
   * public repo.
   *
   * @param dir - Install directory root.
   * @returns The `.gitignore` path and whether it was created/modified.
   */
  private async ensureGitignoreProtectsEnv(dir: string): Promise<{ Path: string; Written: boolean }> {
    const gitignorePath = path.join(dir, '.gitignore');
    // `.env.*` also matches `.env.example`, so re-include it with a negation that
    // must follow the broad pattern to take effect.
    const requiredEntries = ['.env', '.env.*', '!.env.example'];

    if (await this.fileSystem.FileExists(gitignorePath)) {
      const existing = await this.fileSystem.ReadText(gitignorePath);
      const lines = existing.split(/\r?\n/).map((l) => l.trim());
      const missing = requiredEntries.filter((entry) => !lines.includes(entry));
      if (missing.length === 0) {
        return { Path: gitignorePath, Written: false };
      }
      const appended =
        existing.replace(/\s*$/, '') +
        '\n\n# Environment secrets (added by MJ installer)\n' +
        missing.join('\n') +
        '\n';
      await this.fileSystem.WriteText(gitignorePath, appended);
      return { Path: gitignorePath, Written: true };
    }

    const body =
      '# Environment secrets — never commit real credentials\n' +
      '.env\n' +
      '.env.*\n' +
      '!.env.example\n\n' +
      '# Dependencies & build output\n' +
      'node_modules/\n' +
      'dist/\n';
    await this.fileSystem.WriteText(gitignorePath, body);
    return { Path: gitignorePath, Written: true };
  }

  /**
   * Write a fresh `.env` file with all config values including the encryption key.
   *
   * @param envPath - Absolute path to write the `.env` file.
   * @param config - Fully resolved config.
   */
  private async writeEnvFile(envPath: string, config: InstallConfig): Promise<void> {
    const trustCert = config.DatabasePlatform === 'postgresql'
      ? ''
      : (config.DatabaseTrustCert ? 'DB_TRUST_SERVER_CERTIFICATE=1' : 'DB_TRUST_SERVER_CERTIFICATE=false');
    // PostgreSQL installs need DB_PLATFORM: MJAPI picks its provider from this
    // env var only (it does not read `dbPlatform` from mj.config.cjs), and
    // CodeGen and `mj migrate` default to it. SQL Server is everyone's default,
    // so SQL Server installs leave it out, exactly as before.
    //
    // Both platforms use the same connection keys, keeping the CodeGen and API
    // logins separate: `mj migrate` reads only DB_HOST / DB_PORT / DB_DATABASE and
    // CODEGEN_DB_USERNAME / CODEGEN_DB_PASSWORD; CodeGen falls back to
    // CODEGEN_DB_* when PG_USERNAME is unset; MJAPI's PostgreSQL pool reads
    // PG_USERNAME || DB_USERNAME. PG_USERNAME / PG_PASSWORD are deliberately
    // not written — CodeGen and MJAPI both prefer them, so setting them would
    // put CodeGen and MJAPI on the same login.
    const platformLine = config.DatabasePlatform === 'postgresql' ? "DB_PLATFORM='postgresql'\n" : '';
    // Accept both internal-shape (`ClientID`, `TenantID`, ...) and user-facing
    // shape (`CLIENT_ID`, `TENANT_ID`, ...) keys in AuthProviderValues — see
    // generateEnvironmentFile() for rationale.
    const authValues = config.AuthProviderValues ?? {};
    const clientId = authValues.CLIENT_ID ?? authValues.ClientID ?? '';
    const tenantId = authValues.TENANT_ID ?? authValues.TenantID ?? '';
    const clientSecret = authValues.AUTH0_CLIENT_SECRET ?? authValues.ClientSecret ?? '';
    const auth0Domain = authValues.AUTH0_DOMAIN ?? authValues.Domain ?? '';

    const content = `#Database Setup
${platformLine}DB_HOST='${config.DatabaseHost}'
DB_PORT=${config.DatabasePort}
CODEGEN_DB_USERNAME='${config.CodeGenUser}'
CODEGEN_DB_PASSWORD='${config.CodeGenPassword}'
DB_USERNAME='${config.APIUser}'
DB_PASSWORD='${config.APIPassword}'
DB_DATABASE='${config.DatabaseName}'
${trustCert}

#OUTPUT CODE is used for output directories like SQL Scripts
OUTPUT_CODE='${config.DatabaseName}'

# Name of the schema that MJ has been setup in. This defaults to __mj
MJ_CORE_SCHEMA='__mj'

# Encryption key for MJ field-level encryption (base64-encoded, 256-bit)
MJ_BASE_ENCRYPTION_KEY='${config.BaseEncryptionKey ?? ''}'

# AI API Keys
AI_VENDOR_API_KEY__OpenAILLM='${config.OpenAIKey ?? ''}'
AI_VENDOR_API_KEY__MistralLLM='${config.MistralKey ?? ''}'
AI_VENDOR_API_KEY__AnthropicLLM='${config.AnthropicKey ?? ''}'
${config.GeminiKey ? `AI_VENDOR_API_KEY__GeminiLLM='${config.GeminiKey}'\n` : ''}
GRAPHQL_PORT=${config.APIPort}

UPDATE_USER_CACHE_WHEN_NOT_FOUND=1
UPDATE_USER_CACHE_WHEN_NOT_FOUND_DELAY=5000

# AUTHENTICATION SECTION
${config.AuthProvider === 'local' ? 'MJ_DEV_AUTH_ENABLED=true\n' : ''}WEB_CLIENT_ID=${clientId}
TENANT_ID=${tenantId}

# Auth0 Section
AUTH0_CLIENT_ID=${clientId}
AUTH0_CLIENT_SECRET=${clientSecret}
AUTH0_DOMAIN=${auth0Domain}

# Skip API
ASK_SKIP_API_URL='http://localhost:8000'
ASK_SKIP_ORGANIZATION_ID=1
`;

    await this.fileSystem.WriteText(envPath, content);
  }

  /**
   * Write a fresh `mj.config.cjs` with database settings, encryption keys,
   * and optional new user setup.
   *
   * @param configPath - Absolute path to write the config file.
   * @param config - Fully resolved config.
   */
  private async writeMjConfigCjs(configPath: string, config: InstallConfig, resolvedVersion?: string): Promise<void> {
    // codegen-lib's newUserSetupSchema requires PascalCase keys
    // (UserName/FirstName/LastName/Email). Writing camelCase here causes the
    // entire mj.config.cjs to fail schema validation in codegen-lib, leaving
    // configInfo as {} — which then surfaces as "config.server is required"
    // when codegen tries to build the SQL connection.
    const newUserSection = config.CreateNewUser
      ? `  newUserSetup: {
    UserName: '${config.CreateNewUser.Username}',
    FirstName: '${config.CreateNewUser.FirstName}',
    LastName: '${config.CreateNewUser.LastName}',
    Email: '${config.CreateNewUser.Email}',
    Roles: ['Developer', 'Integration', 'UI'],
  },
`
      : '';

    const versionSection = resolvedVersion ? `  mjRepoVersion: '${resolvedVersion}',\n` : '';
    // Only PostgreSQL needs the platform pinned here (CodeGen and `mj migrate`
    // read `dbPlatform` ahead of DB_PLATFORM); SQL Server is their default.
    const dbPlatformField = config.DatabasePlatform === 'postgresql' ? `  dbPlatform: 'postgresql',\n` : '';

    const entraComment = config.AuthProvider === 'entra'
      ? `  // Microsoft Entra ID: configure BOTH 'email' and 'xms_edov' optional claims on your app registration.\n` +
        `  // If you must temporarily allow tokens without xms_edov, list ONLY your exact tenant issuer URL in\n` +
        `  // verifiedEmailOptionalProviders (e.g. ['https://login.microsoftonline.com/<tenant-id>/v2.0']), never 'azure'.\n`
      : '';

    const content = `module.exports = {
${dbPlatformField}  settings: {
    host: '${config.DatabaseHost}',
    port: ${config.DatabasePort},
    database: '${config.DatabaseName}',
    mjCoreSchema: '__mj',
  },
  encryptionKeys: {
    MJ_BASE_ENCRYPTION_KEY: process.env.MJ_BASE_ENCRYPTION_KEY || '',
  },
  rlsEnforcement: {
    mode: 'sensitive',
  },
${entraComment}  userHandling: {
    requireVerifiedEmail: true,
  },
${versionSection}${newUserSection}  output: [],
  commands: [],
};
`;

    await this.fileSystem.WriteText(configPath, content);
  }

  // ---------------------------------------------------------------------------
  // Patching helpers — update existing config files without full overwrite
  // ---------------------------------------------------------------------------

  /**
   * Patch or replace a `newUserSetup` block in an existing `mj.config.cjs`.
   *
   * If an existing `newUserSetup: { ... }` block is found it is replaced
   * in-place; otherwise the block is inserted before the closing `};`.
   *
   * @param content - Current file content.
   * @param newUser - New user details to insert.
   * @returns The patched content.
   */
  private patchNewUserSetup(
    content: string,
    newUser: NonNullable<InstallConfig['CreateNewUser']>
  ): string {
    const newUserBlock = `newUserSetup: {
    UserName: '${newUser.Username}',
    FirstName: '${newUser.FirstName}',
    LastName: '${newUser.LastName}',
    Email: '${newUser.Email}',
    Roles: ['Developer', 'Integration', 'UI'],
  }`;

    // Try to replace existing newUserSetup block
    const existingPattern = /newUserSetup:\s*\{[^}]*\}/;
    if (existingPattern.test(content)) {
      // Function replacement: the block embeds the user's name and email, which
      // may contain `$`. See issue #3171.
      return content.replace(existingPattern, () => newUserBlock);
    }

    // Insert before the closing of module.exports
    const insertPoint = content.lastIndexOf('};');
    if (insertPoint >= 0) {
      return content.slice(0, insertPoint) + '  ' + newUserBlock + ',\n' + content.slice(insertPoint);
    }

    return content;
  }

  /**
   * Ensure an existing `mj.config.cjs` has the `encryptionKeys` block.
   *
   * If the block already exists (detected by `encryptionKeys :` pattern) the
   * content is returned unchanged. Otherwise the block is inserted after the
   * `settings: { ... }` block, or before the closing `};` as a fallback.
   *
   * @param content - Current `mj.config.cjs` file content.
   * @returns The content with `encryptionKeys` guaranteed to be present.
   */
  private ensureEncryptionKeysBlock(content: string): string {
    if (/encryptionKeys\s*:/.test(content)) {
      return content;
    }

    const block = `  encryptionKeys: {
    MJ_BASE_ENCRYPTION_KEY: process.env.MJ_BASE_ENCRYPTION_KEY || '',
  },
`;

    // Preferred: insert after the `settings: { ... },` block.
    // The settings block is always flat (host, port, database, mjCoreSchema)
    // so matching to the first `}` with a non-greedy quantifier is safe.
    const insertAfterSettings = content.match(/settings\s*:\s*\{[\s\S]*?\}\s*,?\n/);
    if (insertAfterSettings?.index !== undefined) {
      const insertAt = insertAfterSettings.index + insertAfterSettings[0].length;
      return content.slice(0, insertAt) + block + content.slice(insertAt);
    }

    // Fallback: insert before closing `};`
    const insertPoint = content.lastIndexOf('};');
    if (insertPoint >= 0) {
      return content.slice(0, insertPoint) + block + content.slice(insertPoint);
    }

    return content;
  }

  /**
   * Insert or replace the `mjRepoVersion` pin in an existing `mj.config.cjs`.
   *
   * Records the concrete installed release tag so later `mj migrate` runs target
   * the same version as the installed code. Replaces an existing pin in-place, or
   * inserts one right after the `module.exports = {` opening.
   *
   * @param content - Current `mj.config.cjs` file content.
   * @param version - Concrete resolved release tag (e.g. `'v5.38.0'`).
   * @returns The content with `mjRepoVersion` guaranteed present.
   */
  private patchRepoVersion(content: string, version: string): string {
    const line = `mjRepoVersion: '${version}'`;
    const existing = /mjRepoVersion\s*:\s*'[^']*'/;
    if (existing.test(content)) {
      // Function replacement — see the note in patchNewUserSetup (#3171).
      return content.replace(existing, () => line);
    }

    const marker = 'module.exports = {';
    const opening = content.indexOf(marker);
    if (opening >= 0) {
      const insertAt = opening + marker.length;
      return `${content.slice(0, insertAt)}\n  ${line},${content.slice(insertAt)}`;
    }

    return content;
  }

  /**
   * Ensure a KEY=VALUE variable exists in a `.env` file.
   *
   * If `name` is already present (with any value, including empty), the
   * content is returned unchanged. Otherwise the variable is appended.
   *
   * @param content - Existing `.env` file content.
   * @param name - Environment variable name (e.g. `MJ_BASE_ENCRYPTION_KEY`).
   * @param value - Value to set if the variable is missing.
   * @returns The content with the variable guaranteed to be present.
   */
  private ensureEnvVar(content: string, name: string, value: string): string {
    const envVarPattern = new RegExp(`^${name}=`, 'm');
    if (envVarPattern.test(content)) {
      return content;
    }

    const suffix = content.endsWith('\n') ? '' : '\n';
    return `${content}${suffix}${name}='${value}'\n`;
  }

  /**
   * Patch `apps/MJExplorer/package.json` (or `packages/MJExplorer/package.json`)
   * to inject `--port <ExplorerPort>` into the `start` script when ExplorerPort
   * differs from Angular's default (4200). Without this patch, `ng serve`
   * always binds to 4200 regardless of what the user configured.
   *
   * Returns the path of the patched file when a write occurred, otherwise null.
   */
  private async patchExplorerNgServePort(
    dir: string,
    config: PartialInstallConfig
  ): Promise<string | null> {
    const explorerPort = config.ExplorerPort;
    if (explorerPort === undefined || explorerPort === 4200) return null;

    const candidates = [
      path.join(dir, 'apps', 'MJExplorer', 'package.json'),
      path.join(dir, 'packages', 'MJExplorer', 'package.json'),
    ];
    const pkgPath = await this.firstExisting(candidates);
    if (!pkgPath) return null;

    const raw = await this.fileSystem.ReadText(pkgPath);
    const pkg: { scripts?: Record<string, string> } = JSON.parse(raw);

    if (!pkg.scripts) return null;
    const portArg = `--port ${explorerPort}`;
    // Match `ng serve` as a whole-word token so `echo "ng serve"` or
    // `do-not-ng-serve` don't get falsely patched. The `\b` on the right
    // accepts space, end-of-string, or any non-word character.
    const ngServeRe = /\bng\s+serve\b/;
    // Match `--port <token>` (numeric OR non-numeric) so a script that
    // already declares any --port (even a typo'd one) is left alone — the
    // user's explicit choice wins over our override.
    const explicitPortRe = /--port[\s=]+\S+/;
    let touched = false;
    for (const scriptName of Object.keys(pkg.scripts)) {
      const script = pkg.scripts[scriptName];
      if (typeof script !== 'string') continue;
      if (!ngServeRe.test(script)) continue;
      if (explicitPortRe.test(script)) continue;
      pkg.scripts[scriptName] = `${script} ${portArg}`;
      touched = true;
    }
    if (!touched) return null;

    // Preserve the original file's indentation (2-space, 4-space, or tab).
    // Without this, repeated writes would normalize the file's whitespace.
    const indent = this.detectJsonIndent(raw);
    const trailingNewline = raw.endsWith('\n') ? '\n' : '';
    await this.fileSystem.WriteText(pkgPath, JSON.stringify(pkg, null, indent) + trailingNewline);
    return pkgPath;
  }

  /**
   * Detect the indentation a JSON file uses by inspecting the first
   * indented line. Returns the raw indent string (e.g., `"  "`, `"    "`,
   * `"\t"`). Falls back to two spaces when no indentation can be detected.
   */
  private detectJsonIndent(content: string): string {
    const match = content.match(/\n([ \t]+)/);
    return match ? match[1] : '  ';
  }

  /** Return the first path in the list that exists on disk, or null. */
  private async firstExisting(candidates: string[]): Promise<string | null> {
    for (const candidate of candidates) {
      if (await this.fileSystem.FileExists(candidate)) return candidate;
    }
    return null;
  }

  /**
   * Keys that should be kept in sync between the root `.env` and
   * `apps/MJAPI/.env` (or `packages/MJAPI/.env`). The user typically edits
   * the root file when adjusting database credentials post-install; without
   * propagating those edits to the MJAPI-local copy, MJAPI silently keeps
   * connecting to the original (often wrong) target.
   *
   * Keep this list focused on cross-file invariants — anything truly
   * MJAPI-specific (e.g., GRAPHQL_PORT overrides, MJAPI-only auth keys)
   * should stay where it is.
   */
  private static readonly ROOT_TO_MJAPI_SYNC_KEYS: ReadonlyArray<string> = Object.freeze([
    // Platform selector (written only by PostgreSQL installs; MJAPI reads it from env)
    'DB_PLATFORM',
    // SQL Server / generic env var names
    'DB_HOST', 'DB_PORT', 'DB_DATABASE',
    'DB_USERNAME', 'DB_PASSWORD',
    'CODEGEN_DB_USERNAME', 'CODEGEN_DB_PASSWORD',
    'DB_TRUST_SERVER_CERTIFICATE',
    'MJ_CORE_SCHEMA',
    'MJ_DEV_AUTH_ENABLED',
    // PostgreSQL-preferred env var names — codegen-lib's `DEFAULT_CODEGEN_CONFIG`
    // accepts these when `dbPlatform === 'postgresql'`, so a PG install whose
    // `.env` uses the PG_* names must have those keys synced root → MJAPI too.
    // Without this, a re-run of `mj install` would update the root `.env` but
    // leave MJAPI pointing at the stale original PG credentials.
    'PG_HOST', 'PG_PORT', 'PG_DATABASE',
    'PG_USERNAME', 'PG_PASSWORD',
  ]);

  /**
   * Update the MJAPI .env's shared keys (database credentials, schema) to
   * match the root .env. Returns the patched MJAPI content. Keys not present
   * in the root are left untouched; keys present in root but not in MJAPI
   * are appended. Keys MJAPI-only (e.g., ASK_SKIP_API_URL) are preserved.
   */
  private syncEnvFieldsFromRoot(mjapiContent: string, rootContent: string): string {
    let result = mjapiContent;
    for (const key of ConfigurePhase.ROOT_TO_MJAPI_SYNC_KEYS) {
      const rootValue = this.extractEnvValue(rootContent, key);
      if (rootValue === undefined) continue;
      result = this.replaceOrAppendEnvVar(result, key, rootValue);
    }
    return result;
  }

  /**
   * Extract a single env var's raw value from dotenv-style content.
   * Returns the value with surrounding quotes stripped, or undefined if absent.
   */
  private extractEnvValue(content: string, name: string): string | undefined {
    const pattern = new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`, 'm');
    const match = content.match(pattern);
    if (!match) return undefined;
    let value = match[1];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return value;
  }

  /**
   * Replace an existing `NAME=...` line with the new value, or append it
   * if absent. Preserves the rest of the file as-is. Uses single-quoted
   * form to match the rest of the .env file's convention.
   */
  private replaceOrAppendEnvVar(content: string, name: string, value: string): string {
    const pattern = new RegExp(`^\\s*${name}\\s*=.*$`, 'm');
    const newLine = `${name}='${value}'`;
    if (pattern.test(content)) {
      // Function replacement, NOT a string: `value` is a secret we were handed,
      // and a string replacement would expand `$$`/`$&`/`` $` ``/`$'` inside it —
      // writing a corrupted password, or splicing a neighbouring .env line into
      // the middle of one. See issue #3171.
      return content.replace(pattern, () => newLine);
    }
    const suffix = content.endsWith('\n') ? '' : '\n';
    return `${content}${suffix}${newLine}\n`;
  }

  // ---------------------------------------------------------------------------
  // Explorer environment files
  // ---------------------------------------------------------------------------

  /**
   * Create or preserve Explorer environment files (`environment.ts`,
   * `environment.development.ts`).
   *
   * Searches for `MJExplorer/src/environments/` under several candidate
   * the monorepo layout (`packages/MJExplorer/`). Existing files are preserved;
   * missing files are generated from the resolved config.
   *
   * @param dir - Repo root directory.
   * @param config - Fully resolved config.
   * @param emitter - Event emitter for progress/warn events.
   * @returns Lists of files written and files preserved.
   */
  private async updateExplorerEnvironments(
    dir: string,
    config: InstallConfig,
    emitter: InstallerEventEmitter,
    overwrite: boolean = false
  ): Promise<{ Written: string[]; Preserved: string[] }> {
    const envDirCandidates = [
      path.join(dir, 'packages', 'MJExplorer', 'src', 'environments'),
      path.join(dir, 'apps', 'MJExplorer', 'src', 'environments'),
    ];

    // Find the first existing parent (MJExplorer/src/) to determine
    // the correct environments directory location.
    let envDir: string | null = null;
    for (const candidate of envDirCandidates) {
      const parentDir = path.dirname(candidate);
      if (await this.fileSystem.DirectoryExists(parentDir)) {
        envDir = candidate;
        break;
      }
    }

    if (!envDir) {
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'configure',
        Message: 'Could not locate MJExplorer/src/ directory. Skipping environment file generation.',
      });
      return { Written: [], Preserved: [] };
    }

    const filesWritten: string[] = [];
    const filesPreserved: string[] = [];

    // Create the environments directory if it doesn't exist
    // (it's gitignored, so it won't be in release archives)
    const dirExists = await this.fileSystem.DirectoryExists(envDir);
    if (!dirExists) {
      await this.fileSystem.CreateDirectory(envDir);
    }

    const envFiles = dirExists
      ? await this.fileSystem.ListFiles(envDir, /environment.*\.ts$/)
      : [];

    if (!overwrite && envFiles.length > 0) {
      // Existing environment files found — preserve structure but patch
      // empty auth/connection fields with resolved config values.
      let patchedCount = 0;
      for (const file of envFiles) {
        const filePath = path.join(envDir, file);
        filesPreserved.push(filePath);
        const patched = await this.patchExplorerEnvironmentFile(filePath, config);
        if (patched) patchedCount++;
      }
      const patchMsg = patchedCount > 0
        ? `, patched ${patchedCount} file(s) with auth/connection values`
        : '';
      emitter.Emit('step:progress', {
        Type: 'step:progress',
        Phase: 'configure',
        Message: `Existing environment files found (${envFiles.join(', ')}), preserving${patchMsg}.`,
      });
    } else {
      // No environment files — create them from scratch
      const envContent = this.generateEnvironmentFile(config, true);
      const devContent = this.generateEnvironmentFile(config, false);

      const envPath = path.join(envDir, 'environment.ts');
      const devPath = path.join(envDir, 'environment.development.ts');

      await this.fileSystem.WriteText(envPath, envContent);
      await this.fileSystem.WriteText(devPath, devContent);
      filesWritten.push(envPath, devPath);

      emitter.Emit('step:progress', {
        Type: 'step:progress',
        Phase: 'configure',
        Message: 'Created environment.ts and environment.development.ts',
      });
    }

    return { Written: filesWritten, Preserved: filesPreserved };
  }

  /**
   * Generate the content for an Angular `environment.ts` file.
   *
   * @param config - Fully resolved config.
   * @param production - `true` for `environment.ts`, `false` for `environment.development.ts`.
   * @returns TypeScript source code for the environment file.
   */
  private generateEnvironmentFile(config: InstallConfig, production: boolean): string {
    const authType = this.mapAuthType(config.AuthProvider);
    // Accept both internal-shape keys (`ClientID`, `TenantID`, `Domain`) and
    // user-facing shape keys (`CLIENT_ID`, `TENANT_ID`, `AUTH0_DOMAIN`).
    // Interactive prompts and env vars populate the internal shape; an
    // install.config.json author would naturally type the underscored shape
    // that matches `.env` and `environment.ts` conventions, so we have to
    // read either.
    const values = config.AuthProviderValues ?? {};
    const clientId = values.CLIENT_ID ?? values.ClientID ?? '';
    const tenantId = values.TENANT_ID ?? values.TenantID ?? '';
    const authority = tenantId
      ? `https://login.microsoftonline.com/${tenantId}`
      : '';
    const auth0Domain = values.AUTH0_DOMAIN ?? values.Domain ?? '';
    const apiPort = config.APIPort ?? 4000;
    const explorerPort = config.ExplorerPort ?? 4200;
    const redirectUri = `http://localhost:${explorerPort}`;

    return `export const environment = {
  production: ${production},
  GRAPHQL_URI: 'http://localhost:${apiPort}/',
  GRAPHQL_WS_URI: 'ws://localhost:${apiPort}/',
  REDIRECT_URI: '${redirectUri}',
  AUTH_TYPE: '${authType}',
  MJ_CORE_SCHEMA_NAME: '__mj',
  CLIENT_ID: '${clientId}',
  TENANT_ID: '${tenantId}',
  CLIENT_AUTHORITY: '${authority}',
  AUTH0_DOMAIN: '${auth0Domain}',
  AUTH0_CLIENTID: '${clientId}',
  NODE_ENV: '${production ? 'production' : 'development'}',
  AUTOSAVE_DEBOUNCE_MS: 2000,
} as const;
`;
  }

  /**
   * Reads ALL existing .env files and backfills auth-related values into
   * the config object when they are missing. Merges non-empty values from
   * all candidates, so if the root `.env` has empty auth but
   * `packages/MJAPI/.env` has real credentials, those credentials are used.
   */
  private async backfillAuthFromEnv(dir: string, config: InstallConfig): Promise<void> {
    const candidates = [
      path.join(dir, '.env'),
      path.join(dir, 'packages', 'MJAPI', '.env'),
      path.join(dir, 'apps', 'MJAPI', '.env'),
    ];

    // Merge env vars from ALL existing .env files. Later files fill in
    // values that earlier files left empty, so the most complete file wins.
    const merged: Record<string, string> = {};
    for (const candidate of candidates) {
      if (await this.fileSystem.FileExists(candidate)) {
        const content = await this.fileSystem.ReadText(candidate);
        const vars = this.parseEnvFile(content);
        for (const [key, value] of Object.entries(vars)) {
          if (value && !merged[key]) {
            merged[key] = value;
          }
        }
      }
    }

    if (Object.keys(merged).length === 0) return;

    if (!config.AuthProviderValues) {
      config.AuthProviderValues = {};
    }

    const clientId = merged['WEB_CLIENT_ID'] || merged['VITE_WEB_CLIENT_ID'] || '';
    const tenantId = merged['TENANT_ID'] || merged['VITE_TENANT_ID'] || '';
    const auth0Domain = merged['AUTH0_DOMAIN'] || '';
    const auth0ClientId = merged['AUTH0_CLIENT_ID'] || '';
    const graphqlPort = merged['GRAPHQL_PORT'] || '';

    if (clientId && !config.AuthProviderValues.ClientID) {
      config.AuthProviderValues.ClientID = clientId;
    }
    if (tenantId && !config.AuthProviderValues.TenantID) {
      config.AuthProviderValues.TenantID = tenantId;
    }
    if (auth0Domain && !config.AuthProviderValues.Domain) {
      config.AuthProviderValues.Domain = auth0Domain;
    }
    if (auth0ClientId && !config.AuthProviderValues.ClientID) {
      config.AuthProviderValues.ClientID = auth0ClientId;
    }
    if (graphqlPort && !config.APIPort) {
      config.APIPort = parseInt(graphqlPort, 10);
    }

    // Infer AuthProvider from env values if it was defaulted to 'none'
    if (config.AuthProvider === 'none') {
      const devAuthRaw = (merged['MJ_DEV_AUTH_ENABLED'] || '').trim().toLowerCase();
      if (devAuthRaw === 'true' || devAuthRaw === '1') {
        config.AuthProvider = 'local';
      } else if (tenantId && clientId) {
        config.AuthProvider = 'entra';
      } else if (auth0Domain) {
        config.AuthProvider = 'auth0';
      }
    }
  }

  /**
   * Parses a simple .env file into key-value pairs.
   * Handles `KEY=VALUE`, `KEY='VALUE'`, and `KEY="VALUE"` formats.
   */
  private parseEnvFile(content: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex < 0) continue;
      const key = trimmed.slice(0, eqIndex).trim();
      let value = trimmed.slice(eqIndex + 1).trim();
      if ((value.startsWith("'") && value.endsWith("'")) ||
          (value.startsWith('"') && value.endsWith('"'))) {
        value = value.slice(1, -1);
      }
      result[key] = value;
    }
    return result;
  }

  /**
   * Patches an existing Explorer environment file, filling in empty string
   * values for auth/connection fields from the resolved config.
   *
   * @returns `true` if the file was modified.
   */
  private async patchExplorerEnvironmentFile(
    filePath: string,
    config: InstallConfig
  ): Promise<boolean> {
    let content = await this.fileSystem.ReadText(filePath);
    const original = content;

    // Accept both internal-shape keys (`ClientID`, `TenantID`, `Domain`) and
    // user-facing shape keys (`CLIENT_ID`, `TENANT_ID`, `AUTH0_DOMAIN`) — see
    // generateEnvironmentFile() for the rationale.
    const values = config.AuthProviderValues ?? {};
    const clientId = values.CLIENT_ID ?? values.ClientID ?? '';
    const tenantId = values.TENANT_ID ?? values.TenantID ?? '';
    const authority = tenantId
      ? `https://login.microsoftonline.com/${tenantId}`
      : '';
    const auth0Domain = values.AUTH0_DOMAIN ?? values.Domain ?? '';
    const apiPort = config.APIPort ?? 4000;
    const explorerPort = config.ExplorerPort ?? 4200;
    const authType = this.mapAuthType(config.AuthProvider);

    // Map of field name → desired value. Only patch if the current value is empty.
    const patches: Record<string, string> = {
      GRAPHQL_URI: `http://localhost:${apiPort}/`,
      GRAPHQL_WS_URI: `ws://localhost:${apiPort}/`,
      REDIRECT_URI: `http://localhost:${explorerPort}`,
      CLIENT_ID: clientId,
      TENANT_ID: tenantId,
      CLIENT_AUTHORITY: authority,
      AUTH_TYPE: authType,
      AUTH0_DOMAIN: auth0Domain,
      AUTH0_CLIENTID: clientId,
    };

    // URL fields where the scaffold writes a non-empty default (`localhost:4000`
    // for GraphQL, `localhost:4200` for the Explorer redirect). When the user
    // configures a different port, those scaffold defaults need to be
    // overwritten — not just empty-string patched. Any OTHER existing value
    // (custom hostname, https://, etc.) is presumed dev-customized and is
    // preserved.
    const scaffoldDefaultURLs: Record<string, RegExp> = {
      GRAPHQL_URI:    /^https?:\/\/localhost:4000\/?$/,
      GRAPHQL_WS_URI: /^wss?:\/\/localhost:4000\/?$/,
      REDIRECT_URI:   /^https?:\/\/localhost:4200\/?$/,
      AUTH_TYPE:      /^msal$/i,
    };

    for (const [field, value] of Object.entries(patches)) {
      if (!value) continue;

      // 1. Empty-value patch — fills in fields the scaffold left blank.
      const emptyPattern = new RegExp(
        `(["']?${field}["']?\\s*[:=]\\s*)(?:["']{2}|["']\\s*["'])`,
      );
      if (emptyPattern.test(content)) {
        // Function replacement: the `$1` back-reference is ours and intentional,
        // but `value` is data — as a string replacement its own `$&`/`` $` ``/`$'`
        // would expand too. See issue #3171.
        content = content.replace(emptyPattern, (_match, prefix: string) => `${prefix}'${value}'`);
        continue;
      }

      // 2. Scaffold-default URL overwrite — replaces only the precise
      //    `localhost:4000` / `localhost:4200` defaults, never user-edited
      //    URLs (different host, https, etc.).
      const scaffoldDefault = scaffoldDefaultURLs[field];
      if (scaffoldDefault) {
        const valuedPattern = new RegExp(
          `(["']?${field}["']?\\s*[:=]\\s*["'])([^"']*)(["'])`,
        );
        const match = content.match(valuedPattern);
        if (match && scaffoldDefault.test(match[2])) {
          // Function replacement — see the note on the empty-value patch above.
          content = content.replace(
            valuedPattern,
            (_match, prefix: string, _oldValue: string, suffix: string) => `${prefix}${value}${suffix}`,
          );
        }
      }
    }

    if (content !== original) {
      await this.fileSystem.WriteText(filePath, content);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Prompt helpers
  // ---------------------------------------------------------------------------

  /**
   * Emit a text input prompt and return the user's response (or the default
   * value when in `--yes` mode).
   */
  private promptInput(
    emitter: InstallerEventEmitter,
    id: string,
    message: string,
    defaultValue: string,
    yes: boolean
  ): Promise<string> {
    if (yes) return Promise.resolve(defaultValue);

    return new Promise<string>((resolve) => {
      emitter.Emit('prompt', {
        Type: 'prompt',
        PromptId: id,
        PromptType: 'input',
        Message: message,
        Default: defaultValue,
        Resolve: resolve,
      });
    });
  }

  /**
   * Emit a text input prompt for a port number and return it parsed, falling
   * back to `defaultValue` when the answer is not a positive integer.
   *
   * These prompts used to be dead code — a default was always applied before
   * `ConfigurePhase` could ask — so a non-numeric answer here never had a
   * chance to write `DB_PORT=NaN` to `.env`. The `--yes`-mode fix (#4562) made
   * them live, so an unguarded `parseInt` is now reachable from real input.
   */
  private async promptPort(
    emitter: InstallerEventEmitter,
    id: string,
    message: string,
    defaultValue: number,
    yes: boolean
  ): Promise<number> {
    const answer = await this.promptInput(emitter, id, message, String(defaultValue), yes);
    const parsed = parseInt(answer, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : defaultValue;
  }

  /**
   * Emit a yes/no confirmation prompt and return the boolean result (or the
   * default value when in `--yes` mode).
   */
  private promptConfirm(
    emitter: InstallerEventEmitter,
    id: string,
    message: string,
    defaultValue: boolean,
    yes: boolean
  ): Promise<boolean> {
    if (yes) return Promise.resolve(defaultValue);

    return new Promise<boolean>((resolve) => {
      emitter.Emit('prompt', {
        Type: 'prompt',
        PromptId: id,
        PromptType: 'confirm',
        Message: message,
        Default: defaultValue ? 'yes' : 'no',
        Resolve: (answer: string) => {
          resolve(answer === 'yes' || answer === 'y' || answer === 'true');
        },
      });
    });
  }

  /**
   * Emit a select-from-list prompt and return the chosen value (or the
   * default when in `--yes` mode).
   */
  private promptSelect(
    emitter: InstallerEventEmitter,
    id: string,
    message: string,
    choices: { Label: string; Value: string }[],
    defaultValue: string
  ): Promise<string> {
    return new Promise<string>((resolve) => {
      emitter.Emit('prompt', {
        Type: 'prompt',
        PromptId: id,
        PromptType: 'select',
        Message: message,
        Choices: choices,
        Default: defaultValue,
        Resolve: resolve,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /**
   * Map the user-facing auth provider name to the `AUTH_TYPE` string expected
   * by the Angular environment config.
   *
   * `'none'` defaults to `'msal'` because the `MJEnvironmentConfig` type
   * requires `AUTH_TYPE` to be `'msal' | 'auth0'`.
   *
   * **Important**: When `AuthProvider` is `'none'`, the Explorer will show a
   * validation error because `AUTH_TYPE='msal'` requires `CLIENT_ID` and
   * `TENANT_ID`. The caller should emit a warning when auth is unconfigured.
   */
  private mapAuthType(provider: InstallConfig['AuthProvider']): 'msal' | 'auth0' | 'local' {
    switch (provider) {
      case 'entra': return 'msal';
      case 'auth0': return 'auth0';
      case 'local': return 'local';
      case 'none': return 'msal';
      default: return 'msal';
    }
  }

  /**
   * Resolve the path to the MJAPI `.env` file in the monorepo layout.
   */
  private async resolveMjapiEnvPath(dir: string): Promise<string> {
    const candidates = [
      path.join(dir, 'packages', 'MJAPI', '.env'),
      path.join(dir, 'apps', 'MJAPI', '.env'),
    ];
    for (const candidate of candidates) {
      if (await this.fileSystem.DirectoryExists(path.dirname(candidate))) {
        return candidate;
      }
    }
    return candidates[0];
  }

  /**
   * Generate a cryptographically random 256-bit key encoded as base64.
   *
   * Used for MJ's field-level encryption (`MJ_BASE_ENCRYPTION_KEY`).
   *
   * @returns A 44-character base64 string (32 bytes).
   */
  private generateBaseEncryptionKey(): string {
    return randomBytes(32).toString('base64');
  }
}
