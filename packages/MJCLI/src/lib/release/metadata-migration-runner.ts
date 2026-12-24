/**
 * @fileoverview Deterministic release metadata-migration generator (`mj release metadata-migration`).
 *
 * Implements the canonical release-seed recipe for Core MJ, MemberJunction BizApps, and any
 * external third-party Open App:
 *   1. Check for unfinished repo-local crash journals (`.mj-release/holdback/`) and fail closed
 *      until recovered via `--recover-holdback`.
 *   2. Resolve & validate `mj-release.json` (or `mj-app.json` `"release"` block).
 *   3. Discover unreleased (added-since-tag `--no-renames` or untracked) `*__Metadata_Sync*.sql`
 *      files using `metadataSync.tagPattern` (default `v*`), failing closed when no prior tag exists
 *      and refusing `--initial-release` whenever any git tag already exists.
 *   4. Verify target database freshness via child `mj release check-fresh-db` executed inside `RepoDir`
 *      with `RepoDir/.env` overlay (identical config/env context to `mj migrate` & `mj sync push`).
 *   5. Register `SIGINT`/`SIGTERM`/`SIGHUP` handlers BEFORE holding files aside in a repo-local
 *      write-ahead journaled backup directory (`.mj-release/holdback/<runId>/`, self-gitignored),
 *      printing the journal path to stderr first, never overwriting existing files on restore, and
 *      NEVER deleting backups if any restore error occurs.
 *   6. Run schema-targeted `mj migrate` (`mj migrate` for Core MJ; `mj migrate --schema <appSchema> --dir <migrationsDir>` for Open Apps).
 *   7. Run SQL-logged `mj sync push --log-sql --sql-log-dir <tmp>` across `includedDirs`, strictly
 *      validating `{ success: true, data: { ... } }` JSON output and failing closed if mutations
 *      occurred without a SQL log OR if held-back files exist yet zero SQL was emitted.
 *   8. Verify Flyway schema tokens (`SourceAlreadyPlaceholdered: true`), refuse filename collisions
 *      with held-back or existing files, and split at top-level `GO` batches with distinct ascending
 *      UTC Flyway timestamps (`+1 min` per part).
 *   9. Optionally run `mj migrate convert --split` with live recursive PG snapshot rollback active
 *      throughout signal interruption and downstream failures.
 *  10. Optionally run zero-drift `mj codegen` check using `git status --porcelain -z` + SHA-256
 *      content hashes resolved against `git rev-parse --show-toplevel`.
 */
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cosmiconfigSync } from 'cosmiconfig';
import {
  ResolveRepoReleaseContract,
  type MjReleaseContract,
} from '@memberjunction/open-app-engine';
import {
  DEFAULT_CORE_SCHEMA,
  RewriteOpenAppMigrationSql,
  ValidateSqlSchemaIdentifier,
  VerifyMigrationSchemaTokens,
  type SchemaTokenVerificationReport,
} from '@memberjunction/metadata-sync/schema-placeholders';
import {
  CleanupHoldbackTempDirSync,
  CreateHoldbackSession,
  DEFAULT_RELEASE_TAG_PATTERN,
  DefaultReleaseGitInspector,
  DiscoverUnreleasedMetadataSyncFiles,
  FindUnfinishedHoldbackJournals,
  HoldbackSetupError,
  MarkHoldbackJournalStatus,
  RecoverUnfinishedHoldbackJournals,
  RestoreHeldBackFilesSync,
  ValidateGitTagPattern,
  type DiscoveredHoldbackFile,
  type HoldbackSession,
} from './holdback.js';
import { SplitMigrationSqlAtGoBatches } from './sql-split.js';
import type {
  CliCommandExecutionResult,
  FreshDatabaseCheckResult,
  HoldbackDisposition,
  MjCliCommandRunContext,
  MjCliCommandRunner,
  ReleaseGitInspector,
  ReleaseMetadataMigrationDependencies,
  ReleaseMetadataMigrationOptions,
  ReleaseMetadataMigrationResult,
  ReleaseMigrationStepOutcome,
  ReleaseMigrationStepPlan,
  TargetSchemaFreshnessChecker,
} from './types.js';

const execFileAsync = promisify(execFile);

/** 50 MiB stdout/stderr buffer cap for child `mj` invocations (large metadata sync logs). */
const DEFAULT_CLI_MAX_BUFFER_BYTES = 50 * 1024 * 1024; // Avoids ERR_CHILD_PROCESS_STDIO_MAXBUFFER on large pushes

/** Skyway's default migration history table name. */
const HISTORY_TABLE_NAME = 'flyway_schema_history';

const VERSION_LABEL_REGEX = /^\d+\.\d+\.(?:x|\d+)$/;
const FLYWAY_TIMESTAMP_REGEX = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const HANDLED_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

interface ResolvedMigrationContext {
  RepoDir: string;
  Contract: MjReleaseContract;
  ContractSource: string;
  ContractSourceKind: 'mj-release.json' | 'mj-app.json';
  AppName: string;
  AppSchema: string;
  CoreSchema: string;
  CoreSchemaExplicit: boolean;
  IsOpenApp: boolean;
  MigrationsDir: string;
  PgMigrationsDir: string;
  PgConvert: boolean;
  BakeCodeGen: boolean;
  PgEnvFile: string | null;
  VerifyCodeGenNoDrift: boolean;
  HoldbackEnabled: boolean;
  ReplaceHeldBack: boolean;
  AllowNonFreshDb: boolean;
  TagPattern: string;
  LastReleaseTag: string | null;
  HeldBackFiles: DiscoveredHoldbackFile[];
  VersionLabel: string;
  Timestamp: string;
}

/** Parsed result of `mj sync push --format json` stdout (fail-closed on malformed/error output). */
export interface ParsedSyncPushSummary {
  Valid: boolean;
  SqlLogPath: string | null;
  MutatedCount: number;
  Error?: string;
}

interface PgRollbackRecord {
  CreatedFiles: string[];
  OverwrittenFiles: Map<string, Buffer>;
}

interface ActivePgSnapshotState {
  PgDir: string;
  Before: Map<string, Buffer>;
}

interface LivePipelineState {
  ExecutedSteps: ReleaseMigrationStepOutcome[];
  Warnings: string[];
  Errors: string[];
  GeneratedSqlFiles: string[];
  GeneratedPgFiles: string[];
  PgRollback: PgRollbackRecord;
  ActivePgSnapshot: ActivePgSnapshotState | null;
  Verification: SchemaTokenVerificationReport | null;
  PgConverted: boolean;
  CodeGenDriftChecked: boolean;
  CodeGenDriftFiles: string[];
  HoldbackSession: HoldbackSession | null;
  RestoredFiles: string[];
  SupersededFiles: string[];
  HoldbackBackupDir: string | null;
  HoldbackJournalPath: string | null;
  RestoreFailed: boolean;
  RequiresAction: boolean;
  Succeeded: boolean;
  Interrupted: boolean;
  InterruptedSignal: NodeJS.Signals | null;
}

/** Runs the deterministic release metadata-migration pipeline (supports `--dry-run` and `--recover-holdback`). */
export async function RunReleaseMetadataMigration(
  options: ReleaseMetadataMigrationOptions,
  deps: ReleaseMetadataMigrationDependencies = {},
): Promise<ReleaseMetadataMigrationResult> {
  const startedAt = Date.now();
  const repoDir = path.resolve(options.RepoDir);
  const dryRun = options.DryRun === true;
  const git = deps.Git ?? DefaultReleaseGitInspector;
  const runMj = deps.RunMjCommand ?? defaultRunMjCommand;
  const checkFreshness =
    deps.CheckTargetSchemaFreshness ??
    ((params) => checkTargetSchemaFreshnessViaChildCli(params, runMj));
  const writeStderr = deps.WriteStderr ?? ((msg: string) => process.stderr.write(msg));
  const nowFn = deps.Now ?? (() => new Date());

  if (options.RecoverHoldback === true) {
    return runHoldbackRecoveryMode(repoDir, startedAt);
  }

  const pendingJournals = FindUnfinishedHoldbackJournals(repoDir);
  if (pendingJournals.length > 0) {
    const journalList = pendingJournals.map((j) => `${j.JournalPath} (${j.Status}, ${j.EntryCount} entries)`).join('; ');
    return buildFailureResult({
      DryRun: dryRun,
      RequiresAction: true,
      ContractSource: null,
      ContractSourceKind: null,
      AppSchema: options.AppSchema?.trim() || DEFAULT_CORE_SCHEMA,
      CoreSchema: options.CoreSchema?.trim() || DEFAULT_CORE_SCHEMA,
      HoldbackBackupDir: pendingJournals[0].SessionDir,
      HoldbackJournalPath: pendingJournals[0].JournalPath,
      Errors: [
        `Found ${pendingJournals.length} unfinished holdback journal(s) from an interrupted run: ${journalList}. ` +
          'Refusing to start until recovered — run `mj release metadata-migration --recover-holdback` to restore held-back files safely.',
      ],
      DurationMs: Date.now() - startedAt,
    });
  }

  const resolved = ResolveRepoReleaseContract(repoDir);
  if (!resolved.Success || !resolved.Contract || !resolved.SourcePath || !resolved.SourceKind) {
    return buildFailureResult({
      DryRun: dryRun,
      RequiresAction: false,
      ContractSource: resolved.SourcePath ?? null,
      ContractSourceKind: resolved.SourceKind ?? null,
      AppSchema: options.AppSchema?.trim() || DEFAULT_CORE_SCHEMA,
      CoreSchema: options.CoreSchema?.trim() || DEFAULT_CORE_SCHEMA,
      Errors: resolved.Errors ?? ['Failed to resolve release contract.'],
      DurationMs: Date.now() - startedAt,
    });
  }

  let ctx: ResolvedMigrationContext;
  try {
    ctx = buildResolvedContext(repoDir, resolved.Contract, resolved.SourcePath, resolved.SourceKind, options, git, nowFn);
  } catch (error: unknown) {
    return buildFailureResult({
      DryRun: dryRun,
      RequiresAction: false,
      ContractSource: resolved.SourcePath,
      ContractSourceKind: resolved.SourceKind,
      AppSchema: options.AppSchema?.trim() || resolved.Contract.schema || DEFAULT_CORE_SCHEMA,
      CoreSchema: options.CoreSchema?.trim() || DEFAULT_CORE_SCHEMA,
      Errors: [error instanceof Error ? error.message : String(error)],
      DurationMs: Date.now() - startedAt,
    });
  }

  if (!ctx.Contract.metadataSync.enabled) {
    return buildBaseResult(ctx, {
      Success: true,
      DryRun: dryRun,
      HoldbackDisposition: 'none',
      PlannedSteps: [],
      Warnings: ['metadataSync.enabled is false in the release contract; no metadata migration was generated.'],
      DurationMs: Date.now() - startedAt,
    });
  }

  const plannedSteps = buildPlannedSteps(ctx);
  if (dryRun) {
    return buildBaseResult(ctx, {
      Success: true,
      DryRun: true,
      HoldbackDisposition: ctx.HeldBackFiles.length > 0 ? 'dry-run' : 'none',
      PlannedSteps: plannedSteps,
      DurationMs: Date.now() - startedAt,
    });
  }

  return executeLivePipeline(ctx, plannedSteps, runMj, git, checkFreshness, writeStderr, deps, startedAt);
}

function runHoldbackRecoveryMode(repoDir: string, startedAt: number): ReleaseMetadataMigrationResult {
  const recovery = RecoverUnfinishedHoldbackJournals(repoDir);
  const warnings =
    recovery.JournalsFound === 0
      ? ['No unfinished holdback journals found under .mj-release/holdback/.']
      : [];
  const success = recovery.Errors.length === 0;
  return {
    Success: success,
    DryRun: false,
    RequiresAction: !success,
    ContractSource: null,
    ContractSourceKind: null,
    RepoType: null,
    AppName: null,
    AppSchema: DEFAULT_CORE_SCHEMA,
    CoreSchema: DEFAULT_CORE_SCHEMA,
    IsOpenApp: false,
    LastReleaseTag: null,
    HeldBackFiles: [],
    HoldbackDisposition: recovery.JournalsFound === 0 ? 'none' : success ? 'recovered' : 'restore-failed',
    RestoredFiles: recovery.RestoredFiles,
    SupersededFiles: [],
    HoldbackBackupDir: recovery.PreservedBackupDirs[0] ?? null,
    HoldbackJournalPath: null,
    PlannedSteps: [],
    ExecutedSteps: [
      {
        Step: 'recover-holdback',
        Status: success ? 'passed' : 'failed',
        DurationMs: Date.now() - startedAt,
        Detail: `Processed ${recovery.JournalsFound} journal(s), restored ${recovery.RestoredFiles.length} file(s)`,
      },
    ],
    GeneratedSqlFiles: [],
    GeneratedPgFiles: [],
    SchemaTokenVerification: null,
    PgConverted: false,
    PgOutputDir: null,
    CodeGenDriftChecked: false,
    CodeGenDriftFiles: [],
    Warnings: warnings,
    Errors: recovery.Errors,
    DurationMs: Date.now() - startedAt,
  };
}

function buildResolvedContext(
  repoDir: string,
  contract: MjReleaseContract,
  sourcePath: string,
  sourceKind: 'mj-release.json' | 'mj-app.json',
  options: ReleaseMetadataMigrationOptions,
  git: ReleaseGitInspector,
  nowFn: () => Date,
): ResolvedMigrationContext {
  const repoDotEnv = loadRepoDotEnvOverlay(repoDir);
  const repoEnvCoreSchema = repoDotEnv['MJ_CORE_SCHEMA']?.trim() || undefined;
  const configuredCoreSchema = readCoreSchemaFromRepoConfig(repoDir);
  const explicitCoreSource =
    options.CoreSchema ??
    repoEnvCoreSchema ??
    process.env['MJ_CORE_SCHEMA'] ??
    configuredCoreSchema;
  const coreSchema = ValidateSqlSchemaIdentifier(
    explicitCoreSource ?? DEFAULT_CORE_SCHEMA,
    '--core-schema',
  );
  const coreSchemaExplicit = explicitCoreSource !== undefined;

  const rawAppSchema = options.AppSchema ?? contract.schema ?? (contract.repoType === 'core' ? coreSchema : '');
  if (!rawAppSchema && contract.metadataSync.enabled) {
    throw new Error(
      `Cannot determine target schema for repoType "${contract.repoType}": declare "schema" in ${sourceKind} or pass --app-schema.`,
    );
  }
  const appSchema = rawAppSchema ? ValidateSqlSchemaIdentifier(rawAppSchema, '--app-schema') : coreSchema;
  const isOpenApp = appSchema.toLowerCase() !== coreSchema.toLowerCase();

  assertRepoTypeMatchesSchema(contract, isOpenApp, appSchema, coreSchema);

  const versionLabel = resolveAndValidateVersionLabel(repoDir, contract, options.VersionLabel);
  const timestamp = resolveAndValidateTimestamp(options.Timestamp, nowFn);
  const pgConvert = Boolean(contract.metadataSync.pgConvert) && !options.SkipPg;
  const bakeCodeGen = options.BakeCodeGen === true;
  const pgEnvFile = options.PgEnvFile?.trim() ? path.resolve(repoDir, options.PgEnvFile.trim()) : null;

  if (pgConvert && bakeCodeGen && !pgEnvFile) {
    throw new Error('--bake-codegen requires --pg-env-file pointing to a PostgreSQL working-DB environment file.');
  }
  if (pgEnvFile && !existsSync(pgEnvFile)) {
    throw new Error(`PostgreSQL env file not found: ${pgEnvFile}`);
  }

  const tagPattern = ValidateGitTagPattern(contract.metadataSync.tagPattern ?? DEFAULT_RELEASE_TAG_PATTERN);
  const holdbackEnabled = options.HoldbackUnreleased !== false;
  const lastReleaseTag = options.LastReleaseTag?.trim() || git.FindLastReleaseTag(repoDir, tagPattern);
  let heldBackFiles: DiscoveredHoldbackFile[] = [];

  if (contract.metadataSync.enabled && holdbackEnabled) {
    const discovery = DiscoverUnreleasedMetadataSyncFiles(
      repoDir,
      contract.metadataSync.migrationsDir,
      contract.metadataSync.holdbackUnreleasedGlob,
      lastReleaseTag,
      options.InitialRelease === true,
      git,
      tagPattern,
    );
    if (discovery.Error) {
      throw new Error(discovery.Error);
    }
    heldBackFiles = discovery.Files;
  }

  const verifyCodeGenNoDrift =
    options.CheckCodeGenDrift !== undefined
      ? options.CheckCodeGenDrift
      : Boolean(contract.metadataSync.verifyCodeGenNoDrift);

  return {
    RepoDir: repoDir,
    Contract: contract,
    ContractSource: sourcePath,
    ContractSourceKind: sourceKind,
    AppName: contract.appName ?? path.basename(repoDir),
    AppSchema: appSchema,
    CoreSchema: coreSchema,
    CoreSchemaExplicit: coreSchemaExplicit,
    IsOpenApp: isOpenApp,
    MigrationsDir: contract.metadataSync.migrationsDir,
    PgMigrationsDir: contract.metadataSync.pgMigrationsDir ?? deriveDefaultPgDir(contract.metadataSync.migrationsDir),
    PgConvert: pgConvert,
    BakeCodeGen: bakeCodeGen,
    PgEnvFile: pgEnvFile,
    VerifyCodeGenNoDrift: verifyCodeGenNoDrift,
    HoldbackEnabled: holdbackEnabled,
    ReplaceHeldBack: options.ReplaceHeldBack === true,
    AllowNonFreshDb: options.AllowNonFreshDb === true,
    TagPattern: tagPattern,
    LastReleaseTag: lastReleaseTag,
    HeldBackFiles: heldBackFiles,
    VersionLabel: versionLabel,
    Timestamp: timestamp,
  };
}

function assertRepoTypeMatchesSchema(
  contract: MjReleaseContract,
  isOpenApp: boolean,
  appSchema: string,
  coreSchema: string,
): void {
  if (!contract.metadataSync.enabled) {
    return;
  }
  if (contract.repoType === 'open-app' && !isOpenApp) {
    throw new Error(
      `Release contract declares repoType "open-app" but resolved schema "${appSchema}" equals core schema "${coreSchema}".`,
    );
  }
  if (contract.repoType === 'core' && isOpenApp) {
    throw new Error(
      `Release contract declares repoType "core" but resolved schema "${appSchema}" differs from core schema "${coreSchema}".`,
    );
  }
}

function buildPlannedSteps(ctx: ResolvedMigrationContext): ReleaseMigrationStepPlan[] {
  const steps: ReleaseMigrationStepPlan[] = [];

  if (!ctx.AllowNonFreshDb) {
    steps.push({
      Step: 'fresh-db-check',
      Description: `Verify ${ctx.AppSchema}.${HISTORY_TABLE_NAME} is empty/absent in ${ctx.RepoDir} (fresh generation database guard)`,
      Args: ['release', 'check-fresh-db', '--schema', ctx.AppSchema, '--json'],
    });
  }

  if (ctx.HoldbackEnabled && ctx.HeldBackFiles.length > 0) {
    steps.push({
      Step: 'holdback-unreleased',
      Description: `Hold back ${ctx.HeldBackFiles.length} added-since-tag Metadata_Sync file(s) in .mj-release/holdback/ with journaled restoration`,
    });
  }

  steps.push({
    Step: 'migrate',
    Description: ctx.IsOpenApp
      ? `Apply Open App migrations for schema ${ctx.AppSchema} from ${ctx.MigrationsDir}`
      : 'Apply Core MJ migrations via mj.config.cjs migrationsLocation',
    Args: buildMigrateArgs(ctx),
  });

  for (const dir of ctx.Contract.metadataSync.includedDirs) {
    steps.push({
      Step: 'sync-push',
      Description: `Run SQL-logged mj sync push on ${dir}${ctx.IsOpenApp ? ` (--app-schema ${ctx.AppSchema})` : ''}`,
      TargetDir: dir,
      Args: buildSyncPushArgs(ctx, dir, '<temp-sql-log-dir>'),
    });
  }

  steps.push({
    Step: 'rewrite-and-verify-sql',
    Description: ctx.IsOpenApp
      ? `Verify Open App schema placeholders (\${mjSchema} / \${flyway:defaultSchema}) and write consolidated migration into ${ctx.MigrationsDir}`
      : `Verify Core MJ schema placeholders (\${flyway:defaultSchema}) and write consolidated migration into ${ctx.MigrationsDir}`,
  });

  if (ctx.PgConvert) {
    steps.push({
      Step: 'pg-convert',
      Description: `Convert generated migration(s) to PostgreSQL in ${ctx.PgMigrationsDir} via mj migrate convert --split${ctx.BakeCodeGen ? ' --bake-codegen' : ''}`,
      Args: buildPgConvertArgs(ctx, '<generated-file>'),
    });
  }

  if (ctx.VerifyCodeGenNoDrift) {
    steps.push({
      Step: 'codegen-drift-check',
      Description: 'Run mj codegen and assert zero working-tree drift via git status -z SHA-256 snapshots',
      Args: ['codegen'],
    });
  }

  return steps;
}

async function executeLivePipeline(
  ctx: ResolvedMigrationContext,
  plannedSteps: ReleaseMigrationStepPlan[],
  runMj: MjCliCommandRunner,
  git: ReleaseGitInspector,
  checkFreshness: TargetSchemaFreshnessChecker,
  writeStderr: (message: string) => void,
  deps: ReleaseMetadataMigrationDependencies,
  startedAt: number,
): Promise<ReleaseMetadataMigrationResult> {
  const state = createInitialPipelineState();
  const abortController = new AbortController();
  const pushLogTempDir = mkdtempSync(path.join(os.tmpdir(), 'mj-release-push-logs-'));
  const repoChildEnv = buildRepoChildEnv(ctx.RepoDir);
  const registerSignal = deps.RegisterSignalHandler ?? ((sig, fn) => process.once(sig, fn));
  const unregisterSignal = deps.UnregisterSignalHandler ?? ((sig, fn) => process.removeListener(sig, fn));
  const signalListeners = createSignalListeners(
    state,
    abortController,
    Boolean(deps.RegisterSignalHandler),
    writeStderr,
  );

  for (const [sig, listener] of signalListeners) {
    registerSignal(sig, listener);
  }

  try {
    await verifyFreshGenerationDatabase(ctx, checkFreshness, repoChildEnv, abortController.signal, state);
    assertNotInterrupted(state);

    beginHoldbackIfNeeded(ctx, state, writeStderr);
    assertNotInterrupted(state);

    await runRequiredStep('migrate', buildMigrateArgs(ctx), ctx.RepoDir, runMj, state.ExecutedSteps, {
      Env: repoChildEnv,
      Signal: abortController.signal,
    });
    assertNotInterrupted(state);

    const capturedSqlChunks = await runSyncPushDirs(
      ctx,
      pushLogTempDir,
      repoChildEnv,
      runMj,
      state.ExecutedSteps,
      abortController.signal,
    );
    assertNotInterrupted(state);

    writeConsolidatedMigrationsIfAny(ctx, capturedSqlChunks, state);
    assertNotInterrupted(state);

    if (ctx.PgConvert && state.GeneratedSqlFiles.length > 0) {
      await runPgConversionsWithRollbackTracking(ctx, repoChildEnv, runMj, state, abortController.signal);
      assertNotInterrupted(state);
    }

    if (ctx.VerifyCodeGenNoDrift) {
      await verifyZeroCodeGenDrift(ctx, repoChildEnv, runMj, git, state, abortController.signal);
      assertNotInterrupted(state);
    }

    state.Succeeded = true;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    state.Errors.push(message);
    // L-R3-4: Surface preserved backup paths & failure disposition if holdback setup itself failed restore
    if (error instanceof HoldbackSetupError && error.RestoreFailed) {
      state.RestoreFailed = true;
      state.RequiresAction = true;
      state.HoldbackBackupDir = error.TempDir;
      state.HoldbackJournalPath = error.JournalPath;
    }
    rollbackGeneratedOutputs(state);
  } finally {
    for (const [sig, listener] of signalListeners) {
      unregisterSignal(sig, listener);
    }
    cleanupTempDirQuietly(pushLogTempDir);
    finalizeHoldback(ctx, state, writeStderr);
  }

  return buildFinalLiveResult(ctx, plannedSteps, state, startedAt);
}

async function verifyFreshGenerationDatabase(
  ctx: ResolvedMigrationContext,
  checkFreshness: TargetSchemaFreshnessChecker,
  repoChildEnv: NodeJS.ProcessEnv | undefined,
  signal: AbortSignal,
  state: LivePipelineState,
): Promise<void> {
  const stepStart = Date.now();
  if (ctx.AllowNonFreshDb) {
    state.Warnings.push(
      'Running with --allow-nonfresh-db: skipped fresh-database flyway_schema_history check. Verify the generated migration is complete.',
    );
    state.ExecutedSteps.push({
      Step: 'fresh-db-check',
      Status: 'skipped',
      DurationMs: Date.now() - stepStart,
      Detail: 'Bypassed via --allow-nonfresh-db',
    });
    return;
  }

  let check: FreshDatabaseCheckResult;
  try {
    check = await checkFreshness({
      TargetSchema: ctx.AppSchema,
      RepoDir: ctx.RepoDir,
      Env: repoChildEnv,
      Signal: signal,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    state.ExecutedSteps.push({
      Step: 'fresh-db-check',
      Status: 'failed',
      DurationMs: Date.now() - stepStart,
      Detail: msg,
    });
    throw new Error(
      `Fresh-database preflight failed closed while checking ${ctx.AppSchema}.${HISTORY_TABLE_NAME}: ${msg}`,
    );
  }

  if (!check.IsFresh) {
    const detail =
      `Target schema "${ctx.AppSchema}" is NOT fresh: ${HISTORY_TABLE_NAME} already contains ${check.AppliedCount} applied migration(s)` +
      `${check.HighestVersion ? ` (highest: ${check.HighestVersion})` : ''}. ` +
      'Running release metadata generation against an already-populated database silently skips existing metadata and produces incomplete or empty migrations. ' +
      'Provision a fresh generation database (recommended) or pass --allow-nonfresh-db to explicitly override.';
    state.ExecutedSteps.push({
      Step: 'fresh-db-check',
      Status: 'failed',
      DurationMs: Date.now() - stepStart,
      Detail: detail,
    });
    throw new Error(detail);
  }

  state.ExecutedSteps.push({
    Step: 'fresh-db-check',
    Status: 'passed',
    DurationMs: Date.now() - stepStart,
    Detail: `${ctx.AppSchema}.${HISTORY_TABLE_NAME} has 0 applied migrations`,
  });
}

function createInitialPipelineState(): LivePipelineState {
  return {
    ExecutedSteps: [],
    Warnings: [],
    Errors: [],
    GeneratedSqlFiles: [],
    GeneratedPgFiles: [],
    PgRollback: { CreatedFiles: [], OverwrittenFiles: new Map<string, Buffer>() },
    ActivePgSnapshot: null,
    Verification: null,
    PgConverted: false,
    CodeGenDriftChecked: false,
    CodeGenDriftFiles: [],
    HoldbackSession: null,
    RestoredFiles: [],
    SupersededFiles: [],
    HoldbackBackupDir: null,
    HoldbackJournalPath: null,
    RestoreFailed: false,
    RequiresAction: false,
    Succeeded: false,
    Interrupted: false,
    InterruptedSignal: null,
  };
}

function createSignalListeners(
  state: LivePipelineState,
  abortController: AbortController,
  isInjectedRegistry: boolean,
  writeStderr: (message: string) => void,
): Array<[NodeJS.Signals, () => void]> {
  return HANDLED_SIGNALS.map((signal) => {
    const listener = (): void => {
      state.Interrupted = true;
      state.InterruptedSignal = signal;
      abortController.abort();
      rollbackGeneratedOutputs(state);
      if (state.HoldbackSession) {
        const res = RestoreHeldBackFilesSync(state.HoldbackSession);
        state.RestoredFiles.push(...res.Restored);
        state.Errors.push(...res.Errors);
        if (res.Errors.length === 0) {
          CleanupHoldbackTempDirSync(state.HoldbackSession);
        } else {
          state.RestoreFailed = true;
          state.RequiresAction = true;
          state.HoldbackBackupDir = state.HoldbackSession.TempDir;
          state.HoldbackJournalPath = state.HoldbackSession.JournalPath;
          writeStderr(
            `[mj release] ERROR: Restore failed during ${signal}; backups preserved at ${state.HoldbackSession.TempDir} ` +
              `(journal: ${state.HoldbackSession.JournalPath}): ${res.Errors.join('; ')}\n`,
          );
        }
      }
      if (!isInjectedRegistry) {
        process.kill(process.pid, signal);
      }
    };
    return [signal, listener];
  });
}

function assertNotInterrupted(state: LivePipelineState): void {
  if (state.Interrupted) {
    throw new Error(`Pipeline interrupted by ${state.InterruptedSignal ?? 'signal'}`);
  }
}

function beginHoldbackIfNeeded(
  ctx: ResolvedMigrationContext,
  state: LivePipelineState,
  writeStderr: (message: string) => void,
): void {
  if (!ctx.HoldbackEnabled || ctx.HeldBackFiles.length === 0) {
    return;
  }
  const stepStart = Date.now();
  state.HoldbackSession = CreateHoldbackSession(ctx.RepoDir, ctx.HeldBackFiles, writeStderr);
  state.ExecutedSteps.push({
    Step: 'holdback-unreleased',
    Status: 'passed',
    DurationMs: Date.now() - stepStart,
    Detail: `Held back ${state.HoldbackSession.Entries.length} file(s) (journal: ${state.HoldbackSession.JournalPath})`,
  });
}

function writeConsolidatedMigrationsIfAny(
  ctx: ResolvedMigrationContext,
  capturedSqlChunks: readonly string[],
  state: LivePipelineState,
): void {
  const stepStart = Date.now();
  if (capturedSqlChunks.length === 0) {
    if (ctx.HeldBackFiles.length > 0 && !ctx.AllowNonFreshDb) {
      const detail =
        `Held back ${ctx.HeldBackFiles.length} unreleased Metadata_Sync file(s), but mj sync push emitted no SQL changes. ` +
        'Failing closed because the target database likely already contains those metadata records (non-fresh DB). ' +
        'Restoring held-back files; provision a fresh DB or pass --allow-nonfresh-db to override.';
      state.ExecutedSteps.push({
        Step: 'rewrite-and-verify-sql',
        Status: 'failed',
        DurationMs: Date.now() - stepStart,
        Detail: detail,
      });
      throw new Error(detail);
    }
    state.Warnings.push('No metadata SQL changes were emitted by mj sync push; no new migration file was written.');
    state.ExecutedSteps.push({
      Step: 'rewrite-and-verify-sql',
      Status: 'skipped',
      DurationMs: Date.now() - stepStart,
      Detail: 'No SQL changes emitted',
    });
    return;
  }
  state.Verification = consolidateRewriteAndWriteSql(ctx, capturedSqlChunks, state.GeneratedSqlFiles);
  state.ExecutedSteps.push({
    Step: 'rewrite-and-verify-sql',
    Status: 'passed',
    DurationMs: Date.now() - stepStart,
    Detail: `Wrote ${state.GeneratedSqlFiles.length} file(s)`,
  });
}

async function runPgConversionsWithRollbackTracking(
  ctx: ResolvedMigrationContext,
  repoChildEnv: NodeJS.ProcessEnv | undefined,
  runMj: MjCliCommandRunner,
  state: LivePipelineState,
  signal: AbortSignal,
): Promise<void> {
  const pgAbsDir = path.resolve(ctx.RepoDir, ctx.PgMigrationsDir);
  const beforeSnapshot = snapshotDirectoryFilesRecursive(pgAbsDir);
  // L-R3-6: Expose active snapshot to signal handler so interruption mid-conversion rolls back PG files too!
  state.ActivePgSnapshot = { PgDir: pgAbsDir, Before: beforeSnapshot };
  const baseEnv = repoChildEnv ?? process.env;
  const childEnv = ctx.PgEnvFile ? { ...baseEnv, ...parseEnvFile(ctx.PgEnvFile) } : repoChildEnv;

  try {
    for (const absFile of state.GeneratedSqlFiles) {
      const fileName = path.basename(absFile);
      await runRequiredStep('pg-convert', buildPgConvertArgs(ctx, fileName), ctx.RepoDir, runMj, state.ExecutedSteps, {
        Env: childEnv,
        Signal: signal,
      });
    }
    state.PgConverted = true;
  } finally {
    capturePgSnapshotDiffIntoRollback(pgAbsDir, beforeSnapshot, state);
    state.ActivePgSnapshot = null;
  }
}

function capturePgSnapshotDiffIntoRollback(
  pgAbsDir: string,
  beforeSnapshot: Map<string, Buffer>,
  state: LivePipelineState,
): void {
  const afterSnapshot = snapshotDirectoryFilesRecursive(pgAbsDir);
  for (const [filePath, afterBytes] of afterSnapshot.entries()) {
    const beforeBytes = beforeSnapshot.get(filePath);
    if (!beforeBytes) {
      if (!state.PgRollback.CreatedFiles.includes(filePath)) {
        state.PgRollback.CreatedFiles.push(filePath);
      }
      if (!state.GeneratedPgFiles.includes(filePath)) {
        state.GeneratedPgFiles.push(filePath);
      }
    } else if (!beforeBytes.equals(afterBytes)) {
      if (!state.PgRollback.OverwrittenFiles.has(filePath)) {
        state.PgRollback.OverwrittenFiles.set(filePath, beforeBytes);
      }
      if (!state.GeneratedPgFiles.includes(filePath)) {
        state.GeneratedPgFiles.push(filePath);
      }
    }
  }
}

async function verifyZeroCodeGenDrift(
  ctx: ResolvedMigrationContext,
  repoChildEnv: NodeJS.ProcessEnv | undefined,
  runMj: MjCliCommandRunner,
  git: ReleaseGitInspector,
  state: LivePipelineState,
  signal: AbortSignal,
): Promise<void> {
  state.CodeGenDriftChecked = true;
  const before = git.GetWorkingTreeSnapshot(ctx.RepoDir);
  if (before === null) {
    throw new Error('CodeGen drift check failed closed: unable to read git working-tree snapshot (not a git repository or git failed).');
  }
  await runRequiredStep('codegen-drift-check', ['codegen'], ctx.RepoDir, runMj, state.ExecutedSteps, {
    Env: repoChildEnv,
    Signal: signal,
  });
  const after = git.GetWorkingTreeSnapshot(ctx.RepoDir);
  if (after === null) {
    throw new Error('CodeGen drift check failed closed: unable to read post-codegen git working-tree snapshot.');
  }
  const drifted = diffWorkingTreeSnapshots(before, after);
  state.CodeGenDriftFiles = drifted;
  if (drifted.length > 0) {
    throw new Error(`CodeGen drift detected in ${drifted.length} file(s): ${drifted.join(', ')}`);
  }
}

function finalizeHoldback(
  ctx: ResolvedMigrationContext,
  state: LivePipelineState,
  writeStderr: (message: string) => void,
): void {
  const session = state.HoldbackSession;
  if (!session) {
    return;
  }
  const keepReplaced = state.Succeeded && !state.Interrupted && state.GeneratedSqlFiles.length > 0 && ctx.ReplaceHeldBack;
  if (keepReplaced) {
    // L-R3-4: Guard journal status update in try/catch so finally never crashes CLI without JSON output
    try {
      MarkHoldbackJournalStatus(session, 'replaced');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      state.Errors.push(`Failed to mark holdback journal "${session.JournalPath}" as replaced: ${msg}`);
      state.RequiresAction = true;
      writeStderr(`[mj release] ERROR: Failed to update holdback journal ${session.JournalPath}: ${msg}\n`);
    }
    state.SupersededFiles = session.Entries.map((e) => e.RelativePath);
    state.HoldbackBackupDir = session.TempDir;
    state.HoldbackJournalPath = session.JournalPath;
    return;
  }

  const restoreOutcome = RestoreHeldBackFilesSync(session);
  state.RestoredFiles.push(...restoreOutcome.Restored);
  state.Errors.push(...restoreOutcome.Errors);

  if (restoreOutcome.Errors.length === 0) {
    CleanupHoldbackTempDirSync(session);
  } else {
    state.RestoreFailed = true;
    state.RequiresAction = true;
    state.HoldbackBackupDir = session.TempDir;
    state.HoldbackJournalPath = session.JournalPath;
    writeStderr(
      `[mj release] ERROR: Failed to restore held-back file(s); backups preserved at ${session.TempDir} ` +
        `(journal: ${session.JournalPath}): ${restoreOutcome.Errors.join('; ')}\n`,
    );
    return;
  }

  if (state.Succeeded && state.GeneratedSqlFiles.length > 0 && state.RestoredFiles.length > 0) {
    state.SupersededFiles = [...new Set(state.RestoredFiles)];
    state.RequiresAction = true;
    const tracked = session.Entries.filter((e) => e.IsTracked).map((e) => e.RelativePath);
    const untracked = session.Entries.filter((e) => !e.IsTracked).map((e) => e.RelativePath);
    const commands: string[] = [];
    if (tracked.length > 0) {
      commands.push(`git rm ${tracked.join(' ')}`);
    }
    if (untracked.length > 0) {
      commands.push(`rm ${untracked.join(' ')}`);
    }
    state.Warnings.push(
      `Restored ${state.SupersededFiles.length} superseded unreleased Metadata_Sync file(s). Remove them explicitly with: ${commands.join(' && ')}`,
    );
  } else if (state.Succeeded && state.GeneratedSqlFiles.length === 0 && state.RestoredFiles.length > 0) {
    state.Warnings.push(
      `Restored ${state.RestoredFiles.length} held-back migration file(s) because no replacement SQL was generated.`,
    );
  }
}

function rollbackGeneratedOutputs(state: LivePipelineState): void {
  if (state.ActivePgSnapshot) {
    capturePgSnapshotDiffIntoRollback(state.ActivePgSnapshot.PgDir, state.ActivePgSnapshot.Before, state);
    state.ActivePgSnapshot = null;
  }
  cleanupPartialFiles([...state.GeneratedSqlFiles, ...state.PgRollback.CreatedFiles]);
  for (const [filePath, originalBytes] of state.PgRollback.OverwrittenFiles.entries()) {
    try {
      mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileSync(filePath, originalBytes);
    } catch {
      // Best-effort restore of overwritten pre-existing PG migration
    }
  }
  state.GeneratedSqlFiles.length = 0;
  state.GeneratedPgFiles.length = 0;
  state.PgRollback.CreatedFiles.length = 0;
  state.PgRollback.OverwrittenFiles.clear();
}

function buildFinalLiveResult(
  ctx: ResolvedMigrationContext,
  plannedSteps: ReleaseMigrationStepPlan[],
  state: LivePipelineState,
  startedAt: number,
): ReleaseMetadataMigrationResult {
  const disposition: HoldbackDisposition = state.RestoreFailed
    ? 'restore-failed'
    : !state.HoldbackSession
      ? 'none'
      : state.HoldbackBackupDir
        ? 'replaced'
        : 'restored';

  return buildBaseResult(ctx, {
    Success: state.Succeeded && !state.Interrupted && !state.RestoreFailed && state.Errors.length === 0,
    DryRun: false,
    RequiresAction: state.RequiresAction,
    HoldbackDisposition: disposition,
    RestoredFiles: [...new Set(state.RestoredFiles)],
    SupersededFiles: state.SupersededFiles,
    HoldbackBackupDir: state.HoldbackBackupDir,
    HoldbackJournalPath: state.HoldbackJournalPath,
    PlannedSteps: plannedSteps,
    ExecutedSteps: state.ExecutedSteps,
    GeneratedSqlFiles: state.GeneratedSqlFiles.map((f) => toPosix(path.relative(ctx.RepoDir, f))),
    GeneratedPgFiles: state.GeneratedPgFiles.map((f) => toPosix(path.relative(ctx.RepoDir, f))),
    SchemaTokenVerification: state.Verification,
    PgConverted: state.PgConverted,
    CodeGenDriftChecked: state.CodeGenDriftChecked,
    CodeGenDriftFiles: state.CodeGenDriftFiles,
    Warnings: state.Warnings,
    Errors: state.Errors,
    DurationMs: Date.now() - startedAt,
  });
}

async function runRequiredStep(
  step: ReleaseMigrationStepOutcome['Step'],
  args: string[],
  cwd: string,
  runMj: MjCliCommandRunner,
  executedSteps: ReleaseMigrationStepOutcome[],
  runContext?: MjCliCommandRunContext,
): Promise<CliCommandExecutionResult> {
  const stepStart = Date.now();
  const res = await runMj(args, cwd, runContext);
  const duration = Date.now() - stepStart;
  if (res.ExitCode !== 0) {
    const detail = (res.Stderr || res.Stdout || `Exited with code ${res.ExitCode}`).trim();
    executedSteps.push({ Step: step, Status: 'failed', DurationMs: duration, Args: args, Detail: detail });
    throw new Error(`Step "${step}" failed (exit ${res.ExitCode}): ${detail}`);
  }
  executedSteps.push({ Step: step, Status: 'passed', DurationMs: duration, Args: args });
  return res;
}

async function runSyncPushDirs(
  ctx: ResolvedMigrationContext,
  pushLogTempDir: string,
  repoChildEnv: NodeJS.ProcessEnv | undefined,
  runMj: MjCliCommandRunner,
  executedSteps: ReleaseMigrationStepOutcome[],
  signal: AbortSignal,
): Promise<string[]> {
  const chunks: string[] = [];
  for (const dir of ctx.Contract.metadataSync.includedDirs) {
    const args = buildSyncPushArgs(ctx, dir, pushLogTempDir);
    const res = await runRequiredStep('sync-push', args, ctx.RepoDir, runMj, executedSteps, {
      Env: repoChildEnv,
      Signal: signal,
    });
    const parsed = parseSyncPushStdout(res.Stdout);

    if (!parsed.Valid) {
      throw new Error(
        `Failed to parse valid mj sync push JSON envelope for "${dir}": ${parsed.Error ?? 'unreadable output'}`,
      );
    }

    if (parsed.SqlLogPath) {
      const absLogPath = path.isAbsolute(parsed.SqlLogPath)
        ? parsed.SqlLogPath
        : path.resolve(ctx.RepoDir, parsed.SqlLogPath);
      if (!existsSync(absLogPath)) {
        throw new Error(`mj sync push reported sqlLogPath "${parsed.SqlLogPath}" but the file does not exist.`);
      }
      const content = readFileSync(absLogPath, 'utf8').trim();
      if (content.length > 0) {
        chunks.push(content);
      } else if (parsed.MutatedCount > 0) {
        throw new Error(`mj sync push mutated ${parsed.MutatedCount} record(s) in "${dir}" but wrote an empty SQL log.`);
      }
    } else if (parsed.MutatedCount > 0) {
      throw new Error(
        `mj sync push mutated ${parsed.MutatedCount} record(s) in "${dir}" but emitted no sqlLogPath — failing closed to prevent shipping a release without its metadata migration.`,
      );
    }
  }
  return chunks;
}

function consolidateRewriteAndWriteSql(
  ctx: ResolvedMigrationContext,
  rawChunks: readonly string[],
  writtenFilesOut: string[],
): SchemaTokenVerificationReport {
  const combined = rawChunks.join('\n\nGO\n\n');
  const rewritten = RewriteOpenAppMigrationSql(combined, ctx.AppSchema, {
    CoreSchema: ctx.CoreSchema,
    IncludeMarker: ctx.IsOpenApp,
    SourceAlreadyPlaceholdered: true,
  });

  const verification = VerifyMigrationSchemaTokens(rewritten, ctx.AppSchema, ctx.CoreSchema);
  if (!verification.Valid) {
    const details = [
      verification.LeakedCoreSchemaRefs.length > 0 ? `core refs: ${verification.LeakedCoreSchemaRefs.join(', ')}` : '',
      verification.LeakedAppSchemaRefs.length > 0 ? `app refs: ${verification.LeakedAppSchemaRefs.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    throw new Error(`Schema-token verification failed — literal schema references leaked into migration SQL (${details})`);
  }

  const parts = SplitMigrationSqlAtGoBatches(rewritten, ctx.Contract.metadataSync.splitMaxLines);
  const migrationsAbsDir = path.resolve(ctx.RepoDir, ctx.MigrationsDir);
  mkdirSync(migrationsAbsDir, { recursive: true });

  const heldBackPathSet = new Set(ctx.HeldBackFiles.map((f) => toPosix(f.RelativePath)));
  const plannedTargets: Array<{ FilePath: string; RelPath: string; Content: string }> = [];

  for (let i = 0; i < parts.length; i++) {
    const partTimestamp = incrementFlywayTimestampMinutes(ctx.Timestamp, i);
    const partSuffix = parts.length > 1 ? `_Part_${i + 1}` : '';
    const fileName = `V${partTimestamp}__v${ctx.VersionLabel}__Metadata_Sync${partSuffix}.sql`;
    const filePath = path.join(migrationsAbsDir, fileName);
    const relPath = toPosix(path.relative(ctx.RepoDir, filePath));

    // L-R3-1: Refuse to emit a file whose name collides with a held-back or pre-existing migration!
    if (heldBackPathSet.has(relPath) || existsSync(filePath)) {
      throw new Error(
        `Generated migration filename "${relPath}" collides with an existing or held-back migration file. ` +
          'Wait 1 minute (or pass a different timestamp) so the generated migration cannot collide with held-back drafts.',
      );
    }
    const eol = parts[i].includes('\r\n') ? '\r\n' : '\n';
    plannedTargets.push({
      FilePath: filePath,
      RelPath: relPath,
      Content: parts[i].endsWith('\n') ? parts[i] : `${parts[i]}${eol}`,
    });
  }

  for (const target of plannedTargets) {
    writeFileSync(target.FilePath, target.Content, 'utf8');
    writtenFilesOut.push(target.FilePath);
  }
  return verification;
}

function buildMigrateArgs(ctx: ResolvedMigrationContext): string[] {
  return ctx.IsOpenApp
    ? ['migrate', '--schema', ctx.AppSchema, '--dir', ctx.MigrationsDir]
    : ['migrate'];
}

function buildSyncPushArgs(ctx: ResolvedMigrationContext, includedDir: string, sqlLogDir: string): string[] {
  const args = [
    'sync',
    'push',
    '--dir',
    includedDir,
    '--ci',
    '--format',
    'json',
    '--log-sql',
    '--sql-log-dir',
    sqlLogDir,
  ];
  if (ctx.IsOpenApp) {
    args.push('--app-schema', ctx.AppSchema);
  }
  // L-R3-5: Only forward --core-schema when explicitly configured (never let a guessed default override child config)
  if (ctx.CoreSchemaExplicit) {
    args.push('--core-schema', ctx.CoreSchema);
  }
  return args;
}

function buildPgConvertArgs(ctx: ResolvedMigrationContext, fileName: string): string[] {
  const args = [
    'migrate',
    'convert',
    '--split',
    '--source-dir',
    ctx.MigrationsDir,
    '--output-dir',
    ctx.PgMigrationsDir,
    '--file',
    fileName,
    '--schema',
    ctx.AppSchema,
    '--core-schema',
    ctx.CoreSchema,
  ];
  if (ctx.BakeCodeGen) {
    args.push('--bake-codegen');
  }
  return args;
}

/**
 * Parses `mj sync push --format json` stdout, tolerating leading banners AND trailing non-JSON log
 * lines while failing closed unless a valid `{ success: true, data: { ... } }` envelope is present.
 */
export function ParseSyncPushStdout(stdout: string): ParsedSyncPushSummary {
  return parseSyncPushStdout(stdout);
}

function parseSyncPushStdout(stdout: string): ParsedSyncPushSummary {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { Valid: false, SqlLogPath: null, MutatedCount: 0, Error: 'Empty stdout from mj sync push' };
  }

  const envelope = extractSyncPushEnvelope(trimmed);
  if (!envelope) {
    return {
      Valid: false,
      SqlLogPath: null,
      MutatedCount: 0,
      Error: 'No valid JSON object with boolean "success" field found in mj sync push stdout',
    };
  }

  if (envelope['success'] !== true) {
    const reportedError =
      typeof envelope['error'] === 'string'
        ? envelope['error']
        : typeof envelope['message'] === 'string'
          ? envelope['message']
          : 'mj sync push reported success: false';
    return { Valid: false, SqlLogPath: null, MutatedCount: 0, Error: reportedError };
  }

  const data = envelope['data'];
  if (!isPlainRecord(data)) {
    return {
      Valid: false,
      SqlLogPath: null,
      MutatedCount: 0,
      Error: 'mj sync push JSON envelope is missing a "data" object',
    };
  }

  const rawPath = data['sqlLogPath'];
  const sqlLogPath = typeof rawPath === 'string' && rawPath.trim().length > 0 ? rawPath.trim() : null;
  const created = typeof data['created'] === 'number' ? data['created'] : 0;
  const updated = typeof data['updated'] === 'number' ? data['updated'] : 0;
  const deleted = typeof data['deleted'] === 'number' ? data['deleted'] : 0;
  return { Valid: true, SqlLogPath: sqlLogPath, MutatedCount: created + updated + deleted };
}

/**
 * Extracts the canonical MJCLI JSON envelope (`{ success: true, data: { ... } }` or `{ success: false, ... }`)
 * in a single linear pass, tolerating leading banners and trailing log lines while ignoring stray
 * log objects that carry `success` without a `data` payload.
 */
function extractSyncPushEnvelope(text: string): Record<string, unknown> | null {
  try {
    const whole: unknown = JSON.parse(text);
    if (isPlainRecord(whole) && typeof whole['success'] === 'boolean') {
      return whole;
    }
  } catch {
    // Fall through to single-pass balanced-object scanner
  }

  let matchedWithData: Record<string, unknown> | null = null;
  let matchedFailure: Record<string, unknown> | null = null;
  let i = 0;
  while (i < text.length) {
    const openIdx = text.indexOf('{', i);
    if (openIdx < 0) {
      break;
    }
    const endIdx = findMatchingJsonBrace(text, openIdx);
    if (endIdx < 0) {
      // Unclosed stray '{' (e.g. banner text); advance past it without quadratic rescanning
      i = openIdx + 1;
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(text.slice(openIdx, endIdx + 1));
      if (isPlainRecord(parsed) && typeof parsed['success'] === 'boolean') {
        if (parsed['success'] === true && isPlainRecord(parsed['data'])) {
          matchedWithData = parsed;
        } else if (parsed['success'] === false) {
          matchedFailure = parsed;
        }
      }
      i = endIdx + 1;
    } catch {
      i = openIdx + 1;
    }
  }
  return matchedWithData ?? matchedFailure;
}

function findMatchingJsonBrace(text: string, openIdx: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function diffWorkingTreeSnapshots(
  before: Record<string, string>,
  after: Record<string, string>,
): string[] {
  const drifted: string[] = [];
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of [...allKeys].sort()) {
    if (before[key] !== after[key]) {
      drifted.push(key);
    }
  }
  return drifted;
}

function snapshotDirectoryFilesRecursive(rootDir: string): Map<string, Buffer> {
  const snapshot = new Map<string, Buffer>();
  if (!existsSync(rootDir)) {
    return snapshot;
  }
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        snapshot.set(fullPath, readFileSync(fullPath));
      }
    }
  }
  return snapshot;
}

function loadRepoDotEnvOverlay(repoDir: string): Record<string, string> {
  const dotEnvPath = path.join(repoDir, '.env');
  if (!existsSync(dotEnvPath)) {
    return {};
  }
  try {
    return parseEnvFile(dotEnvPath);
  } catch {
    return {};
  }
}

/**
 * Builds the child process env for `repoDir`. When `--dir` targets a different directory than
 * `process.cwd()`, overlays `<repoDir>/.env` over `process.env` so DB/schema settings from the
 * parent cwd's `.env` (already loaded by `bin/run.js`) NEVER hijack the target repo's database!
 */
function buildRepoChildEnv(repoDir: string): NodeJS.ProcessEnv | undefined {
  if (path.resolve(repoDir) === path.resolve(process.cwd())) {
    return undefined;
  }
  const overlay = loadRepoDotEnvOverlay(repoDir);
  if (Object.keys(overlay).length === 0) {
    return undefined;
  }
  return { ...process.env, ...overlay };
}

function parseEnvFile(filePath: string): Record<string, string> {
  const env: Record<string, string> = {};
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key.length > 0) {
      env[key] = value;
    }
  }
  return env;
}

/**
 * Reads `coreSchema` from `<repoDir>/mj.config.*` (`.cjs`, `.js`, `.json`, etc.) scoped strictly
 * to `repoDir` via `cosmiconfigSync` (L-R3-5: works even when `--dir` differs from `process.cwd()`).
 */
function readCoreSchemaFromRepoConfig(repoDir: string): string | undefined {
  try {
    const explorer = cosmiconfigSync('mj', {
      stopDir: repoDir,
      searchPlaces: [
        'mj.config.cjs',
        'mj.config.js',
        'mj.config.json',
        '.mjrc.json',
        '.mjrc.cjs',
        '.mjrc.js',
        '.mjrc',
      ],
    });
    const found = explorer.search(repoDir);
    if (found && isPlainRecord(found.config) && typeof found.config['coreSchema'] === 'string') {
      const trimmed = found.config['coreSchema'].trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  } catch {
    // Ignore malformed optional config here; child mj commands perform full config validation
  }
  return undefined;
}

function resolveAndValidateVersionLabel(
  repoDir: string,
  contract: MjReleaseContract,
  explicitLabel: string | undefined,
): string {
  if (explicitLabel !== undefined) {
    const trimmed = explicitLabel.trim();
    if (!VERSION_LABEL_REGEX.test(trimmed)) {
      throw new Error(`Invalid --version-label "${explicitLabel}": must match X.Y.x or X.Y.Z (e.g. "6.3.x").`);
    }
    return trimmed;
  }

  if (contract.metadataSync.versionSource) {
    const declaredPath = path.resolve(repoDir, contract.metadataSync.versionSource);
    const label = extractVersionLabelFromJson(declaredPath);
    if (!label) {
      throw new Error(
        `Configured metadataSync.versionSource "${contract.metadataSync.versionSource}" could not be read or does not contain a valid semver "version" field.`,
      );
    }
    return label;
  }

  const candidatePaths: string[] = [];
  if (contract.repoType === 'core') {
    candidatePaths.push(path.join(repoDir, 'packages', 'MJCore', 'package.json'));
  }
  if (contract.repoType === 'open-app') {
    candidatePaths.push(path.join(repoDir, 'mj-app.json'));
  }
  candidatePaths.push(path.join(repoDir, 'package.json'));

  for (const filePath of candidatePaths) {
    const label = extractVersionLabelFromJson(filePath);
    if (label) {
      return label;
    }
  }
  return '0.0.x';
}

function extractVersionLabelFromJson(filePath: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isPlainRecord(parsed) || typeof parsed['version'] !== 'string') {
      return null;
    }
    const match = /^(\d+)\.(\d+)\./.exec(parsed['version'].trim());
    return match ? `${match[1]}.${match[2]}.x` : null;
  } catch {
    return null;
  }
}

function resolveAndValidateTimestamp(explicitTimestamp: string | undefined, nowFn: () => Date): string {
  if (explicitTimestamp !== undefined) {
    const trimmed = explicitTimestamp.trim();
    if (!FLYWAY_TIMESTAMP_REGEX.test(trimmed)) {
      throw new Error(`Invalid timestamp "${explicitTimestamp}": expected 12-digit UTC YYYYMMDDHHMM.`);
    }
    return trimmed;
  }
  return formatFlywayTimestamp(nowFn());
}

/** Increments a 12-digit UTC Flyway timestamp (`YYYYMMDDHHMM`) by `minutesToAdd` minutes safely across rollovers. */
export function IncrementFlywayTimestampMinutes(baseTimestamp: string, minutesToAdd: number): string {
  return incrementFlywayTimestampMinutes(baseTimestamp, minutesToAdd);
}

function incrementFlywayTimestampMinutes(baseTimestamp: string, minutesToAdd: number): string {
  const match = FLYWAY_TIMESTAMP_REGEX.exec(baseTimestamp);
  if (!match) {
    throw new Error(`Invalid Flyway timestamp "${baseTimestamp}"`);
  }
  const baseDate = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
    ),
  );
  const shifted = new Date(baseDate.getTime() + minutesToAdd * 60_000);
  return formatFlywayTimestamp(shifted);
}

function formatFlywayTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
  ].join('');
}

function cleanupPartialFiles(files: readonly string[]): void {
  for (const filePath of files) {
    try {
      if (existsSync(filePath)) {
        unlinkSync(filePath);
      }
    } catch {
      // Best-effort rollback of newly emitted files on failure
    }
  }
}

function cleanupTempDirQuietly(dirPath: string): void {
  try {
    if (existsSync(dirPath)) {
      rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // Best-effort temp cleanup
  }
}

function deriveDefaultPgDir(migrationsDir: string): string {
  const normalized = toPosix(migrationsDir);
  if (normalized === 'migrations') {
    return 'migrations-pg';
  }
  if (normalized.startsWith('migrations/')) {
    return `migrations-pg/${normalized.slice('migrations/'.length)}`;
  }
  return `${normalized}-pg`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function buildBaseResult(
  ctx: ResolvedMigrationContext,
  overrides: Partial<ReleaseMetadataMigrationResult>,
): ReleaseMetadataMigrationResult {
  return {
    Success: true,
    DryRun: false,
    RequiresAction: false,
    ContractSource: ctx.ContractSource,
    ContractSourceKind: ctx.ContractSourceKind,
    RepoType: ctx.Contract.repoType,
    AppName: ctx.AppName,
    AppSchema: ctx.AppSchema,
    CoreSchema: ctx.CoreSchema,
    IsOpenApp: ctx.IsOpenApp,
    LastReleaseTag: ctx.LastReleaseTag,
    HeldBackFiles: ctx.HeldBackFiles.map((f) => f.RelativePath),
    HoldbackDisposition: 'none',
    RestoredFiles: [],
    SupersededFiles: [],
    HoldbackBackupDir: null,
    HoldbackJournalPath: null,
    PlannedSteps: [],
    ExecutedSteps: [],
    GeneratedSqlFiles: [],
    GeneratedPgFiles: [],
    SchemaTokenVerification: null,
    PgConverted: false,
    PgOutputDir: ctx.PgConvert ? ctx.PgMigrationsDir : null,
    CodeGenDriftChecked: false,
    CodeGenDriftFiles: [],
    Warnings: [],
    Errors: [],
    DurationMs: 0,
    ...overrides,
  };
}

function buildFailureResult(params: {
  DryRun: boolean;
  RequiresAction: boolean;
  ContractSource: string | null;
  ContractSourceKind: 'mj-release.json' | 'mj-app.json' | null;
  AppSchema: string;
  CoreSchema: string;
  HoldbackBackupDir?: string | null;
  HoldbackJournalPath?: string | null;
  Errors: string[];
  DurationMs: number;
}): ReleaseMetadataMigrationResult {
  return {
    Success: false,
    DryRun: params.DryRun,
    RequiresAction: params.RequiresAction,
    ContractSource: params.ContractSource,
    ContractSourceKind: params.ContractSourceKind,
    RepoType: null,
    AppName: null,
    AppSchema: params.AppSchema,
    CoreSchema: params.CoreSchema,
    IsOpenApp: params.AppSchema.toLowerCase() !== params.CoreSchema.toLowerCase(),
    LastReleaseTag: null,
    HeldBackFiles: [],
    HoldbackDisposition: 'none',
    RestoredFiles: [],
    SupersededFiles: [],
    HoldbackBackupDir: params.HoldbackBackupDir ?? null,
    HoldbackJournalPath: params.HoldbackJournalPath ?? null,
    PlannedSteps: [],
    ExecutedSteps: [],
    GeneratedSqlFiles: [],
    GeneratedPgFiles: [],
    SchemaTokenVerification: null,
    PgConverted: false,
    PgOutputDir: null,
    CodeGenDriftChecked: false,
    CodeGenDriftFiles: [],
    Warnings: [],
    Errors: params.Errors,
    DurationMs: params.DurationMs,
  };
}

/**
 * M-R3-1: Runs `mj release check-fresh-db --schema <targetSchema> --json` as a child CLI process
 * with `cwd = params.RepoDir` and `RepoDir/.env` overlay, ensuring the fresh-DB check ALWAYS queries
 * the exact same database configured for `RepoDir` as `mj migrate` and `mj sync push` — never the
 * parent `process.cwd()` database.
 */
async function checkTargetSchemaFreshnessViaChildCli(
  params: { TargetSchema: string; RepoDir: string; Env?: NodeJS.ProcessEnv; Signal?: AbortSignal },
  runMj: MjCliCommandRunner,
): Promise<FreshDatabaseCheckResult> {
  const res = await runMj(
    ['release', 'check-fresh-db', '--schema', params.TargetSchema, '--json'],
    params.RepoDir,
    { Env: params.Env, Signal: params.Signal },
  );
  if (res.ExitCode !== 0) {
    const detail = (res.Stderr || res.Stdout || `Exited with code ${res.ExitCode}`).trim();
    throw new Error(`mj release check-fresh-db failed (exit ${res.ExitCode}): ${detail}`);
  }
  const parsed = extractFreshDbPayload(res.Stdout);
  if (!parsed) {
    throw new Error('Could not parse JSON output from mj release check-fresh-db.');
  }
  return parsed;
}

function extractFreshDbPayload(stdout: string): FreshDatabaseCheckResult | null {
  const text = stdout.trim();
  if (!text) {
    return null;
  }
  const tryConvert = (obj: unknown): FreshDatabaseCheckResult | null => {
    if (!isPlainRecord(obj) || typeof obj['IsFresh'] !== 'boolean' || typeof obj['AppliedCount'] !== 'number') {
      return null;
    }
    const highest = typeof obj['HighestVersion'] === 'string' ? obj['HighestVersion'] : null;
    return {
      IsFresh: obj['IsFresh'],
      AppliedCount: obj['AppliedCount'],
      HighestVersion: highest,
    };
  };

  try {
    const direct = tryConvert(JSON.parse(text));
    if (direct) return direct;
  } catch {
    // Fall through to balanced object scan
  }

  let matched: FreshDatabaseCheckResult | null = null;
  let i = 0;
  while (i < text.length) {
    const openIdx = text.indexOf('{', i);
    if (openIdx < 0) break;
    const endIdx = findMatchingJsonBrace(text, openIdx);
    if (endIdx < 0) {
      i = openIdx + 1;
      continue;
    }
    try {
      const candidate = tryConvert(JSON.parse(text.slice(openIdx, endIdx + 1)));
      if (candidate) matched = candidate;
      i = endIdx + 1;
    } catch {
      i = openIdx + 1;
    }
  }
  return matched;
}

async function defaultRunMjCommand(
  args: string[],
  cwd: string,
  context?: MjCliCommandRunContext,
): Promise<CliCommandExecutionResult> {
  const binPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'bin', 'run.js');
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [binPath, ...args], {
      cwd,
      env: context?.Env ?? process.env,
      signal: context?.Signal,
      maxBuffer: DEFAULT_CLI_MAX_BUFFER_BYTES,
    });
    return { ExitCode: 0, Stdout: stdout, Stderr: stderr };
  } catch (error: unknown) {
    return extractExecFileErrorResult(error);
  }
}

function extractExecFileErrorResult(error: unknown): CliCommandExecutionResult {
  if (!isPlainRecord(error)) {
    return { ExitCode: 1, Stdout: '', Stderr: String(error) };
  }
  const code = typeof error['code'] === 'number' ? error['code'] : 1;
  const stdout = typeof error['stdout'] === 'string' ? error['stdout'] : '';
  const stderr =
    typeof error['stderr'] === 'string'
      ? error['stderr']
      : typeof error['message'] === 'string'
        ? error['message']
        : String(error);
  return { ExitCode: code, Stdout: stdout, Stderr: stderr };
}
