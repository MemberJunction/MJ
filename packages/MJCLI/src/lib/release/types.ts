/**
 * @fileoverview Strongly typed contracts for `mj release metadata-migration`.
 */
import type {
  MjReleaseRepoType,
  ReleaseContractSourceKind,
} from '@memberjunction/open-app-engine';
import type { SchemaTokenVerificationReport } from '@memberjunction/metadata-sync/schema-placeholders';

/** Lifecycle disposition of any unreleased `Metadata_Sync` migrations held aside during generation. */
export type HoldbackDisposition = 'none' | 'dry-run' | 'replaced' | 'restored' | 'recovered' | 'restore-failed';

/** Step identifier within the deterministic release metadata-migration pipeline. */
export type ReleaseMigrationStepName =
  | 'fresh-db-check'
  | 'holdback-unreleased'
  | 'recover-holdback'
  | 'migrate'
  | 'sync-push'
  | 'rewrite-and-verify-sql'
  | 'pg-convert'
  | 'codegen-drift-check';

/** Planned invocation recorded in dry-run and live results. */
export interface ReleaseMigrationStepPlan {
  Step: ReleaseMigrationStepName;
  Description: string;
  Args?: string[];
  TargetDir?: string;
}

/** Observed execution outcome for one pipeline step. */
export interface ReleaseMigrationStepOutcome {
  Step: ReleaseMigrationStepName;
  Status: 'passed' | 'failed' | 'skipped';
  DurationMs: number;
  Args?: string[];
  Detail?: string;
}

/** Result returned by the fresh-database preflight probe before running `mj migrate`. */
export interface FreshDatabaseCheckResult {
  /** True when the target schema's `flyway_schema_history` does not exist or has zero applied migrations. */
  IsFresh: boolean;
  /** Number of applied migrations already present in the target schema's history table. */
  AppliedCount: number;
  /** Highest applied migration version if non-fresh, otherwise null. */
  HighestVersion: string | null;
}

/** Injectable database freshness checker (defaults to Skyway `flyway_schema_history` probe). */
export type TargetSchemaFreshnessChecker = (params: {
  TargetSchema: string;
  RepoDir: string;
  Env?: NodeJS.ProcessEnv;
  Signal?: AbortSignal;
}) => Promise<FreshDatabaseCheckResult>;

/** Options controlling {@link RunReleaseMetadataMigration}. */
export interface ReleaseMetadataMigrationOptions {
  /** Repository root directory containing `mj-release.json` or `mj-app.json` (defaults to `process.cwd()`). */
  RepoDir: string;
  /** Plan and validate without mutating files or executing database commands. */
  DryRun?: boolean;
  /** Recover any unfinished crash/interrupted holdback journals under `.mj-release/holdback/` and exit. */
  RecoverHoldback?: boolean;
  /** Override target SQL schema name from the release contract. */
  AppSchema?: string;
  /** Core MemberJunction schema name (defaults to `MJ_CORE_SCHEMA` env, `mj.config.cjs`, or `'__mj'`). */
  CoreSchema?: string;
  /** Whether to hold back unreleased `*__Metadata_Sync*.sql` files during generation (defaults to `true`). */
  HoldbackUnreleased?: boolean;
  /** Explicit opt-in for an initial release on a brand-new repository that has ZERO git tags yet. */
  InitialRelease?: boolean;
  /**
   * When true, keep held-back files moved into a preserved backup directory on success instead of
   * restoring them into `migrationsDir`. Default `false` (always restores held-back files and prints
   * cleanup guidance so no file is ever removed automatically).
   */
  ReplaceHeldBack?: boolean;
  /** Explicitly bypass the fresh-database `flyway_schema_history` check (not recommended for production releases). */
  AllowNonFreshDb?: boolean;
  /** Skip PostgreSQL migration conversion even when `metadataSync.pgConvert` is true. */
  SkipPg?: boolean;
  /** Optional `.env` file loaded exclusively for PostgreSQL conversion child processes. */
  PgEnvFile?: string;
  /** Opt in to `--bake-codegen` during PG conversion (requires `--pg-env-file` with PostgreSQL DB credentials). */
  BakeCodeGen?: boolean;
  /** Explicitly enable or disable post-seed `mj codegen` drift detection (overrides contract when defined). */
  CheckCodeGenDrift?: boolean;
  /** Optional explicit last release git tag (auto-discovered via `git describe` when omitted). */
  LastReleaseTag?: string;
  /** Optional version label (`X.Y.x` or `X.Y.Z`) embedded in generated migration filenames. */
  VersionLabel?: string;
  /** Optional fixed UTC timestamp (`YYYYMMDDHHMM`, 12 digits) for deterministic filename generation in tests. */
  Timestamp?: string;
}

/** Result returned by an injected CLI command runner. */
export interface CliCommandExecutionResult {
  ExitCode: number;
  Stdout: string;
  Stderr: string;
}

/** Execution context forwarded to {@link MjCliCommandRunner}. */
export interface MjCliCommandRunContext {
  Env?: NodeJS.ProcessEnv;
  Signal?: AbortSignal;
}

/** Injectable command runner executing `mj <args>` (no shell interpolation). */
export type MjCliCommandRunner = (
  args: string[],
  cwd: string,
  context?: MjCliCommandRunContext,
) => Promise<CliCommandExecutionResult>;

/** Injectable git helper for tag discovery, added-file listing, and working-tree content snapshots. */
export interface ReleaseGitInspector {
  FindLastReleaseTag(repoDir: string, tagPattern?: string): string | null;
  ListAllTags(repoDir: string): string[] | null;
  VerifyTagExists(repoDir: string, tag: string): boolean;
  ListAddedFilesSinceTag(repoDir: string, tag: string): string[];
  ListUntrackedFiles(repoDir: string): string[];
  /** Returns `repoRootRelativePath -> porcelainCode + sha256`, or `null` if git is unavailable / non-git dir. */
  GetWorkingTreeSnapshot(repoDir: string): Record<string, string> | null;
}

/** Optional dependency overrides for deterministic unit testing. */
export interface ReleaseMetadataMigrationDependencies {
  RunMjCommand?: MjCliCommandRunner;
  Git?: ReleaseGitInspector;
  CheckTargetSchemaFreshness?: TargetSchemaFreshnessChecker;
  Now?: () => Date;
  RegisterSignalHandler?: (signal: NodeJS.Signals, listener: () => void) => void;
  UnregisterSignalHandler?: (signal: NodeJS.Signals, listener: () => void) => void;
  WriteStderr?: (message: string) => void;
}

/** Machine-readable result emitted by `mj release metadata-migration --json`. */
export interface ReleaseMetadataMigrationResult {
  Success: boolean;
  DryRun: boolean;
  RequiresAction: boolean;
  ContractSource: string | null;
  ContractSourceKind: ReleaseContractSourceKind | null;
  RepoType: MjReleaseRepoType | null;
  AppName: string | null;
  AppSchema: string;
  CoreSchema: string;
  IsOpenApp: boolean;
  LastReleaseTag: string | null;
  HeldBackFiles: string[];
  HoldbackDisposition: HoldbackDisposition;
  RestoredFiles: string[];
  SupersededFiles: string[];
  HoldbackBackupDir: string | null;
  HoldbackJournalPath: string | null;
  PlannedSteps: ReleaseMigrationStepPlan[];
  ExecutedSteps: ReleaseMigrationStepOutcome[];
  GeneratedSqlFiles: string[];
  GeneratedPgFiles: string[];
  SchemaTokenVerification: SchemaTokenVerificationReport | null;
  PgConverted: boolean;
  PgOutputDir: string | null;
  CodeGenDriftChecked: boolean;
  CodeGenDriftFiles: string[];
  Warnings: string[];
  Errors: string[];
  DurationMs: number;
}
