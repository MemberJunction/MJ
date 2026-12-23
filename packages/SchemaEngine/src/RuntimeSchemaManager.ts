/**
 * RuntimeSchemaManager — Pipeline orchestrator for runtime schema changes.
 *
 * Chains: validate input → SchemaEngine.generateDDL() → write migration file →
 *         run migration → run CodeGen → restart MJAPI via PM2.
 *
 * Gated by ALLOW_RUNTIME_SCHEMA_UPDATE=1 environment variable.
 * Hard-blocks CREATE/ALTER/DROP in __mj schema.
 * In-memory concurrency mutex (one operation at a time).
 */
import { BaseSingleton } from '@memberjunction/global';
import {
  LogError,
  Metadata,
  RunView,
  type DatabaseProviderBase,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJRSUPendingWorkEntity } from '@memberjunction/core-entities';
import { Octokit } from '@octokit/rest';
import { MintInstallationToken, ReadGitHubAppCredentials } from './GitHubAppAuth.js';
import { RSUMetrics } from './RSUMetrics.js';
import { GetDialect } from './DDLGenerator.js';
import type { DatabasePlatform } from './interfaces.js';
import * as nodePath from 'node:path';
import { appendFileSync } from 'node:fs';
import * as childProcess from 'node:child_process';
import * as nodeOS from 'node:os';

/** Options accepted by the promisified `exec` wrapper in {@link RuntimeSchemaManager.getExecAsync}. */
interface ExecOptions {
  timeout?: number;
  maxBuffer?: number;
  /** Full environment for the child. Omit to inherit this process's. */
  env?: NodeJS.ProcessEnv;
}

/** Signal string used to detect lock-held condition in database messages. */
const RSU_LOCK_HELD_SIGNAL = 'RSU_LOCK_HELD';

// ─── Child-process heap containment ──────────────────────────────
//
// CodeGen and the TypeScript compile run as SEPARATE node processes while THIS process is
// still resident holding its own V8 heap. `NODE_OPTIONS` is an environment variable, so a
// child inherits it -- including `--max-old-space-size`. A deployer who sizes the API's
// ceiling to leave room for exactly this child then watches the child be handed the API's
// ceiling as well, and nothing enforces the sum.
//
// Observed 2026-09-14 on a 2 vCPU / 4 GB workspace compiling 364 new entities: the API was
// started with `--max-old-space-size=1964` (the deployer's arithmetic, reserving 1024 MB for
// the OS and this very child), the compile inherited the same 1964, and 1964 + 1964 > 3830.
// The kernel arbitrated by killing the largest RSS -- the API -- mid-step, taking the
// pipeline with it. No V8 abort, no JS error, nothing in any log but `dmesg`.

/** Share of currently-free memory a build child may claim as V8 old space. */
const CHILD_HEAP_FREE_FRACTION = 0.6;
/**
 * Floor for a derived child ceiling. Going below this buys nothing: a child that cannot
 * compile aborts either way, and an explicit small ceiling at least aborts DIAGNOSABLY,
 * with V8 naming itself, instead of inheriting a large one and being killed by the kernel.
 */
const MIN_CHILD_HEAP_MB = 512;
/** Cap for a derived child ceiling. A build does not need more, and the API still has to live. */
const MAX_CHILD_HEAP_MB = 4096;

// ─── Typed RSU Configuration ─────────────────────────────────────────

/** File name RSU uses for additionalSchemaInfo when neither the env nor the server sets a path. */
export const DEFAULT_ADDITIONAL_SCHEMA_INFO_FILE = 'additionalSchemaInfo.json';

/**
 * Resolves the absolute additionalSchemaInfo path RSU writes, stages and hands to CodeGen (#5858).
 *
 * Order matches CodeGen's `ResolveAdditionalSchemaInfoPath`: the `RSU_ADDITIONAL_SCHEMA_INFO_PATH`
 * env override, then the path the server injected from mj.config (already absolute — resolved
 * against the config file's directory), then {@link DEFAULT_ADDITIONAL_SCHEMA_INFO_FILE}.
 * Relative values resolve against `workDir`; absolute values are kept as-is.
 */
export function ResolveRSUAdditionalSchemaInfoPath(workDir: string, injectedPath?: string | null, envOverride?: string): string {
  const chosen = envOverride?.trim() || injectedPath?.trim() || DEFAULT_ADDITIONAL_SCHEMA_INFO_FILE;
  return nodePath.resolve(workDir, chosen);
}

/**
 * Returns the affected tables (`schema.table`) that have no entity in `entities`. Matching is
 * case-insensitive; a name without a schema matches on table name alone.
 */
export function FindTablesWithoutEntities(
  affectedTables: string[],
  entities: ReadonlyArray<{ SchemaName: string; BaseTable: string }>,
): string[] {
  const known = new Set(entities.map((e) => `${e.SchemaName}.${e.BaseTable}`.toLowerCase()));
  const knownTables = new Set(entities.map((e) => e.BaseTable.toLowerCase()));
  return [...new Set(affectedTables)].filter((t) => {
    const key = t.toLowerCase();
    return key.includes('.') ? !known.has(key) : !knownTables.has(key);
  });
}

/**
 * How long a batch waits behind the active pipeline. The active pipeline may use 10 minutes for CodeGen,
 * 5 for the compile and 2 for the restart check by default; the rest leaves room for its migrations and git.
 */
const DEFAULT_PIPELINE_WAIT_TIMEOUT_MS = 1_200_000;

/** Centralized, typed access to all RSU environment variables with defaults. */
class RSUConfig {
  get MigrationsPath(): string {
    return process.env.RSU_MIGRATIONS_PATH || 'migrations/rsu';
  }
  /** The `RSU_ADDITIONAL_SCHEMA_INFO_PATH` override, or undefined when unset. */
  get AdditionalSchemaInfoPathOverride(): string | undefined {
    return process.env.RSU_ADDITIONAL_SCHEMA_INFO_PATH?.trim() || undefined;
  }
  get DefaultSchema(): string {
    return process.env.RSU_DEFAULT_SCHEMA || '__mj';
  }
  get WorkDir(): string {
    return process.env.RSU_WORK_DIR || process.cwd();
  }
  /** Directory where CodeGen runs (needs node_modules). Defaults to WorkDir. */
  get CodeGenDir(): string {
    return process.env.RSU_CODEGEN_DIR || this.WorkDir;
  }
  get CodeGenTimeoutMs(): number {
    return parseInt(process.env.RSU_CODEGEN_TIMEOUT_MS || '600000', 10);
  }
  get CodeGenCommand(): string | undefined {
    return process.env.RSU_CODEGEN_COMMAND;
  }
  get CompileTimeoutMs(): number {
    return parseInt(process.env.RSU_COMPILE_TIMEOUT_MS || '300000', 10);
  }
  /** `RSU_PIPELINE_WAIT_TIMEOUT_MS`: how long a batch waits for the active pipeline. Default 20 minutes. */
  get PipelineWaitTimeoutMs(): number {
    const parsed = parseInt(process.env.RSU_PIPELINE_WAIT_TIMEOUT_MS || '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_PIPELINE_WAIT_TIMEOUT_MS;
  }
  get CompileCommand(): string | undefined {
    return process.env.RSU_COMPILE_COMMAND;
  }
  /**
   * How many packages the compile builds at once. ONE by default, deliberately.
   *
   * `turbo build` with no `--concurrency` fans out one `tsc` per filtered package — three of them on
   * a 2 vCPU / 4 GB instance that is also serving the API, beside a heap that has just finished
   * CodeGen. On the sandbox that took the whole workspace off the air for the duration of the compile
   * (MJ-RUN-33). A slower compile that leaves the API answering beats a faster one that does not.
   */
  get CompileConcurrency(): string {
    return process.env.RSU_COMPILE_CONCURRENCY || '1';
  }
  /** How often the compile reports that it is still alive. */
  get CompileHeartbeatMs(): number {
    return parseInt(process.env.RSU_COMPILE_HEARTBEAT_MS || '30000', 10);
  }
  /**
   * Grace between SIGTERM and SIGKILL when a command has to be killed for exceeding its timeout.
   * Small on purpose: the command is already over budget, and the point of the kill is that the box
   * gets its CPU back.
   */
  get CommandKillGraceMs(): number {
    return parseInt(process.env.RSU_COMMAND_KILL_GRACE_MS || '5000', 10);
  }
  get CompilePackages(): string | undefined {
    return process.env.RSU_COMPILE_PACKAGES;
  }
  /**
   * V8 old-space ceiling, in MB, for the CodeGen and compile CHILD processes.
   *
   * Unset means "derive one from the memory actually free when the step runs", which is almost
   * always the right answer -- see {@link RuntimeSchemaManager.resolveChildHeapMB}. Set it only
   * to pin a number a particular host is known to need.
   */
  get CompileHeapMB(): number | undefined {
    const raw = process.env.RSU_COMPILE_HEAP_MB;
    if (!raw) return undefined;
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  get RestartCommand(): string | undefined {
    return process.env.RSU_RESTART_COMMAND;
  }
  get PM2ProcessName(): string {
    return process.env.RSU_PM2_PROCESS_NAME || 'mjapi';
  }
  get GitTargetBranch(): string {
    return process.env.RSU_GIT_TARGET_BRANCH || 'next';
  }
  get GitRemote(): string {
    return process.env.RSU_GIT_REMOTE || 'origin';
  }
  get GitUserName(): string | undefined {
    return process.env.RSU_GIT_USER_NAME;
  }
  get GitUserEmail(): string | undefined {
    return process.env.RSU_GIT_USER_EMAIL;
  }
  /** GitHub repo in "owner/repo" format for Octokit-only mode (no local .git). */
  get GitHubRepo(): string | undefined {
    return process.env.RSU_GITHUB_REPO;
  }
  get IsDBLockEnabled(): boolean {
    return process.env.RSU_DB_LOCK_ENABLED === '1';
  }
  get IsAuditLogEnabled(): boolean {
    return process.env.RSU_AUDIT_LOG_ENABLED !== '0';
  }
  get ProtectedSchemas(): string[] {
    const envSchemas = process.env.RSU_PROTECTED_SCHEMAS;
    return envSchemas ? envSchemas.split(',').map((s) => s.trim()) : [];
  }
}

const rsuConfig = new RSUConfig();

/** Message of a pipeline refused because ALLOW_RUNTIME_SCHEMA_UPDATE is not set. */
const RSU_DISABLED_MESSAGE = 'Runtime Schema Update is disabled. Set ALLOW_RUNTIME_SCHEMA_UPDATE=1 to enable.';

/** One RunPipelineBatch call waiting for the active pipeline to finish. */
interface PipelineWaiter {
  Start: () => void;
  Refuse: (error: RSUError) => void;
}

// ─── Pipeline Input/Output Types ─────────────────────────────────────

/**
 * Input to the RSU pipeline.
 */
export interface RSUPipelineInput {
  /** The migration SQL to execute (from SchemaEngine or any other source). */
  MigrationSQL: string;

  /** Descriptive name for this schema change. */
  Description: string;

  /** Tables being created or modified (used in branch naming and logging). */
  AffectedTables: string[];

  /** Optional: additionalSchemaInfo JSON content for soft FKs. */
  AdditionalSchemaInfo?: string;

  /**
   * When true, this input's AdditionalSchemaInfo payload represents the FULL current resolution
   * for each schema it contains (e.g. a schema-evolution refresh that re-resolved the whole
   * connector). The writer then REPLACES each contained schema's table list wholesale — pruning
   * entries for tables that vanished from the resolution (rsuplan: "adds new ones, removes old
   * ones that no longer exist"). Leave false/unset for subset builds (ApplyAll of selected
   * objects), where pruning would wrongly delete other tables' soft constraints.
   */
  AdditionalSchemaInfoAuthoritative?: boolean;

  /** Optional: metadata JSON files for mj-sync. */
  MetadataFiles?: Array<{ Path: string; Content: string }>;

  /** If true, skip the git commit/push step (Phase 2). */
  SkipGitCommit?: boolean;

  /** If true, skip MJAPI restart (useful for batching multiple changes). */
  SkipRestart?: boolean;

  /**
   * Optional files to write to disk before restart. RSU does not read or
   * interpret these — it simply persists them so they survive the process
   * restart. The caller is responsible for reading them on the other side.
   */
  PostRestartFiles?: Array<{ Path: string; Content: string }>;

  /**
   * Post-restart work to register durably in the database (`MJ: RSU Pending Works`).
   * Rows are inserted ONLY for migrations that succeeded, before the restart, and are
   * marked Completed only after the post-restart consumer finishes them successfully —
   * so a crash mid-consumption leaves the row visible and re-processable rather than
   * silently lost (which is what the old delete-on-read `.rsu_pending` files did).
   */
  PendingWork?: RSUPendingWork[];

  /**
   * User context used for the durable PendingWork writes. Required when PendingWork is set.
   */
  ContextUser?: UserInfo;

  /**
   * The connection this schema change belongs to.
   *
   * This is the run's IDENTITY, not a label: an RSU run artifact is only readable over the API by
   * callers authorized for the connections it touched, and without this the pipeline has no way to
   * tell an observer whose run it is (see {@link RSUObserverEvent} `run.start`). A run with no
   * connection identity at all stays unreadable through the per-connection endpoints — which is
   * exactly what used to happen to EVERY RSU run.
   *
   * Optional because a caller with no post-restart work may omit it; when it is absent the
   * identity falls back to {@link PendingWork}'s `CompanyIntegrationID`, which every production
   * caller supplies today. See {@link RuntimeSchemaManager.CollectCompanyIntegrationIDs}.
   */
  CompanyIntegrationID?: string;
}

/**
 * Result of a single pipeline step.
 */
export interface RSUPipelineStep {
  Name: string;
  Status: 'success' | 'failed' | 'skipped';
  DurationMs: number;
  Message: string;
  /**
   * U11 — 1-based position of this step in the pipeline's expected sequence, enabling a
   * DETERMINATE progress stepper (index of total) instead of an indeterminate spinner.
   * Optional/additive — absent on steps recorded before the counter engaged.
   */
  StepIndex?: number;
  /** U11 — expected total steps for this pipeline run (see {@link StepIndex}). */
  StepTotal?: number;
}

/**
 * A lifecycle notification from the RSU pipeline, delivered to an out-of-band
 * {@link RSUPipelineObserver}.
 *
 * Why an observer instead of emitting progress directly: an RSU run's steps (CodeGen, compile,
 * restart) take minutes, and until now the only live signal was `GetStatus()` polling — a caller had
 * no durable record of what a run did, and a restart mid-run left nothing to read. The durable
 * artifact stream that solves that lives in `@memberjunction/integration-progress-artifacts`, which
 * is a LAYER ABOVE this package. So SchemaEngine publishes plain lifecycle events and lets the
 * server wire them to the emitter, keeping the dependency direction intact.
 */
export type RSUObserverEvent =
  | {
      /**
       * A batch is waiting for the active pipeline. It describes the WAITING batch, not the run whose
       * steps are being published. The batch emits `run.start` when it starts, and nothing more when
       * its caller is refused with an {@link RSUError}.
       */
      Kind: 'run.queued';
      ItemCount: number;
      Descriptions: string[];
      AffectedTables: string[];
      CompanyIntegrationIDs: string[];
      /** Batches waiting now, this one included. */
      QueuedBatches: number;
    }
  | {
      Kind: 'run.start';
      /** Number of migrations in this batch. */
      ItemCount: number;
      /** One description per input, in input order. */
      Descriptions: string[];
      /** Union of every input's AffectedTables, de-duplicated. */
      AffectedTables: string[];
      /** Expected total steps for the run — the denominator of a determinate progress bar. */
      StepTotal: number;
      /**
       * Every connection this batch touches, de-duplicated, in input order.
       *
       * Carries the run's IDENTITY to the observer. Without it a run artifact has no connection on
       * it, the per-connection authorization check has nothing to test, and the run is unreadable
       * over the API — which is what happened to every RSU run before this field existed. May hold
       * more than one id: a batch legitimately spans connections. May be EMPTY, for a caller that
       * supplied neither `CompanyIntegrationID` nor `PendingWork`; such a run stays unreadable
       * through the per-connection endpoints, which is the conservative outcome.
       */
      CompanyIntegrationIDs: string[];
    }
  | { Kind: 'step.start'; Name: string; StepIndex?: number; StepTotal?: number }
  | {
      Kind: 'step.end';
      Name: string;
      Status: RSUPipelineStep['Status'];
      DurationMs: number;
      Message: string;
      StepIndex?: number;
      StepTotal?: number;
    }
  | {
      /**
       * The process is about to be killed by its own pipeline.
       *
       * Emitted immediately BEFORE the `RestartMJAPI` step, because `RestartMJAPI` never produces a
       * `step.end`: pm2 kills this process inside it, so `runStep`'s completion path — and the
       * `run.end` after it — are unreachable. Without this event the stream simply stops at
       * `step.start RestartMJAPI` and the run is flagged in-flight forever.
       *
       * This is the ONE event the pipeline AWAITS (see {@link RSUPipelineObserver}), because an
       * observer that writes it asynchronously would be racing the kill signal.
       */
      Kind: 'restart.pending';
      /** Steps that will run in the NEXT process, in order. */
      RemainingSteps: string[];
      /** 1-based position of `RestartMJAPI` in the executed sequence, for the determinate stepper. */
      StepIndex?: number;
      /** Expected total steps for the run, INCLUDING the post-restart ones. */
      StepTotal?: number;
      /** Connections whose post-restart work is queued. Same set as `run.start`, restated so a
       *  post-restart consumer can correlate from the checkpoint alone. */
      CompanyIntegrationIDs: string[];
      /** Durable pending-work row IDs registered for this run, for the same correlation. */
      PendingWorkIDs: string[];
      /** Migrations attempted in this batch. */
      TotalCount: number;
      /** Migrations that succeeded and therefore have post-restart work queued. */
      SuccessCount: number;
    }
  | {
      Kind: 'run.end';
      Success: boolean;
      SuccessCount: number;
      FailureCount: number;
      TotalCount: number;
      /** Present when the run failed — the first failing step's message. */
      ErrorMessage?: string;
      /** Present when the run failed — the name of the step that failed. */
      ErrorStep?: string;
    };

/**
 * Receives {@link RSUObserverEvent}s for every RSU pipeline run in this process.
 *
 * Fire-and-forget by contract: the pipeline never fails because an observer threw. A throw is
 * logged and swallowed — progress reporting must not be able to break a schema migration.
 *
 * An observer MAY return a promise. It is ignored for every event except `restart.pending`, which
 * the pipeline awaits (bounded — see {@link RuntimeSchemaManager.OBSERVER_DURABLE_TIMEOUT_MS})
 * because the process is about to be killed and an unflushed write would simply be lost.
 */
export type RSUPipelineObserver = (event: RSUObserverEvent) => void | Promise<void>;

/**
 * Result of a full RSU pipeline run.
 */
export interface RSUPipelineResult {
  Success: boolean;
  BranchName?: string;
  MigrationFilePath?: string;
  EntitiesProcessed?: number;
  APIRestarted: boolean;
  GitCommitSuccess: boolean;
  Steps: RSUPipelineStep[];
  ErrorMessage?: string;
  ErrorStep?: string;
  /**
   * IDs of the `MJ: RSU Pending Works` rows registered for this input (one per
   * RSUPipelineInput.PendingWork entry). Callers that consume the work inline
   * (SkipRestart) must mark these Completed via {@link RuntimeSchemaManager.CompletePendingWork}.
   */
  PendingWorkIDs?: string[];
}

/**
 * Batch result wrapping per-item results with summary counts.
 */
export interface RSUPipelineBatchResult {
  /** Per-item results in the same order as the inputs. */
  Results: RSUPipelineResult[];
  /** Number of migrations that succeeded. */
  SuccessCount: number;
  /** Number of migrations that failed. */
  FailureCount: number;
  /** Total number of inputs in the batch. */
  TotalCount: number;
}

/** Per-item result from the migration execution phase. */
interface MigrationItemResult {
  Input: RSUPipelineInput;
  FilePath?: string;
  Success: boolean;
  Error?: string;
  Steps: RSUPipelineStep[];
}

/** Aggregate result from the post-migration pipeline (CodeGen, compile, restart, git). */
interface PostMigrationResult {
  ApiRestarted: boolean;
  GitCommitSuccess: boolean;
  BranchName?: string;
  /**
   * Whether the run-wide CodeGen step succeeded. Undefined when CodeGen was
   * skipped (no successful migration). When FALSE the migrations executed but
   * CodeGen did NOT — so the affected entities may have no stored procedures
   * (e.g. CODEGEN_DB creds that don't match the target DB platform, or a build
   * that isn't present), and a sync would silently skip them with
   * SchemaNotGenerated. A connector must NOT report success when its CodeGen
   * failed, so this flows into each per-caller result's Success.
   */
  CodeGenSucceeded?: boolean;
  /** Durable `MJ: RSU Pending Works` row IDs registered per input (successful migrations only). */
  PendingWorkIDs?: Map<RSUPipelineInput, string[]>;
  /**
   * Pending-work rows that could NOT be registered, per input. Non-empty means the
   * migration applied but its post-restart work was never persisted, so the restart
   * discards it — the caller's result is failed rather than silently successful.
   */
  PendingWorkErrors?: Map<RSUPipelineInput, string[]>;
  /** The RunCodeGen failure message, surfaced when CodeGenSucceeded is false. */
  CodeGenError?: string;
  /**
   * Whether the run-wide TypeScript compile succeeded. Undefined when the compile was skipped (no
   * successful migration, or CodeGen already failed). When FALSE the migrations executed and the
   * entities were generated, but the code on disk was never compiled — so the pipeline STOPS: it does
   * not commit the migration, and above all it does not restart the API onto an uncompiled tree.
   */
  CompileSucceeded?: boolean;
  /** The CompileTypeScript failure message, surfaced when CompileSucceeded is false. */
  CompileError?: string;
}

/**
 * The payload contract for durable post-restart work. Serialized into
 * `MJ: RSU Pending Works`.PayloadJSON by {@link RuntimeSchemaManager.WritePendingWork}
 * and read back by the post-restart consumer via {@link RuntimeSchemaManager.ReadPendingWork}.
 */
/**
 * How many times one pending-work item may be attempted before it is failed terminally. Three is
 * enough to survive a restart landing mid-consumption plus one genuinely transient error, and few
 * enough that a broken item surfaces the same day rather than retrying quietly forever.
 */
export const MAX_RSU_PENDING_ATTEMPTS = 3;

export interface RSUPendingWork {
  /**
   * What the post-restart consumer should do with this row.
   *
   * Absent means `'apply-objects'` — every row written before this field existed is that, and
   * the consumer must keep treating it that way.
   *
   * `'promote-columns'` carries {@link RSUPendingWork.PromotedColumns} instead of relying on a
   * fresh introspection: promotion has already decided which source keys become which columns,
   * including any collision suffix, and re-deriving those names after the restart could produce
   * different ones.
   */
  WorkType?: 'apply-objects' | 'promote-columns';

  /**
   * How many times a consumer has already tried and failed to finish this work.
   *
   * Absent means zero — every row written before this field existed has not been retried. The
   * consumer increments it when it re-queues work that failed for a reason a later attempt could
   * plausibly survive (a restart mid-consumption, a transient provider error), and gives up once
   * {@link MAX_RSU_PENDING_ATTEMPTS} is reached so a genuinely broken item cannot retry forever.
   */
  Attempts?: number;

  /**
   * `promote-columns` only: what to finish once the restart has loaded the regenerated entity
   * classes — the IntegrationObjectField rows, the field maps, and the overflow→column spread.
   *
   * The destination names are carried rather than recomputed because `uniqueColumnName` may have
   * suffixed one (`_2`) to avoid a collision; deriving it again post-restart would not know that.
   */
  PromotedColumns?: Array<{
    /** MJ entity the columns were added to. */
    EntityName: string;
    /** The connection's entity map — field maps hang off this. */
    EntityMapID: string;
    /** The connector's name for the object, for resolving its IntegrationObject. */
    ExternalObjectName: string;
    /** Owning integration, for the same resolution. */
    IntegrationID: string;
    Columns: Array<{
      /** Key as it appears in the overflow JSON. */
      SourceKey: string;
      /** Column actually created — possibly collision-suffixed. */
      ColumnName: string;
      /** Inferred schema type, for the IntegrationObjectField row. */
      SchemaFieldType: string;
      /** Inferred length; null for an unbounded type. */
      MaxLength: number | null;
      /** Share of sampled records carrying the key, recorded on the IntegrationObjectField row. */
      Coverage: number;
    }>;
  }>;

  CompanyIntegrationID: string;
  SourceObjectNames: string[];
  /** Per-object field selections. Key = source object name, value = field names (null = all fields). */
  SourceObjectFields?: Record<string, string[] | null>;
  SchemaName: string;
  CreatedAt: string;
  CronExpression?: string;
  ScheduleTimezone?: string;
  StartSync?: boolean;
  FullSync?: boolean;
  SyncScope?: 'created' | 'all';
  /** Override sync direction for the initial sync triggered by this RSU run. */
  SyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
  /** Override sync direction for the created schedule (stored in ScheduledJob.Configuration). */
  ScheduleSyncDirection?: 'Pull' | 'Push' | 'Bidirectional';
  /**
   * Remove-as-disable: what the post-restart consumer does with existing entity maps
   * whose object is NOT in SourceObjectNames. 'disable' (default) = Status='Disabled' +
   * SyncEnabled=false (+ field maps disabled; data kept, re-selection re-enables);
   * 'ignore' = leave them untouched (additive/subset apply).
   */
  UnselectedAction?: 'disable' | 'ignore';
  /**
   * Refresh diff: when true, entity maps + field maps CREATED by this pending work
   * are born DISABLED (Status='Disabled', SyncEnabled=false) — the schema-evolution default
   * for newly-appeared objects ("we enable nothing; the user needs to go turn them on").
   * Existing maps are never force-disabled by this flag.
   */
  CreateDisabled?: boolean;
}

/**
 * Dry-run preview of what the pipeline would do.
 */
export interface RSUPreviewResult {
  MigrationSQL: string;
  AffectedTables: string[];
  ValidationErrors: string[];
  WouldExecute: boolean;
}

/**
 * Current status of the RSU system.
 */
export interface RSUStatus {
  Enabled: boolean;
  Running: boolean;
  /** Batches waiting for the active pipeline to finish. */
  QueuedBatches?: number;
  OutOfSync: boolean;
  OutOfSyncSince: Date | null;
  LastRunAt: Date | null;
  LastRunResult: string | null;
  /** U11 — name of the step currently executing (null when idle). Powers a determinate stepper. */
  CurrentStepName?: string | null;
  /** U11 — 1-based index of the current step within the expected sequence (null when idle). */
  CurrentStepIndex?: number | null;
  /** U11 — expected total steps for the in-flight pipeline run (null when idle). */
  StepTotal?: number | null;
}

/**
 * Interface for in-process CodeGen execution.
 * Injected by the server at startup so SchemaEngine doesn't depend on CodeGenLib directly.
 */
export interface IRSUCodeGenRunner {
  /** Run CodeGen in-process. Returns true on success. */
  RunInProcess(skipDatabaseGeneration?: boolean): Promise<boolean>;
}

// ─── Schema Protection ───────────────────────────────────────────────

/**
 * Result of SQL migration validation.
 */
export interface SQLValidationResult {
  Valid: boolean;
  Errors: string[];
}

/**
 * Regex patterns for detecting DDL operations on a given schema.
 * We check for CREATE TABLE/VIEW/PROCEDURE/FUNCTION, ALTER TABLE, and DROP on the schema.
 */
function buildSchemaPatterns(schema: string): RegExp[] {
  // Escape special regex characters in the schema name
  const escaped = schema.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    // Match: CREATE TABLE schema. (with optional bracket/quote quoting)
    new RegExp(`CREATE\\s+TABLE\\s+(?:\\[?|"?)${escaped}(?:\\]?|"?)\\.`, 'gi'),
    // Match: ALTER TABLE schema.
    new RegExp(`ALTER\\s+TABLE\\s+(?:\\[?|"?)${escaped}(?:\\]?|"?)\\.`, 'gi'),
    // Match: DROP TABLE/VIEW/PROCEDURE/FUNCTION/SCHEMA ... schema.
    new RegExp(`DROP\\s+(?:TABLE|VIEW|PROCEDURE|FUNCTION|SCHEMA)\\s+(?:IF\\s+EXISTS\\s+)?(?:\\[?|"?)${escaped}(?:\\]?|"?)(?:\\.|\\s|$)`, 'gi'),
  ];
}

/**
 * Validate that migration SQL does not target protected schemas.
 * The __mj schema is ALWAYS protected regardless of configuration.
 */
export function ValidateMigrationSQL(sql: string, additionalProtectedSchemas: string[] = []): SQLValidationResult {
  const errors: string[] = [];
  const allProtected = new Set(['__mj', ...additionalProtectedSchemas.map((s) => s.toLowerCase())]);

  for (const schema of allProtected) {
    const patterns = buildSchemaPatterns(schema);
    for (const pattern of patterns) {
      if (pattern.test(sql)) {
        errors.push(`Migration SQL targets protected schema "${schema}". RSU cannot CREATE, ALTER, or DROP objects in this schema.`);
        break; // One error per schema is enough
      }
    }
  }

  return { Valid: errors.length === 0, Errors: errors };
}

// ─── RuntimeSchemaManager ────────────────────────────────────────────

/**
 * Singleton pipeline orchestrator for runtime schema changes.
 *
 * Usage:
 *   const rsm = RuntimeSchemaManager.Instance;
 *   if (!rsm.IsEnabled) throw new Error('RSU is disabled');
 *   const result = await rsm.RunPipeline(input);
 */
export class RuntimeSchemaManager extends BaseSingleton<RuntimeSchemaManager> {
  protected constructor() {
    super();
  }

  public static get Instance(): RuntimeSchemaManager {
    return super.getInstance<RuntimeSchemaManager>();
  }

  // ─── State ───────────────────────────────────────────────────────

  private _isRunning = false;
  /** True while a RunPipelineBatch execution is active across validation, migrations, CodeGen, compile, git, and restart. */
  private _pipelineActive = false;
  /** Waiters queued behind the active RunPipelineBatch execution. */
  private _pipelineWaiters: PipelineWaiter[] = [];
  /** True from the moment the active pipeline restarts the API, which normally ends this process, until it releases the lock. */
  private _restartInProgress = false;
  private _ddlProvider: DatabaseProviderBase | null = null;
  private _codeGenRunner: IRSUCodeGenRunner | null = null;
  private _codeGenOutputPaths: string[] = [];
  private _additionalSchemaInfoPath: string | null = null;
  private _outOfSync = false;
  private _outOfSyncSince: Date | null = null;
  private _lastRunAt: Date | null = null;
  private _lastRunResult: string | null = null;

  // ─── Public Properties ───────────────────────────────────────────

  /**
   * Set a dedicated provider for DDL operations (CREATE TABLE, CREATE SCHEMA, etc.).
   * Should be configured with elevated credentials (e.g. MJ_CodeGen with db_owner).
   * If not set, falls back to the default Metadata.Provider.
   */
  public SetDDLProvider(provider: DatabaseProviderBase): void {
    this._ddlProvider = provider;
  }

  /**
   * Set the in-process CodeGen runner.
   * Injected by the server at startup so RSU can run CodeGen without shelling out.
   */
  public SetCodeGenRunner(runner: IRSUCodeGenRunner): void {
    this._codeGenRunner = runner;
  }

  /**
   * Set the CodeGen output directory paths (from mj.config.cjs output[].directory).
   * Used by the git step to stage only CodeGen-produced source files.
   */
  public SetCodeGenOutputPaths(paths: string[]): void {
    this._codeGenOutputPaths = paths;
  }

  /**
   * Set the additionalSchemaInfo file path that CodeGen reads (from mj.config.cjs
   * `additionalSchemaInfo`). RSU writes its soft PK/FK config to THIS path so the
   * subsequent CodeGen run actually finds it. Injected by the server at startup,
   * mirroring SetCodeGenOutputPaths.
   *
   * Without injection, RSU falls back to RSU_ADDITIONAL_SCHEMA_INFO_PATH /
   * 'additionalSchemaInfo.json' — a path that need not match CodeGen's configured
   * one. When they diverge, RSU writes soft PKs to a file CodeGen never reads, and
   * every integration table is skipped with "No primary key found". Keeping the two
   * in lockstep is the whole point of this setter.
   */
  public SetAdditionalSchemaInfoPath(configuredPath: string): void {
    this._additionalSchemaInfoPath = configuredPath;
  }

  /**
   * The absolute additionalSchemaInfo path RSU writes, stages and hands to CodeGen. Callers
   * that build RSU input (resolvers, SchemaBuilder) read it here so they merge into the same
   * file. See {@link ResolveRSUAdditionalSchemaInfoPath} for the resolution order.
   */
  public get AdditionalSchemaInfoPath(): string {
    return ResolveRSUAdditionalSchemaInfoPath(rsuConfig.WorkDir, this._additionalSchemaInfoPath, rsuConfig.AdditionalSchemaInfoPathOverride);
  }

  // ─── Pending Work (post-restart tasks) ─────────────────────────

  /**
   * Register pending work durably in `MJ: RSU Pending Works` so it survives the
   * post-migration restart. Returns the new row's ID.
   *
   * Unlike the `.rsu_pending` files this replaces, the row is NOT consumed on read —
   * it stays Pending until the consumer explicitly calls {@link CompletePendingWork}
   * or {@link FailPendingWork}, so a crash mid-consumption leaves visible, resumable work.
   */
  public async WritePendingWork(
    data: RSUPendingWork,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<string> {
    // `contextUser` is optional only to keep the published 1-arg signature compiling
    // (see the deprecation note above the class). A durable row cannot be written
    // without a user, and silently pretending to have persisted the work would defeat
    // the entire point of this queue — so the 1-arg form fails loudly instead.
    if (!contextUser) {
      throw new Error(
        'RuntimeSchemaManager.WritePendingWork now persists to `MJ: RSU Pending Works` and requires a contextUser. ' +
          'Call WritePendingWork(data, contextUser) — the previous 1-argument form wrote a .rsu_pending file and no longer exists.',
      );
    }
    const md = provider ?? new Metadata();
    const row = await md.GetEntityObject<MJRSUPendingWorkEntity>('MJ: RSU Pending Works', contextUser);
    row.NewRecord();
    row.CompanyIntegrationID = data.CompanyIntegrationID;
    row.PayloadJSON = JSON.stringify(data);
    row.Status = 'Pending';
    if (!(await row.Save())) {
      throw new Error(`Failed to register RSU pending work: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    this.rsuLog(`Registered pending work ${row.ID} for company integration ${data.CompanyIntegrationID}`);
    return row.ID;
  }

  /**
   * Read every still-Pending work row. Never deletes or mutates — the caller marks each
   * row Completed/Failed once it has actually finished processing it. Rows whose payload
   * fails to parse are reported as Failed so they stop being retried forever.
   *
   * @param staleAfterMinutes when set, rows created more than this many minutes ago are
   *        logged as stale so an operator can see work that a previous process abandoned.
   */
  public async ReadPendingWork(
    contextUser: UserInfo,
    staleAfterMinutes?: number,
    provider?: IMetadataProvider,
  ): Promise<Array<{ ID: string; Work: RSUPendingWork; CreatedAt: Date }>> {
    // Read through the SAME provider the caller writes through. Defaulting to the global
    // provider here would read a different connection's rows than WritePendingWork just
    // wrote, which is the whole reason the provider is threaded through these methods.
    const rv = new RunView(provider as DatabaseProviderBase | undefined);
    const result = await rv.RunView<MJRSUPendingWorkEntity>(
      {
        EntityName: 'MJ: RSU Pending Works',
        ExtraFilter: `Status = 'Pending'`,
        OrderBy: '__mj_CreatedAt ASC',
        ResultType: 'entity_object',
        BypassCache: true,
      },
      contextUser,
    );
    if (!result.Success) {
      LogError(`[RSU] Failed to read pending work: ${result.ErrorMessage}`);
      return [];
    }

    const items: Array<{ ID: string; Work: RSUPendingWork; CreatedAt: Date }> = [];
    for (const row of result.Results) {
      const createdAt = row.__mj_CreatedAt ?? new Date();
      try {
        items.push({ ID: row.ID, Work: JSON.parse(row.PayloadJSON) as RSUPendingWork, CreatedAt: createdAt });
      } catch (err) {
        await this.FailPendingWork(
          row.ID,
          `Corrupt PayloadJSON: ${err instanceof Error ? err.message : String(err)}`,
          contextUser,
          provider,
        );
      }
    }

    if (staleAfterMinutes !== undefined) {
      const cutoff = Date.now() - staleAfterMinutes * 60_000;
      const stale = items.filter((i) => i.CreatedAt.getTime() < cutoff);
      if (stale.length > 0) {
        LogError(
          `[RSU] ${stale.length} pending work item(s) older than ${staleAfterMinutes} minute(s) are still unprocessed: ${stale.map((s) => s.ID).join(', ')}`,
        );
      }
    }

    if (items.length > 0) this.rsuLog(`Found ${items.length} pending work item(s)`);
    return items;
  }

  /**
   * @deprecated Use {@link ReadPendingWork} instead, and mark each item terminal with
   * {@link CompletePendingWork} / {@link FailPendingWork} once you have processed it.
   *
   * Retained with its original signature so consumers taking this minor upgrade still
   * compile. It is NO LONGER FUNCTIONAL: pending work lives in `MJ: RSU Pending Works`
   * rather than in `.rsu_pending` files, and reading it requires a context user this
   * signature has no way to supply. Returns an empty array — the value that previously
   * meant "no pending work" — rather than pretending to have drained a queue.
   */
  public async ReadAndClearPendingWork(): Promise<RSUPendingWork[]> {
    this.warnDeprecatedOnce(
      'ReadAndClearPendingWork',
      'RuntimeSchemaManager.ReadAndClearPendingWork() is deprecated and no longer functional. ' +
        'Pending work is now durable in `MJ: RSU Pending Works`; call ReadPendingWork(contextUser) and then ' +
        'CompletePendingWork/FailPendingWork per item. Returning an empty array.',
    );
    return [];
  }

  /** Names of deprecated members already warned about, so a hot path logs once, not per call. */
  private readonly warnedDeprecations = new Set<string>();

  private warnDeprecatedOnce(member: string, message: string): void {
    if (this.warnedDeprecations.has(member)) return;
    this.warnedDeprecations.add(member);
    LogError(`[RSU] ${message}`);
  }

  /** Mark a pending work row Completed. Call ONLY after the work actually succeeded. */
  public async CompletePendingWork(
    id: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    return this.setPendingWorkTerminalStatus(id, 'Completed', undefined, contextUser, provider);
  }

  /** Mark a pending work row Failed, recording why. */
  /**
   * Re-queues failed work for one more attempt, narrowed to what has NOT yet been done.
   *
   * RSU is a long chain — migrations, CodeGen, a git commit, a compile, a restart — and a failure
   * partway through it is frequently transient: the process was restarted mid-consumption, or a
   * provider call failed once. Marking such an item Failed terminally means the objects it would
   * have mapped are silently never mapped, and the only recovery is for someone to notice and
   * re-apply the connector by hand.
   *
   * The remainder matters as much as the retry. Re-running an item whole would redo the objects
   * that already succeeded; carrying only the outstanding ones makes each attempt strictly smaller
   * and keeps a single poison object from blocking its siblings forever.
   *
   * Returns false when the budget is spent, in which case the caller should fail the item
   * terminally — the message it writes is the operator's only signal, so it should name what was
   * left undone.
   */
  public async RetryPendingWork(
    id: string,
    work: RSUPendingWork,
    remainingObjectNames: string[],
    contextUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const attempts = (work.Attempts ?? 0) + 1;
    if (attempts >= MAX_RSU_PENDING_ATTEMPTS) return false;
    if (remainingObjectNames.length === 0) return false;
    return this.rewritePendingWorkPayload(
      id,
      { ...work, Attempts: attempts, SourceObjectNames: remainingObjectNames },
      contextUser,
      provider,
    );
  }

  public async FailPendingWork(
    id: string,
    errorMessage: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    return this.setPendingWorkTerminalStatus(id, 'Failed', errorMessage, contextUser, provider);
  }

  /**
   * Rewrites a pending row's payload while leaving it PENDING, so the next consumer picks it up.
   *
   * Deliberately not a status transition: the row must stay claimable. Only the payload and the
   * error message change, and ProcessedAt is left alone so "when did this last complete" keeps
   * meaning that rather than "when was it last touched".
   */
  private async rewritePendingWorkPayload(
    id: string,
    work: RSUPendingWork,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const md = provider ?? new Metadata();
    const row = await md.GetEntityObject<MJRSUPendingWorkEntity>('MJ: RSU Pending Works', contextUser);
    if (!(await row.Load(id))) {
      LogError(`[RSU] Pending work ${id} not found when re-queueing`);
      return false;
    }
    row.PayloadJSON = JSON.stringify(work);
    row.Status = 'Pending';
    if (!(await row.Save())) {
      LogError(`[RSU] Failed to re-queue pending work ${id}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      return false;
    }
    return true;
  }

  private async setPendingWorkTerminalStatus(
    id: string,
    status: 'Completed' | 'Failed',
    errorMessage: string | undefined,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const md = provider ?? new Metadata();
    const row = await md.GetEntityObject<MJRSUPendingWorkEntity>('MJ: RSU Pending Works', contextUser);
    if (!(await row.Load(id))) {
      LogError(`[RSU] Pending work ${id} not found when marking ${status}`);
      return false;
    }
    row.Status = status;
    row.ErrorMessage = errorMessage ?? null;
    row.ProcessedAt = new Date();
    if (!(await row.Save())) {
      LogError(`[RSU] Failed to mark pending work ${id} as ${status}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      return false;
    }
    return true;
  }

  /**
   * Register every input's PendingWork rows. Called for successful migrations only,
   * before the restart. Returns row IDs keyed by the input's index within `inputs`.
   *
   * Registration failures are collected, NOT swallowed. This step is the durability
   * boundary: once the restart fires, work that never became a row is gone, and the
   * post-restart consumer has nothing to find. A run whose rows failed to register
   * therefore reports the failure on its result instead of appearing to have succeeded.
   */
  private async registerPendingWork(
    inputs: RSUPipelineInput[],
  ): Promise<{ IDs: Map<RSUPipelineInput, string[]>; Errors: Map<RSUPipelineInput, string[]> }> {
    const registered = new Map<RSUPipelineInput, string[]>();
    const errors = new Map<RSUPipelineInput, string[]>();
    const addError = (input: RSUPipelineInput, message: string) => {
      LogError(`[RSU] ${message}`);
      const list = errors.get(input) ?? [];
      list.push(message);
      errors.set(input, list);
    };
    for (const input of inputs) {
      if (!input.PendingWork?.length) continue;
      if (!input.ContextUser) {
        addError(input, `PendingWork supplied without ContextUser for "${input.Description}" — nothing was registered, so this work will NOT run after the restart`);
        continue;
      }
      const ids: string[] = [];
      for (const work of input.PendingWork) {
        try {
          ids.push(await this.WritePendingWork(work, input.ContextUser));
        } catch (err) {
          addError(
            input,
            `Failed to register post-restart work for company integration ${work.CompanyIntegrationID}: ` +
              `${err instanceof Error ? err.message : String(err)} — this work will NOT run after the restart`,
          );
        }
      }
      registered.set(input, ids);
    }
    return { IDs: registered, Errors: errors };
  }

  // ─── Generic Post-Restart File Injection ──────────────────────

  /**
   * Write PostRestartFiles from all pipeline inputs to disk.
   * RSU does not interpret these — callers provide arbitrary files
   * that need to survive the process restart.
   */
  private async writePostRestartFiles(inputs: RSUPipelineInput[]): Promise<void> {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');

    let count = 0;
    for (const input of inputs) {
      for (const file of input.PostRestartFiles ?? []) {
        mkdirSync(dirname(file.Path), { recursive: true });
        writeFileSync(file.Path, file.Content, 'utf-8');
        count++;
      }
    }
    if (count > 0) {
      this.rsuLog(`Wrote ${count} post-restart file(s) to disk`);
    }
  }

  /** Whether RSU is enabled based on ALLOW_RUNTIME_SCHEMA_UPDATE=1. */
  public get IsEnabled(): boolean {
    return process.env.ALLOW_RUNTIME_SCHEMA_UPDATE === '1';
  }

  /** Whether a pipeline is currently running (concurrency mutex). */
  public get IsRunning(): boolean {
    return this._isRunning;
  }

  /** Whether the local API is out of sync with the git repo. */
  public get IsOutOfSync(): boolean {
    return this._outOfSync;
  }

  /** When the out-of-sync state was first detected. */
  public get OutOfSyncSince(): Date | null {
    return this._outOfSyncSince;
  }

  /** When the last pipeline run completed. */
  public get LastRunAt(): Date | null {
    return this._lastRunAt;
  }

  /** Result of the last pipeline run. */
  public get LastRunResult(): string | null {
    return this._lastRunResult;
  }

  /** Current status snapshot. */
  public GetStatus(): RSUStatus {
    return {
      Enabled: this.IsEnabled,
      // The pipeline, not the mutex — see _pipelineActive. Either is enough to be "running".
      Running: this.IsRunning || this._pipelineActive,
      QueuedBatches: this._pipelineWaiters.length,
      OutOfSync: this.IsOutOfSync,
      OutOfSyncSince: this._outOfSyncSince,
      LastRunAt: this._lastRunAt,
      LastRunResult: this._lastRunResult,
      // U11 — live determinate progress (index of total) for the in-flight pipeline run.
      CurrentStepName: this._currentStepName,
      CurrentStepIndex: this._currentStepIndex,
      StepTotal: this._stepTotal,
    };
  }

  // ── U11 — determinate step progress ────────────────────────────────
  /**
   * The expected step sequence of one pipeline run (single-item batch), in execution order.
   * Used to size the determinate stepper; per-item steps (Write/Execute) repeat per batch
   * item, so the live total is computed per run in {@link beginStepTracking}.
   */
  private static readonly EXPECTED_STEPS_SHARED_PRE = ['ValidateEnvironment', 'ValidateSQL', 'AcquireLock'] as const;
  private static readonly EXPECTED_STEPS_PER_ITEM = ['WriteMigrationFile', 'ExecuteMigration'] as const;
  private static readonly EXPECTED_STEPS_SHARED_POST = [
    'WriteAdditionalSchemaInfo',
    'RunCodeGen',
    'CompileTypeScript',
    'GitCommitAndPR',
    'RestartMJAPI',
  ] as const;

  /**
   * The steps that run AFTER the pipeline restarts the API on itself, in order.
   *
   * They belong to the same run — the setup journey the user is watching is not finished until the
   * sync starts — but they execute in a DIFFERENT PROCESS, so nothing in this class ever runs them.
   * They are declared here because this is where the run's shape is defined: they count towards
   * {@link ExpectedStepTotal}, so the determinate progress bar does not reach 100% and then sit
   * there while the connector is still not live, and they are named here so the post-restart
   * consumer and this pipeline cannot drift apart on what the remaining steps are called.
   */
  public static readonly EXPECTED_STEPS_POST_RESTART = ['CreateEntityMaps', 'StartSync'] as const;

  /**
   * The full expected step sequence for a batch of `itemCount` migrations, in execution order —
   * including the two that run after the restart.
   *
   * Public and static so the arithmetic is directly assertable without a live pipeline; the number
   * it produces is the denominator every progress UI divides by.
   */
  public static ExpectedSteps(itemCount: number): string[] {
    const perItem: string[] = [];
    for (let i = 0; i < itemCount; i++) perItem.push(...RuntimeSchemaManager.EXPECTED_STEPS_PER_ITEM);
    return [
      ...RuntimeSchemaManager.EXPECTED_STEPS_SHARED_PRE,
      ...perItem,
      ...RuntimeSchemaManager.EXPECTED_STEPS_SHARED_POST,
      ...RuntimeSchemaManager.EXPECTED_STEPS_POST_RESTART,
    ];
  }

  /** Expected total steps for a batch of `itemCount` migrations. See {@link ExpectedSteps}. */
  public static ExpectedStepTotal(itemCount: number): number {
    return RuntimeSchemaManager.ExpectedSteps(itemCount).length;
  }

  private _currentStepName: string | null = null;
  private _currentStepIndex: number | null = null;
  private _stepTotal: number | null = null;

  /** Arms the U11 step counter for a run of `itemCount` migrations. */
  private beginStepTracking(itemCount: number): void {
    this._currentStepIndex = 0;
    this._currentStepName = null;
    this._stepTotal = RuntimeSchemaManager.ExpectedStepTotal(itemCount);
  }

  /** Clears the U11 step counter when the run finishes (status returns to idle). */
  private endStepTracking(): void {
    this._currentStepName = null;
    this._currentStepIndex = null;
    this._stepTotal = null;
  }

  // ── Pipeline observer ──────────────────────────────────────────────
  /**
   * Optional observer notified of every step and run boundary. Set once at process startup (see
   * the RSU progress bridge in MJServer) — a single observer is sufficient because RSU runs are
   * serialized by the pipeline lock, so events can never interleave between runs.
   *
   * Never awaited, never allowed to fail the pipeline. See {@link RSUPipelineObserver}.
   */
  public PipelineObserver: RSUPipelineObserver | null = null;

  /**
   * How long the pipeline will wait for an observer to make a `restart.pending` event durable.
   *
   * Bounded on purpose. The wait exists because the process is seconds from being killed, but an
   * observer that hangs must not wedge a schema migration — the invariant "progress reporting can
   * never break a migration" outranks the checkpoint. Five seconds is orders of magnitude more than
   * appending a few lines to a local file needs, and far less than the restart path's own timeouts.
   */
  public static readonly OBSERVER_DURABLE_TIMEOUT_MS = 5_000;

  /** Delivers an event to {@link PipelineObserver}, swallowing (but logging) any throw. */
  private notifyObserver(event: RSUObserverEvent): void {
    const observer = this.PipelineObserver;
    if (!observer) return;
    try {
      const maybePromise = observer(event);
      // An observer may return a promise; for every event but `restart.pending` we do not wait on
      // it. Attach a catch so a rejection is logged rather than surfacing as an unhandled rejection
      // (which, depending on the Node flags, can take the process down mid-migration).
      if (maybePromise && typeof maybePromise.then === 'function') {
        void maybePromise.catch((error: unknown) =>
          this.rsuLog(`Pipeline observer rejected on ${event.Kind} (ignored): ${error instanceof Error ? error.message : String(error)}`)
        );
      }
    } catch (error: unknown) {
      // Progress reporting must never break a schema migration.
      this.rsuLog(`Pipeline observer threw on ${event.Kind} (ignored): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Delivers an event and WAITS for the observer to finish with it, bounded by
   * {@link OBSERVER_DURABLE_TIMEOUT_MS}. Used for exactly one event: `restart.pending`.
   *
   * The ordinary fire-and-forget path is wrong there. The observer's durable write is asynchronous,
   * and the very next thing the pipeline does is issue a command that kills this process — so a
   * queued-but-unflushed checkpoint is simply lost, and the whole point of the checkpoint is that it
   * survives the kill. Errors and timeouts are swallowed exactly as they are on the sync path.
   */
  private async notifyObserverDurable(event: RSUObserverEvent): Promise<void> {
    const observer = this.PipelineObserver;
    if (!observer) return;
    try {
      const maybePromise = observer(event);
      if (!maybePromise || typeof maybePromise.then !== 'function') return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.rsuLog(`Pipeline observer did not settle ${event.Kind} within ${RuntimeSchemaManager.OBSERVER_DURABLE_TIMEOUT_MS}ms — continuing`);
          resolve();
        }, RuntimeSchemaManager.OBSERVER_DURABLE_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        await Promise.race([maybePromise, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (error: unknown) {
      this.rsuLog(`Pipeline observer failed on ${event.Kind} (ignored): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * The de-duplicated set of connections a batch touches, in input order.
   *
   * Resolution order per input: the explicit {@link RSUPipelineInput.CompanyIntegrationID} first,
   * then the `CompanyIntegrationID` of any {@link RSUPipelineInput.PendingWork} entry. The fallback
   * is not a convenience — it is the compatibility path that gives EVERY production caller today an
   * identity without changing a single call site, because every one of them registers post-restart
   * work against a connection. An input with neither contributes nothing, and a batch where no
   * input has either yields an empty set: that run stays unreadable through the per-connection
   * endpoints, which is the conservative answer, not a bug.
   *
   * Public and static so the identity rule is assertable on its own.
   */
  public static CollectCompanyIntegrationIDs(inputs: RSUPipelineInput[]): string[] {
    const seen = new Set<string>();
    const ordered: string[] = [];
    const add = (id: string | undefined | null): void => {
      if (!id) return;
      if (seen.has(id)) return;
      seen.add(id);
      ordered.push(id);
    };
    for (const input of inputs) {
      add(input.CompanyIntegrationID);
      for (const work of input.PendingWork ?? []) add(work.CompanyIntegrationID);
    }
    return ordered;
  }

  /**
   * Records a completed step onto `steps` AND publishes it to the observer, so a step is never
   * visible in the result but absent from the event stream. Every step recording goes through
   * here — including the ones computed inline rather than via {@link runStep}.
   */
  private recordStep(steps: RSUPipelineStep[], step: RSUPipelineStep): void {
    steps.push(step);
    this.notifyObserver({
      Kind: 'step.end',
      Name: step.Name,
      Status: step.Status,
      DurationMs: step.DurationMs,
      Message: step.Message,
      StepIndex: step.StepIndex,
      StepTotal: step.StepTotal,
    });
  }

  /**
   * Maps a finished batch onto its terminal `run.end` event.
   *
   * `result` is undefined when a throw escaped the pipeline before a result existed — that case
   * must still produce a FAILED run.end, otherwise an observer's run would hang in-flight forever.
   *
   * Public + static so the mapping is unit-testable without a live pipeline.
   */
  public static BuildRunEndEvent(
    result: RSUPipelineBatchResult | undefined,
    totalCount: number
  ): Extract<RSUObserverEvent, { Kind: 'run.end' }> {
    if (!result) {
      return {
        Kind: 'run.end',
        Success: false,
        SuccessCount: 0,
        FailureCount: totalCount,
        TotalCount: totalCount,
        ErrorMessage: 'Pipeline threw before producing a result',
      };
    }
    const firstFailure = result.Results.find((r) => !r.Success);
    return {
      Kind: 'run.end',
      Success: result.FailureCount === 0,
      SuccessCount: result.SuccessCount,
      FailureCount: result.FailureCount,
      TotalCount: result.TotalCount,
      ErrorMessage: firstFailure?.ErrorMessage,
      ErrorStep: firstFailure?.ErrorStep,
    };
  }

  /** Publishes the terminal run boundary. `result` is undefined when a throw escaped the pipeline. */
  private notifyRunEnd(result: RSUPipelineBatchResult | undefined, totalCount: number): void {
    this.notifyObserver(RuntimeSchemaManager.BuildRunEndEvent(result, totalCount));
  }

  // ─── Pipeline ────────────────────────────────────────────────────

  /**
   * Execute the RSU pipeline for a single input. Convenience wrapper
   * around RunPipelineBatch — a batch of 1.
   */
  public async RunPipeline(input: RSUPipelineInput): Promise<RSUPipelineResult> {
    const batchResult = await this.RunPipelineBatch([input]);
    return batchResult.Results[0];
  }

  /**
   * Takes the pipeline lock, waiting in line while another batch is active so batches run one at a time.
   * @throws RSUError `RESTARTING` when the API is being restarted, `CONCURRENT` when the wait takes too long
   */
  private async acquirePipelineLock(inputs: RSUPipelineInput[]): Promise<void> {
    if (!this._pipelineActive) {
      this._pipelineActive = true;
      return;
    }
    if (this._restartInProgress) {
      throw this.buildRestartingError();
    }
    await this.waitForPipelineTurn(inputs);
  }

  /** Queues the batch, reports it, and settles when it is started, refused, or has waited too long. */
  private waitForPipelineTurn(inputs: RSUPipelineInput[]): Promise<void> {
    const timeoutMs = rsuConfig.PipelineWaitTimeoutMs;
    const turn = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pipelineWaiters = this._pipelineWaiters.filter((w) => w !== waiter);
        waiter.Refuse(new RSUError('CONCURRENT', `Another RSU pipeline was still running after ${timeoutMs}ms. This batch was not started; submit it again later.`));
      }, timeoutMs);
      const waiter: PipelineWaiter = {
        Start: () => {
          clearTimeout(timer);
          resolve();
        },
        Refuse: (error) => {
          clearTimeout(timer);
          this.rsuLog(`Queued pipeline batch refused — ${error.message}`);
          reject(error);
        },
      };
      this._pipelineWaiters.push(waiter);
    });
    this.reportQueued(inputs, timeoutMs);
    return turn;
  }

  /** Logs and publishes that a batch is waiting for the active pipeline. */
  private reportQueued(inputs: RSUPipelineInput[], timeoutMs: number): void {
    const queued = this._pipelineWaiters.length;
    const descriptions = inputs.map((i) => i.Description);
    this.rsuLog(`Pipeline batch queued behind the active pipeline (${queued} waiting, up to ${timeoutMs}ms) — ${descriptions.join('; ')}`);
    this.notifyObserver({
      Kind: 'run.queued',
      ItemCount: inputs.length,
      Descriptions: descriptions,
      AffectedTables: [...new Set(inputs.flatMap((i) => i.AffectedTables))],
      CompanyIntegrationIDs: RuntimeSchemaManager.CollectCompanyIntegrationIDs(inputs),
      QueuedBatches: queued,
    });
  }

  /** Hands the pipeline lock to the next queued batch, or frees it when none is waiting. */
  private releasePipelineLock(): void {
    this._restartInProgress = false;
    const next = this._pipelineWaiters.shift();
    if (next) {
      next.Start();
    } else {
      this._pipelineActive = false;
    }
  }

  private buildRestartingError(): RSUError {
    return new RSUError('RESTARTING', 'The API is restarting after a schema update. This batch was not started; submit it again once the API is back.');
  }

  /**
   * Restarts the API. Queued batches are refused before the restart is issued, because the restart ends
   * this process; batches that arrive before this run releases the pipeline lock are refused too.
   */
  private async restartAndRefuseQueued(): Promise<boolean> {
    this._restartInProgress = true;
    const waiting = this._pipelineWaiters;
    this._pipelineWaiters = [];
    for (const waiter of waiting) {
      waiter.Refuse(this.buildRestartingError());
    }
    return this.restartMJAPI();
  }

  /** Validates a batch that would have to wait, without publishing steps into the active run. */
  private validateBeforeQueueing(inputs: RSUPipelineInput[]): RSUPipelineBatchResult | null {
    const step = this.IsEnabled ? 'ValidateSQL' : 'ValidateEnvironment';
    const message = this.IsEnabled ? this.findInvalidSQL(inputs) : RSU_DISABLED_MESSAGE;
    if (!message) return null;
    const steps: RSUPipelineStep[] = [{ Name: step, Status: 'failed', DurationMs: 0, Message: message }];
    return this.buildBatchResult(inputs.map((input) => this.buildFailedResult(input, step, steps)));
  }

  /** The validation errors of the first input whose SQL is not allowed, or null when all are valid. */
  private findInvalidSQL(inputs: RSUPipelineInput[]): string | null {
    for (const input of inputs) {
      const validation = ValidateMigrationSQL(input.MigrationSQL, this.getProtectedSchemas());
      if (!validation.Valid) return validation.Errors.join('; ');
    }
    return null;
  }

  /**
   * Execute the RSU pipeline for a batch of inputs.
   *
   * Correctness guarantee: migrations and CodeGen never overlap.
   * All migrations execute under one lock, then CodeGen runs once
   * against the fully-committed schema.
   *
   * One batch runs at a time. A batch that arrives while another is active is validated at once and then
   * waits its turn.
   *
   * @throws RSUError `RESTARTING` when the active pipeline restarts the API while this batch waits, or
   * `CONCURRENT` when it waited longer than `RSU_PIPELINE_WAIT_TIMEOUT_MS`; nothing of the batch has run
   *
   * Flow:
   *   1. Validate all inputs (fail fast — reject entire batch on validation error)
   *   2. Lock
   *   3. For each input: write migration file → execute SQL (independent success/failure)
   *   4. Unlock
   *   5. ONE CodeGen run (covers all successful migrations)
   *   6. ONE compile
   *   7. ONE restart
   *   8. ONE git commit (all migration files)
   *   9. Resolve each caller with per-item migration result + shared post-migration result
   */
  public async RunPipelineBatch(inputs: RSUPipelineInput[]): Promise<RSUPipelineBatchResult> {
    if (inputs.length === 0) return { Results: [], SuccessCount: 0, FailureCount: 0, TotalCount: 0 };

    if (this._pipelineActive) {
      const invalid = this.validateBeforeQueueing(inputs);
      if (invalid) return invalid;
    }
    await this.acquirePipelineLock(inputs);

    let batchResult: RSUPipelineBatchResult | undefined;
    try {
      this.rsuLog(`═══════════════════════════════════════════════════`);
      this.rsuLog(`Pipeline batch started — ${inputs.length} input(s)`);
      for (const input of inputs) {
        this.rsuLog(`  • ${input.Description} [tables: ${input.AffectedTables.join(', ')}]`);
      }

      const sharedSteps: RSUPipelineStep[] = [];

      this.beginStepTracking(inputs.length);
      this.notifyObserver({
        Kind: 'run.start',
        ItemCount: inputs.length,
        Descriptions: inputs.map((i) => i.Description),
        AffectedTables: [...new Set(inputs.flatMap((i) => i.AffectedTables))],
        StepTotal: this._stepTotal ?? 0,
        CompanyIntegrationIDs: RuntimeSchemaManager.CollectCompanyIntegrationIDs(inputs),
      });

      // Phase 1: Validate
      const validationFailure = await this.validateBatch(inputs, sharedSteps);
      if (validationFailure) {
        batchResult = validationFailure;
        return batchResult;
      }

      // Phase 2: Execute migrations under lock
      const itemResults = await this.executeMigrations(inputs, sharedSteps);

      // Phase 3: Post-migration pipeline (CodeGen, compile, restart, git)
      const successfulItems = itemResults.filter((r) => r.Success);
      const postResult = await this.runPostMigrationPipeline(inputs, successfulItems, sharedSteps);

      // Phase 4: Build per-caller results
      batchResult = this.buildPerCallerResults(itemResults, successfulItems, sharedSteps, postResult);
      return batchResult;
    } finally {
      this.endStepTracking();
      this.releasePipelineLock();
      this.notifyRunEnd(batchResult, inputs.length);
    }
  }

  /** Phase 1: Validate environment and all migration SQL. Returns a batch failure result if validation fails, null on success. */
  private async validateBatch(inputs: RSUPipelineInput[], sharedSteps: RSUPipelineStep[]): Promise<RSUPipelineBatchResult | null> {
    const envStep = await this.runStep('ValidateEnvironment', () => this.validateEnvironment(), sharedSteps);
    if (!envStep) {
      return this.buildBatchResult(inputs.map((input) => this.buildFailedResult(input, 'ValidateEnvironment', sharedSteps)));
    }

    const invalidSQL = this.findInvalidSQL(inputs);
    if (invalidSQL) {
      this.recordStep(sharedSteps, { Name: 'ValidateSQL', Status: 'failed', DurationMs: 0, Message: invalidSQL });
      return this.buildBatchResult(inputs.map((i) => this.buildFailedResult(i, 'ValidateSQL', sharedSteps)));
    }
    this.recordStep(sharedSteps, { Name: 'ValidateSQL', Status: 'success', DurationMs: 0, Message: `Validated ${inputs.length} migration(s)` });
    return null;
  }

  /** Phase 2: Acquire lock, write and execute each migration, release lock. */
  private async executeMigrations(inputs: RSUPipelineInput[], sharedSteps: RSUPipelineStep[]): Promise<MigrationItemResult[]> {
    const lockStep = await this.runStep('AcquireLock', () => this.acquireLock(), sharedSteps);
    if (!lockStep) {
      return inputs.map((input) => ({ Input: input, Success: false, Error: 'Failed to acquire lock', Steps: [] }));
    }

    const itemResults: MigrationItemResult[] = [];
    try {
      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i];
        this.rsuLog(`── Migration ${i + 1}/${inputs.length}: ${input.Description} [${input.AffectedTables.join(', ')}]`);
        const itemSteps: RSUPipelineStep[] = [];

        const writeStep = await this.runStep('WriteMigrationFile', () => this.writeMigrationFile(input), itemSteps);
        if (!writeStep) {
          itemResults.push({ Input: input, Success: false, Error: itemSteps.find((s) => s.Status === 'failed')?.Message, Steps: itemSteps });
          continue;
        }
        const filePath = writeStep as string;

        const execStep = await this.runStep('ExecuteMigration', () => this.executeMigration(input.MigrationSQL), itemSteps);
        if (!execStep) {
          itemResults.push({
            Input: input,
            FilePath: filePath,
            Success: false,
            Error: itemSteps.find((s) => s.Status === 'failed')?.Message,
            Steps: itemSteps,
          });
          continue;
        }

        itemResults.push({ Input: input, FilePath: filePath, Success: true, Steps: itemSteps });
      }

      if (itemResults.some((r) => r.Success)) {
        this.MarkOutOfSync();
        this.recordStep(sharedSteps, { Name: 'MarkOutOfSync', Status: 'success', DurationMs: 0, Message: 'DB changed, API out-of-sync until CodeGen completes' });
      }
    } finally {
      await this.releaseLock();
    }

    return itemResults;
  }

  /** Phase 3: CodeGen, compile, restart, and git commit for successful migrations. */
  private async runPostMigrationPipeline(
    inputs: RSUPipelineInput[],
    successfulItems: MigrationItemResult[],
    sharedSteps: RSUPipelineStep[],
  ): Promise<PostMigrationResult> {
    const result: PostMigrationResult = { ApiRestarted: false, GitCommitSuccess: false };

    if (successfulItems.length === 0) return result;

    const successfulInputs = successfulItems.map((r) => r.Input);

    // Register durable pending work BEFORE CodeGen and the compile, not after.
    //
    // The work becomes OWED the moment the migrations succeed: the tables exist, and nothing but
    // these rows records that they still need entity maps. Registering after the compile left the
    // two longest and most memory-hungry steps of the pipeline inside the window where a crash
    // loses the work SILENTLY -- which is precisely where crashes land. Observed 2026-09-14: a
    // kernel OOM kill during CompileTypeScript left 364 tables built, zero entity maps, no
    // pending-work row and no error anywhere, because the only process that could have reported
    // it was the one that died.
    //
    // Rows stay Pending until the post-restart consumer completes them, so moving this earlier
    // only widens the window in which a crash is RECOVERABLE. A run that now fails before the
    // restart leaves visible, resumable work instead of silence.
    const pendingWork = await this.registerPendingWork(successfulInputs);
    result.PendingWorkIDs = pendingWork.IDs;
    result.PendingWorkErrors = pendingWork.Errors;

    await this.runStep('WriteAdditionalSchemaInfo', () => this.writeAdditionalSchemaInfo(successfulItems.map((r) => r.Input)), sharedSteps);

    const affectedTables = [...new Set(successfulItems.flatMap((r) => r.Input.AffectedTables))];
    const codegenOk = await this.runStep('RunCodeGen', async () => {
      await this.runCodeGen();
      // CodeGen can succeed while creating no entity for a table (e.g. it read an
      // additionalSchemaInfo without the table's soft primary key). Fail the step and name
      // the tables, or every later sync silently skips them (#5858).
      await this.verifyEntitiesExist(affectedTables);
      return true;
    }, sharedSteps);
    // Thread the CodeGen success/failure into the post-migration result. A migration
    // can ExecuteMigration:success yet leave its entity with NO spCreate/spUpdate procs
    // if RunCodeGen failed — after which a sync silently skips the entity with
    // SchemaNotGenerated (the connector looks "created" but isn't functional). Surface
    // it so buildPerCallerResults FAILS the connector instead of passing silently.
    result.CodeGenSucceeded = !!codegenOk;
    if (!codegenOk) {
      result.CodeGenError =
        sharedSteps.find((s) => s.Name === 'RunCodeGen' && s.Status === 'failed')?.Message ??
        'CodeGen failed after a successful migration — entities may be missing stored procedures/views';
      this.rsuLog(`CodeGen failed — NOT compiling, NOT committing, and NOT restarting: ${result.CodeGenError}`);
      return result;
    }

    const compileOk = await this.runStep('CompileTypeScript', () => this.compileTypeScript(), sharedSteps);
    result.CompileSucceeded = !!compileOk;
    if (compileOk) {
      this.ClearOutOfSync();
    } else {
      result.CompileError =
        sharedSteps.find((s) => s.Name === 'CompileTypeScript' && s.Status === 'failed')?.Message ??
        'TypeScript compile failed after CodeGen — the API code on disk does not match the migrated database';
      this.rsuLog(`Compile failed — NOT committing and NOT restarting: ${result.CompileError}`);
      return result;
    }

    // Git commit + PR before restart — PM2 restart kills this process
    if (!inputs.every((i) => i.SkipGitCommit)) {
      const allTables = [...new Set(successfulItems.flatMap((r) => r.Input.AffectedTables))];
      const allFiles = successfulItems.map((r) => r.FilePath).filter((p): p is string => !!p);
      const description = successfulItems.length === 1 ? successfulItems[0].Input.Description : `Batch of ${successfulItems.length} schema changes`;

      const gitStep = await this.runStep('GitCommitAndPR', () => this.gitCommitAndPRForCycle(allFiles, allTables, description), sharedSteps);
      if (gitStep) {
        result.GitCommitSuccess = true;
        result.BranchName = gitStep as string;
      }
    }

    // Write caller-provided PostRestartFiles ONLY for successful migrations.
    // Failed migrations should not trigger post-restart entity maps or syncs.
    await this.writePostRestartFiles(successfulInputs);

    // Restart LAST — PM2 restart kills this process, nothing runs after this
    if (!inputs.every((i) => i.SkipRestart)) {
      // Publish the restart boundary BEFORE issuing it. `runStep('RestartMJAPI', ...)` will emit a
      // step.start and then never emit a step.end, because pm2 kills us inside restartMJAPI() — so
      // this is the last chance to tell an observer that the pipeline reached the restart in good
      // order, and to hand the process on the other side what it needs to pick the run back up.
      // Awaited (not fire-and-forget) precisely because we are about to be killed.
      await this.notifyObserverDurable({
        Kind: 'restart.pending',
        RemainingSteps: [...RuntimeSchemaManager.EXPECTED_STEPS_POST_RESTART],
        // +1: the RestartMJAPI step is issued next and its own increment happens inside runStep.
        StepIndex: this._currentStepIndex === null ? undefined : this._currentStepIndex + 1,
        StepTotal: this._stepTotal ?? undefined,
        CompanyIntegrationIDs: RuntimeSchemaManager.CollectCompanyIntegrationIDs(successfulInputs),
        PendingWorkIDs: [...new Set([...(result.PendingWorkIDs?.values() ?? [])].flat())],
        TotalCount: inputs.length,
        SuccessCount: successfulItems.length,
      });
      const restartOk = await this.runStep('RestartMJAPI', () => this.restartAndRefuseQueued(), sharedSteps);
      if (restartOk) result.ApiRestarted = true;
    }

    return result;
  }

  /** Phase 4: Assemble per-caller RSUPipelineResult entries with audit and metrics. */
  private buildPerCallerResults(
    itemResults: MigrationItemResult[],
    successfulItems: MigrationItemResult[],
    sharedSteps: RSUPipelineStep[],
    postResult: PostMigrationResult,
  ): RSUPipelineBatchResult {
    this._lastRunAt = new Date();
    // A run-wide CodeGen failure means the migrations applied but the entities may have
    // no stored procedures — treat the run as failed, not success.
    const codeGenFailed = postResult.CodeGenSucceeded === false;
    // A failed compile is the same class of failure one step later: the DDL is committed, the entity
    // classes were generated, and nothing built them — so the running API cannot use them.
    const compileFailed = postResult.CompileSucceeded === false;
    this._lastRunResult = successfulItems.length > 0 && !codeGenFailed && !compileFailed ? 'success' : 'failed';

    const results: RSUPipelineResult[] = itemResults.map((item) => {
      const allSteps = [...sharedSteps, ...item.Steps];
      // A migration that executed but whose run-wide CodeGen failed is NOT a success —
      // the entity may have no spCreate/spUpdate procs and would silently skip on sync.
      const codeGenFailedThisCaller = codeGenFailed && item.Success;
      const compileFailedThisCaller = compileFailed && item.Success;
      // Same reasoning as the CodeGen case above: the migration ran, but work the caller
      // asked to happen after the restart was never persisted, so the restart drops it.
      // Reporting success here would tell the caller their sync is coming when it is not.
      const pendingWorkErrors = postResult.PendingWorkErrors?.get(item.Input) ?? [];
      const pendingWorkFailedThisCaller = pendingWorkErrors.length > 0 && item.Success;
      const result: RSUPipelineResult = {
        Success: item.Success && successfulItems.length > 0 && !codeGenFailed && !compileFailed && !pendingWorkFailedThisCaller,
        MigrationFilePath: item.FilePath,
        APIRestarted: postResult.ApiRestarted,
        GitCommitSuccess: postResult.GitCommitSuccess,
        BranchName: postResult.BranchName,
        Steps: allSteps,
        ErrorMessage: codeGenFailedThisCaller
          ? postResult.CodeGenError ?? item.Error
          : compileFailedThisCaller
            ? postResult.CompileError ?? item.Error
            : pendingWorkFailedThisCaller
              ? pendingWorkErrors.join('; ')
              : item.Error,
        ErrorStep: codeGenFailedThisCaller
          ? 'RunCodeGen'
          : compileFailedThisCaller
            ? 'CompileTypeScript'
            : pendingWorkFailedThisCaller
              ? 'RegisterPendingWork'
              : item.Error
                ? item.Steps.find((s) => s.Status === 'failed')?.Name
                : undefined,
        PendingWorkIDs: postResult.PendingWorkIDs?.get(item.Input),
      };

      this.writeAuditLog(item.Input, result).catch((err) => LogError(`[RSU] Audit log failed: ${err instanceof Error ? err.message : String(err)}`));
      this.recordMetrics(item, allSteps, result);

      return result;
    });

    return this.buildBatchResult(results);
  }

  /** Record metrics for a single pipeline item (best-effort, errors are logged). */
  private recordMetrics(item: MigrationItemResult, allSteps: RSUPipelineStep[], result: RSUPipelineResult): void {
    try {
      const stepDurations: Record<string, number> = {};
      for (const step of allSteps) stepDurations[step.Name] = step.DurationMs;
      RSUMetrics.Instance.RecordRun({
        Timestamp: new Date(),
        DurationMs: allSteps.reduce((sum, s) => sum + s.DurationMs, 0),
        Success: result.Success,
        StepDurations: stepDurations,
        ErrorStep: result.ErrorStep,
        Description: item.Input.Description,
        AffectedTables: item.Input.AffectedTables,
        RetryCount: 0,
      });
    } catch (err) {
      LogError(`[RSU] Metrics recording failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Run the RSU pipeline with automatic retry for transient failures.
   * Only retries steps that are known to be transient (SQL execution, CodeGen, compilation, restart).
   * Validation and git steps are not retried.
   *
   * @param input Pipeline input
   * @param maxRetries Maximum number of retries (default: 2, so 3 total attempts)
   * @param baseDelayMs Base delay for exponential backoff (default: 5000ms)
   */
  public async RunPipelineWithRetry(input: RSUPipelineInput, maxRetries: number = 2, baseDelayMs: number = 5000): Promise<RSUPipelineResult> {
    let lastResult: RSUPipelineResult | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const result = await this.RunPipeline(input);

      if (result.Success) {
        if (attempt > 0) {
          console.log(`[RSU] Pipeline succeeded on retry attempt ${attempt}`);
        }
        return result;
      }

      lastResult = result;

      // A retry re-runs the WHOLE pipeline, migration included. That is only safe while the
      // migration has not been applied — see `canSafelyRetry`.
      if (!this.canSafelyRetry(result.ErrorStep, this.migrationWasApplied(result.Steps))) return result;

      if (attempt >= maxRetries) {
        console.log(`[RSU] Max retries (${maxRetries}) exhausted — aborting`);
        return result;
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt);
      console.log(`[RSU] Step '${result.ErrorStep}' failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    return lastResult!;
  }

  /**
   * Batch equivalent of {@link RunPipelineWithRetry}, for the `ApplyAll` / `ApplyAllBatch`
   * install path.
   *
   * Same transient-step whitelist, same backoff, same safety rule: a retry re-runs every
   * input's migration, so it is only attempted when NOTHING was applied on the failed pass.
   * Once even one migration has committed, the batch is returned as-is rather than replayed.
   */
  public async RunPipelineBatchWithRetry(
    inputs: RSUPipelineInput[],
    maxRetries: number = 2,
    baseDelayMs: number = 5000
  ): Promise<RSUPipelineBatchResult> {
    let lastResult: RSUPipelineBatchResult | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const result = await this.RunPipelineBatch(inputs);

      if (result.FailureCount === 0) {
        if (attempt > 0) console.log(`[RSU] Pipeline batch succeeded on retry attempt ${attempt}`);
        return result;
      }

      lastResult = result;

      const failedStep = result.Results.find(r => !r.Success)?.ErrorStep;
      const anyMigrationApplied = result.SuccessCount > 0 || result.Results.some((r) => this.migrationWasApplied(r.Steps));
      if (!this.canSafelyRetry(failedStep, anyMigrationApplied)) return result;

      if (attempt >= maxRetries) {
        console.log(`[RSU] Max retries (${maxRetries}) exhausted — aborting`);
        return result;
      }

      const delayMs = baseDelayMs * Math.pow(2, attempt);
      console.log(`[RSU] Batch step '${failedStep}' failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delayMs}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    return lastResult!;
  }

  /**
   * Decides whether a failed pipeline pass may be replayed.
   *
   * Two conditions, both required:
   *  - the failed step is one of the four known-transient ones. Validation and git are
   *    deterministic — replaying them just burns the backoff and reports the same error.
   *  - the migration has NOT been applied. Retrying runs the pipeline from the top, so a
   *    committed `CREATE TABLE` would be re-executed and fail on the replay, which then
   *    *overwrites* the real error (a RunCodeGen failure gets reported as an ExecuteMigration
   *    failure) and sends the operator chasing the wrong thing. Post-migration failures are
   *    exactly the transient ones you'd most want to retry, which is why this is stated
   *    explicitly rather than left implicit: replaying them is not safe here.
   */
  private canSafelyRetry(failedStep: string | undefined, migrationApplied: boolean): boolean {
    const RETRYABLE_STEPS = new Set(['ExecuteMigration', 'RunCodeGen', 'CompileTypeScript', 'RestartMJAPI']);

    if (!failedStep || !RETRYABLE_STEPS.has(failedStep)) {
      console.log(`[RSU] Step '${failedStep}' is not retryable — aborting`);
      return false;
    }
    if (migrationApplied) {
      console.log(`[RSU] Step '${failedStep}' failed after the migration was applied — not retrying (a replay would re-execute committed DDL)`);
      return false;
    }
    return true;
  }

  /** True when the pass got far enough to commit its migration SQL. */
  private migrationWasApplied(steps: RSUPipelineStep[] | undefined): boolean {
    return (steps ?? []).some(s => s.Name === 'ExecuteMigration' && s.Status === 'success');
  }

  /**
   * Dry-run: validate the SQL and return what would happen.
   */
  public Preview(input: RSUPipelineInput): RSUPreviewResult {
    const validation = ValidateMigrationSQL(input.MigrationSQL, this.getProtectedSchemas());

    return {
      MigrationSQL: input.MigrationSQL,
      AffectedTables: input.AffectedTables,
      ValidationErrors: validation.Errors,
      WouldExecute: this.IsEnabled && validation.Valid,
    };
  }

  // ─── Out-of-Sync Management ─────────────────────────────────────

  /** Mark the API as running code that is out-of-sync with the git repo. */
  public MarkOutOfSync(): void {
    this._outOfSync = true;
    this._outOfSyncSince = new Date();
  }

  /** Clear the out-of-sync flag (called when CI/CD deployment lands). */
  public ClearOutOfSync(): void {
    this._outOfSync = false;
    this._outOfSyncSince = null;
  }

  // ─── Pipeline Step Implementations ──────────────────────────────

  private async validateEnvironment(): Promise<boolean> {
    if (!this.IsEnabled) {
      throw new RSUError('DISABLED', RSU_DISABLED_MESSAGE);
    }
    await this.validateFilesystemWritable();
    return true;
  }

  /**
   * Verify ALL filesystem paths RSU may write to are actually writable.
   * Paths checked:
   *  - MigrationsPath     (migration SQL files)
   *  - AdditionalSchemaInfoPath parent dir (soft FK / soft PK config)
   *  - CodeGenDir         (temp codegen script)
   *  - WorkDir            (pipeline log file)
   */
  private async validateFilesystemWritable(): Promise<void> {
    const { writeFileSync, unlinkSync, mkdirSync, existsSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    const workDir = rsuConfig.WorkDir;

    const directoriesToCheck = [
      nodePath.join(workDir, rsuConfig.MigrationsPath),
      dirname(this.AdditionalSchemaInfoPath),
      rsuConfig.CodeGenDir,
      workDir, // pipeline log
    ];
    // Deduplicate (e.g. CodeGenDir may equal WorkDir)
    const uniqueDirs = [...new Set(directoriesToCheck.map(d => nodePath.resolve(d)))];

    for (const dir of uniqueDirs) {
      if (!existsSync(dir)) {
        try {
          mkdirSync(dir, { recursive: true });
        } catch (e) {
          throw new RSUError('FILESYSTEM', `Cannot create directory ${dir}: ${(e as Error).message}. Ensure the filesystem is writable.`);
        }
      }
      const probe = nodePath.join(dir, `.rsu_write_probe_${Date.now()}`);
      try {
        writeFileSync(probe, '');
        unlinkSync(probe);
        this.rsuLog(`✓ Filesystem writable: ${dir}`);
      } catch (e) {
        throw new RSUError('FILESYSTEM', `Filesystem is not writable at ${dir}: ${(e as Error).message}. Ensure the directory is mounted read-write.`);
      }
    }
  }

  /** Waiters queued behind the current lock holder. */
  private _lockWaiters: Array<() => void> = [];

  /**
   * Acquire the migration lock, waiting until the lock is free before claiming it.
   */
  private async acquireLock(): Promise<boolean> {
    while (this._isRunning) {
      await new Promise<void>((resolve) => {
        this._lockWaiters.push(resolve);
      });
    }

    this._isRunning = true;

    if (this.IsDBLockEnabled) {
      let acquired = false;
      try {
        acquired = await this.acquireDBLock();
      } catch (err) {
        this._isRunning = false;
        this.notifyNextWaiter();
        throw err;
      }
      if (!acquired) {
        this._isRunning = false;
        this.notifyNextWaiter();
        throw new RSUError('CONCURRENT', 'Another RSU pipeline is running on a different instance. Wait for it to complete.');
      }
    }

    return true;
  }

  /** Wake the next waiter in line (if any). */
  private notifyNextWaiter(): void {
    const next = this._lockWaiters.shift();
    if (next) next();
  }

  private async releaseLock(): Promise<void> {
    try {
      if (this.IsDBLockEnabled) {
        await this.releaseDBLock();
      }
    } finally {
      this._isRunning = false;
      this.notifyNextWaiter();
    }
  }

  /**
   * Write the migration file to the configured migrations directory.
   * Returns the file path of the written migration.
   *
   * Writes the migration file to the configured migrations directory (RSU_MIGRATIONS_PATH,
   * defaults to 'migrations/v5'). The git commit step then picks up the file.
   */
  private async writeMigrationFile(input: RSUPipelineInput): Promise<string> {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const migrationsPath = join(rsuConfig.WorkDir, rsuConfig.MigrationsPath);
    const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const tableSlug = input.AffectedTables.slice(0, 3)
      .map((t) => t.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase())
      .join('_');
    const fileName = `V${timestamp}__RSU_${tableSlug}.sql`;
    const filePath = `${migrationsPath}/${fileName}`;

    // Ensure the migrations directory exists
    mkdirSync(migrationsPath, { recursive: true });

    // Build file content with header comment
    const header = [
      `-- RSU Migration: ${input.Description}`,
      `-- Generated: ${new Date().toISOString()}`,
      `-- Affected tables: ${input.AffectedTables.join(', ')}`,
      '',
    ].join('\n');
    writeFileSync(filePath, header + input.MigrationSQL, 'utf-8');

    return filePath;
  }

  /**
   * Write/merge AdditionalSchemaInfo (soft PK/FK config) to disk so CodeGen can find it.
   * Path comes from {@link AdditionalSchemaInfoPath} — the same file CodeGen reads.
   */
  private async writeAdditionalSchemaInfo(inputs: RSUPipelineInput[]): Promise<boolean> {
    const contents = inputs
      .filter((i): i is RSUPipelineInput & { AdditionalSchemaInfo: string } => !!i.AdditionalSchemaInfo)
      .map((i) => ({ content: i.AdditionalSchemaInfo, authoritative: i.AdditionalSchemaInfoAuthoritative === true }));

    if (contents.length === 0) return true;

    const { readFileSync, writeFileSync, existsSync, mkdirSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    const configFilePath = this.AdditionalSchemaInfoPath;

    // Load existing config or start fresh
    // Format: { schemaName: [ { TableName, PrimaryKey?, ForeignKeys? }, ... ], ... }
    let existing: Record<string, Array<{ TableName: string }>> = {};
    if (existsSync(configFilePath)) {
      try {
        existing = JSON.parse(readFileSync(configFilePath, 'utf-8'));
      } catch {
        /* start fresh */
      }
    }

    // Merge each incoming config (keyed by schema name) into existing.
    // Authoritative payloads (full re-resolution, e.g. schema evolution) REPLACE the schema's
    // table list wholesale — pruning tables that vanished (rsuplan: "adds new ones, removes old
    // ones that no longer exist"). Subset payloads upsert per-table, never pruning siblings.
    for (const { content, authoritative } of contents) {
      try {
        const incoming: Record<string, Array<{ TableName: string }>> = JSON.parse(content);
        for (const [schemaName, tables] of Object.entries(incoming)) {
          if (!Array.isArray(tables)) continue;
          if (authoritative) {
            const before = existing[schemaName]?.length ?? 0;
            existing[schemaName] = [...tables];
            if (before > tables.length) {
              this.rsuLog(`additionalSchemaInfo[${schemaName}]: authoritative replace pruned ${before - tables.length} vanished table entr${before - tables.length === 1 ? 'y' : 'ies'}`);
            }
            continue;
          }
          if (!existing[schemaName]) existing[schemaName] = [];
          for (const table of tables) {
            const idx = existing[schemaName].findIndex((t) => t.TableName.toLowerCase() === table.TableName.toLowerCase());
            if (idx >= 0) existing[schemaName][idx] = table;
            else existing[schemaName].push(table);
          }
        }
      } catch {
        /* skip unparseable */
      }
    }

    mkdirSync(dirname(configFilePath), { recursive: true });
    writeFileSync(configFilePath, JSON.stringify(existing, null, 2), 'utf-8');
    this.rsuLog(`Wrote additionalSchemaInfo to ${configFilePath}`);
    return true;
  }

  /**
   * Resolve `${flyway:defaultSchema}` placeholders, split a migration script into dialect batches
   * (e.g. standalone `GO` lines on SQL Server), and chunk any oversized batch (>32 KB) into groups
   * of 25 top-level statements so bulk RSU migrations stay under client request timeouts without
   * splitting inside string literals, quoted identifiers, comments, or dollar-quoted blocks.
   */
  public static SplitMigrationBatches(
    sql: string,
    platform: DatabasePlatform,
    defaultSchema: string = rsuConfig.DefaultSchema,
    log?: (message: string) => void,
  ): string[] {
    const resolvedSQL = sql.replace(/\$\{flyway:defaultSchema\}/g, defaultSchema);

    // Primary split: standalone batch separator lines (SQL Server's `GO` SSMS convention;
    // PostgreSQL has no batch separator). Dialect-owned so `GO` inside string literals,
    // quoted identifiers, or comments never splits mid-token.
    const dialect = GetDialect(platform);
    const goBatches = dialect.SplitBatches(resolvedSQL);

    // Secondary chunking: bulk RSU migrations (e.g. Salesforce 1100+ tables)
    // can produce a single 1.7MB+ batch with ~17K ALTER TABLE statements
    // and zero GO separators. Sending that as ONE mssql request hits the
    // 30s client request timeout and the migration fails — even though the
    // SQL itself is valid and would run in a few minutes if chunked. Split
    // any oversized batch on statement boundaries (`;` followed by EOL) and
    // group into smaller batches. Each chunk gets its own ExecuteSQL call,
    // resetting the request-timeout clock.
    // Each ALTER TABLE on a wide table acquires a schema-modification lock.
    // Empirically, 200 ALTER TABLEs serially still exceeds mssql's 30s
    // client request timeout. 25 statements per chunk keeps each request
    // comfortably under the timeout. Threshold lowered to 32KB so chunking
    // engages aggressively.
    const STATEMENTS_PER_CHUNK = 25;
    const CHUNK_THRESHOLD_BYTES = 32 * 1024;
    const finalBatches: string[] = [];
    for (const batch of goBatches) {
      if (batch.length < CHUNK_THRESHOLD_BYTES) {
        finalBatches.push(batch);
        continue;
      }
      // Split on top-level statement-ending `;` + EOL while respecting string literals,
      // quoted identifiers, comments, and PostgreSQL dollar-quoted blocks (`DO $$…$$` / `$mj_dropviews$`).
      const statements = dialect.SplitStatements(batch);
      log?.(`  Oversized batch (${batch.length} chars, ${statements.length} statements) — chunking into groups of ${STATEMENTS_PER_CHUNK}`);
      for (let i = 0; i < statements.length; i += STATEMENTS_PER_CHUNK) {
        finalBatches.push(statements.slice(i, i + STATEMENTS_PER_CHUNK).join('\n'));
      }
    }
    return finalBatches;
  }

  /**
   * Execute the migration SQL against the database.
   * Delegates CLI tool selection to the DBExecProvider abstraction.
   */
  private async executeMigration(sql: string): Promise<boolean> {
    const finalBatches = RuntimeSchemaManager.SplitMigrationBatches(
      sql,
      this.platform,
      rsuConfig.DefaultSchema,
      (msg) => this.rsuLog(msg),
    );

    try {
      for (let i = 0; i < finalBatches.length; i++) {
        const batch = finalBatches[i];
        this.rsuLog(`  Executing batch ${i + 1}/${finalBatches.length} (${batch.length} chars)`);
        await this.getDBProvider().ExecuteSQL(batch, undefined, { isMutation: true, description: 'RSU migration' });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new RSUError('SQL_EXEC', msg);
    }

    return true;
  }

  /**
   * Run CodeGen programmatically.
   *
   * Writes a temporary .mjs script that imports CodeGenLib directly (bypassing
   * the oclif-based `mj` CLI which has heavy dependencies). The script:
   *   1. Loads dotenv/config for DB env vars
   *   2. Bootstraps class registrations via server-bootstrap-lite
   *   3. Initializes config from mj.config.cjs
   *   4. Runs full CodeGen pipeline (metadata + SQL + TypeScript generation)
   *
   * Override via RSU_CODEGEN_COMMAND env var for custom setups.
   */
  private async runCodeGen(): Promise<boolean> {
    // Prefer in-process CodeGen runner if injected (no child process, no filesystem deps)
    if (this._codeGenRunner) {
      this.rsuLog('Running CodeGen in-process');
      const success = await this._codeGenRunner.RunInProcess(false);
      if (!success) {
        throw new RSUError('CODEGEN', 'In-process CodeGen failed');
      }
      return true;
    }

    // Fallback: shell out to a temp script (legacy approach for environments without injection)
    this.rsuLog('No in-process CodeGen runner — falling back to child process');
    const { execAsync } = await this.getExecAsync();
    const { writeFileSync, unlinkSync } = await import('node:fs');
    const codegenDir = rsuConfig.CodeGenDir;
    const timeoutMs = rsuConfig.CodeGenTimeoutMs;

    // The child resolves additionalSchemaInfo on its own, from its own cwd. Pin it to the file
    // this process just wrote so the two cannot diverge (#5858).
    const childEnv: NodeJS.ProcessEnv = { ...this.buildChildEnv(), RSU_ADDITIONAL_SCHEMA_INFO_PATH: this.AdditionalSchemaInfoPath };

    const customCmd = rsuConfig.CodeGenCommand;
    if (customCmd) {
      await execAsync(`cd "${codegenDir}" && ${customCmd}`, { timeout: timeoutMs, env: childEnv });
      return true;
    }

    // Write a temp .mjs script inside the codegen dir so Node module resolution
    // can find dotenv, codegen-lib, etc. from node_modules
    const tmpScript = `${codegenDir}/.rsu_codegen_${Date.now()}.mjs`;
    const scriptContent = [
      "import 'dotenv/config';",
      "await import('@memberjunction/server-bootstrap-lite/mj-class-registrations');",
      "const { initializeConfig, runMemberJunctionCodeGeneration } = await import('@memberjunction/codegen-lib');",
      'initializeConfig(process.cwd());',
      'await runMemberJunctionCodeGeneration(false);',
    ].join('\n');
    writeFileSync(tmpScript, scriptContent, 'utf-8');

    try {
      // Exit code 0 = success. No stdout string matching needed.
      await execAsync(`cd "${codegenDir}" && node "${tmpScript}"`, { timeout: timeoutMs, env: childEnv });
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('not found') || msg.includes('ENOENT') || msg.includes('MODULE_NOT_FOUND')) {
        throw new RSUError(
          'CODEGEN_NOT_AVAILABLE',
          `CodeGen not available. Ensure @memberjunction/codegen-lib and @memberjunction/server-bootstrap-lite are built. Error: ${msg.substring(0, 300)}`,
        );
      }
      throw new RSUError('CODEGEN_FAILED', `CodeGen failed: ${msg.substring(0, 500)}`);
    } finally {
      try {
        unlinkSync(tmpScript);
      } catch {
        /* best-effort cleanup */
      }
    }
  }

  /**
   * Throws when any affected table has no entity after CodeGen, listing the missing tables.
   * Reads the Entity table directly: the in-memory metadata is not refreshed until restart.
   */
  private async verifyEntitiesExist(affectedTables: string[]): Promise<void> {
    if (affectedTables.length === 0) return;
    const provider = this.getDBProvider();
    const d = this.dialect;
    const schemas = [...new Set(affectedTables.filter((t) => t.includes('.')).map((t) => t.split('.')[0]))];
    const schemaFilter = schemas.length > 0
      ? ` WHERE ${d.QuoteIdentifier('SchemaName')} IN (${schemas.map((_, i) => d.ParameterPlaceholder(i)).join(', ')})`
      : '';
    const sql =
      `SELECT ${d.QuoteIdentifier('SchemaName')}, ${d.QuoteIdentifier('BaseTable')} ` +
      `FROM ${d.QuoteSchema(provider.MJCoreSchemaName, 'Entity')}${schemaFilter}`;
    const rows = await provider.ExecuteSQL<{ SchemaName: string; BaseTable: string }>(
      sql,
      schemas.length > 0 ? schemas : undefined,
      { description: 'RSU post-CodeGen entity check' },
    );
    const missing = FindTablesWithoutEntities(affectedTables, rows);
    if (missing.length > 0) {
      throw new RSUError(
        'CODEGEN_NO_ENTITIES',
        `CodeGen completed but created no entity for ${missing.length} of ${affectedTables.length} table(s): ${missing.join(', ')}. ` +
          `Check that additionalSchemaInfo (${this.AdditionalSchemaInfoPath}) declares a primary key for each table and that CodeGen reads the same file.`,
      );
    }
    this.rsuLog(`Verified an entity exists for all ${affectedTables.length} affected table(s)`);
  }

  /**
   * Compile affected TypeScript packages after CodeGen.
   *
   * Uses turbo to build the specified packages. Turbo handles the full
   * dependency graph and caches unchanged packages automatically.
   *
   * Default targets: MJCoreEntities, MJServer, MJAPI (the primary CodeGen outputs).
   * Override via RSU_COMPILE_PACKAGES (comma-separated npm package names).
   *
   * Set RSU_COMPILE_COMMAND to override the entire build command (e.g. for
   * environments without turbo).
   */
  /**
   * V8 old-space ceiling to hand a build child, in MB.
   *
   * Derived from the memory free AT THE MOMENT THE STEP RUNS, which beats any constant chosen
   * at deploy time: by this point the API's real usage is a measurement rather than a guess,
   * and it is the API's real usage that decides what is left for the child.
   */
  private resolveChildHeapMB(): number {
    const configured = rsuConfig.CompileHeapMB;
    if (configured) return configured;
    const freeMB = Math.floor(nodeOS.freemem() / (1024 * 1024));
    const candidate = Math.floor(freeMB * CHILD_HEAP_FREE_FRACTION);
    return Math.min(MAX_CHILD_HEAP_MB, Math.max(MIN_CHILD_HEAP_MB, candidate));
  }

  /**
   * Environment for a CodeGen or compile child, with THIS process's heap ceiling replaced by one
   * sized for a process that runs ALONGSIDE it rather than instead of it. See the
   * child-heap-containment note at the top of this file for what inheriting it costs.
   *
   * Only `--max-old-space-size` is rewritten; every other `NODE_OPTIONS` flag the host set is
   * preserved, because some of them (module resolution, loaders) are load-bearing for the build.
   */
  private buildChildEnv(): NodeJS.ProcessEnv {
    const heapMB = this.resolveChildHeapMB();
    const inherited = process.env.NODE_OPTIONS ?? '';
    const withoutHeap = inherited.replace(/--max-old-space-size=\d+/g, '').replace(/\s+/g, ' ').trim();
    const nodeOptions = `${withoutHeap} --max-old-space-size=${heapMB}`.trim();
    this.rsuLog(`[RSU] build child heap ceiling: ${heapMB} MB (inherited NODE_OPTIONS: "${inherited || '(unset)'}")`);
    return { ...process.env, NODE_OPTIONS: nodeOptions };
  }

  private async compileTypeScript(): Promise<boolean> {
    const codegenDir = rsuConfig.CodeGenDir;
    const timeoutMs = rsuConfig.CompileTimeoutMs;
    const startedAt = Date.now();
    const elapsedSec = () => Math.round((Date.now() - startedAt) / 1000);

    // A compile is minutes of silence from a process that is also the API. Say so, with the elapsed
    // time against the budget, so the pm2 log an incident gets read from can distinguish "compiling"
    // from "hung" — on the sandbox the only record of a 40-minute compile was its failure line.
    const heartbeat = setInterval(
      () => this.rsuLog(`CompileTypeScript still running — ${elapsedSec()}s elapsed of a ${Math.round(timeoutMs / 1000)}s budget`),
      rsuConfig.CompileHeartbeatMs,
    );
    heartbeat.unref?.();
    try {
      // A full-command override is honoured as-is, but it goes through the same killable runner: the
      // override exists precisely because the default command was starving small boxes, and the
      // replacement must be no harder to stop.
      const compileCmd = rsuConfig.CompileCommand ?? this.defaultCompileCommand();
      await this.runCommandInOwnProcessGroup(`cd "${codegenDir}" && ${compileCmd}`, { timeoutMs, env: this.buildChildEnv() });
      this.rsuLog(`CompileTypeScript completed in ${elapsedSec()}s`);
      return true;
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * The turbo invocation the compile step uses when nothing overrides it.
   *
   * `--concurrency` is the load-bearing part: without it turbo builds every filtered package at once,
   * which is three `tsc` processes on a 2 vCPU / 4 GB instance that is simultaneously serving the API.
   * See {@link RSUConfig.CompileConcurrency}.
   */
  private defaultCompileCommand(): string {
    const defaultPackages = '@memberjunction/core-entities,@memberjunction/server,mj_api';
    const envPackages = rsuConfig.CompilePackages;
    const rawPackages = envPackages !== undefined ? envPackages : defaultPackages;
    const filterArgs = rawPackages
      .split(',')
      .map((pkg) => pkg.trim())
      .filter((pkg) => pkg.length > 0)
      .map((pkg) => `--filter="${pkg}"`)
      .join(' ');
    return `npx turbo build ${filterArgs} --concurrency=${rsuConfig.CompileConcurrency}`;
  }

  /**
   * Runs a shell command in its OWN process group, and kills the whole group if it exceeds its
   * timeout.
   *
   * Why this exists rather than `execAsync(cmd, { timeout })`: `promisify(exec)`'s timeout signals the
   * `/bin/sh` it spawned, NOT the process tree beneath it, and the promise it returns does not settle
   * until every pipe closes. A `turbo build` that outran its timeout therefore kept its `tsc` children
   * alive AND left the pipeline awaiting a promise that would never resolve — a 300-second budget that
   * ran for 40 minutes and ended only when a deploy replaced the release directory underneath it
   * (MJ-RUN-33). The timeout was decorative.
   *
   * Three properties make it real:
   *  - `detached: true` puts the child in a new process group whose id IS the child's pid, so
   *    `process.kill(-pid, …)` reaches every descendant — the shell, turbo, and each `tsc`.
   *  - SIGTERM first, SIGKILL after {@link RSUConfig.CommandKillGraceMs}, so a child that ignores the
   *    polite signal still loses the CPU.
   *  - the promise REJECTS as soon as the kill is issued, rather than waiting for pipes that a wedged
   *    child may never close. Not settling was half the defect.
   *
   * Windows has no process groups in this sense; there the child is killed directly.
   */
  private runCommandInOwnProcessGroup(
    command: string,
    opts: { timeoutMs: number; maxBuffer?: number; env?: NodeJS.ProcessEnv },
  ): Promise<{ stdout: string; stderr: string }> {
    const maxBuffer = opts.maxBuffer ?? 50 * 1024 * 1024; // 50 MB — build output is verbose
    const posix = process.platform !== 'win32';
    return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = childProcess.spawn(command, {
        shell: true,
        detached: posix,
        stdio: ['ignore', 'pipe', 'pipe'],
        // The per-child heap ceiling (buildChildEnv) — a compile run through this runner must not lose it.
        env: opts.env ?? process.env,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (stdout.length < maxBuffer) stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        if (stderr.length < maxBuffer) stderr += String(chunk);
      });

      const killGroup = (signal: NodeJS.Signals): void => {
        try {
          if (posix && child.pid !== undefined) process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch {
          /* already gone — nothing to signal */
        }
      };
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      // The SIGKILL escalation, armed only when the timeout fires; cleared once the child has
      // actually closed so it never fires at a process group that is already gone.
      let hardKill: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        killGroup('SIGTERM');
        hardKill = setTimeout(() => killGroup('SIGKILL'), rsuConfig.CommandKillGraceMs);
        hardKill.unref?.();
        settle(() =>
          reject(
            new RSUError(
              'COMMAND_TIMEOUT',
              `Command exceeded its ${opts.timeoutMs}ms timeout and its process group was killed: ${command}` +
                (stderr ? ` — last stderr: ${stderr.slice(-500)}` : ''),
            ),
          ),
        );
      }, opts.timeoutMs);
      timer.unref?.();

      child.on('error', (err) => settle(() => reject(err)));
      child.on('close', (code, signal) => {
        if (hardKill) clearTimeout(hardKill);
        if (code === 0) settle(() => resolve({ stdout, stderr }));
        else settle(() => reject(new RSUError('COMMAND_FAILED', `Command failed (exit ${code ?? signal}): ${command}\n${stderr.slice(-2000)}`)));
      });
    });
  }

  /**
   * Restart MJAPI via PM2.
   *
   * If MJAPI isn't currently managed by PM2, starts it using the ecosystem
   * config. After restart, polls the GraphQL endpoint until the server is
   * ready to accept requests.
   */
  private async restartMJAPI(): Promise<boolean> {
    const { execAsync } = await this.getExecAsync();

    // Allow custom restart command via RSU_RESTART_COMMAND env var.
    // Useful for environments that don't use PM2 (Docker, systemd, Azure Container Apps, etc.)
    const customCmd = rsuConfig.RestartCommand;
    if (customCmd) {
      this.rsuLog(`Using custom restart command: ${customCmd}`);
      try {
        await execAsync(customCmd, { timeout: 30_000 });
      } catch {
        // Expected: restart may kill the current process
        this.rsuLog('Custom restart command completed or process was recycled — treating as success');
        return true;
      }
      return this.waitForMJAPI();
    }

    // Default: PM2-based restart
    const workDir = rsuConfig.WorkDir;
    const processName = rsuConfig.PM2ProcessName;

    // When running inside the MJAPI process that PM2 manages, `pm2 restart`
    // sends SIGINT to THIS process. We will die before execAsync resolves.
    // That's fine — the pending-work rows were already committed to
    // `MJ: RSU Pending Works` before this step, and the newly restarted process
    // picks them up on boot.
    //
    // Strategy: fire the restart command, catch the inevitable rejection
    // (our process gets killed mid-flight), and return true. If the process
    // somehow survives (e.g. running outside PM2), poll until MJAPI is ready.
    const isManaged = await this.isPM2ProcessRunning(processName);

    try {
      if (isManaged) {
        await execAsync(`pm2 restart ${processName}`, { timeout: 30_000 });
      } else {
        await execAsync(`cd "${workDir}" && pm2 start ecosystem.config.cjs`, { timeout: 30_000 });
      }
    } catch {
      // Expected: pm2 restart killed us and we caught the signal, OR
      // the command timed out because the process recycled. Either way,
      // the restart was issued — the new process handles the rest.
      this.rsuLog('pm2 restart command completed or process was recycled — treating as success');
      return true;
    }

    // If we're still alive (running outside PM2, or PM2 didn't kill us),
    // poll the endpoint to confirm the server is healthy.
    return this.waitForMJAPI();
  }

  /**
   * Check if a PM2 process exists (running or stopped).
   */
  private async isPM2ProcessRunning(processName: string): Promise<boolean> {
    const { execAsync } = await this.getExecAsync();
    try {
      const { stdout } = await execAsync(`pm2 jlist`, { timeout: 10_000 });
      const processes: Array<{ name: string }> = JSON.parse(stdout);
      return processes.some((p) => p.name === processName);
    } catch {
      return false;
    }
  }

  /**
   * Poll the MJAPI GraphQL endpoint until the server responds.
   * Uses a simple GET to the server root — Apollo Server returns a landing
   * page or 400 (both indicate the server is up and accepting connections).
   */
  private async waitForMJAPI(): Promise<boolean> {
    const maxWaitMs = 120_000; // 2 minutes — MJAPI can be slow to start
    const startTime = Date.now();
    const port = process.env.GRAPHQL_PORT || '4000';
    const url = `http://localhost:${port}/`;

    while (Date.now() - startTime < maxWaitMs) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
        // Any HTTP response means the server is up
        await response.body?.cancel().catch(() => { /* nothing to drain */ });
        if (response.status < 500) return true;
      } catch {
        /* server not ready yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }

    throw new RSUError('RESTART_TIMEOUT', `MJAPI did not become healthy within ${maxWaitMs / 1000}s on port ${port}`);
  }

  // ─── Phase 2: Git Integration (@octokit/rest — pure HTTP, no shell-outs) ─

  /**
   * Git commit for a CodeGen cycle batch — commits all migration files,
   * CodeGen outputs, and metadata from all requests in the batch.
   * Returns the branch name on success.
   *
   * Uses Octokit GitHub API exclusively — no shell-outs, no git binary dependency.
   * Works in any environment: local dev, Docker, Azure, CI/CD.
   */
  private async gitCommitAndPRForCycle(migrationFilePaths: string[], affectedTables: string[], description: string): Promise<string> {
    return this.gitCommitAndPRViaAPI(migrationFilePaths, affectedTables, description);
  }

  /**
   * Git commit and PR using Octokit GitHub API exclusively.
   * For Docker/CI environments without a local `.git` directory.
   */
  private async gitCommitAndPRViaAPI(migrationFilePaths: string[], affectedTables: string[], description: string): Promise<string> {
    const octokit = await this.createOctokit();
    const { owner, repo } = this.resolveGitHubOwnerRepo();
    const branchName = this.generateBranchName(affectedTables);
    const baseBranch = rsuConfig.GitTargetBranch;

    this.rsuLog(`Octokit-only mode: creating branch "${branchName}" from "${baseBranch}"`);

    const baseSha = await this.apiGetBranchSha(octokit, owner, repo, baseBranch);
    await this.apiCreateBranch(octokit, owner, repo, branchName, baseSha);

    const filesToCommit = await this.collectAllRSUFiles(migrationFilePaths);
    this.rsuLog(`Collected ${filesToCommit.length} file(s) to commit via API`);

    const treeSha = await this.apiCreateTreeFromFiles(octokit, owner, repo, baseSha, filesToCommit);
    const tables = affectedTables.join(', ');
    const commitMsg = `RSU: ${description}\n\nTables affected: ${tables}\nGenerated by Runtime Schema Update pipeline`;
    const commitSha = await this.apiCreateCommit(octokit, owner, repo, commitMsg, treeSha, baseSha);
    await this.apiUpdateBranchRef(octokit, owner, repo, branchName, commitSha);

    await this.apiCreatePullRequest(octokit, owner, repo, branchName, baseBranch, migrationFilePaths, tables, description);

    return branchName;
  }

  /**
   * Resolve GitHub owner/repo from RSU_GITHUB_REPO env var or by parsing the git remote URL.
   * In Octokit-only mode, RSU_GITHUB_REPO is required since there's no local git remote.
   */
  private resolveGitHubOwnerRepo(): { owner: string; repo: string } {
    const envRepo = rsuConfig.GitHubRepo;
    if (envRepo) {
      const parts = envRepo.split('/');
      if (parts.length === 2 && parts[0].length > 0 && parts[1].length > 0) {
        return { owner: parts[0], repo: parts[1] };
      }
      throw new RSUError('CONFIG', `RSU_GITHUB_REPO must be in "owner/repo" format, got: "${envRepo}"`);
    }
    throw new RSUError('CONFIG', 'No local .git directory and RSU_GITHUB_REPO is not set. Set RSU_GITHUB_REPO=owner/repo for Octokit-only mode.');
  }

  /** Get the SHA of the tip of a branch via Octokit. */
  private async apiGetBranchSha(octokit: Octokit, owner: string, repo: string, branch: string): Promise<string> {
    const { data } = await octokit.git.getRef({ owner, repo, ref: `heads/${branch}` });
    return data.object.sha;
  }

  /** Create a new branch ref via Octokit. */
  private async apiCreateBranch(octokit: Octokit, owner: string, repo: string, branch: string, sha: string): Promise<void> {
    await octokit.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha });
  }

  /**
   * Build a git tree from files via Octokit using inline content.
   * This sends all files in a single createTree call instead of
   * N+1 individual createBlob calls, avoiding GitHub's secondary rate limit.
   *
   * Files > 1 MB fall back to createBlob (GitHub rejects inline content above that).
   */
  private async apiCreateTreeFromFiles(
    octokit: Octokit,
    owner: string,
    repo: string,
    baseTreeSha: string,
    files: Array<{ repoPath: string; absolutePath: string }>,
  ): Promise<string> {
    const { readFileSync } = await import('node:fs');
    const INLINE_LIMIT = 1_000_000; // 1 MB

    type TreeItem = { path: string; mode: '100644'; type: 'blob'; content?: string; sha?: string };
    const treeItems: TreeItem[] = [];
    let blobCount = 0;

    for (const file of files) {
      const buf = readFileSync(file.absolutePath);
      if (buf.length <= INLINE_LIMIT) {
        treeItems.push({ path: file.repoPath, mode: '100644', type: 'blob', content: buf.toString('utf-8') });
      } else {
        // Large file — must create blob separately
        const { data: blob } = await octokit.git.createBlob({
          owner,
          repo,
          content: buf.toString('base64'),
          encoding: 'base64',
        });
        treeItems.push({ path: file.repoPath, mode: '100644', type: 'blob', sha: blob.sha });
        blobCount++;
      }
    }

    this.rsuLog(`Creating tree: ${treeItems.length} file(s) (${treeItems.length - blobCount} inline, ${blobCount} blob)`);

    const { data: tree } = await octokit.git.createTree({
      owner,
      repo,
      base_tree: baseTreeSha,
      tree: treeItems,
    });
    return tree.sha;
  }

  /** Create a commit via Octokit. Returns the commit SHA. */
  private async apiCreateCommit(octokit: Octokit, owner: string, repo: string, message: string, treeSha: string, parentSha: string): Promise<string> {
    const commitParams: Parameters<Octokit['git']['createCommit']>[0] = {
      owner,
      repo,
      message,
      tree: treeSha,
      parents: [parentSha],
    };

    const userName = rsuConfig.GitUserName;
    const userEmail = rsuConfig.GitUserEmail;
    if (userName && userEmail) {
      commitParams.author = { name: userName, email: userEmail, date: new Date().toISOString() };
    }

    const { data: commit } = await octokit.git.createCommit(commitParams);
    return commit.sha;
  }

  /** Update a branch ref to point to a new commit SHA via Octokit. */
  private async apiUpdateBranchRef(octokit: Octokit, owner: string, repo: string, branch: string, sha: string): Promise<void> {
    await octokit.git.updateRef({ owner, repo, ref: `heads/${branch}`, sha });
  }

  /** Create a PR via Octokit (API-only mode). */
  private async apiCreatePullRequest(
    octokit: Octokit,
    owner: string,
    repo: string,
    head: string,
    base: string,
    migrationFilePaths: string[],
    tables: string,
    description: string,
  ): Promise<void> {
    const title = `RSU: ${description}`.substring(0, 70);
    const body = this.buildPRBody(tables, migrationFilePaths.length);
    await octokit.pulls.create({ owner, repo, title, body, base, head });
  }

  // ─── File Collection for API Mode ───────────────────────────────

  /**
   * Collect all RSU-produced files that should be committed.
   * Returns objects with both the absolute path (for reading) and
   * the repo-relative path (for the git tree).
   */
  /** Check if a path is gitignored by asking git. */
  private isGitIgnored(absPath: string, workDir: string): boolean {
    const { execSync } = childProcess;
    try {
      execSync(`git check-ignore -q "${absPath}"`, { cwd: workDir, timeout: 5_000 });
      return true; // exit 0 = ignored
    } catch {
      return false; // exit 1 = not ignored
    }
  }

  private async collectAllRSUFiles(migrationFilePaths: string[]): Promise<Array<{ repoPath: string; absolutePath: string }>> {
    const { existsSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const workDir = resolve(rsuConfig.WorkDir);
    const files: Array<{ repoPath: string; absolutePath: string }> = [];

    // Migration files
    for (const filePath of migrationFilePaths) {
      if (filePath && existsSync(filePath)) {
        files.push({ repoPath: this.toRepoRelativePath(filePath, workDir), absolutePath: filePath });
      }
    }

    // AdditionalSchemaInfo
    const schemaInfoPath = this.AdditionalSchemaInfoPath;
    if (existsSync(schemaInfoPath)) {
      files.push({ repoPath: this.toRepoRelativePath(schemaInfoPath, workDir), absolutePath: schemaInfoPath });
    }

    // CodeGen output directories — skip gitignored dirs (SQL build artifacts, schema dumps)
    for (const outputPath of this._codeGenOutputPaths) {
      const absOutputPath = resolve(workDir, outputPath);
      if (!existsSync(absOutputPath)) continue;

      if (this.isGitIgnored(absOutputPath, workDir)) {
        this.rsuLog(`Skipping gitignored CodeGen output: ${outputPath}`);
        continue;
      }

      const collected = await this.collectFilesRecursively(absOutputPath);
      for (const absFile of collected) {
        files.push({ repoPath: this.toRepoRelativePath(absFile, workDir), absolutePath: absFile });
      }
    }

    this.rsuLog(`Collected ${files.length} file(s) to commit via API`);
    return files;
  }

  /** Convert an absolute path to a repo-relative path (forward slashes). */
  private toRepoRelativePath(absolutePath: string, workDir: string): string {
    const { resolve, relative } = nodePath;
    const resolved = resolve(absolutePath);
    return relative(workDir, resolved).replace(/\\/g, '/');
  }

  /** Recursively collect all files in a directory. */
  private async collectFilesRecursively(dirPath: string): Promise<string[]> {
    const { readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const results: string[] = [];

    const entries = readdirSync(dirPath);
    for (const entry of entries) {
      const fullPath = join(dirPath, entry);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        const nested = await this.collectFilesRecursively(fullPath);
        results.push(...nested);
      } else if (stat.isFile()) {
        results.push(fullPath);
      }
    }

    return results;
  }

  /** Build the PR body markdown. */
  private buildPRBody(tables: string, migrationFileCount: number): string {
    return [
      '## Runtime Schema Update',
      '',
      `**Tables affected:** ${tables}`,
      `**Migration files:** ${migrationFileCount}`,
      '',
      '### What changed',
      '- Migration SQL executed against the database',
      '- CodeGen re-generated entity metadata, TypeScript classes, and SQL objects',
      '- MJAPI restarted with updated schema',
      '',
      '### Generated by',
      'Runtime Schema Update (RSU) pipeline — auto-generated PR.',
    ].join('\n');
  }

  /**
   * An authenticated Octokit instance: a plain token when one is set, otherwise a token minted from
   * the GitHub App the process was deployed with (GITHUB_APP_ID / _INSTALLATION_ID / _PRIVATE_KEY —
   * the same names the feedback resolver reads), scoped to the one repository this pipeline commits
   * to. Until this fallback existed every App-deployed workspace ended this step with "GitHub token
   * not found", and because the step is non-fatal the migration and generated code it had just
   * produced lived only on the box, where the next deploy discarded them.
   */
  private async createOctokit(): Promise<Octokit> {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) {
      return new Octokit({ auth: token });
    }
    const app = ReadGitHubAppCredentials();
    if (!app) {
      throw new RSUError(
        'GIT',
        'GitHub credentials not found. Set GITHUB_TOKEN/GH_TOKEN, or GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + GITHUB_APP_PRIVATE_KEY (the App the deploy installs) for PR creation.',
      );
    }
    const { repo } = this.resolveGitHubOwnerRepo();
    const installationToken = await MintInstallationToken(new Octokit(), app, repo);
    this.rsuLog(`GitHub App ${app.AppId}: minted an installation token scoped to "${repo}"`);
    return new Octokit({ auth: installationToken });
  }

  /**
   * Generate a branch name from affected table names.
   * Format: rsu/{YYYYMMDDHHmm}-{table-slugs}
   */
  private generateBranchName(affectedTables: string[]): string {
    const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const tableSlug = affectedTables
      .slice(0, 3)
      .map((t) => t.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase())
      .join('-');
    return `rsu/${timestamp}-${tableSlug}`;
  }

  // ─── DB-Backed Mutex (Multi-Instance Safety) ──────────────────

  /** Whether the DB-backed lock is enabled via RSU_DB_LOCK_ENABLED=1. */
  private get IsDBLockEnabled(): boolean {  // case-violation-ok-legacy-back-compat: reached by bracket access outside the declaring class, where a same-named key on an unrelated object is indistinguishable
    return rsuConfig.IsDBLockEnabled;
  }

  /**
   * Try to acquire a DB-backed lock by inserting a row into the RSULock table.
   * Uses SQLDialect for DDL generation and DBExecProvider for CLI execution.
   * Returns true if the lock was acquired, false if another instance holds it.
   */
  private async acquireDBLock(): Promise<boolean> {
    try {
      const defaultSchema = rsuConfig.DefaultSchema;
      const lockId = `rsu-${process.pid}-${Date.now()}`;
      this._dbLockId = lockId;

      const sql = this.buildAcquireLockSQL(defaultSchema, lockId);
      await this.getDBProvider().ExecuteSQL(sql, undefined, { isMutation: true, description: 'RSU lock acquire' });
      // If no exception, lock was acquired (signal would have been a RAISERROR that throws)
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      // Check if the error is our lock-held signal
      if (msg.includes(RSU_LOCK_HELD_SIGNAL)) {
        return false;
      }
      // Other errors — fall through to in-memory only
      return true;
    }
  }

  private _dbLockId: string | null = null;

  /**
   * Release the DB-backed lock by deleting the lock row.
   */
  private async releaseDBLock(): Promise<void> {
    if (!this._dbLockId) return;

    try {
      const d = this.dialect;
      const defaultSchema = rsuConfig.DefaultSchema;
      const quotedTable = d.QuoteSchema(defaultSchema, 'RSULock');
      const sql = `DELETE FROM ${quotedTable} WHERE LockID = '${this._dbLockId}';`;
      await this.getDBProvider().ExecuteSQL(sql, undefined, { isMutation: true, description: 'RSU lock release' });
      this._dbLockId = null;
    } catch {
      /* best-effort release */
    }
  }

  // ─── Audit Logging ──────────────────────────────────────────────

  /**
   * Write an audit log entry for a pipeline run to the RSUAuditLog table.
   *
   * This is called automatically at the end of RunPipeline() if the DB
   * is available and RSU_AUDIT_LOG_ENABLED is not explicitly '0'.
   */
  private async writeAuditLog(input: RSUPipelineInput, result: RSUPipelineResult): Promise<void> {
    if (!rsuConfig.IsAuditLogEnabled) return;

    try {
      const defaultSchema = rsuConfig.DefaultSchema;
      // Ensure audit table exists (no user input, safe as string DDL)
      const createTableSQL = this.buildAuditTableDDL(defaultSchema);
      await this.getDBProvider().ExecuteSQL(createTableSQL, undefined, { isMutation: true, description: 'RSU audit table DDL' });
      // Parameterized INSERT for all string values
      await this.writeAuditInsert(defaultSchema, input, result);
    } catch {
      /* Audit logging is best-effort — don't fail the pipeline */
    }
  }

  // ─── Platform Abstraction ────────────────────────────────────────

  /** Resolve the database platform from environment configuration. */
  private get platform(): DatabasePlatform {
    const platform = (process.env.DB_PLATFORM || 'sqlserver').toLowerCase();
    if (platform !== 'sqlserver' && platform !== 'postgresql') {
      throw new RSUError('CONFIG', `Unsupported DB_PLATFORM: "${platform}". Must be "sqlserver" or "postgresql".`);
    }
    return platform as DatabasePlatform;
  }

  /** Get the SQLDialect for the configured platform (SQL generation). */
  private get dialect() {
    return GetDialect(this.platform);
  }

  /** Get the database provider for DDL operations. Prefers the dedicated DDL provider if set. */
  private getDBProvider(): DatabaseProviderBase {
    const provider = this._ddlProvider ?? Metadata.Provider;
    if (!provider || !('ExecuteSQL' in provider)) {
      throw new RSUError('CONFIG', 'MJ data provider is not initialized. RSU requires a running MJAPI with a configured database provider.');
    }
    return provider as DatabaseProviderBase;
  }

  // ─── DDL Generation (dialect-driven, zero platform checks) ──────

  /**
   * Generate SQL to create the RSULock table (if not exists), clean expired locks,
   * and attempt to acquire the lock.
   */
  private buildAcquireLockSQL(schema: string, lockId: string): string {
    const d = this.dialect;
    const quotedTable = d.QuoteSchema(schema, 'RSULock');
    const utcNow = d.CurrentTimestampUTC();
    const varchar200 = d.MapDataTypeToString('NVARCHAR', 200);
    const timestampType = d.MapDataTypeToString('DATETIMEOFFSET');
    const expiryDefault = d.DateAddExpression('MINUTE', 30, utcNow);

    const columnsDDL = [
      `    LockID ${varchar200} NOT NULL,`,
      `    AcquiredAt ${timestampType} NOT NULL DEFAULT ${utcNow},`,
      `    ExpiresAt ${timestampType} NOT NULL DEFAULT ${expiryDefault},`,
      `    CONSTRAINT PK_RSULock PRIMARY KEY (LockID)`,
    ].join('\n');

    const createTable = d.CreateTableIfNotExistsDDL(schema, 'RSULock', columnsDDL);
    const cleanExpired = `DELETE FROM ${quotedTable} WHERE ExpiresAt < ${utcNow};`;
    const acquireLock = d.ConditionalBlock(
      `(SELECT COUNT(*) FROM ${quotedTable}) = 0`,
      `INSERT INTO ${quotedTable} (LockID) VALUES ('${lockId}')`,
      d.RaiseSignalSQL(RSU_LOCK_HELD_SIGNAL),
    );

    return [createTable, '-- Clean up expired locks', cleanExpired, '-- Try to acquire lock', acquireLock].join('\n');
  }

  /** Generate SQL to create the RSUAuditLog table if it doesn't exist. */
  private buildAuditTableDDL(schema: string): string {
    const d = this.dialect;
    const intType = d.MapDataTypeToString('INT');
    const autoIncrement = d.AutoIncrementPKExpression();
    const varchar500 = d.MapDataTypeToString('NVARCHAR', 500);
    const varchar200 = d.MapDataTypeToString('NVARCHAR', 200);
    const varchar100 = d.MapDataTypeToString('NVARCHAR', 100);
    const textType = d.MapDataTypeToString('NVARCHAR', -1);
    const boolType = d.MapDataTypeToString('BIT');
    const timestampType = d.MapDataTypeToString('DATETIMEOFFSET');
    const utcNow = d.CurrentTimestampUTC();
    const boolDefault0 = d.BooleanLiteral(false);

    const columnsDDL = [
      `    ID ${intType} ${autoIncrement} NOT NULL,`,
      `    Description ${varchar500} NOT NULL,`,
      `    AffectedTables ${textType} NULL,`,
      `    Success ${boolType} NOT NULL,`,
      `    APIRestarted ${boolType} NOT NULL DEFAULT ${boolDefault0},`,
      `    GitCommitSuccess ${boolType} NOT NULL DEFAULT ${boolDefault0},`,
      `    BranchName ${varchar200} NULL,`,
      `    MigrationFilePath ${varchar500} NULL,`,
      `    ErrorMessage ${textType} NULL,`,
      `    ErrorStep ${varchar100} NULL,`,
      `    StepsJSON ${textType} NULL,`,
      `    TotalDurationMs ${intType} NULL,`,
      `    RunAt ${timestampType} NOT NULL DEFAULT ${utcNow},`,
      `    CONSTRAINT PK_RSUAuditLog PRIMARY KEY (ID)`,
    ].join('\n');

    return d.CreateTableIfNotExistsDDL(schema, 'RSUAuditLog', columnsDDL);
  }

  /**
   * Write the audit log INSERT using parameterized query to prevent SQL injection.
   * The CREATE TABLE DDL runs separately (no user input, safe as-is).
   */
  private async writeAuditInsert(schema: string, input: RSUPipelineInput, result: RSUPipelineResult): Promise<void> {
    const d = this.dialect;
    const quotedTable = d.QuoteSchema(schema, 'RSUAuditLog');
    const totalMs = result.Steps.reduce((sum, s) => sum + s.DurationMs, 0);
    const stepsJson = JSON.stringify(result.Steps).substring(0, 8000);
    const boolTrue = d.BooleanLiteral(true);
    const boolFalse = d.BooleanLiteral(false);

    // Use parameterized query for all string values to prevent injection
    const p = (i: number) => d.ParameterPlaceholder(i);
    const sql = [
      `INSERT INTO ${quotedTable}`,
      `  (Description, AffectedTables, Success, APIRestarted, GitCommitSuccess, BranchName, MigrationFilePath, ErrorMessage, ErrorStep, StepsJSON, TotalDurationMs)`,
      `VALUES (`,
      `  ${p(0)}, ${p(1)},`,
      `  ${result.Success ? boolTrue : boolFalse},`,
      `  ${result.APIRestarted ? boolTrue : boolFalse},`,
      `  ${result.GitCommitSuccess ? boolTrue : boolFalse},`,
      `  ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)},`,
      `  ${totalMs}`,
      `);`,
    ].join('\n');

    const params: Array<string | null> = [
      input.Description,
      input.AffectedTables.join(', '),
      result.BranchName ?? null,
      result.MigrationFilePath ?? null,
      result.ErrorMessage?.substring(0, 4000) ?? null,
      result.ErrorStep ?? null,
      stepsJson,
    ];

    await this.getDBProvider().ExecuteSQL(sql, params, { isMutation: true, description: 'RSU audit log insert' });
  }

  // ─── Helpers ─────────────────────────────────────────────────────

  /** Build a failed RSUPipelineResult for early-exit scenarios (validation, lock). */
  private buildFailedResult(_input: RSUPipelineInput, failedStep: string, steps: RSUPipelineStep[]): RSUPipelineResult {
    const failMsg = steps.find((s) => s.Name === failedStep && s.Status === 'failed')?.Message ?? `Failed at ${failedStep}`;
    return {
      Success: false,
      APIRestarted: false,
      GitCommitSuccess: false,
      Steps: [...steps],
      ErrorMessage: failMsg,
      ErrorStep: failedStep,
    };
  }

  private buildBatchResult(results: RSUPipelineResult[]): RSUPipelineBatchResult {
    const successCount = results.filter((r) => r.Success).length;
    const failureCount = results.length - successCount;
    this.rsuLog(`Pipeline batch finished — ${successCount} succeeded, ${failureCount} failed, ${results.length} total`);
    for (const r of results) {
      const status = r.Success ? '✓' : '✗';
      this.rsuLog(`  ${status} ${r.MigrationFilePath ?? '(no file)'} — ${r.Steps.map((s) => `${s.Name}:${s.Status}`).join(', ')}`);
    }
    this.rsuLog(`═══════════════════════════════════════════════════`);
    return {
      Results: results,
      SuccessCount: successCount,
      FailureCount: failureCount,
      TotalCount: results.length,
    };
  }

  /**
   * Returns the complete set of schema names this instance will block in DDL.
   *
   * Always includes `__mj` (the MemberJunction system schema, never modifiable).
   * Also includes any additional schemas configured via the `RSU_PROTECTED_SCHEMAS`
   * environment variable (comma-separated list, e.g. `RSU_PROTECTED_SCHEMAS=dbo,sys`).
   *
   * Callers such as the Database Designer Validator use this for early-exit UX
   * feedback before DDL is even generated — the same set that
   * `ValidateMigrationSQL()` enforces at the SQL level.
   *
   * @returns A readonly lowercase set of all protected schema names.
   */
  public GetAllProtectedSchemas(): ReadonlySet<string> {
    return new Set(['__mj', ...rsuConfig.ProtectedSchemas.map((s) => s.toLowerCase())]);
  }

  private getProtectedSchemas(): string[] {
    return rsuConfig.ProtectedSchemas;
  }

  /**
   * Helper to execute shell commands asynchronously.
   */
  private async getExecAsync(): Promise<{
    execAsync: (cmd: string, opts?: ExecOptions) => Promise<{ stdout: string; stderr: string }>;
  }> {
    const { exec } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execAsync = promisify(exec);
    return {
      execAsync: (cmd: string, opts?: ExecOptions) =>
        execAsync(cmd, {
          timeout: opts?.timeout ?? 60_000,
          maxBuffer: opts?.maxBuffer ?? 50 * 1024 * 1024, // 50 MB (CodeGen is verbose)
          // Only forwarded when the caller supplies one; omitted, the child inherits
          // process.env exactly as before.
          ...(opts?.env ? { env: opts.env } : {}),
        }),
    };
  }

  /**
   * Run a named pipeline step, capturing timing and errors.
   * Returns the step's return value on success, or undefined on failure.
   */
  private async runStep<T>(name: string, fn: () => Promise<T>, steps: RSUPipelineStep[]): Promise<T | undefined> {
    const start = Date.now();
    // U11 — advance the live determinate counter (index of expected total) before executing,
    // so IntegrationGetRSUProgress / RuntimeSchemaUpdateStatus report "step N of M: <name>".
    if (this._currentStepIndex !== null) {
      this._currentStepIndex++;
      this._currentStepName = name;
    }
    const stepIndex = this._currentStepIndex ?? undefined;
    const stepTotal = this._stepTotal ?? undefined;
    this.rsuLog(`▶ Starting step${stepIndex && stepTotal ? ` ${stepIndex}/${stepTotal}` : ''}: ${name}`);
    this.notifyObserver({ Kind: 'step.start', Name: name, StepIndex: stepIndex, StepTotal: stepTotal });
    try {
      const result = await fn();
      const durationMs = Date.now() - start;
      const msg = `${name} completed successfully`;
      this.recordStep(steps, { Name: name, Status: 'success', DurationMs: durationMs, Message: msg, StepIndex: stepIndex, StepTotal: stepTotal });
      this.rsuLog(`✓ ${name} — ${durationMs}ms`);
      return result;
    } catch (error: unknown) {
      const durationMs = Date.now() - start;
      const msg = error instanceof Error ? error.message : String(error);
      this.recordStep(steps, { Name: name, Status: 'failed', DurationMs: durationMs, Message: msg, StepIndex: stepIndex, StepTotal: stepTotal });
      this.rsuLog(`✗ ${name} — FAILED after ${durationMs}ms: ${msg}`);
      return undefined;
    }
  }

  /**
   * Log to both console and file. File path: RSU_WORK_DIR/rsu-pipeline.log.
   */
  private rsuLog(message: string): void {
    const timestamp = new Date().toISOString();
    const line = `[RSU] ${timestamp}  ${message}`;
    console.log(line);
    try {
      const logPath = `${rsuConfig.WorkDir}/rsu-pipeline.log`;
      appendFileSync(logPath, `${line}\n`, 'utf-8');
    } catch {
      // Best-effort file logging — don't break the pipeline
    }
  }
}

// ─── Custom Error ────────────────────────────────────────────────────

/**
 * RSU-specific error with a step code for structured error handling.
 */
export class RSUError extends Error {
  public readonly Code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RSUError';
    this.Code = code;
  }
}
