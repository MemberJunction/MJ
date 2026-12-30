// Import pre-built MJ class registrations manifest (covers all @memberjunction/* packages)
import '@memberjunction/server-bootstrap-lite/mj-class-registrations';

// Core library exports
export { FileBackupManager } from './lib/file-backup-manager';
export { SyncEngine, DeferrableLookupError } from './lib/sync-engine';
export { SyncMetadataEngine } from './lib/sync-metadata-engine';
export type { RecordData, BatchContext } from './lib/sync-engine';
export { BatchContextIndex } from './lib/batch-context-index';
export type { BatchContextStub } from './lib/batch-context-index';
export { ConfigManager, configManager } from './lib/config-manager';
export { GetSyncEngine, getSyncEngine, ResetSyncEngine, resetSyncEngine } from './lib/singleton-manager';
export { SQLLogger, type SQLLoggerAppSchemaOptions } from './lib/sql-logger';
export {
  DEFAULT_CORE_SCHEMA,
  DEFAULT_SCHEMA_PLACEHOLDER,
  DEFAULT_SCHEMA_PLACEHOLDER_TOKEN,
  MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN,
  OPEN_APP_SCHEMA_MARKER_PREFIX,
  MAX_SQL_SCHEMA_IDENTIFIER_LENGTH,
  SQL_SCHEMA_IDENTIFIER_REGEX,
  ValidateSqlSchemaIdentifier,
  BuildAppSchemaPlaceholders,
  DiscoverAppSchemaFromRepo,
  ResolveSchemaPlaceholders,
  ApplySchemaPlaceholders,
  RewriteOpenAppMigrationSql,
  VerifyMigrationSchemaTokens,
} from './lib/schema-placeholders';
export type {
  DiscoveredRepoAppSchema,
  ResolveSchemaPlaceholdersOptions,
  RewriteOpenAppMigrationSqlOptions,
  SchemaTokenVerificationReport,
} from './lib/schema-placeholders';
export { TransactionManager } from './lib/transaction-manager';
export { JsonWriteHelper } from './lib/json-write-helper';
export { FileWriteBatch } from './lib/file-write-batch';
export { JsonPreprocessor } from './lib/json-preprocessor';
export type { IncludeDirective } from './lib/json-preprocessor';
export { SyncStateManager } from './lib/sync-state-manager';
export { FindSyncRootDir } from './lib/push-directories';
export type { SyncState } from './lib/sync-state-manager';
export type { SkippedDirectory } from './lib/push-when';
export type { PullFieldOverrides } from './lib/pull-option-overrides';
export {
  MetadataOverridePullError,
  MetadataOverridePullProtector,
  CanonicalizePullRecordKey,
  ResolvePullOverrideFieldEntry,
  SelectRootOverrideForPull,
  BuildPullEntityOverrideMap,
  PARTICIPATING_PULL_OVERRIDE_STATUSES,
  type PullMetadataOverrideRow,
  type ResolvedPullOverrideFieldEntry,
} from './lib/pull-metadata-overrides';
export { ParseMetadataReference, parseMetadataReference } from './lib/reference-parser';
/** @deprecated Import from `@memberjunction/record-graph`. */
export { ResolveCollectionRelationship, resolveCollectionRelationship } from './lib/collection-resolver';
/** @deprecated Import from `@memberjunction/record-graph`. */
export type { ResolvedCollectionInfo } from './lib/collection-resolver';

// Deletion audit exports
export { RecordDependencyAnalyzer } from './lib/record-dependency-analyzer';
export type { FlattenedRecord, ReverseDependency, DependencyAnalysisResult } from './lib/record-dependency-analyzer';
export { EntityForeignKeyHelper } from './lib/entity-foreign-key-helper';
export type { ReverseFKInfo } from './lib/entity-foreign-key-helper';
export { DatabaseReferenceScanner } from './lib/database-reference-scanner';
export type { DatabaseReference } from './lib/database-reference-scanner';
export { DeletionAuditor } from './lib/deletion-auditor';
export type { DeletionAudit } from './lib/deletion-auditor';
export { DeletionReportGenerator } from './lib/deletion-report-generator';

// Service exports
export { InitService } from './services/InitService';
export type { InitOptions, InitCallbacks } from './services/InitService';

export { PullService } from './services/PullService';
export type { PullOptions, PullCallbacks, PullResult } from './services/PullService';

export { PushService } from './services/PushService';
export type { PushOptions, PushCallbacks, PushResult } from './services/PushService';
export { PushAbortedError, DescribeRollbackOutcome, describeRollbackOutcome, DescribeCommittedWrites, describeCommittedWrites, DescribeCommitFailure, describeCommitFailure } from './lib/push-outcome';
export type { CommittedWrite, PushAbortedDetails, PushPartialTotals } from './lib/push-outcome';
export { ResolveDirectoryMode, resolveDirectoryMode, GraphBatchSizeFor, graphBatchSizeFor, IsolatedModeWarning, isolatedModeWarning, UnusedBatchSizeWarning, unusedBatchSizeWarning, DEFAULT_PARALLEL_BATCH_SIZE } from './lib/push-write-mode';
export type { PushWriteMode, PushWriteModeInput, PushWriteModeSource, PushDirectoryMode } from './lib/push-write-mode';
export { GraphProviderPool, ProbeIndependentInstances, probeIndependentInstances } from './lib/graph-provider-pool';
export type { GraphProviderLike, GraphProviderMode, GraphSettleOutcome, GraphProviderPoolOptions } from './lib/graph-provider-pool';

export { StatusService } from './services/StatusService';
export type { StatusOptions, StatusCallbacks, StatusResult } from './services/StatusService';

export { FileResetService } from './services/FileResetService';
export type { FileResetOptions, FileResetCallbacks, FileResetResult } from './services/FileResetService';

export { WatchService } from './services/WatchService';
export type { WatchOptions, WatchCallbacks, WatchResult } from './services/WatchService';

export { ValidationService } from './services/ValidationService';
export { FormattingService } from './services/FormattingService';

// Configuration types
export {
  LoadMJConfig, loadMJConfig,
  LoadSyncConfig, loadSyncConfig,
  LoadEntityConfig, loadEntityConfig,
  LoadFolderConfig, loadFolderConfig,
  type EntityConfig,
  type FolderConfig,
  type FolderOverride,
  type RelatedEntityConfig
} from './config';

// Provider utilities
export {
  InitializeProvider, initializeProvider,
  CleanupProvider, cleanupProvider,
  GetSystemUser, getSystemUser,
  FindEntityDirectories, findEntityDirectories,
  GetDataProvider, getDataProvider,
  BuildMetadataSyncSqlServerPoolConfig,
  IsAzureSqlHostName
} from './lib/provider-utils';

// Validation types
export type {
  ValidationResult,
  ValidationError,
  ValidationWarning,
  EntityDependency,
  FileValidationResult,
  ValidationOptions,
  ReferenceType,
  ParsedReference
} from './types/validation';