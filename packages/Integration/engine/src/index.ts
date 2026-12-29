// Entity type interfaces (local replacements for not-yet-generated core-entities types)
export type { IIntegrationSourceType, ICompanyIntegrationEntityMap, ICompanyIntegrationFieldMap, ICompanyIntegrationSyncWatermark } from './entity-types.js';

// Types
export type {
  SyncDirection,
  SyncTriggerType,
  WatermarkType,
  ConflictResolution,
  DeleteBehavior,
  RecordChangeType,
  IntegrationRunStatus,
  ExternalRecord,
  MappedRecord,
  SyncResult,
  SyncRecordError,
  DefaultFieldMapping,
  SyncErrorCode,
  ErrorSeverity,
  SyncProgress,
  SyncProgressPhase,
  MapProgressSummary,
  SyncProgressSnapshot,
  OnProgressCallback,
  SyncNotificationEvent,
  SyncNotificationSeverity,
  SyncNotification,
  OnNotificationCallback,
  IntegrationSyncOptions,
  EntityMapSyncResult,
  SourceSchemaInfo,
  SourceObjectInfo,
  SourceFieldInfo,
  SourceRelationshipInfo,
  IntrospectSchemaOptions,
  CRUDContext,
  CreateRecordContext,
  UpdateRecordContext,
  UpsertRecordContext,
  DeleteRecordContext,
  GetRecordContext,
  CRUDResult,
  SearchContext,
  SearchResult,
  ListContext,
  ListResult,
  SchemaPromotionResult,
  PostSyncSchemaPromotionCallback,
  CustomKeyStat,
} from './types.js';

// Error classification helpers
export { IsRetryableError, ClassifyError, RecordWriteError } from './types.js';
// Standard Retry-After extraction (ExtractRetryAfterFromError, ParseRetryAfterValue), WithRetry and RateLimiter
// live in @memberjunction/network-utils (shared with the website crawl); a connector imports them from there.

// Transforms
export type {
  TransformType,
  TransformOnError,
  TransformStep,
  TransformConfig,
  DirectConfig,
  RegexConfig,
  SplitConfig,
  CombineConfig,
  LookupConfig,
  FormatConfig,
  CoerceConfig,
  SubstringConfig,
  CustomConfig,
} from './transforms.js';

// Connector
export { BaseIntegrationConnector, WithTimeout, OperationTimeoutError, DEFAULT_OPERATION_TIMEOUTS } from './BaseIntegrationConnector.js';
export type {
  ConnectionTestResult,
  ExternalObjectSchema,
  ExternalFieldSchema,
  FetchContext,
  FetchBatchResult,
  OperationTimeouts,
  DefaultIntegrationConfig,
  DefaultObjectConfig,
  RateLimitPolicy,
} from './BaseIntegrationConnector.js';

// REST Connector Base
export { BaseRESTIntegrationConnector } from './BaseRESTIntegrationConnector.js';
export type { RESTAuthContext, RESTResponse, PaginationState, PaginationType } from './BaseRESTIntegrationConnector.js';

// Factory
export { ConnectorFactory } from './ConnectorFactory.js';

// Engines
export { FieldMappingEngine } from './FieldMappingEngine.js';
export { MatchEngine } from './MatchEngine.js';
export { SerializeKeyValue, serializeKeyValue } from './KeySerialization.js';

// Services
export { WatermarkService } from './WatermarkService.js';
export { SyncProgressAggregator } from './SyncProgressAggregator.js';
export type { PriorMapSeed, AggregatedProgressTotals } from './SyncProgressAggregator.js';

// Action Metadata Generator
export { ActionMetadataGenerator } from './ActionMetadataGenerator.js';
export type { IntegrationObjectInfo, IntegrationFieldInfo, ActionGeneratorConfig, GeneratedActionMetadata } from './ActionMetadataGenerator.js';

// On-demand Integration-as-Actions persister — generates + persists ONE action (integration/object/verb), idempotent
export { IntegrationActionGenerator } from './IntegrationActionGenerator.js';
export type { IntegrationActionVerb, GenerateIntegrationActionResult } from './IntegrationActionGenerator.js';

// Integration Engine (server-side, wraps IntegrationEngineBase via composition)
// NOTE: For IntegrationEngineBase (client-safe metadata), import from @memberjunction/integration-engine-base
export { IntegrationEngine, ObjectUnavailableError, IsObjectUnavailable } from './IntegrationEngine.js';

export { RunOwnershipService, RunOwnershipLostError } from './RunOwnershipService.js';
// TerminalRunStatus is the parameter type of the public Release() method, so it has to be nameable
// from outside the package — otherwise a consumer can call Release but cannot declare a variable to
// pass to it.
export type { RenewResult, BoundaryCheckResult, HeartbeatOptions, TerminalRunStatus } from './RunOwnershipService.js';

// Schema persistence — upserts dynamically discovered objects/fields to IntegrationObject/Field tables
export { IntegrationSchemaSync } from './IntegrationSchemaSync.js';
export type { PersistSchemaOptions, PersistSchemaResult } from './IntegrationSchemaSync.js';

// ── Restored module exports dropped by the origin/next index.ts merge (union) ──
export { ComputeContentHash, computeContentHash, CONTENT_HASH_COLUMN, INSTANCE_CODE_COLUMN } from './ContentHash.js';
export { CollapseDuplicateIdentities } from './BatchIdentity.js';
export { CUSTOM_OVERFLOW_COLUMN, ComputeUnmappedFields, computeUnmappedFields, HasUnmappedFields, hasUnmappedFields, FoldCustomKeyStats, foldCustomKeyStats, CUSTOM_KEY_SAMPLE_CAP } from './CustomOverflow.js';
export { SYNC_DIRECTIVE_CONFIG_KEY, ReadFieldSyncDirective, WriteFieldSyncDirective, ComputeExcludedSourceNames, CreateExclusionTest, StripExcludedFields } from './SyncDirectives.js';
export type { FieldSyncDirective, FieldWithConfiguration } from './SyncDirectives.js';
export { FindUnbindableFieldMaps, DescribeUnbindableFieldMaps } from './FieldMapValidation.js';
export { RECORD_FILTER_CONFIG_KEY, ParseRecordFilter, RecordPassesFilter, ApplyRecordFilter } from './RecordFilter.js';
export type { RecordFilterCondition, ParsedRecordFilter, RecordFilterResult } from './RecordFilter.js';
export { IsPullEligibleFieldMap, HasPullEligibleFieldMaps, SelectPullKeyFieldMaps, SelectPushFieldMappings } from './FieldMapEligibility.js';
export { CollectRequestedSourceFields } from './RequestedSourceFields.js';
export type { RequestableFieldMap, RequestedSourceFieldInputs } from './RequestedSourceFields.js';
export { RESOLVE_REFERENCES_CONFIG_KEY, ParseReferenceFields, CollectReferenceValues, ApplyResolvedReferences, DescribeUnresolvedReference, LoadReferenceLookups } from './ReferenceResolver.js';
export type { ReferenceField, ReferenceLookups, UnresolvedReference, ReferenceResolution } from './ReferenceResolver.js';
export type { ValidatableFieldMap, UnbindableFieldMap } from './FieldMapValidation.js';
export { DescribePersistCounts } from './SchemaPersistCounts.js';
export type { PersistCountsLike } from './SchemaPersistCounts.js';
export type { CustomKeyAccumulator } from './CustomOverflow.js';
export type { HasExternalID, BatchIdentityResult } from './BatchIdentity.js';
export { PlanPromotions, planPromotions, PlanColumnReclamations, planColumnReclamations, InferColumnTypeFromSamples, inferColumnTypeFromSamples, InferColumnTypeFromStats, inferColumnTypeFromStats, BuildOverflowStats, buildOverflowStats, SanitizeColumnName, sanitizeColumnName } from './CustomColumnPromotion.js';
export { DiscoverFromStream, discoverFromStream, PickPrimaryKeyFromStats, pickPrimaryKeyFromStats } from './StreamingDiscovery.js';
export type { StreamDiscoveryOptions, DiscoveredColumnStat, StreamDiscoveryResult, PkPickOptions, PkStatVerdict } from './StreamingDiscovery.js';
export type { InferredColumnType, OverflowKeyStats, PromotionCandidate, PromotionPlanOptions, PromotedColumnState, ReclaimPlanOptions, ReclaimCandidate } from './CustomColumnPromotion.js';
export { PartitionRecords, partitionRecords, PartitionRollupHash, partitionRollupHash, DiffPartitions, diffPartitions, PartitionKeyForIdentity, partitionKeyForIdentity } from './HashDiff.js';
export type { PartitionDiff } from './HashDiff.js';
export { MostRecentWinner, mostRecentWinner, ParseTimestamp, parseTimestamp } from './ConflictRecency.js';
export type { RecencyWinner } from './ConflictRecency.js';
export { EnrichSchemaConstraints } from './EnrichSchemaConstraints.js';
export type { EnrichOptions, EnrichResult, DescribeFn } from './EnrichSchemaConstraints.js';
export { IntegrationConnectorCreationPipeline } from './IntegrationConnectorCreationPipeline.js';
export type { ConnectorCreationPipelineOptions, ConnectorCreationPipelineResult } from './IntegrationConnectorCreationPipeline.js';
export { DiscoveryWatchdog, ResolveWatchdogIntervalMs } from './DiscoveryWatchdog.js';
export type { DiscoveryWatchEntry, DiscoveryWatchPatch, DiscoveryWatchdogOptions } from './DiscoveryWatchdog.js';
export { AdaptiveConcurrencyController, RunAdaptive } from './AdaptiveConcurrency.js';
export type { AdaptiveConcurrencyOptions, AdaptiveItemOutcome, AdaptiveRunResult } from './AdaptiveConcurrency.js';
export type { FetchWarning } from './BaseIntegrationConnector.js';
export type { ConnectorSettingDescriptor } from './BaseIntegrationConnector.js';
export type { FieldMergeLog, ObjectMergeLog } from './IntegrationSchemaSync.js';
export { DecideSchemaLimitViolations, decideSchemaLimitViolations, DecideTypeOverlay, decideTypeOverlay } from './IntegrationSchemaSync.js';
// MJ-RUN-37 — the persist layer's watermark-invalidation signal, consumed by the schema evolution.
export { ObjectsWithWatermarkFieldChange, WATERMARK_INVALIDATING_ATTRIBUTES } from './IntegrationSchemaSync.js';
export type { SchemaLimitInput } from './IntegrationSchemaSync.js';

// ── Auth helpers (shared OAuth2/token primitives for connectors) ──
export { OAuth2TokenManager } from './auth-helpers/index.js';
export type { OAuth2GrantType, OAuth2TokenRequest, OAuth2Token } from './auth-helpers/index.js';
export { OAuth1aSigner, percentEncodeRFC3986 } from './auth-helpers/index.js';
export type { OAuth1aSignRequest, OAuth1aSignatureMethod } from './auth-helpers/index.js';
export { buildBasicAuthHeaderValue, buildBasicAuthHeader } from './auth-helpers/index.js';
export type { BasicAuthRequest } from './auth-helpers/index.js';
export {
    CurrentCatalogCI,
    RunInCatalogScope,
    RunInWarmedCatalogScope,
    WithCatalogScope,
    RunOutsideCatalogScope,
    InstallCatalogScopeResolver,
    LoadCatalogScope,
    RefreshCatalogScope,
    WarmCatalogObject,
    WarmCatalogObjects,
    UnpinCatalogObjects,
    ReleaseTransientCatalogObjects,
    EvictCatalogScope,
    CatalogFieldCacheStats,
    CatalogFieldCacheVersion,
    FIELD_ROW_BUDGET,
} from './CatalogScope.js';
export type { CatalogScopeState, WarmCatalogObjectsOptions, WarmCatalogObjectsResult } from './CatalogScope.js';
export { CatalogRow, CompanyIntegrationCatalogStore } from './CompanyIntegrationCatalogStore.js';
export { BuildCatalogWriter, GlobalCatalogSourceOverride, ResolveCatalogSource } from './CatalogSource.js';
export type { CatalogSource } from './CatalogSource.js';
export { SharedCatalogWriter, PerConnectionCatalogWriter } from './CatalogWriter.js';
export type { CatalogWriter } from './CatalogWriter.js';
export * from './ResourcePressure.js';
export * from './ConnectorRunRecorder.js';
export * from './telemetry/ConnectorRunShareRows.js';
export * from './telemetry/ConnectorRunsTelemetryProvider.js';

// ── Three-Way Field Merge & Match Strategy (spec §10 / §11 / §19) ──
export { ComputeThreeWayFieldMerge, ValuesEqual } from './ThreeWayMerge.js';
export type {
    ThreeWayFieldMapping,
    ThreeWayMergeOptions,
    ThreeWayMergeResult,
} from './ThreeWayMerge.js';
export { ParseMatchStrategy } from './MatchEngine.js';
export type { MatchStrategyConfig } from './MatchEngine.js';
export type { ConnectorPipelineContext } from './BaseIntegrationConnector.js';

// ── MJ Peer Sync Connector & Protocol Modules ──
export * from './peer-sync/index.js';

// ── Generic Flat-File Integration Connector & Import Orchestrator ──
// NOTE: For browser-safe flat-file types, parser, and planner, import directly from @memberjunction/integration-engine-base
export * from './flat-file/index.js';

