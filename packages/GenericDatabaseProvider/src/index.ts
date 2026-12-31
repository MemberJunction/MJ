export {
    GenericDatabaseProvider,
    DoomedTransactionError,
    ExecuteSQLBatchOptions,
    SummarizeSqlParameters,
    FormatSqlParameterTypesForError,
    FormatInvalidSQLClauseError,
    FormatRLSLoginExemptionError,
    AssertRLSEnforcementStartupHealth,
} from './GenericDatabaseProvider.js';
export type {
    SqlParameterSummary,
    SqlObservation,
    ISqlObserver,
    RLSEnforcementHealthReport,
    RLSStartupPolicyCheckConfig,
    RLSLiveEnforcementState,
    RLSLiveIntrospectionOptions,
    RLSIntrospectionQueryRunner,
} from './GenericDatabaseProvider.js';
export { NodeAsyncServerOperationScopeTracker } from './NodeAsyncServerOperationScopeTracker.js';
export { NodeAsyncRLSIdentityTracker } from './NodeAsyncRLSIdentityTracker.js';
export { NodeAsyncAgentExecutionContextTracker } from './NodeAsyncAgentExecutionContextTracker.js';
export { RunWithServerRequestCache, GetServerRequestCache } from './requestCacheScope.js';
export {
    PrepareSameBatchRLSStampForProvider,
    ExecuteWithTransactionLocalRLSStampForProvider,
    ShouldApplyLightweightUserAuditStamp,
    type IRLSStampableProvider,
    type SameBatchRLSStampResult,
    type TransactionLocalRLSExecutionParams,
} from './rlsStampingTemplate.js';
export {
    DEFAULT_RLS_BYPASS_ROLE,
    DEFAULT_SCHEMA_BOUND_HELPER_VIEWS,
    DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS,
    RLS_HELPER_VIEW_SOURCE_ENTITIES,
    IsRLSHelperViewSourceEntity,
    SENSITIVE_RLS_ENTITY_NAMES,
    RLS_RULE_HASH_MARKER_PREFIX,
    RLS_EXPR_MD5_MARKER_PREFIX,
    RLS_RULE_HASH_FORMAT_VERSION,
    SanitizeSQLBlockComment,
    SanitizeSQLLineComment,
    ExtractRLSRuleHashFromSQL,
    ExtractRLSExprMd5FromSQL,
    ComputeRLSEntityRuleHash,
    IndentSQLBlock,
    FormatRLSOperationRoleSummary,
    AuditBaseEngineConfigsForSensitiveEntities,
    BuildRLSFilteredRoleBranches,
    BuildRLSAllowedExpression,
    BuildRLSViewWrapperOuterColumnMap,
    BuildProtectedRLSBaseTableSet,
    FindDependentViewsForEntity,
    MapFieldTypeToRLSColumnValueKind,
    BuildRLSFilterEntitySchema,
    BuildRLSFilterCatalogFromMetadata,
    GetEffectiveRLSFilterTextForPlatform,
    ClassifyRLSFilterForDriver,
    RewriteRLSFilterWithOuterColumnMap,
    RewriteRLSClauseForTargetRelation,
    ClassifyRLSFilterRecord,
    EvaluateRLSEntityRollout,
    ValidateRLSRolloutAtStartup,
    CompileRLSEntityEnforcementRules,
    GenerateEntityRLSEnforcementPlan,
    type RLSOperationType,
    type RLSDependentViewRef,
    type RLSDialectPrimitives,
    type RLSFilteredRoleBranchTransformInput,
    type BuildRLSAllowedExpressionOptions,
    type RLSGroupedFilteredRoleBranch,
    type RLSEnforcementDriverCapabilities,
    type RLSRoleRef,
    type RLSRoleFilterClause,
    type RLSOperationEnforcementRule,
    type RLSEntityEnforcementRules,
    type RLSEnforcementDDLOptions,
    type IRowLevelSecurityEnforcementDriver,
    type RLSEntityDDLPlan,
    type RLSEntityRolloutDecision,
} from './rlsEnforcementDriver.js';
export { RecordChangeSnapshotColumnKindOf } from './recordChangeSnapshot.js';
export type { RecordChangeSnapshotColumnKind, RecordChangeSnapshotPlatform } from './recordChangeSnapshot.js';
export { AutoParameterizeLiteralUUIDs, type UUIDAutoParameterizationResult } from './uuidFilterParameterizer.js';
export {
    StripOuterSQLParens,
    SplitTopLevelSQLByKeyword,
    CountSQLSelectKeywords,
    ExtractSQLWrapperExists,
    ExtractTSQLParameterAndAliasRefs,
    ExtractFromJoinTableAliases,
    type ParsedSQLWrapperExists,
    type ExtractedTSQLBarrierRefs,
    type ExtractedFromJoinAlias,
} from './sqlClauseStructure.js';
// Side-effect import: registers DatabaseWellKnownUserSource with the class factory so any
// process holding a database provider can resolve MJ's built-in accounts.
export { DatabaseWellKnownUserSource } from './DatabaseWellKnownUserSource.js';
export { SystemUserID } from './systemUser.js';
export type {
    SaveCoercedValue,
    SaveCallBinding,
    SaveSQLFragment,
    SaveReturnContext,
    RecordChangePayload,
} from './saveTypes.js';
export {
    CRUDSprocType,
    ShouldIncludeFieldInParams, shouldIncludeFieldInParams,
    NeedsClearCompanionBroadRule, needsClearCompanionBroadRule,
    ProjectedParamCount, projectedParamCount,
    UseJsonArgShape, useJsonArgShape,
} from './crudSprocFieldRules.js';
export { ResolveRLSEnforcementRolloutConfig } from './rlsRolloutConfig.js';
export { ResolveDbPlatformFromEnv, resolveDbPlatformFromEnv } from './dbPlatformEnv.js';
export { UserCache } from './UserCache.js';
export type { FindUserOptions } from './UserCache.js';
export {
    USER_CACHE_CHANGED_CHANNEL,
    ChangedUserIDsFromEvent,
    ParseUsersChangedMessage,
    FormatUsersChangedMessage,
    PendingUserChanges,
} from './userCacheChanges.js';
export type { UsersChangedMessage, PendingUserChangeBatch } from './userCacheChanges.js';
export {
    GetServerPrincipal,
    ResolveServerPrincipalFrom,
    LowestActiveById,
    NormalizePrincipalValue,
} from './serverPrincipal.js';
export type { ServerPrincipalCandidate, ServerPrincipalReason, ServerPrincipalResolution } from './serverPrincipal.js';
export {
    ClientClauseScreen,
    IsClientClauseScreeningProvider,
    type DeclaredRelationReference,
    type DeclaredRelationReferenceLookup,
    type ResolveStatementEntitiesOptions,
} from './clientClauseScreen.js';
export { ParseDeclaredRelationReferenceRows, type DeclaredRelationReferenceRow } from './declaredRelationReferences.js';
export type { ClientClauseText, ClientViewClauseSet, EntityBaseViewAllowList, ClientClauseScreeningProvider, StatementReads, StatementRelation } from './clientClauseScreen.js';
export {
    SystemUserFieldAccessLossReason,
    FindSystemUserFieldAccessViolations,
    SystemUserFieldAccessViolation,
    SystemUserHoldsRole,
    SystemUserFieldAccessSweepOptions,
} from './systemUserFieldAccess.js';
// Side-effect import: registers the startup sweep that reports a system user which has lost
// field-level access on an FLS-enabled entity.
export { SystemUserFieldAccessCheck, LoadSystemUserFieldAccessCheck } from './SystemUserFieldAccessCheck.js';
export { SqlLoggingOptions, SqlLoggingSession, SqlSchemaPlaceholder, DatabasePoolStats } from './types.js';
export { SqlLoggingSessionImpl, SCHEMA_PLACEHOLDER_LOOKBEHIND } from './SqlLogger.js';
export { QueryCompositionEngine, CompositionCTEInfo, CompositionResult } from './queryCompositionEngine.js';
export { CountOnlyBatchCoalescer, IsCoalescibleCountBatch } from './countOnlyBatch.js';
export type { CountOnlyRow, CountSQLExecutor } from './countOnlyBatch.js';
export { QueryPagingEngine, PagingWrappedSQL } from './queryPagingEngine.js';
export type { RowCapOutcome, RowCapMethod, RowCapResult } from './queryPagingEngine.js';
export { RenderPipeline, RenderContext, RenderResult, RenderTrace, CompositionDiagnostic } from './renderPipeline.js';
export { SafetyGate, QuerySafetyError, IsQuerySafetyError } from './composition/safetyGate.js';
export { SymbolTable } from './symbolTable.js';
// Re-export from @memberjunction/sql-parser for backward compatibility
export { AnalyzeTopLevelOrderBy, HasTopLevelOrderBy, ExtractOrderBy, ParseToIR, RenderIR } from '@memberjunction/sql-parser';
export type { OrderByAnalysis, QueryIR, CTENode, Fragment, SQLFragment, TemplateExprFragment, BlockFragment, CommentFragment, CompositionRefFragment, CTEOrigin } from '@memberjunction/sql-parser';
export { DescribeStatementFailure, DescribeStatementSuccess, BaseTypeOf } from './describeStatement.js';
export type { DescribedColumn, DescribedColumnSource, DescribeStatementResult } from './describeStatement.js';
export { TypedQueryParameter, IsTypedQueryParameterList, TypedBindValue, NamedQueryParameter, IsNamedQueryParameterList } from './typedQueryParameter.js';
export type { TypedQueryParameterValue } from './typedQueryParameter.js';
export { RowFilterParameterCollector } from './rowFilterParameters.js';
export type { RowFilterBoundParameter } from './rowFilterParameters.js';
export { StatementMemo } from './statementMemo.js';
export { FindProjectionStars } from './fieldSecurity/projectionStars.js';
export {
    AreEntityFieldValuesDifferent,
    ClientOldValueToFieldValue,
    DatesEqualAtColumnResolution,
    DetectFieldConcurrencyConflicts,
    FindEntityFieldByCodeNameOrName,
    IsFieldOpaqueToClient,
    JsonStringsEquivalent,
    RedactEncryptedConflictValues,
    WithoutEchoedOpaqueValues,
} from './concurrency/fieldConflictDetector.js';
export {
    ComputeRLSCachePosture,
    GetMemoizedEffectiveReadClause,
} from './rlsCachePosture.js';
export type {
    RLSCachePostureKind,
    RLSCachePostureResult,
    ComputeRLSCachePostureInput,
} from './rlsCachePosture.js';
export {
    RLSViewGraph,
    BuildRLSViewGraph,
    ContainsSessionOrVolatileFunction,
    MatchPostgreSQLHierarchyFunction,
    NormalizeCatalogObjectKey,
    ToSnakeCaseIdentifier,
} from './rlsViewGraph.js';
export type {
    RLSViewGraphEdgeRow,
    RLSViewGraphPolicyRow,
    RLSViewGraphAnnotationRow,
    RLSViewGraphRawData,
    RLSViewGraphResolution,
    RLSViewGraphDiagnostics,
} from './rlsViewGraph.js';
export type {
    ConflictDiagnosticEntry,
    FieldConcurrencyCheckResult,
} from './concurrency/fieldConflictDetector.js';
export {
    ReadLimits,
    ReadLimitError,
    RunWithReadLimitsBudget,
    GetOrCreateReadLimits,
    GetEnforcedReadLimits,
    GetInternalQueryFailureMessage,
} from './ReadLimits.js';
