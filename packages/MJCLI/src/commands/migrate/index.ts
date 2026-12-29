import path from 'node:path';
import { Command, Flags } from '@oclif/core';
import { Skyway } from '@memberjunction/skyway-core';
import type { MigrateResult, MigrationExecutionResult, MigrationStatus, ResolvedMigration, SkywayConfig } from '@memberjunction/skyway-core';
import ora from 'ora-classic';
import { GetValidatedConfig, GetSkywayConfig, GetRawConfig, ResolvePostgresMigrationSecurity, type MJConfig } from '../../config';
import { FetchMigrationSlice, ResolveGitRef, type MigrationFetchResult } from '../../lib/migration-fetch';
import { VerifyDatabaseConnection } from '../../lib/db-preflight';
import { CheckCLILoginRLSExemption } from '../../lib/rls-login-guard';
import { ReadAppliedMigrationState, type AppliedMigrationState } from '../../lib/db-version';
import { DecideOutOfOrder, FindOutOfOrderPending, ReadExplicitOutOfOrder, ShouldProbeOutOfOrder } from '../../lib/out-of-order';
import { AlignTourVersionIDs } from '../../lib/tour-version-ids';
import { executeOpenAppMetadataRefresh, isOpenAppSchema } from '@memberjunction/open-app-engine';
import { ClearSharedCacheAfterWrite, MigrationChangedDatabase, SKIP_CACHE_CLEAR_ENV } from '../../lib/shared-cache';
import { FindAppManifestSchema } from '../../lib/app-manifest-schema';
import { DEFAULT_MIGRATION_REQUEST_TIMEOUT_MS, MigrationTimeoutHint } from '../../lib/migration-timeout';
import { RunPgPreflightForConfig } from '../../lib/pg-preflight/run-for-config';
import { FormatPgPreflightReport, SummarizePgPreflightReport } from '../../lib/pg-preflight/render';
import { RunWithPostgreSQLMigrationRlsBypassCreate } from '../../lib/pg-rls-bypass-create';

/** Skyway's default history table — matches `@memberjunction/skyway-core`'s config default. */
const HISTORY_TABLE = 'flyway_schema_history';

export default class Migrate extends Command {
  /**
   * Closes the metadata provider that the post-migration tasks opened. It stays open until the
   * command ends, because it reloads its metadata when the derived security pass writes rows.
   */
  private closeMetadataProvider?: () => Promise<void>;

  static description = 'Migrate MemberJunction database to latest version, then rebuild the field-level security rows and native RLS policies that depend on entity permissions. Open App migrates also run the core metadata-heal procs (same work as R__RefreshMetadata) scoped to the app schema, on SQL Server and PostgreSQL. Each database request may run for up to 30 minutes by default; set MJ_MIGRATION_REQUEST_TIMEOUT (milliseconds) or dbRequestTimeout in mj.config.cjs to change it.';

  static examples = [
    `<%= config.bin %> <%= command.id %>
`,
    `<%= config.bin %> <%= command.id %> --schema __BCSaaS --dir ./migrations/v1
`,
    `<%= config.bin %> <%= command.id %> --schema __BCSaaS --tag v1.0.0
`,
  ];

  static flags = {
    verbose: Flags.boolean({ char: 'v', description: 'Enable additional logging' }),
    tag: Flags.string({ char: 't', description: 'Version tag to use for running remote migrations' }),
    schema: Flags.string({
      char: 's',
      description: 'Target schema (overrides coreSchema from config). When omitted for local migrations, the schema declared by an mj-app.json in --dir (or its parents) or the current directory is used',
    }),
    dir: Flags.string({ description: 'Migration source directory (overrides migrationsLocation from config)' }),
    'check-connection': Flags.boolean({
      description: 'Verify the database connection (including TLS) and exit without migrating',
    }),
    'skip-preflight': Flags.boolean({
      description: 'PostgreSQL only: skip the database readiness checks (server version, group roles, extensions, privileges, TLS) that run before migrating',
    }),
    'skip-cache-clear': Flags.boolean({
      description: `Do not clear the shared Redis cache (REDIS_URL) after migrating. Also: ${SKIP_CACHE_CLEAR_ENV}=1`,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(Migrate);
    const config = GetValidatedConfig();

    // Connection preflight: a real connect with the configured TLS/auth settings, so a
    // self-signed cert or bad credentials fails fast with an actionable hint instead of a
    // cryptic error mid-migration. `--check-connection` runs only this and exits.
    await this.preflightConnection(config, flags['check-connection']);
    if (flags['check-connection']) return;

    // W2: Refuse migrating a database with active (or unverifiable) MJ RLS policies unless the login is exempt.
    const rlsExemption = await CheckCLILoginRLSExemption(config);
    if (rlsExemption.CouldNotVerify || (rlsExemption.HasActivePolicies && !rlsExemption.IsLoginExempt) || rlsExemption.ErrorMessage) {
      this.error(rlsExemption.ErrorMessage ?? 'Migration database login is not exempt from active Row-Level Security policies.');
    }

    // For a remote ref we read what the DB has applied, then fetch only the slice needed
    // to reach the target — the versioned migrations it has not applied (above its baseline
    // floor) for an existing DB, or baseline + tail for a fresh one — into a temp dir handed
    // to Skyway. cleanup() runs on every exit path.
    //
    // Explicit --tag wins; otherwise the install-pinned version (mjRepoVersion) drives
    // the fetch so migrate stays consistent with the installed code. An explicit --dir
    // override (without --tag) keeps using the local filesystem and skips fetching, so
    // monorepo developers are unaffected.
    const ref = flags.tag ?? (flags.dir ? undefined : config.mjRepoVersion);
    // A remote ref fetches core MJ migrations from mjRepoUrl, so only a local run takes its schema
    // from an Open App manifest.
    const schema = flags.schema ?? (ref ? undefined : this.schemaFromAppManifest(flags.dir));
    const fetched = ref ? await this.fetchSliceForRef(config, ref, schema) : null;

    try {
      const sourceDir = this.resolveSourceDir(fetched, flags.dir);
      const skywayConfig = await GetSkywayConfig(config, undefined, schema, sourceDir);
      this.logFetchSummary(flags.verbose, fetched);
      if (config.dbPlatform === 'postgresql' && !flags['skip-preflight']) {
        await this.preflightPostgres(config, schema, sourceDir, flags.verbose);
      }
      await this.applyOutOfOrderPolicy(config, skywayConfig, schema, sourceDir);
      await this.alignTourVersionIDs(config, schema, sourceDir);
      await this.executeMigration(config, flags, skywayConfig);
    } finally {
      await this.closeMetadataProvider?.().catch(() => undefined);
      if (fetched) await fetched.Cleanup();
    }
  }

  /**
   * The schema an Open App's `mj-app.json` declares, used when `--schema` is omitted (#4771).
   * Without it, migrating an app's migrations validates them against the core schema's history,
   * where none of them appear, and reports every one as unapplied.
   */
  private schemaFromAppManifest(dir: string | undefined): string | undefined {
    let found: ReturnType<typeof FindAppManifestSchema>;
    try {
      found = FindAppManifestSchema(dir, process.cwd());
    } catch (error: unknown) {
      this.error(error instanceof Error ? error.message : String(error));
    }
    if (!found?.SchemaName) {
      return undefined;
    }
    this.log(`Using schema ${found.SchemaName} from ${found.ManifestPath} (pass --schema to override).`);
    return found.SchemaName;
  }

  /**
   * Reads what the database has applied, logs it, then fetches the minimal slice to reach
   * `ref`: the versioned migrations not yet applied (above the baseline floor) for an
   * existing database, or baseline + tail for a fresh one.
   */
  private async fetchSliceForRef(config: MJConfig, ref: string, schema: string | undefined): Promise<MigrationFetchResult> {
    const applied = await this.readAppliedState(config, schema);
    this.logInstalledVersion(applied);
    return FetchMigrationSlice({
      repoUrl: config.mjRepoUrl,
      ref: ResolveGitRef(ref),
      dialect: config.dbPlatform,
      applied,
    });
  }

  /**
   * Connects to read the applied versions and baseline floor from Skyway's history table.
   * Returns null for a fresh database (no history table yet).
   */
  private async readAppliedState(config: MJConfig, schema: string | undefined): Promise<AppliedMigrationState | null> {
    // A throwaway config just to obtain a provider — the migration location is irrelevant here.
    const probe = await GetSkywayConfig(config, undefined, schema, undefined);
    return ReadAppliedMigrationState(probe.Provider, probe.Migrations.DefaultSchema, HISTORY_TABLE);
  }

  /** Surfaces the detected installed version so the user sees what's being upgraded from. */
  private logInstalledVersion(applied: AppliedMigrationState | null): void {
    if (applied === null) {
      this.log('No prior migration history detected — treating as a fresh install (baseline + later migrations).');
      return;
    }
    const floor = applied.BaselineFloor ? ` (baseline floor ${applied.BaselineFloor})` : '';
    this.log(
      `Detected installed migration version: ${applied.HighestVersion ?? '(none)'}${floor} — fetching every migration not yet applied.`,
    );
  }

  /**
   * Turns on `outOfOrder` for this run when the core schema has pending migrations older
   * than its highest applied version and the config file does not set `outOfOrder`. That
   * is the normal state of a database upgraded from a release line, where backported
   * migrations were applied ahead of older files that only exist on the newer line.
   * Each such file is logged. An explicit `outOfOrder` in config is honoured as written.
   *
   * SIDE EFFECTS: reads the history table through a separate provider; mutates
   * `skywayConfig.Migrations.OutOfOrder`.
   */
  private async applyOutOfOrderPolicy(config: MJConfig, skywayConfig: SkywayConfig, schema: string | undefined, sourceDir: string | undefined): Promise<void> {
    const explicitSetting = ReadExplicitOutOfOrder(GetRawConfig().config);
    const isCoreSchema = !isOpenAppSchema(skywayConfig.Migrations.DefaultSchema, config.coreSchema ?? '__mj');
    if (!ShouldProbeOutOfOrder(explicitSetting, isCoreSchema)) return;

    const outOfOrderPending = await this.probeOutOfOrderPending(config, schema, sourceDir);
    if (outOfOrderPending === null) return;

    const decision = DecideOutOfOrder({ ExplicitSetting: explicitSetting, IsCoreSchema: isCoreSchema, OutOfOrderPending: outOfOrderPending });
    if (decision.EnabledAutomatically) {
      skywayConfig.Migrations.OutOfOrder = true;
      this.log(`Applying ${outOfOrderPending.length} migration(s) older than the database's newest applied migration (outOfOrder enabled for this run):`);
      this.logOutOfOrderFiles(outOfOrderPending);
    } else if (decision.BlockedByExplicitSetting) {
      this.warn(
        `${outOfOrderPending.length} pending migration(s) are older than the database's newest applied migration, ` +
          'and the config file sets outOfOrder: false, so Skyway will refuse them. Remove the setting or set it to true to apply them:',
      );
      this.logOutOfOrderFiles(outOfOrderPending);
    }
  }

  /**
   * Asks Skyway which versioned files it would refuse as out of order (State IGNORED).
   * Returns null when the probe fails; the run then proceeds with the configured setting
   * and Skyway reports any problem itself.
   */
  private async probeOutOfOrderPending(config: MJConfig, schema: string | undefined, sourceDir: string | undefined): Promise<MigrationStatus[] | null> {
    const probeConfig = await GetSkywayConfig(config, undefined, schema, sourceDir);
    probeConfig.Migrations.OutOfOrder = false;
    const probe = new Skyway(probeConfig);
    try {
      return FindOutOfOrderPending(await probe.Info());
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.warn(`Could not check for out-of-order migrations: ${message}`);
      return null;
    } finally {
      await probe.Close();
    }
  }

  private logOutOfOrderFiles(files: readonly MigrationStatus[]): void {
    for (const file of files) {
      this.log(`  ${file.Version} — ${file.Script}`);
    }
  }

  /**
   * Gives tour versions the ID that the pending migrations use for them, so that a migration updates
   * a version that this database already has. When this fails, the run proceeds and Skyway reports
   * any problem itself.
   *
   * SIDE EFFECTS: reads and changes the database through a separate provider.
   */
  private async alignTourVersionIDs(config: MJConfig, schema: string | undefined, sourceDir: string | undefined): Promise<void> {
    const probe = await GetSkywayConfig(config, undefined, schema, sourceDir);
    try {
      const changed = await AlignTourVersionIDs(probe, config.coreSchema ?? '__mj');
      if (changed > 0) this.log(`Gave ${changed} tour version(s) the ID that the pending migrations use.`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.warn(`Could not give the tour versions the IDs of the pending migrations: ${message}`);
    }
  }

  /**
   * Verify the database is reachable with the configured TLS/auth settings before
   * running migrations. On failure, prints a classified message (and an actionable
   * suggestion such as DB_TRUST_SERVER_CERTIFICATE for a self-signed cert) and exits.
   */
  private async preflightConnection(config: MJConfig, checkOnly: boolean): Promise<void> {
    const result = await VerifyDatabaseConnection(config);
    if (!result.Ok) {
      const suggestion = result.Suggestion ? `\n→ ${result.Suggestion}` : '';
      this.error(`Database connection failed: ${result.Message ?? 'unknown error'}${suggestion}`);
    }
    if (checkOnly) {
      this.log(`Database connection OK (${config.dbHost}:${config.dbPort}, ${config.dbDatabase}).`);
    }
  }

  /**
   * PostgreSQL readiness preflight: checks the server version, the `cdp_*` group roles, the
   * extensions the pending migrations create, the login's privileges and TLS, and stops with
   * the exact SQL an administrator must run when the database is not ready — before the first
   * migration, rather than partway through the baseline. `--skip-preflight` bypasses it.
   */
  private async preflightPostgres(config: MJConfig, schema: string | undefined, sourceDir: string | undefined, verbose: boolean): Promise<void> {
    const probe = await GetSkywayConfig(config, undefined, schema, sourceDir);
    let report: Awaited<ReturnType<typeof RunPgPreflightForConfig>>;
    try {
      report = await RunPgPreflightForConfig(config, probe);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.error(`PostgreSQL readiness preflight could not run: ${message}\n→ Pass --skip-preflight to migrate without it.`, { exit: 1 });
    }
    const lines = FormatPgPreflightReport(report);
    const hasWarnings = report.Checks.some((c) => c.Status === 'warn');
    if (!report.Passed || verbose || hasWarnings) {
      for (const line of lines) this.log(line);
    }
    if (!report.Passed) {
      this.log('');
      this.error(`The database is not ready for migrations (${SummarizePgPreflightReport(report)}). Nothing was migrated.\n→ Run the SQL above, or pass --skip-preflight to migrate anyway.`, { exit: 1 });
    }
    this.log(`PostgreSQL readiness preflight passed (${SummarizePgPreflightReport(report)}).`);
  }

  /**
   * Resolves the migration source directory handed to Skyway. With a fetched slice,
   * the temp clone root is used (Skyway scans it recursively); a `--dir` override is
   * applied as a subpath within that clone.
   */
  private resolveSourceDir(fetched: MigrationFetchResult | null, dirFlag: string | undefined): string | undefined {
    if (!fetched) return dirFlag;
    if (!dirFlag) return fetched.Dir;
    const subPath = dirFlag.replace(/^filesystem:/, '').replace(/^\.\//, '');
    return path.join(fetched.Dir, subPath);
  }

  private logFetchSummary(verbose: boolean, fetched: MigrationFetchResult | null): void {
    if (!verbose || !fetched) return;
    this.log(
      fetched.UsedFallback
        ? 'Fetched full migration history (partial clone unavailable)'
        : `Fetched ${fetched.Selected.length} migration file(s) for the target slice`,
    );
  }

  /** Runs Skyway against the prepared config and reports the outcome. */
  private async executeMigration(config: MJConfig, flags: { verbose: boolean; tag?: string; 'skip-cache-clear'?: boolean }, skywayConfig: SkywayConfig): Promise<void> {
    const targetSchema = skywayConfig.Migrations.DefaultSchema;
    const skyway = new Skyway(skywayConfig);

    // Always capture progress for error diagnostics; verbose mode prints it live
    const errorLog: string[] = [];
    const failedMigrations: MigrationExecutionResult[] = [];
    let lastMigrationStarted: ResolvedMigration | undefined;

    skyway.OnProgress({
      OnLog: (msg) => {
        errorLog.push(msg);
        if (flags.verbose) this.log(`  ${msg}`);
      },
      OnMigrationStart: (m) => {
        lastMigrationStarted = m;
        if (flags.verbose) this.log(`  Applying: ${m.Version ?? '(repeatable)'} — ${m.Description}`);
      },
      OnMigrationEnd: (r) => {
        if (!r.Success) failedMigrations.push(r);
        if (flags.verbose) this.log(`  ${r.Success ? 'OK' : 'FAIL'}: ${r.Migration.Description} (${r.ExecutionTimeMS}ms)`);
      },
    });

    if (flags.verbose) {
      this.log(`Database Connection: ${config.dbHost}:${config.dbPort}, ${config.dbDatabase}, User: ${config.codeGenLogin}`);
      this.log(`Migrating ${targetSchema} schema using migrations from:\n\t- ${skywayConfig.Migrations.Locations.join('\n\t- ')}\n`);
      this.log(`Skyway config: baselineVersion: ${config.baselineVersion ?? '(auto-detect)'}, baselineOnMigrate: ${config.baselineOnMigrate}\n`);
    }

    if (flags.tag) {
      this.log(`Migrating to ${flags.tag}`);
    }

    const spinner = ora('Running migrations...');
    spinner.start();

    let result: MigrateResult;
    try {
      result = await RunWithPostgreSQLMigrationRlsBypassCreate(
        config,
        targetSchema,
        () => skyway.Migrate(),
        { OnWarn: (msg) => this.warn(msg) },
      );
    } catch (err: unknown) {
      spinner.fail();
      const message = err instanceof Error ? err.message : String(err);
      this.logToStderr(`\nMigration error: ${message}\n`);
      this.printCallbackErrors(failedMigrations, lastMigrationStarted, errorLog);
      this.printTimeoutHint(skywayConfig, [message, ...errorLog]);
      // A throw used to end the run with the fleet still holding pre-migration rows. Whatever had
      // already been applied was committed, so the cache is stale whether or not the run finished.
      const dbChangedOnThrow = MigrationChangedDatabase({
        Threw: true, Succeeded: false, MigrationsApplied: 0, StartedApplying: lastMigrationStarted !== undefined,
      });
      const throwMutated = dbChangedOnThrow
        ? await this.runPostMigrationTasks(targetSchema, flags.verbose)
        : [];
      await this.clearSharedCache(flags['skip-cache-clear'], dbChangedOnThrow, throwMutated);
      this.error('Migrations failed');
    } finally {
      await skyway.Close();
    }

    if (result.Success) {
      spinner.succeed();
      this.log(`Migrations complete in ${(result.TotalExecutionTimeMS / 1000).toFixed(1)}s — ${result.MigrationsApplied} applied`);
      if (result.CurrentVersion && flags.verbose) {
        this.log(`\tCurrent version: ${result.CurrentVersion}`);
      }
      if (flags.verbose && result.Details.length > 0) {
        for (const detail of result.Details) {
          this.log(`\t${detail.Migration.Version ?? '(R)'} ${detail.Migration.Description} — ${detail.ExecutionTimeMS}ms`);
        }
      }
      await this.refreshMetadataAfterOpenAppMigrate(config, targetSchema, flags.verbose);
      const dbChanged = MigrationChangedDatabase({
        Threw: false, Succeeded: true, MigrationsApplied: result.MigrationsApplied, StartedApplying: lastMigrationStarted !== undefined,
      });
      const mutatedEntityNames = dbChanged
        ? await this.runPostMigrationTasks(targetSchema, flags.verbose)
        : [];
      await import('@memberjunction/server-bootstrap-lite/mj-class-registrations');
      const { ReconcileDerivedSecurityAfterMigrate, DERIVED_SECURITY_ENTITY_NAMES } = await import('../../lib/derived-security.js');
      // Also when nothing was pending: a database that was migrated but never reconciled is repaired
      // by running `mj migrate` again.
      const derivedSecurity = await ReconcileDerivedSecurityAfterMigrate({
        Log: (msg) => this.log(msg),
        Warn: (msg) => this.warn(msg),
      });
      // An empty list means "clear everything", so names are only added to a list that has some.
      const clearEverything = dbChanged && mutatedEntityNames.length === 0;
      // Only when the database actually changed: a run that found nothing pending used to make the
      // whole fleet drop its cache and reload every engine for no reason.
      await this.clearSharedCache(
        flags['skip-cache-clear'],
        dbChanged || derivedSecurity.RowsChanged,
        clearEverything ? [] : [...mutatedEntityNames, ...DERIVED_SECURITY_ENTITY_NAMES],
      );
      if (derivedSecurity.Outcome === 'failed') {
        this.error(
          'Migrations succeeded, but field-level security or native RLS policies were not rebuilt (see the warnings above), so MJAPI can refuse to start. ' +
            'Correct the cause, then run `mj migrate` again or `mj rls reconcile`.',
        );
      }
    } else {
      spinner.fail();
      this.logToStderr(`\nMigration failed: ${result.ErrorMessage ?? 'unknown error'}\n`);

      // Clear for the whole failure branch, not only when the detail list happens to name a
      // succeeded migration. `Details` can be empty precisely because the run died before
      // assembling it, and a migration that began and failed can still have committed statements —
      // DDL is not transactional across batches on SQL Server.
      const dbChangedOnFail = MigrationChangedDatabase({
        Threw: false, Succeeded: false, MigrationsApplied: result.MigrationsApplied,
        StartedApplying: lastMigrationStarted !== undefined,
      });
      const failMutated = dbChangedOnFail
        ? await this.runPostMigrationTasks(targetSchema, flags.verbose)
        : [];
      await this.clearSharedCache(flags['skip-cache-clear'], dbChangedOnFail, failMutated);

      if (result.Details.length > 0) {
        // We have per-migration details — show them
        const succeeded = result.Details.filter((d) => d.Success);
        if (succeeded.length > 0) {
          this.logToStderr(`  Applied ${succeeded.length} migration(s) before failure:`);
          for (const detail of succeeded) {
            this.logToStderr(`    OK: ${detail.Migration.Filename} (${detail.ExecutionTimeMS}ms)`);
          }
          this.logToStderr('');
        }

        const failed = result.Details.filter((d) => !d.Success);
        for (const detail of failed) {
          this.logToStderr(`  FAILED: ${detail.Migration.Filename}`);
          this.logToStderr(`    Script: ${detail.Migration.FilePath}`);
          this.logToStderr(`    Version: ${detail.Migration.Version ?? '(repeatable)'}`);
          this.logToStderr(`    Description: ${detail.Migration.Description}`);
          if (detail.Error) {
            this.printMigrationError(detail.Error);
          }
        }
      } else {
        // Details is empty — error was caught at the transaction/connection level.
        // Fall back to errors captured by OnProgress callbacks.
        this.printCallbackErrors(failedMigrations, lastMigrationStarted, errorLog);
      }
      this.printTimeoutHint(skywayConfig, [
        result.ErrorMessage,
        ...result.Details.map((d) => d.Error?.message),
        ...failedMigrations.map((r) => r.Error?.message),
        ...errorLog,
      ]);

      this.error('Migrations failed');
    }
  }

  /**
   * Running servers never hear about a schema or data change made here, and a server-side cache
   * hit is never re-validated, so without this they keep serving pre-migration rows (#4083).
   * No-op without REDIS_URL. A failed clear is reported, not fatal: the migration succeeded.
   *
   * @param wroteSomething - False when the run changed nothing (no migrations applied), in which
   *   case no server can be holding stale rows and the fleet is left alone.
   */
  /**
   * Lazily loads server-bootstrap-lite + dynamic packages and executes all registered
   * {@link BasePostMigrationTask} plugins (e.g. `MetadataOverridePostMigrationTask` at order 100)
   * ONLY when migrations actually touched the database, keeping `mj migrate` in `LIGHT_COMMANDS`
   * with zero bootstrap overhead on `--check-connection` or 0-migration runs.
   */
  private async runPostMigrationTasks(targetSchema: string, verbose: boolean): Promise<string[]> {
    try {
      await import('@memberjunction/server-bootstrap-lite/mj-class-registrations');
      const { LoadDynamicPackagesForCommand } = await import('../../lib/dynamic-packages.js');
      await LoadDynamicPackagesForCommand('migrate', { Verbose: verbose });

      const { RunPostMigrationTasks } = await import('@memberjunction/core');
      const { GetServerPrincipal } = await import('@memberjunction/generic-database-provider');
      const { EnsureProviderInitialized, CloseConnectionPool } = await import('../../utils/open-app-context.js');
      this.closeMetadataProvider = CloseConnectionPool;

      const provider = await EnsureProviderInitialized();
      const systemUser = GetServerPrincipal();
      if (!systemUser) {
        this.warn('Skipping post-migration tasks: unable to resolve System/Owner principal.');
        return [];
      }

      const taskResult = await RunPostMigrationTasks({
        Provider: provider,
        ContextUser: systemUser,
        Trigger: 'mj-migrate',
        TargetSchema: targetSchema,
        Verbose: verbose,
        Log: (msg) => this.log(msg),
        Warn: (msg) => this.warn(msg),
      });
      return taskResult.MutatedEntityNames;
    } catch (err: unknown) {
      this.warn(
        `Post-migration tasks failed (migrations already succeeded; MJAPI startup will retry): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  private async clearSharedCache(
    skip: boolean | undefined,
    wroteSomething: boolean,
    mutatedEntityNames?: readonly string[],
  ): Promise<void> {
    if (!wroteSomething) {
      return;
    }
    const report = mutatedEntityNames && mutatedEntityNames.length > 0
      ? await ClearSharedCacheAfterWrite('mj migrate', skip, mutatedEntityNames)
      : await ClearSharedCacheAfterWrite('mj migrate', skip);
    if (!report) return;
    if (report.Ok) this.log(report.Message);
    else this.warn(report.Message);
  }

  /**
   * Core `mj migrate` ends with Flyway running `R__RefreshMetadata` against `__mj`.
   * An Open App migrate is a different history, so that repeatable never runs.
   * After a successful Open App migrate, run the same heal (SQL Server: all seven
   * R__ members with dependency-ordered view refresh; PostgreSQL: field-heal
   * functions — no view recompile). `mj app install` uses the same helper via
   * RunAppMigrations.
   */
  private async refreshMetadataAfterOpenAppMigrate(config: MJConfig, targetSchema: string, verbose: boolean): Promise<void> {
    const coreSchema = config.coreSchema ?? '__mj';
    if (!isOpenAppSchema(targetSchema, coreSchema)) {
      return;
    }

    const spinner = ora(`Refreshing metadata for ${targetSchema}...`);
    spinner.start();
    try {
      const pgSecurity = config.dbPlatform === 'postgresql' ? await ResolvePostgresMigrationSecurity(config) : undefined;
      await executeOpenAppMetadataRefresh({
        platform: config.dbPlatform === 'postgresql' ? 'postgresql' : 'sqlserver',
        coreSchema,
        appSchema: targetSchema,
        database: {
          Host: config.dbHost,
          Port: config.dbPort,
          Database: config.dbDatabase,
          User: config.codeGenLogin,
          Password: config.codeGenPassword,
          Encrypt: config.dbEncrypt,
          TrustServerCertificate: config.dbTrustServerCertificate,
          ...(pgSecurity?.SSL ? { SSL: pgSecurity.SSL } : {}),
          ...(pgSecurity?.PasswordSource ? { PasswordSource: pgSecurity.PasswordSource } : {}),
        },
      });
      spinner.succeed(`Metadata refreshed for ${targetSchema}`);
    } catch (err: unknown) {
      spinner.fail();
      const message = err instanceof Error ? err.message : String(err);
      this.error(`Open App metadata refresh failed for ${targetSchema}: ${message}`);
    }
  }

  /**
   * Print everything Skyway captured about a failed migration.
   *
   * Skyway builds a `MigrationExecutionError` carrying the batch number, its line range in the
   * script, and the lines within that batch which mention the identifiers named in the error — and
   * we were printing only `Error.message`, discarding all of it. That is the difference between
   * "a migration failed somewhere in 60,000 lines" and a file:line to open.
   *
   * Everything here is defensive: `BatchInfo` is optional on the error type, and a reporting path
   * must never throw while reporting a failure.
   */
  private printMigrationError(error: Error): void {
    this.logToStderr(`    Error: ${error.message}`);

    const batch = (error as { BatchInfo?: {
      BatchNumber?: number;
      TotalBatches?: number;
      StartLine?: number;
      EndLine?: number;
      SucceededBatches?: number;
      ContextLines?: Array<{ LineNumber: number; Text: string }>;
      BatchSQL?: string;
    } }).BatchInfo;
    if (!batch) {
      return;
    }

    if (batch.BatchNumber != null && batch.TotalBatches != null) {
      const range = batch.StartLine != null && batch.EndLine != null ? ` (lines ${batch.StartLine}-${batch.EndLine})` : '';
      this.logToStderr(`    Batch: ${batch.BatchNumber} of ${batch.TotalBatches}${range}`);
    }
    if (batch.SucceededBatches != null) {
      this.logToStderr(`    Batches applied before the failure: ${batch.SucceededBatches}`);
    }

    // The lines Skyway matched to identifiers in the error message. These carry FILE line numbers,
    // so they paste straight into an editor.
    if (batch.ContextLines?.length) {
      this.logToStderr('    Related lines:');
      for (const line of batch.ContextLines) {
        this.logToStderr(`      ${line.LineNumber}: ${line.Text.trim()}`);
      }
    }

    // When nothing could be matched, the batch SQL itself is the next best thing — without it the
    // reader has a line range and no way to see what is in it.
    else if (batch.BatchSQL) {
      const preview = batch.BatchSQL.split('\n').slice(0, 10);
      this.logToStderr('    Failing batch:');
      for (const line of preview) {
        this.logToStderr(`      ${line}`);
      }
      if (batch.BatchSQL.split('\n').length > preview.length) {
        this.logToStderr('      ...');
      }
    }
  }

  /** Prints a hint naming MJ_MIGRATION_REQUEST_TIMEOUT when the failure was a request timeout. */
  private printTimeoutHint(skywayConfig: SkywayConfig, texts: ReadonlyArray<string | undefined>): void {
    const hint = MigrationTimeoutHint(texts, skywayConfig.Database.Options?.RequestTimeout ?? DEFAULT_MIGRATION_REQUEST_TIMEOUT_MS);
    if (hint) this.logToStderr(`\n  Hint: ${hint}\n`);
  }

  /**
   * Prints error details captured by OnProgress callbacks.
   * Used when Skyway's result.Details is empty (transaction-level errors).
   */
  private printCallbackErrors(failedMigrations: MigrationExecutionResult[], lastMigrationStarted: ResolvedMigration | undefined, errorLog: string[]): void {
    // Show any migration failures captured by OnMigrationEnd
    if (failedMigrations.length > 0) {
      for (const detail of failedMigrations) {
        this.logToStderr(`  FAILED: ${detail.Migration.Filename}`);
        this.logToStderr(`    Script: ${detail.Migration.FilePath}`);
        this.logToStderr(`    Version: ${detail.Migration.Version ?? '(repeatable)'}`);
        this.logToStderr(`    Description: ${detail.Migration.Description}`);
        if (detail.Error) {
          this.printMigrationError(detail.Error);
        }
      }
    } else if (lastMigrationStarted) {
      // OnMigrationEnd never fired, but we know which migration was running
      this.logToStderr(`  Failed while executing: ${lastMigrationStarted.Filename}`);
      this.logToStderr(`    Script: ${lastMigrationStarted.FilePath}`);
      this.logToStderr(`    Version: ${lastMigrationStarted.Version ?? '(repeatable)'}`);
    }

    // Show relevant log messages from Skyway (error/failure lines)
    const relevantLogs = errorLog.filter(
      (msg) => msg.toLowerCase().includes('fail') || msg.toLowerCase().includes('error') || msg.toLowerCase().includes('rolled back'),
    );
    if (relevantLogs.length > 0) {
      this.logToStderr('');
      this.logToStderr('  Skyway log:');
      for (const msg of relevantLogs) {
        this.logToStderr(`    ${msg}`);
      }
    }
  }
}
