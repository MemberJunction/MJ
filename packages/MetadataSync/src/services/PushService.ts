import fs from 'fs-extra';
import path from 'path';
import fastGlob from 'fast-glob';
import chalk from 'chalk';
import { BaseEntity, type BaseEntityResult, CompositeKey, LocalCacheManager, Metadata, UserInfo, EntitySaveOptions, IsVerboseLoggingEnabled, DatabaseProviderBase, IEntityDataProvider, IMetadataProvider, RelatedRecordLoadMode, RelatedRecordRemovalMode } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { RunAsMetadataPush, SetMetadataPushStatedFields } from '@memberjunction/core-entities-server';
import { IsStringSQLType } from '@memberjunction/sql-dialect';
import { SyncEngine, RecordData, DeferrableLookupError, SyncResolutionCollector, BatchContext } from '../lib/sync-engine';
import { SyncMetadataEngine, type CachedFile } from '../lib/sync-metadata-engine';
import { LaterFolderValues } from '../lib/later-folder-values';
import { BatchContextIndex, BatchContextStub } from '../lib/batch-context-index';
import { loadEntityConfig, EntityConfig, SyncConfig } from '../config';
import { FileBackupManager } from '../lib/file-backup-manager';
import { configManager } from '../lib/config-manager';
import { SQLLogger } from '../lib/sql-logger';
import { TransactionManager } from '../lib/transaction-manager';
import { JsonWriteHelper } from '../lib/json-write-helper';
import { RecordDependencyAnalyzer, FlattenedRecord, groupRecordsByGraphId } from '../lib/record-dependency-analyzer';
import { GraphProviderPool, GraphSettleOutcome, ProbeIndependentInstances } from '../lib/graph-provider-pool';
import {
  PushWriteMode,
  ResolveDirectoryMode,
  GraphBatchSizeFor,
  IsolatedModeWarning,
  UnusedBatchSizeWarning,
} from '../lib/push-write-mode';
import { CommittedWrite, PushAbortedError, DescribeCommitFailure, DescribeRollbackOutcome } from '../lib/push-outcome';
import { JsonPreprocessor } from '../lib/json-preprocessor';
import { ResolvePushFolders, SkippedDirectoryMessage } from '../lib/push-directories';
import type { SkippedDirectory } from '../lib/push-when';
import { DeletionAuditor, DeletionAudit } from '../lib/deletion-auditor';
import { DescribeMissingEntitySubclass } from '../lib/entity-subclass-guard';
import { DeletionReportGenerator } from '../lib/deletion-report-generator';
import { SyncStateManager } from '../lib/sync-state-manager';
import { EnvVariableNotSetError, OptionalEnvMissingError, OptionalEnvSkipMessage, ParseEnvReference } from '../lib/env-reference';
import { RecordStartLine } from '../lib/json-record-lines';
import { EnvDisplayMask, EnvSourceLabel, ENV_HIDDEN_VALUE, MaskedError } from '../lib/env-display';
import { EnvSqlLog, AddSkippedOptionalEnvField } from '../lib/env-sql-redactor';
import { ComposeStatementTransforms, LookupSqlLog } from '../lib/lookup-sql';
import { ResolveSchemaPlaceholders, ValidateSqlSchemaIdentifier } from '../lib/schema-placeholders';
import { DatabaseNaturalKeyReader, NaturalKeyConflictMessage, NaturalKeyPreflight, UniqueKeyColumns } from '../lib/natural-key-preflight';
import { CreatedRecordKeyFields, IsKeyReference, KeyFieldValue } from '../lib/created-record-key';
import {
  EntityFieldName,
  IsEntityFieldEntityName,
  IsEntityFieldInsertColumn,
  RecordFieldNames,
} from '../lib/entity-field-names';
import { InsertEntityFieldRow } from '../lib/entity-field-create';
import { METADATA_KEYWORDS } from '../constants/metadata-keywords';
import { DEFAULT_RECORD_FILE_PATTERN, RECORD_FILE_GLOB_OPTIONS } from '../lib/record-file-glob';
import { FileMayHaveDeletions, RecordsHaveDeletions, TextHasInclude } from '../lib/deletion-prescan';
import { ResolveSqlLogFilter } from '../lib/sql-log-filters';
import { resolveCollectionRelationship } from '@memberjunction/record-graph';
import { CollectionPromotionResolver } from '../lib/collection-promotion';
import type { GenericDatabaseProvider, SqlLoggingSession } from '@memberjunction/generic-database-provider';

// Atomic pushes (the default) run one JSON-root graph at a time on the host provider, inside
// the push transaction. Non-atomic pushes run sibling graphs in parallel on independent
// provider instances; nested relatedEntities always share the root's provider.
// See lib/push-write-mode.ts.

export interface PushOptions {
  dir?: string;
  dryRun?: boolean;
  verbose?: boolean;
  noValidate?: boolean;
  /**
   * JSON-root graphs to run at once in a directory using isolated transactions (default: 10).
   * Ignored, with a warning, when no directory in the push uses them.
   */
  parallelBatchSize?: number;
  /**
   * Force isolated transactions on or off for every entity directory in this push, overriding
   * `push.isolatedTransactions` in every `.mj-sync.json`. Undefined: each directory decides.
   * true: each JSON-root graph gets its own connection and commits as it saves (not rolled back).
   * false: everything runs in the one push transaction, one graph at a time.
   */
  isolatedTransactions?: boolean;
  include?: string[]; // Only process these directories (whitelist, supports patterns)
  exclude?: string[]; // Skip these directories (blacklist, supports patterns)
  deleteDbOnly?: boolean; // Delete database-only records that reference records being deleted
  incremental?: boolean;  // Skip files whose checksum hasn't changed since last push
  allowBulkDelete?: boolean; // Allow authoritative collection to exceed maxImpliedDeletePercent
  /** Open App database schema name for migration SQL logging (rewrites core __mj -> ${mjSchema} and app schema -> ${flyway:defaultSchema}). */
  appSchema?: string;
  /** Auto-discover the Open App schema from mj-release.json or mj-app.json when no explicit schema placeholder rule is configured. */
  autoAppSchema?: boolean;
  /** Override core MJ SQL schema name (defaults to mj.config.cjs coreSchema or "__mj") */
  coreSchema?: string;
  /** Force SQL migration logging on for this push even when .mj-sync.json omits sqlLogging.enabled / formatAsMigration. */
  forceSqlLogging?: boolean;
  /** Override output directory for captured SQL logs (absolute or relative to sync root). */
  sqlLogOutputDir?: string;
}

/**
 * A single record-level failure, surfaced exactly ONCE per failed record (unlike
 * {@link PushCallbacks.onError}, which is multi-line human logging). Lets a
 * machine-readable consumer collect a structured error list — `mj sync push
 * --format=json | jq '.errors[]'` — instead of parsing the human log.
 */
export interface PushRecordError {
  entityName: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** Source file path of the offending record, when known. */
  path?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /** Display form of the primary key, e.g. "ID=85B8…". */
  primaryKey?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  message: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
}

export interface PushCallbacks {
  onProgress?: (message: string) => void;
  /**
   * Called when a directory finishes. `changed` is true when the directory had any
   * create/update/delete/error, letting the UI highlight it vs. dim a pure no-op.
   */
  onSuccess?: (message: string, changed?: boolean) => void;
  onError?: (message: string) => void;
  /**
   * Structured per-record failure, fired once per failed record (in addition to
   * the human-readable {@link PushCallbacks.onError} lines). Use this to build a
   * machine-readable error list.
   */
  onRecordError?: (detail: PushRecordError) => void;
  onWarn?: (message: string) => void;
  onLog?: (message: string) => void;
  onConfirm?: (message: string) => Promise<boolean>;
}

/**
 * A single record-level change captured during a push, replayed in the end-of-run
 * "Changes" recap so actual mutations stand out from a sea of unchanged records.
 */
export interface RecordChangeDetail {
  entityName: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** Display form of the primary key, e.g. "ID: 85B8…14C7". */
  primaryKey: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  Operation: 'created' | 'updated' | 'deleted';
  /** Field-level diffs (updates only); empty for creates/deletes. */
  fields: Array<{ field: string; oldValue: string; newValue: string }>;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
}

export interface PushResult {
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
  skipped: number;
  deferred: number;
  errors: number;
  warnings: string[];
  sqlLogPath?: string;
  /** Structured per-record changes captured during the push, for the changes recap. */
  changeLog: RecordChangeDetail[];
  /** Folders skipped because their pushWhen variable was not true. */
  SkippedDirectories?: SkippedDirectory[];
}

export interface EntityPushResult {
  created: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  updated: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  unchanged: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  deleted: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  skipped: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  deferred: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  errors: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
}

/** An env-sourced composition child field that is registered with the SQL log redactor at its owner's save. */
interface PendingEnvSqlChildField {
  Target: BaseEntity;
  FieldName: string;
  Variables: ReadonlySet<string>;
}

/**
 * Tracks files that need to be written back after deletions complete
 */
interface DeferredFileWrite {
  filePath: string;
  records: RecordData[];
  isArray: boolean;
}

/**
 * Tracks records that had deferred lookups and need to be re-processed.
 * Used with `?allowDefer` flag in @lookup syntax for handling circular dependencies.
 * Stores the full context needed to re-run processFlattenedRecord identically.
 */
interface DeferredRecord {
  /** The full flattened record to re-process */
  flattenedRecord: FlattenedRecord;
  /** The entity directory for resolving paths */
  entityDir: string;
  /** The entity configuration */
  entityConfig: EntityConfig;
  /** The batch context of the main pass, so the retry finds the parents of a deferred child */
  batchContext?: BatchContext;
}

/**
 * Result from processFlattenedRecord that includes side effects as data.
 * Side effects (batchContext writes, deferred records, warnings) are returned
 * here instead of being mutated directly, so they can be applied sequentially
 * after Promise.all() resolves — eliminating race conditions in parallel batches.
 */
interface ProcessRecordResult {
  status: 'created' | 'updated' | 'unchanged' | 'error' | 'deleted' | 'skipped' | 'deferred';
  isDuplicate?: boolean;
  isDeletedRecord?: boolean;
  /** Entry to add to batchContext after the batch completes */
  batchContextEntry?: { key: string; entity: BaseEntity | BatchContextStub };
  /** Record to queue for deferred processing (circular dependency handling) */
  deferredRecord?: DeferredRecord;
  /** Warnings accumulated during processing */
  warnings?: string[];
  /** Records of the graph, already counted as unchanged, whose held-back fields this record's write saved */
  resumedRecords?: FlattenedRecord[];
}

/**
 * A record whose row keeps the values a later folder will set again. Its own folder's values are
 * saved only when another record of its graph is written (see `holdBackFields`).
 */
interface HeldBackRecord {
  Record: FlattenedRecord;
  Entity: BaseEntity;
  /** This folder's values, by field name. */
  Fields: ReadonlyMap<string, unknown>;
}

/** Everything one push run needs, passed between the phase helpers. */
interface PushRun {
  entityDirs: string[];
  deletionAudit: DeletionAudit | null;
  options: PushOptions;
  fileBackupManager: FileBackupManager;
  callbacks?: PushCallbacks;
  /** The sync root: holds the root settings, and incremental state keys are relative to it. */
  syncRootDir: string;
  /** True when the push runs over a folder below the sync root, so pruning stays inside the pushed folders. */
  belowSyncRoot: boolean;
}

/** One JSON file's graphs, run level by level. */
interface FileGraphRun {
  filePath: string;
  entityDir: string;
  entityConfig: EntityConfig;
  options: PushOptions;
  callbacks?: PushCallbacks;
  batchContext: BatchContextIndex;
  levels: FlattenedRecord[][];
  /** Applies one record result to the directory counters. */
  applyResult: (result: ProcessRecordResult) => void;
  /** Record errors counted so far in this directory. */
  errorCount: () => number;
}

type GraphRecordSuccess = {
  success: true;
  result: ProcessRecordResult;
  record: FlattenedRecord;
  graphId: string;
  /** The graph's provider was at depth 0 after this save, so in isolated mode the write is committed. */
  settled: boolean;
};
type GraphRecordFailure = { success: false; error: unknown; record: FlattenedRecord; graphId: string };
type GraphRecordOutcome = GraphRecordSuccess | GraphRecordFailure;

function emptyPushTotals(): EntityPushResult {
  return { created: 0, updated: 0, unchanged: 0, deleted: 0, skipped: 0, deferred: 0, errors: 0 };
}

function addPushTotals(totals: EntityPushResult, result: EntityPushResult): void {
  totals.created += result.created;
  totals.updated += result.updated;
  totals.unchanged += result.unchanged;
  totals.deleted += result.deleted;
  totals.skipped += result.skipped;
  totals.deferred += result.deferred;
  totals.errors += result.errors;
}

/** The status a committed write is reported with, or undefined when the result wrote nothing. */
function committedStatusOf(result: ProcessRecordResult): CommittedWrite['status'] | undefined {
  if (result.isDuplicate || result.isDeletedRecord) {
    return undefined;
  }
  if (result.status === 'updated') {
    return 'updated';
  }
  if (result.status === 'created' || result.status === 'deferred') {
    return 'created';
  }
  return undefined;
}

const REFERENCED_RECORD_TIP = 'This record is referenced by other records and cannot be deleted. Consider deleting dependent records first.';

/**
 * A troubleshooting tip for a save or delete the database refused on a unique-key or foreign-key
 * constraint, read from the result's typed violation (the message itself is a sentence for people,
 * not the driver's text); null for any other failure.
 */
function constraintViolationTip(result: BaseEntityResult | null | undefined): string | null {
  switch (result?.ConstraintViolation?.Kind) {
    case 'unique':
      return 'Duplicate key violation. A record with these values already exists.';
    case 'missing-reference':
      return 'Foreign key constraint violation. Check that referenced records exist.';
    case 'referenced':
      return REFERENCED_RECORD_TIP;
    default:
      return null;
  }
}

/** True when a stored value and a file's value are the same. A UUID matches in either case. */
function sameStoredValue(stored: unknown, value: unknown, isUuid: boolean): boolean {
  if (stored === null || stored === undefined || value === null || value === undefined) {
    return (stored ?? null) === (value ?? null);
  }
  return isUuid ? UUIDsEqual(String(stored), String(value)) : String(stored) === String(value);
}

export class PushService {
  private syncEngine: SyncEngine;
  private contextUser: UserInfo;
  private warnings: string[] = [];
  protected changeDetails: RecordChangeDetail[] = [];
  private syncConfig: SyncConfig | null = null;
  private deferredFileWrites: Map<string, DeferredFileWrite> = new Map();
  private deferredRecords: DeferredRecord[] = [];
  private stateManager: SyncStateManager | undefined;
  private syncMetadataEngine: SyncMetadataEngine;
  private confirmedCollections: Set<string> = new Set<string>();
  /** Decides which relatedEntities groups are saved as collection items; created on first use. */
  private collectionPromotionResolver: CollectionPromotionResolver | null = null;
  /**
   * Promoted relatedEntities items created by a save, waiting for it to succeed so their new keys
   * can be written back into the item, the same way a separately saved related record gets its key.
   */
  private pendingPromotedKeys = new Map<RecordData, Array<{ Item: RecordData; Child: BaseEntity }>>();
  /** Write mode per entity directory, resolved once at the start of the push. */
  private directoryModes: Map<string, PushWriteMode> = new Map();
  /** The directory being processed right now, and how it writes. */
  private writeMode: PushWriteMode = 'shared';
  private graphBatchSize = 1;
  /** Counts so far, so a failed push can still report what it did. */
  private runningTotals: EntityPushResult = emptyPushTotals();
  /** The SQL log for this run, when one is being written. */
  private sqlLogFilePath: string | undefined;
  /** The open SQL log's redactor and lookup-create hook; null when no log is open. */
  private envSqlLog: EnvSqlLog | null = null;
  /** The open SQL log's `@lookup` → subquery rewriter and lookup-create hook; null when no log is open. */
  private lookupSqlLog: LookupSqlLog | null = null;
  /** Unique keys of each entity's table read for the create pre-flight (#4400), by entity name. */
  private uniqueKeyCache = new Map<string, Promise<UniqueKeyColumns[]>>();
  /** Composition child fields waiting for their owner's save, by the owner record's resolution collector. */
  private pendingEnvSqlChildFields = new WeakMap<SyncResolutionCollector, PendingEnvSqlChildField[]>();
  /** Non-atomic mode: creates and updates that were committed outside the push transaction. */
  private committedWrites: CommittedWrite[] = [];
  /** Incremental state, applied only after the push commits. Keyed by path relative to the sync root. */
  private pendingChecksums: Map<string, string> = new Map();
  private pushedEntityDirs: string[] = [];
  private skippedDirectories: SkippedDirectory[] = [];
  /** Values that later folders of this push set again through their `overrides`. */
  private laterFolderValues = new LaterFolderValues();
  /** Records of the file being processed that hold fields back, by graph. */
  private heldBackRecords = new Map<string, HeldBackRecord[]>();
  /** Errors whose record was already sent to onRecordError, so a caller does not report it twice. */
  private reportedRecordErrors = new WeakSet<Error>();

  constructor(syncEngine: SyncEngine, contextUser: UserInfo, stateManager?: SyncStateManager) {
    this.syncEngine = syncEngine;
    this.contextUser = contextUser;
    this.stateManager = stateManager;
    
    // Initialize SyncMetadataEngine
    this.syncMetadataEngine = new SyncMetadataEngine();
    this.syncMetadataEngine.initializeEngine(this.syncEngine);
    this.syncEngine.setMetadataEngine(this.syncMetadataEngine);
  }

  /** Set or replace the state manager after construction. */
  SetStateManager(stateManager: SyncStateManager): void {
    this.stateManager = stateManager;
  }

  /** @deprecated Use {@link SetStateManager}. */
  setStateManager(stateManager: SyncStateManager): void {
    return this.SetStateManager(stateManager);
  }

  /**
   * Determines whether to emit __mj_sync_notes based on config hierarchy.
   * Entity config takes precedence over root config. Defaults to false.
   * @param entityConfig - The entity-specific configuration (if available)
   * @returns true if sync notes should be emitted, false otherwise
   */
  private shouldEmitSyncNotes(entityConfig?: EntityConfig): boolean {
    // Entity config takes precedence if explicitly set
    if (entityConfig?.emitSyncNotes !== undefined) {
      return entityConfig.emitSyncNotes;
    }
    // Fall back to root config, default to false
    return this.syncConfig?.emitSyncNotes ?? false;
  }

  /**
   * Whether a SQL column type is string-shaped (text/varchar/nvarchar/char/etc).
   * Used to decide if an `@file:` resolved JSON object should be JSON.stringify'd
   * before going to entity.Set — naked objects on string columns become
   * `[object Object]` via toString().
   *
   * Delegates to `@memberjunction/sql-dialect`'s `IsStringSQLType` so the list
   * of string-shaped type names is single-sourced. Also accepts the synthetic
   * value `'string'` because EntityField.Type can carry the TS-side type label
   * for virtual fields rather than a real SQL type.
   */
  private isTextLikeColumn(sqlType: string): boolean {
    const t = (sqlType ?? '').trim().toLowerCase();
    return t === 'string' || IsStringSQLType(t);
  }

  /**
   * Build the compact, single-line per-directory result shown in normal (non-verbose)
   * runs — e.g. "ai-models — 722 records, no changes" or
   * "ai-prompts — 3 created, 1 updated, 8 unchanged". Only non-zero buckets are listed;
   * a directory with no creates/updates/deletes/errors collapses to "N records, no changes".
   *
   * Returns the fully-styled text plus a `changed` flag. No-op directories are dimmed so
   * the (colored) changed directories pop visually; the `changed` flag lets the caller pick
   * the success glyph. The "X of N" prefix is dimmed so it reads as secondary.
   */
  private formatDirectorySummary(
    prefix: string,
    dirName: string,
    result: { created: number; updated: number; deleted: number; deferred: number; skipped: number; unchanged: number; errors: number },
    total: number
  ): { text: string; changed: boolean } {
    const parts: string[] = [];
    if (result.created > 0) parts.push(chalk.green(`${result.created} created`));
    if (result.updated > 0) parts.push(chalk.green(`${result.updated} updated`));
    if (result.deleted > 0) parts.push(chalk.red(`${result.deleted} deleted`));
    if (result.deferred > 0) parts.push(chalk.yellow(`${result.deferred} deferred`));
    if (result.skipped > 0) parts.push(chalk.gray(`${result.skipped} skipped`));
    if (result.errors > 0) parts.push(chalk.red(`${result.errors} error${result.errors === 1 ? '' : 's'}`));

    const changed = result.created > 0 || result.updated > 0 || result.deleted > 0 || result.deferred > 0 || result.errors > 0;

    if (parts.length === 0) {
      // Pure no-op — dim the whole line so genuine changes stand out against the stream.
      return {
        text: chalk.dim(`${prefix}${dirName} — ${total} record${total === 1 ? '' : 's'}, no changes`),
        changed: false,
      };
    }
    // When something changed, append unchanged as trailing context so the totals reconcile.
    if (result.unchanged > 0) parts.push(chalk.gray(`${result.unchanged} unchanged`));
    return {
      text: `${chalk.dim(prefix)}${dirName} — ${parts.join(', ')}`,
      changed,
    };
  }

  async Push(options: PushOptions, callbacks?: PushCallbacks): Promise<PushResult> {
    this.warnings = [];
    this.changeDetails = [];
    // Warnings the engine raises while resolving lookups belong in this push's result envelope,
    // not on the console — same channel as the warnings this service raises itself.
    this.syncEngine.WarningSink = (message) => {
      this.warnings.push(message);
      callbacks?.onWarn?.(`⚠️  ${message}`);
    };

    // Respect the global MJ_VERBOSE env/flag in addition to the per-command --verbose
    // flag, so a single dial (MJ_VERBOSE=1) controls diagnostic verbosity across every
    // MJ CLI tool (codegen, sync, …) rather than each command inventing its own.
    options.verbose = options.verbose || IsVerboseLoggingEnabled();

    // Validate that include and exclude are not used together
    if (options.include && options.exclude) {
      throw new Error('Cannot specify both --include and --exclude options. Please use one or the other.');
    }

    // Reset per-push tracking
    this.deferredFileWrites.clear();
    this.deferredRecords = [];
    this.committedWrites = [];
    this.pendingChecksums.clear();
    this.pushedEntityDirs = [];
    this.skippedDirectories = [];
    this.directoryModes.clear();
    this.runningTotals = emptyPushTotals();
    this.sqlLogFilePath = undefined;
    this.closeEnvSqlRedactor();
    
    const fileBackupManager = new FileBackupManager();
    
    // Load sync config for SQL logging settings and autoCreateMissingRecords flag
    // With the dir option, load from the sync root at or above that directory, otherwise from the original CWD
    const folders = await ResolvePushFolders(configManager.getOriginalCwd(), options.dir, options.include, options.exclude);
    const configDir = folders.ConfigDir;
    const syncRootDir = folders.SyncRootDir;
    this.syncConfig = folders.SyncConfig;
    
    // Display warnings for special flags that are enabled
    if (this.syncConfig?.push?.alwaysPush && !options.dryRun) {
      callbacks?.onWarn?.('\n⚡ WARNING: alwaysPush is enabled - ALL records will be saved to database regardless of changes\n');
    }
    if (this.syncConfig?.push?.autoCreateMissingRecords && !options.dryRun) {
      callbacks?.onWarn?.('\n🔧 WARNING: autoCreateMissingRecords is enabled - Missing records with primaryKey will be created\n');
    }
    if (options.verbose) {
      callbacks?.onLog?.(`Original working directory: ${configManager.getOriginalCwd()}`);
      callbacks?.onLog?.(`Config directory (with dir option): ${configDir}`);
      callbacks?.onLog?.(`Config file path: ${path.join(syncRootDir, '.mj-sync.json')}`);
      callbacks?.onLog?.(`Full sync config loaded: ${JSON.stringify(this.syncConfig, null, 2)}`);
      callbacks?.onLog?.(`SQL logging config: ${JSON.stringify(this.syncConfig?.sqlLogging)}`);
    }
    
    const effectiveSyncConfig: SyncConfig | null = options.forceSqlLogging
      ? {
          ...(this.syncConfig ?? { version: '1.0.0' }),
          sqlLogging: {
            ...this.syncConfig?.sqlLogging,
            enabled: true,
            formatAsMigration: true,
            ...(options.sqlLogOutputDir ? { outputDirectory: options.sqlLogOutputDir } : {}),
          },
        }
      : this.syncConfig;
    const sqlLogger = new SQLLogger(effectiveSyncConfig);
    // The push transaction lives on the same provider every atomic save runs on.
    const transactionManager = new TransactionManager(sqlLogger, this.hostProvider());
    
    if (options.verbose) {
      callbacks?.onLog?.(`SQLLogger enabled status: ${sqlLogger.enabled}`);
    }
    
    // Setup SQL logging session with the provider if enabled
    let sqlLoggingSession: SqlLoggingSession | null = null;
    
    try {
      sqlLoggingSession = await this.startSqlLogging(sqlLogger, options, syncRootDir, callbacks);

      const selection = folders.SelectDirectories();
      const entityDirs = selection.Included;
      this.skippedDirectories = selection.Skipped;
      for (const skipped of selection.Skipped) {
        callbacks?.onLog?.(SkippedDirectoryMessage(configDir, skipped));
      }

      await this.applyWritePlan(entityDirs, options, callbacks);

      await this.preloadMetadata(entityDirs, options, callbacks);
      this.laterFolderValues = await this.indexLaterFolderValues(entityDirs);

      if (options.verbose) {
        callbacks?.onLog?.(`Found ${entityDirs.length} entity ${entityDirs.length === 1 ? 'directory' : 'directories'} to process`);
      }
      
      // Initialize file backup manager (unless in dry-run mode)
      if (!options.dryRun) {
        await fileBackupManager.initialize();
        if (options.verbose) {
          callbacks?.onLog?.('📁 File backup manager initialized');
        }
      }
      
      // PHASE 0: Audit all deletions across all entities (if any exist)
      let deletionAudit: DeletionAudit | null = null;
      try {
        deletionAudit = await this.auditAllDeletions(entityDirs, options, callbacks);
      } catch (auditError) {
        // Audit failed, cannot proceed
        throw auditError;
      }

      // CONFIRMATION PROMPT: Ask user to confirm only if deletions will occur
      if (!options.dryRun && deletionAudit) {
        const shouldProceed = await this.promptForConfirmation(deletionAudit, callbacks);
        if (!shouldProceed) {
          await this.cancelPush(sqlLoggingSession, options, callbacks);
          return {
            created: 0,
            updated: 0,
            unchanged: 0,
            deleted: 0,
            skipped: 0,
            deferred: 0,
            errors: 0,
            warnings: this.warnings,
            changeLog: this.changeDetails,
            SkippedDirectories: this.skippedDirectories
          };
        }
      }

      // One host transaction wraps the whole push. In atomic mode (the default) Phase 1 saves run
      // on the host too, one graph at a time. A directory using isolated transactions commits on
      // independent instances as it goes (see lib/push-write-mode.ts).
      if (!options.dryRun) {
        await transactionManager.beginTransaction();
      }

      const totals = await this.runPushInTransaction(
        { entityDirs, deletionAudit, options, fileBackupManager, callbacks, syncRootDir, belowSyncRoot: syncRootDir !== configDir },
        transactionManager
      );

      if (!options.dryRun) {
        await fileBackupManager.cleanup();
        if (options.verbose) {
          callbacks?.onLog?.('✅ File backups committed');
        }
      }
      
      // Close SQL logging session if it was created. dispose() deletes the file when
      // it's empty (no statements emitted), so only surface a saved path when the log
      // actually has content — otherwise the "SQL log saved to…" line would point at a
      // file dispose() just unlinked.
      let sqlLogPath: string | undefined;
      if (sqlLoggingSession) {
        const filePath = sqlLoggingSession.filePath;
        const hadStatements = sqlLoggingSession.statementCount > 0;
        await sqlLoggingSession.dispose();
        if (hadStatements) {
          sqlLogPath = filePath;
          this.addEnvSqlWarnings(filePath, callbacks);
          if (options.verbose) {
            callbacks?.onLog?.(`📝 SQL log written to: ${filePath}`);
          }
        }
        this.closeEnvSqlRedactor();
      }
      
      return {
        ...totals,
        warnings: this.warnings,
        sqlLogPath,
        changeLog: this.changeDetails,
        SkippedDirectories: this.skippedDirectories
      };

    } catch (error) {
      // Rollback file backups on error
      if (!options.dryRun) {
        try {
          await fileBackupManager.rollback();
          callbacks?.onWarn?.('File backups rolled back due to error');
        } catch (rollbackError) {
          callbacks?.onWarn?.(`Failed to rollback file backups: ${rollbackError}`);
        }
      }
      
      // Close SQL logging session on error
      if (sqlLoggingSession) {
        try {
          await sqlLoggingSession.dispose();
          if (await fs.pathExists(sqlLoggingSession.filePath)) {
            this.addEnvSqlWarnings(sqlLoggingSession.filePath, callbacks);
          }
        } catch (disposeError) {
          callbacks?.onWarn?.(`Failed to close SQL logging session: ${disposeError}`);
        } finally {
          this.closeEnvSqlRedactor();
        }
      }
      
      throw error;
    }
  }

  /** @deprecated Use {@link Push}. */
  async push(options: PushOptions, callbacks?: PushCallbacks): Promise<PushResult> {
    return this.Push(options, callbacks);
  }
  
  /** Open the SQL logging session when the config asks for one and this is not a dry run. */
  private async startSqlLogging(
    sqlLogger: SQLLogger,
    options: PushOptions,
    syncRootDir: string,
    callbacks?: PushCallbacks
  ): Promise<SqlLoggingSession | null> {
    if (options.coreSchema && !options.dryRun) {
      ValidateSqlSchemaIdentifier(options.coreSchema, '--core-schema');
    }
    if ((options.appSchema || options.autoAppSchema) && !options.dryRun) {
      if (options.appSchema) {
        ValidateSqlSchemaIdentifier(options.appSchema, '--app-schema');
      }
      const formatAsMigration = options.forceSqlLogging === true || this.syncConfig?.sqlLogging?.formatAsMigration === true;
      if (!sqlLogger.enabled || !formatAsMigration) {
        const flagName = options.appSchema ? '--app-schema' : '--auto-app-schema';
        throw new Error(
          `${flagName} requires migration SQL logging to be enabled. Pass --log-sql (or configure sqlLogging.enabled: true and sqlLogging.formatAsMigration: true in .mj-sync.json).`,
        );
      }
    }
    let sqlLoggingSession: SqlLoggingSession | null = null;
    if (sqlLogger.enabled && !options.dryRun) {
      const provider = Metadata.Provider as GenericDatabaseProvider; // global-provider-ok: metadata sync operates on the configured provider only
      
      if (options.verbose) {
        callbacks?.onLog?.(`SQL logging enabled: ${sqlLogger.enabled}`);
        callbacks?.onLog?.(`Provider type: ${provider?.constructor?.name || 'Unknown'}`);
        callbacks?.onLog?.(`Has CreateSqlLogger: ${typeof provider?.CreateSqlLogger === 'function'}`);
      }
      
      if (provider && typeof provider.CreateSqlLogger === 'function') {
        // Generate filename with timestamp
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const effectiveFormatAsMigration = options.forceSqlLogging === true || this.syncConfig?.sqlLogging?.formatAsMigration === true;
        const filename = effectiveFormatAsMigration
          ? `MetadataSync_Push_${timestamp}.sql`
          : `push_${timestamp}.sql`;

        // Allow absolute --sql-log-dir (e.g. os.tmpdir()) or path relative to sync root
        const configuredOutputDir = options.sqlLogOutputDir || this.syncConfig?.sqlLogging?.outputDirectory || './sql-log-push';
        const outputDir = path.isAbsolute(configuredOutputDir)
          ? configuredOutputDir
          : path.join(syncRootDir, configuredOutputDir);
        const filepath = path.join(outputDir, filename);

        // Ensure the directory exists
        await fs.ensureDir(path.dirname(filepath));

        // Create the SQL logging session
        this.sqlLogFilePath = filepath;
        this.envSqlLog = new EnvSqlLog(this.syncEngine);
        this.lookupSqlLog = new LookupSqlLog(this.syncEngine);
        const mjConfig = configManager.GetMJConfig();
        const schemaPlaceholders = ResolveSchemaPlaceholders(this.syncConfig, mjConfig, {
          AppSchema: options.appSchema,
          AutoAppSchema: options.autoAppSchema,
          SearchDir: syncRootDir,
          CoreSchema: options.coreSchema ?? mjConfig?.coreSchema,
        });
        const logFilter = ResolveSqlLogFilter(this.syncConfig?.sqlLogging);
        sqlLoggingSession = await provider.CreateSqlLogger(filepath, {
          // Env values are left out first, then lookup IDs become subqueries; the logger's schema
          // placeholder rewrite runs after both, so the subqueries' schema names become placeholders.
          TransformStatement: ComposeStatementTransforms(this.envSqlLog.Redactor.Transform, this.lookupSqlLog.Rewriter.Transform),
          formatAsMigration: effectiveFormatAsMigration,
          schemaPlaceholders,
          // Escaping is tied to migration output, never to whether placeholder rules exist
          escapeFlywaySyntax: effectiveFormatAsMigration || this.syncConfig?.sqlLogging?.escapeFlywaySyntax === true,
          description: 'MetadataSync push operation',
          statementTypes: "mutations",
          prettyPrint: true,
          // batchSeparator is intentionally omitted — CreateSqlLogger injects the platform-appropriate
          // separator automatically (GO for SQL Server, nothing for PostgreSQL) via PlatformBatchSeparator.
          filterPatterns: logFilter.Patterns,
          filterType: logFilter.FilterType,
          verboseOutput: this.syncConfig?.sqlLogging?.verboseOutput || false,
          variableBatchThreshold: this.syncConfig?.sqlLogging?.variableBatchThreshold ?? 200,
        });
        
        if (options.verbose) {
          callbacks?.onLog?.(`📝 SQL logging enabled: ${filepath}`);
        }
      } else {
        if (options.verbose) {
          callbacks?.onWarn?.('SQL logging requested but provider does not support it');
        }
      }
    }
    return sqlLoggingSession;
  }

  /**
   * Preload entity metadata and cache the files on disk.
   *
   * The SyncEngine's provider is passed explicitly rather than reaching for Metadata.Provider —
   * `mj sync` is single-process so they resolve to the same instance today, but routing through
   * SyncEngine keeps the wiring self-consistent.
   */
  private async preloadMetadata(entityDirs: string[], options: PushOptions, callbacks?: PushCallbacks): Promise<void> {
    // We pass the SyncEngine's provider explicitly rather than reaching for
    // Metadata.Provider — `mj sync` is single-process so they resolve to the
    // same instance today, but routing through SyncEngine keeps the wiring
    // self-consistent and makes future provider plumbing trivial.
    // Preload is internal plumbing — emit its progress only in verbose mode so a
    // normal run jumps straight from validation to per-directory results.
    if (options.verbose) {
      callbacks?.onLog?.('⚡ Preloading metadata and caching files...');
    }
    this.syncMetadataEngine.setEntityDirs(entityDirs);
    await this.syncMetadataEngine.Config(true, this.contextUser, this.syncEngine.getProvider());
    for (const warning of this.syncMetadataEngine.drainWarnings()) {
      callbacks?.onWarn?.(`   ⚠️  ${warning}`);
    }
    if (options.verbose) {
      const delegations = this.syncMetadataEngine.getDelegationSummary();
      if (delegations.length > 0) {
        const donorCount = new Set(delegations.map(d => d.engineClassName)).size;
        callbacks?.onLog?.(`   ↪ Reused in-memory caches for ${delegations.length} ${delegations.length === 1 ? 'entity' : 'entities'} already loaded by ${donorCount} ${donorCount === 1 ? 'engine' : 'engines'}`);
        for (const d of delegations.sort((a, b) => a.entityName.localeCompare(b.entityName))) {
          callbacks?.onLog?.(`      • ${d.entityName} ← ${d.engineClassName}`);
        }
      }
      callbacks?.onLog?.('✓ Preload completed successfully\n');
    }
  }

  /** Reads the values that folders of this push set again on an earlier folder's records. */
  private async indexLaterFolderValues(entityDirs: string[]): Promise<LaterFolderValues> {
    const index = new LaterFolderValues();
    const earlierDirectories = new Set<string>();
    for (const entityDir of entityDirs) {
      const config = await loadEntityConfig(entityDir);
      if (config?.overrides) {
        const files = await fastGlob(config.filePattern || DEFAULT_RECORD_FILE_PATTERN, { ...RECORD_FILE_GLOB_OPTIONS, cwd: entityDir });
        const contents = await Promise.all(files.map((file) => this.readRecordFile(file)));
        index.Add({ Directory: entityDir, Config: config, Records: contents.flatMap(({ fileData }) => fileData as RecordData | RecordData[]) }, earlierDirectories);
      }
      earlierDirectories.add(path.resolve(entityDir));
    }
    return index;
  }

  /** A record file as written and with its `@include`s resolved, from the preload cache when it is there. */
  private async readRecordFile(filePath: string): Promise<CachedFile> {
    const cached = this.syncMetadataEngine.getCachedFile(filePath);
    if (cached) {
      return cached;
    }
    // Fallback (e.g. if not preloaded)
    const rawData: unknown = await fs.readJson(filePath);
    const jsonString = JSON.stringify(rawData);
    const hasIncludes = jsonString.includes('"@include"') || jsonString.includes('"@include.');
    const fileData: unknown = hasIncludes ? await new JsonPreprocessor().processFile(filePath) : rawData;
    this.syncMetadataEngine.cacheFile(filePath, rawData, fileData);
    return { rawData, fileData };
  }

  /** The user declined the deletion prompt: drop an empty SQL log and say nothing happened. */
  private async cancelPush(
    sqlLoggingSession: SqlLoggingSession | null,
    options: PushOptions,
    callbacks?: PushCallbacks
  ): Promise<void> {
        callbacks?.onLog?.('\n❌ Push operation cancelled by user.\n');

        // Clean up SQL logging session and file if it was created
        if (sqlLoggingSession) {
          const sqlLogPath = sqlLoggingSession.filePath;
          try {
            await sqlLoggingSession.dispose();
            // Delete the empty SQL log file since no operations occurred
            if (await fs.pathExists(sqlLogPath)) {
              await fs.remove(sqlLogPath);
              if (options.verbose) {
                callbacks?.onLog?.(`🗑️  Removed empty SQL log file: ${sqlLogPath}`);
              }
            }
          } catch (cleanupError) {
            callbacks?.onWarn?.(`Failed to clean up SQL logging session: ${cleanupError}`);
          } finally {
            this.closeEnvSqlRedactor();
          }
        }
  }

  /** Drops the SQL log redactor and this push's lookup-create hook, after the log is closed. */
  private closeEnvSqlRedactor(): void {
    this.envSqlLog?.Close();
    this.envSqlLog = null;
    this.lookupSqlLog?.Close();
    this.lookupSqlLog = null;
  }

  /**
   * Decide, once and up front, how each entity directory writes: shared by default, isolated where
   * the entity (or the root, or the CLI flag) asks for it. Deciding it here means a push can never
   * discover mid-file that it must change topology, which is the mixed-provider deadlock.
   */
  private async applyWritePlan(entityDirs: string[], options: PushOptions, callbacks?: PushCallbacks): Promise<void> {
    const isolated: string[] = [];
    for (const entityDir of entityDirs) {
      const entityConfig = await loadEntityConfig(entityDir);
      const resolved = ResolveDirectoryMode({
        isolatedFlag: options.isolatedTransactions,
        entityIsolated: entityConfig?.push?.isolatedTransactions,
        rootIsolated: this.syncConfig?.push?.isolatedTransactions,
      });
      this.directoryModes.set(entityDir, resolved.mode);
      if (resolved.mode === 'isolated') {
        isolated.push(path.relative(process.cwd(), entityDir) || entityDir);
      }
      if (options.verbose) {
        callbacks?.onLog?.(`   ${path.relative(process.cwd(), entityDir) || entityDir}: ${resolved.mode} (from ${resolved.source})`);
      }
    }

    if (isolated.length > 0) {
      await this.confirmIsolatedTransactions(isolated, options, callbacks);
    } else if (options.parallelBatchSize !== undefined && options.parallelBatchSize !== 1) {
      this.addWarning(UnusedBatchSizeWarning(options.parallelBatchSize), callbacks);
    }
  }

  /**
   * Isolation needs independent provider instances. Without them every directory runs shared,
   * because the alternative — some graphs on the host, some on their own connection — is the
   * deadlock the graph pool exists to prevent.
   */
  private async confirmIsolatedTransactions(isolated: string[], options: PushOptions, callbacks?: PushCallbacks): Promise<void> {
    const reason = await ProbeIndependentInstances(this.hostProvider());
    if (reason) {
      this.addWarning(
        `Independent provider instances are not available (${reason}), so every directory runs in the shared ` +
          `push transaction: one transaction, one graph at a time.`,
        callbacks
      );
      for (const dir of this.directoryModes.keys()) {
        this.directoryModes.set(dir, 'shared');
      }
      return;
    }
    if (!options.dryRun) {
      this.addWarning(IsolatedModeWarning(isolated, GraphBatchSizeFor('isolated', options.parallelBatchSize)), callbacks);
    }
  }

  /** Adopt one directory's mode for the work about to run in it. */
  private useDirectoryMode(entityDir: string, options: PushOptions): void {
    this.writeMode = this.directoryModes.get(entityDir) ?? 'shared';
    this.graphBatchSize = GraphBatchSizeFor(this.writeMode, options.parallelBatchSize);
  }

  private addWarning(message: string, callbacks?: PushCallbacks): void {
    this.warnings.push(message);
    callbacks?.onWarn?.(`⚠️  ${message}`);
  }

  /** The process-wide provider that owns the push transaction. */
  private hostProvider(): DatabaseProviderBase {
    return Metadata.Provider as unknown as DatabaseProviderBase; // global-provider-ok: mj sync is single-process; this provider owns the push transaction
  }

  /**
   * When a directory wrote a metadata-dataset entity, reload inside the push transaction so the
   * next directory sees those rows (MJ#4836). Dry runs never reload.
   *
   * `since` is an index into `changeDetails`. Pass the index from before one directory to reload
   * only for that directory. Pass the index from the start of Phase 2 before Phase 2.5 so a
   * deletion recorded after the per-directory reloads still reloads, without repeating them.
   */
  private async reloadMetadataIfTouched(since: number, dryRun: boolean): Promise<void> {
    if (dryRun) {
      return;
    }
    const host = this.hostProvider();
    const touched = this.changeDetails.slice(since).some((change) => host.IsMetadataDatasetMember(change.entityName));
    if (touched) {
      await host.RefreshWithinTransaction();
    }
  }

  /**
   * After a rollback, drop any metadata the within-transaction reloads copied in. A pool read
   * sees only committed rows. A failure here must not hide the rollback error.
   */
  private async refreshHostMetadataAfterRollback(callbacks?: PushCallbacks): Promise<void> {
    try {
      await this.hostProvider().Refresh();
    } catch (refreshError) {
      const message = refreshError instanceof Error ? refreshError.message : String(refreshError);
      callbacks?.onWarn?.(`⚠️  Metadata could not be reloaded after the push rolled back: ${message}`);
    }
  }

  /**
   * Run every phase inside the push transaction, commit it, then do the post-commit work.
   * Never returns or throws with the transaction still open.
   */
  private async runPushInTransaction(run: PushRun, transactionManager: TransactionManager): Promise<EntityPushResult> {
    let committed = false;
    try {
      const totals = await this.runPushPhases(run);
      if (!run.options.dryRun) {
        await this.commitPushTransaction(transactionManager);
        committed = true;
        // PHASE 3: files that contained deletions, then the incremental state
        await this.writeDeferredFiles(run.options, run.callbacks);
        await this.persistIncrementalState(run.syncRootDir, run.belowSyncRoot);
      }
      return totals;
    } catch (error) {
      if (committed) {
        throw await this.failAfterCommit(error, run);
      }
      throw await this.abortPush(error, transactionManager, run);
    } finally {
      await this.ensureTransactionClosed(transactionManager, run.callbacks);
    }
  }

  /** Phases 1, 2 and 2.5. Any failure throws; counted errors only survive a dry run. */
  private async runPushPhases(run: PushRun): Promise<EntityPushResult> {
    const { options, callbacks } = run;
    if (options.verbose) {
      callbacks?.onLog?.('📝 Processing creates and updates...\n');
    }
    // PHASE 1: creates and updates
    const totals = await this.processAllEntityDirectories(run);

    // Taken before any Phase 2 write. Each directory already reloaded after its own writes,
    // so Phase 2 does not reload again. Phase 2.5 uses this index: a deletion lands in
    // changeDetails after it, and that is the only reason to reload again (MJ#4836).
    const changesBeforePhase2 = this.changeDetails.length;

    // PHASE 2: deletions in reverse dependency order.
    if (run.deletionAudit && totals.errors === 0) {
      const deletionResult = await this.processDeletionsFromAudit(run.deletionAudit, options, callbacks);
      totals.deleted += deletionResult.deleted;
      totals.errors += deletionResult.errors;
    }

    // PHASE 2.5: deferred records (circular dependencies).
    // Reload when a deletion since the start of Phase 2 touched a metadata dataset, so a
    // deferred save sees that row gone. Directories already reloaded their own writes (MJ#4836).
    if (this.deferredRecords.length > 0 && totals.errors === 0) {
      await this.reloadMetadataIfTouched(changesBeforePhase2, options.dryRun);
      const deferredResult = await this.processDeferredRecords(options, callbacks);
      totals.created += deferredResult.created;
      totals.updated += deferredResult.updated;
      totals.errors += deferredResult.errors;
    }

    if (!options.dryRun && totals.errors > 0) {
      throw new Error(`${totals.errors} record error${totals.errors === 1 ? '' : 's'} occurred; the push was not committed.`);
    }
    return totals;
  }

  private async commitPushTransaction(transactionManager: TransactionManager): Promise<void> {
    try {
      await transactionManager.commitTransaction();
    } catch (error) {
      throw new Error(DescribeCommitFailure(error, this.hostProvider()?.PlatformKey), { cause: error });
    }
  }

  /** Roll back, say truthfully what is left in the database, and wrap the failure. */
  private async abortPush(error: unknown, transactionManager: TransactionManager, run: PushRun): Promise<PushAbortedError> {
    const { options, callbacks } = run;
    let rolledBack = true;
    if (!options.dryRun) {
      callbacks?.onWarn?.('\n⚠️  Rolling back database transaction due to error...');
      rolledBack = await transactionManager.rollbackTransaction();
      if (rolledBack) {
        // The within-transaction reloads copied uncommitted rows into memory. A pool read
        // puts back only what survived the rollback (MJ#4836).
        await this.refreshHostMetadataAfterRollback(callbacks);
      }
      await this.writeFilesWithCommittedRecords(run);
      for (const line of DescribeRollbackOutcome(rolledBack, this.committedWrites, configManager.getOriginalCwd())) {
        callbacks?.onWarn?.(line);
      }
    }
    return new PushAbortedError({
      modes: [...new Set(this.directoryModes.values())],
      rolledBack,
      committedWrites: [...this.committedWrites],
      totals: { ...this.runningTotals },
      sqlLogPath: this.sqlLogFilePath,
      cause: error,
    });
  }

  /**
   * A file whose write was deferred to Phase 3 — it contains deletions — never reaches that phase
   * when the push fails. In an isolated directory its creates are committed all the same, so write
   * it now and keep it: otherwise the primary keys those rows were given exist only in the
   * database, and the next push creates them a second time.
   */
  private async writeFilesWithCommittedRecords(run: PushRun): Promise<void> {
    const committedFiles = new Set(this.committedWrites.map((w) => w.filePath));
    for (const deferred of this.deferredFileWrites.values()) {
      if (!committedFiles.has(deferred.filePath)) {
        continue;
      }
      try {
        const payload = deferred.isArray ? deferred.records : deferred.records[0];
        await JsonWriteHelper.writeOrderedRecordData(deferred.filePath, payload);
        this.syncMetadataEngine.invalidateCachedFile(deferred.filePath);
        run.fileBackupManager.releaseBackup(deferred.filePath);
        run.callbacks?.onWarn?.(
          `   kept ${path.relative(configManager.getOriginalCwd(), deferred.filePath) || deferred.filePath}: ` +
            `it holds records that are committed`
        );
      } catch (writeError) {
        run.callbacks?.onWarn?.(
          `Failed to write ${deferred.filePath} after a partial push: ${writeError instanceof Error ? writeError.message : String(writeError)}`
        );
      }
    }
  }

  /**
   * The database already committed, so the metadata files must keep what they were written with.
   * Drop the file backups so the caller's error path does not restore stale files.
   */
  private async failAfterCommit(error: unknown, run: PushRun): Promise<unknown> {
    await run.fileBackupManager.cleanup();
    const message = error instanceof Error ? error.message : String(error);
    run.callbacks?.onWarn?.(
      `⚠️  The database changes were committed, but a step after the commit failed: ${message}. ` +
        `Some metadata files or the incremental state may not match the database; run the push again to bring them in line.`
    );
    return error;
  }

  private async ensureTransactionClosed(transactionManager: TransactionManager, callbacks?: PushCallbacks): Promise<void> {
    if (!transactionManager.isInTransaction) {
      return;
    }
    const rolledBack = await transactionManager.rollbackTransaction();
    callbacks?.onWarn?.(
      rolledBack
        ? '⚠️  The push transaction was still open when the push ended, so it was rolled back.'
        : '❌ The push transaction was still open when the push ended, and rolling it back failed.'
    );
  }

  /** Apply incremental checksums and push timestamps. Called only after the push commits. */
  private async persistIncrementalState(syncRootDir: string, belowSyncRoot: boolean): Promise<void> {
    if (!this.stateManager) {
      return;
    }
    for (const [relativePath, checksum] of this.pendingChecksums) {
      this.stateManager.setFileChecksum(relativePath, checksum);
    }
    const pushedAt = new Date().toISOString();
    for (const relativeEntityDir of this.pushedEntityDirs) {
      this.stateManager.setLastPushTimestamp(relativeEntityDir, pushedAt);
    }
    await this.stateManager.pruneStaleChecksums(syncRootDir, belowSyncRoot ? this.pushedEntityDirs : undefined);
    await this.stateManager.save();
  }

  /** PHASE 1 over every entity directory, in order. */
  private async processAllEntityDirectories(run: PushRun): Promise<EntityPushResult> {
    const { entityDirs, options, callbacks } = run;
    const totals = emptyPushTotals();
    for (const [dirIdx, entityDir] of entityDirs.entries()) {
      // "X of N" position prefix — only when there's more than one directory.
      const progressPrefix = entityDirs.length > 1 ? `[${dirIdx + 1}/${entityDirs.length}] ` : '';
      const entityConfig = await loadEntityConfig(entityDir);
      if (!entityConfig) {
        const warning = `Skipping ${entityDir} - no valid entity configuration`;
        this.warnings.push(warning);
        callbacks?.onWarn?.(warning);
        totals.skipped++;
        continue;
      }
      const dirName = path.relative(process.cwd(), entityDir) || '.';
      this.useDirectoryMode(entityDir, options);
      this.announceDirectory(dirName, progressPrefix, entityConfig.entity, entityDir, options, callbacks);
      const firstChange = this.changeDetails.length;
      const result = await this.processEntityDirectory(
        entityDir, entityConfig, options, run.fileBackupManager, callbacks, run.syncRootDir
      );
      // Nested relatedEntities land in changeDetails under their own entity name, so the
      // directory's configured entity is not what decides the reload (MJ#4836).
      await this.reloadMetadataIfTouched(firstChange, options.dryRun);
      this.reportDirectoryResult(progressPrefix, dirName, result, options, callbacks);
      addPushTotals(totals, result);
      addPushTotals(this.runningTotals, result);
    }
    return totals;
  }

  private announceDirectory(
    dirName: string,
    progressPrefix: string,
    entityName: string,
    entityDir: string,
    options: PushOptions,
    callbacks?: PushCallbacks
  ): void {
    // The folder header is verbose-only; the live spinner still shows "[X/N] Processing <dir>…".
    if (options.verbose) {
      callbacks?.onLog?.(`\n📁 ${dirName}:`);
    }
    if (callbacks?.onProgress) {
      callbacks.onProgress(`${progressPrefix}Processing ${dirName}...`);
    } else {
      callbacks?.onLog?.(`   ⏳ Processing...`);
    }
    if (options.verbose) {
      callbacks?.onLog?.(`Processing ${entityName} in ${entityDir}`);
    }
  }

  /** One compact line per directory, plus the per-status breakdown in verbose mode. */
  private reportDirectoryResult(
    progressPrefix: string,
    dirName: string,
    result: EntityPushResult,
    options: PushOptions,
    callbacks?: PushCallbacks
  ): void {
    const dirTotal = result.created + result.updated + result.unchanged + result.deleted + result.skipped;
    const { text: dirSummary, changed: dirChanged } = this.formatDirectorySummary(progressPrefix, dirName, result, dirTotal);
    if (callbacks?.onProgress && callbacks?.onSuccess) {
      callbacks.onSuccess(dirSummary, dirChanged);
    } else {
      callbacks?.onLog?.(`   ${dirSummary}`);
    }
    if (options.verbose && (dirTotal > 0 || result.errors > 0)) {
      this.logDirectoryBreakdown(result, dirTotal, callbacks);
    }
  }

  private logDirectoryBreakdown(result: EntityPushResult, dirTotal: number, callbacks?: PushCallbacks): void {
    const lines: Array<[number, string]> = [
      [result.created, `   ✓ Created: ${result.created}`],
      [result.updated, `   ✓ Updated: ${result.updated}`],
      [result.deleted, `   ✓ Deleted: ${result.deleted}`],
      [result.deferred, `   ⏳ Deferred: ${result.deferred}`],
      [result.unchanged, `   - Unchanged: ${result.unchanged}`],
      [result.skipped, `   - Skipped: ${result.skipped}`],
      [result.errors, `   ✗ Errors: ${result.errors}`],
    ];
    callbacks?.onLog?.(`   Total processed: ${dirTotal} records`);
    for (const [count, line] of lines) {
      if (count > 0) {
        callbacks?.onLog?.(line);
      }
    }
  }

  private async processEntityDirectory(
    entityDir: string,
    entityConfig: any,
    options: PushOptions,
    fileBackupManager: FileBackupManager,
    callbacks?: PushCallbacks,
    syncRootDir?: string
  ): Promise<EntityPushResult> {
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let deleted = 0;
    let skipped = 0;
    let deferred = 0;
    let errors = 0;
    
    // Issue #4199: a push against an entity whose subclass is not loaded in this process
    // "succeeds" with a generic BaseEntity and silently skips the entity's custom logic. Say so.
    const subclassWarning = DescribeMissingEntitySubclass(String(entityConfig.entity ?? ''), { DryRun: options.dryRun });
    if (subclassWarning) {
      this.warnings.push(subclassWarning);
      callbacks?.onWarn?.(`⚠️  ${subclassWarning}`);
    }

    // Find all JSON files in the directory
    const pattern = entityConfig.filePattern || DEFAULT_RECORD_FILE_PATTERN;
    const files = await fastGlob(pattern, { ...RECORD_FILE_GLOB_OPTIONS, cwd: entityDir });
    
    if (options.verbose) {
      callbacks?.onLog?.(`Found ${files.length} files to process`);
    }
    
    // Process each file
    for (const filePath of files) {
      try {
        // Backup the file before any modifications (unless dry-run)
        if (!options.dryRun) {
          await fileBackupManager.backupFile(filePath);
        }
        
        // Check if file is already cached to avoid double I/O
        const { rawData: rawFileData, fileData } = await this.readRecordFile(filePath);

        // Keep unprocessed data to write back (preserves @file: references)
        const unprocessedRecords = Array.isArray(rawFileData) ? rawFileData : [rawFileData];
        const isArray = Array.isArray(rawFileData);

        // Compute checksum on the RESOLVED content (after @include preprocessing), with the content
        // of each @file: target folded in, so a change to an included or referenced file is
        // detected (#4190). @file: paths resolve against the entity folder, as push resolves them.
        let cachedChecksum: string | undefined;

        if (options.incremental && this.stateManager && syncRootDir) {
          const relativePath = path.relative(syncRootDir, filePath);
          cachedChecksum = await this.syncEngine.CalculateChecksumWithFileContent(fileData, entityDir);
          if (!this.stateManager.hasFileChanged(relativePath, cachedChecksum)) {
            const recordCount = Array.isArray(rawFileData) ? rawFileData.length : 1;
            if (options.verbose) {
              callbacks?.onLog?.(`   Skipping unchanged file: ${path.basename(filePath)}`);
            }
            unchanged += recordCount;
            continue;
          }
        }

        const records = Array.isArray(fileData) ? fileData : [fileData];
        
        // Analyze dependencies and get sorted records
        const analyzer = new RecordDependencyAnalyzer();
        const promotions = this.collectionPromotions();
        await promotions.Prepare(records, entityConfig.entity);
        const analysisResult = await analyzer.analyzeFileRecords(records, entityConfig.entity, promotions);
        for (const flattened of analysisResult.sortedRecords) {
          flattened.FilePath = filePath;
        }
        
        if (analysisResult.circularDependencies.length > 0) {
          callbacks?.onWarn?.(`⚠️  Circular dependencies detected in ${filePath}`);
          for (const cycle of analysisResult.circularDependencies) {
            callbacks?.onWarn?.(`   Cycle: ${cycle.join(' → ')}`);
          }
        }
        
        if (options.verbose) {
          callbacks?.onLog?.(`   Analyzed ${analysisResult.sortedRecords.length} records (including nested)`);
        }
        
        // Records are added to the batch context only AFTER a successful save (applyProcessResult),
        // so later lookups in this file see consistent state.
        const batchContext = new BatchContextIndex();

        const applyProcessResult = (result: ProcessRecordResult): void => {
          if (result.batchContextEntry) {
            batchContext.set(result.batchContextEntry.key, result.batchContextEntry.entity);
          }
          if (result.deferredRecord) {
            this.deferredRecords.push(result.deferredRecord);
          }
          if (result.warnings) {
            this.warnings.push(...result.warnings);
          }
          const resumed = result.resumedRecords?.length ?? 0;
          updated += resumed;
          unchanged -= resumed;
          if (result.isDeletedRecord) return;
          if (result.isDuplicate) {
            skipped++;
            return;
          }
          if (result.status === 'created') created++;
          else if (result.status === 'updated') updated++;
          else if (result.status === 'unchanged') unchanged++;
          else if (result.status === 'deleted') deleted++;
          else if (result.status === 'skipped') skipped++;
          else if (result.status === 'error') errors++;
          else if (result.status === 'deferred') {
            created++;
            deferred++;
          }
        };

        const levels =
          analysisResult.dependencyLevels && analysisResult.dependencyLevels.length > 0
            ? analysisResult.dependencyLevels
            : [analysisResult.sortedRecords];

        await this.runFileGraphs({
          filePath,
          entityDir,
          entityConfig,
          options,
          callbacks,
          batchContext,
          levels,
          applyResult: applyProcessResult,
          errorCount: () => errors,
        });
        
        // Check if this file has any deletion records (including nested relatedEntities)
        const hasDeletions = this.hasAnyDeletions(records);

        // Write back to file (handles both single records and arrays)
        // Use unprocessedRecords to preserve @file: references
        // Defer writing if file contains deletions - they'll be written after Phase 2
        if (!options.dryRun) {
          if (hasDeletions) {
            // Store for later writing after deletions complete
            this.deferredFileWrites.set(filePath, {
              filePath,
              records: unprocessedRecords,
              isArray
            });
          } else {
            // Write immediately for files without deletions
            if (isArray) {
              await JsonWriteHelper.writeOrderedRecordData(filePath, unprocessedRecords);
            } else {
              await JsonWriteHelper.writeOrderedRecordData(filePath, unprocessedRecords[0]);
            }
            // Drop the cached snapshot — file on disk no longer matches it,
            // and any later reader within this push must see fresh contents.
            this.syncMetadataEngine.invalidateCachedFile(filePath);
            // Non-atomic: this file's records are already committed, so a later failure must
            // not restore the old file and lose their primary keys and sync blocks.
            if (this.writeMode === 'isolated') {
              fileBackupManager.releaseBackup(filePath);
            }
          }
        }

        // Remember the checksum; it is stored only after the push commits (persistIncrementalState).
        // Uses resolved content (after @include) so included-file changes are tracked.
        if (this.stateManager && syncRootDir) {
          const relativePath = path.relative(syncRootDir, filePath);
          const checksum = cachedChecksum ?? (await this.syncEngine.CalculateChecksumWithFileContent(fileData, entityDir));
          this.pendingChecksums.set(relativePath, checksum);
        }
      } catch (fileError) {
        // Error details already logged by lower-level handlers, just re-throw
        throw fileError;
      }
    }

    // The push timestamp for this directory is stored only after the push commits.
    if (this.stateManager && syncRootDir) {
      this.pushedEntityDirs.push(path.relative(syncRootDir, entityDir));
    }

    return { created, updated, unchanged, deleted, skipped, deferred, errors };
  }

  /**
   * Run one file's JSON-root graphs, level by level. Atomic mode: one graph at a time on the host.
   * Isolated mode: `graphBatchSize` graphs at once, each on its own independent instance.
   * Fail-fast: the first failed record (thrown or `status: 'error'`) stops the file.
   */
  private async runFileGraphs(run: FileGraphRun): Promise<void> {
    const pendingWrites = new Map<string, CommittedWrite[]>();
    const pool = this.createGraphPool(pendingWrites, run.callbacks);
    pool.noteLevels(run.levels);
    this.heldBackRecords.clear();

    let runError: unknown;
    try {
      for (let levelIndex = 0; levelIndex < run.levels.length; levelIndex++) {
        await this.runGraphLevel(run, pool, pendingWrites, levelIndex);
      }
    } catch (e) {
      pool.markFailed();
      runError = e;
    }
    const settleError = await pool.releaseAll();
    if (runError) throw runError;
    if (settleError) throw settleError;
  }

  private createGraphPool(pendingWrites: Map<string, CommittedWrite[]>, callbacks?: PushCallbacks): GraphProviderPool {
    return new GraphProviderPool(this.hostProvider(), {
      mode: this.writeMode === 'isolated' ? 'independent' : 'host',
      log: (msg) => callbacks?.onLog?.(msg),
      onGraphSettled: (graphId, outcome) => this.recordGraphOutcome(pendingWrites, graphId, outcome),
    });
  }

  /** Non-atomic mode: a graph whose instance committed leaves its writes in the database. */
  private recordGraphOutcome(pendingWrites: Map<string, CommittedWrite[]>, graphId: string, outcome: GraphSettleOutcome): void {
    const writes = pendingWrites.get(graphId);
    pendingWrites.delete(graphId);
    if (writes && outcome === 'committed') {
      this.committedWrites.push(...writes);
    }
  }

  private async runGraphLevel(
    run: FileGraphRun,
    pool: GraphProviderPool,
    pendingWrites: Map<string, CommittedWrite[]>,
    levelIndex: number
  ): Promise<void> {
    const byGraph = groupRecordsByGraphId(run.levels[levelIndex]);
    const graphIds = Array.from(byGraph.keys());
    const batchSize = this.graphBatchSize;
    if (run.options.verbose && graphIds.length > 1) {
      run.callbacks?.onLog?.(
        `   Level ${levelIndex}: ${run.levels[levelIndex].length} records in ${graphIds.length} graphs (batch ${batchSize}, ${this.writeMode})`
      );
    }
    for (let i = 0; i < graphIds.length; i += batchSize) {
      const batchIds = graphIds.slice(i, i + batchSize);
      const outcomes = await Promise.all(
        batchIds.map((graphId) => this.runGraph(run, pool, graphId, byGraph.get(graphId) ?? []))
      );
      this.applyGraphOutcomes(run, pool, pendingWrites, outcomes.flat());
      const drainError = await pool.drainBatch(batchIds, levelIndex);
      if (drainError) throw drainError;
    }
  }

  /** One graph's records, in order, on the graph's provider. Stops at the first thrown error. */
  private async runGraph(
    run: FileGraphRun,
    pool: GraphProviderPool,
    graphId: string,
    records: FlattenedRecord[]
  ): Promise<GraphRecordOutcome[]> {
    const provider = await pool.obtain(graphId);
    const outcomes: GraphRecordOutcome[] = [];
    for (const record of records) {
      try {
        const result = await this.processFlattenedRecord(
          record, run.entityDir, run.options, run.batchContext, run.callbacks, run.entityConfig, true,
          provider as unknown as IMetadataProvider
        );
        // Read the depth NOW: a save that settled its own scope is already committed in isolated
        // mode, and that is true whatever the rest of the graph goes on to do.
        outcomes.push({ success: true, result, record, graphId, settled: provider.TransactionDepth === 0 });
      } catch (error) {
        pool.markFailed();
        outcomes.push({ success: false, error, record, graphId });
        break;
      }
    }
    return outcomes;
  }

  /**
   * Apply a batch's results. Successful writes are tracked first, so a failure still reports
   * what isolated graphs committed. Then the first thrown error, or any counted record
   * error outside a dry run, stops the push.
   */
  private applyGraphOutcomes(
    run: FileGraphRun,
    pool: GraphProviderPool,
    pendingWrites: Map<string, CommittedWrite[]>,
    outcomes: GraphRecordOutcome[]
  ): void {
    let firstFailure: GraphRecordFailure | undefined;
    for (const outcome of outcomes) {
      if (outcome.success === false) {
        firstFailure ??= outcome;
        continue;
      }
      run.applyResult(outcome.result);
      if (outcome.result.status === 'error') {
        // A non-throwing record error must not commit leftover graph depth.
        pool.markFailed();
      }
      this.trackPendingWrite(pendingWrites, run.filePath, outcome);
    }
    if (firstFailure) {
      this.throwRecordFailure(firstFailure, run.callbacks);
    }
    const errorCount = run.errorCount();
    if (!run.options.dryRun && errorCount > 0) {
      throw new Error(
        `${errorCount} record${errorCount === 1 ? '' : 's'} in ${path.basename(run.filePath)} could not be pushed ` +
          `(see the errors above). The push stops at the first failed record.`
      );
    }
  }

  private trackPendingWrite(pendingWrites: Map<string, CommittedWrite[]>, filePath: string, outcome: GraphRecordSuccess): void {
    if (this.writeMode !== 'isolated') {
      return; // shared: nothing commits before the push transaction does
    }
    const status = committedStatusOf(outcome.result);
    if (!status) {
      return;
    }
    const newWrites: CommittedWrite[] = (outcome.result.resumedRecords ?? []).map((resumed) => ({
      filePath,
      entityName: resumed.entityName,
      recordPath: resumed.path,
      status: 'updated',
    }));
    newWrites.push({
      filePath,
      entityName: outcome.record.entityName,
      recordPath: outcome.record.path,
      status,
    });
    if (outcome.settled) {
      // Committed as it was saved. Reporting it now means a later rollback of the graph's leftover
      // depth cannot make this write disappear from the report while its row is in the database.
      this.committedWrites.push(...newWrites);
      return;
    }
    const writes = pendingWrites.get(outcome.graphId) ?? [];
    writes.push(...newWrites);
    pendingWrites.set(outcome.graphId, writes);
  }

  private throwRecordFailure(failure: GraphRecordFailure, callbacks?: PushCallbacks): never {
    const rec = failure.record;
    const err = this.locateRecordError(failure.error instanceof Error ? failure.error : new Error(String(failure.error)), rec);
    callbacks?.onLog?.(`\n❌ Processing failed for ${rec.entityName} at ${rec.path}`);
    callbacks?.onLog?.(`   ${err.message}\n`);
    if (err.stack) {
      callbacks?.onLog?.(`   Stack: ${err.stack}\n`);
    }
    throw err;
  }

  /**
   * For an unset `@env:` variable, an error that names the record file with the record's start line,
   * the entity and the field: `/abs/file.json:12: Entity fields.Name uses @env:VAR, which is not set`.
   * Other errors are returned as they are.
   */
  private locateRecordError(error: Error, record: FlattenedRecord): Error {
    if (!(error instanceof EnvVariableNotSetError)) {
      return error;
    }
    const field = error.Field ?? 'a field';
    const message = `${this.recordLocation(record)}: ${error.EntityName ?? record.entityName} ${field} uses @env:${error.VariableName}, which is not set`;
    return new Error(message, { cause: error });
  }

  /** `/abs/file.json:12` for a record from a file (the line where the record starts, when found), else the record path. */
  private recordLocation(record: FlattenedRecord): string {
    if (!record.FilePath) {
      return record.path;
    }
    const filePath = path.resolve(record.FilePath);
    try {
      const line = RecordStartLine(fs.readFileSync(filePath, 'utf8'), record.path);
      return line === undefined ? filePath : `${filePath}:${line}`;
    } catch {
      return filePath;
    }
  }

  protected async processFlattenedRecord(
    flattenedRecord: FlattenedRecord,
    entityDir: string,
    options: PushOptions,
    batchContext: BatchContext,
    callbacks?: PushCallbacks,
    entityConfig?: EntityConfig,
    allowDefer: boolean = true,
    recordProvider?: IMetadataProvider
  ): Promise<ProcessRecordResult> {
    const metadata = new Metadata(); // global-provider-ok: metadata sync operates on the configured provider only
    const { record, entityName, parentContext, id: recordId } = flattenedRecord;

    // Accumulate warnings locally instead of mutating this.warnings directly.
    // These are returned in the result and applied sequentially after Promise.all().
    const localWarnings: string[] = [];

    // Skip deletion records - they're handled in Phase 2
    // File writing is deferred for files containing deletions
    // Mark with special flag so they don't count in Phase 1 stats at all
    if (record.deleteRecord && record.deleteRecord.delete === true) {
      return { status: 'unchanged', isDuplicate: false, isDeletedRecord: true };
    }

    // Use the unique record ID from the flattened record for batch context
    // This ensures we can properly find parent entities even when they're new
    const lookupKey = recordId;
    
    // Check if already in batch context; the deferred retry runs again for a record the main pass added
    const existingEntry = batchContext.get(lookupKey);
    if (existingEntry && allowDefer) {
      // Already processed
      return { status: 'unchanged', isDuplicate: true };
    }

    let entity: BaseEntity;

    // Parent entity from the batch context, for @parent refs in primaryKey
    let parentEntity: BaseEntity | BatchContextStub | null = null;
    if (parentContext) {
      const parentRecordId = flattenedRecord.dependencies.values().next().value;
      if (parentRecordId) {
        parentEntity = batchContext.get(parentRecordId) || null;
      }
    }

    // Record-level skip (--incremental only): if the record has a stored
    // checksum and it matches the current fields, nothing changed — skip
    // without touching the DB. The checksum is embedded in the JSON
    // (record.sync.checksum) and was stored after the last successful save,
    // so a match means fields are identical. We still add a lightweight stub
    // to the batch context so child records at later dependency levels can
    // resolve @parent:ID references.
    //
    // Gated on options.incremental so non-incremental pushes still load the
    // entity and reassert JSON values over the DB. This preserves the implicit
    // drift-correction behavior single-env workflows rely on, and prevents
    // silent no-ops when seeding a fresh DB from JSON files that already
    // carry stored checksums from another environment.
    // The deferred retry (allowDefer false) never takes this shortcut: the first pass left fields unsaved
    // A record whose relatedEntities are saved as collection items never takes the shortcut: its
    // checksum does not cover those items, so an edit to one would be skipped.
    const hasPromotedGroups = this.collectionPromotions().PromotedGroups(entityName, record).length > 0;
    if (allowDefer && options.incremental && record.sync?.checksum && record.fields && record.primaryKey && !record.deleteRecord && !hasPromotedGroups) {
      // Use calculateChecksumWithFileContent so @file: reference changes are detected.
      // This reads local files (fast) rather than hitting the DB (slow). The stored
      // checksum was also computed with file content and composition payloads, so the comparison is apples-to-apples.
      const checksumPayload = this.buildRecordChecksumPayload(record);
      const currentChecksum = await this.syncEngine.calculateChecksumWithFileContent(checksumPayload, entityDir);
      if (currentChecksum === record.sync.checksum) {
        // Lightweight stub — just enough for @parent:ID and @lookup resolution. No entity load.
        // @env:, @parent: and @owner: key values are resolved without a DB call, so a child's @parent:
        // reference copies the value; other key values (such as @lookup:) stay raw.
        const keyCollector: SyncResolutionCollector = { notes: [], fieldPrefix: 'primaryKey', EnvFields: new Map() };
        const shortcutKey = await this.resolvePrimaryKey(record.primaryKey, entityDir, parentEntity, batchContext, keyCollector, recordProvider, true);
        const allFields = { ...record.fields, ...shortcutKey };
        const stub = {
          EntityInfo: { Name: entityName, PrimaryKeys: Object.keys(record.primaryKey).map(k => ({ Name: k })), Fields: Object.keys(allFields).map(k => ({ Name: k })) },
          Get: (field: string) => allFields[field],
          GetAll: () => allFields,
        } satisfies BatchContextStub;
        const batchContextEntry = { key: lookupKey, entity: stub };
        return { status: 'unchanged', isDuplicate: false, batchContextEntry };
      }
    }

    // Get or create entity instance
    entity = recordProvider
      ? await recordProvider.GetEntityObject(entityName, this.contextUser)
      : await metadata.GetEntityObject(entityName, this.contextUser);
    if (!entity) {
      throw new Error(`Failed to create entity object for ${entityName}`);
    }

    if (parentContext && !parentEntity) {
      throw new Error(`Parent entity not found in batch context for ${entityName}. Parent dependencies: ${Array.from(flattenedRecord.dependencies).join(', ')}`);
    }

    // Check if record exists
    // Process primaryKey values through processFieldValue to resolve @lookup, @parent, etc.
    // Create a resolution collector to track @lookup and @parent resolutions
    const resolutionCollector: SyncResolutionCollector = { notes: [], fieldPrefix: 'primaryKey', EnvFields: new Map(), LookupSources: new Map() };
    // Reads the same EnvFields map, so fields recorded later are masked too
    const envMask = new EnvDisplayMask(resolutionCollector.EnvFields);

    let resolvedPrimaryKey: Record<string, unknown> | undefined;
    if (record.primaryKey && Object.keys(record.primaryKey).length > 0) {
      resolvedPrimaryKey = await this.resolvePrimaryKey(record.primaryKey, entityDir, parentEntity, batchContext, resolutionCollector, recordProvider);
    }

    let exists = false;
    let isNew = false;

    if (resolvedPrimaryKey && Object.keys(resolvedPrimaryKey).length > 0) {
      // First check if the record exists using the sync engine's loadEntity method
      // This avoids the "Error in BaseEntity.Load" message for missing records
      const existingEntity = await this.syncEngine.loadEntity(entityName, resolvedPrimaryKey, recordProvider);
      
      if (existingEntity) {
        // Record exists, use the loaded entity
        entity = existingEntity;
        if (recordProvider) {
          entity.BindProvider(recordProvider as unknown as IEntityDataProvider);
        }
        exists = true;
      } else {
        // Record doesn't exist in database
        const autoCreate = this.syncConfig?.push?.autoCreateMissingRecords ?? false;
        const pkDisplay = Object.entries(resolvedPrimaryKey)
          .map(([key, value]) => `${key}=${envMask.NewValue(key, String(value))}`)
          .join(', ');

        if (!autoCreate) {
          const warning = `Record not found: ${entityName} with primaryKey {${pkDisplay}}. To auto-create missing records, set push.autoCreateMissingRecords=true in .mj-sync.json`;
          localWarnings.push(warning);
          callbacks?.onWarn?.(warning);
          // Counted as an error below — surface it structurally too (this path
          // returns rather than throws, so it wouldn't otherwise reach onRecordError).
          callbacks?.onRecordError?.({
            entityName,
            path: flattenedRecord.path,
            primaryKey: pkDisplay,
            message: `Record not found: ${entityName} {${pkDisplay}} (set push.autoCreateMissingRecords=true to auto-create)`,
          });
          return { status: 'error', isDuplicate: false, warnings: localWarnings }; // This will be counted as error, not skipped
        } else {
          // Log that we're creating the missing record
          if (options.verbose) {
            callbacks?.onLog?.(`📝 Creating missing ${entityName} record with primaryKey {${pkDisplay}}`);
          }
        }
      }
    }

    if (!exists) {
      entity.NewRecord();
      isNew = true;

      // Set primary key values for new records if provided (use resolved values)
      if (resolvedPrimaryKey) {
        for (const [pkField, pkValue] of Object.entries(resolvedPrimaryKey)) {
          entity.Set(pkField, pkValue);
        }
      }
    }

    // Fields left alone for now because the row already holds the value a later folder sets again
    const heldBack = new Map<string, unknown>();
    const setField = (name: string, value: unknown): void => {
      if (!isNew && this.isRestoredByLaterFolder(entityDir, flattenedRecord, entity, name, value)) {
        heldBack.set(name, value);
      } else {
        entity.Set(name, value);
      }
    };

    // Track fields set by record.fields or folder defaults (used by direct EntityField inserts)
    const appliedDefaultFieldNames = new Set<string>();

    // Apply defaults if entityConfig is provided
    if (entityConfig) {
      const defaultsCollector: SyncResolutionCollector = { notes: [], fieldPrefix: 'fields', EnvFields: new Map() };
      // Folder defaults come from the record file's folders
      const recordFile = flattenedRecord.FilePath ?? path.join(entityDir, '.record.json');
      const skippedDefaults = new Map<string, string>();
      const defaults = await this.syncEngine.buildDefaults(recordFile, entityConfig, defaultsCollector, skippedDefaults);

      // Field names match the entity's fields without case; a default for a virtual property applies when the entity has that property
      const recordFields = new RecordFieldNames(record.fields);

      // A default left out for an unset optional variable warns when the record would have used it
      for (const [field, variableName] of skippedDefaults) {
        const name = EntityFieldName(entity, field) ?? (field in entity ? field : undefined);
        if (name && !recordFields.Has(name)) {
          const warning = OptionalEnvSkipMessage(entityName, name, variableName);
          localWarnings.push(warning);
          callbacks?.onWarn?.(`⚠️  ${warning}`);
          AddSkippedOptionalEnvField(resolutionCollector.EnvFields, name, variableName);
        }
      }

      // Apply defaults only to fields not explicitly set in record.fields
      for (const [field, value] of Object.entries(defaults)) {
        const name = EntityFieldName(entity, field) ?? (field in entity ? field : undefined);
        if (name && !recordFields.Has(name)) {
          setField(name, value);
          appliedDefaultFieldNames.add(name.toLowerCase());
          const variables = defaultsCollector.EnvFields?.get(field);
          if (variables) {
            resolutionCollector.EnvFields?.set(name, variables);
          }
        }
      }
    }

    // Store original field values to preserve @ references
    const originalFields = { ...record.fields };

    // Process field values with parent context and batch context
    // Note: parentEntity was already resolved above for primaryKey processing
    // Process each field with better error reporting
    // Track if we hit any deferrable lookup errors
    let hasDeferrableLookupError = false;

    // Switch the collector to track field resolutions
    resolutionCollector.fieldPrefix = 'fields';

    for (const [fieldName, fieldValue] of Object.entries(record.fields)) {
      try {
        const processedValue = await this.syncEngine.processFieldValue(
          fieldValue,
          entityDir,
          parentEntity,
          null, // rootRecord
          0,
          batchContext, // Pass batch context for lookups
          resolutionCollector,
          fieldName,
          recordProvider
        );
        const fieldInfo = entity.GetFieldByName(fieldName);
        const fieldType = (fieldInfo?.EntityFieldInfo?.Type || '').trim().toLowerCase();
        const isUuidField = fieldType === 'uniqueidentifier' || fieldType === 'uuid';
        const currentValue = fieldInfo ? entity.Get(fieldName) : undefined;

        // `@file:` references that point at a `.json` file return the parsed
        // object (sync-engine.ts:304 — "Let BaseEntity handle serialization").
        // BaseEntity does NOT auto-stringify: passing a plain object straight
        // through to a text/varchar column lands in PG (and SQL Server's pg
        // driver wraps `obj.toString()` → the literal string
        // `[object Object]`. This poisoned 89 AI-prompt OutputExample +
        // ComponentLibrary LintRules rows on every "idempotent" push because
        // the metadata file held real JSON but the DB held the toString
        // garbage, so the diff was perpetual. Stringify here for any non-PK
        // field whose target type is a string-shaped column.
        let valueToSet: unknown = processedValue;
        if (
          processedValue !== null
          && typeof processedValue === 'object'
          && !Array.isArray(processedValue)
          && fieldInfo
          && this.isTextLikeColumn(fieldType)
        ) {
          valueToSet = JSON.stringify(processedValue);
        }

        // Skip the Set when an existing record's UUID-typed field already
        // equals the new value modulo case. PG returns UUIDs lowercase by
        // default; metadata files authored against SQL Server use uppercase.
        // A naive Set() trips BaseEntity dirty tracking via string equality
        // and re-issues spUpdate every push — turning every "idempotent"
        // sync run into hundreds of no-op updates that immediately drift
        // back. UUIDsEqual handles the canonical-equality semantics that
        // CLAUDE.md mandates for any UUID comparison.
        if (
          !isNew
          && isUuidField
          && typeof valueToSet === 'string'
          && typeof currentValue === 'string'
          && UUIDsEqual(currentValue, valueToSet)
        ) {
          // Same UUID, different case — leave the field alone so Dirty
          // stays false and this record stays in the Unchanged bucket.
        } else {
          setField(fieldName, valueToSet);
        }
      } catch (fieldError: unknown) {
        if (fieldError instanceof EnvVariableNotSetError) {
          throw fieldError.ForField(`fields.${fieldName}`);
        }
        if (fieldError instanceof OptionalEnvMissingError) {
          const warning = OptionalEnvSkipMessage(entityName, fieldName, fieldError.VariableName);
          localWarnings.push(warning);
          callbacks?.onWarn?.(`⚠️  ${warning}`);
          AddSkippedOptionalEnvField(resolutionCollector.EnvFields, EntityFieldName(entity, fieldName) ?? fieldName, fieldError.VariableName);
          continue;
        }
        // Check if this is a deferrable lookup error first
        if (fieldError instanceof DeferrableLookupError) {
          // If allowDefer is false, we're in deferred processing mode - can't defer again
          if (!allowDefer) {
            const err = fieldError as DeferrableLookupError;
            throw new Error(`Deferred lookup still failed: ${err.message}`);
          }

          // Mark that we need to defer this entire record
          hasDeferrableLookupError = true;

          // Log that we're deferring this lookup
          if (options.verbose) {
            callbacks?.onLog?.(`   ⏳ Deferring lookup for ${entityName}.${fieldName} -> ${fieldError.entityName}`);
          }
          // Don't set this field - continue to try other fields
          // We'll re-process the entire record later
          continue;
        }

        // For other errors, use enhanced error reporting
        const err = fieldError as Error;
        const primaryKeyInfo = record.primaryKey ? JSON.stringify(record.primaryKey) : 'NEW';

        // Helper to log to both console and callbacks
        const logError = (msg: string) => {
          console.error(msg);
          callbacks?.onLog?.(msg);
        };

        // Check if this is a lookup failure
        if (err.message?.includes('Lookup failed:')) {
          logError(`\n❌ LOOKUP FAILURE in ${entityName} (${primaryKeyInfo})`);
          logError(`   Field: ${fieldName}`);
          logError(`   Value: ${fieldValue}`);
          logError(`   Error: ${err.message}`);
          logError(`   Tip: Check if the referenced record exists in the target entity\n`);
        } else if (err.message?.includes('Entity not found:')) {
          logError(`\n❌ ENTITY NOT FOUND in ${entityName} (${primaryKeyInfo})`);
          logError(`   Field: ${fieldName}`);
          logError(`   Value: ${fieldValue}`);
          logError(`   Error: ${err.message}`);
          logError(`   Tip: Check if the entity name is spelled correctly\n`);
        } else if (err.message?.includes('Field') && err.message?.includes('not found')) {
          logError(`\n❌ FIELD NOT FOUND in ${entityName} (${primaryKeyInfo})`);
          logError(`   Field: ${fieldName}`);
          logError(`   Value: ${fieldValue}`);
          logError(`   Error: ${err.message}`);
          logError(`   Tip: Check if the field name exists in the target entity\n`);
        } else if (err.message?.includes('File not found:')) {
          logError(`\n❌ FILE NOT FOUND in ${entityName} (${primaryKeyInfo})`);
          logError(`   Field: ${fieldName}`);
          logError(`   Value: ${fieldValue}`);
          logError(`   Error: ${err.message}`);
          logError(`   Tip: Check if the file path is correct relative to ${entityDir}\n`);
        } else {
          logError(`\n❌ FIELD PROCESSING ERROR in ${entityName} (${primaryKeyInfo})`);
          logError(`   Field: ${fieldName}`);
          logError(`   Value: ${fieldValue}`);
          logError(`   Error: ${err.message}\n`);
        }

        // Re-throw with enhanced context
        throw new Error(`Failed to process field '${fieldName}' in ${entityName}: ${err.message}`);
      }
    }

    // Note: If we had deferred fields, we still continue to save the record
    // The deferred fields are not set, but other fields are. We'll queue for
    // re-processing after save succeeds.

    // Apply first-class composition axes (embeds, collections, extension) onto entity before Save (§5)
    await this.applyCompositionAxes(
      entity,
      record,
      entityName,
      entityDir,
      batchContext,
      resolutionCollector,
      options,
      callbacks,
      entityConfig,
      recordProvider
    );

    const alwaysPush = this.syncConfig?.push?.alwaysPush ?? false;
    // The deferred retry (allowDefer false) runs after the later folder, whose values are then final
    if (heldBack.size > 0 && allowDefer) {
      // A record with @env: values is saved the usual way, which hides them in the change log and SQL log
      if (entity.Dirty || alwaysPush || hasDeferrableLookupError || !envMask.IsEmpty) {
        heldBack.forEach((value, name) => entity.Set(name, value));
      } else {
        this.holdBackFields({ Record: flattenedRecord, Entity: entity, Fields: heldBack });
      }
    }

    // Check if the record is actually dirty before considering it changed
    let isDirty = entity.Dirty;
    
    // Force dirty state if alwaysPush is enabled
    if (alwaysPush && !isNew) {
      isDirty = true;
    }
    
    // Also check if file content or composition payload has changed
    if (!isDirty && !isNew && record.sync) {
      const checksumPayload = this.buildRecordChecksumPayload(record, originalFields);
      const currentChecksum = await this.syncEngine.calculateChecksumWithFileContent(checksumPayload, entityDir);
      if (currentChecksum !== record.sync.checksum) {
        isDirty = true;
        if (options.verbose) {
          callbacks?.onLog?.(`📄 File content changed for ${entityName} record (checksum mismatch)`);
        }
      }
    }
    
    // This record is about to be written, so its graph takes this folder's values first (for example
    // Draft, before a step of an Active tour changes). The later folder then sets its values again.
    const resumedRecords = allowDefer && (isNew || entity.Dirty || alwaysPush)
      ? await this.saveHeldBackFields(flattenedRecord.graphId, options, entityConfig)
      : [];

    // If updating an existing record that's dirty, capture what changed for the
    // end-of-run recap. The inline diff is verbose-only now: the recap is the default
    // surface, and emitting the diff mid-spinner previously garbled the spinner line.
    if (!isNew && isDirty) {
      const changes = entity.GetChangesSinceLastSave();
      const changeKeys = Object.keys(changes);
      if (changeKeys.length > 0) {
        // Get primary key info for display
        const entityInfo = this.syncEngine.getEntityInfo(entityName);
        const primaryKeyDisplay: string[] = [];
        if (entityInfo) {
          for (const pk of entityInfo.PrimaryKeys) {
            primaryKeyDisplay.push(`${pk.Name}: ${envMask.NewValue(pk.Name, String(entity.Get(pk.Name)))}`);
          }
        }

        const fieldDiffs = changeKeys.map((fieldName) => {
          const field = entity.GetFieldByName(fieldName);
          const envName = field?.Name ?? fieldName;
          return {
            field: fieldName,
            oldValue: envMask.OldValue(envName, this.formatFieldValue(field ? field.OldValue : undefined)),
            newValue: envMask.NewValue(envName, this.formatFieldValue((changes as Record<string, unknown>)[fieldName])),
          };
        });
        this.changeDetails.push({
          entityName,
          primaryKey: primaryKeyDisplay.join(', '),
          Operation: 'updated',
          fields: fieldDiffs,
        });

        if (options.verbose) {
          callbacks?.onLog?.(`📝 Updating ${entityName} record:`);
          if (primaryKeyDisplay.length > 0) {
            callbacks?.onLog?.(`   Primary Key: ${primaryKeyDisplay.join(', ')}`);
          }
          callbacks?.onLog?.(`   Changes:`);
          for (const diff of fieldDiffs) {
            callbacks?.onLog?.(`     ${diff.field}: ${diff.oldValue} → ${diff.newValue}`);
          }
        }
      }
    }

    if (!isNew && !isDirty && !hasDeferrableLookupError) {
      // Record already exists and nothing changed — skip save to avoid unnecessary DB writes and side-effects
      const batchContextEntry = { key: lookupKey, entity };
      return {
        isDuplicate: false,
        batchContextEntry,
        warnings: localWarnings.length > 0 ? localWarnings : undefined,
        status: 'unchanged',
      };
    }

    // A literal key that missed can still collide on a unique key with a row this database made
    // under another ID: report that row instead of a constraint violation (#4400).
    if (isNew && resolvedPrimaryKey && Object.keys(resolvedPrimaryKey).length > 0) {
      await this.checkNaturalKey(entity, resolvedPrimaryKey, envMask, recordProvider);
    }

    // A dry run stops here, after the same change detection a real push uses, so an
    // in-sync record reports unchanged above rather than "would update" (#4529).
    if (options.dryRun) {
      // Still add to batch context so child records at later dependency levels
      // can resolve @parent references. Without this, dry-run fails on any
      // metadata with parent-child nesting (e.g. Actions → Action Params).
      const batchContextEntry = { key: lookupKey, entity };
      if (exists) {
        callbacks?.onLog?.(`[DRY RUN] Would update ${entityName} record`);
        return { status: 'updated', batchContextEntry, resumedRecords, warnings: localWarnings.length > 0 ? localWarnings : undefined };
      } else {
        callbacks?.onLog?.(`[DRY RUN] Would create ${entityName} record`);
        // A real push records the create after Save; a dry run records it here so the
        // recap counts it. Only a key the record declares is shown: NewRecord() assigns
        // a throwaway UUID that changes every run and is never the one a push writes.
        const entityInfo = this.syncEngine.getEntityInfo(entityName);
        const primaryKeyDisplay = (entityInfo?.PrimaryKeys ?? [])
          .filter((pk) => KeyFieldValue(resolvedPrimaryKey, pk.Name) != null || KeyFieldValue(record.fields, pk.Name) != null)
          .map((pk) => `${pk.Name}: ${envMask.NewValue(pk.Name, String(KeyFieldValue(resolvedPrimaryKey, pk.Name) ?? entity.Get(pk.Name)))}`);
        this.changeDetails.push({
          entityName,
          primaryKey: primaryKeyDisplay.length > 0 ? primaryKeyDisplay.join(', ') : 'new',
          Operation: 'created',
          fields: [],
        });
        return { status: 'created', batchContextEntry, resumedRecords, warnings: localWarnings.length > 0 ? localWarnings : undefined };
      }
    }
    
    this.registerEnvSqlFields(entity, resolutionCollector.EnvFields, isNew || alwaysPush);
    this.registerPendingEnvSqlChildFields(resolutionCollector);
    // Key and foreign-key values from @lookup are logged as subqueries on the natural key (#5626)
    this.lookupSqlLog?.Rewriter.RegisterEntityLookups(entity, resolutionCollector.LookupSources);

    // Save the record with detailed error logging
    const keyBeforeSave = new Map(entity.PrimaryKeys.map((pk) => [pk.Name, entity.Get(pk.Name)]));
    const recordName = entity.Get('Name');
    const recordKeyText = this.recordIdLabel(entity, envMask);
    // Free error text can hold a value of any variable push resolved, composition children included
    const errorTextMask = EnvDisplayMask.ForVariables(this.syncEngine.ResolvedEnvVariables);
    
    let saveResult;
    try {
      // Skip embedding generation during sync — vectors can be computed later by the
      // API server. This avoids loading the ~50MB Xenova model in short-lived CLI processes.
      entity.SkipEmbeddings = true;
      const saveOptions = new EntitySaveOptions();
      if (alwaysPush) saveOptions.IgnoreDirtyState = true;
      if (entityConfig?.push?.skipGeoCoding) saveOptions.SkipGeoCoding = true;
      // A metadata push writes seeded content under D55, not an edit: each save runs inside the explicit
      // server operation the approval code checks, so the pre-edit fingerprint recording is skipped for it.
      if (isNew && IsEntityFieldEntityName(entityName)) {
        const explicitFieldNames = new Set<string>(appliedDefaultFieldNames);
        for (const fieldName of Object.keys(record.fields ?? {})) {
          explicitFieldNames.add(fieldName.trim().toLowerCase());
        }
        const created = await RunAsMetadataPush(() =>
          this.createEntityFieldRecord(entity, explicitFieldNames, saveOptions, recordProvider)
        );
        saveResult = created.Saved;
        entity = created.Entity;
      } else {
        saveResult = await this.savePushedEntity(entity, [...Object.keys(record.fields), ...appliedDefaultFieldNames], saveOptions);
      }
    } catch (saveError: any) {
      // Helper to log to both console and callbacks
      const logError = (msg: string) => {
        console.error(msg);
        callbacks?.onLog?.(msg);
      };

      logError(`\n❌ SAVE EXCEPTION for ${entityName}`);
      logError(`   Record ID: ${recordKeyText}`);
      logError(`   Record Name: ${recordName ? envMask.NewValue('Name', String(recordName)) : 'N/A'}`);
      logError(`   File Path: ${flattenedRecord.path}`);
      logError(`   Error: ${errorTextMask.MaskText(String(saveError.message || saveError))}`);

      // Check for specific error patterns
      if (saveError.message?.includes('Cannot insert the value NULL')) {
        logError(`   Tip: A required field is NULL. Check the entity's required fields.`);
      } else if (saveError.message?.includes('FOREIGN KEY constraint')) {
        logError(`   Tip: Foreign key constraint violation. Check that referenced records exist.`);
      } else if (saveError.message?.includes('duplicate key')) {
        logError(`   Tip: Duplicate key violation. A record with these values already exists.`);
      } else if (saveError.message?.includes('Incorrect syntax')) {
        logError(`   Tip: SQL syntax error. Check for special characters in field values.`);
      }

      // Log problematic field values for debugging
      logError(`\n   Failed entity field values:`);
      for (const field of entity.Fields) {
        const value = entity.Get(field.Name);
        if (value !== null && value !== undefined) {
          const displayValue = typeof value === 'string' && value.length > 100
            ? value.substring(0, 100) + '...'
            : value;
          logError(`     ${field.Name}: ${envMask.NewValue(field.Name, String(displayValue))}`);
        }
      }
      logError(''); // Empty line for readability
      throw MaskedError(saveError, errorTextMask);
    }
    
    if (!saveResult) {
      // Helper to log to both console and callbacks
      const logError = (msg: string) => {
        console.error(msg);
        callbacks?.onLog?.(msg);
      };

      logError(`\n❌ SAVE RETURNED FALSE for ${entityName}`);
      logError(`   Record ID: ${recordKeyText}`);
      logError(`   Record Name: ${recordName ? envMask.NewValue('Name', String(recordName)) : 'N/A'}`);
      logError(`   File Path: ${flattenedRecord.path}`);

      // Log the LatestResult for debugging
      if (entity.LatestResult) {
        const completeMessage = entity.LatestResult.CompleteMessage;
        if (completeMessage) {
          logError(`   Database Error: ${errorTextMask.MaskText(completeMessage)}`);
        }
        if ((entity.LatestResult as any).SQL) {
          // Don't log the full SQL as it might be huge, just indicate it's available
          logError(`   SQL Statement: [Available - check entity.LatestResult.SQL if needed]`);
        }
      }

      // Log field values that might be problematic
      logError(`\n   Entity field values:`);
      for (const field of entity.Fields) {
        const value = entity.Get(field.Name);
        if (value !== null && value !== undefined) {
          const displayValue = typeof value === 'string' && value.length > 100
            ? value.substring(0, 100) + '...'
            : value;
          logError(`     ${field.Name}: ${envMask.NewValue(field.Name, String(displayValue))}`);
        }
      }
      logError(''); // Empty line for readability
      // Build detailed error information
      const entityInfo = this.syncEngine.getEntityInfo(entityName);
      const primaryKeyInfo: string[] = [];
      const fieldInfo: string[] = [];
      
      // Collect primary key information
      if (entityInfo) {
        for (const pk of entityInfo.PrimaryKeys) {
          const pkValue = entity.Get(pk.Name);
          primaryKeyInfo.push(`${pk.Name}=${envMask.NewValue(pk.Name, this.formatFieldValue(pkValue))}`);
        }
      }
      
      // Collect field values that were being saved
      for (const [fieldName, fieldValue] of Object.entries(record.fields)) {
        const processedValue = entity.Get(fieldName);
        const envName = entity.GetFieldByName(fieldName)?.Name ?? fieldName;
        fieldInfo.push(`${fieldName}=${envMask.NewValue(envName, this.formatFieldValue(processedValue))}`);
      }
      
      // Get the actual error details from the entity
      const errorMessage = errorTextMask.MaskText(entity.LatestResult?.CompleteMessage || 'Unknown error');
      const errorDetails = errorTextMask.MaskText(entity.LatestResult?.Errors?.map(err => 
        typeof err === 'string' ? err : (err?.message || JSON.stringify(err))
      )?.join(', ') || '');
      
      // Log detailed error information
      callbacks?.onError?.(`\n❌ FATAL ERROR: Failed to save ${entityName} record`);
      callbacks?.onError?.(`   Entity: ${entityName}`);
      if (primaryKeyInfo.length > 0) {
        callbacks?.onError?.(`   Primary Key: {${primaryKeyInfo.join(', ')}}`);
      }
      callbacks?.onError?.(`   Record Path: ${flattenedRecord.path}`);
      callbacks?.onError?.(`   Is New Record: ${isNew}`);
      callbacks?.onError?.(`   Field Values Being Saved:`);
      for (const field of fieldInfo) {
        callbacks?.onError?.(`     - ${field}`);
      }
      callbacks?.onError?.(`   SQL Error: ${errorMessage}`);
      if (errorDetails) {
        callbacks?.onError?.(`   Additional Details: ${errorDetails}`);
      }
      
      // Check for common issues
      if (errorMessage.includes('conversion failed') || errorMessage.includes('GUID')) {
        callbacks?.onError?.(`   ⚠️  This appears to be a GUID/UUID format error. Check that all ID fields contain valid GUIDs.`);
      }
      if (errorMessage.includes('transaction')) {
        callbacks?.onError?.(`   ⚠️  Transaction error detected. The database transaction may be corrupted.`);
      }
      const constraintTip = constraintViolationTip(entity.LatestResult);
      if (constraintTip) {
        callbacks?.onError?.(`   ⚠️  ${constraintTip}`);
      }
      
      // Structured, single-shot error for machine-readable consumers.
      callbacks?.onRecordError?.({
        entityName,
        path: flattenedRecord.path,
        primaryKey: primaryKeyInfo.length > 0 ? primaryKeyInfo.join(', ') : undefined,
        message: errorMessage,
      });

      // Throw error to trigger rollback and stop processing
      const saveFailure = new Error(`Failed to save ${entityName} record at ${flattenedRecord.path}: ${errorMessage}`);
      this.reportedRecordErrors.add(saveFailure);
      throw saveFailure;
    }
    
    // Return batch context entry as a side effect instead of mutating directly.
    // The caller applies this sequentially after Promise.all() resolves, avoiding
    // race conditions where concurrent tasks read stale batchContext state.
    const batchContextEntry = { key: lookupKey, entity };

    // If we had deferred lookup errors, return the deferred record as a side effect
    // instead of pushing to this.deferredRecords directly (avoids concurrent pushes).
    // The record has been saved (without the deferred fields), so it exists in the DB.
    // In Phase 2.5, we'll re-run processFlattenedRecord with allowDefer=false to fill in the gaps.
    let deferredRecord: DeferredRecord | undefined;
    if (hasDeferrableLookupError && allowDefer && entityConfig) {
      deferredRecord = {
        flattenedRecord,
        entityDir,
        entityConfig,
        batchContext
      };

      if (options.verbose) {
        callbacks?.onLog?.(`   📋 Queued ${entityName} for deferred processing (record saved, some fields pending)`);
      }

      // Return 'deferred' status - it's saved but incomplete
      // We don't return early here because we still want to update primaryKey and sync metadata
    }

    this.writeBackPromotedKeys(record);

    // Update primaryKey for new records
    if (isNew) {
      const entityInfo = this.syncEngine.getEntityInfo(entityName);
      if (entityInfo) {
        const newPrimaryKey: Record<string, any> = {};
        const primaryKeyDisplay: string[] = [];
        // An env-sourced key keeps the file's reference unless the database assigned another value
        for (const key of CreatedRecordKeyFields(entityInfo.PrimaryKeys, entity, keyBeforeSave, record.primaryKey, originalFields, envMask)) {
          newPrimaryKey[key.Name] = key.FileValue;
          primaryKeyDisplay.push(`${key.Name}: ${key.KeptBySave ? envMask.NewValue(key.Name, String(key.SavedValue)) : String(key.SavedValue)}`);
        }
        record.primaryKey = newPrimaryKey;
        // Capture the create for the changes recap (no field diffs — the whole record is new).
        this.changeDetails.push({
          entityName,
          primaryKey: primaryKeyDisplay.join(', '),
          Operation: 'created',
          fields: [],
        });
      }
    }
    
    // Sync metadata handling:
    // When push.writeSyncMetadata is explicitly false, do not create or update sync metadata blocks.
    const shouldWriteSync = entityConfig?.push?.writeSyncMetadata !== false;
    if (!shouldWriteSync) {
      delete record.sync;
    } else if (deferredRecord) {
      // A deferred record keeps its earlier checksum in the file, so each later --incremental push checks it again until the record changes
      if (options.verbose) {
        callbacks?.onLog?.(`   - Sync metadata waits for the deferred fields`);
      }
    } else if (isNew || isDirty) {
      const checksumPayload = this.buildRecordChecksumPayload(record, originalFields);
      const checksum = await this.syncEngine.calculateChecksumWithFileContent(checksumPayload, entityDir);
      const existingChecksum = record.sync?.checksum;
      const existingTimestamp = record.sync?.lastModified;

      // Preserve existing lastModified if checksum has not changed (prevents hydration churn)
      const lastModified = (existingChecksum && existingChecksum === checksum && existingTimestamp)
        ? existingTimestamp
        : new Date().toISOString();

      record.sync = {
        lastModified,
        checksum
      };
      if (options.verbose) {
        callbacks?.onLog?.(`   ✓ Updated sync metadata (record was ${isNew ? 'new' : 'changed'})`);
      }
    } else if (options.verbose) {
      callbacks?.onLog?.(`   - Skipped sync metadata update (no changes detected)`);
    }
    
    // Restore original field values to preserve @ references
    record.fields = originalFields;

    // Handle __mj_sync_notes based on emitSyncNotes config setting
    // Use type assertion through unknown to handle the dynamic property
    const recordWithNotes = record as unknown as Record<string, unknown>;
    const emitNotes = this.shouldEmitSyncNotes(entityConfig);

    if (emitNotes) {
      // Only update __mj_sync_notes if the record was actually dirty (changed)
      // For unchanged records, preserve existing notes to maintain stability
      if (isNew || isDirty) {
        if (resolutionCollector.notes.length > 0) {
          recordWithNotes.__mj_sync_notes = resolutionCollector.notes;
        } else {
          // Remove existing notes if no resolutions were tracked
          delete recordWithNotes.__mj_sync_notes;
        }
      }
    } else {
      // emitSyncNotes is disabled - always remove existing notes
      delete recordWithNotes.__mj_sync_notes;
    }

    // Build result with side effects as data
    const resultBase = {
      isDuplicate: false,
      batchContextEntry,
      deferredRecord,
      resumedRecords,
      warnings: localWarnings.length > 0 ? localWarnings : undefined,
    };

    // Return appropriate status
    // If we had deferred lookups, return 'deferred' to indicate partial save
    // The record is saved but will be re-processed in Phase 2.5
    if (hasDeferrableLookupError && allowDefer) {
      return {
        ...resultBase,
        status: 'deferred',
      };
    }

    return {
      ...resultBase,
      status: isNew ? 'created' : (isDirty ? 'updated' : 'unchanged'),
    };
  }

  /**
   * True when setting this field would change a row that already holds the value a later folder of
   * this push sets it to, so the change would only be undone.
   */
  private isRestoredByLaterFolder(entityDir: string, flattened: FlattenedRecord, entity: BaseEntity, fieldName: string, value: unknown): boolean {
    const laterValue = this.laterFolderValues.Get(entityDir, flattened.entityName, flattened.record.primaryKey, fieldName);
    if (laterValue === undefined) {
      return false;
    }
    const stored: unknown = entity.Get(fieldName);
    const isUuid = entity.GetFieldByName(fieldName)?.IsUniqueIdentifier === true;
    return sameStoredValue(stored, laterValue, isUuid) && !sameStoredValue(stored, value, isUuid);
  }

  /** Saves a record as push content, naming the fields its file states. */
  private savePushedEntity(entity: BaseEntity, statedFields: string[], saveOptions: EntitySaveOptions): Promise<boolean> {
    SetMetadataPushStatedFields(entity, statedFields);
    return RunAsMetadataPush(() => entity.Save(saveOptions));
  }

  /** Leaves a record's fields as they are until another record of its graph is written. */
  private holdBackFields(held: HeldBackRecord): void {
    const records = this.heldBackRecords.get(held.Record.graphId) ?? [];
    records.push(held);
    this.heldBackRecords.set(held.Record.graphId, records);
  }

  /** Saves the fields a graph's records hold back. Returns the records it saved (would save, in a dry run). */
  private async saveHeldBackFields(graphId: string, options: PushOptions, entityConfig?: EntityConfig): Promise<FlattenedRecord[]> {
    const heldRecords = this.heldBackRecords.get(graphId) ?? [];
    this.heldBackRecords.delete(graphId);
    for (const { Record: flattened, Entity: entity, Fields: fields } of heldRecords) {
      this.changeDetails.push({
        entityName: flattened.entityName,
        primaryKey: entity.PrimaryKeys.map((pk) => `${pk.Name}: ${String(entity.Get(pk.Name))}`).join(', '),
        Operation: 'updated',
        fields: Array.from(fields, ([field, value]) => ({
          field,
          oldValue: this.formatFieldValue(entity.Get(field)),
          newValue: this.formatFieldValue(value),
        })),
      });
      fields.forEach((value, name) => entity.Set(name, value));
      if (options.dryRun) {
        continue;
      }
      entity.SkipEmbeddings = true;
      const saveOptions = new EntitySaveOptions();
      if (entityConfig?.push?.skipGeoCoding) saveOptions.SkipGeoCoding = true;
      if (!(await this.savePushedEntity(entity, Object.keys(flattened.record.fields), saveOptions))) {
        throw new Error(`Failed to save ${flattened.entityName} record at ${flattened.path}: ${entity.LatestResult?.CompleteMessage || 'Unknown error'}`);
      }
    }
    return heldRecords.map((held) => held.Record);
  }

  /**
   * Resolves each primary-key value (`@lookup`, `@parent`, `@env`, …). A key lookup cannot be deferred.
   * With `referencesOnly`, only `@env:`, `@parent:` and `@owner:` values are resolved; others are copied as is.
   */
  private async resolvePrimaryKey(
    primaryKey: Record<string, unknown>,
    entityDir: string,
    parentEntity: BaseEntity | BatchContextStub | null,
    batchContext: BatchContext,
    resolutionCollector: SyncResolutionCollector,
    recordProvider?: IMetadataProvider,
    referencesOnly = false
  ): Promise<Record<string, unknown>> {
    const resolved: Record<string, unknown> = {};
    for (const [pkField, pkValue] of Object.entries(primaryKey)) {
      if (referencesOnly && !IsKeyReference(pkValue)) {
        resolved[pkField] = pkValue;
        continue;
      }
      try {
        resolved[pkField] = await this.syncEngine.processFieldValue(
          pkValue,
          entityDir,
          parentEntity,
          null, // rootRecord
          0,
          batchContext,
          resolutionCollector,
          pkField,
          recordProvider
        );
      } catch (pkError: unknown) {
        if (pkError instanceof EnvVariableNotSetError) {
          throw pkError.ForField(`primaryKey.${pkField}`);
        }
        if (pkError instanceof DeferrableLookupError) {
          throw new Error(`Cannot defer lookup in primaryKey field '${pkField}': ${pkError.message}. Primary key lookups must resolve immediately.`);
        }
        throw pkError;
      }
    }
    return resolved;
  }

  /** A file key value for printing: `<from @env:VAR>` for an `@env:` reference, else the value. */
  private fileKeyText(value: unknown): string {
    const reference = ParseEnvReference(value);
    return reference ? EnvSourceLabel([reference.VariableName]) : String(value);
  }

  /**
   * The key with each `@env:` value resolved through `collector`, which records the env-sourced fields.
   * Other values are copied as written. A malformed or unset reference throws a names-only error.
   */
  private async resolveEnvKeyValues(
    primaryKey: Record<string, unknown>,
    entityDir: string,
    collector: SyncResolutionCollector
  ): Promise<Record<string, unknown>> {
    const resolved: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(primaryKey)) {
      resolved[field] = typeof value === 'string' && value.startsWith(METADATA_KEYWORDS.ENV)
        ? await this.syncEngine.processFieldValue(value, entityDir, null, null, 0, undefined, collector, field)
        : value;
    }
    return resolved;
  }

  /** True when the child holds every key value; UUID key fields match without regard to case. */
  private childHasKey(child: BaseEntity, key: Record<string, unknown>): boolean {
    return Object.entries(key).every(([field, value]) => {
      const current = child.Get(field);
      const isUuidField = child.GetFieldByName(field)?.EntityFieldInfo?.IsUniqueIdentifier === true;
      if (isUuidField && typeof current === 'string' && typeof value === 'string') {
        return UUIDsEqual(current, value);
      }
      return String(current) === String(value);
    });
  }

  /**
   * The record's key for save-failure output: the value of a single key field, or `Field=value` pairs
   * for a composite key, with env-sourced key fields shown as labels. `NEW` when no key field has a value.
   */
  private recordIdLabel(entity: BaseEntity, envMask: EnvDisplayMask): string {
    const keyFields = entity.PrimaryKeys.filter((pk) => {
      const value = entity.Get(pk.Name);
      return value !== null && value !== undefined && value !== '';
    });
    if (keyFields.length === 0) {
      return 'NEW';
    }
    const labels = keyFields.map((pk) => envMask.NewValue(pk.Name, String(entity.Get(pk.Name))));
    return keyFields.length === 1 ? labels[0] : keyFields.map((pk, i) => `${pk.Name}=${labels[i]}`).join(', ');
  }

  private formatFieldValue(value: any): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'string') {
      // Truncate long strings and show quotes
      if (value.length > 50) {
        return `"${value.substring(0, 47)}..."`;
      }
      return `"${value}"`;
    }
    if (typeof value === 'object') {
      const str = JSON.stringify(value);
      return str.length > 50 ? `"${str.substring(0, 47)}..."` : `"${str}"`;
    }
    return String(value);
  }
  
  private async processDeleteRecord(
    flattenedRecord: FlattenedRecord,
    entityDir: string,
    options: PushOptions,
    callbacks?: PushCallbacks,
    isDbOnly: boolean = false
  ): Promise<{ status: 'deleted' | 'skipped' | 'unchanged'; isDuplicate?: boolean }> {
    const { record, entityName } = flattenedRecord;
    
    // Validate that we have a primary key for deletion
    if (!record.primaryKey || Object.keys(record.primaryKey).length === 0) {
      throw new Error(`Cannot delete ${entityName} record without primaryKey. Please specify primaryKey fields.`);
    }
    
    // Load the entity to check if it exists in the target database; an `@env:` key value is resolved first
    const keyCollector: SyncResolutionCollector = { notes: [], fieldPrefix: 'primaryKey', EnvFields: new Map() };
    const resolvedKey = await this.resolveEnvKeyValues(record.primaryKey, entityDir, keyCollector);
    const keyMask = new EnvDisplayMask(keyCollector.EnvFields);
    // Read through the push transaction's provider, not the preload cache: a row an earlier delete's
    // cascade removed in this push is still in the cache until commit (#4935).
    const existingEntity = await this.syncEngine.LoadEntityFromDatabase(entityName, resolvedKey, this.transactionProvider());

    // Check if the deletion has already been processed
    if (record.deleteRecord?.deletedAt) {
      // Verify if record still exists in THIS database
      if (!existingEntity) {
        if (options.verbose) {
          callbacks?.onLog?.(`   ℹ️  Record already deleted on ${record.deleteRecord.deletedAt} and confirmed absent from database`);
        }
        return { status: 'unchanged', isDuplicate: false };
      }

      // Record has deletedAt timestamp but still exists in this database
      // This can happen when syncing to a different database
      if (options.verbose) {
        callbacks?.onLog?.(`   ℹ️  Record marked as deleted on ${record.deleteRecord.deletedAt}, but still exists in this database. Re-deleting...`);
      }
      // Fall through to deletion logic
    }
    
    if (!existingEntity) {
      return this.skipMissingDelete(flattenedRecord, 'Record not found for deletion', callbacks);
    }
    
    // Key values and free error text can hold a value of any variable push resolved
    const errorTextMask = EnvDisplayMask.ForVariables(this.syncEngine.ResolvedEnvVariables);

    // Log the deletion
    const entityInfo = this.syncEngine.getEntityInfo(entityName);
    const primaryKeyDisplay: string[] = [];
    if (entityInfo) {
      for (const pk of entityInfo.PrimaryKeys) {
        primaryKeyDisplay.push(`${pk.Name}: ${keyMask.NewValue(pk.Name, errorTextMask.MaskText(String(existingEntity.Get(pk.Name))))}`);
      }
    }
    
    // Deletion detail streams inline only in verbose mode — the recap is the default
    // surface (and inline logging mid-spinner garbles the spinner line).
    if (options.verbose) {
      if (isDbOnly) {
        callbacks?.onLog?.(`🗑️  Deleting database-only ${entityName} record:`);
      } else {
        callbacks?.onLog?.(`🗑️  Deleting ${entityName} record:`);
      }
      if (primaryKeyDisplay.length > 0) {
        callbacks?.onLog?.(`   Primary Key: ${primaryKeyDisplay.join(', ')}`);
      }
      const recordNameVerbose = existingEntity.Get('Name');
      if (recordNameVerbose) {
        const fileNameKey = Object.keys(record.fields ?? {}).find((key) => key.toLowerCase() === 'name');
        const nameFromEnv = fileNameKey !== undefined && ParseEnvReference(record.fields?.[fileNameKey]) !== null;
        callbacks?.onLog?.(`   Name: ${nameFromEnv ? ENV_HIDDEN_VALUE : recordNameVerbose}`);
      }
    }

    // Capture the deletion for the changes recap (no field diffs for deletes).
    this.changeDetails.push({
      entityName,
      primaryKey: primaryKeyDisplay.join(', '),
      Operation: 'deleted',
      fields: [],
    });

    if (options.dryRun) {
      if (options.verbose) {
        callbacks?.onLog?.(`[DRY RUN] Would delete ${entityName} record`);
      }
      return { status: 'deleted', isDuplicate: false };
    }
    
    // An env-sourced delete key gets the names-only SQL log warning
    this.registerEnvSqlFields(existingEntity, keyCollector.EnvFields, false);

    // Delete the record
    try {
      // A pushed delete is seeded content too (D55): inside the metadata-push operation.
      const deleteResult = await RunAsMetadataPush(() => existingEntity.Delete());
      
      if (!deleteResult) {
        // A row already gone (removed by an earlier delete's cascade) is the intended end state
        if (!(await this.rowStillExists(entityName, resolvedKey))) {
          return this.skipMissingDelete(flattenedRecord, 'Record was already gone when it was deleted (an earlier delete in this push may have cascaded to it)', callbacks);
        }
        // Check the LatestResult for error details
        const errorMessage = errorTextMask.MaskText(existingEntity.LatestResult?.CompleteMessage || 'Unknown error');
        const errorDetails = errorTextMask.MaskText(existingEntity.LatestResult?.Errors?.map(err => 
          typeof err === 'string' ? err : (err?.message || JSON.stringify(err))
        )?.join(', ') || '');
        
        callbacks?.onError?.(`\n❌ Failed to delete ${entityName} record`);
        callbacks?.onError?.(`   Primary Key: {${primaryKeyDisplay.join(', ')}}`);
        callbacks?.onError?.(`   Error: ${errorMessage}`);
        if (errorDetails) {
          callbacks?.onError?.(`   Details: ${errorDetails}`);
        }

        callbacks?.onRecordError?.({
          entityName,
          path: flattenedRecord.path,
          primaryKey: primaryKeyDisplay.length > 0 ? primaryKeyDisplay.join(', ') : undefined,
          message: errorMessage,
        });

        throw new Error(`Failed to delete ${entityName} record: ${errorMessage}`);
      }

      // Remove from metadata cache
      this.syncMetadataEngine.removeEntityFromCache(entityName, resolvedKey);
      
      // Set deletedAt timestamp after successful deletion (only for metadata records)
      if (!isDbOnly) {
        if (!record.deleteRecord) {
          record.deleteRecord = { delete: true };
        }
        record.deleteRecord.deletedAt = new Date().toISOString();

        // Update the corresponding record in deferred file writes
        this.updateDeferredFileRecord(flattenedRecord);
      }

      if (options.verbose) {
        if (isDbOnly) {
          callbacks?.onLog?.(`   ✓ Successfully deleted database-only ${entityName} record`);
        } else {
          callbacks?.onLog?.(`   ✓ Successfully deleted ${entityName} record`);
        }
      }

      return { status: 'deleted', isDuplicate: false };
      
    } catch (deleteError: any) {
      if (!(await this.rowStillExists(entityName, resolvedKey))) {
        return this.skipMissingDelete(flattenedRecord, 'Record was already gone when it was deleted (an earlier delete in this push may have cascaded to it)', callbacks);
      }
      console.error(`\n❌ DELETE EXCEPTION for ${entityName}`);
      console.error(`   Primary Key: {${primaryKeyDisplay.join(', ')}}`);
      console.error(`   Error: ${errorTextMask.MaskText(String(deleteError.message || deleteError))}`);
      
      // Check for specific error patterns. A delete that returned false reports a blocking
      // reference through LatestResult's typed violation (its message is a sentence for people);
      // an error thrown out of Delete() keeps the driver's own wording.
      const deleteConstraintTip = constraintViolationTip(existingEntity.LatestResult);
      if (deleteConstraintTip) {
        console.error(`   Tip: ${deleteConstraintTip}`);
      } else if (deleteError.message?.includes('FOREIGN KEY constraint')) {
        console.error(`   Tip: ${REFERENCED_RECORD_TIP}`);
      } else if (deleteError.message?.includes('permission')) {
        console.error(`   Tip: You may not have permission to delete this record.`);
      }
      
      throw MaskedError(deleteError, errorTextMask);
    }
  }
  
  /**
   * A delete whose row is not in the database: a warning, the record marked not found, and a skip.
   * The database is already in the state the delete asks for.
   */
  private skipMissingDelete(
    flattenedRecord: FlattenedRecord,
    reason: string,
    callbacks?: PushCallbacks
  ): { status: 'skipped'; isDuplicate: boolean } {
    const { record, entityName } = flattenedRecord;
    const pkDisplay = Object.entries(record.primaryKey ?? {})
      .map(([key, value]) => `${key}=${this.fileKeyText(value)}`)
      .join(', ');
    const warning = `${reason}: ${entityName} with primaryKey {${pkDisplay}}`;
    this.warnings.push(warning);
    callbacks?.onWarn?.(warning);

    // Mark as deleted anyway since it doesn't exist
    if (!record.deleteRecord) {
      record.deleteRecord = { delete: true };
    }
    record.deleteRecord.deletedAt = undefined; // Indicate it was not found
    record.deleteRecord.notFound = true;
    return { status: 'skipped', isDuplicate: false };
  }

  /**
   * True when the row is still in the database, read through the push transaction. A failed read
   * counts as present, so the original delete error is reported.
   */
  private async rowStillExists(entityName: string, primaryKey: Record<string, unknown>): Promise<boolean> {
    try {
      return (await this.syncEngine.LoadEntityFromDatabase(entityName, primaryKey, this.transactionProvider())) !== null;
    } catch {
      return true;
    }
  }

  /**
   * Throws when creating `entity` with the key the record declares would collide on a unique key
   * with an existing row, naming that row's key. See natural-key-preflight.ts.
   */
  private async checkNaturalKey(
    entity: BaseEntity,
    resolvedPrimaryKey: Record<string, unknown>,
    envMask: EnvDisplayMask,
    recordProvider?: IMetadataProvider
  ): Promise<void> {
    const host = this.hostProvider();
    if (typeof host?.ExecuteSQL !== 'function') {
      return; // no SQL provider, so no catalog to read unique keys from
    }
    // Rows are found on the record's provider, so the lookup sees what its transaction wrote
    const reader = new DatabaseNaturalKeyReader(host, this.contextUser, recordProvider ?? this.transactionProvider(), this.uniqueKeyCache);
    const conflict = await new NaturalKeyPreflight(reader).Check(entity);
    if (conflict) {
      const recordKey = Object.entries(resolvedPrimaryKey)
        .map(([field, value]) => `${field}=${envMask.NewValue(field, String(value))}`)
        .join(', ');
      throw new Error(NaturalKeyConflictMessage(entity.EntityInfo.Name, recordKey, conflict));
    }
  }

  /** The provider that owns the push transaction, as the metadata provider a read joins it through. */
  private transactionProvider(): IMetadataProvider {
    return this.hostProvider();
  }

  /**
   * Creates a new `MJ: Entity Fields` row in two steps inside the active push transaction (#4769):
   * 1. Parameterized `INSERT` for PK + schema-reflected columns omitted by `spCreateEntityField`.
   * 2. Reload the inserted row and save any remaining business-level columns through `spUpdateEntityField`.
   */
  private async createEntityFieldRecord(
    draftEntity: BaseEntity,
    explicitFieldNames: ReadonlySet<string>,
    saveOptions: EntitySaveOptions,
    recordProvider?: IMetadataProvider
  ): Promise<{ Saved: boolean; Entity: BaseEntity }> {
    const sqlProvider = recordProvider && 'ExecuteSQL' in recordProvider && typeof recordProvider.ExecuteSQL === 'function'
      ? (recordProvider as DatabaseProviderBase)
      : this.hostProvider();

    const inserted = await InsertEntityFieldRow(sqlProvider, draftEntity, explicitFieldNames, this.contextUser);
    // The raw INSERT bypasses BaseEntity events, so invalidate cached RunView entries for
    // MJ: Entity Fields (including the empty existence check cached by processRecord).
    await LocalCacheManager.Instance.InvalidateEntityCaches('MJ: Entity Fields', sqlProvider);

    // Reload directly by PK via InnerLoad instead of SyncEngine.loadEntity (which reads through
    // RunView and can receive the cached empty existence check when TrustLocalCacheCompletely is true).
    const loadProvider = recordProvider ?? this.hostProvider();
    const loaded = await loadProvider.GetEntityObject('MJ: Entity Fields', this.contextUser);
    if (!loaded) {
      throw new Error(`Inserted MJ: Entity Fields row ${inserted.Id} (${inserted.Name}), but failed to create entity object to reload it.`);
    }
    if (recordProvider) {
      loaded.BindProvider(recordProvider as unknown as IEntityDataProvider);
    }
    const didLoad = await loaded.InnerLoad(CompositeKey.FromID(inserted.Id));
    if (!didLoad) {
      throw new Error(
        `Inserted MJ: Entity Fields row ${inserted.Id} (${inserted.Name}), but failed to reload it to apply business-level columns.`
      );
    }
    loaded.SkipEmbeddings = true;

    let deferredAutoUpdateDescription: { Name: string; Value: unknown } | null = null;
    for (const sourceField of draftEntity.Fields) {
      const lowerName = sourceField.Name.toLowerCase();
      if (!explicitFieldNames.has(lowerName) || IsEntityFieldInsertColumn(sourceField.Name)) {
        continue;
      }
      const fieldInfo = sourceField.EntityFieldInfo;
      if (!fieldInfo || fieldInfo.IsPrimaryKey || fieldInfo.IsVirtual || !fieldInfo.AllowUpdateAPI || sourceField.Name.startsWith('__mj_')) {
        continue;
      }
      if (lowerName === 'autoupdatedescription') {
        deferredAutoUpdateDescription = { Name: sourceField.Name, Value: sourceField.Value };
        continue;
      }
      const currentValue = loaded.Get(sourceField.Name);
      const isUuid = fieldInfo.IsUniqueIdentifier === true;
      if (isUuid && typeof sourceField.Value === 'string' && typeof currentValue === 'string' && UUIDsEqual(currentValue, sourceField.Value)) {
        continue;
      }
      if (!Object.is(currentValue, sourceField.Value)) {
        loaded.Set(sourceField.Name, sourceField.Value);
      }
    }

    // Apply AutoUpdateDescription after Description so an explicit true is not overwritten by
    // MJEntityFieldEntityExtended.Set('Description', ...).
    if (deferredAutoUpdateDescription) {
      const currentValue = loaded.Get(deferredAutoUpdateDescription.Name);
      if (!Object.is(currentValue, deferredAutoUpdateDescription.Value)) {
        loaded.Set(deferredAutoUpdateDescription.Name, deferredAutoUpdateDescription.Value);
      }
    }

    if (!loaded.Dirty) {
      return { Saved: true, Entity: loaded };
    }
    const saved = await loaded.Save(saveOptions);
    return { Saved: saved, Entity: loaded };
  }

  /**
   * Prompt user for confirmation before proceeding with push operation
   * This happens after deletion audit but before any database operations
   */
  private async promptForConfirmation(
    deletionAudit: DeletionAudit | null,
    callbacks?: PushCallbacks
  ): Promise<boolean> {
    // Build confirmation message
    const messages: string[] = [];
    messages.push('\n' + '═'.repeat(80));
    messages.push('CONFIRMATION REQUIRED');
    messages.push('═'.repeat(80));
    messages.push('');
    messages.push('This operation will:');
    messages.push('  • Create new records');
    messages.push('  • Update existing records');

    if (deletionAudit) {
      const metadataDeletes = deletionAudit.explicitDeletes.size + deletionAudit.implicitDeletes.size;
      const dbOnlyDeletes = deletionAudit.databaseOnlyDeletions?.length ?? 0;
      const totalDeletes = metadataDeletes + dbOnlyDeletes;

      if (dbOnlyDeletes > 0) {
        messages.push(`  • Delete ${totalDeletes} record${totalDeletes > 1 ? 's' : ''} (${deletionAudit.explicitDeletes.size} explicit, ${deletionAudit.implicitDeletes.size} implicit, ${dbOnlyDeletes} database-only)`);
      } else {
        messages.push(`  • Delete ${metadataDeletes} record${metadataDeletes > 1 ? 's' : ''} (${deletionAudit.explicitDeletes.size} explicit, ${deletionAudit.implicitDeletes.size} implicit)`);
      }

      if (deletionAudit.orphanedReferences.length > 0 && dbOnlyDeletes === 0) {
        // Only show warning if not deleting DB-only records
        messages.push(`  ⚠️  ${deletionAudit.orphanedReferences.length} database-only reference${deletionAudit.orphanedReferences.length > 1 ? 's' : ''} detected (may cause FK errors)`);
      }
    } else {
      messages.push('  • No deletions');
    }

    messages.push('');
    for (const line of this.transactionBannerLines()) {
      messages.push(line);
    }
    messages.push('');
    messages.push('═'.repeat(80));
    messages.push('');

    // Display messages
    for (const msg of messages) {
      callbacks?.onLog?.(msg);
    }

    // Use onConfirm callback if available, otherwise throw error
    if (callbacks?.onConfirm) {
      const confirmed = await callbacks.onConfirm('Do you want to proceed? (yes/no)');
      return confirmed;
    } else {
      // No confirmation callback provided - this shouldn't happen in interactive mode
      callbacks?.onWarn?.('⚠️  No confirmation callback provided. Proceeding automatically.');
      callbacks?.onWarn?.('   To enable confirmation prompts, provide an onConfirm callback.\n');
      return true;
    }
  }

  /**
   * Audit all deletions across all metadata files
   * This pre-processes all records to identify deletion dependencies and order
   */
  /** What the deletion confirmation says about rollback. Must match the write mode. */
  private transactionBannerLines(): string[] {
    const isolated = [...this.directoryModes.entries()].filter(([, mode]) => mode === 'isolated');
    if (isolated.length === 0) {
      return ['All creates, updates and deletes run in one database transaction. If anything fails, nothing is saved.'];
    }
    const names = isolated.map(([dir]) => path.relative(process.cwd(), dir) || dir).join(', ');
    return [
      'Deletes and deferred records run in one database transaction and are rolled back on error.',
      `These directories use isolated transactions, so each create and update in them is committed as soon as it is`,
      `saved and is NOT rolled back: ${names}.`,
    ];
  }

  private async auditAllDeletions(
    entityDirs: string[],
    options: PushOptions,
    callbacks?: PushCallbacks
  ): Promise<DeletionAudit | null> {
    // OPTIMIZATION: Quick scan to check if ANY deletions exist before doing expensive loading
    let hasAnyDeletions = false;

    for (const entityDir of entityDirs) {
      if (hasAnyDeletions) break; // Early exit once we find any deletion

      const entityConfig = await loadEntityConfig(entityDir);
      if (!entityConfig) {
        continue;
      }

      // Check if any collection has authoritative mode (§8.1(a))
      if (entityConfig.collections) {
        for (const col of Object.values(entityConfig.collections)) {
          if (col.mode === 'authoritative') {
            hasAnyDeletions = true;
            break;
          }
        }
      }

      const pattern = entityConfig.filePattern || DEFAULT_RECORD_FILE_PATTERN;
      const files = await fastGlob(pattern, {
        cwd: entityDir,
        absolute: true,
        onlyFiles: true,
        dot: true,
        ignore: ['**/node_modules/**', '**/.mj-*.json']
      });

      // Quick scan for delete markers at any depth. A file that uses @include falls through to
      // the full audit, which expands includes before looking.
      for (const filePath of files) {
        try {
          const content = await fs.readFile(filePath, 'utf-8');
          if (FileMayHaveDeletions(content)) {
            hasAnyDeletions = true;
            break;
          }
        } catch (error) {
          // Ignore errors in quick scan
        }
      }
    }

    // If no deletions found, skip all processing
    if (!hasAnyDeletions) {
      if (options.verbose) {
        callbacks?.onLog?.('No deletion operations found - skipping deletion audit.\n');
      }
      return null;
    }

    // Deletions exist - proceed with full audit
    callbacks?.onLog?.('\n🔍 Analyzing deletion operations...\n');

    // Two-phase approach for cross-file dependency detection:
    // Phase 1: Flatten all records from all files (no dependency analysis yet)
    // Phase 2: Analyze dependencies globally across all records

    const analyzer = new RecordDependencyAnalyzer();
    analyzer.reset(); // Ensure clean state before processing multiple files

    // Phase 1: Flatten all records from all files
    const allFlattenedRecords: FlattenedRecord[] = [];

    for (const entityDir of entityDirs) {
      const entityConfig = await loadEntityConfig(entityDir);
      if (!entityConfig) {
        continue;
      }

      // Find all JSON files
      const pattern = entityConfig.filePattern || DEFAULT_RECORD_FILE_PATTERN;
      const files = await fastGlob(pattern, {
        cwd: entityDir,
        absolute: true,
        onlyFiles: true,
        dot: true,
        ignore: ['**/node_modules/**', '**/.mj-*.json']
      });

      // Load and flatten records from each file (no dependency analysis yet)
      for (const filePath of files) {
        try {
          const rawFileData = await fs.readJson(filePath);

          // Handle @include directives if present
          let fileData = rawFileData;
          if (TextHasInclude(JSON.stringify(rawFileData))) {
            const jsonPreprocessor = new JsonPreprocessor();
            fileData = await jsonPreprocessor.processFile(filePath);
          }

          const records = Array.isArray(fileData) ? fileData : [fileData];

          // Phase 1: Flatten only - accumulates into analyzer's internal state
          const flattenedRecords = analyzer.flattenFileRecords(records, entityConfig.entity);
          for (const flattened of flattenedRecords) {
            flattened.FilePath = filePath;
          }
          allFlattenedRecords.push(...flattenedRecords);
        } catch (error) {
          if (options.verbose) {
            callbacks?.onLog?.(`Warning: Could not load ${filePath}: ${error}`);
          }
        }
      }
    }

    // Phase 2: Analyze dependencies globally across ALL records
    // This enables cross-file dependency detection (e.g., AIPromptModel -> AIConfiguration)
    const analysisResult = analyzer.analyzeAllDependencies(allFlattenedRecords);
    const allRecords = analysisResult.sortedRecords;

    // Log any circular dependencies detected across files
    if (analysisResult.circularDependencies.length > 0 && options.verbose) {
      callbacks?.onWarn?.(`⚠️  Detected ${analysisResult.circularDependencies.length} circular dependencies across metadata files`);
    }

    // Perform comprehensive deletion audit
    const md = new Metadata(); // global-provider-ok: metadata sync operates on the configured provider only
    const auditor = new DeletionAuditor(
      md,
      this.contextUser
    );

    const audit = await auditor.auditDeletions(allRecords, options.deleteDbOnly ?? false);

    // Check if any records actually need deletion
    const totalMarkedForDeletion = audit.explicitDeletes.size + audit.implicitDeletes.size;
    const needDeletion = audit.deletionLevels.flat().length; // Only records that exist in DB

    if (needDeletion === 0) {
      // All records marked for deletion are already deleted
      if (options.verbose && totalMarkedForDeletion > 0) {
        callbacks?.onLog?.(`ℹ️  All ${totalMarkedForDeletion} record${totalMarkedForDeletion > 1 ? 's' : ''} marked for deletion are already deleted from the database.`);
        callbacks?.onLog?.('   No deletion operations needed.\n');
      }
      return null; // Signal that no deletion audit is needed
    }

    // Generate and display report (only if records need deletion)
    const report = DeletionReportGenerator.generateReport(audit, options.verbose);
    callbacks?.onLog?.(report);
    callbacks?.onLog?.('');

    // Check for blocking issues (only circular dependencies block execution)
    if (audit.circularDependencies.length > 0) {
      const error = `Cannot proceed: ${audit.circularDependencies.length} circular ${audit.circularDependencies.length > 1 ? 'dependencies' : 'dependency'} detected.\n` +
                   `Please resolve the circular dependencies before attempting deletion.`;
      callbacks?.onError?.(error);
      throw new Error(error);
    }

    // Warn about database-only references
    if (audit.orphanedReferences.length > 0) {
      if (options.deleteDbOnly) {
        // When deleteDbOnly is enabled, these will be deleted
        callbacks?.onLog?.(`ℹ️  ${audit.databaseOnlyDeletions.length} database-only record${audit.databaseOnlyDeletions.length > 1 ? 's' : ''} will be deleted.`);
        callbacks?.onLog?.(`   These records exist in the database but not in metadata files.`);
        callbacks?.onLog?.(`   They reference records being deleted and will be removed first.\n`);
      } else {
        // When deleteDbOnly is NOT enabled, warn about potential FK errors
        callbacks?.onWarn?.(`⚠️  WARNING: ${audit.orphanedReferences.length} database-only reference${audit.orphanedReferences.length > 1 ? 's' : ''} found.`);
        callbacks?.onWarn?.(`   These records exist in the database but not in metadata.`);
        callbacks?.onWarn?.(`   Deletion may fail with FK constraint errors.`);
        callbacks?.onWarn?.(`   Use --delete-db-only flag to automatically delete these records first.\n`);
      }
    }

    // Warn about implicit deletes
    if (audit.implicitDeletes.size > 0) {
      callbacks?.onWarn?.('⚠️  WARNING: Implicit deletions will occur.');
      callbacks?.onWarn?.(`   ${audit.implicitDeletes.size} record${audit.implicitDeletes.size > 1 ? 's' : ''} will be deleted due to FK constraints.`);
      callbacks?.onWarn?.('   Review the deletion audit report above.\n');
    }

    return audit;
  }

  /**
   * Process deletions in reverse dependency order
   */
  private async processDeletionsFromAudit(
    audit: DeletionAudit,
    options: PushOptions,
    callbacks?: PushCallbacks
  ): Promise<{ deleted: number; errors: number }> {
    let deleted = 0;
    let errors = 0;

    callbacks?.onLog?.('🗑️  Processing deletions in reverse dependency order...\n');

    // Count database-only records for summary
    const dbOnlyCount = audit.databaseOnlyDeletions?.length ?? 0;
    let dbOnlyDeleted = 0;

    // Process deletion levels in order (highest dependency level first)
    for (let i = 0; i < audit.deletionLevels.length; i++) {
      const level = audit.deletionLevels[i];
      const levelNumber = audit.deletionLevels.length - i; // Reverse numbering for clarity

      // Count DB-only vs metadata records at this level
      const dbOnlyAtLevel = level.filter(r => r.path === '<DATABASE>').length;
      const metadataAtLevel = level.length - dbOnlyAtLevel;

      if (dbOnlyAtLevel > 0 && metadataAtLevel > 0) {
        callbacks?.onLog?.(`   Level ${levelNumber}: Deleting ${level.length} records (${dbOnlyAtLevel} database-only, ${metadataAtLevel} metadata)...`);
      } else if (dbOnlyAtLevel > 0) {
        callbacks?.onLog?.(`   Level ${levelNumber}: Deleting ${dbOnlyAtLevel} database-only record${dbOnlyAtLevel > 1 ? 's' : ''}...`);
      } else {
        callbacks?.onLog?.(`   Level ${levelNumber}: Deleting ${level.length} record${level.length > 1 ? 's' : ''}...`);
      }

      // Process records within same level (can be done in parallel in the future)
      for (const record of level) {
        const isDbOnly = record.path === '<DATABASE>';

        try {
          const result = await this.processDeleteRecord(record, '', options, callbacks, isDbOnly);

          if (result.status === 'deleted') {
            deleted++;
            if (isDbOnly) {
              dbOnlyDeleted++;
            }
          } else if (result.status === 'skipped') {
            // Record not found, already handled in processDeleteRecord
          }
        } catch (error) {
          const located = error instanceof Error ? this.locateRecordError(error, record) : error;
          callbacks?.onError?.(`   Failed to delete ${record.entityName}: ${located}`);
          errors++;
          throw located; // Fail fast on first deletion error
        }
      }
    }

    if (deleted > 0) {
      callbacks?.onLog?.(`   ✓ Successfully deleted ${deleted} record${deleted > 1 ? 's' : ''}\n`);
    }

    return { deleted, errors };
  }

  /**
   * Recursively check if any records in an array (including nested relatedEntities) have deletions
   */
  private hasAnyDeletions(records: RecordData[]): boolean {
    return RecordsHaveDeletions(records);
  }

  /**
   * Process deferred records that had lookup failures during initial processing.
   * Called in Phase 2.5 after all records are created/updated but before commit.
   * This handles circular dependencies where records reference each other.
   *
   * Re-runs processFlattenedRecord with allowDefer=false, which processes the
   * entire record exactly as in the initial pass. Now that all records exist,
   * the lookups should succeed.
   *
   * @param options - Push options
   * @param callbacks - Callbacks for progress/error reporting
   * @returns Object with created, updated, and errors counts
   */
  private async processDeferredRecords(
    options: PushOptions,
    callbacks?: PushCallbacks
  ): Promise<{ created: number; updated: number; errors: number }> {
    if (this.deferredRecords.length === 0) {
      return { created: 0, updated: 0, errors: 0 };
    }

    callbacks?.onLog?.(`\n⏳ Processing ${this.deferredRecords.length} deferred record${this.deferredRecords.length > 1 ? 's' : ''}...`);

    let created = 0;
    let updated = 0;
    let errors = 0;

    // A deferred record without the batch context of its main pass gets one for this phase
    const phaseBatchContext = new BatchContextIndex();

    for (const deferred of this.deferredRecords) {
      const { flattenedRecord, entityDir, entityConfig } = deferred;
      const batchContext = deferred.batchContext ?? phaseBatchContext;
      const entityName = flattenedRecord.entityName;
      const recordId = flattenedRecord.record.primaryKey
        ? Object.entries(flattenedRecord.record.primaryKey).map(([k, v]) => `${k}=${this.fileKeyText(v)}`).join(', ')
        : (flattenedRecord.record.fields.Name || 'NEW');

      try {
        // Re-run processFlattenedRecord with allowDefer=false
        // This ensures we use the exact same processing logic
        const result = await this.processFlattenedRecord(
          flattenedRecord,
          entityDir,
          options,
          batchContext,
          callbacks,
          entityConfig,
          false // allowDefer=false - must succeed or fail, no re-deferring
        );

        // Apply side effects (sequential here, but consistent with parallel path)
        if (result.batchContextEntry) {
          batchContext.set(result.batchContextEntry.key, result.batchContextEntry.entity);
        }
        if (result.warnings) {
          this.warnings.push(...result.warnings);
        }
        // Note: result.deferredRecord should never be set here since allowDefer=false

        if (result.status === 'created') {
          created++;
          callbacks?.onLog?.(`   ✓ ${entityName} (${recordId}) - created`);
        } else if (result.status === 'updated') {
          updated++;
          callbacks?.onLog?.(`   ✓ ${entityName} (${recordId}) - updated`);
        } else if (result.status === 'unchanged') {
          callbacks?.onLog?.(`   - ${entityName} (${recordId}) - unchanged`);
        }

      } catch (error) {
        const err = this.locateRecordError(error instanceof Error ? error : new Error(String(error)), flattenedRecord);

        callbacks?.onError?.(
          `   ✗ Failed to process deferred record: ${entityName} (${recordId})`
        );
        callbacks?.onError?.(
          `     Error: ${err.message}`
        );
        callbacks?.onError?.(
          `     Tip: Ensure all referenced records exist or remove the ?allowDefer flag`
        );
        if (!this.reportedRecordErrors.has(err)) {
          callbacks?.onRecordError?.({
            entityName,
            path: flattenedRecord.path,
            primaryKey: recordId,
            message: `Deferred record could not be resolved: ${err.message}`,
          });
        }

        errors++;
        if (!options.dryRun) {
          // Same as a thrown Phase 1 error: stop, and let push() roll the transaction back.
          throw new Error(`Failed to process deferred record ${entityName} (${recordId}): ${err.message}`, { cause: err });
        }
      }
    }

    // Summary
    callbacks?.onLog?.('');
    const total = created + updated;
    if (total > 0) {
      callbacks?.onLog?.(`   ✓ Resolved ${total} deferred record${total > 1 ? 's' : ''} (${created} created, ${updated} updated)`);
    }
    if (errors > 0) {
      callbacks?.onLog?.(`   ✗ Failed to resolve ${errors} deferred record${errors > 1 ? 's' : ''}`);
    }
    callbacks?.onLog?.('');

    return { created, updated, errors };
  }

  /**
   * Write all deferred files with updated deletion timestamps
   * Called in Phase 3 after all deletions complete successfully
   */
  private async writeDeferredFiles(options: PushOptions, callbacks?: PushCallbacks): Promise<void> {
    if (this.deferredFileWrites.size === 0) {
      return;
    }

    if (options.verbose) {
      callbacks?.onLog?.(`\n📝 Writing ${this.deferredFileWrites.size} file${this.deferredFileWrites.size > 1 ? 's' : ''} with deletion timestamps...`);
    }

    for (const deferredWrite of this.deferredFileWrites.values()) {
      try {
        if (deferredWrite.isArray) {
          await JsonWriteHelper.writeOrderedRecordData(deferredWrite.filePath, deferredWrite.records);
        } else {
          await JsonWriteHelper.writeOrderedRecordData(deferredWrite.filePath, deferredWrite.records[0]);
        }
        // File contents just changed on disk — drop the stale cache entry.
        this.syncMetadataEngine.invalidateCachedFile(deferredWrite.filePath);
      } catch (error) {
        callbacks?.onWarn?.(`   ⚠️  Failed to write ${deferredWrite.filePath}: ${error}`);
      }
    }

    if (options.verbose) {
      callbacks?.onLog?.(`   ✓ Completed writing deferred files\n`);
    }
  }

  /**
   * Update a record in deferred file writes after successful deletion
   * Finds the matching RecordData by primary key and updates its deleteRecord section
   * Searches recursively through nested relatedEntities
   */
  private updateDeferredFileRecord(flattenedRecord: FlattenedRecord): void {
    const { record } = flattenedRecord;

    // Search through all deferred files to find the matching record
    for (const deferredWrite of this.deferredFileWrites.values()) {
      for (const fileRecord of deferredWrite.records) {
        // Search this record and all nested related entities recursively
        if (this.findAndUpdateRecord(fileRecord, record, flattenedRecord.entityName)) {
          return; // Found and updated
        }
      }
    }
  }

  /**
   * Recursively search a RecordData and its relatedEntities for a matching record
   * Updates the matching record's deleteRecord timestamp
   */
  private findAndUpdateRecord(
    searchIn: RecordData,
    targetRecord: RecordData,
    targetEntityName: string
  ): boolean {
    // Check if this is the matching record
    if (this.recordsMatch(searchIn, targetRecord, targetEntityName)) {
      // Update the deleteRecord section with the timestamp
      if (!searchIn.deleteRecord) {
        searchIn.deleteRecord = { delete: true };
      }
      searchIn.deleteRecord.deletedAt = targetRecord.deleteRecord!.deletedAt;
      return true; // Found and updated
    }

    // Search through related entities recursively
    if (searchIn.relatedEntities) {
      for (const relatedRecords of Object.values(searchIn.relatedEntities)) {
        if (Array.isArray(relatedRecords)) {
          for (const relatedRecord of relatedRecords) {
            if (this.findAndUpdateRecord(relatedRecord, targetRecord, targetEntityName)) {
              return true; // Found in nested record
            }
          }
        }
      }
    }

    return false; // Not found in this branch
  }

  /**
   * Check if two RecordData objects represent the same record
   * Compares primary keys and entity context
   */
  private recordsMatch(record1: RecordData, record2: RecordData, entityName: string): boolean {
    // Must both have primary keys
    if (!record1.primaryKey || !record2.primaryKey) {
      return false;
    }

    // Must have same primary key fields
    const pk1Keys = Object.keys(record1.primaryKey);
    const pk2Keys = Object.keys(record2.primaryKey);

    if (pk1Keys.length !== pk2Keys.length) {
      return false;
    }

    // All primary key values must match
    return pk1Keys.every(key =>
      record1.primaryKey![key] === record2.primaryKey![key]
    );
  }

  private _buildBatchContextKey(entityName: string, record: RecordData): string {
    // Build a unique key for the batch context based on entity name and identifying fields
    const keyParts = [entityName];

    // Use primary key if available
    if (record.primaryKey) {
      for (const [field, value] of Object.entries(record.primaryKey)) {
        keyParts.push(`${field}=${value}`);
      }
    } else {
      // Use a combination of important fields as fallback
      const identifyingFields = ['Name', 'ID', 'Code', 'Email'];
      for (const field of identifyingFields) {
        if (record.fields[field]) {
          keyParts.push(`${field}=${record.fields[field]}`);
        }
      }
    }

    return keyParts.join('|');
  }

  /**
   * Builds the payload used for calculating record checksums, including composition axes (§5, §6).
   * Shares its shape with pull via {@link SyncEngine.BuildRecordChecksumPayload}.
   */
  private buildRecordChecksumPayload(
    record: RecordData,
    fieldsOverride?: Record<string, unknown>
  ): Record<string, unknown> {
    return SyncEngine.BuildRecordChecksumPayload(
      fieldsOverride ?? record.fields,
      record.collections,
      record.embeds,
      record.extension
    );
  }

  /**
   * Resolves one field of an embed, collection item or extension and sets it on the target.
   * A missing `@env:VAR?optional` variable leaves the field unset and raises a warning.
   * `sharesOwnerFields` (IS-A extension children) records env-sourced fields in the owner's collector.
   */
  private async setCompositionField(
    target: BaseEntity,
    fieldName: string,
    rawValue: unknown,
    entityDir: string,
    batchContext: BatchContext,
    resolutionCollector: SyncResolutionCollector,
    recordProvider: IMetadataProvider | undefined,
    ownerRecord: BaseEntity,
    callbacks?: PushCallbacks,
    sharesOwnerFields: boolean = false
  ): Promise<void> {
    // An IS-A extension child writes owner fields, so it records into the owner's collector. Other
    // children get their own EnvFields map, so a child field never masks an owner field of the same name.
    const childCollector: SyncResolutionCollector = sharesOwnerFields
      ? resolutionCollector
      : { notes: resolutionCollector.notes, fieldPrefix: resolutionCollector.fieldPrefix, EnvFields: new Map() };
    try {
      // `@parent:` in a composition child refers to its owner, as it does for a related record.
      const value = await this.syncEngine.processFieldValue(
        rawValue,
        entityDir,
        ownerRecord,
        null,
        0,
        batchContext,
        childCollector,
        fieldName,
        recordProvider,
        ownerRecord
      );
      target.Set(fieldName, value);
      const variables = childCollector.EnvFields?.get(fieldName);
      if (variables) {
        this.queueEnvSqlChildField(resolutionCollector, { Target: target, FieldName: fieldName, Variables: variables });
      }
    } catch (error) {
      if (error instanceof EnvVariableNotSetError) {
        throw error.ForField(`fields.${fieldName}`, target.EntityInfo.Name);
      }
      if (!(error instanceof OptionalEnvMissingError)) {
        throw error;
      }
      this.addWarning(OptionalEnvSkipMessage(target.EntityInfo.Name, fieldName, error.VariableName), callbacks);
      this.queueEnvSqlChildField(resolutionCollector, { Target: target, FieldName: fieldName, Variables: new Set([error.VariableName]) });
    }
  }

  /** Runs composition work and names its path (and entity) in an unset-variable error. */
  private async withCompositionPath(compositionPath: string, entityName: () => string | undefined, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (error instanceof EnvVariableNotSetError) {
        throw error.Within(compositionPath, entityName());
      }
      throw error;
    }
  }

  /** Registers the env-sourced fields of this save with the SQL log redactor, when a log is open. */
  private registerEnvSqlFields(
    entity: BaseEntity,
    envFields: ReadonlyMap<string, ReadonlySet<string>> | undefined,
    fullRow: boolean
  ): void {
    this.envSqlLog?.Redactor.RegisterEntityFields(entity, envFields, fullRow);
  }

  /** Keeps an env-sourced composition child field until its owner's save, when a SQL log is open. */
  private queueEnvSqlChildField(ownerCollector: SyncResolutionCollector, field: PendingEnvSqlChildField): void {
    if (!this.envSqlLog) {
      return;
    }
    const pending = this.pendingEnvSqlChildFields.get(ownerCollector) ?? [];
    pending.push(field);
    this.pendingEnvSqlChildFields.set(ownerCollector, pending);
  }

  /** Queues each env-sourced key field of a composition child for the names-only SQL log warning. */
  private queueEnvSqlChildKey(ownerCollector: SyncResolutionCollector, child: BaseEntity, keyCollector: SyncResolutionCollector): void {
    for (const [fieldName, variables] of keyCollector.EnvFields ?? []) {
      this.queueEnvSqlChildField(ownerCollector, { Target: child, FieldName: fieldName, Variables: variables });
    }
  }

  /** Registers the queued composition child fields of the record that is about to be saved. */
  private registerPendingEnvSqlChildFields(ownerCollector: SyncResolutionCollector): void {
    const pending = this.pendingEnvSqlChildFields.get(ownerCollector) ?? [];
    this.pendingEnvSqlChildFields.delete(ownerCollector);
    for (const field of pending) {
      this.registerEnvSqlCompositionField(field.Target, field.FieldName, field.Variables);
    }
  }

  /** Registers one env-sourced composition child field when its save statement holds it. */
  private registerEnvSqlCompositionField(target: BaseEntity, fieldName: string, variables: ReadonlySet<string>): void {
    const fullRow = !target.IsSaved || this.syncConfig?.push?.alwaysPush === true;
    this.registerEnvSqlFields(target, new Map([[fieldName, variables]]), fullRow);
  }

  /** Adds the names-only SQL log warnings of this run. */
  private addEnvSqlWarnings(sqlLogPath: string, callbacks?: PushCallbacks): void {
    for (const warning of this.envSqlLog?.Redactor.Warnings(sqlLogPath) ?? []) {
      this.addWarning(warning, callbacks);
    }
    for (const warning of this.lookupSqlLog?.Rewriter.Warnings() ?? []) {
      this.addWarning(warning, callbacks);
    }
  }

  /** The resolver deciding which relatedEntities groups are saved as collection items. */
  private collectionPromotions(): CollectionPromotionResolver {
    if (!this.collectionPromotionResolver) {
      this.collectionPromotionResolver = new CollectionPromotionResolver(() => this.syncEngine.GetProvider(), this.contextUser);
    }
    return this.collectionPromotionResolver;
  }

  /**
   * The collections to apply to a record: its own `collections`, plus, for a flattened record
   * (depth 0), the `relatedEntities` groups promoted to collection items. The record itself is not
   * changed, so its file keeps the format the author wrote.
   *
   * @returns The collections and the set of promoted items among them, or `null` when there are none.
   */
  private collectionsToApply(
    record: RecordData,
    entityName: string,
    depth: number
  ): { Collections: Record<string, RecordData[]>; PromotedItems: Set<RecordData> } | null {
    const collections: Record<string, RecordData[]> =
      record.collections && typeof record.collections === 'object' ? { ...record.collections } : {};
    const promotedItems = new Set<RecordData>();
    if (depth === 0) {
      for (const group of this.collectionPromotions().PromotedGroups(entityName, record)) {
        const name = group.Promotion.CollectionName;
        collections[name] = [...(collections[name] ?? []), ...group.Items];
        group.Items.forEach((item) => promotedItems.add(item));
      }
    }
    return Object.keys(collections).length > 0 ? { Collections: collections, PromotedItems: promotedItems } : null;
  }

  /** Remembers a promoted item created without a key, to receive its key once the save succeeds. */
  private queuePromotedKey(record: RecordData, item: RecordData, child: BaseEntity): void {
    const pending = this.pendingPromotedKeys.get(record) ?? [];
    pending.push({ Item: item, Child: child });
    this.pendingPromotedKeys.set(record, pending);
  }

  /** Writes the saved keys of a record's new promoted items back into the items. */
  private writeBackPromotedKeys(record: RecordData): void {
    const pending = this.pendingPromotedKeys.get(record);
    this.pendingPromotedKeys.delete(record);
    for (const { Item, Child } of pending ?? []) {
      const primaryKey: Record<string, unknown> = {};
      for (const pk of Child.EntityInfo.PrimaryKeys) {
        primaryKey[pk.Name] = Child.Get(pk.Name);
      }
      Item.primaryKey = primaryKey;
    }
  }

  /**
   * Applies first-class composition axes onto the entity before Save (§5):
   * 1. embeds (peer first via {fkField}_EnsureObject() or companion.Ensure())
   * 2. collections (owner.Collection.Create() or match by PK, apply fields, recursive composition)
   * 3. extension (owner.EnsureISAChild(name?), set leaf fields, recursive composition)
   */
  protected async applyCompositionAxes(
    entity: BaseEntity,
    record: RecordData,
    entityName: string,
    entityDir: string,
    batchContext: BatchContext,
    resolutionCollector: SyncResolutionCollector,
    options: PushOptions,
    callbacks?: PushCallbacks,
    entityConfig?: EntityConfig,
    recordProvider?: IMetadataProvider,
    depth: number = 0
  ): Promise<void> {
    // Static JSON parsed from disk is an acyclic finite tree, but a defensive depth guard
    // (MAX_COMPOSITION_DEPTH = 10) prevents runaway recursion from accidental deep nesting or malformed fixtures.
    const MAX_COMPOSITION_DEPTH = 10;
    if (depth > MAX_COMPOSITION_DEPTH) {
      throw new Error(
        `Composition nesting depth exceeded maximum of ${MAX_COMPOSITION_DEPTH} on '${entityName}'. Check for accidental deep nesting or recursive composition structures.`
      );
    }
    // 1. Embeds (peer first): for each embeds[fkField], {fkField}_EnsureObject(), recurse apply, do not Save the peer yet
    if (record.embeds && typeof record.embeds === 'object') {
      for (const [fkField, embedRecord] of Object.entries(record.embeds)) {
        if (!embedRecord || typeof embedRecord !== 'object') continue;
        let embeddedEntity: BaseEntity | null = null;
        const ensureMethodName = `${fkField}_EnsureObject`;
        const entityRecord = entity as unknown as Record<string, unknown>;

        if (typeof entityRecord[ensureMethodName] === 'function') {
          embeddedEntity = await (entityRecord[ensureMethodName] as () => Promise<BaseEntity>)();
        } else if (typeof entity.GetCompanion === 'function') {
          const companion = entity.GetCompanion(fkField);
          if (companion && typeof (companion as unknown as { Ensure?: () => Promise<BaseEntity> }).Ensure === 'function') {
            embeddedEntity = await (companion as unknown as { Ensure: () => Promise<BaseEntity> }).Ensure();
          } else {
            const altKey = fkField.endsWith('ID') ? fkField.substring(0, fkField.length - 2) : `${fkField}ID`;
            const altEnsureName = `${altKey}_EnsureObject`;
            if (typeof entityRecord[altEnsureName] === 'function') {
              embeddedEntity = await (entityRecord[altEnsureName] as () => Promise<BaseEntity>)();
            } else {
              const altCompanion = entity.GetCompanion(altKey);
              if (altCompanion && typeof (altCompanion as unknown as { Ensure: () => BaseEntity }).Ensure === 'function') {
                embeddedEntity = (altCompanion as unknown as { Ensure: () => BaseEntity }).Ensure();
              }
            }
          }
        }

        if (!embeddedEntity) {
          throw new Error(
            `Failed to resolve embedded companion for '${fkField}' on entity '${entityName}'. Ensure that DeclareEmbeddedRecord is called for '${fkField}'.`
          );
        }

        const embedded = embeddedEntity;
        await this.withCompositionPath(`embeds.${fkField}`, () => embedded.EntityInfo.Name, async () => {
          // Apply embed fields, passing ownerRecord = entity for @owner: resolution
          if (embedRecord.fields && typeof embedRecord.fields === 'object') {
            for (const [fName, fVal] of Object.entries(embedRecord.fields)) {
              await this.setCompositionField(embedded, fName, fVal, entityDir, batchContext, resolutionCollector, recordProvider, entity, callbacks);
            }
          }

          // Recursively apply nested composition on the embedded record
          await this.applyCompositionAxes(
            embedded,
            embedRecord,
            embedded.EntityInfo.Name,
            entityDir,
            batchContext,
            resolutionCollector,
            options,
            callbacks,
            entityConfig,
            recordProvider,
            depth + 1
          );
        });
      }
    }

    // 2. Collections: owner.Lines.Create() (or load existing by PK into the collection), recurse apply on child entity
    const collectionsToApply = this.collectionsToApply(record, entityName, depth);
    if (collectionsToApply) {
      for (const [colName, colItems] of Object.entries(collectionsToApply.Collections)) {
        if (!Array.isArray(colItems)) {
          throw new Error(
            `Collection "${colName}" in ${entityName} must be an array of records. ` +
            `Per-record mode wrappers (e.g. {"mode": "authoritative", "items": [...]}) are forbidden; mode is directory-level only.`
          );
        }

        // Get collection companion
        let collectionCompanion = typeof entity.GetCompanion === 'function' ? entity.GetCompanion(colName) : undefined;
        if (!collectionCompanion && typeof entity.GetCompanion === 'function') {
          // Try case-insensitive lookup across companions
          const companions = (entity as unknown as { Companions?: Array<{ Name: string }> }).Companions;
          if (companions) {
            const found = companions.find((c) => c.Name.toLowerCase() === colName.toLowerCase());
            if (found) {
              collectionCompanion = entity.GetCompanion(found.Name);
            }
          }
        }

        // Also check if property exists on entity directly
        if (!collectionCompanion) {
          const propVal = (entity as unknown as Record<string, unknown>)[colName];
          if (propVal && typeof (propVal as unknown as { Create?: () => Promise<BaseEntity> }).Create === 'function') {
            collectionCompanion = propVal as unknown as typeof collectionCompanion;
          }
        }

        // Dynamically register collection companion if entity supports DeclareRelatedRecordsDynamic
        if (!collectionCompanion && typeof (entity as BaseEntity).DeclareRelatedRecordsDynamic === 'function') {
          const entityInfo = entity.EntityInfo ?? new Metadata().EntityByName(entityName);
          const resolved = resolveCollectionRelationship(entityInfo, colName);
          if (resolved) {
            const colOpts = {
              Name: resolved.collectionName,
              RelatedEntity: resolved.relatedEntity,
              RelatedEntityJoinField: resolved.joinField,
              Load: resolved.load as RelatedRecordLoadMode | undefined,
              OnRemove: resolved.onRemove as RelatedRecordRemovalMode | undefined,
              ...(resolved.orderBy ? { OrderBy: resolved.orderBy } : {}),
            };
            collectionCompanion = (entity as BaseEntity).DeclareRelatedRecordsDynamic(colOpts) as typeof collectionCompanion;
          }
        }

        if (!collectionCompanion) {
          throw new Error(
            `Collection '${colName}' not found on entity '${entityName}'. Ensure DeclareRelatedRecords is registered for '${colName}'.`
          );
        }

        const col = collectionCompanion as unknown as {
          Name: string;
          LoadMode: string;
          IsLoaded: boolean;
          Items: BaseEntity[];
          Load: () => Promise<void>;
          Create: () => Promise<BaseEntity>;
          Remove: (item: BaseEntity | number) => void;
          RelatedEntityName?: string;
        };

        // Rider 4: Load: 'never' fails loud under both modes
        if (col.LoadMode === 'never') {
          throw new Error(
            `RelatedRecordCollection '${colName}' on '${entityName}' is declared Load: 'never'. Collections synced via metadata sync cannot have Load: 'never' because both upsert and authoritative modes require loading existing records.`
          );
        }

        // Load collection if not loaded and entity is not new
        if (!entity.IsSaved && !col.IsLoaded) {
          // new record, nothing in DB yet
        } else if (!col.IsLoaded) {
          await col.Load();
        }

        const loadedItems = col.Items ?? [];
        const matchedItemSet = new Set<BaseEntity>();
        const colConfig = entityConfig?.collections?.[colName];
        const mode = colConfig?.mode ?? 'upsert';

        for (const [itemIndex, itemData] of colItems.entries()) {
          if (!itemData || typeof itemData !== 'object') continue;

          await this.withCompositionPath(`collections.${colName}[${itemIndex}]`, () => col.RelatedEntityName, async () => {
            let targetChild: BaseEntity | null = null;

            // The child's key with `@env:` values resolved; env-sourced key fields are kept for the SQL log
            const childKeyCollector: SyncResolutionCollector = { notes: resolutionCollector.notes, fieldPrefix: 'primaryKey', EnvFields: new Map() };
            const childKey = itemData.primaryKey
              ? await this.resolveEnvKeyValues(itemData.primaryKey, entityDir, childKeyCollector)
              : undefined;

            // Match by primaryKey if available
            if (childKey && Object.keys(childKey).length > 0 && loadedItems.length > 0) {
              targetChild = loadedItems.find((child) => this.childHasKey(child, childKey)) ?? null;
            }

            if (itemData.deleteRecord?.delete === true) {
              // Explicit delete in both modes (§8.1(a) rider 1)
              if (targetChild) {
                this.queueEnvSqlChildKey(resolutionCollector, targetChild, childKeyCollector);
                col.Remove(targetChild);
                matchedItemSet.add(targetChild);
              }
              return;
            }

            if (!targetChild) {
              targetChild = await col.Create();
              for (const [pkK, pkV] of Object.entries(childKey ?? {})) {
                targetChild.Set(pkK, pkV);
              }
              if (collectionsToApply.PromotedItems.has(itemData) && !childKey) {
                this.queuePromotedKey(record, itemData, targetChild);
              }
            } else {
              matchedItemSet.add(targetChild);
            }

            this.queueEnvSqlChildKey(resolutionCollector, targetChild, childKeyCollector);

            // Apply fields with ownerRecord = entity for @owner:Field resolution
            if (itemData.fields && typeof itemData.fields === 'object') {
              for (const [fName, fVal] of Object.entries(itemData.fields)) {
                await this.setCompositionField(targetChild, fName, fVal, entityDir, batchContext, resolutionCollector, recordProvider, entity, callbacks);
              }
            }

            // Recursively apply nested composition on the collection item
            await this.applyCompositionAxes(
              targetChild,
              itemData,
              targetChild.EntityInfo.Name,
              entityDir,
              batchContext,
              resolutionCollector,
              options,
              callbacks,
              entityConfig,
              recordProvider,
              depth + 1
            );
          });
        }

        // Handle authoritative mode deletions (§8.1(a))
        if (mode === 'authoritative' && loadedItems.length > 0) {
          const unmentionedItems = loadedItems.filter((item) => !matchedItemSet.has(item));
          if (unmentionedItems.length > 0) {
            const deletePercent = (unmentionedItems.length / loadedItems.length) * 100;
            const maxAllowed = colConfig?.maxImpliedDeletePercent ?? 20;

            // Bulk rail (§8.1(a) rider 3)
            if (deletePercent > maxAllowed && !options.allowBulkDelete) {
              throw new Error(
                `Authoritative sync for collection '${colName}' on '${entityName}' would delete ${unmentionedItems.length}/${loadedItems.length} (${deletePercent.toFixed(1)}%) records, exceeding the threshold of ${maxAllowed}%. Pass --allow-bulk-delete to override.`
              );
            }

            // Rider 2: Authoritative-implied deletes route through confirmation
            // Confirmation prompt names the collection and the row count
            if (!options.dryRun && callbacks?.onConfirm) {
              const confirmKey = `${entityName}.${colName}`;
              if (!this.confirmedCollections.has(confirmKey)) {
                const confirmMsg = `Authoritative collection '${colName}' on '${entityName}' will delete unmentioned records (initial batch: ${unmentionedItems.length} record${unmentionedItems.length > 1 ? 's' : ''}). Authorize authoritative deletions for collection '${colName}' on '${entityName}'? (yes/no)`;
                const confirmed = await callbacks.onConfirm(confirmMsg);
                if (!confirmed) {
                  throw new Error(
                    `Authoritative delete of ${unmentionedItems.length} record(s) in collection '${colName}' on '${entityName}' cancelled by user.`
                  );
                }
                this.confirmedCollections.add(confirmKey);
              }
            }

            if (options.dryRun) {
              callbacks?.onLog?.(
                `🗑️  [DRY RUN] Authoritative collection '${colName}' on '${entityName}': would delete ${unmentionedItems.length} unmentioned record${unmentionedItems.length > 1 ? 's' : ''}`
              );
            } else {
              callbacks?.onLog?.(
                `🗑️  Authoritative collection '${colName}' on '${entityName}': deleting ${unmentionedItems.length} unmentioned record${unmentionedItems.length > 1 ? 's' : ''}`
              );

              for (const itemToDelete of unmentionedItems) {
                col.Remove(itemToDelete);
              }
            }
          }
        }
      }
    }

    // 3. Extension: const child = await owner.EnsureISAChild(name?), then Set leaf fields on child.
    if (record.extension && typeof record.extension === 'object') {
      const extObj = record.extension as Record<string, unknown>;

      if ('fields' in extObj && typeof extObj.fields === 'object' && extObj.fields !== null) {
        // Shorthand form: { entity?: string, fields: { ... } }
        const subName = typeof extObj.entity === 'string' ? extObj.entity : undefined;
        const child = await entity.EnsureISAChild(subName);
        if (!child) {
          throw new Error(
            `EnsureISAChild returned null for extension on '${entityName}'${subName ? ` (${subName})` : ''}. ` +
            `Ensure that an EntitySubtypeResolver or Entity.SubtypeSelector is configured, or specify 'entity' in extension.`
          );
        }

        await this.withCompositionPath('extension', () => child.EntityInfo.Name, async () => {
          for (const [fName, fVal] of Object.entries(extObj.fields as Record<string, unknown>)) {
            await this.setCompositionField(child, fName, fVal, entityDir, batchContext, resolutionCollector, recordProvider, entity, callbacks, true);
          }

          // Recursively apply nested composition on the child extension
          await this.applyCompositionAxes(
            child,
            extObj as unknown as RecordData,
            child.EntityInfo.Name,
            entityDir,
            batchContext,
            resolutionCollector,
            options,
            callbacks,
            entityConfig,
            recordProvider,
            depth + 1
          );
        });
      } else {
        // Map form: { [SubtypeName]: { fields: { ... } } }
        for (const [subKey, subVal] of Object.entries(extObj)) {
          if (subKey === '$schema' || subKey === 'sync' || subKey === '__mj_sync_notes') continue;
          if (!subVal || typeof subVal !== 'object') continue;

          const child = await entity.EnsureISAChild(subKey);
          if (!child) {
            throw new Error(
              `EnsureISAChild returned null for extension subtype '${subKey}' on '${entityName}'.`
            );
          }

          await this.withCompositionPath(`extension.${subKey}`, () => child.EntityInfo.Name, async () => {
            const subRecord = subVal as Record<string, unknown>;
            if (subRecord.fields && typeof subRecord.fields === 'object') {
              for (const [fName, fVal] of Object.entries(subRecord.fields as Record<string, unknown>)) {
                await this.setCompositionField(child, fName, fVal, entityDir, batchContext, resolutionCollector, recordProvider, entity, callbacks, true);
              }
            }

            // Recursively apply nested composition on the child extension
            await this.applyCompositionAxes(
              child,
              subRecord as unknown as RecordData,
              child.EntityInfo.Name,
              entityDir,
              batchContext,
              resolutionCollector,
              options,
              callbacks,
              entityConfig,
              recordProvider,
              depth + 1
            );
          });
        }
      }
    }
  }
}