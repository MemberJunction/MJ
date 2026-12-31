export { GenericDatabaseProvider, DoomedTransactionError, ExecuteSQLBatchOptions } from './GenericDatabaseProvider.js';
export { NodeAsyncServerOperationScopeTracker } from './NodeAsyncServerOperationScopeTracker.js';
// Side-effect import: registers DatabaseWellKnownUserSource with the class factory so any
// process holding a database provider can resolve MJ's built-in accounts.
export { DatabaseWellKnownUserSource } from './DatabaseWellKnownUserSource.js';
export { SystemUserID } from './systemUser.js';
export type {
    SaveCoercedValue,
    SaveCallBinding,
    SaveSQLFragment,
    RecordChangePayload,
} from './saveTypes.js';
export {
    CRUDSprocType,
    shouldIncludeFieldInParams,
    needsClearCompanionBroadRule,
    projectedParamCount,
    useJsonArgShape,
} from './crudSprocFieldRules.js';
export { resolveDbPlatformFromEnv } from './dbPlatformEnv.js';
export { UserCache } from './UserCache.js';
export {
    GetServerPrincipal,
    ResolveServerPrincipalFrom,
    LowestActiveById,
    NormalizePrincipalValue,
} from './serverPrincipal.js';
export type { ServerPrincipalCandidate, ServerPrincipalReason, ServerPrincipalResolution } from './serverPrincipal.js';
export { ClientClauseScreen, IsClientClauseScreeningProvider } from './clientClauseScreen.js';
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
export { SqlLoggingOptions, SqlLoggingSession } from './types.js';
export { SqlLoggingSessionImpl } from './SqlLogger.js';
export { QueryCompositionEngine, CompositionCTEInfo, CompositionResult } from './queryCompositionEngine.js';
export { QueryPagingEngine, PagingWrappedSQL } from './queryPagingEngine.js';
export type { RowCapOutcome, RowCapMethod, RowCapResult } from './queryPagingEngine.js';
export { RenderPipeline, RenderContext, RenderResult, RenderTrace, CompositionDiagnostic } from './renderPipeline.js';
export { SymbolTable } from './symbolTable.js';
// Re-export from @memberjunction/sql-parser for backward compatibility
export { AnalyzeTopLevelOrderBy, HasTopLevelOrderBy, ExtractOrderBy, ParseToIR, RenderIR } from '@memberjunction/sql-parser';
export type { OrderByAnalysis, QueryIR, CTENode, Fragment, SQLFragment, TemplateExprFragment, BlockFragment, CommentFragment, CompositionRefFragment, CTEOrigin } from '@memberjunction/sql-parser';
export {
    ReadLimits,
    ReadLimitError,
    RunWithReadLimitsBudget,
    GetOrCreateReadLimits,
    GetEnforcedReadLimits,
    GetInternalQueryFailureMessage,
} from './ReadLimits.js';
