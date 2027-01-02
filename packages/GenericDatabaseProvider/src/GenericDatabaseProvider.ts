/**
 * @fileoverview Generic Database Provider for MemberJunction
 *
 * This module provides an intermediate abstract base class between DatabaseProviderBase (MJCore)
 * and platform-specific providers (SQLServerDataProvider, PostgreSQLDataProvider).
 *
 * It contains shared logic that requires heavy dependencies (ActionEngine, AIEngine,
 * EncryptionEngine, MJCoreEntities) which cannot live in MJCore's lightweight base class.
 *
 * Inheritance chain:
 *   DatabaseProviderBase (MJCore — no heavy deps)
 *     └── GenericDatabaseProvider (this package — has ActionEngine, AIEngine, EncryptionEngine)
 *         ├── SQLServerDataProvider (adds datetime handling, SQL logging, mssql-specific)
 *         └── PostgreSQLDataProvider (adds pg-specific connection management)
 *
 * @module @memberjunction/generic-database-provider
 */

import {
    BaseEntity,
    BaseEntityResult,
    ConcurrencyCheckMode,
    DatabaseProviderBase,
    EncryptedFieldsIncludingInherited,
    EntityInfo,
    EntityFieldInfo,
    EntityRelationshipInfo,
    EntityFieldTSType,
    ProjectRowsToFields,
    ProjectEntityValueRowsForUser,
    FieldSecurityError,
    ResolvePublicOperationError,
    MarkClientSafeRefusal,
    IsClientSafeRefusal,
    FieldSecuritySQLGate,
    ProviderBase,
    EntitySaveOptions,
    EntityDeleteOptions,
    IsDatestampsOnlyReturnMode,
    EntityPermissionType,
    ExecuteSQLOptions,
    ILocalStorageProvider,
    InMemoryLocalStorageProvider,
    Metadata,
    RunView,
    RunViewParams,
    GetAlwaysHiddenSnapshotFields,
    GetDeniedServerOnlyFields,
    GetServerSecurityPredicates,
    GetServerSecurityPredicateEntries,
    GetServerSecuritySessionScope,
    IsUnscopedAnonymousMagicLinkUser,
    RunViewParameters,
    RunViewParameterScalar,
    RunViewParameterValue,
    IsMaterializedDataSource,
    GetEffectiveAlternateBaseViewName,
    GetPinnedAlternateBaseViewFromViewEntity,
    IsExplicitBaseViewOverride,
    IsValidSQLIdentifier,
    NormalizeAlternateBaseViewName,
    ResolveAlternateBaseView,
    RunViewResult,
    RunViewWithCacheCheckParams,
    RunViewDatabaseStatus,
    RunViewsWithCacheCheckResponse,
    RunViewWithCacheCheckResult,
    RunQueryOrderBy,
    NormalizeRunQueryOrderBy,
    RunQueryParams,
    RunQueryResult,
    RunQueryWithCacheCheckParams,
    RunQueriesWithCacheCheckResponse,
    RunQueryWithCacheCheckResult,
    QueryCacheAuthorization,
    QueryDefinitionSignature,
    RunQueryCacheStatus,
    AggregateResult,
    AggregateValue,
    CompositeKey,
    DatasetItemFilterType,
    DatasetResultType,
    DatasetItemResultType,
    DatasetStatusResultType,
    DatasetStatusEntityUpdateDateType,
    IMetadataProvider,
    ProviderConfigDataBase,
    UserInfo,
    LocalCacheManager,
    CachedRunViewResult,
    FieldSecurityViolation,
    LogError,
    LogErrorEx,
    LogStatus,
    LogStatusEx,
    DiagnosticContext,
    GetDiagnosticContext,
    IsDiagnosticCaptureSuppressed,
    PostCommitTask,
    PostCommitToken,
    PostCommitCoalesceMode,
    StripStopWords,
    DatabasePlatform,
    QueryExecutionSpec,
    RLSEnforcementMode,
    RowFilterParameterBinder,
    RowLevelSecurityFilterInfo,
    SaveContext,
    SaveContextField,
    SaveSQLResult,
    AfterKeyNotSupportedError,
    IsKeysetPaginationOrderableType,
    ExternalDataSourceReadRouter,
    resolveQueryResultEnricher,
    QueryInfo,
    FindQueryContextTokens,
    ContextToken,
    UserViewProperty,
    ViewPropertyValues,
    ValidateUserViewProperties,
    ResolveViewPropertyValues,
    BuildViewPropertyFilter,
    AgentExecutionContext,
    ServerOperationScopeManager,
    NormalizeRunViewParameters,
    CollectListFilterIds,
    CompositeFilter,
    CompositeFilterSQLCompiler,
    IsPostRunViewProtectedEntity,
    RegisterDeclaredQueryRelation,
    GetDeclaredQueryRelations,
    type DeclaredQueryRelation,
    ListFilterError,
    ParseRuntimeCompiledUserViewFilter,
    RequiresRuntimeFilterCompilation,
    type CompositeFilterDescriptor,
    type CompositeFilterSQLCompileOptions,
    type EntityHopSecurityResult,
    type FilterNode,
    GetRecordChangeQueryRowFilter,
    WellKnownUserSource,
    type RLSEnforcementRolloutConfig,
    type RLSStampAttachment,
    type RLSStampScope,
    type RLSStampSQLParts,
    type RLSStatementClassification,
    type RLSTransactionLocalClient,
    ComputeRunQueryRLSScopeKey,
    RLSSessionContext,
    RLSSessionStamp,
    MarkInternalRLSSessionStampSkip,
} from '@memberjunction/core';

import { BytesToBase64, EscapeSQLString, GetGlobalObjectStore, GroupByUUID, IndexByUUID, IsByteArray, IsEncryptedSentinel, IsValidUUID, MJGlobal, NormalizeUUID, ScanSQLForScreening, SQLExpressionValidator, UnwrapPhraseQuotes, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { QueryPagingEngine } from './queryPagingEngine.js';
// QueryParameterProcessor is now called internally by RenderPipeline
import { createHash, type Hash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { ApplyStatementTransforms, SqlLoggingSessionImpl } from './SqlLogger.js';
import { DatabasePoolStats, SqlLoggingOptions, SqlLoggingSession } from './types.js';
import { SQLDialect, GetDialect } from '@memberjunction/sql-dialect';
import { SQLParser, SqlDocument, EditSet, SqlTokens, IsReadOnlyQuery, CheckAggregateExpression, IsBalancedSQLFragment, SplitTopLevelAndTerms, type BalancedFragmentOptions } from '@memberjunction/sql-parser';
import { RewriteRLSClauseForTargetRelation } from './rlsEnforcementDriver.js';
import { DescribeStatementFailure, type DescribedColumn, type DescribeStatementResult } from './describeStatement.js';
import { NamedQueryParameter, TypedBindValue, TypedQueryParameter } from './typedQueryParameter.js';
import { RowFilterBoundParameter, RowFilterParameterCollector } from './rowFilterParameters.js';
import type { TypedQueryParameterValue } from './typedQueryParameter.js';
import { StatementMemo } from './statementMemo.js';
import { FindProjectionStars } from './fieldSecurity/projectionStars.js';
import { UndescribedColumnNames, WithheldColumnNames, WithholdColumns } from './fieldSecurity/queryColumnSecurity.js';
// QueryCompositionEngine is now owned by RenderPipeline
import { RenderPipeline, type RenderResult } from './renderPipeline.js';
import { IsQuerySafetyError, SafetyGate } from './composition/safetyGate.js';
import { CRUDSprocType, UseJsonArgShape } from './crudSprocFieldRules.js';
import { SaveCoercedValue, SaveCallBinding, SaveSQLFragment, SaveReturnContext } from './saveTypes.js';
import {
    AreEntityFieldValuesDifferent,
    ClientOldValueToFieldValue,
    DetectFieldConcurrencyConflicts,
    FindEntityFieldByCodeNameOrName,
    IsFieldOpaqueToClient,
} from './concurrency/fieldConflictDetector.js';
import type { RecordChangePayload } from '@memberjunction/core';

import {
    GetQueryApprovalStateAsync,
    MJEntityAIActionEntity,
    MJEntityPermissionEntity,
    MJQueryCategoryEntity,
    MJQueryEntityExtended,
    RenderedSQLCheckResult,
    MJQueryParameterEntity,
    MJRowLevelSecurityFilterEntity,
    MJUserViewEntityExtended,
    QueryEngine,
    UserCanApproveQueries,
    ViewInfo,
} from '@memberjunction/core-entities';

import { AIEngine, EntityAIActionParams } from '@memberjunction/aiengine';
import { SimpleVectorServiceProvider } from '@memberjunction/ai-vectors-memory';
import { ScoredCandidate } from '@memberjunction/core';
import { QueueManager } from '@memberjunction/queue';
import { BuildEntityActionDispatchKey, EntityActionDispatchGuard, EntityActionEngineServer } from '@memberjunction/actions';
import { ActionResult, BuildEntityChangeContext, DurableEntityActionRegistry } from '@memberjunction/actions-base';
import { TransactionFrameTracker } from './TransactionFrameTracker';
import { TransactionAffinity, type TransactionMembership } from './TransactionAffinity.js';
import { CountOnlyBatchCoalescer, CountOnlyRow, IsCoalescibleCountBatch } from './countOnlyBatch';
import { ClientClauseScreen, type ClientClauseScreeningProvider, type DeclaredRelationReference, type ResolveStatementEntitiesOptions } from './clientClauseScreen.js';
import { GetEnforcedReadLimits, GetOrCreateReadLimits, ReadLimitError, ReadLimits } from './ReadLimits.js';
import { IsSystemUser } from './systemUser.js';
import { UserCache } from './UserCache.js';
import {
    CreateSnapshots,
    FieldsLackingStoredValue,
    FieldsWrittenWithoutStoredValue,
    RecordChangeSnapshots,
    StripHiddenSnapshotFields,
    WidenDeleteSnapshot,
    WidenUpdateSnapshots,
} from './recordChangeSnapshot.js';
import { NodeAsyncServerOperationScopeTracker } from './NodeAsyncServerOperationScopeTracker.js';
import { NodeAsyncRLSIdentityTracker } from './NodeAsyncRLSIdentityTracker.js';
import { NodeAsyncAgentExecutionContextTracker } from './NodeAsyncAgentExecutionContextTracker.js';
import {
    ExecuteWithTransactionLocalRLSStampForProvider,
    PrepareSameBatchRLSStampForProvider,
    type SameBatchRLSStampResult,
    type TransactionLocalRLSExecutionParams,
} from './rlsStampingTemplate.js';
import { AutoParameterizeLiteralUUIDs } from './uuidFilterParameterizer.js';
import {
    BuildRLSViewGraph,
    NormalizeCatalogObjectKey,
    RLSViewGraph,
    type RLSViewGraphDiagnostics,
    type RLSViewGraphRawData,
} from './rlsViewGraph.js';
import { ComputeRLSCachePosture } from './rlsCachePosture.js';
import {
    BuildProtectedRLSBaseTableSet,
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    ComputeRLSEntityRuleHash,
    DEFAULT_RLS_BYPASS_ROLE,
    EvaluateRLSEntityRollout,
    ExtractRLSRuleHashFromSQL,
    IsRLSHelperViewSourceEntity,
    SENSITIVE_RLS_ENTITY_NAMES,
    ValidateRLSRolloutAtStartup,
    type RLSOperationType,
} from './rlsEnforcementDriver.js';

// Install Node AsyncLocalStorage-backed authority scope tracker on server startup so concurrent
// in-flight requests / remote operations maintain isolated ServerOperationScopeFrame stacks.
ServerOperationScopeManager.Instance.SetTracker(new NodeAsyncServerOperationScopeTracker());
// Install Node AsyncLocalStorage-backed request identity tracker for per-statement native RLS stamping.
RLSSessionContext.Instance.SetTracker(new NodeAsyncRLSIdentityTracker());
// Install Node AsyncLocalStorage-backed ambient agent execution tracker for entity-layer security guards.
AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());
import { EncryptionEngine, IsEncryptionKeyUnavailable, ReportEncryptionKeyUnavailable } from '@memberjunction/encryption';
import { GeoCodeSyncService, GeocodeResult } from '@memberjunction/geo-core';

/** Options for {@link GenericDatabaseProvider.IntrospectLiveRLSEnforcementState}. */
export interface RLSLiveIntrospectionOptions {
    /** When true, also loads existing index key-column signatures (`schema.table:col1,col2`). */
    readonly IncludeIndexSignatures?: boolean;
    /**
     * Optional schema names hosting enforced RLS entities so SQL Server catalog introspection
     * can verify `VIEW DEFINITION` visibility on custom schemas beyond the core schema.
     */
    readonly TargetSchemas?: ReadonlyArray<string>;
}

/** Minimal SQL query runner callback used by static provider RLS catalog introspection helpers. */
export type RLSIntrospectionQueryRunner = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string
) => Promise<T[]>;

/**
 * Live database RLS catalog & login-exemption state returned by platform-specific providers
 * to {@link GenericDatabaseProvider.VerifyRLSEnforcementRuntimeHealth}, CodeGen reconciliation,
 * and CLI preflight guards (single canonical introspection contract per dialect).
 */
export interface RLSLiveEnforcementState {
    readonly LoginName: string;
    readonly LoginExempt: boolean;
    readonly ActivePolicyCount: number;
    readonly PolicyHashes: Map<string, string | null>;
    readonly ViewHashes: Map<string, string | null>;
    readonly ExistingIndexSignatures: Set<string>;
    /**
     * Map of lowercased `schema.basetable` -> live database integrity violations detected beyond
     * comment/hash presence (e.g. PostgreSQL `relrowsecurity = false`, `relforcerowsecurity = false`,
     * modified `pg_policy` expression digest, missing command policy, or dependent views missing
     * `security_invoker = true` / `security_barrier = true`).
     */
    readonly IntegrityViolationsByTable?: Map<string, string[]>;
    /** Dialect-specific remediation instruction for granting RLS bypass to `LoginName`. */
    readonly GrantBypassHint?: string;
    /** Set when the database login lacks metadata visibility (e.g. SQL Server VIEW DEFINITION) to inspect policy catalogs. */
    readonly CatalogWarning?: string;
    /** Lowercased schema names where the connected login lacks catalog visibility (`VIEW DEFINITION`). */
    readonly UnreadableSchemas?: ReadonlyArray<string>;
    /**
     * True when the database connection holds elevated DDL / ownership privileges outside
     * `mj_rls_bypass` (e.g., SQL Server `IS_MEMBER('db_owner') = 1` or `IS_SRVROLEMEMBER('sysadmin') = 1`,
     * or PostgreSQL `SUPERUSER`), which implicitly bypasses or can disable native RLS policies.
     * Kept distinct from `LoginExempt` so CLI `mj_rls_bypass` checks are never fooled.
     */
    readonly HasElevatedDDLPrivilege?: boolean;
    /** Human-readable explanation of which elevated DDL/owner role triggered {@link HasElevatedDDLPrivilege}. */
    readonly ElevatedDDLPrivilegeReason?: string;
}

/**
 * Formats an actionable operator error when a CLI/CodeGen database login is not exempt from
 * database-level Row-Level Security using the dialect-specific {@link RLSLiveEnforcementState.GrantBypassHint}.
 */
export function FormatRLSLoginExemptionError(
    state: Pick<RLSLiveEnforcementState, 'LoginName' | 'ActivePolicyCount' | 'GrantBypassHint'>,
    _platform: 'sqlserver' | 'postgresql',
    bypassRoleName: string = DEFAULT_RLS_BYPASS_ROLE,
    reason: 'active-policies' | 'enabling-policies' = 'active-policies'
): string {
    const scopePhrase =
        reason === 'enabling-policies'
            ? 'before enabling Row-Level Security policies (creating policies with a non-exempt login would immediately block future migrate, sync push, and codegen runs)'
            : `while ${state.ActivePolicyCount} MJ RLS polic(ies) are active`;
    const hint = state.GrantBypassHint ?? `Grant role '${bypassRoleName}' to '${state.LoginName}'.`;
    const recovery =
        reason === 'active-policies'
            ? ` Alternatively, drop RLS policies first with \`mj rls reconcile --mode off\`.`
            : '';
    return `Database login '${state.LoginName}' is NOT exempt from Row-Level Security ${scopePhrase}. ${hint}${recovery}`;
}

/**
 * Structured live-database RLS enforcement health report produced at MJAPI startup and on demand
 * by {@link GenericDatabaseProvider.VerifyRLSEnforcementRuntimeHealth} (W1, W2, W5).
 */
export interface RLSEnforcementHealthReport {
    readonly Status: 'healthy' | 'degraded' | 'misconfigured';
    readonly Mode: RLSEnforcementMode;
    readonly ActivePolicyCount: number;
    readonly MissingEntities: readonly string[];
    readonly UnexpectedPolicyTables: readonly string[];
    readonly DriftedEntities: readonly string[];
    readonly LoginName: string;
    readonly LoginExempt: boolean;
    readonly UnstampedProbeRan: boolean;
    readonly UnstampedProbePassed: boolean;
    /** Explicit probe outcome: `'inconclusive'` when all checked enforced tables are empty (0 rows). */
    readonly UnstampedProbeStatus: 'passed' | 'failed' | 'inconclusive' | 'skipped';
    readonly Errors: readonly string[];
    readonly Warnings: readonly string[];
    readonly FixHint?: string;
    readonly HasElevatedDDLPrivilege?: boolean;
    readonly ElevatedDDLPrivilegeReason?: string;
    readonly CatalogWarning?: string;
}

/**
 * Configuration inputs evaluated at MJAPI startup against {@link RLSEnforcementHealthReport}.
 */
export interface RLSStartupPolicyCheckConfig {
    readonly Mode: RLSEnforcementMode;
    readonly EnableRLSSessionStamping: boolean;
    /**
     * The configured `rlsEnforcement.strictStartupCheck`. Omitted means "not configured": strict
     * when session stamping is on, and lenient otherwise except for an unreadable catalog with
     * stamping off (see {@link AssertRLSEnforcementStartupHealth}).
     */
    readonly StrictStartupCheck?: boolean;
    readonly BypassRoleName: string;
}

/**
 * Evaluates live database RLS health at server startup and enforces fail-closed invariants:
 *
 * 1. **Policies present while stamping is off (ALWAYS FATAL regardless of `StrictStartupCheck`):**
 *    Refuses startup whenever live MJ RLS policies exist (`ActivePolicyCount > 0` or
 *    `UnexpectedPolicyTables.length > 0`) while `EnableRLSSessionStamping === false`,
 *    because ordinary queries would silently return 0 rows across all protected tables.
 * 2. **Elevated DDL / database ownership on the service login (`db_owner`, `dbo`, `sysadmin`, `SUPERUSER`):**
 *    When RLS is active (`Mode !== 'off'` or `EnableRLSSessionStamping === true`), refuses startup when
 *    `StrictStartupCheck === true` and logs a loud error warning when `StrictStartupCheck === false`
 *    (explicit dev opt-out).
 * 3. **Unreadable policy catalog (`report.CatalogWarning`):** refuses startup under strict checks.
 *    With stamping off it also refuses when `StrictStartupCheck` is omitted: the login cannot see
 *    whether policies exist, so invariant 1 cannot be proven. Only an explicit `false` downgrades
 *    that case to a warning.
 * 4. **General RLS misconfiguration under strict startup:**
 *    Refuses startup when `report.Status === 'misconfigured'` under strict checks.
 *
 * When `StrictStartupCheck` is omitted, strict checks apply whenever session stamping is on.
 */
export function AssertRLSEnforcementStartupHealth(
    report: RLSEnforcementHealthReport,
    config: RLSStartupPolicyCheckConfig,
    logError: (message: string) => void = LogError
): void {
    const stampingOff = !config.EnableRLSSessionStamping;
    const strict = config.StrictStartupCheck ?? config.EnableRLSSessionStamping;
    const activeCount = Math.max(report.ActivePolicyCount, report.UnexpectedPolicyTables.length);
    if (stampingOff && activeCount > 0) {
        const tableDetail =
            report.UnexpectedPolicyTables.length > 0 ? ` (${report.UnexpectedPolicyTables.join(', ')})` : '';
        throw new Error(
            `MJAPI startup refused (FATAL regardless of strictStartupCheck): database currently has ` +
                `${activeCount} active MJ RLS polic(ies)${tableDetail} while rlsEnforcement.mode='${config.Mode}' ` +
                `has session identity stamping disabled. Ordinary MJAPI queries would silently return 0 rows. ` +
                `Fix: run \`mj rls reconcile --mode off\` (with a '${config.BypassRoleName}' login) to drop database RLS policies, ` +
                `OR enable \`rlsEnforcement: { mode: 'sensitive' }\` in mj.config.cjs and restart MJAPI.`
        );
    }

    const rlsActive = config.EnableRLSSessionStamping || config.Mode !== 'off';
    if (rlsActive && report.HasElevatedDDLPrivilege) {
        const reason = report.ElevatedDDLPrivilegeReason ?? 'elevated database ownership / DDL privilege (db_owner / sysadmin / SUPERUSER)';
        const msg =
            `MJAPI database login '${report.LoginName}' holds ${reason} while Native RLS is active ` +
            `(rlsEnforcement.mode='${config.Mode}'). On SQL Server / PostgreSQL this implicitly bypasses ` +
            `or can disable security policies. Configure MJAPI to connect with a dedicated non-exempt, ` +
            `non-owner service login (never db_owner, sysadmin, or SUPERUSER), or set ` +
            `\`rlsEnforcement.strictStartupCheck: false\` explicitly in dev-only environments.`;
        if (strict) {
            throw new Error(`MJAPI startup refused: ${msg}`);
        }
        logError(`[RLS Startup Check CRITICAL WARNING] ${msg}`);
    }

    if (report.CatalogWarning) {
        assertReadableRLSCatalog(report, config, strict, logError);
    }

    if (report.Status === 'misconfigured' && strict) {
        throw new Error(
            `MJAPI startup refused due to RLS enforcement misconfiguration: ${report.Errors.join(' | ')}` +
                (report.FixHint ? ` Fix: ${report.FixHint}` : '')
        );
    }
}

/**
 * Handles a policy catalog the login cannot read. With stamping off, an unreadable catalog
 * reports zero policies whether or not any exist, so it refuses unless the operator explicitly
 * set `strictStartupCheck: false`.
 */
function assertReadableRLSCatalog(
    report: RLSEnforcementHealthReport,
    config: RLSStartupPolicyCheckConfig,
    strict: boolean,
    logError: (message: string) => void
): void {
    const fix = report.FixHint ? ` Fix: ${report.FixHint}` : '';
    if (strict) {
        throw new Error(`MJAPI startup refused: RLS catalog inspection cannot verify database security policies: ${report.CatalogWarning}${fix}`);
    }
    const blindWithStampingOff = !config.EnableRLSSessionStamping && config.StrictStartupCheck !== false;
    if (blindWithStampingOff) {
        throw new Error(
            `MJAPI startup refused: session identity stamping is off (rlsEnforcement.mode='${config.Mode}') and the login ` +
                `cannot read the policy catalog, so MJAPI cannot confirm that no MJ RLS policies are active. ` +
                `If any are, ordinary queries would silently return 0 rows. ${report.CatalogWarning}${fix} ` +
                `If you are sure the database has no MJ RLS policies, set \`rlsEnforcement.strictStartupCheck: false\` explicitly.`
        );
    }
    logError(`[RLS Startup Check CRITICAL WARNING] RLS catalog inspection is incomplete: ${report.CatalogWarning}`);
}

/**
 * Configuration options for batch SQL execution.
 * Shared between GenericDatabaseProvider and platform-specific providers.
 */
export interface ExecuteSQLBatchOptions {
    /** Optional description for this batch operation */
    description?: string;
    /** If true, this batch will not be logged to any logging session */
    ignoreLogging?: boolean;
    /** Whether this batch contains data mutation operations */
    isMutation?: boolean;
    /** Run on the pool even while an ambient transaction is open — see ExecuteSQLOptions.ignoreAmbientTransaction (#4514). */
    ignoreAmbientTransaction?: boolean;
}

/**
 * Execution options for SQL a caller supplied rather than a saved query (ad-hoc SQL, transient test
 * queries): run it read-only and roll back, so it can neither write nor leave session state behind.
 */
const CALLER_SQL_OPTIONS: ExecuteSQLOptions = { readOnlyTransaction: true, description: 'caller-supplied query' };

/** A {@link GenericDatabaseProvider.RunAfterCommit} task waiting for the outermost commit. */
interface PostCommitEntry {
    Task: PostCommitTask;
    Description: string;
    /** Transaction frame that owns the entry (1 = outermost). */
    Depth: number;
    /** Optional coalescing key deduplicated at outermost commit. */
    CoalesceKey?: string;
    /** Deduplication policy when multiple entries share `CoalesceKey`. */
    CoalesceMode?: PostCommitCoalesceMode;
}

/** How one dataset item reads for the caller, or why it is refused. */
interface DatasetItemScope {
    /** The item's stored WhereClause AND'd with the caller's ItemFilter; '' when neither applies. */
    Filter: string;
    /** The context user's effective read row filter for the item's entity; '' when none applies. */
    RowFilter: string;
    /** Why the item is refused, or null when it may run. */
    Refusal: string | null;
}

/** The parameters of one materialized read, and how a value joins them. */
interface MaterializedBinder {
    readonly Parameters: unknown[];
    /** Whether values bind as {@link TypedQueryParameter}s of their column's type. */
    readonly Typed: boolean;
    /** Adds `value`, compared with snapshot column `column`; its placeholder, or null when it cannot bind (→ live). */
    Bind(column: string, value: unknown): string | null;
}

/** The keys a server-side query-result cache stores and reads one run's result under. */
interface QueryResultCacheSlot {
    /** The slot of the run's full result. */
    readonly Key: string;
    /** The slot of one page of it. */
    PageKey(params: RunQueryParams): string;
}

/**
 * The values a field-level concurrency check compares, keyed by field name: what the caller
 * believes the database holds for each changed field, and what the save writes.
 */
interface ConcurrencyCheckValues {
    baselineValues: Record<string, unknown>;
    newValues: Record<string, unknown>;
}

/** The output columns a run must drop for its caller, and the description they were chosen from. */
interface QueryColumnFilter {
    /** The description's key ({@link StatementMemo.KeyOf}). */
    readonly Key: string;
    readonly Columns: readonly DescribedColumn[];
    readonly Withheld: ReadonlySet<string>;
}

/**
 * GenericDatabaseProvider is an intermediate abstract class that implements shared
 * entity action, AI action, encryption, and view WHERE clause rendering logic.
 *
 * Platform-specific providers should extend this class instead of DatabaseProviderBase
 * to inherit these shared behaviors.
 */
/**
 * Thrown when a nested savepoint fails because the ambient physical transaction
 * was already rolled back or aborted by the server (mssql ENOTBEGUN/EABORT, pg 25P01/25P02).
 * Opening a second physical TX would commit inner work after the outer writes
 * were gone. Callers must fail the outer unit — `Save()` returns false.
 */
export class DoomedTransactionError extends Error {
    public readonly code = 'DOOMED_TRANSACTION';
    constructor(
        message = 'Ambient transaction was rolled back by the server; outer work is lost',
        options?: { cause?: unknown },
    ) {
        super(message);
        this.name = 'DoomedTransactionError';
        if (options?.cause !== undefined) {
            (this as Error & { cause?: unknown }).cause = options.cause;
        }
    }
}

/**
 * Summary of a bound SQL parameter (name, runtime type, byte length, and value only when safe).
 * Mutation parameters omit values by default so customer field writes are not captured.
 */
export interface SqlParameterSummary {
    name: string;
    type: string;
    byteLength?: number;
    value?: string | number | boolean | null;
}

/**
 * Structured observation emitted for each executed SQL statement or batch.
 */
export interface SqlObservation {
    ts: number;
    durationMs: number;
    sql: string;
    description?: string;
    isMutation: boolean;
    rowCount?: number;
    parameterSummaries?: SqlParameterSummary[];
    parameterTypes?: Array<{ name: string; sqlType: string; byteLength: number }>;
    error?: { name: string; message: string; code?: string };
    errorMessage?: string;
    diagnosticContext?: DiagnosticContext;
    sessionId?: string;
    traceId?: string;
    spanId?: string;
    ignoreLogging?: boolean;
}

/**
 * Observer callback for SQL statement executions across SQL Server and PostgreSQL providers.
 */
export interface ISqlObserver {
    onSqlExecuted(observation: SqlObservation): void;
}

/**
 * Builds a safe parameter summary list for SQL error messages and diagnostic observations.
 * When `includeReadValues` is false (e.g., mutations or error strings), only parameter names,
 * types, and byte lengths are included — never raw parameter values.
 */
export function SummarizeSqlParameters(
    parameters: unknown,
    includeReadValues: boolean = false
): SqlParameterSummary[] {
    if (!parameters) {
        return [];
    }
    const summaries: SqlParameterSummary[] = [];
    const describeValue = (name: string, rawVal: unknown): SqlParameterSummary => {
        const unwrapped =
            rawVal != null && typeof rawVal === 'object' && 'value' in (rawVal as Record<string, unknown>)
                ? (rawVal as { value: unknown }).value
                : rawVal;
        if (unwrapped === null || unwrapped === undefined) {
            return { name, type: unwrapped === null ? 'null' : 'undefined', byteLength: 0, value: includeReadValues ? null : undefined };
        }
        if (Buffer.isBuffer(unwrapped) || unwrapped instanceof Uint8Array) {
            return { name, type: 'binary', byteLength: unwrapped.byteLength };
        }
        if (unwrapped instanceof Date) {
            const iso = unwrapped.toISOString();
            return {
                name,
                type: 'Date',
                byteLength: iso.length,
                value: includeReadValues ? iso : undefined,
            };
        }
        const t = typeof unwrapped;
        if (t === 'string') {
            const s = unwrapped as string;
            const byteLen = Buffer.byteLength(s, 'utf8');
            return {
                name,
                type: 'string',
                byteLength: byteLen,
                value: includeReadValues ? (s.length > 256 ? `${s.slice(0, 256)}…` : s) : undefined,
            };
        }
        if (t === 'number' || t === 'boolean') {
            return {
                name,
                type: t,
                byteLength: String(unwrapped).length,
                value: includeReadValues ? (unwrapped as number | boolean) : undefined,
            };
        }
        return { name, type: t };
    };

    if (Array.isArray(parameters)) {
        for (let i = 0; i < parameters.length; i++) {
            const item = parameters[i];
            if (item != null && typeof item === 'object' && 'name' in (item as Record<string, unknown>)) {
                const named = item as { name: string; value?: unknown };
                summaries.push(describeValue(String(named.name), named.value));
            } else {
                summaries.push(describeValue(`@p${i}`, item));
            }
        }
    } else if (typeof parameters === 'object') {
        for (const [k, v] of Object.entries(parameters as Record<string, unknown>)) {
            summaries.push(describeValue(k, v));
        }
    }
    return summaries;
}

/**
 * Formats parameter summaries into a compact `name:type(bytes)` string for safe error messages.
 */
export function FormatSqlParameterTypesForError(parameters: unknown): string {
    const summaries = SummarizeSqlParameters(parameters, false);
    if (summaries.length === 0) {
        return 'none';
    }
    return summaries
        .map(s => `${s.name}:${s.type}${s.byteLength !== undefined ? `(${s.byteLength}B)` : ''}`)
        .join(', ');
}

/**
 * Formats the error message thrown when a caller-supplied `ExtraFilter` or `OrderBy`
 * fails {@link DatabaseProviderBase.ValidateUserProvidedSQLClause}.
 */
export function FormatInvalidSQLClauseError(clauseType: 'ExtraFilter' | 'OrderBy', clause: string): string {
    return clauseType === 'ExtraFilter'
        ? `Invalid Extra Filter: ${clause}, contains one more for forbidden keywords`
        : `Invalid Order By clause: ${clause}, contains one more for forbidden keywords`;
}

/** The run-time checks of a saved query for one user, and why the draft screen or relation gate refused it, if it did. */
type QueryRunCheckResult = RenderedSQLCheckResult & {
    /** Why {@link GenericDatabaseProvider.draftScreenRefusal} refused a draft. For the operator log; never shown to the user. */
    draftScreenRefusal?: string;
    /** Why the unrecognized-relation gate (Finding 470) refused a query. For the operator log; never shown to the user. */
    unrecognizedRelationRefusal?: string;
};

export abstract class GenericDatabaseProvider extends DatabaseProviderBase implements ClientClauseScreeningProvider {
    private static readonly _sqlObserversGlobalKey = '___MJ_SQL_OBSERVERS___';
    private static readonly _fallbackSqlObservers = new Set<ISqlObserver>();

    private static get _sqlObservers(): Set<ISqlObserver> {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (!g) {
            return GenericDatabaseProvider._fallbackSqlObservers;
        }
        let set = g[GenericDatabaseProvider._sqlObserversGlobalKey] as Set<ISqlObserver> | undefined;
        if (!set) {
            set = new Set<ISqlObserver>();
            g[GenericDatabaseProvider._sqlObserversGlobalKey] = set;
        }
        return set;
    }

    /**
     * Registers a global SQL observer that receives timing and metadata for all SQL executions
     * across provider instances (including per-request providers and pool shims).
     * Returns an unsubscribe function.
     */
    public static RegisterSqlObserver(observer: ISqlObserver | ((observation: SqlObservation) => void)): () => void {
        const normalized: ISqlObserver =
            typeof observer === 'function' ? { onSqlExecuted: observer } : observer;
        GenericDatabaseProvider._sqlObservers.add(normalized);
        return () => {
            GenericDatabaseProvider._sqlObservers.delete(normalized);
        };
    }

    /**
     * Returns the live connection pool counts, or `null` when this provider has no pool to measure.
     * Providers that own a pool override this.
     */
    public GetPoolStats(): DatabasePoolStats | null {
        return null;
    }

    /**
     * Instance convenience alias for {@link GenericDatabaseProvider.RegisterSqlObserver}.
     */
    public RegisterSqlObserver(observer: ISqlObserver | ((observation: SqlObservation) => void)): () => void {
        return GenericDatabaseProvider.RegisterSqlObserver(observer);
    }

    /**
     * Returns true when at least one SQL observer is registered and capture is not suppressed.
     */
    public static HasSqlObservers(): boolean {
        return GenericDatabaseProvider._sqlObservers.size > 0 && !IsDiagnosticCaptureSuppressed();
    }

    /**
     * Dispatches a SQL execution observation to all registered observers unless `ignoreLogging`
     * or `WithoutDiagnosticCapture` is active. Automatically enriches with ambient `DiagnosticContext`.
     */
    public static NotifySqlObservers(observation: SqlObservation): void {
        if (
            observation.ignoreLogging ||
            GenericDatabaseProvider._sqlObservers.size === 0 ||
            IsDiagnosticCaptureSuppressed()
        ) {
            return;
        }
        const ctx = observation.diagnosticContext ?? GetDiagnosticContext();
        const parameterTypes =
            observation.parameterTypes ??
            (observation.parameterSummaries
                ? observation.parameterSummaries.map((s) => ({
                      name: s.name,
                      sqlType: s.type,
                      byteLength: s.byteLength ?? 0,
                  }))
                : []);
        const enriched: SqlObservation = {
            ...observation,
            diagnosticContext: ctx,
            errorMessage: observation.errorMessage ?? observation.error?.message,
            parameterTypes,
            ...(ctx
                ? {
                      sessionId: observation.sessionId ?? ctx.sessionId ?? ctx.SessionID,
                      traceId: observation.traceId ?? ctx.traceId ?? ctx.TraceID,
                      spanId: observation.spanId ?? ctx.spanId ?? ctx.SpanID,
                  }
                : {}),
        };
        for (const observer of GenericDatabaseProvider._sqlObservers) {
            try {
                observer.onSqlExecuted(enriched);
            } catch {
                // Observer errors must never affect SQL execution
            }
        }
    }
    // Composition engine is now owned by RenderPipeline

    /**************************************************************************/
    // Local Storage Provider — Server-Side Cache Backend
    /**************************************************************************/

    /**
     * The local storage provider backing server-side caching for metadata,
     * RunView results, RunQuery results, and datasets.
     *
     * Defaults to {@link InMemoryLocalStorageProvider} (data lost on restart, not shared
     * across instances). To enable persistent, shared caching, replace with a
     * {@link https://www.npmjs.com/package/@memberjunction/redis-provider | RedisLocalStorageProvider}
     * or any other {@link ILocalStorageProvider} implementation.
     *
     * Subclasses can override this property to supply a custom provider, or call
     * {@link SetLocalStorageProvider} to swap the provider at runtime (e.g., after
     * reading configuration).
     *
     * @see {@link ILocalStorageProvider} for the interface contract
     * @see {@link InMemoryLocalStorageProvider} for the default in-memory implementation
     */
    private _localStorageProvider: ILocalStorageProvider | undefined;

    /**
     * Returns the active local storage provider, lazily creating an
     * {@link InMemoryLocalStorageProvider} if none has been set.
     *
     * This fulfills the abstract `LocalStorageProvider` requirement from
     * {@link ProviderBase} and is shared by all database providers
     * (SQL Server, PostgreSQL, and any future platforms).
     */
    get LocalStorageProvider(): ILocalStorageProvider {
        if (!this._localStorageProvider) {
            this._localStorageProvider = this.ConfigData?.LocalStorageProvider ?? new InMemoryLocalStorageProvider();
        }
        return this._localStorageProvider;
    }

    /**
     * Replaces the active local storage provider at runtime.
     *
     * Use this to swap from the default in-memory provider to a Redis-backed
     * provider (or any other {@link ILocalStorageProvider}) after reading
     * application configuration.
     *
     * @param provider - The new storage provider to use for all caching operations.
     *
     * @example
     * ```typescript
     * import { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
     *
     * // During server startup, after config is loaded:
     * const redis = new RedisLocalStorageProvider({
     *     url: process.env.REDIS_URL,
     *     defaultTTLSeconds: 300
     * });
     * (Metadata.Provider as GenericDatabaseProvider).SetLocalStorageProvider(redis);
     * ```
     */
    public SetLocalStorageProvider(provider: ILocalStorageProvider): void {
        this._localStorageProvider = provider;
    }

    /**
     * Server-side concurrency check mode for entity UPDATEs (`'off' | 'log' | 'enforce'`).
     * Defaults to `'off'` so direct server-side background saves pay zero extra lock-read or
     * transaction round-trips unless opted in via provider configuration or per-save
     * `EntitySaveOptions.ConcurrencyCheck` (GraphQL mutations with `OldValues___` always pass `'enforce'`).
     */
    public ConcurrencyCheck: ConcurrencyCheckMode = 'off';

    /**
     * Controls whether entity UPDATEs against CodeGen-generated routines (`spUpdateGenerated === true`)
     * bind only dirty columns instead of every loaded column. Defaults to `true`. Set to `false`
     * (or configure `databaseSettings.deltaUpdates: false`) as an operational kill-switch to restore
     * legacy full-row parameter binding across all saves.
     */
    public DeltaUpdates: boolean = true;

    /**
     * Enables per-statement database session identity stamping (`sp_set_session_context` on SQL Server,
     * `set_config(..., true)` on PostgreSQL) under MJ's shared service login.
     *
     * Defaults to `false` — new native RLS behaviour ships switched off until explicitly opted in.
     * When `false`, database execution incurs zero extra statements or parameter bindings.
     */
    public EnableRLSSessionStamping: boolean = false;

    /**
     * When `true` alongside {@link EnableRLSSessionStamping}, logs the caller label for any SQL
     * statement that reaches execution with neither an explicit `contextUser` nor an ambient
     * AsyncLocalStorage request user (causing an unstamped fail-closed stamp).
     */
    public LogUnstampedRLSStatements: boolean = false;

    /**
     * Optional observer invoked whenever a SQL statement resolves an unstamped fail-closed
     * {@link RLSSessionStamp} while {@link EnableRLSSessionStamping} is enabled. Useful for
     * tests and telemetry that assert zero missed caller paths.
     */
    public OnUnstampedRLSStatement?: (callerLabel: string) => void;

    /**
     * Database-level RLS rollout configuration. Raw unconfigured provider instances start at
     * `{ Mode: 'off' }` (matching `EnableRLSSessionStamping = false`) until
     * {@link ConfigureRLSEnforcementRollout} is called (which defaults to `Mode: 'sensitive'`).
     * When entities are enabled here, caller-SQL screens refuse direct reads of their underlying
     * base tables (B2) and startup validation warns if any enabled entity has `'Application'`-layer
     * filters (S5).
     */
    public RLSEnforcementRolloutConfig: RLSEnforcementRolloutConfig = { Mode: 'off' };

    private static readonly protectedQueryAuditStoreKey = 'MJ_GenericDatabaseProvider_ProtectedQueryAuditByScope';
    private static fallbackProtectedQueryAuditByScope: Map<string, string> | null = null;

    private lastValidatedRLSSignature: string | null = null;
    private lastProtectedQueryAuditSignature: string | null = null;

    private static getProtectedQueryAuditCache(): Map<string, string> {
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g) {
            if (!g[GenericDatabaseProvider.protectedQueryAuditStoreKey]) {
                g[GenericDatabaseProvider.protectedQueryAuditStoreKey] = new Map<string, string>();
            }
            return g[GenericDatabaseProvider.protectedQueryAuditStoreKey] as Map<string, string>;
        }
        GenericDatabaseProvider.fallbackProtectedQueryAuditByScope ??= new Map<string, string>();
        return GenericDatabaseProvider.fallbackProtectedQueryAuditByScope;
    }

    private getProtectedQueryAuditScopeKey(): string {
        let connKey = '';
        try {
            connKey = this.InstanceConnectionString ?? '';
        } catch {
            // SQLServerDataProvider.InstanceConnectionString reads this._pool.config without a null guard on _pool
            connKey = '';
        }
        return `${this.PlatformKey}|${connKey}`;
    }

    /**
     * Copies process-wide native RLS session-stamping configuration from `source` onto this
     * provider (used by per-request, read-only, and independent provider factories so they
     * share identical stamping settings over a shared pool).
     */
    public CopyRLSSessionStampingConfigFrom(source: GenericDatabaseProvider): void {
        const configChanged = this.EnableRLSSessionStamping !== source.EnableRLSSessionStamping ||
            this.rlsRolloutConfigSignature(this.RLSEnforcementRolloutConfig) !==
            this.rlsRolloutConfigSignature(source.RLSEnforcementRolloutConfig);
        this.EnableRLSSessionStamping = source.EnableRLSSessionStamping;
        this.LogUnstampedRLSStatements = source.LogUnstampedRLSStatements;
        this.OnUnstampedRLSStatement = source.OnUnstampedRLSStatement;
        this.RLSEnforcementRolloutConfig = source.RLSEnforcementRolloutConfig;
        if (configChanged) this.clearPoolVerification();
        if (this.verificationPool === source.verificationPool) {
            // Share the live-catalog view graph state (loaded graph, single-flight load promise, and
            // failure backoff timestamp) by reference across providers on the same physical pool so
            // concurrent per-request providers reuse one catalog load even before health verification.
            this._rlsViewGraphState = source._rlsViewGraphState;
        }
        this.lastValidatedRLSSignature = configChanged ? null : source.lastValidatedRLSSignature;
    }

    private verificationPool?: object;

    /** Replacing a physical connection pool invalidates even an otherwise identical rollout. */
    protected BindVerificationPool(pool: object): void {
        if (pool !== this.verificationPool) {
            this.clearPoolVerification();
            this.verificationPool = pool;
        }
    }

    public UsesVerificationPool(pool: object): boolean {
        return this.verificationPool === pool;
    }

    private clearPoolVerification(): void {
        this._lastRLSEnforcementHealthReport = null;
        this._verifiedNativeReadEntities = new Set<string>();
        this._verifiedNativeReadEntitiesRef = null;
        this._verifiedViewReadEntities = new Set<string>();
        this._verifiedViewReadEntitiesRef = null;
        this._verifiedNativeOpsByEntity = new Map<string, ReadonlySet<RLSOperationType>>();
        this._verifiedNativeOpsByEntityRef = null;
        this._verifiedRLSCatalogStamp = null;
        this._rlsViewGraphState = { graph: null, loadPromise: null, lastFailureAtMs: 0, generation: 0, loggedIncompleteVisibility: false };
        this._rlsDriftEntities = new Map<string, string>();
    }

    /** Evidence is valid only for the same physical login, endpoint and stamping policy. */
    public ReusePoolVerificationFrom(source: GenericDatabaseProvider): boolean {
        if (!this.verificationPool || this.verificationPool !== source.verificationPool ||
            !source.LastRLSEnforcementHealthReport ||
            this.EnableRLSSessionStamping !== source.EnableRLSSessionStamping ||
            this.rlsRolloutConfigSignature(this.RLSEnforcementRolloutConfig) !==
            this.rlsRolloutConfigSignature(source.RLSEnforcementRolloutConfig)) {
            return false;
        }
        this._lastRLSEnforcementHealthReport = source._lastRLSEnforcementHealthReport;
        this._verifiedNativeReadEntities = new Set<string>(source._verifiedNativeReadEntities);
        this._verifiedNativeReadEntitiesRef = source._verifiedNativeReadEntitiesRef;
        this._verifiedViewReadEntities = new Set<string>(source._verifiedViewReadEntities);
        this._verifiedViewReadEntitiesRef = source._verifiedViewReadEntitiesRef;
        // Share the live-catalog view graph state (loaded graph, single-flight load promise, and
        // failure backoff timestamp) by reference across all per-request providers cloned from the
        // same root provider so every request reuses one load instead of querying the catalog per request.
        this._rlsViewGraphState = source._rlsViewGraphState;
        const clonedOps = new Map<string, ReadonlySet<RLSOperationType>>();
        for (const [entityName, ops] of source._verifiedNativeOpsByEntity.entries()) {
            clonedOps.set(entityName, new Set<RLSOperationType>(ops));
        }
        this._verifiedNativeOpsByEntity = clonedOps;
        this._verifiedNativeOpsByEntityRef = source._verifiedNativeOpsByEntityRef;
        this._verifiedRLSCatalogStamp = source._verifiedRLSCatalogStamp;
        this._rlsHealthVerificationAttempted = source._rlsHealthVerificationAttempted;
        this._lastRLSBypassRoleName = source._lastRLSBypassRoleName;
        this._rlsDriftEntities = new Map<string, string>(source._rlsDriftEntities);
        return true;
    }

    /**
     * Configures database-level RLS rollout mode and arms per-statement session stamping
     * whenever rollout is active (`Mode !== 'off'` or any `EntityOverrides` entry is `'on'`).
     * Centralizes rollout + stamping activation in the base provider (Master Plan §4.3).
     */
    public ConfigureRLSEnforcementRollout(
        config?: RLSEnforcementRolloutConfig | null,
        defaultMode: RLSEnforcementRolloutConfig['Mode'] = 'sensitive'
    ): void {
        const effective: RLSEnforcementRolloutConfig = config ?? { Mode: defaultMode };
        const configChanged =
            this.rlsRolloutConfigSignature(this.RLSEnforcementRolloutConfig) !==
            this.rlsRolloutConfigSignature(effective);
        this.RLSEnforcementRolloutConfig = effective;
        const hasEnabledOverride = Object.values(effective.EntityOverrides ?? {}).some(v => v === 'on');
        this.EnableRLSSessionStamping = effective.Mode !== 'off' || hasEnabledOverride;
        if (configChanged) {
            // Preserve lastValidatedRLSSignature when callers (e.g. SQLServerDataProvider.Config on
            // Refresh) re-apply the identical RLSEnforcementRolloutConfig after super.Config().
            this.lastValidatedRLSSignature = null;
            this.clearPoolVerification();
        }
    }

    /**
     * Validates configured RLS rollout rules against loaded entity metadata and logs a startup
     * warning for any enabled entity (including `EntityOverrides = 'on'`) whose effective layer
     * is `'Application'` (S5).
     */
    public ValidateRLSEnforcementRolloutAtStartup(
        warnFn?: (message: string) => void
    ): string[] {
        const sig = warnFn ? null : this.computeRLSValidationSignature();
        const warnings = ValidateRLSRolloutAtStartup(
            this.Entities ?? [],
            this.RowLevelSecurityFilters ?? [],
            this.RLSEnforcementRolloutConfig,
            this.PlatformKey,
            warnFn
        );
        if (sig !== null) {
            this.lastValidatedRLSSignature = sig;
        }
        return warnings;
    }

    /**
     * Runs {@link ValidateRLSEnforcementRolloutAtStartup} from {@link Config} only when rollout
     * settings, RLS filters, or RLS-relevant entity schema/permissions changed since the last
     * validation on this provider, avoiding synchronous 530-entity SQL-AST compilation blocking
     * the event loop after metadata-only refreshes (e.g. `UserViewMaxRows` edits).
     */
    private validateRLSEnforcementRolloutIfChanged(): void {
        const hasAnyOverrideOn = Object.values(this.RLSEnforcementRolloutConfig.EntityOverrides ?? {}).some(v => v === 'on');
        if (this.RLSEnforcementRolloutConfig.Mode === 'off' && !hasAnyOverrideOn) {
            this.lastValidatedRLSSignature = null;
            return;
        }
        const sig = this.computeRLSValidationSignature();
        if (sig === this.lastValidatedRLSSignature) {
            return;
        }
        ValidateRLSRolloutAtStartup(
            this.Entities ?? [],
            this.RowLevelSecurityFilters ?? [],
            this.RLSEnforcementRolloutConfig,
            this.PlatformKey
        );
        this.lastValidatedRLSSignature = sig;
    }

    private static updateSha256Record(
        hash: Hash,
        fields: ReadonlyArray<string | number | boolean | null | ReadonlyArray<readonly [string, string]>>
    ): void {
        hash.update(JSON.stringify(fields)).update('\u0000');
    }

    private static updateSha256SortedRecords(hash: Hash, encodedRecords: string[]): void {
        if (encodedRecords.length > 1) {
            encodedRecords.sort();
        }
        for (const encoded of encodedRecords) {
            hash.update(encoded).update('\u0000');
        }
    }

    /** Compare the canonical records directly during provider setup. The full
     * validation digest still consumes exactly this JSON plus its separator. */
    private rlsRolloutConfigSignature(cfg: RLSEnforcementRolloutConfig): string {
        const overrides = Object.entries(cfg.EntityOverrides ?? {}).sort(([a], [b]) => a.localeCompare(b));
        return JSON.stringify([this.PlatformKey, cfg.Mode, cfg.AllowBootstrapEntities ?? false, overrides]);
    }

    private computeRLSValidationSignature(): string {
        const hash = createHash('sha256');
        GenericDatabaseProvider.updateSha256Record(hash, ['rls-validation']);
        hash.update(this.rlsRolloutConfigSignature(this.RLSEnforcementRolloutConfig)).update('\u0000');
        const filterRecords = (this.RowLevelSecurityFilters ?? []).map(f =>
            JSON.stringify([
                f.ID ? NormalizeUUID(f.ID) : '',
                f.Name ?? '',
                f.FilterText ?? '',
                f.PlatformVariants ?? '',
            ])
        );
        GenericDatabaseProvider.updateSha256SortedRecords(hash, filterRecords);
        const sortedEntities = [...(this.Entities ?? [])].sort(
            (a, b) =>
                NormalizeUUID(a.ID ?? '').localeCompare(NormalizeUUID(b.ID ?? '')) ||
                (a.Name ?? '').localeCompare(b.Name ?? '')
        );
        for (const e of sortedEntities) {
            this.feedEntityRLSSignature(hash, e);
        }
        return hash.digest('hex');
    }

    private feedEntityRLSSignature(hash: Hash, entity: EntityInfo): void {
        GenericDatabaseProvider.updateSha256Record(hash, [
            entity.ID ? NormalizeUUID(entity.ID) : '',
            entity.Name,
            entity.SchemaName ?? '',
            entity.BaseTable ?? '',
            entity.BaseView ?? '',
            Boolean(entity.VirtualEntity),
            entity.ParentID ? NormalizeUUID(entity.ParentID) : '',
        ]);
        const fieldRecords = (entity.Fields ?? []).map(field =>
            JSON.stringify([
                field.Name,
                field.Type ?? '',
                Boolean(field.IsVirtual),
                Boolean(field.IsPrimaryKey),
                field.Length ?? null,
                field.SQLFullType ?? '',
            ])
        );
        GenericDatabaseProvider.updateSha256SortedRecords(hash, fieldRecords);
        const permissionRecords = (entity.Permissions ?? []).map(p =>
            JSON.stringify([
                p.EntityID ? NormalizeUUID(p.EntityID) : '',
                p.RoleID ? NormalizeUUID(p.RoleID) : '',
                p.Role ?? '',
                p.Type ?? '',
                typeof p.IsDeny === 'boolean' ? p.IsDeny : null,
                Boolean(p.CanRead),
                Boolean(p.CanCreate),
                Boolean(p.CanUpdate),
                Boolean(p.CanDelete),
                p.ReadRLSFilterID ? NormalizeUUID(p.ReadRLSFilterID) : '',
                p.CreateRLSFilterID ? NormalizeUUID(p.CreateRLSFilterID) : '',
                p.UpdateRLSFilterID ? NormalizeUUID(p.UpdateRLSFilterID) : '',
                p.DeleteRLSFilterID ? NormalizeUUID(p.DeleteRLSFilterID) : '',
            ])
        );
        GenericDatabaseProvider.updateSha256SortedRecords(hash, permissionRecords);
    }

    private computeUnscopedQueryAuditSignature(candidateQueries: readonly MJQueryEntityExtended[]): string {
        const hash = createHash('sha256');
        GenericDatabaseProvider.updateSha256Record(hash, [
            'protected-query-audit',
            this.PlatformKey,
            GetRecordChangeQueryRowFilter() !== null,
        ]);
        const entityRecords = (this.Entities ?? []).map(e => {
            const usableAlternateViews = (e.AlternateBaseViews ?? [])
                .filter(v => v.IsUsable)
                .map(v => [v.EffectiveSchemaName ?? '', v.ViewName ?? ''])
                .sort(([sA, vA], [sB, vB]) => sA.localeCompare(sB) || vA.localeCompare(vB));
            return JSON.stringify([
                e.ID ? NormalizeUUID(e.ID) : '',
                e.Name,
                e.SchemaName ?? '',
                e.BaseView ?? '',
                e.BaseTable ?? '',
                this.IsPostRunViewProtectedEntity(e.Name),
                usableAlternateViews,
            ]);
        });
        GenericDatabaseProvider.updateSha256SortedRecords(hash, entityRecords);
        const queryRecords = candidateQueries
            .filter(
                q =>
                    Boolean(q) &&
                    q.Status === 'Approved' &&
                    !q.ExternalDataSourceID &&
                    !GenericDatabaseProvider.roleListGrants(q) &&
                    !GenericDatabaseProvider.isSelfScopedProtectedQuery(q)
            )
            .map(q => {
                const sql = (typeof q.GetPlatformSQL === 'function' ? q.GetPlatformSQL(this.PlatformKey) : q.SQL) ?? '';
                const queryEntities = (q.QueryEntities ?? [])
                    .map(qe => [qe.EntityID ? NormalizeUUID(qe.EntityID) : '', qe.Entity ?? ''])
                    .sort(([idA, eA], [idB, eB]) => idA.localeCompare(idB) || eA.localeCompare(eB));
                return JSON.stringify([
                    q.ID ? NormalizeUUID(q.ID) : '',
                    q.Name ?? '',
                    sql,
                    queryEntities,
                ]);
            });
        GenericDatabaseProvider.updateSha256SortedRecords(hash, queryRecords);
        return hash.digest('hex');
    }

    /**
     * Startup operator notice (Item 7): scans Approved, non-external stored queries with no
     * `MJ: Query Permissions` role list that read `PostRunView`-protected entities (such as
     * `MJ: Conversations` and its children) and logs their names so operators see affected host
     * queries at server startup before a caller hits a runtime refusal.
     */
    public LogUnscopedProtectedEntityQueriesAtStartup(
        queries?: readonly MJQueryEntityExtended[],
        warnFn?: (message: string) => void
    ): Array<{ QueryID: string; QueryName: string; ProtectedEntities: string[] }> {
        const useProcessAuditCache = !warnFn && queries === undefined;
        const scopeKey = useProcessAuditCache ? this.getProtectedQueryAuditScopeKey() : null;
        const globalCache = useProcessAuditCache ? GenericDatabaseProvider.getProtectedQueryAuditCache() : null;

        const candidateQueries: readonly MJQueryEntityExtended[] =
            queries ?? QueryEngine.Instance?.Queries ?? [];
        if (
            !candidateQueries ||
            candidateQueries.length === 0 ||
            !this.Entities.some((e) => this.IsPostRunViewProtectedEntity(e.Name))
        ) {
            if (useProcessAuditCache && scopeKey !== null && globalCache) {
                this.lastProtectedQueryAuditSignature = null;
                globalCache.delete(scopeKey);
            }
            return [];
        }

        const auditSignature = useProcessAuditCache
            ? this.computeUnscopedQueryAuditSignature(candidateQueries)
            : null;
        if (
            useProcessAuditCache &&
            auditSignature !== null &&
            scopeKey !== null &&
            globalCache &&
            (auditSignature === this.lastProtectedQueryAuditSignature || globalCache.get(scopeKey) === auditSignature)
        ) {
            this.lastProtectedQueryAuditSignature = auditSignature;
            return [];
        }

        const entitiesById = IndexByUUID(this.Entities);
        const affected: Array<{ QueryID: string; QueryName: string; ProtectedEntities: string[] }> = [];
        for (const q of candidateQueries) {
            if (!q || q.Status !== 'Approved' || q.ExternalDataSourceID) {
                continue;
            }
            if (GenericDatabaseProvider.roleListGrants(q) || GenericDatabaseProvider.isSelfScopedProtectedQuery(q)) {
                continue;
            }
            const protectedNames = new Set<string>();
            for (const qe of q.QueryEntities ?? []) {
                const meta = qe.EntityID ? entitiesById.Get(qe.EntityID) : undefined;
                const entityName = (meta?.Name ?? qe.Entity ?? '').trim();
                if (!entityName || !this.IsPostRunViewProtectedEntity(entityName)) {
                    continue;
                }
                if (
                    entityName.toLowerCase() === GenericDatabaseProvider.RECORD_CHANGES_ENTITY_LOWER &&
                    GetRecordChangeQueryRowFilter() !== null
                ) {
                    continue;
                }
                protectedNames.add(entityName);
            }
            const sql = (typeof q.GetPlatformSQL === 'function' ? q.GetPlatformSQL(this.PlatformKey) : q.SQL) ?? '';
            if (sql.trim()) {
                try {
                    const protectedFromSql = ClientClauseScreen.FindPostRunViewProtectedEntities(
                        sql,
                        this.Entities,
                        this.Dialect,
                        `query '${q.Name}'`,
                        false
                    ).filter((e) => {
                        const normName = e.Name.trim().toLowerCase();
                        return !(
                            normName === GenericDatabaseProvider.RECORD_CHANGES_ENTITY_LOWER &&
                            GetRecordChangeQueryRowFilter() !== null
                        );
                    });
                    for (const e of protectedFromSql) {
                        protectedNames.add(e.Name);
                    }
                } catch {
                    // Non-fatal startup scan: runtime draftScreenRefusal remains authoritative.
                }
            }
            if (protectedNames.size > 0) {
                affected.push({
                    QueryID: q.ID,
                    QueryName: q.Name,
                    ProtectedEntities: [...protectedNames],
                });
            }
        }

        if (useProcessAuditCache && auditSignature !== null && scopeKey !== null && globalCache) {
            this.lastProtectedQueryAuditSignature = auditSignature;
            globalCache.set(scopeKey, auditSignature);
        }
        if (affected.length > 0) {
            const summary = affected
                .map((a) => `${a.QueryName} (${a.ProtectedEntities.join(', ')})`)
                .join('; ');
            const message =
                `[Security Startup Notice] ${affected.length} Approved query(ies) read PostRunView-protected entities ` +
                `without an explicit MJ: Query Permissions role list and will be refused for non-Owner/non-System callers ` +
                `until roles are assigned: ${summary}`;
            if (warnFn) {
                warnFn(message);
            } else {
                LogStatus(message);
            }
        }
        return affected;
    }

    /** Entities whose `MJ: Entity Permissions` or `MJ: Row Level Security Filters` changed at runtime since last RLS reconciliation (W5). */
    private _rlsDriftEntities: Map<string, string> = new Map<string, string>();
    protected _lastRLSEnforcementHealthReport: RLSEnforcementHealthReport | null = null;
    private _verifiedNativeReadEntities: Set<string> = new Set<string>();
    private _verifiedNativeReadEntitiesRef: readonly EntityInfo[] | null = null;
    private _verifiedNativeOpsByEntity: Map<string, ReadonlySet<RLSOperationType>> = new Map<string, ReadonlySet<RLSOperationType>>();
    private _verifiedNativeOpsByEntityRef: readonly EntityInfo[] | null = null;
    private _rlsHealthVerificationAttempted = false;
    private _lastRLSBypassRoleName: string = DEFAULT_RLS_BYPASS_ROLE;
    private _rlsViewGraphFullRefreshCount = 0;
    private _verifiedViewReadEntities: Set<string> = new Set<string>();
    private _verifiedViewReadEntitiesRef: readonly EntityInfo[] | null = null;
    /** Catalog stamp captured right before the last healthy {@link VerifyRLSEnforcementRuntimeHealth}. */
    private _verifiedRLSCatalogStamp: string | null = null;

    /** Minimum pause after a failed live-catalog graph load before retrying on a request. */
    private static readonly RLS_VIEW_GRAPH_RETRY_BACKOFF_MS = 10_000;

    /**
     * Mutable holder shared by reference between a root provider and every per-request provider
     * configured from it via {@link CopyRLSSessionStampingConfigFrom}.
     */
    private _rlsViewGraphState: {
        graph: RLSViewGraph | null;
        loadPromise: Promise<RLSViewGraph | null> | null;
        lastFailureAtMs: number;
        generation: number;
        loggedIncompleteVisibility: boolean;
    } = {
        graph: null,
        loadPromise: null,
        lastFailureAtMs: 0,
        generation: 0,
        loggedIncompleteVisibility: false,
    };

    /** Live-catalog view dependency and security policy graph (loaded lazily on first cached query). */
    private get _rlsViewGraph(): RLSViewGraph | null {
        return this._rlsViewGraphState.graph;
    }
    private set _rlsViewGraph(value: RLSViewGraph | null) {
        this._rlsViewGraphState.graph = value;
    }

    /** Returns the most recent runtime RLS health check report, if one has run. */
    public get LastRLSEnforcementHealthReport(): RLSEnforcementHealthReport | null {
        return this._lastRLSEnforcementHealthReport;
    }

    /**
     * Positive, fail-closed gate confirming whether a `Read` query on `entityInfo` may skip
     * duplicating the app-layer Role RLS WHERE clause (`{ SkipRoleClause: true }`) because live
     * database native RLS (`Read` predicate on `BaseTable`) has been positively verified healthy
     * for the exact current metadata snapshot (never skips API-key row filters, never skips on
     * materialized snapshots, and never skips on soft-delete Delete checks).
     */
    protected shouldSkipAppLayerRoleRLSForVerifiedNativeRead(
        entityInfo: EntityInfo,
        user: UserInfo | undefined,
        isMaterializedTarget = false
    ): boolean {
        return this.shouldSkipAppLayerRoleRLSForVerifiedNativeOp(entityInfo, user, 'Read', isMaterializedTarget);
    }

    private entityHasNativeRLSPolicy(entity: EntityInfo, op: RLSOperationType = 'Read'): boolean {
        if (!this.EnableRLSSessionStamping) {
            return false;
        }
        if (!EvaluateRLSEntityRollout(entity, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES).Enabled) {
            return false;
        }
        if (this._verifiedNativeOpsByEntityRef === this.Entities) {
            return Boolean(this._verifiedNativeOpsByEntity.get(entity.Name)?.has(op));
        }
        const perms = entity.Permissions ?? [];
        const hasAnyFilter = perms.some(
            (p) =>
                p.Type !== 'Deny' &&
                ((p.CanRead && Boolean(p.ReadRLSFilterID)) ||
                    (p.CanCreate && Boolean(p.CreateRLSFilterID)) ||
                    (p.CanUpdate && Boolean(p.UpdateRLSFilterID)) ||
                    (p.CanDelete && Boolean(p.DeleteRLSFilterID)))
        );
        const isSensitiveStrictDenyOnly =
            SENSITIVE_RLS_ENTITY_NAMES.has(entity.Name) &&
            perms.some((p) => p.Type !== 'Deny' && (p.CanRead || p.CanCreate || p.CanUpdate || p.CanDelete));
        return hasAnyFilter || isSensitiveStrictDenyOnly;
    }

    protected override ComputeRunViewRLSWhereClause(params: RunViewParams, contextUser?: UserInfo): string {
        const user = contextUser ?? this.CurrentUser;
        if (!user || !params.EntityName) {
            return '';
        }
        const entity = this.EntityByName(params.EntityName);
        if (!entity) {
            return '';
        }
        return entity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '', undefined, undefined, {
            HasNativePolicy: this.entityHasNativeRLSPolicy(entity, 'Read'),
        });
    }

    /**
     * Builds the dependent-entity Read RLS `AND (...)` predicate for `GetRecordDependencies`
     * when a non-system `contextUser` is supplied. Returns an empty string for internal
     * unfiltered calls (`contextUser` omitted or System).
     */
    protected BuildDependencyReadSecurityClause(
        entity: EntityInfo,
        targetRelation: string,
        contextUser?: UserInfo,
    ): string {
        if (!contextUser || IsSystemUser(contextUser)) {
            return '';
        }
        const rawRls = entity.GetEffectiveRowFilterWhereClause(
            contextUser,
            EntityPermissionType.Read,
            '',
            undefined,
            this.PlatformKey,
            { HasNativePolicy: this.entityHasNativeRLSPolicy(entity, 'Read') },
        );
        if (!rawRls) {
            return '';
        }
        const rewritten = this.RewriteRLSClauseForTargetRelation(
            rawRls,
            entity,
            targetRelation,
            entity.SchemaName,
            contextUser,
        );
        return rewritten ? ` AND (${rewritten})` : '';
    }

    /**
     * Positive, fail-closed per-operation gate confirming whether database native RLS (`FILTER`
     * or `BLOCK` predicate on `BaseTable`) is positively verified active for `(entityInfo, op)`
     * so redundant app-layer Role RLS queries/clauses may be skipped (`{ SkipRoleClause: true }`,
     * leaving API-key row filters always active).
     */
    protected shouldSkipAppLayerRoleRLSForVerifiedNativeOp(
        entityInfo: EntityInfo,
        user: UserInfo | undefined,
        op: RLSOperationType,
        isMaterializedTarget = false
    ): boolean {
        if (!user || isMaterializedTarget) {
            return false;
        }
        // Native DB RLS stamps the target user identity only, never the impersonating actor ceiling.
        if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
            return false;
        }
        if (!this.EnableRLSSessionStamping) {
            return false;
        }
        if (IsRLSHelperViewSourceEntity(entityInfo.Name)) {
            return false;
        }
        if (op === 'Delete' && entityInfo.DeleteType === 'Soft') {
            return false;
        }
        if (!EvaluateRLSEntityRollout(entityInfo, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES).Enabled) {
            return false;
        }
        const report = this._lastRLSEnforcementHealthReport;
        if (
            !report ||
            report.Status !== 'healthy' ||
            report.LoginExempt ||
            !report.UnstampedProbeRan ||
            !report.UnstampedProbePassed ||
            report.UnstampedProbeStatus !== 'passed'
        ) {
            return false;
        }
        if (
            report.MissingEntities.includes(entityInfo.Name) ||
            report.DriftedEntities.includes(entityInfo.Name) ||
            this.GetRLSEntitiesNeedingReconciliation().includes(entityInfo.Name)
        ) {
            return false;
        }
        if (op === 'Read') {
            if (this._verifiedNativeReadEntitiesRef !== this.Entities) {
                return false;
            }
            return this._verifiedNativeReadEntities.has(entityInfo.Name);
        }
        if (this._verifiedNativeOpsByEntityRef !== this.Entities) {
            return false;
        }
        return Boolean(this._verifiedNativeOpsByEntity.get(entityInfo.Name)?.has(op));
    }

    /**
     * Returns `true` when `sql` is empty or a trivial allow-all predicate (`1 = 1`, `true`, `0 = 0`,
     * etc., ignoring outer balanced parentheses and whitespace). Used to prevent a `PreRunView` hook
     * from passing `ReplacesAppLayerRoleFilter: true` with a no-op predicate.
     */
    private isTrivialAllowAllSqlPredicate(sql: string): boolean {
        let normalized = sql.trim().toLowerCase();
        while (normalized.startsWith('(') && normalized.endsWith(')')) {
            let depth = 0;
            let wrapsEntireExpression = true;
            for (let i = 0; i < normalized.length; i++) {
                const ch = normalized[i];
                if (ch === '(') {
                    depth++;
                } else if (ch === ')') {
                    depth--;
                    if (depth === 0 && i < normalized.length - 1) {
                        wrapsEntireExpression = false;
                        break;
                    }
                }
            }
            if (!wrapsEntireExpression) {
                break;
            }
            normalized = normalized.slice(1, -1).trim();
        }
        const compact = normalized.replace(/\s+/g, '');
        return (
            compact.length === 0 ||
            compact === '1=1' ||
            compact === '0=0' ||
            compact === 'true' ||
            compact === '1'
        );
    }

    /**
     * Returns `true` when `user` holds at least one active role-level `ReadRLSFilter` on
     * `entityInfo` and every such filter's normalized UUID is listed in `entries`'s
     * `SubsumedRoleFilterIDs` allow-lists.
     */
    private allUserReadFiltersCoveredByEntries(
        entityInfo: EntityInfo,
        user: UserInfo,
        entries: readonly { readonly SubsumedRoleFilterIDs?: readonly string[] }[],
    ): boolean {
        const activeUserFilters = entityInfo.GetUserRowLevelSecurityInfo(user, EntityPermissionType.Read);
        if (activeUserFilters.length === 0) {
            return false;
        }
        const allowedIds = new Set<string>();
        for (const entry of entries) {
            if (Array.isArray(entry.SubsumedRoleFilterIDs)) {
                for (const id of entry.SubsumedRoleFilterIDs) {
                    if (typeof id === 'string' && id.trim().length > 0) {
                        allowedIds.add(NormalizeUUID(id));
                    }
                }
            }
        }
        if (allowedIds.size === 0) {
            return false;
        }
        for (const filter of activeUserFilters) {
            if (!allowedIds.has(NormalizeUUID(filter.ID))) {
                return false;
            }
        }
        return true;
    }

    /**
     * Returns `true` ONLY when positive proof holds that skipping the redundant app-layer
     * role-RLS WHERE clause is safe for this `RunView` call (never skips API-key row filters):
     * - Never skips on a materialized target (`DataSource: 'Materialized'` reads a snapshot table
     *   outside native base-table RLS).
     * - When `ServerSecurityPredicate` entries are attached:
     *   1. `SubsumesRoleFilter: true` (with explicit `SubsumedRoleFilterIDs` covering every active
     *      `ReadRLSFilter` on `user`'s granting roles) skips the app-layer role filter only when
     *      verified native DB RLS health holds for `entityInfo`.
     *   2. `ReplacesAppLayerRoleFilter: true` (with a non-trivial SQL predicate and explicit
     *      `SubsumedRoleFilterIDs` covering every active `ReadRLSFilter`) replaces the app-layer
     *      role filter ONLY when native DB RLS is NOT enabled on `entityInfo` (an app-layer
     *      predicate cannot override a database `SECURITY POLICY`).
     * - When no server security predicates are attached, delegates to
     *   {@link shouldSkipAppLayerRoleRLSForVerifiedNativeRead}.
     *
     * In every other case, returns `false` so the app-layer role filter stays active (slower and correct).
     */
    protected shouldSkipAppLayerRoleRLS(
        params: RunViewParams,
        entityInfo: EntityInfo,
        user: UserInfo | undefined,
        isMaterializedTarget = false
    ): boolean {
        if (!user || isMaterializedTarget) {
            return false;
        }
        // Native DB RLS stamps the target user identity only, never the impersonating actor ceiling.
        if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
            return false;
        }
        const entries = GetServerSecurityPredicateEntries(params);
        if (entries.length === 0) {
            return this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(entityInfo, user, isMaterializedTarget);
        }

        const nativeRlsRolloutEnabled =
            this.EnableRLSSessionStamping &&
            EvaluateRLSEntityRollout(entityInfo, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES).Enabled;

        // Path 1: Native DB RLS subsumption (`SubsumesRoleFilter: true`) — requires verified DB RLS health.
        const subsumingEntries = entries.filter((e) => e.SubsumesRoleFilter);
        if (subsumingEntries.length > 0 && nativeRlsRolloutEnabled) {
            const report = this._lastRLSEnforcementHealthReport;
            const nativeHealthOk =
                report != null &&
                report.Status === 'healthy' &&
                !report.LoginExempt &&
                report.UnstampedProbeStatus === 'passed' &&
                !report.MissingEntities.includes(entityInfo.Name) &&
                !report.DriftedEntities.includes(entityInfo.Name) &&
                !this.GetRLSEntitiesNeedingReconciliation().includes(entityInfo.Name);
            if (nativeHealthOk && this.allUserReadFiltersCoveredByEntries(entityInfo, user, subsumingEntries)) {
                return true;
            }
        }

        // Path 2: Trusted app-layer replacement (`ReplacesAppLayerRoleFilter: true`) — requires a real
        // (non-placeholder) SQL predicate present in the active WHERE predicate list, allow-listed
        // role filters, native DB RLS OFF on this entity, and never bypasses unscoped anonymous
        // magic-link fail-closed `(1=0)` protection.
        if (!nativeRlsRolloutEnabled && !IsUnscopedAnonymousMagicLinkUser(user)) {
            const attachedPredicateSql = new Set(GetServerSecurityPredicates(params));
            const replacingEntries = entries.filter(
                (e) =>
                    e.ReplacesAppLayerRoleFilter &&
                    attachedPredicateSql.has(e.SQL) &&
                    !this.isTrivialAllowAllSqlPredicate(e.SQL),
            );
            if (replacingEntries.length > 0) {
                return this.allUserReadFiltersCoveredByEntries(entityInfo, user, replacingEntries);
            }
        }

        return false;
    }

    /** Records an enforced entity as needing RLS reconciliation after a permission/filter mutation (W5). */
    public MarkRLSEntityNeedsReconciliation(entityName: string, reason: string): void {
        if (!this._rlsDriftEntities) {
            this._rlsDriftEntities = new Map<string, string>();
        }
        this._rlsDriftEntities.set(entityName, reason);
        this._verifiedNativeReadEntities?.delete(entityName);
        this._verifiedViewReadEntities?.delete(entityName);
        this._verifiedNativeOpsByEntity?.delete(entityName);
        LogError(
            `[RLS Drift Warning] Entity '${entityName}' requires database RLS policy reconciliation (${reason}). ` +
            `Run \`mj rls reconcile --mode ${this.RLSEnforcementRolloutConfig.Mode}\` or \`mj codegen\` so database policies match metadata.`
        );
    }

    /** Returns the sorted list of entities marked as needing RLS policy reconciliation since startup (W5). */
    public GetRLSEntitiesNeedingReconciliation(): string[] {
        if (!this._rlsDriftEntities) {
            return [];
        }
        return [...this._rlsDriftEntities.keys()].sort((a, b) => a.localeCompare(b));
    }

    /** Clears runtime RLS drift markers (e.g. after reconciliation completes). */
    public ClearRLSEntitiesNeedingReconciliation(): void {
        this._rlsDriftEntities?.clear();
    }

    /**
     * Checks whether saving or deleting `entity` mutated an `MJ: Entity Permissions` or
     * `MJ: Row Level Security Filters` record bound to an RLS-enforced entity, and marks those
     * entities as needing reconciliation (W5).
     */
    protected recordRLSMetadataMutationIfApplicable(entity: BaseEntity, action: 'save' | 'delete'): void {
        const mode = this.RLSEnforcementRolloutConfig.Mode;
        const hasOverrides = Object.values(this.RLSEnforcementRolloutConfig.EntityOverrides ?? {}).some(v => v === 'on');
        if (mode === 'off' && !hasOverrides) {
            return;
        }
        const entityName = entity.EntityInfo?.Name;
        if (entityName === 'MJ: Entity Permissions') {
            const targetEntityId = (entity as MJEntityPermissionEntity).EntityID;
            if (typeof targetEntityId === 'string' && targetEntityId.trim().length > 0) {
                const target = (this.Entities ?? []).find(e => UUIDsEqual(e.ID, targetEntityId));
                if (target) {
                    const decision = EvaluateRLSEntityRollout(target, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES);
                    if (decision.Enabled) {
                        this.MarkRLSEntityNeedsReconciliation(
                            target.Name,
                            `MJ: Entity Permissions ${action}d for '${target.Name}'`
                        );
                    }
                }
            }
        } else if (entityName === 'MJ: Row Level Security Filters') {
            const filterId = (entity as MJRowLevelSecurityFilterEntity).ID;
            if (typeof filterId === 'string' && filterId.trim().length > 0) {
                const filterIds = new UUIDSet([filterId]);
                for (const candidate of this.Entities ?? []) {
                    const referencesFilter = (candidate.Permissions ?? []).some(
                        p =>
                            (p.ReadRLSFilterID && filterIds.Has(p.ReadRLSFilterID)) ||
                            (p.CreateRLSFilterID && filterIds.Has(p.CreateRLSFilterID)) ||
                            (p.UpdateRLSFilterID && filterIds.Has(p.UpdateRLSFilterID)) ||
                            (p.DeleteRLSFilterID && filterIds.Has(p.DeleteRLSFilterID))
                    );
                    if (!referencesFilter) {
                        continue;
                    }
                    const decision = EvaluateRLSEntityRollout(candidate, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES);
                    if (decision.Enabled) {
                        this.MarkRLSEntityNeedsReconciliation(
                            candidate.Name,
                            `MJ: Row Level Security Filters ${action}d (${filterId})`
                        );
                    }
                }
            }
        }
    }

    /**
     * Platform-specific live RLS catalog & login-exemption introspection method overridden by
     * SQL Server and PostgreSQL data providers. Called by startup health checks, CodeGen
     * reconciliation, and CLI preflight guards (single source per dialect).
     */
    public async IntrospectLiveRLSEnforcementState(
        _bypassRoleName: string = DEFAULT_RLS_BYPASS_ROLE,
        _options?: RLSLiveIntrospectionOptions
    ): Promise<RLSLiveEnforcementState> {
        return {
            LoginName: 'unknown',
            LoginExempt: false,
            ActivePolicyCount: 0,
            PolicyHashes: new Map<string, string | null>(),
            ViewHashes: new Map<string, string | null>(),
            ExistingIndexSignatures: new Set<string>(),
        };
    }

    /**
     * Schemas whose policy catalog the startup check must be able to read. With stamping on, those
     * hosting entities RLS is expected to enforce. With stamping off, startup must confirm that no
     * MJ policy remains anywhere, and a leftover policy can sit in any entity schema (for example
     * one created by an earlier `entityOverrides` entry), so the schema of every entity stored in
     * this database is inspected. Virtual and external-data-source entities have no table here.
     */
    private rlsCatalogTargetSchemas(expectedEnforcedEntities: readonly EntityInfo[], entities: readonly EntityInfo[]): string[] {
        const source = this.EnableRLSSessionStamping
            ? expectedEnforcedEntities
            : entities.filter((e) => !e.VirtualEntity && !e.ExternalDataSourceID);
        return [...new Set(source.map((e) => e.SchemaName?.trim()).filter((s): s is string => Boolean(s)))];
    }

    /**
     * Verifies live database RLS enforcement state against this server's configured `rlsEnforcement`
     * settings at startup (W1, W2, W5):
     * 1. Compares configured `mode` / `entityOverrides` against live DB policies (`sp_rls_*` / `pol_rls_*`):
     *    flags policies present when `mode === 'off'` (stamping off), or missing policies when `mode !== 'off'`.
     * 2. Compares each enforced entity's live `@mj-rls-rule-hash:` marker against the freshly compiled
     *    rule hash (W5 custom-role / permission drift detection).
     * 3. Verifies MJAPI's database login is NOT exempt (`mj_rls_bypass` / `BYPASSRLS` / `SUPERUSER`)
     *    and runs an unstamped read probe against an enforced table to prove unstamped queries see 0 rows (W2).
     */
    public async VerifyRLSEnforcementRuntimeHealth(
        bypassRoleName: string = DEFAULT_RLS_BYPASS_ROLE
    ): Promise<RLSEnforcementHealthReport> {
        this._rlsHealthVerificationAttempted = true;
        this._lastRLSBypassRoleName = bypassRoleName;
        const cfg = this.RLSEnforcementRolloutConfig;
        const errors: string[] = [];
        const warnings: string[] = [];
        const missingEntities: string[] = [];
        const unreadableSchemaEntities: Array<{ EntityName: string; SchemaName: string }> = [];
        const unexpectedPolicyTables: string[] = [];
        const driftedEntities = new Set<string>(this.GetRLSEntitiesNeedingReconciliation());

        // Compute expected RLS entity plans from loaded metadata first so introspection can
        // verify VIEW DEFINITION visibility on every non-core schema carrying enforced entities.
        const entities = this.Entities ?? [];
        const filters = this.RowLevelSecurityFilters ?? [];
        const filtersById = new Map<string, RowLevelSecurityFilterInfo>();
        for (const f of filters) {
            filtersById.set(NormalizeUUID(f.ID), f);
        }
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);
        const expectedEntitySpecs: Array<{
            Entity: EntityInfo;
            Rules: ReturnType<typeof CompileRLSEntityEnforcementRules>;
            NeedsNative: boolean;
            NeedsView: boolean;
            TableKey: string;
            ViewKey: string;
        }> = [];
        const expectedTableKeys = new Set<string>();
        const expectedEnforcedEntities: EntityInfo[] = [];

        for (const entity of entities) {
            const decision = EvaluateRLSEntityRollout(entity, cfg, SENSITIVE_RLS_ENTITY_NAMES);
            if (!decision.Enabled) {
                continue;
            }
            const rules = CompileRLSEntityEnforcementRules(
                entity,
                entity.Permissions ?? [],
                filtersById,
                catalog,
                this.PlatformKey,
                entities
            );
            const isSensitiveStrictDenyOnly =
                SENSITIVE_RLS_ENTITY_NAMES.has(entity.Name) &&
                (rules.Operations.Read.HasAnyGrant ||
                    rules.Operations.Create.HasAnyGrant ||
                    rules.Operations.Update.HasAnyGrant ||
                    rules.Operations.Delete.HasAnyGrant);
            if (!rules.HasAnyRLSFilter && !isSensitiveStrictDenyOnly) {
                continue;
            }
            const needsNative =
                rules.NativeOperations.length > 0 &&
                (rules.EffectiveLayer === 'Native' ||
                    rules.NativeOperations.some(op => rules.Operations[op].HasAnyFilter || op !== 'Read'));
            const needsView = rules.Operations.Read.EffectiveLayer === 'View';
            if (!needsNative && !needsView) {
                continue;
            }

            expectedEnforcedEntities.push(entity);
            const tableKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseTable.toLowerCase()}`;
            const viewKey = `${entity.SchemaName.toLowerCase()}.${entity.BaseView.toLowerCase()}`;
            expectedTableKeys.add(tableKey);
            expectedEntitySpecs.push({
                Entity: entity,
                Rules: rules,
                NeedsNative: needsNative,
                NeedsView: needsView,
                TableKey: tableKey,
                ViewKey: viewKey,
            });
        }

        const targetSchemas = this.rlsCatalogTargetSchemas(expectedEnforcedEntities, entities);

        let policyHashes = new Map<string, string | null>();
        let viewHashes = new Map<string, string | null>();
        let integrityViolations = new Map<string, string[]>();
        let loginName = 'unknown';
        let loginExempt = false;
        let liveActivePolicyCount = 0;
        let hasElevatedDDLPrivilege = false;
        let elevatedDDLPrivilegeReason: string | undefined;
        let catalogInspectionLimited = false;
        let catalogWarning: string | undefined;
        let unreadableSchemaSet = new Set<string>();

        // 0. Capture the catalog stamp BEFORE introspecting live policies so a policy edit that
        // lands during or after verification produces a newer stamp on the view graph and forces
        // callers to fail closed until verification re-runs.
        let preVerifyCatalogStamp: string | null = null;
        try {
            preVerifyCatalogStamp = await this.LoadRLSCatalogStamp();
        } catch {
            preVerifyCatalogStamp = null;
        }

        // 1. Inspect live policies, embedded rule hashes, integrity flags, and login bypass status via provider hook.
        try {
            const liveState = await this.IntrospectLiveRLSEnforcementState(
                bypassRoleName,
                targetSchemas.length > 0 ? { TargetSchemas: targetSchemas } : undefined
            );
            loginName = liveState.LoginName;
            loginExempt = liveState.LoginExempt;
            liveActivePolicyCount = liveState.ActivePolicyCount;
            hasElevatedDDLPrivilege = liveState.HasElevatedDDLPrivilege === true;
            elevatedDDLPrivilegeReason = liveState.ElevatedDDLPrivilegeReason;
            policyHashes = liveState.PolicyHashes;
            viewHashes = liveState.ViewHashes;
            integrityViolations = liveState.IntegrityViolationsByTable ?? new Map<string, string[]>();
            if (liveState.UnreadableSchemas && liveState.UnreadableSchemas.length > 0) {
                unreadableSchemaSet = new Set(liveState.UnreadableSchemas.map((s) => s.trim().toLowerCase()));
            }
            if (liveState.CatalogWarning) {
                catalogWarning = liveState.CatalogWarning;
                warnings.push(liveState.CatalogWarning);
                // When the dialect did not scope unreadable visibility per schema, treat global
                // catalog inspection as limited so individual tables aren't misreported as missing.
                if (unreadableSchemaSet.size === 0) {
                    catalogInspectionLimited = true;
                }
            }
        } catch (err) {
            catalogInspectionLimited = true;
            catalogWarning = `RLS startup catalog inspection could not complete: ${err instanceof Error ? err.message : String(err)}`;
            warnings.push(catalogWarning);
        }

        // 2. Compare configured entities against live DB policies + rule hashes (W1 & W5).
        const verifiedNativeReadEntities = new Set<string>();
        const verifiedViewReadEntities = new Set<string>();
        const verifiedNativeOpsByEntity = new Map<string, ReadonlySet<RLSOperationType>>();

        for (const spec of expectedEntitySpecs) {
            const { Entity: entity, Rules: rules, NeedsNative: needsNative, NeedsView: needsView, TableKey: tableKey, ViewKey: viewKey } = spec;
            const entitySchemaLower = (entity.SchemaName ?? '').trim().toLowerCase();
            const entitySchemaUnreadable = unreadableSchemaSet.has(entitySchemaLower);

            if (!catalogInspectionLimited) {
                const expectedHash = ComputeRLSEntityRuleHash(rules, bypassRoleName);
                const hasNative = policyHashes.has(tableKey);
                const hasView = viewHashes.has(viewKey);

                if ((needsNative && !hasNative) || (needsView && !hasView)) {
                    if (entitySchemaUnreadable) {
                        unreadableSchemaEntities.push({
                            EntityName: entity.Name,
                            SchemaName: entity.SchemaName,
                        });
                    } else {
                        missingEntities.push(entity.Name);
                    }
                } else {
                    const liveNativeHash = policyHashes.get(tableKey) ?? null;
                    const liveViewHash = viewHashes.get(viewKey) ?? null;
                    if ((needsNative && liveNativeHash !== expectedHash) || (needsView && liveViewHash !== expectedHash)) {
                        driftedEntities.add(entity.Name);
                    }
                    const tableViolations = integrityViolations.get(tableKey) ?? [];
                    const viewViolations = integrityViolations.get(viewKey) ?? [];
                    const combinedViolations = [
                        ...(needsNative ? tableViolations : []),
                        ...(needsView ? viewViolations : []),
                    ];
                    if (combinedViolations.length > 0) {
                        driftedEntities.add(entity.Name);
                        errors.push(
                            `Live database RLS integrity check FAILED for '${entity.Name}' (${tableKey}): ${combinedViolations.join('; ')}.`
                        );
                    } else if (
                        needsNative &&
                        hasNative &&
                        liveNativeHash === expectedHash &&
                        (!needsView || (hasView && liveViewHash === expectedHash)) &&
                        !IsRLSHelperViewSourceEntity(entity.Name) &&
                        !driftedEntities.has(entity.Name)
                    ) {
                        const nativeOps = new Set<RLSOperationType>();
                        for (const op of rules.NativeOperations) {
                            if (rules.Operations[op].EffectiveLayer !== 'Native') {
                                continue;
                            }
                            // Soft-delete stored procedures issue UPDATE rather than DELETE, so a
                            // native BEFORE DELETE block predicate does not fire on Entity.Delete().
                            if (op === 'Delete' && entity.DeleteType === 'Soft') {
                                continue;
                            }
                            nativeOps.add(op);
                        }
                        if (nativeOps.size > 0) {
                            verifiedNativeOpsByEntity.set(entity.Name, nativeOps);
                        }
                        if (nativeOps.has('Read')) {
                            verifiedNativeReadEntities.add(entity.Name);
                        }
                    }
                    if (
                        combinedViolations.length === 0 &&
                        needsView &&
                        hasView &&
                        liveViewHash === expectedHash &&
                        !driftedEntities.has(entity.Name)
                    ) {
                        verifiedViewReadEntities.add(entity.Name);
                    }
                }
            }
        }

        for (const liveTableKey of policyHashes.keys()) {
            if (!expectedTableKeys.has(liveTableKey)) {
                unexpectedPolicyTables.push(liveTableKey);
            }
        }

        const effectiveActivePolicyCount = Math.max(liveActivePolicyCount, policyHashes.size);
        const fixHints: string[] = [];
        if (unexpectedPolicyTables.length > 0 && !this.EnableRLSSessionStamping) {
            errors.push(
                `Database has ${unexpectedPolicyTables.length} active MJ RLS polic(ies) (${unexpectedPolicyTables.join(', ')}) ` +
                `while rlsEnforcement.mode='${cfg.Mode}' has session stamping disabled — ordinary MJAPI reads will return 0 rows.`
            );
            fixHints.push(`Set rlsEnforcement.mode='sensitive' in mj.config.cjs OR drop policies with \`mj rls reconcile --mode off\`.`);
        } else if (effectiveActivePolicyCount > 0 && !this.EnableRLSSessionStamping) {
            errors.push(
                `Database has ${effectiveActivePolicyCount} active MJ RLS polic(ies) ` +
                `while rlsEnforcement.mode='${cfg.Mode}' has session stamping disabled — ordinary MJAPI reads will return 0 rows.`
            );
            fixHints.push(`Set rlsEnforcement.mode='sensitive' in mj.config.cjs OR drop policies with \`mj rls reconcile --mode off\`.`);
        } else if (unexpectedPolicyTables.length > 0) {
            warnings.push(
                `Database has ${unexpectedPolicyTables.length} active MJ RLS polic(ies) outside current config (${unexpectedPolicyTables.join(', ')}).`
            );
            fixHints.push(`Run \`mj rls reconcile --mode ${cfg.Mode}\` to reconcile DB policies with config.`);
        }

        if (hasElevatedDDLPrivilege && (expectedEnforcedEntities.length > 0 || effectiveActivePolicyCount > 0 || this.EnableRLSSessionStamping)) {
            const privReason = elevatedDDLPrivilegeReason ?? 'elevated database owner / superuser privilege';
            warnings.push(
                `MJAPI database login '${loginName}' holds ${privReason}, which implicitly bypasses or can alter/disable native Row-Level Security policies.`
            );
            fixHints.push(
                `Configure MJAPI to connect with a dedicated non-exempt, non-owner service login (never db_owner, sysadmin, or SUPERUSER).`
            );
        }

        if (unreadableSchemaEntities.length > 0) {
            const uniqueSchemas = [...new Set(unreadableSchemaEntities.map((u) => u.SchemaName))];
            const entityNames = unreadableSchemaEntities.map((u) => u.EntityName);
            const grants = uniqueSchemas
                .map((schemaName) => `GRANT VIEW DEFINITION ON SCHEMA::[${schemaName}] TO [${loginName}];`)
                .join(' ');
            errors.push(
                `Database login '${loginName}' cannot inspect RLS policies on schema(s) ${uniqueSchemas.map((s) => `[${s}]`).join(', ')} ` +
                    `(affecting: ${entityNames.join(', ')}) because it lacks VIEW DEFINITION permission on those schema(s).`
            );
            fixHints.push(`Run \`${grants}\` using an owner/admin login so MJAPI can verify policies on those schema(s).`);
        }

        if (missingEntities.length > 0) {
            errors.push(
                `rlsEnforcement.mode='${cfg.Mode}' expects database RLS policies on ${missingEntities.length} entity(ies) ` +
                `that are missing in the database: ${missingEntities.join(', ')}.`
            );
            fixHints.push(`Run \`mj rls reconcile --mode ${cfg.Mode}\` (or \`mj codegen\`) using a '${bypassRoleName}' login to apply policies.`);
        }

        if (driftedEntities.size > 0) {
            warnings.push(
                `Live database RLS policies drifted from current metadata permissions/filters for ${driftedEntities.size} entity(ies): ` +
                `${[...driftedEntities].sort().join(', ')}.`
            );
            fixHints.push(`Run \`mj rls reconcile --mode ${cfg.Mode}\` to recompile policies to the latest metadata.`);
        }

        // 3. W2: When enforcement is active, verify MJAPI's login is NOT exempt and passes an unstamped probe.
        let unstampedProbeRan = false;
        let unstampedProbePassed = false;
        let unstampedProbeStatus: RLSEnforcementHealthReport['UnstampedProbeStatus'] = 'skipped';
        if (expectedEnforcedEntities.length > 0 && missingEntities.length < expectedEnforcedEntities.length) {
            if (loginExempt) {
                errors.push(
                    `MJAPI database login '${loginName}' is EXEMPT from Row-Level Security (member of '${bypassRoleName}' or has BYPASSRLS/SUPERUSER). ` +
                    `MJAPI MUST connect with a non-exempt service login so database RLS policies actually enforce per-request isolation.`
                );
                fixHints.push(`Configure MJAPI to connect with a dedicated non-exempt database login (not in '${bypassRoleName}' and without BYPASSRLS).`);
            }

            // Probe enforced tables unstamped (starting with tables known to have live policies).
            // To distinguish real zero-row RLS blocking from an empty table, verify whether the table
            // contains at least one row when read under the provider's System context. If every
            // checked enforced table is empty (0 rows), report 'inconclusive' instead of 'passed'.
            const candidateProbeEntities = expectedEnforcedEntities.filter(
                e =>
                    catalogInspectionLimited ||
                    policyHashes.has(`${e.SchemaName.toLowerCase()}.${e.BaseTable.toLowerCase()}`) ||
                    viewHashes.has(`${e.SchemaName.toLowerCase()}.${e.BaseView.toLowerCase()}`)
            );
            if (candidateProbeEntities.length > 0) {
                unstampedProbeRan = true;
                let probeConfirmedBlocked = false;
                let probeFailedLeak = false;
                let probeEncounteredError = false;
                for (const probeEntity of candidateProbeEntities) {
                    try {
                        // When an entity's Read operation is enforced via a filtered View wrapper
                        // (e.g. SQL Server self-referencing AgentChannelParticipant where BaseTable
                        // carries only Native write BLOCK predicates and BaseView carries Read RLS),
                        // probe BaseView; otherwise probe BaseTable directly.
                        const probeViewKey = `${probeEntity.SchemaName.toLowerCase()}.${probeEntity.BaseView.toLowerCase()}`;
                        const probeTargetName = viewHashes.has(probeViewKey) ? probeEntity.BaseView : probeEntity.BaseTable;
                        const targetObj = this.QuoteSchemaAndView(probeEntity.SchemaName, probeTargetName);
                        const idCol = this.QuoteIdentifier(probeEntity.FirstPrimaryKey?.Name ?? 'ID'); // first-pk-ok: startup unstamped RLS probe
                        const lim = this.Dialect.LimitClause(1);
                        const probeSQL = `SELECT ${lim.prefix ? `${lim.prefix} ` : ''}${idCol} FROM ${targetObj}${lim.suffix ? ` ${lim.suffix}` : ''}`;
                        const probeRows = await RLSSessionContext.Instance.RunWithoutUser(() =>
                            this.ExecuteSQL<Record<string, unknown>>(
                                probeSQL,
                                undefined,
                                MarkInternalRLSSessionStampSkip(
                                    { description: `RLS startup unstamped probe (${probeEntity.Name})`, ignoreLogging: true },
                                    'clear-only'
                                ),
                                undefined
                            )
                        );
                        if (probeRows && probeRows.length > 0) {
                            probeFailedLeak = true;
                            errors.push(
                                `RLS startup unstamped probe FAILED: an unstamped query against '${probeEntity.SchemaName}.${probeTargetName}' ` +
                                `as MJAPI login '${loginName}' returned ${probeRows.length} row(s) instead of 0. Database RLS is NOT enforcing on this login.`
                            );
                            fixHints.push(`Ensure MJAPI connects with a non-exempt login and policies are enabled with FORCE ROW LEVEL SECURITY (PG) / STATE = ON (SQL Server).`);
                            break;
                        }
                        // Confirm whether this table actually holds any rows under System context so
                        // an empty table is reported as 'inconclusive' rather than 'passed'.
                        const probeSystemUser =
                            UserCache.Instance.GetSystemUser() ??
                            this.CurrentUser ??
                            (await WellKnownUserSource.Instance.GetSystemUser(this));
                        if (probeSystemUser) {
                            const systemRows = await RLSSessionContext.Instance.RunWithUser(probeSystemUser, () =>
                                this.ExecuteSQL<Record<string, unknown>>(
                                    probeSQL,
                                    undefined,
                                    { description: `RLS startup probe row-presence check (${probeEntity.Name})`, ignoreLogging: true },
                                    probeSystemUser
                                )
                            );
                            if (systemRows && systemRows.length > 0) {
                                probeConfirmedBlocked = true;
                                break;
                            }
                        }
                    } catch (probeErr) {
                        probeEncounteredError = true;
                        warnings.push(
                            `RLS startup unstamped probe on '${probeEntity.Name}' raised an error: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}`
                        );
                    }
                }
                if (probeFailedLeak) {
                    unstampedProbeStatus = 'failed';
                    unstampedProbePassed = false;
                } else if (probeConfirmedBlocked) {
                    unstampedProbeStatus = 'passed';
                    unstampedProbePassed = true;
                } else {
                    unstampedProbeStatus = 'inconclusive';
                    unstampedProbePassed = false;
                    if (!probeEncounteredError) {
                        warnings.push(
                            `RLS startup unstamped probe was inconclusive: all ${candidateProbeEntities.length} checked enforced table(s) currently contain 0 rows, ` +
                            `so zero-row filtering could not be empirically confirmed against populated rows.`
                        );
                    }
                }
            }
        }

        const status: RLSEnforcementHealthReport['Status'] =
            errors.length > 0 ? 'misconfigured' : warnings.length > 0 ? 'degraded' : 'healthy';
        const report: RLSEnforcementHealthReport = {
            Status: status,
            Mode: cfg.Mode,
            ActivePolicyCount: effectiveActivePolicyCount,
            MissingEntities: missingEntities,
            UnexpectedPolicyTables: unexpectedPolicyTables,
            DriftedEntities: [...driftedEntities].sort(),
            LoginName: loginName,
            LoginExempt: loginExempt,
            UnstampedProbeRan: unstampedProbeRan,
            UnstampedProbePassed: unstampedProbePassed,
            UnstampedProbeStatus: unstampedProbeStatus,
            Errors: errors,
            Warnings: warnings,
            ...(hasElevatedDDLPrivilege ? { HasElevatedDDLPrivilege: true, ElevatedDDLPrivilegeReason: elevatedDDLPrivilegeReason } : {}),
            ...(catalogWarning ? { CatalogWarning: catalogWarning } : {}),
            ...(fixHints.length > 0 ? { FixHint: fixHints.join(' ') } : {}),
        };
        this._lastRLSEnforcementHealthReport = report;
        if (
            report.Status === 'healthy' &&
            !report.LoginExempt &&
            report.UnstampedProbeRan &&
            report.UnstampedProbePassed &&
            report.UnstampedProbeStatus === 'passed'
        ) {
            this._verifiedNativeReadEntities = verifiedNativeReadEntities;
            this._verifiedNativeReadEntitiesRef = entities;
            this._verifiedViewReadEntities = verifiedViewReadEntities;
            this._verifiedViewReadEntitiesRef = entities;
            this._verifiedNativeOpsByEntity = verifiedNativeOpsByEntity;
            this._verifiedNativeOpsByEntityRef = entities;
            this._verifiedRLSCatalogStamp = preVerifyCatalogStamp;
        } else {
            this._verifiedNativeReadEntities = new Set<string>();
            this._verifiedNativeReadEntitiesRef = null;
            this._verifiedViewReadEntities = new Set<string>();
            this._verifiedViewReadEntitiesRef = null;
            this._verifiedNativeOpsByEntity = new Map<string, ReadonlySet<RLSOperationType>>();
            this._verifiedNativeOpsByEntityRef = null;
            this._verifiedRLSCatalogStamp = null;
        }

        for (const err of errors) {
            LogError(`[RLS Startup Check ERROR] ${err}${report.FixHint ? ` Fix: ${report.FixHint}` : ''}`);
        }
        for (const warn of warnings) {
            LogStatus(`[RLS Startup Check WARNING] ${warn}${report.FixHint ? ` Fix: ${report.FixHint}` : ''}`);
        }
        return report;
    }

    /**
     * Returns the set of lowercased `table` / `schema.table` names belonging to RLS-enforced
     * entities so caller-SQL screens refuse direct reads of their base tables (B2).
     */
    public GetProtectedRLSBaseTables(): ReadonlySet<string> {
        return BuildProtectedRLSBaseTableSet(this.Entities ?? [], this.RLSEnforcementRolloutConfig);
    }

    /**
     * Screens a caller-supplied SQL statement through {@link SafetyGate.AssertSafeToExecute}
     * (including {@link ClientClauseScreen.AssertStatementRelationsAllowListed}) whenever RLS
     * enforcement is active for any entity. No-op when enforcement mode is `'off'` (B2.1/B2.2).
     */
    public ScreenCallerSQLForRLSEnforcement(sql: string, label = 'SQL'): void {
        const protectedBaseTables = this.GetProtectedRLSBaseTables();
        if (protectedBaseTables.size === 0) {
            return;
        }
        SafetyGate.AssertSafeToExecute(sql, this.Dialect, true, {
            ProtectedBaseTables: protectedBaseTables,
            Entities: this.Entities,
        });
        void label;
    }

    /**
     * How this database dialect attaches an {@link RLSSessionStamp} to SQL execution:
     * `'same-batch'` (SQL Server) or `'transaction-local'` (PostgreSQL).
     */
    public get RLSStampAttachment(): RLSStampAttachment {
        return 'same-batch';
    }

    /**
     * Optional per-key character length ceiling enforced once in the generic stamping template
     * (e.g. `4000` on SQL Server for `sql_variant`, `null` when unbounded on PostgreSQL).
     */
    public get MaxRLSSessionValueLength(): number | null {
        return null;
    }

    /**
     * Classifies an outgoing SQL statement as `'normal'`, `'tx-control'`, or `'non-wrappable-ddl'`
     * for the generic stamping template. Concrete providers override with dialect-specific SQL rules.
     */
    public ClassifyStatementForRLSStamp(_sql: string): RLSStatementClassification {
        return 'normal';
    }

    private _userAuditEntitiesRef: readonly EntityInfo[] | null = null;
    private _userAuditEntitiesCount: number = -1;
    private _hasAnyUserAuditEntities: boolean = false;

    /**
     * True when any entity loaded in this provider's metadata defines CodeGen-managed
     * user-audit columns (`__mj_CreatedByUserID` / `__mj_UpdatedByUserID`).
     * Cached against the `Entities` array reference and length for O(1) checks on writes.
     */
    public get HasAnyUserAuditEntities(): boolean {
        const entities = this.Entities;
        if (!entities || entities.length === 0) {
            return false;
        }
        if (this._userAuditEntitiesRef !== entities || this._userAuditEntitiesCount !== entities.length) {
            this._userAuditEntitiesRef = entities;
            this._userAuditEntitiesCount = entities.length;
            this._hasAnyUserAuditEntities = entities.some(e => e.HasUserAuditFields);
        }
        return this._hasAnyUserAuditEntities;
    }

    /**
     * True when lightweight write-path `mj.user_id` session stamping should run:
     * full RLS session stamping is OFF (`rlsEnforcement.mode === 'off'`), and at least one
     * loaded entity carries CodeGen-managed user-audit columns.
     */
    public get ShouldStampUserAuditOnWrites(): boolean {
        return !this.EnableRLSSessionStamping && this.HasAnyUserAuditEntities;
    }

    /**
     * Builds the dialect-specific SQL payload that stamps all 11 `mj.*` session keys for `stamp`.
     * Concrete providers MUST override this method before enabling `EnableRLSSessionStamping`;
     * the default fails closed by throwing so a provider that forgets to override can never
     * silently execute unstamped SQL while the switch is on (B5).
     */
    public BuildRLSSessionStampSQL(_stamp: RLSSessionStamp, _scope: RLSStampScope): RLSStampSQLParts {
        throw new Error(
            `${this.constructor.name} has EnableRLSSessionStamping enabled but did not override BuildRLSSessionStampSQL(). ` +
            'Refusing to execute unstamped SQL.'
        );
    }

    /**
     * Builds the lightweight single-key `mj.user_id` session stamp SQL used on write paths
     * when `EnableRLSSessionStamping === false` and `HasAnyUserAuditEntities === true`.
     * Concrete providers override this with their dialect-specific `mj.user_id` setter.
     */
    public BuildUserAuditSessionStampSQL(_userId: string | null, _scope: RLSStampScope): RLSStampSQLParts {
        return {};
    }

    /**
     * Resolves the normalized `mj.user_id` for lightweight write-path user-audit stamping
     * without emitting RLS unstamped-statement warnings or telemetry.
     */
    public ResolveUserAuditUserID(contextUser: UserInfo | null | undefined): string | null {
        return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
            allowAmbientFallback: true,
        }).UserID;
    }

    /**
     * Generic template for `'same-batch'` providers (SQL Server): resolves identity, enforces
     * narrow-only skip rules and `MaxRLSSessionValueLength`, and returns the stamped SQL prefix
     * and parameter bindings.
     */
    public PrepareSameBatchRLSStamp(
        sql: string,
        contextUser: UserInfo | null | undefined,
        options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
        inTransaction?: boolean
    ): SameBatchRLSStampResult {
        return PrepareSameBatchRLSStampForProvider(this, sql, contextUser, options, inTransaction);
    }

    /**
     * Generic template for `'transaction-local'` providers (PostgreSQL): owns non-wrappable DDL
     * screening, ambient-transaction vs. own-connection wrapping, folded 1-RTT `BEGIN + stamp`
     * execution, `COMMIT`/`ROLLBACK` lifecycle, and guaranteed rollback/discard on any failure.
     */
    public ExecuteWithTransactionLocalRLSStamp<
        T,
        TClient extends RLSTransactionLocalClient = RLSTransactionLocalClient
    >(
        params: TransactionLocalRLSExecutionParams<T, TClient>
    ): Promise<T> {
        return ExecuteWithTransactionLocalRLSStampForProvider(this, params);
    }

    /**
     * Public accessor for platform drivers and transaction groups to resolve the normalized
     * {@link RLSSessionStamp} for an upcoming database execution.
     */
    public ResolveRLSSessionStamp(
        contextUser: UserInfo | null | undefined,
        callerLabel?: string
    ): RLSSessionStamp {
        return this.resolveRLSSessionStamp(contextUser, callerLabel);
    }

    /**
     * Resolves the normalized {@link RLSSessionStamp} for an upcoming database execution,
     * falling back from explicit `contextUser` to the ambient request-scoped `AsyncLocalStorage`
     * identity and otherwise returning a fail-closed empty stamp (clearing all 11 `mj.*` keys).
     */
    protected resolveRLSSessionStamp(
        contextUser: UserInfo | null | undefined,
        callerLabel?: string
    ): RLSSessionStamp {
        return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
            callerLabel,
            onUnstamped: (label: string) => {
                if (this.LogUnstampedRLSStatements) {
                    LogStatusEx({
                        message: `[RLS Session Stamp] Unstamped SQL execution (fail-closed): ${label}`,
                        verboseOnly: false,
                    });
                }
                this.OnUnstampedRLSStatement?.(label);
            },
        });
    }

    /**
     * Installs {@link ProviderConfigDataBase.LocalStorageProvider}, when the configuration carries
     * one, before the base configuration loads metadata. A server fleet passes its shared (Redis)
     * store this way so the metadata load and the engines loaded at startup use it from the first
     * read: the first server to start fills the shared cache, and the others read it instead of
     * each querying the database and broadcasting what they loaded.
     */
    public override async Config(data: ProviderConfigDataBase, providerToUse?: IMetadataProvider): Promise<boolean> {
        if (data?.LocalStorageProvider) {
            this.SetLocalStorageProvider(data.LocalStorageProvider);
        }
        if (data?.ConcurrencyCheck) {
            this.ConcurrencyCheck = data.ConcurrencyCheck;
        }
        if (data?.DeltaUpdates !== undefined) {
            this.DeltaUpdates = data.DeltaUpdates;
        }
        const configured = await super.Config(data, providerToUse);
        if (configured && !providerToUse) {
            GenericDatabaseProvider.RegisterMJDeclaredQueryRelations(this.MJCoreSchemaName);
            await this.RefreshDeclaredQueryRelationReferences();
            // Clear any prior RLS view graph so it lazy-loads on the next cached query rather
            // than running catalog queries during startup, migrations, or RLS reconciliation.
            this._rlsViewGraphState.generation++;
            this._rlsViewGraphState.graph = null;
            this._rlsViewGraphState.loadPromise = null;
            this._rlsViewGraphState.lastFailureAtMs = 0;
            this._rlsViewGraphFullRefreshCount++;
            this.validateRLSEnforcementRolloutIfChanged();
            if (this.EnableRLSSessionStamping && this._rlsHealthVerificationAttempted && this._verifiedNativeOpsByEntityRef !== this.Entities) {
                try {
                    await this.VerifyRLSEnforcementRuntimeHealth(this._lastRLSBypassRoleName);
                } catch (err) {
                    LogStatusEx({
                        message: `RLS live verification on metadata refresh failed (${err instanceof Error ? err.message : String(err)}) — verified maps cleared until next check.`,
                        verboseOnly: true,
                    });
                }
            }
            this.LogUnscopedProtectedEntityQueriesAtStartup();
        }
        return configured;
    }

    /**
     * Checks metadata staleness and, when no full metadata reload ran on this tick and the RLS
     * view graph has been loaded by a cached query, probes the cheap catalog stamp so hotfix
     * `ALTER VIEW` / policy edits refresh the graph and re-verify entities.
     */
    public override async RefreshIfNeeded(providerToUse?: IMetadataProvider, bypassMinCheckInterval?: boolean): Promise<boolean> {
        const fullRefreshBefore = this._rlsViewGraphFullRefreshCount;
        const refreshed = await super.RefreshIfNeeded(providerToUse, bypassMinCheckInterval);
        if (!providerToUse && this._rlsViewGraphFullRefreshCount === fullRefreshBefore && this._rlsViewGraph !== null) {
            await this.RefreshRLSViewGraphIfCatalogChanged();
        }
        return refreshed;
    }

    /**
     * Lazy-loads the live-catalog RLS view graph on first cached query use when RLS session
     * stamping is enabled. Shares the loaded graph, single-flight load promise, and failure
     * backoff across all per-request providers cloned from the same root provider.
     */
    protected override async PrepareQueryCache(_params: RunQueryParams, _user?: UserInfo): Promise<void> {
        const state = this._rlsViewGraphState;
        if (!this.EnableRLSSessionStamping || state.graph !== null) {
            return;
        }
        if (
            state.loadPromise === null &&
            state.lastFailureAtMs > 0 &&
            Date.now() - state.lastFailureAtMs < GenericDatabaseProvider.RLS_VIEW_GRAPH_RETRY_BACKOFF_MS
        ) {
            return;
        }
        if (!state.loadPromise) {
            const promise = this.RefreshRLSViewGraph().finally(() => {
                if (state.loadPromise === promise) {
                    state.loadPromise = null;
                }
            });
            state.loadPromise = promise;
        }
        await state.loadPromise;
    }

    /** Returns the currently loaded live-catalog RLS view graph, or null when unavailable. */
    public GetRLSViewGraph(): RLSViewGraph | null {
        return this._rlsViewGraph;
    }

    /** Returns a JSON-serializable diagnostics summary of the loaded RLS view graph. */
    public GetRLSViewGraphDiagnostics(): RLSViewGraphDiagnostics | null {
        return this._rlsViewGraph ? this._rlsViewGraph.GetDiagnostics() : null;
    }

    /**
     * Reloads the live-catalog RLS view dependency and policy graph from the database.
     * Never throws: on failure, clears the cached graph so callers fail closed to per-user keys.
     */
    public async RefreshRLSViewGraph(): Promise<RLSViewGraph | null> {
        const state = this._rlsViewGraphState;
        const generation = state.generation;
        try {
            const raw = await this.LoadRLSViewGraph();
            if (!raw) {
                if (state.generation === generation) {
                    state.graph = null;
                    state.lastFailureAtMs = Date.now();
                }
                return null;
            }
            const built = BuildRLSViewGraph(raw, this.Entities ?? []);
            if (state.generation === generation) {
                state.graph = built;
                state.lastFailureAtMs = 0;
                if (built.HasIncompletePolicyVisibility && !state.loggedIncompleteVisibility) {
                    state.loggedIncompleteVisibility = true;
                    const schemas = Array.from(built.UnreadablePolicySchemas).sort().join(', ');
                    LogStatus(
                        `[RLS Query Cache] Cross-user RunQuery cache sharing is disabled (falling back to per-user keys) ` +
                        `because the database login lacks VIEW DEFINITION on schema(s): ${schemas}. ` +
                        `Grant database-level VIEW DEFINITION (e.g. GRANT VIEW DEFINITION ON DATABASE::<db> TO [<login>];) ` +
                        `to enable shared RLS query cache slots.`
                    );
                }
            }
            return built;
        } catch (err) {
            if (state.generation === generation) {
                state.graph = null;
                state.lastFailureAtMs = Date.now();
            }
            LogStatusEx({
                message: `RefreshRLSViewGraph: catalog load failed (${err instanceof Error ? err.message : String(err)}) — falling back to per-user query cache keys.`,
                verboseOnly: true,
            });
            return null;
        }
    }

    /**
     * Probes the cheap catalog stamp and reloads the view graph if it differs from the loaded
     * snapshot. Returns true when a reload occurred.
     */
    public async RefreshRLSViewGraphIfCatalogChanged(): Promise<boolean> {
        try {
            const stamp = await this.LoadRLSCatalogStamp();
            if (stamp === null) {
                return false;
            }
            const graphStale = !this._rlsViewGraph || this._rlsViewGraph.CatalogStamp !== stamp;
            const verificationStale = this.EnableRLSSessionStamping && this._verifiedRLSCatalogStamp !== stamp;
            if (graphStale || verificationStale) {
                if (graphStale) {
                    await this.RefreshRLSViewGraph();
                }
                if (this.EnableRLSSessionStamping) {
                    try {
                        await this.VerifyRLSEnforcementRuntimeHealth(this._lastRLSBypassRoleName);
                    } catch (err) {
                        LogStatusEx({
                            message: `RLS live verification after catalog stamp change failed (${err instanceof Error ? err.message : String(err)}) — verified maps cleared until next check.`,
                            verboseOnly: true,
                        });
                    }
                }
                return true;
            }
            return false;
        } catch (err) {
            LogStatusEx({
                message: `RefreshRLSViewGraphIfCatalogChanged: stamp probe failed (${err instanceof Error ? err.message : String(err)}).`,
                verboseOnly: true,
            });
            return false;
        }
    }

    /**
     * Platform hook returning raw live-catalog view edges, active security policies, and
     * definition flags in a single pass. Base returns null; concrete providers override.
     */
    protected async LoadRLSViewGraph(): Promise<RLSViewGraphRawData | null> {
        return null;
    }

    /**
     * Platform hook returning a cheap catalog stamp over views and security policies.
     * Base returns null; concrete providers override.
     */
    protected async LoadRLSCatalogStamp(): Promise<string | null> {
        return null;
    }

    /**
     * Declares the non-entity objects MJ's own Approved saved queries read, so the saved-query
     * relation gate resolves them to the entities they read instead of refusing them for every
     * non-Owner user (#7624). Each list was read off the object's definition in both
     * `migrations/` and `migrations-pg/`; when a migration changes what one of them reads, change
     * its list here in the same PR.
     *
     * - `vwAIUsageFacts` — the AI usage fact view behind the `MJ/AI/AIUsage*` queries and
     *   `CalculateRunCost` (AI > Analytics). RLS rollout's default `sensitive` mode protects all
     *   three entities, so the gate admits the view only because it reads their base views, which
     *   apply that security; {@link RefreshDeclaredQueryRelationReferences} confirms that from
     *   the database catalog at startup.
     * - `flyway_schema_history` — Flyway's own table, read by `Server Installed Version History` and
     *   `Predictive Studio: Schema Column Fingerprint`; holds no entity data.
     * - `sys.columns` — the SQL Server catalog the fingerprint query checksums; holds no entity data.
     *   The PostgreSQL variant reads `pg_attribute` unqualified, which no declaration can match
     *   (see `ClientClauseScreen`), and that query is SQL Server only (D-057).
     *
     * Called from {@link Config} once the core schema is known; repeat calls change nothing.
     */
    public static RegisterMJDeclaredQueryRelations(coreSchemaName: string): void {
        RegisterDeclaredQueryRelation({
            SchemaName: coreSchemaName,
            ObjectName: 'vwAIUsageFacts',
            ReadsEntities: ['MJ: AI Prompt Runs', 'MJ: AI Agent Run Steps', 'MJ: AI Agent Runs'],
        });
        RegisterDeclaredQueryRelation({ SchemaName: coreSchemaName, ObjectName: 'flyway_schema_history', ReadsEntities: [] });
        RegisterDeclaredQueryRelation({ SchemaName: 'sys', ObjectName: 'columns', ReadsEntities: [] });
    }

    /** Global-object-store key for {@link GetDeclaredQueryRelationReferences}: one map per process, shared by every provider instance. */
    private static readonly DECLARED_RELATION_REFERENCES_KEY = '___MJ_DeclaredQueryRelationReferences';

    private static declaredRelationReferenceKey(schemaName: string, objectName: string): string {
        return `${schemaName.trim().toLowerCase()}.${objectName.trim().toLowerCase()}`;
    }

    private static declaredRelationReferenceStore(): Map<string, readonly DeclaredRelationReference[]> {
        const gos = GetGlobalObjectStore();
        const existing = gos?.[GenericDatabaseProvider.DECLARED_RELATION_REFERENCES_KEY] as Map<string, readonly DeclaredRelationReference[]> | undefined;
        if (existing) {
            return existing;
        }
        const created = new Map<string, readonly DeclaredRelationReference[]>();
        if (gos) {
            gos[GenericDatabaseProvider.DECLARED_RELATION_REFERENCES_KEY] = created;
        }
        return created;
    }

    /**
     * The objects the database catalog says the declared relation `schemaName.objectName` reads
     * directly, as of the last {@link RefreshDeclaredQueryRelationReferences}; `undefined` when the
     * catalog was not read for it. The saved-query relation gate needs this to admit a declared
     * relation over a row-level-security-protected entity (#7624).
     */
    public static GetDeclaredQueryRelationReferences(schemaName: string, objectName: string): readonly DeclaredRelationReference[] | undefined {
        return GenericDatabaseProvider.declaredRelationReferenceStore().get(GenericDatabaseProvider.declaredRelationReferenceKey(schemaName, objectName));
    }

    /**
     * How a saved query's relations are resolved: views and table functions declared with
     * `RegisterDeclaredQueryRelation` are allowed, and one over a row-level-security-protected entity
     * is checked against the catalog reading ({@link GetDeclaredQueryRelationReferences}). The
     * saved-query relation gate and the agent data-policy guard both use this, so they cannot
     * disagree on what a saved query may read (#7624).
     */
    public static get SavedQueryRelationOptions(): ResolveStatementEntitiesOptions {
        return {
            AllowDeclaredRelations: true,
            DeclaredRelationReferences: (schemaName, objectName) => GenericDatabaseProvider.GetDeclaredQueryRelationReferences(schemaName, objectName),
        };
    }

    /** Forgets every catalog reading taken by {@link RefreshDeclaredQueryRelationReferences}. For testing only. */
    public static ClearDeclaredQueryRelationReferences(): void {
        GenericDatabaseProvider.declaredRelationReferenceStore().clear();
    }

    /**
     * Reads, from the database catalog, what each declared query relation that reads entity data
     * reads directly, and keeps it for the saved-query relation gate
     * ({@link GetDeclaredQueryRelationReferences}). {@link Config} calls it once declarations are
     * registered; a relation declared later stays unread, so the gate keeps refusing it over a
     * protected entity until this runs again.
     *
     * Never throws: a failed read is logged and leaves those relations unread (any earlier reading
     * of them is forgotten), which fails closed.
     */
    public async RefreshDeclaredQueryRelationReferences(): Promise<void> {
        const relations = GetDeclaredQueryRelations().filter((r) => r.ReadsEntities.length > 0);
        if (relations.length === 0) {
            return;
        }
        const store = GenericDatabaseProvider.declaredRelationReferenceStore();
        try {
            const loaded = await this.LoadDeclaredRelationReferences(relations);
            for (const relation of relations) {
                const key = GenericDatabaseProvider.declaredRelationReferenceKey(relation.SchemaName, relation.ObjectName);
                const references = loaded.get(key);
                if (references) {
                    store.set(key, references);
                } else {
                    store.delete(key);
                }
            }
        } catch (e) {
            // An earlier reading may no longer describe the objects, so forget it: unread fails closed.
            for (const relation of relations) {
                store.delete(GenericDatabaseProvider.declaredRelationReferenceKey(relation.SchemaName, relation.ObjectName));
            }
            const names = relations.map((r) => `${r.SchemaName}.${r.ObjectName}`).join(', ');
            LogError(
                `Could not read what the declared query relations ${names} read from the database catalog: ` +
                `${e instanceof Error ? e.message : String(e)}. Saved queries over them that read row-level-security-protected entities stay refused.`,
            );
        }
    }

    /**
     * Platform hook for {@link RefreshDeclaredQueryRelationReferences}: the objects each of
     * `relations` reads directly, per the database catalog, keyed `schema.object` lowercased. Leave a
     * relation out when the catalog does not record what it reads. The base returns nothing, so a
     * platform that does not override it admits no declared relation over a protected entity.
     */
    protected async LoadDeclaredRelationReferences(_relations: readonly DeclaredQueryRelation[]): Promise<Map<string, DeclaredRelationReference[]>> {
        return new Map();
    }

    /**
     * Bounded freshness window (in milliseconds) for server-side `LocalCacheManager` RunView
     * and Dataset slots. Within this window after a slot was written or last verified against
     * SQL, `RunViewsWithCacheCheck` and `GetDatasetByName` can trust the in-memory slot with
     * zero DB hits. Once this window elapses, the next check performs a lightweight batched
     * SQL status probe (`COUNT(*)` + `MAX(__mj_UpdatedAt)`) to auto-reconcile any out-of-band
     * SQL mutations (e.g., migrations, `mj sync push`, external scripts) without requiring a
     * server restart.
     */
    protected ServerCacheVerificationTTLMs: number = 5000;

    /**
     * Public accessor for {@link ServerCacheVerificationTTLMs}.
     * Set to `0` to force SQL status verification on every cache check.
     */
    public get ServerCacheVerificationTTL(): number {
        return this.ServerCacheVerificationTTLMs;
    }
    public set ServerCacheVerificationTTL(value: number) {
        this.ServerCacheVerificationTTLMs = Math.max(0, value);
    }

    /**
     * Most recent authoritative SQL status result per dataset key (`datasetName + filterKey`),
     * populated by `GetDatasetStatusByName` and consumed by `GetDatasetByName` to reconcile
     * cached dataset item slots against live SQL row counts and timestamps.
     */
    private _lastDatasetStatusByName = new Map<string, { status: DatasetStatusResultType; timestamp: number }>();

    protected override invalidateInflightViewsForEntity(lowerEntityName: string): void {
        super.invalidateInflightViewsForEntity(lowerEntityName);
        this._lastDatasetStatusByName.clear();
    }

    public override async ClearDatasetCache(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<void> {
        const statusKey = this.buildDatasetStatusCacheKey(datasetName, itemFilters);
        this._lastDatasetStatusByName.delete(statusKey);
        await super.ClearDatasetCache(datasetName, itemFilters);
    }

    /**************************************************************************/
    // SQL Logging — Session Management & Statement Logging
    /**************************************************************************/

    private static _sqlLoggingSessionsKey: string = 'MJ_GenericDatabaseProvider_SqlLoggingSessions';
    private static _cachedSqlLoggingSessions: Map<string, SqlLoggingSessionImpl> | null = null;
    private get _sqlLoggingSessions(): Map<string, SqlLoggingSessionImpl> {
        if (GenericDatabaseProvider._cachedSqlLoggingSessions) {
            return GenericDatabaseProvider._cachedSqlLoggingSessions;
        }
        const g = MJGlobal.Instance.GetGlobalObjectStore();
        if (g) {
            if (!g[GenericDatabaseProvider._sqlLoggingSessionsKey]) {
                g[GenericDatabaseProvider._sqlLoggingSessionsKey] = new Map<string, SqlLoggingSessionImpl>();
            }
            GenericDatabaseProvider._cachedSqlLoggingSessions = g[GenericDatabaseProvider._sqlLoggingSessionsKey] as Map<string, SqlLoggingSessionImpl>;
            return GenericDatabaseProvider._cachedSqlLoggingSessions;
        } else {
            throw new Error('No global object store available for SQL logging session');
        }
    }

    /**
     * Fast O(1) check for whether any SQL logging sessions are currently active.
     */
    protected get HasActiveSqlLoggingSessions(): boolean {
        return this._sqlLoggingSessions.size > 0;
    }

    /**
     * Creates a new SQL logging session that will capture all SQL operations to a file.
     * Returns a disposable session object that must be disposed to stop logging.
     *
     * @param filePath - Full path to the file where SQL statements will be logged
     * @param options - Optional configuration for the logging session
     * @returns Promise<SqlLoggingSession> - Disposable session object
     *
     * @example
     * ```typescript
     * // Basic usage
     * const session = await provider.CreateSqlLogger('./logs/metadata-sync.sql');
     * try {
     *   // Perform operations that will be logged
     *   await provider.ExecuteSQL('INSERT INTO ...');
     * } finally {
     *   await session.dispose(); // Stop logging
     * }
     *
     * // With migration formatting
     * const session = await provider.CreateSqlLogger('./migrations/changes.sql', {
     *   formatAsMigration: true,
     *   description: 'MetadataSync push operation'
     * });
     * ```
     */
    public async CreateSqlLogger(filePath: string, options?: SqlLoggingOptions): Promise<SqlLoggingSession> {
        const sessionId = uuidv4();
        const mjCoreSchema = this.ConfigData.MJCoreSchemaName;
        const dialect = this.getDialect();
        const session = new SqlLoggingSessionImpl(sessionId, filePath,
            {
                defaultSchemaName: mjCoreSchema,
                // Inject the platform's batch separator as the default so callers don't need to
                // hardcode 'GO'. Callers can still override by passing batchSeparator explicitly.
                batchSeparator: this.PlatformBatchSeparator || undefined,
                ...options
            },
            // Pass the platform dialect through so SQL emission (Flyway placeholder escaping etc.)
            // uses the right form for SQL Server vs. PostgreSQL. Falls back to the constructor's
            // default (SQLServerDialect) when a subclass hasn't overridden getDialect().
            dialect ?? undefined);

        // Initialize the session (create file, write header)
        await session.initialize();

        // Store in active sessions map
        this._sqlLoggingSessions.set(sessionId, session);

        // Return a proxy that handles cleanup on dispose
        return {
            id: session.id,
            filePath: session.filePath,
            startTime: session.startTime,
            get statementCount() {
                return session.statementCount;
            },
            options: session.options,
            dispose: async () => {
                await session.dispose();
                this._sqlLoggingSessions.delete(sessionId);
            },
        };
    }

    /**
     * Gets information about all active SQL logging sessions.
     * Useful for monitoring and debugging.
     *
     * @returns Array of session information objects
     */
    public GetActiveSqlLoggingSessions(): Array<{
        id: string;
        filePath: string;
        startTime: Date;
        statementCount: number;
        options: SqlLoggingOptions;
    }> {
        return Array.from(this._sqlLoggingSessions.values()).map((session) => ({
            id: session.id,
            filePath: session.filePath,
            startTime: session.startTime,
            statementCount: session.statementCount,
            options: session.options,
        }));
    }

    /**
     * Gets a specific SQL logging session by its ID.
     * Returns the session if found, or undefined if not found.
     *
     * @param sessionId - The unique identifier of the session to retrieve
     * @returns The SqlLoggingSession if found, undefined otherwise
     */
    public GetSqlLoggingSessionById(sessionId: string): SqlLoggingSession | undefined {
        return this._sqlLoggingSessions.get(sessionId);
    }

    /**
     * Disposes all active SQL logging sessions.
     * Useful for cleanup on provider shutdown.
     */
    public async DisposeAllSqlLoggingSessions(): Promise<void> {
        const disposePromises = Array.from(this._sqlLoggingSessions.values()).map((session) => session.dispose());
        await Promise.all(disposePromises);
        this._sqlLoggingSessions.clear();
    }

    /**
     * Internal method to log SQL statement to all active logging sessions.
     * This is called automatically by ExecuteSQL methods.
     * Protected so platform-specific providers can reference it (e.g., to bind as a callback).
     *
     * @param query - The SQL query being executed
     * @param parameters - Parameters for the query
     * @param description - Optional description for this operation
     * @param ignoreLogging - If true, this statement will not be logged
     * @param isMutation - Whether this is a data mutation operation
     * @param simpleSQLFallback - Optional simple SQL to use for loggers with logRecordChangeMetadata=false
     * @param contextUser - Optional user context for session filtering
     */
    protected async _logSqlStatement(
        query: string,
        parameters?: unknown,
        description?: string,
        ignoreLogging: boolean = false,
        isMutation: boolean = false,
        simpleSQLFallback?: string,
        contextUser?: UserInfo,
    ): Promise<void> {
        if (ignoreLogging || this._sqlLoggingSessions.size === 0) {
            return;
        }

        // Check if any session has verbose output enabled for debug logging
        const allSessions = Array.from(this._sqlLoggingSessions.values());
        const hasVerboseSession = allSessions.some(s => s.options.verboseOutput === true);

        if (hasVerboseSession) {
            console.log('=== SQL LOGGING DEBUG ===');
            console.log(`Query to log: ${ApplyStatementTransforms(query, allSessions).substring(0, 100)}...`);
            console.log(`Context user email: ${contextUser?.Email || 'NOT_PROVIDED'}`);
            console.log(`Active sessions count: ${this._sqlLoggingSessions.size}`);

            console.log(`All sessions:`, allSessions.map(s => ({
                id: s.id,
                filterByUserId: s.options.filterByUserId,
                sessionName: s.options.sessionName
            })));
        }

        const filteredSessions = allSessions.filter((session) => {
            // If session has user filter, only log if contextUser matches AND contextUser is provided
            if (session.options.filterByUserId) {
                if (!contextUser?.Email) {
                    if (hasVerboseSession) {
                        console.log(`Session ${session.id}: Has user filter but no contextUser provided - SKIPPING`);
                    }
                    return false; // Don't log if filtering requested but no user context provided
                }
                const matches = UUIDsEqual(session.options.filterByUserId, contextUser.ID);
                if (hasVerboseSession) {
                    console.log(`Session ${session.id} filter check:`, {
                        filterByUserId: session.options.filterByUserId,
                        contextUserEmail: contextUser.Email,
                        matches: matches
                    });
                }
                return matches;
            }
            // No filter means log for all users (regardless of contextUser)
            if (hasVerboseSession) {
                console.log(`Session ${session.id} has no filter - including`);
            }
            return true;
        });

        if (hasVerboseSession) {
            console.log(`Sessions after filtering: ${filteredSessions.length}`);
        }

        const logPromises = filteredSessions.map((session) =>
            session.logSqlStatement(query, parameters, description, isMutation, simpleSQLFallback)
        );

        await Promise.all(logPromises);

        if (hasVerboseSession) {
            console.log('=== SQL LOGGING DEBUG END ===');
        }
    }

    /**
     * Static method to log SQL statements from external sources like transaction groups.
     * Gets the current provider instance from Metadata.Provider and delegates to the
     * instance _logSqlStatement method.
     *
     * @param query - The SQL query being executed
     * @param parameters - Parameters for the query
     * @param description - Optional description for this operation
     * @param isMutation - Whether this is a data mutation operation
     * @param simpleSQLFallback - Optional simple SQL to use for loggers with logRecordChangeMetadata=false
     * @param contextUser - Optional user context for session filtering
     */
    public static async LogSQLStatement(
        query: string,
        parameters?: unknown,
        description?: string,
        isMutation: boolean = false,
        simpleSQLFallback?: string,
        contextUser?: UserInfo,
    ): Promise<void> {
        // Get the current provider instance
        const provider = Metadata.Provider as GenericDatabaseProvider; // global-provider-ok: data provider implementation, owns its provider context
        if (provider && provider._sqlLoggingSessions.size > 0) {
            await provider._logSqlStatement(query, parameters, description, false, isMutation, simpleSQLFallback, contextUser);
        }
    }

    /**************************************************************************/
    // Entity Actions & AI Actions (Concrete Implementations)
    /**************************************************************************/

    /**
     * Returns AI actions configured for the given entity and timing.
     * Uses AIEngine metadata to find matching EntityAIAction records.
     */
    protected override GetEntityAIActions(entityInfo: EntityInfo, before: boolean): MJEntityAIActionEntity[] {
        return AIEngine.Instance.EntityAIActions.filter(
            (a) => UUIDsEqual(a.EntityID, entityInfo.ID) && a.TriggerEvent.toLowerCase().trim() === (before ? 'before save' : 'after save'),
        );
    }

    /**
     * Handles entity actions (non-AI) for save, delete, or validate operations.
     * Uses EntityActionEngineServer to discover and run active actions.
     *
     * **After-hooks run under `EntityActionDispatchGuard`; before-hooks and Validate do not.**
     * The guard suppresses an action re-entering itself on the same record (the enrich-and-write-back
     * loop) and coalesces a burst of saves into one pending rerun. Neither belongs on the
     * synchronous half of the pipeline: `Validate` and `Before*` participate in the save and can
     * abort it, so skipping one would let a record through that should have been refused, and
     * deferring one would decide the save's outcome after it had already happened.
     *
     * **An After-hook binding may also ask to run durably** (`EntityAction.RunMode = 'Durable'`).
     * After-hooks are dispatched fire-and-forget, so a process that dies mid-flight loses the work
     * with nothing to retry it; durable dispatch hands it to the task-graph substrate instead (D14).
     * `Validate` and `Before*` ignore RunMode entirely — deferring work that decides whether the
     * save succeeds is not a durability improvement, it is a different feature.
     */
    protected override async HandleEntityActions(
        entity: BaseEntity,
        baseType: 'save' | 'delete' | 'validate',
        before: boolean,
        user: UserInfo,
        originatingEntityActionIDs?: string[],
        runModeFilter?: 'DurableOnly' | 'NonDurableOnly',
    ): Promise<ActionResult[]> {
        const engine = EntityActionEngineServer.Instance;
        if (engine.Loaded && engine.GetActionsByEntityName(entity.EntityInfo.Name, 'Active').length === 0) {
            return [];
        }
        // FIRST STATEMENT, and deliberately before the first `await`. After-hooks are dispatched
        // fire-and-forget, and the moment this method yields, the save completes and `finalizeSave()`
        // reloads the entity — resetting every field's OldValue to its new value. A change context
        // built any later would report that nothing changed. Everything below this line may yield;
        // nothing above it does.
        const entityChange = BuildEntityChangeContext(entity);
        // Same reason: by the first `await` the save's transaction may already have committed or
        // rolled back. The token ties a Durable After* run to the transaction that caused it, so a
        // rolled-back save never fires it (see RunAfterCommit).
        const postCommitToken = this.CapturePostCommitToken();
        try {
            if (!engine.Loaded) {
                await engine.Config(false, user);
            }
            const newRecord = entityChange.IsCreate;
            const baseTypeType = baseType === 'save' ? (newRecord ? 'Create' : 'Update') : 'Delete';
            const invocationType = baseType === 'validate' ? 'Validate' : before ? 'Before' + baseTypeType : 'After' + baseTypeType;
            const invocationTypeEntity = engine.InvocationTypes.find((i) => i.Name === invocationType);
            if (!invocationTypeEntity) {
                LogError(`Invocation Type ${invocationType} not found in metadata`);
                return [];
            }

            // Only the after-hooks are guarded — they are the fire-and-forget half, and the only
            // half an action's own write-back can re-enter.
            const guarded = baseType !== 'validate' && !before;
            const activeActions = engine.GetActionsByEntityNameAndInvocationType(entity.EntityInfo.Name, invocationType, 'Active');
            const results: ActionResult[] = [];
            for (const a of activeActions) {
                if (runModeFilter === 'DurableOnly' && a.RunMode !== 'Durable') {
                    continue;
                }
                if (runModeFilter === 'NonDurableOnly' && a.RunMode === 'Durable') {
                    continue;
                }
                if (guarded && originatingEntityActionIDs?.some((id) => UUIDsEqual(id, a.ID))) {
                    // The caller declared this save IS this action's write-back. Used by work that
                    // detached from the async context the guard tracks — see
                    // EntitySaveOptions.OriginatingEntityActionIDs.
                    continue;
                }

                const runOnce = async () => {
                    // Durability is NOT decided here. A binding's RunMode is honoured inside the
                    // invocation path, after its scope check and its filters — deciding it at this
                    // level would hand the work over before either gate ran.
                    const result = await engine.RunEntityAction({
                        EntityAction: a,
                        EntityObject: entity,
                        InvocationType: invocationTypeEntity,
                        ContextUser: user,
                        EntityChange: entityChange,
                        PostCommitToken: postCommitToken,
                    });
                    // null means the binding is scoped (ScopeEntityID/ScopeRecordID) and this record falls
                    // outside it — the action never ran, so there is no result to report.
                    if (result) {
                        results.push(result);
                    }
                };

                if (guarded) {
                    await EntityActionDispatchGuard.Instance.Dispatch(
                        BuildEntityActionDispatchKey(a.ID, entity.EntityInfo.ID, entity.PrimaryKey.ToString()),
                        runOnce,
                    );
                } else {
                    await runOnce();
                }
            }
            return results;
        } catch (e) {
            LogError(e);
            return [];
        }
    }

    /**
     * Handles Entity AI Actions for save or delete operations.
     *
     * For "before save" actions: blocks (awaits) until complete.
     * For "after save" actions: fires and forgets via QueueManager.
     *
     * Subclasses that manage transactions can override to defer after-save tasks
     * until after transaction commit (see SQLServerDataProvider).
     */
    protected override async HandleEntityAIActions(
        entity: BaseEntity,
        baseType: 'save' | 'delete',
        before: boolean,
        user: UserInfo,
    ): Promise<void> {
        // Before the first `await`: after-save dispatch is fire-and-forget, so by the time the task
        // is enqueued the save's transaction may already have settled. See RunAfterCommit.
        const postCommitToken = this.CapturePostCommitToken();
        try {
            if (baseType === 'delete') return; // delete not yet supported for AI actions

            const ai = AIEngine.Instance;
            if (!ai.Loaded) {
                await ai.Config(false, user);
            }

            const actions = this.GetEntityAIActions(entity.EntityInfo, before);
            if (actions && actions.length > 0) {
                for (let i = 0; i < actions.length; i++) {
                    const a = actions[i];
                    if ((a.TriggerEvent === 'before save' && before) || (a.TriggerEvent === 'after save' && !before)) {
                        const p: EntityAIActionParams = {
                            entityAIActionId: a.ID,
                            entityRecord: entity,
                            actionId: a.AIActionID,
                            modelId: a.AIModelID,
                        };
                        if (before) {
                            await ai.ExecuteEntityAIAction(p);
                        } else {
                            try {
                                this.EnqueueAfterSaveAIAction(p, user, postCommitToken);
                            } catch (e) {
                                LogError(e instanceof Error ? e.message : String(e));
                            }
                        }
                    }
                }
            }
        } catch (e) {
            LogError(e);
        }
    }

    /**
     * Enqueues an after-save AI action for execution. By default, immediately adds
     * to QueueManager. Subclasses with transaction support can override to defer
     * until after transaction commit.
     *
     * @param _postCommitToken The transaction frames open when the save dispatched this action,
     *                        captured before any `await` — pass it to {@link RunAfterCommit} when deferring.
     */
    protected EnqueueAfterSaveAIAction(params: EntityAIActionParams, user: UserInfo, _postCommitToken?: PostCommitToken): void {
        QueueManager.AddTask('Entity AI Action', params, null, user);
    }

    /**************************************************************************/
    // Save/Delete Lifecycle Hooks (Concrete Implementations)
    /**************************************************************************/

    protected override async OnValidateBeforeSave(entity: BaseEntity, user: UserInfo): Promise<string | null> {
        const validationResult = await this.HandleEntityActions(entity, 'validate', false, user);
        if (validationResult && validationResult.length > 0) {
            const message = validationResult
                .filter((v) => !v.Success)
                .map((v) => v.Message)
                .join('\n\n');
            if (message) return message;
        }
        return null;
    }

    protected override async OnBeforeSaveExecute(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions, context: SaveContext): Promise<void> {
        if (options.SkipEntityActions !== true)
            await this.HandleEntityActions(entity, 'save', true, user, options.OriginatingEntityActionIDs);
        if (options.SkipEntityAIActions !== true)
            await this.HandleEntityAIActions(entity, 'save', true, user);

        // GeoCodeSyncService is the WRITE path. SupportsGeoCoding also means maps/distance
        // (read). The service only runs when there is at least one writable Geo* field.
        // Virtual PrimaryAddress* / __mj_Latitude never invoke the provider.
        // SkipGeoCoding: per-save (mj-sync push.skipGeoCoding, integration sync).
        // Native lat/lng already populated (sample data, pasted coords) → do not call the API.
        if (
            entity.EntityInfo.SupportsGeoCoding &&
            options.SkipGeoCoding !== true &&
            entity.EntityInfo.HasWritableGeoSourceFields
        ) {
            const lat = entity.EntityInfo.Fields.find(f => f.IsNativeLatitudeField);
            const lng = entity.EntityInfo.Fields.find(f => f.IsNativeLongitudeField);
            const latVal = lat ? entity.Get(lat.Name) : null;
            const lngVal = lng ? entity.Get(lng.Name) : null;
            const coordsAlreadySet = latVal != null && latVal !== '' && lngVal != null && lngVal !== '';
            if (!coordsAlreadySet) {
                const needsGeoSync = context.IsNew || context.Fields.some(
                    (f: SaveContextField) => f.WasDirty && f.FieldInfo.IsWritableGeoField
                );
                if (needsGeoSync) {
                    context.State['geoSyncNeeded'] = true;
                }
            }
        }
    }

    protected override async ShouldEnlistSaveInTransaction(
        entity: BaseEntity,
        user: UserInfo,
        options: EntitySaveOptions,
        isNewRecord: boolean,
    ): Promise<boolean> {
        if (options.SkipEntityActions === true || options.ReplayOnly === true) {
            return false;
        }
        if (DurableEntityActionRegistry.Instance.Submitter === null) {
            return false;
        }
        const engine = EntityActionEngineServer.Instance;
        if (!engine.Loaded) {
            await engine.Config(false, user);
        }
        const invocationType = isNewRecord ? 'AfterCreate' : 'AfterUpdate';
        const activeActions = engine.GetActionsByEntityNameAndInvocationType(entity.EntityInfo.Name, invocationType, 'Active');
        const originatingSet =
            options.OriginatingEntityActionIDs && options.OriginatingEntityActionIDs.length > 0
                ? new UUIDSet(options.OriginatingEntityActionIDs)
                : null;
        return activeActions.some((a) => a.RunMode === 'Durable' && !originatingSet?.Has(a.ID));
    }

    /**
     * Dialect hook for reading a row under an exclusive/update row lock inside the save transaction
     * immediately before `spUpdate*` executes.
     *
     * - SQL Server overrides to emit `SELECT [col1], ... FROM [schema].[BaseTable] WITH (UPDLOCK, ROWLOCK) WHERE ...`
     * - PostgreSQL overrides to emit `SELECT "col1", ... FROM "schema"."BaseTable" WHERE ... FOR UPDATE`
     */
    protected RenderLockedRowReadSQL(
        _entityInfo: EntityInfo,
        _pkWhereClause: string,
        _columns: string[],
    ): string | null {
        return null;
    }

    protected getEffectiveConcurrencyCheckMode(options?: EntitySaveOptions): ConcurrencyCheckMode {
        return options?.ConcurrencyCheck ?? this.ConcurrencyCheck;
    }

    protected override ShouldCheckUpdateConcurrency(
        entity: BaseEntity,
        options: EntitySaveOptions,
    ): boolean {
        if (this.getEffectiveConcurrencyCheckMode(options) === 'off') {
            return false;
        }
        if (options?.SkipOldValuesCheck || options?.IgnoreDirtyState || options?.ReplayOnly) {
            return false;
        }
        if (!entity.PrimaryKey || entity.PrimaryKey.KeyValuePairs.length === 0) {
            return false;
        }
        if (options?.ConcurrencyBaseline) {
            for (const [key, rawBaseline] of Object.entries(options.ConcurrencyBaseline)) {
                const f = FindEntityFieldByCodeNameOrName(entity.EntityInfo, key);
                if (!f || f.ReadOnly || f.IsVirtual || f.IsPrimaryKey || IsFieldOpaqueToClient(f)) {
                    continue;
                }
                const coercedBaseline = ClientOldValueToFieldValue(f, rawBaseline);
                const currentVal = entity.GetFieldByName(f.Name)?.Value;
                if (AreEntityFieldValuesDifferent(f, coercedBaseline, currentVal, false)) {
                    return true;
                }
            }
        }
        return entity.Fields.some(
            (f) =>
                f.Dirty &&
                !f.EntityFieldInfo.ReadOnly &&
                !f.EntityFieldInfo.IsVirtual &&
                !f.EntityFieldInfo.IsPrimaryKey &&
                !IsFieldOpaqueToClient(f.EntityFieldInfo),
        );
    }

    protected override async CheckUpdateConcurrency(
        entity: BaseEntity,
        user: UserInfo,
        options: EntitySaveOptions,
        entityResult: BaseEntityResult,
    ): Promise<boolean> {
        if (!this.ShouldCheckUpdateConcurrency(entity, options)) {
            return true;
        }
        const values = this.collectConcurrencyCheckValues(entity, options);
        return this.runLockedConcurrencyCheck(entity, user, this.getEffectiveConcurrencyCheckMode(options), values, entityResult);
    }

    protected override PrepareQueuedUpdateConcurrencyCheck(
        entity: BaseEntity,
        user: UserInfo,
        options: EntitySaveOptions,
        entityResult: BaseEntityResult,
    ): (() => Promise<boolean>) | null {
        if (!this.ShouldCheckUpdateConcurrency(entity, options)) {
            return null;
        }
        const values = this.collectConcurrencyCheckValues(entity, options);
        if (Object.keys(values.baselineValues).length === 0) {
            return null;
        }
        const mode = this.getEffectiveConcurrencyCheckMode(options);
        return () => this.runLockedConcurrencyCheck(entity, user, mode, values, entityResult);
    }

    /**
     * Collects, for each field the save changes, the value the caller believes the database holds
     * (the `ConcurrencyBaseline` entry when one is supplied, otherwise the field's `OldValue`) and the
     * value the save writes.
     */
    private collectConcurrencyCheckValues(entity: BaseEntity, options: EntitySaveOptions): ConcurrencyCheckValues {
        const baselineValues: Record<string, unknown> = {};
        const newValues: Record<string, unknown> = {};

        if (options?.ConcurrencyBaseline) {
            for (const [key, rawBaseline] of Object.entries(options.ConcurrencyBaseline)) {
                const f = FindEntityFieldByCodeNameOrName(entity.EntityInfo, key);
                if (!f || f.ReadOnly || f.IsVirtual || f.IsPrimaryKey || IsFieldOpaqueToClient(f)) {
                    continue;
                }
                const coercedBaseline = ClientOldValueToFieldValue(f, rawBaseline);
                const entityField = entity.GetFieldByName(f.Name);
                const currentVal = entityField ? entityField.Value : undefined;
                if (AreEntityFieldValuesDifferent(f, coercedBaseline, currentVal, false)) {
                    baselineValues[f.Name] = coercedBaseline;
                    newValues[f.Name] = currentVal;
                }
            }
        }

        for (const entityField of entity.Fields) {
            const f = entityField.EntityFieldInfo;
            if (
                entityField.Dirty &&
                !f.ReadOnly &&
                !f.IsVirtual &&
                !f.IsPrimaryKey &&
                !IsFieldOpaqueToClient(f) &&
                !(f.Name in baselineValues)
            ) {
                baselineValues[f.Name] = entityField.OldValue;
                newValues[f.Name] = entityField.Value;
            }
        }
        return { baselineValues, newValues };
    }

    /**
     * Reads the stored values of the changed columns under a row lock held by the current
     * transaction, and compares them with the caller's baseline. A conflict is logged; in
     * `'enforce'` mode it also fails `entityResult` and returns `false`.
     */
    private async runLockedConcurrencyCheck(
        entity: BaseEntity,
        user: UserInfo,
        effectiveMode: ConcurrencyCheckMode,
        values: ConcurrencyCheckValues,
        entityResult: BaseEntityResult,
    ): Promise<boolean> {
        const { baselineValues, newValues } = values;
        const columnsToRead = Object.keys(baselineValues);
        if (columnsToRead.length === 0) {
            return true;
        }

        const pkClause = this.BuildParameterizedPrimaryKeyWhereClause(entity.EntityInfo, entity.PrimaryKey);
        if (!pkClause.whereClause) {
            return true;
        }

        const sql = this.RenderLockedRowReadSQL(entity.EntityInfo, pkClause.whereClause, columnsToRead);
        if (!sql) {
            return true;
        }

        const rawRows = await this.ExecuteSQL<Record<string, unknown>>(
            sql,
            pkClause.parameters.length > 0 ? pkClause.parameters : undefined,
            {
                description: `Concurrency check lock read for ${entity.EntityInfo.Name}`,
                ignoreLogging: true,
            },
            user,
        );
        if (!rawRows || rawRows.length === 0) {
            return true;
        }

        const processedRows = await this.PostProcessRows(rawRows, entity.EntityInfo, user);
        const storedRow = processedRows[0] ?? rawRows[0];
        this.TrimFixedWidthValues(entity.EntityInfo, storedRow);

        const checkResult = DetectFieldConcurrencyConflicts(
            entity.EntityInfo,
            baselineValues,
            newValues,
            storedRow,
        );

        if (checkResult.ConflictingFields.length === 0) {
            return true;
        }

        const msg = {
            Message:
                'Concurrent modification conflict: one or more fields modified by the caller were updated in the database since the record was loaded.',
            ClientDifferences: checkResult.ClientDifferences,
            DBDifferences: checkResult.DBDifferences,
            Overlap: checkResult.Overlap,
        };

        LogErrorEx({
            message: `Entity save concurrency conflict detected on ${entity.EntityInfo.Name}: ${JSON.stringify(msg)}`,
            severity: 'warning',
            category: 'GenericDatabaseProvider.CheckUpdateConcurrency',
            metadata: {
                entityName: entity.EntityInfo.Name,
                mode: effectiveMode,
                conflictingFields: checkResult.ConflictingFields,
                clientDifferences: checkResult.ClientDifferences,
                dbDifferences: checkResult.DBDifferences,
                overlap: checkResult.Overlap,
            },
        });

        if (effectiveMode === 'enforce') {
            entityResult.Success = false;
            entityResult.EndedAt = new Date();
            entityResult.ConcurrencyConflict = {
                ConflictingFields: checkResult.ConflictingFields,
            };
            entityResult.Message = `Concurrent modification conflict on ${entity.EntityInfo.Name} for field(s): ${checkResult.ConflictingFields.join(', ')}. Reload the record and retry your changes.`;
            return false;
        }

        return true;
    }

    protected override async OnDurableAfterSaveExecute(
        entity: BaseEntity,
        user: UserInfo,
        options: EntitySaveOptions,
        context: SaveContext,
    ): Promise<void> {
        if (options.SkipEntityActions === true) {
            return;
        }
        context.State['durableActionsEnlistedInTx'] = true;
        await this.HandleEntityActions(
            entity,
            'save',
            false,
            user,
            options.OriginatingEntityActionIDs,
            'DurableOnly',
        );
    }

    protected override OnAfterSaveExecute(entity: BaseEntity, user: UserInfo, options: EntitySaveOptions, context: SaveContext): void {
        this.recordRLSMetadataMutationIfApplicable(entity, 'save');
        if (options.SkipEntityAIActions !== true)
            this.HandleEntityAIActions(entity, 'save', false, user); // NO AWAIT INTENTIONALLY
        if (options.SkipEntityActions !== true) {
            const filter = context.State['durableActionsEnlistedInTx'] === true ? 'NonDurableOnly' : undefined;
            this.HandleEntityActions(entity, 'save', false, user, options.OriginatingEntityActionIDs, filter); // NO AWAIT INTENTIONALLY
        }
    }

    protected override async OnSaveCompleted(entity: BaseEntity, saveSQLResult: SaveSQLResult, user: UserInfo, options: EntitySaveOptions, context: SaveContext): Promise<Record<string, unknown> | null> {
        // Run super.OnSaveCompleted (which handles ISA overlapping-subtype sibling
        // record-change propagation) in parallel with non-ambient geocoding — they
        // are independent (write to RecordChange and RecordGeoCode respectively).
        let geoResult: GeocodeResult | null = null;

        // Geocoding: outside an ambient/group transaction, await inline so the SP result
        // can be patched immediately. Inside an open transaction, defer external HTTP
        // geocoding I/O via RunAfterCommit so exclusive SQL X-locks are never held across
        // network round-trips (and rolled-back saves never call external geocoding APIs).
        let geoPromise: Promise<GeocodeResult | null> | null = null;
        if (context.State['geoSyncNeeded']) {
            if (this.IsCallerInAmbientTransaction()) {
                this.RunAfterCommit(async () => {
                    const deferredGeo = await GeoCodeSyncService.Instance.SyncIfChanged(entity, user).catch(e => {
                        const msg = e instanceof Error ? e.message : String(e);
                        LogError(`GenericDatabaseProvider: Geo sync failed for ${entity.EntityInfo.Name}: ${msg}`);
                        return null;
                    });
                    if (deferredGeo) {
                        const latField = entity.Fields.find(f => f.Name === '__mj_Latitude');
                        if (latField) {
                            latField.Value = deferredGeo.Latitude;
                            latField.ResetOldValue();
                        }
                        const lngField = entity.Fields.find(f => f.Name === '__mj_Longitude');
                        if (lngField) {
                            lngField.Value = deferredGeo.Longitude;
                            lngField.ResetOldValue();
                        }
                    }
                }, `GeoCodeSyncService(${entity.EntityInfo.Name})`);
            } else {
                geoPromise = GeoCodeSyncService.Instance.SyncIfChanged(entity, user).catch(e => {
                    const msg = e instanceof Error ? e.message : String(e);
                    LogError(`GenericDatabaseProvider: Geo sync failed for ${entity.EntityInfo.Name}: ${msg}`);
                    return null;
                });
            }
        }

        const superPromise = super.OnSaveCompleted(entity, saveSQLResult, user, options, context);
        let superPatches: Record<string, unknown> | null = null;

        // Await both in parallel when non-ambient geocoding is active
        if (geoPromise) {
            [superPatches, geoResult] = await Promise.all([superPromise, geoPromise]);
        } else {
            superPatches = await superPromise;
        }

        // Build patches: merge super's patches with geocoding lat/lng if available.
        // These patch the SP result row before finalizeSave() loads it into the entity,
        // ensuring the entity object has fresh coordinates without a re-query.
        if (geoResult) {
            const geoPatches: Record<string, unknown> = {
                __mj_Latitude: geoResult.Latitude,
                __mj_Longitude: geoResult.Longitude,
            };
            return superPatches ? { ...superPatches, ...geoPatches } : geoPatches;
        }

        return superPatches;
    }

    protected override async OnBeforeDeleteExecute(entity: BaseEntity, user: UserInfo, options: EntityDeleteOptions): Promise<void> {
        if (false === options?.SkipEntityActions)
            await this.HandleEntityActions(entity, 'delete', true, user, options?.OriginatingEntityActionIDs);
        if (false === options?.SkipEntityAIActions)
            await this.HandleEntityAIActions(entity, 'delete', true, user);
    }

    protected override OnAfterDeleteExecute(entity: BaseEntity, user: UserInfo, options: EntityDeleteOptions): void {
        if (false === options?.SkipEntityActions)
            this.HandleEntityActions(entity, 'delete', false, user, options?.OriginatingEntityActionIDs);
        if (false === options?.SkipEntityAIActions)
            this.HandleEntityAIActions(entity, 'delete', false, user);

        // Fire-and-forget: clean up RecordGeoCode rows for the deleted record
        if (entity.EntityInfo.SupportsGeoCoding) {
            this.cleanupGeoCodesForDeletedRecord(entity, user).catch(e => {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(`GenericDatabaseProvider: Geo cleanup failed for deleted ${entity.EntityInfo.Name}: ${msg}`);
            });
        }
    }

    /**
     * Delete RecordGeoCode rows associated with a deleted entity record.
     */
    private async cleanupGeoCodesForDeletedRecord(entity: BaseEntity, contextUser: UserInfo): Promise<void> {
        // The same canonical RecordID GeoCodeSyncService writes — a raw String(value) of an
        // upper-case GUID misses the lower-case row on PostgreSQL's case-sensitive compare (MJ#7316).
        const recordId = GeoCodeSyncService.BuildRecordID(entity);

        const rv = new RunView();
        const result = await rv.RunView({
            EntityName: 'MJ: Record Geo Codes',
            ExtraFilter: `EntityID='${entity.EntityInfo.ID}' AND RecordID='${EscapeSQLString(recordId)}'`,
            ResultType: 'entity_object'
        }, contextUser);

        if (result.Success && result.Results.length > 0) {
            for (const row of result.Results) {
                const geoRecord = row as unknown as BaseEntity;
                const deleted = await geoRecord.Delete();
                if (!deleted) {
                    LogError(`GenericDatabaseProvider: Failed to delete orphaned RecordGeoCode: ${geoRecord.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
            }
        }
    }

    /**************************************************************************/
    // PostProcessRows — Datetime Adjustment + Encryption Decryption
    /**************************************************************************/

    /**
     * Tracks pre-decryption normalized row arrays (binary -> base64, datetime adjusted, ciphertext
     * preserved) keyed by the post-decryption array returned from {@link PostProcessRows}.
     * Used by {@link PrepareRowsForCacheStorage} so local/Redis caches store ciphertext at rest.
     */
    private static readonly _preDecryptionRowsByResult = new WeakMap<readonly unknown[], Record<string, unknown>[]>();

    /**
     * Post-processes rows: first applies platform-specific datetime adjustments
     * via the virtual `AdjustDatetimeFields` hook, then handles field-level
     * decryption for encrypted fields.
     *
     * Subclasses should NOT override this method. Instead, override
     * `AdjustDatetimeFields` for platform-specific datetime corrections.
     */
    protected override async PostProcessRows(
        rows: Record<string, unknown>[],
        entityInfo: EntityInfo,
        user: UserInfo,
        options?: { preserveRestrictedApiCiphertext?: boolean; preserveAllCiphertext?: boolean },
    ): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0) return rows;

        // Step 0: binary columns → base64. Drivers return varbinary/bytea as byte arrays (Node
        // Buffers); BaseEntity, the caches and every transport hold binary values as base64
        // strings, so the conversion happens once, here, for every row a provider returns.
        // Applies to external entities too — their drivers return Buffers just the same.
        this.ConvertBinaryFieldsToBase64(rows, entityInfo.BinaryFields);

        // Step 1: Platform-specific datetime adjustment (virtual hook).
        // SKIP for external entities: AdjustDatetimeFields applies THIS provider's platform correction
        // (e.g. SQL Server appends 'Z' to compensate for how tedious marshals datetimes from the LOCAL
        // MJ database). External rows come from a different engine whose own driver already normalized
        // datetimes to proper Date objects — re-applying the local correction would double-shift them.
        const datetimeFields = entityInfo.DatetimeFields; // memoized on EntityInfo (was Fields.filter per query)
        let processedRows: Record<string, unknown>[] = rows;
        if (datetimeFields.length > 0 && !entityInfo.ExternalDataSourceID) {
            processedRows = await this.AdjustDatetimeFields(processedRows, datetimeFields, entityInfo);
        }

        // Step 2: Encryption decryption — memoized per EntityInfo (like DatetimeFields/BinaryFields)
        const encryptedFields = GenericDatabaseProvider.getEncryptedFields(entityInfo);
        if (encryptedFields.length === 0) return processedRows;

        // Preserve ciphertext-bearing normalized rows for cache storage BEFORE decrypting any fields.
        const ciphertextRowsForCache = processedRows.map(r => ({ ...r }));
        if (options?.preserveAllCiphertext) {
            const rawCiphertextRows = processedRows.map(r => ({ ...r }));
            GenericDatabaseProvider._preDecryptionRowsByResult.set(rawCiphertextRows, ciphertextRowsForCache);
            return rawCiphertextRows;
        }
        const decryptedRows = await this.decryptRowsForConsumer(
            processedRows,
            entityInfo,
            encryptedFields,
            user,
            Boolean(options?.preserveRestrictedApiCiphertext),
        );
        GenericDatabaseProvider._preDecryptionRowsByResult.set(decryptedRows, ciphertextRowsForCache);
        return decryptedRows;
    }

    /**
     * Decrypts encrypted fields on shallow row copies for an in-process or API consumer.
     * When `preserveRestrictedApiCiphertext` is `true`, fields with `AllowDecryptInAPI === false`
     * remain in their stored ciphertext form so API layers never decrypt-then-re-encrypt or
     * needlessly decrypt values destined for sentinel redaction.
     */
    private async decryptRowsForConsumer(
        rows: Record<string, unknown>[],
        entityInfo: EntityInfo,
        encryptedFields: EntityFieldInfo[],
        user: UserInfo | undefined,
        preserveRestrictedApiCiphertext: boolean,
    ): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0 || encryptedFields.length === 0) {
            return rows;
        }
        const fieldsToDecrypt = preserveRestrictedApiCiphertext
            ? encryptedFields.filter(f => f.AllowDecryptInAPI)
            : encryptedFields;
        if (fieldsToDecrypt.length === 0) {
            return rows.map(r => ({ ...r }));
        }

        const encryptionEngine = EncryptionEngine.Instance;
        await encryptionEngine.Config(false, user);

        return Promise.all(rows.map(async (row) => {
            const processedRow = { ...row };

            for (const field of fieldsToDecrypt) {
                const fieldValue = processedRow[field.Name];
                if (fieldValue === null || fieldValue === undefined || fieldValue === '') continue;

                const keyMarker = field.EncryptionKeyID ? encryptionEngine.GetKeyByID(field.EncryptionKeyID)?.Marker : undefined;
                if (typeof fieldValue === 'string' && encryptionEngine.IsEncrypted(fieldValue, keyMarker)) {
                    try {
                        const decryptedValue = await encryptionEngine.Decrypt(fieldValue, user);
                        processedRow[field.Name] = decryptedValue;
                    } catch (decryptError) {
                        // A key this install wasn't given (an app's own key) is configuration, not a
                        // fault: one warning per key, and the value stays encrypted.
                        if (IsEncryptionKeyUnavailable(decryptError)) {
                            ReportEncryptionKeyUnavailable(decryptError);
                            continue;
                        }
                        // Inactive rows (e.g., disabled template credentials seeded before activation)
                        // may hold placeholder ciphertext from another environment; preserve ciphertext without spamming error logs.
                        if (processedRow['IsActive'] === false || processedRow['IsActive'] === 0) {
                            continue;
                        }
                        const message = decryptError instanceof Error ? decryptError.message : String(decryptError);
                        LogError(
                            `Failed to decrypt field "${field.Name}" on entity "${entityInfo.Name}": ${message}. ` +
                            'The encrypted value will be returned unchanged.'
                        );
                    }
                }
            }

            return processedRow;
        }));
    }

    protected override PrepareRowsForCacheStorage(rows: unknown[], entityInfo?: EntityInfo): unknown[] {
        if (!rows || rows.length === 0) return rows;
        const preDecrypted = GenericDatabaseProvider._preDecryptionRowsByResult.get(rows);
        if (preDecrypted) {
            return preDecrypted;
        }
        if (entityInfo && GenericDatabaseProvider.getEncryptedFields(entityInfo).length > 0) {
            // Rows passed directly without PostProcessRows: returned as-is (LocalCacheManager's
            // server write gate rejects any row carrying plaintext on an encrypted column).
            return rows;
        }
        return rows;
    }

    protected override async MaterializeCachedRowsForCaller(
        rows: Record<string, unknown>[],
        entityInfo?: EntityInfo,
        contextUser?: UserInfo,
        preserveRestrictedApiCiphertext?: boolean,
    ): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0 || !entityInfo) {
            return rows;
        }
        const encryptedFields = GenericDatabaseProvider.getEncryptedFields(entityInfo);
        if (encryptedFields.length === 0) {
            return rows;
        }
        return this.decryptRowsForConsumer(
            rows,
            entityInfo,
            encryptedFields,
            contextUser ?? this.CurrentUser,
            Boolean(preserveRestrictedApiCiphertext),
        );
    }

    private static _encryptedFieldsCache = new WeakMap<EntityInfo, { fieldCount: number; fields: EntityFieldInfo[] }>();
    private static getEncryptedFields(entityInfo: EntityInfo): EntityFieldInfo[] {
        let entry = GenericDatabaseProvider._encryptedFieldsCache.get(entityInfo);
        if (!entry || entry.fieldCount !== entityInfo.Fields.length) {
            entry = {
                fieldCount: entityInfo.Fields.length,
                fields: entityInfo.Fields.filter((field) => field.Encrypt && field.EncryptionKeyID),
            };
            GenericDatabaseProvider._encryptedFieldsCache.set(entityInfo, entry);
        }
        return entry.fields;
    }

    /**
     * Public entry point to {@link PostProcessRows} for code that runs SQL outside the provider's
     * own read paths but returns entity rows — the transaction groups. Every row a provider hands
     * back must pass through here, so binary columns become base64, datetimes are adjusted and
     * encrypted fields are decrypted no matter which path saved the record.
     *
     * @param rows - Raw rows for `entityInfo`.
     * @param entityInfo - The entity the rows belong to.
     * @param contextUser - The user the rows are processed for (decryption runs as this user).
     * @returns The processed rows.
     */
    public async ProcessEntityRows(rows: Record<string, unknown>[], entityInfo: EntityInfo, contextUser?: UserInfo): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0) return rows;
        return this.PostProcessRows(rows, entityInfo, contextUser as UserInfo);
    }

    /**
     * Converts the byte-array values of an entity's binary fields to base64 strings, in place.
     *
     * Database drivers return `varbinary` / `binary` / `image` (SQL Server) and `bytea`
     * (PostgreSQL) columns as `Uint8Array`s (Node `Buffer`s). MemberJunction's representation of
     * a binary value above the provider is a base64 string, so it is JSON-safe for dirty tracking,
     * Record Changes, the RunView caches and every transport. Values that are already strings,
     * null or absent are left untouched, which makes the conversion idempotent.
     *
     * @param rows - Rows as returned by the driver; mutated in place.
     * @param binaryFields - The entity's binary fields (`EntityInfo.BinaryFields`).
     */
    protected ConvertBinaryFieldsToBase64(rows: Record<string, unknown>[], binaryFields: EntityFieldInfo[]): void {
        if (binaryFields.length === 0) return;
        for (const row of rows) {
            for (const field of binaryFields) {
                const value = row[field.Name];
                if (IsByteArray(value)) row[field.Name] = BytesToBase64(value);
            }
        }
    }

    /**
     * Converts every byte-array value in a set of rows to a base64 string, in place. For results
     * with no entity metadata, such as RunQuery and ad-hoc SQL, where binary columns can only be
     * recognised by value. See {@link ConvertBinaryFieldsToBase64}.
     *
     * @param rows - Rows as returned by the driver; mutated in place.
     */
    protected ConvertByteArrayValuesToBase64(rows: Record<string, unknown>[] | null | undefined): void {
        if (!rows) return;
        for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            for (const key of Object.keys(row)) {
                const value = row[key];
                if (IsByteArray(value)) row[key] = BytesToBase64(value);
            }
        }
    }

    /**************************************************************************/
    // PreProcessFieldsForSave — Field-Level Encryption Before Save
    /**************************************************************************/

    /**
     * Encrypts field values before saving to the database.
     *
     * This method handles field-level encryption for any entity with encrypted fields.
     * It is called by platform-specific providers (SQL Server, PostgreSQL) before
     * building their SQL parameters, ensuring encryption is handled generically.
     *
     * For each field marked with `Encrypt=true`:
     * - If `EncryptionKeyID` is null → throws an error (misconfiguration)
     * - If value is null/undefined → skips (nothing to encrypt)
     * - If value is the masked placeholder (`ENCRYPTED_SENTINEL`) → an update leaves the
     *   stored value in place (the field is removed from the map) and a create stores null
     * - If value is already encrypted → skips (prevents double-encryption)
     * - Otherwise → encrypts the value using the configured key
     *
     * @param entity The entity being saved
     * @param fieldValues Map of field info to current values — values are mutated in-place
     * @param contextUser User context for encryption operations
     * @param isNew True for a create; defaults to whether the entity is not yet saved
     * @throws Error if a field is marked for encryption but has no EncryptionKeyID configured
     * @throws Error if encryption fails (to prevent storing unencrypted sensitive data)
     */
    protected async EncryptFieldValuesForSave(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        contextUser?: UserInfo,
        isNew: boolean = !entity.IsSaved
    ): Promise<void> {
        // Lazy-load encryption engine only when needed
        let encryptionEngine: EncryptionEngine | null = null;

        for (const [field, value] of fieldValues) {
            if (!field.Encrypt) continue;

            // SECURITY: If field is marked for encryption but has no key, refuse to save.
            // This prevents silent storage of cleartext data in fields intended to be encrypted.
            if (!field.EncryptionKeyID) {
                throw new Error(
                    `Field "${field.Name}" on entity "${entity.EntityInfo.Name}" is marked for encryption ` +
                    `(Encrypt=true) but has no EncryptionKeyID configured. ` +
                    `Cannot save — refusing to store sensitive data without encryption. ` +
                    `Configure an encryption key for this field in the EntityField metadata.`
                );
            }

            if (value === null || value === undefined) continue;

            if (typeof value === 'string' && IsEncryptedSentinel(value)) {
                this.dropMaskedPlaceholder(fieldValues, field, isNew);
                continue;
            }

            // Lazy-load encryption engine on first encrypted field
            if (!encryptionEngine) {
                encryptionEngine = EncryptionEngine.Instance;
                await encryptionEngine.Config(false, contextUser);
            }

            // Only encrypt if the value is not already encrypted
            // This handles cases where values may already be encrypted (e.g., re-save scenarios)
            const keyMarker = encryptionEngine.GetKeyByID(field.EncryptionKeyID)?.Marker;
            if (!encryptionEngine.IsEncrypted(value, keyMarker)) {
                try {
                    const stringValue = typeof value === 'string' ? value : JSON.stringify(value);
                    const encryptedValue = await encryptionEngine.Encrypt(stringValue, field.EncryptionKeyID, contextUser);
                    fieldValues.set(field, encryptedValue);
                } catch (encryptError) {
                    // SECURITY: Never store unencrypted data in an encrypted field.
                    // Log the detailed error server-side for operators, but throw a
                    // generic message to prevent leaking infrastructure details
                    // (env var names, config paths, vault URLs) to API consumers.
                    const detail = encryptError instanceof Error ? encryptError.message : String(encryptError);
                    LogError(
                        `Encryption failed for field "${field.Name}" on entity "${entity.EntityInfo.Name}": ${detail}`
                    );
                    throw new Error(
                        `Failed to encrypt field "${field.Name}" on entity "${entity.EntityInfo.Name}". ` +
                        'The save operation has been aborted to prevent storing unencrypted sensitive data. ' +
                        'Check server logs for details.'
                    );
                }
            }
        }
    }

    /**
     * Keeps the masked placeholder out of the database: an update omits the field so the stored
     * value stays, and a create stores null.
     */
    private dropMaskedPlaceholder(fieldValues: Map<EntityFieldInfo, unknown>, field: EntityFieldInfo, isNew: boolean): void {
        if (isNew) {
            fieldValues.set(field, null);
        } else {
            fieldValues.delete(field);
        }
    }

    /**
     * Virtual hook for platform-specific datetime field adjustments.
     * Default implementation is a no-op (returns rows unchanged).
     *
     * SQL Server overrides this to correct datetime2/datetimeoffset/datetime
     * timezone interpretation issues in the mssql driver.
     * PostgreSQL does NOT need to override — PG timestamp types are timezone-aware natively.
     *
     * @param rows The data rows to process
     * @param datetimeFields Entity fields with TSType === Date
     * @param entityInfo The entity metadata
     * @returns The rows with datetime fields adjusted (or unchanged for default)
     */
    protected async AdjustDatetimeFields(
        rows: Record<string, unknown>[],
        datetimeFields: EntityFieldInfo[],
        entityInfo: EntityInfo,
    ): Promise<Record<string, unknown>[]> {
        return rows; // No-op by default — PG timestamps don't need adjustment
    }

    /**************************************************************************/
    // ExecuteSQLBatch — Default Batch Execution (Parallel Individual Queries)
    /**************************************************************************/

    /**
     * Executes multiple SQL queries and returns an array of result arrays, one per query.
     *
     * The default implementation runs queries in parallel using `Promise.all(ExecuteSQL(...))`.
     * Platform-specific providers can override for true multi-result-set batching:
     * - SQL Server: concatenates queries and uses a single mssql request with multiple recordsets
     * - PostgreSQL: could use pg pipeline or simple parallel execution
     *
     * @param queries Array of SQL query strings to execute
     * @param parameters Optional array of parameter arrays, one per query
     * @param options Optional batch execution options
     * @param contextUser Optional user context for logging/filtering
     * @returns Array of result arrays, one for each query
     */
    public async ExecuteSQLBatch(
        queries: string[],
        parameters?: unknown[][],
        options?: ExecuteSQLBatchOptions,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[][]> {
        const execOptions: ExecuteSQLOptions | undefined = options ? {
            description: options.description,
            ignoreLogging: options.ignoreLogging,
            isMutation: options.isMutation,
            ignoreAmbientTransaction: options.ignoreAmbientTransaction,
        } : undefined;

        const promises = queries.map((query, index) => {
            const queryParams = parameters?.[index];
            return this.ExecuteSQL<Record<string, unknown>>(query, queryParams, execOptions, contextUser);
        });

        return Promise.all(promises);
    }

    /**************************************************************************/
    // RenderViewWhereClause — View Template Rendering
    /**************************************************************************/

    /**************************************************************************/
    // InternalRunView — Shared View Execution Engine
    /**************************************************************************/

    /**
     * Returns the SQLDialect instance for this provider's platform.
     * Subclasses override to return the appropriate dialect (e.g. SQLServerDialect, PostgreSQLDialect).
     * Used by `PlatformBatchSeparator` to retrieve the correct batch separator token via
     * `@memberjunction/sql-dialect` rather than hardcoding platform strings.
     */
    protected getDialect(): SQLDialect | null {
        return null;
    }

    /**
     * The binder a RunView's row filter binds the user's values into (#5713), or null to keep them
     * literal. The default binds untyped named parameters with the dialect's placeholders (`$n` on
     * PostgreSQL); a provider with no dialect keeps literals. Providers override it to choose the
     * parameter type.
     */
    protected CreateRowFilterParameterBinder(startIndex: number = 0): RowFilterParameterCollector | null {
        const dialect = this.getDialect();
        if (!dialect) {
            return null;
        }
        return new RowFilterParameterCollector((index, value) => {
            const placeholder = dialect.Binding.ParameterPlaceholder(startIndex + index);
            return { Placeholder: placeholder, Parameter: new NamedQueryParameter(placeholder.startsWith('@') ? placeholder.slice(1) : placeholder, value) };
        });
    }

    /**
     * Runs several statements that all reference the same `parameters` (one RunView's data, count
     * and aggregate statements share its WHERE, row-filter parameters included). The default runs
     * each with the full list; SQL Server overrides it to send one batch that declares them once.
     */
    protected async ExecuteSQLBatchWithSharedParameters(
        queries: string[],
        parameters: RowFilterBoundParameter[],
        options?: ExecuteSQLBatchOptions,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[][]> {
        const execOptions: ExecuteSQLOptions | undefined = options ? {
            description: options.description,
            ignoreLogging: options.ignoreLogging,
            isMutation: options.isMutation,
            ignoreAmbientTransaction: options.ignoreAmbientTransaction,
        } : undefined;
        return Promise.all(queries.map(query => this.ExecuteSQL<Record<string, unknown>>(query, parameters, execOptions, contextUser)));
    }

    /**
     * Detects infrastructure-level connection errors (timeout, refused, pool closed)
     * as opposed to query-level errors (bad SQL, constraint violations).
     * Delegates to the dialect's driver-specific error classification, with a
     * fallback for POOL_CLOSED errors thrown by our own code.
     */
    protected isConnectionError(e: unknown): boolean {
        // Dialect-specific check (mssql ConnectionError, pg network codes, etc.)
        if (this.getDialect()?.IsConnectionError(e)) return true;

        // Our own pool-closed errors are not dialect-specific
        if (e instanceof Error) {
            const code = (e as { code?: string }).code ?? '';
            if (code === 'POOL_CLOSED') return true;
        }

        return false;
    }

    /**
     * Returns the batch separator token for the underlying database platform by delegating to
     * the SQLDialect instance returned by `getDialect()`.
     * SQL Server → `'GO'`, PostgreSQL → `''` (no separator needed).
     * Auto-injected as the default `batchSeparator` in `CreateSqlLogger`.
     */
    protected get PlatformBatchSeparator(): string {
        return this.getDialect()?.BatchSeparator() ?? '';
    }

    /**
     * Maximum number of parameters a CRUD stored procedure (`spCreate*`/`spUpdate*`/`spDelete*`)
     * may declare on this database platform before CodeGen must emit a JSON-arg shape instead.
     *
     * - SQL Server: `Infinity` — SS supports up to 2,100 parameters per procedure, far beyond
     *   any realistic CRUD sproc.
     * - PostgreSQL: `90` — PG's hard `FUNC_MAX_ARGS` ceiling is 100 (compiled into the server,
     *   not configurable on managed services like RDS/Aurora). 90 leaves headroom for column
     *   adds without flipping sproc shape unexpectedly.
     *
     * Used by the shared `useJsonArgShape` predicate (CodeGen + provider call-site) to decide
     * whether a given sproc should emit as typed-args + `_Clear` companions (today's shape) or
     * as a single-JSONB-arg sproc with key-presence tri-state semantics. See
     * [plans/json-arg-crud-sprocs.md](../../../plans/json-arg-crud-sprocs.md) and GitHub
     * issue #2552.
     */
    public get ProcedureParamLimit(): number {
        return Infinity;
    }

    /**
     * Returns true when CRUD sproc generation and call-construction for the
     * given entity + sproc verb should use a single JSON-arg shape (instead of
     * typed args + `_Clear` companions).
     *
     * Convenience wrapper around the pure `useJsonArgShape` helper, applying
     * this provider's `ProcedureParamLimit`. CodeGen and runtime call-sites
     * can invoke this via the provider instance to keep sproc emit and sproc
     * invocation in lockstep.
     */
    public UseJsonArgShape(entity: EntityInfo, sprocType: CRUDSprocType): boolean {
        return UseJsonArgShape(entity, sprocType, this.ProcedureParamLimit);
    }

    /**************************************************************************/
    // GenerateSaveSQL — Concrete Dialect-Driven Save Builder
    /**************************************************************************/

    /**
     * Per-field value transform applied before encryption + rendering. Each
     * provider owns its type-coercion rules:
     *
     * - SQL Server: `datetimeoffset → ISO string`; non-PK `uniqueidentifier`
     *   with `()` function-literal → `skip` (let DB default fire).
     * - PostgreSQL: `gen_random_uuid()`/`uuid_generate_v4()` → fresh UUID;
     *   `NOW()`/`CURRENT_TIMESTAMP` → `null` (let DB default fire); bool /
     *   binary / Date pass-throughs handled here.
     *
     * Returns `{ kind: 'use', value }` to bind the (possibly transformed)
     * value, or `{ kind: 'skip' }` to omit the field entirely.
     *
     * Runs in `GenerateSaveSQL` *before* `EncryptFieldValuesForSave` and
     * *before* `RenderSaveCallBinding`.
     */
    protected abstract CoerceSaveFieldValue(
        field: EntityFieldInfo,
        value: unknown,
        isUpdate: boolean,
    ): SaveCoercedValue;

    /**
     * Hex characters kept from the sha1 digest in {@link SaveCallVariableHash}. 12 hex = 48 bits:
     * expected sha1-prefix collisions across 120k distinct save calls (a cheese-scale MetadataSync
     * capture) fall from ~1.7 at 8 hex to ~3e-5, so `_n` disambiguation is a same-record safety net
     * rather than something a large capture exercises. SQL Server identifiers allow 128 characters;
     * `@CodeName_` plus 12 hex fits every generated name.
     */
    public static readonly SaveCallVariableHashLength = 12;

    private static readonly uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    /**
     * First {@link SaveCallVariableHashLength} hex of sha1(`${schema}.${table}|${pk values}`).
     * Dialect-agnostic identity of a save call so sqlLogging recaptures of an unchanged tree
     * are byte-identical. A random uuidv4 slice (previously only in
     * SQLServerDataProvider.RenderSaveCallBinding) made every MetadataSync recapture a 250 MB
     * diff and, inside a batched TransactionGroup, collided under the birthday paradox at
     * ~120k variables (loom #12 WP3 / F-D).
     *
     * sha1 is an identity hash here, not a security primitive: it only has to be stable and
     * well distributed. Key values are normalized first so the same record hashes the same
     * wherever its key came from: UUID-shaped strings are lower-cased (SQL Server returns
     * upper-case, PostgreSQL and hand-authored JSON are usually lower-case), Dates use
     * ISO-8601, null/undefined are empty. A create with no client-side PK therefore hashes
     * `schema.table|`, a per-table constant, and inside a group the `_n` ordinal is what
     * tells those inserts apart.
     */
    public static SaveCallVariableHash(schemaName: string, baseTable: string, pkValues: unknown[]): string {
        const pk = pkValues.map((v) => GenericDatabaseProvider.normalizeSaveCallKeyValue(v)).join('|');
        return createHash('sha1')
            .update(`${schemaName}.${baseTable}|${pk}`)
            .digest('hex')
            .slice(0, GenericDatabaseProvider.SaveCallVariableHashLength);
    }

    private static normalizeSaveCallKeyValue(value: unknown): string {
        if (value === null || value === undefined) {
            return '';
        }
        if (value instanceof Date) {
            return value.toISOString();
        }
        const text = String(value);
        return GenericDatabaseProvider.uuidShape.test(text.trim()) ? NormalizeUUID(text) : text;
    }

    /** Per transaction-group counts so the same hash twice in one batch gets `_hash_2`. */
    private _saveCallSuffixCounts = new WeakMap<object, Map<string, number>>();

    /**
     * Variable suffix for DECLARE/SET (or any named-local dialect) in a save call.
     *
     * Naming contract: `_<12 lowercase hex>` from
     * `sha1(\`${schema}.${table}|${normalized pk values joined by |}\`)`, plus an optional
     * `_<n>` with n ≥ 2 when that hash repeats inside one `TransactionGroup`
     * (`_abc123456789`, `_abc123456789_2`, …). Outside a group there is no ordinal: each
     * `Save()` is its own batch, or the SQL logger separates redeclarations. `mj sync push`
     * captures put a batch separator after every statement; threshold-mode sessions (Explorer
     * logging, `mj sync watch`) concatenate saves into one batch, so `SqlLoggingSessionImpl`
     * emits the separator before any statement that would redeclare a name already declared in
     * the current batch. Either way equal suffixes never share a scope.
     *
     * Inside a `BatchedSubmit` group the ordinal is load-bearing: two items whose hashes
     * repeat (same record twice, or PK-less inserts) would otherwise declare the same locals in
     * one batch. `SQLServerTransactionGroup.scopeItemVariables` also appends `_mjb<i>` per item.
     *
     * Ordinals are consumed at RENDER time, not at submit. An item whose SQL is regenerated
     * (the transaction-variables path re-renders `Use` items in `HandleSubmit`) carries `_n`
     * for a record rendered once before — deterministic run to run, but "same record → same
     * suffix" holds only for items rendered exactly once.
     *
     * SQL Server's RenderSaveCallBinding consumes this; PostgreSQL positional/json-arg
     * bindings do not name locals today but share the same GenerateSaveSQL orchestrator.
     */
    protected allocateSaveCallSuffixForPk(
        group: object | null | undefined,
        schemaName: string,
        baseTable: string,
        pkValues: unknown[],
    ): string {
        const hash = GenericDatabaseProvider.SaveCallVariableHash(schemaName, baseTable, pkValues);
        if (!group) {
            return `_${hash}`;
        }
        let counts = this._saveCallSuffixCounts.get(group);
        if (!counts) {
            counts = new Map();
            this._saveCallSuffixCounts.set(group, counts);
        }
        const n = (counts.get(hash) ?? 0) + 1;
        counts.set(hash, n);
        return n === 1 ? `_${hash}` : `_${hash}_${n}`;
    }

    protected allocateSaveCallSuffix(entity: BaseEntity): string {
        const pkValues = entity.PrimaryKey?.KeyValuePairs?.map((p) => p.Value) ?? [];
        return this.allocateSaveCallSuffixForPk(
            entity.TransactionGroup,
            entity.EntityInfo.SchemaName,
            entity.EntityInfo.BaseTable,
            pkValues,
        );
    }

    /**
     * Renders the dialect-specific parameter binding for a save call.
     * Returns a discriminated `SaveCallBinding` the orchestrator treats as
     * opaque — the same provider's `WrapSaveCallForResult` /
     * `WrapSaveCallWithRecordChange` pattern-match the variant.
     *
     * `fieldValues` is the post-coercion, post-encryption map from
     * `GenerateSaveSQL`. Iteration order matters for PostgreSQL positional
     * binding — Map iteration follows insertion order, which the
     * orchestrator preserves.
     */
    protected abstract RenderSaveCallBinding(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        isUpdate: boolean,
        spName: string,
    ): SaveCallBinding;

    /**
     * Builds the dialect-quoted, comma-separated column list for {@link EntityInfo.DatestampReturnFields}
     * (primary key column(s) followed by `__mj_CreatedAt` and `__mj_UpdatedAt`) using {@link QuoteIdentifier}.
     *
     * Examples:
     * - SQL Server: `[ID], [__mj_CreatedAt], [__mj_UpdatedAt]`
     * - PostgreSQL: `"ID", "__mj_CreatedAt", "__mj_UpdatedAt"`
     */
    protected GetDatestampSelectColumnsSQL(entityInfo: EntityInfo): string {
        const fields = entityInfo.DatestampReturnFields ?? entityInfo.PrimaryKeys ?? [];
        return fields.map((f) => this.QuoteIdentifier(f.Name)).join(', ');
    }

    /**
     * Resolves the compile-time vs. effective runtime {@link SaveReturnContext} for a save operation.
     *
     * Centralizes the `SaveReturnMode` decision logic in `GenericDatabaseProvider` so dialect providers
     * (`SQLServerDataProvider`, `PostgreSQLDataProvider`, and future providers) never duplicate the
     * rules for:
     * - `spReturnMode`: the return shape compiled into the stored procedure / function (`EntityInfo.SaveReturnMode`).
     * - `effectiveReturnMode`: the return shape requested for this call (`options?.SaveReturnMode ?? spReturnMode`).
     * - `needsDatestampProjection`: `true` when the compiled routine returns the full row (`spReturnMode === 'full'`)
     *   but the caller requested `'datestamps_only'` at runtime, requiring the provider to project the result down
     *   to `datestampSelectColumnsSQL` before wire transmission.
     */
    protected ResolveSaveReturnContext(
        entity: BaseEntity,
        options?: EntitySaveOptions,
        isNewRecord?: boolean,
    ): SaveReturnContext {
        const isCreate = isNewRecord ?? !entity.IsSaved;
        const spReturnMode = entity.EntityInfo.SaveReturnMode ?? 'full';
        const effectiveReturnMode = options?.SaveReturnMode ?? spReturnMode;
        const spReturnsDatestampsOnly = IsDatestampsOnlyReturnMode(spReturnMode, isCreate);
        const effectiveReturnsDatestampsOnly = IsDatestampsOnlyReturnMode(effectiveReturnMode, isCreate);
        const needsDatestampProjection = !spReturnsDatestampsOnly && effectiveReturnsDatestampsOnly;
        const datestampSelectColumnsSQL = this.GetDatestampSelectColumnsSQL(entity.EntityInfo);
        const routineSelectColumnsSQL = needsDatestampProjection ? datestampSelectColumnsSQL : '*';
        const finalSelectColumnsSQL = effectiveReturnsDatestampsOnly ? datestampSelectColumnsSQL : '*';
        return {
            spReturnMode,
            effectiveReturnMode,
            spReturnsDatestampsOnly,
            needsDatestampProjection,
            datestampSelectColumnsSQL,
            routineSelectColumnsSQL,
            finalSelectColumnsSQL,
        };
    }

    /**
     * Wraps the bare SP-call binding with the dialect's result-capture
     * pattern. SQL Server emits `DECLARE @ResultTable + INSERT INTO @ResultTable EXEC + SELECT * FROM @ResultTable`;
     * PostgreSQL emits the bare `SELECT * FROM schema."fn"(...)`.
     */
    protected abstract WrapSaveCallForResult(
        binding: SaveCallBinding,
        entity: BaseEntity,
        spName: string,
        options?: EntitySaveOptions,
        returnContext?: SaveReturnContext,
    ): SaveSQLFragment;

    /**
     * Projects a save call's result set down to {@link SaveReturnContext.datestampSelectColumnsSQL}
     * when a caller requests `SaveReturnMode: 'datestamps_only'` at runtime on an entity whose
     * compiled stored procedure / function returns the full row (`returnContext.needsDatestampProjection === true`).
     *
     * - SQL Server captures `EXEC` into `DECLARE @ResultTable TABLE (...)` and emits
     *   `SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM @ResultTable;`.
     * - PostgreSQL emits `SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM schema."fn"(...)`.
     */
    protected abstract ProjectSaveCallToDatestamps(
        binding: SaveCallBinding,
        entity: BaseEntity,
        spName: string,
        returnContext: SaveReturnContext,
    ): SaveSQLFragment;

    /**
     * Wraps an already-result-captured save SQL with the dialect's
     * record-change emission. SQL Server inlines `EXEC spCreateRecordChange_Internal`
     * after the result table; PostgreSQL emits a CTE chain with
     * `INSERT INTO "RecordChange" ... RETURNING`.
     *
     * Orchestrator only calls this when `ShouldTrackRecordChanges` is true
     * and `BuildRecordChangePayload` returned a non-null payload.
     */
    protected abstract WrapSaveCallWithRecordChange(
        saveSQL: SaveSQLFragment,
        binding: SaveCallBinding,
        payload: RecordChangePayload,
        entity: BaseEntity,
        options?: EntitySaveOptions,
        returnContext?: SaveReturnContext,
    ): SaveSQLFragment;

    /**
     * Optional replay form of a CREATE for the SQL log only (never executed). Dialects that
     * record saves for migration replay (SQL Server's Metadata_Sync migrations) override
     * this to emit a create-or-update guarded on the primary key, so replaying the
     * recording on a database that already holds the row converges instead of failing
     * (MemberJunction/MJ#4503). Default: no replay form, the plain save SQL is logged.
     */
    protected RenderReplaySaveSQL(
        _binding: SaveCallBinding,
        _entity: BaseEntity,
        _fieldValues: Map<EntityFieldInfo, unknown>,
    ): string | undefined {
        return undefined;
    }

    /**
     * Optional replay form of an UPDATE for the SQL log only (never executed). Receives just the
     * fields this save CHANGED. A recording that carried the whole row would, on replay, overwrite
     * every column of the target row with the recording database's values — including settings a
     * deploying application tuned on purpose (an MJ metadata sync that only flipped
     * `AllowUserSearchAPI` on 'MJ: Content Items' also reset that consumer's
     * `TrustServerCacheCompletely`). Dialects whose update procs keep unpassed columns override
     * this. Default: no replay form, the plain save SQL is logged.
     */
    protected RenderReplayUpdateSQL(
        _binding: SaveCallBinding,
        _entity: BaseEntity,
        _changedFieldValues: Map<EntityFieldInfo, unknown>,
    ): string | undefined {
        return undefined;
    }

    /** The entries of a save's parameter map whose fields this save actually changed. */
    private changedFieldValues(
        entity: BaseEntity,
        fieldValues: Map<EntityFieldInfo, unknown>,
        dirtyFields?: ReadonlySet<EntityFieldInfo>,
    ): Map<EntityFieldInfo, unknown> {
        const changed = new Map<EntityFieldInfo, unknown>();
        for (const [f, value] of fieldValues) {
            const isDirty = dirtyFields ? dirtyFields.has(f) : !!entity.GetFieldByName(f.Name)?.Dirty;
            if (isDirty) changed.set(f, value);
        }
        return changed;
    }

    /**
     * Concrete implementation of the abstract save-SQL builder defined on
     * `DatabaseProviderBase`. Iterates fields via the single `IsSPParameter`
     * predicate, applies provider-specific value coercion, encrypts, then
     * delegates parameter binding, result-capture wrapping, and record-change
     * wrapping to abstract hooks the provider subclass implements.
     *
     * See `plans/sp-save-builder-generic-layer-refactor.md` (rev 4) for
     * the design and the rev-3 lesson that motivated this shape.
     */
    protected override async GenerateSaveSQL(
        entity: BaseEntity,
        isNew: boolean,
        user: UserInfo,
        options?: EntitySaveOptions,
    ): Promise<SaveSQLResult> {
        const isUpdate = !isNew;
        const spName = this.GetCreateUpdateSPName(entity, isNew);

        // 1. Iterate fields, apply IsSPParameter + PK rules, coerce values.
        const fieldValueMap = new Map<EntityFieldInfo, unknown>();
        const dirtyFields = isUpdate ? new Set<EntityFieldInfo>() : undefined;
        for (const f of entity.EntityInfo.Fields) {
            if (!f.IsSPParameter(isUpdate)) continue;

            // PK-on-UPDATE: SP signature includes the PK, but the provider's
            // binding renderer tail-appends it from `entity.PrimaryKey.KeyValuePairs`
            // to avoid duplicate DECLARE/SET. Skip here.
            if (isUpdate && f.IsPrimaryKey) continue;

            // Resolve the EntityField instance once and read its Value directly. This is a
            // framework-internal read for SQL parameter building, so it deliberately bypasses
            // entity.Get(), which would assert active status (deprecation warning / disabled throw)
            // for what is NOT user use of the field. (EntityField.Value itself never asserts.)
            const theField = entity.GetFieldByName(f.Name);

            // Not-loaded fields (the hydration source omitted them — e.g. field-security
            // stripping) are OMITTED from the SP call entirely: every generated param has a
            // default, the update procs' ISNULL(@p, [Col]) merge preserves the stored value,
            // and the create procs substitute the column default. Skipping here also
            // suppresses the _Clear companion, which RenderSaveCallBinding derives from the
            // fieldValueMap this loop builds — so a not-loaded nullable field can never be
            // wiped to NULL by its own construction state.
            if (theField?.NotLoaded) continue;

            // Field security on INSERT: a field this user may not create is omitted so the
            // column takes its database default. Distinct from NotLoaded — the value here is
            // real, it is simply not one this user is permitted to supply — which is why the
            // flag is separate and why validation still ran against it normally.
            if (!isUpdate && theField?.CreateSuppressed) continue;

            const rawValue = theField?.Value;

            // PK-on-CREATE with no explicit value: omit so the SP default fires.
            const isPKOnCreate = !isUpdate && f.IsPrimaryKey && !f.AutoIncrement;
            if (isPKOnCreate && (rawValue === null || rawValue === undefined)) continue;

            const coerced = this.CoerceSaveFieldValue(f, rawValue, isUpdate);
            if (coerced.kind === 'skip') continue;
            fieldValueMap.set(f, coerced.value);
            if (dirtyFields && theField?.Dirty) {
                dirtyFields.add(f);
            }
        }

        // 2. On normal UPDATEs where DeltaUpdates is enabled, the entity's spUpdate is CodeGen-generated,
        //    and at least one field is dirty, pass ONLY the dirty fields (plus the PK appended by
        //    RenderSaveCallBinding) to the stored procedure / function so untouched columns default to NULL
        //    and retain their stored database values via ISNULL(@Param, [Col]) / COALESCE(p_param, "Col").
        //    Provider-wide DeltaUpdates=false, forced saves (IgnoreDirtyState), ReplayOnly saves, and
        //    entities with custom spUpdate implementations keep the full-row parameter map.
        const useDeltaUpdate =
            this.DeltaUpdates &&
            isUpdate &&
            !options?.IgnoreDirtyState &&
            !options?.ReplayOnly &&
            entity.EntityInfo.spUpdateGenerated &&
            (dirtyFields?.size ?? 0) > 0;
        const effectiveFieldValueMap = useDeltaUpdate
            ? this.changedFieldValues(entity, fieldValueMap, dirtyFields)
            : fieldValueMap;

        // 3. Encrypt — between coercion and rendering, mutates the map in place.
        await this.EncryptFieldValuesForSave(entity, effectiveFieldValueMap, user, isNew);

        // 4. Render the provider-specific binding.
        const binding = this.RenderSaveCallBinding(entity, effectiveFieldValueMap, isUpdate, spName);

        // 4. Resolve SaveReturnContext and wrap with result capture.
        //    `unprojectedSaveSQL` is the bare SP/function call (kept for `simpleSQL` fallback so
        //    SQL logging / migration replay never gets polluted with runtime datestamp projection wrappers).
        //    When `returnContext.needsDatestampProjection` is true, `ProjectSaveCallToDatestamps`
        //    projects the executed result down to `datestampSelectColumnsSQL`.
        const returnContext = this.ResolveSaveReturnContext(entity, options, !isUpdate);
        const unprojectedSaveSQL = this.WrapSaveCallForResult(binding, entity, spName, undefined, {
            ...returnContext,
            effectiveReturnMode: returnContext.spReturnMode,
            needsDatestampProjection: false,
            routineSelectColumnsSQL: '*',
            finalSelectColumnsSQL: returnContext.spReturnsDatestampsOnly ? returnContext.datestampSelectColumnsSQL : '*',
        });
        const baseSaveSQL = returnContext.needsDatestampProjection
            ? this.ProjectSaveCallToDatestamps(binding, entity, spName, returnContext)
            : unprojectedSaveSQL;
        let saveSQL = baseSaveSQL;
        // A CREATE's logged form is guarded on the primary key so a migration replay of
        // the recording converges on a database that already holds the row (#4503). An
        // UPDATE's logged form carries only the fields this save changed, so a replay never
        // resets the target's other columns. A forced save (IgnoreDirtyState, e.g. MetadataSync's
        // `alwaysPush`) asked to re-impose the whole row, so it keeps the full-row form. Dialects
        // without a replay form log the plain save SQL.
        // Computed lazily and memoized so saves with SQL logging off skip replay/literal rendering.
        let cachedSimpleSQL: string | undefined;
        const computeSimpleSQL = (): string => {
            if (cachedSimpleSQL === undefined) {
                const replaySQL = isNew
                    ? this.RenderReplaySaveSQL(binding, entity, effectiveFieldValueMap)
                    : options?.IgnoreDirtyState
                      ? undefined
                      : this.RenderReplayUpdateSQL(
                            binding,
                            entity,
                            useDeltaUpdate
                                ? effectiveFieldValueMap
                                : this.changedFieldValues(entity, effectiveFieldValueMap, dirtyFields),
                        );
                // A statement that runs with parameters is logged in its literal form, which replays alone.
                cachedSimpleSQL = replaySQL ?? unprojectedSaveSQL.literalSQL ?? unprojectedSaveSQL.sql;
            }
            return cachedSimpleSQL;
        };

        // 5. Optionally wrap with record-change emission.
        let overlappingChangeData: { changesJSON: string; changesDescription: string } | undefined;
        // Per-save suppression: a high-volume machine writer (integration sync) opts out of the
        // audit row for ITS writes only — the entity keeps TrackRecordChanges for everyone else.
        if (this.ShouldTrackRecordChanges(entity.EntityInfo) && options?.SkipRecordChanges !== true) {
            const snapshotFromRow = this.BuildsFullRecordJSONFromResultRow(entity, returnContext);
            const { NewData: newData, OldData: oldData } = await this.BuildRecordChangeSnapshots(entity, isUpdate, user, snapshotFromRow);

            const payload = this.BuildRecordChangePayload(
                newData,
                oldData,
                '',
                entity.EntityInfo,
                isNew ? 'Create' : 'Update',
                user,
                entity.RestoreContext,
                "'",
                entity.CloneContext,
                snapshotFromRow,
                entity.SyncContext,
            );
            if (payload) {
                // ISA propagation hook: reuse the diff already computed by BuildRecordChangePayload
                // for SS subtype propagation without running DiffObjects + JSON.stringify twice.
                if (isUpdate && oldData && payload.changesJSON) {
                    overlappingChangeData = {
                        changesJSON: payload.changesJSON,
                        changesDescription: payload.changesDescription,
                    };
                }
                saveSQL = this.WrapSaveCallWithRecordChange(saveSQL, binding, payload, entity, options, returnContext);
            }
        }

        const result: SaveSQLResult = {
            fullSQL: saveSQL.sql,
            get simpleSQL(): string {
                return computeSimpleSQL();
            },
            parameters: saveSQL.parameters ?? null,
        };
        if ('literalSQL' in saveSQL) {
            Object.defineProperty(result, 'literalSQL', {
                enumerable: true,
                configurable: true,
                get(): string | undefined {
                    return saveSQL.literalSQL;
                },
            });
        }
        if (overlappingChangeData) {
            (result as unknown as { extraData: Record<string, unknown> }).extraData = { overlappingChangeData };
        }
        return result;
    }

    /**
     * True when the dialect builds this save's Record Change `FullRecordJSON` in SQL from the row the
     * save returned, instead of serializing the payload's snapshot. That row is what the database
     * stored, including columns another writer changed after this object was loaded, so the snapshot
     * cannot go stale. The base implementation never does; a dialect that can overrides this and
     * renders the snapshot in `WrapSaveCallWithRecordChange` under the same conditions.
     */
    protected BuildsFullRecordJSONFromResultRow(_entity: BaseEntity, _returnContext: SaveReturnContext): boolean {
        return false;
    }

    /**
     * The old and new snapshots a save's Record Change is built from. The audit trail stores
     * whole payloads and projects them per reader, so both snapshots describe the whole record
     * whoever saves it.
     *
     * - **A user denied nothing** (unrestricted and system-user saves): the object's own values.
     *   No query, even when the object was loaded without some columns.
     * - **A restricted user's update** (their object never holds the fields they cannot read):
     *   the stored values of those fields are read once and the snapshots are widened with them.
     *   The diff is unchanged, because a field the object never held has the same stored value
     *   on both sides.
     * - **Create**: there is no stored row yet. A field the INSERT omits because the user may
     *   not supply it is left out rather than recorded with a value the record never got.
     *
     * With `snapshotFromRow` (see {@link BuildsFullRecordJSONFromResultRow}) the snapshots feed only
     * the diff, so a restricted user's update reads stored values only for the fields their object
     * wrote without having read them.
     *
     * The read runs on the save's connection: inside an open transaction it reads that
     * transaction's state. A save queued in a transaction group is generated when `Save()` is
     * called, so its snapshot reflects the row as of then — the same moment the object's own
     * old values describe.
     */
    protected async BuildRecordChangeSnapshots(
        entity: BaseEntity,
        isUpdate: boolean,
        user: UserInfo,
        snapshotFromRow: boolean = false,
    ): Promise<RecordChangeSnapshots> {
        if (!isUpdate) {
            return CreateSnapshots(entity);
        }
        const narrow: RecordChangeSnapshots = {
            NewData: StripHiddenSnapshotFields(entity.EntityInfo.Name, entity.GetAll(false)) ?? {},
            OldData: StripHiddenSnapshotFields(entity.EntityInfo.Name, entity.GetAll(true)),
        };
        // When the dialect builds FullRecordJSON from the returned row, the snapshots feed only the
        // diff, which needs a stored value only for a field the object wrote without having read it.
        const allLacking = FieldsLackingStoredValue(entity, user);
        const lacking = snapshotFromRow ? FieldsWrittenWithoutStoredValue(entity, allLacking) : allLacking;
        if (lacking.size === 0) {
            return narrow;
        }
        const storedRow = await this.ReadStoredRowForRecordChange(entity, user, lacking);
        return storedRow ? WidenUpdateSnapshots(entity, narrow, storedRow, lacking) : narrow;
    }

    /**
     * Connections a save's SQL is being generated for, by entity object: the transaction a
     * transaction group runs its items on. Set only for the duration of
     * {@link GenerateSaveSQLReadingOn}.
     */
    private readonly _snapshotConnections = new WeakMap<BaseEntity, object>();

    /**
     * Generates a save's SQL with any stored-row read its Record Change snapshot needs run on
     * `connectionSource`. A transaction group that regenerates an item's SQL while its own
     * transaction is open passes that transaction, so the read sees the group's earlier writes and
     * never waits on the locks the group itself holds.
     */
    protected async GenerateSaveSQLReadingOn(entity: BaseEntity, isNew: boolean, user: UserInfo, connectionSource?: object): Promise<SaveSQLResult> {
        if (!connectionSource) {
            return this.GenerateSaveSQL(entity, isNew, user);
        }
        this._snapshotConnections.set(entity, connectionSource);
        try {
            return await this.GenerateSaveSQL(entity, isNew, user);
        } finally {
            this._snapshotConnections.delete(entity);
        }
    }

    /** Full-width delete snapshots captured by {@link Delete}, consumed by `GenerateDeleteSQL`. */
    private readonly _deleteSnapshots = new WeakMap<BaseEntity, Record<string, unknown>>();

    /**
     * Deletes a record. Before the shared orchestration runs, a restricted user's delete reads the
     * stored values of the fields their object never held, so the delete's `FullRecordJSON` — the
     * snapshot a deleted record is restored from — is full width. `GenerateDeleteSQL` is
     * synchronous, so the snapshot is captured here and handed to it through
     * {@link RecordChangeDeleteSnapshot}. A user denied nothing costs no extra query.
     */
    public override async Delete(entity: BaseEntity, options: EntityDeleteOptions, user: UserInfo): Promise<boolean> {
        const captured = await this.captureDeleteSnapshot(entity, options, user);
        try {
            const deleted = await super.Delete(entity, options, user);
            if (deleted) {
                this.recordRLSMetadataMutationIfApplicable(entity, 'delete');
            }
            return deleted;
        } finally {
            if (captured) this._deleteSnapshots.delete(entity);
        }
    }

    /**
     * Stores the delete snapshot when it differs from the object's own values: widened to full
     * width for a restricted user, and with encrypted fields in their encrypted form. True when it
     * stored one.
     */
    private async captureDeleteSnapshot(entity: BaseEntity, options: EntityDeleteOptions | undefined, user: UserInfo): Promise<boolean> {
        if (!this.ShouldTrackRecordChanges(entity.EntityInfo) || options?.SkipRecordChanges === true || options?.ReplayOnly === true) {
            return false;
        }
        if (!entity.IsSaved || entity.EntityInfo.ExternalDataSourceID) {
            return false; // the orchestration refuses these; nothing to snapshot
        }
        const widened = await this.widenedDeleteSnapshot(entity, user);
        const hiddenSnapshotFields = GetAlwaysHiddenSnapshotFields(entity.EntityInfo.Name);
        const encryptedFields = EncryptedFieldsIncludingInherited(entity.EntityInfo);
        if (!widened && encryptedFields.length === 0 && hiddenSnapshotFields.size === 0) {
            return false;
        }
        const baseSnapshot = StripHiddenSnapshotFields(entity.EntityInfo.Name, widened ?? entity.GetAll(true)) ?? {};
        this._deleteSnapshots.set(entity, await this.encryptSnapshotFields(baseSnapshot, entity, user));
        return true;
    }

    /** The full-width delete snapshot for a user whose object lacks stored values, else null. */
    private async widenedDeleteSnapshot(entity: BaseEntity, user: UserInfo): Promise<Record<string, unknown> | null> {
        const lacking = FieldsLackingStoredValue(entity, user);
        if (lacking.size === 0) {
            return null;
        }
        const storedRow = await this.ReadStoredRowForRecordChange(entity, user, lacking);
        return storedRow ? WidenDeleteSnapshot(entity, entity.GetAll(true), storedRow, lacking) : null;
    }

    /**
     * A copy of `snapshot` with each encrypted field's clear value encrypted as a save stores it,
     * so a restore from the snapshot gives the value back. When encryption fails the clear values
     * stay in the copy, and the Record Change masks them.
     */
    private async encryptSnapshotFields(snapshot: Record<string, unknown>, entity: BaseEntity, user: UserInfo): Promise<Record<string, unknown>> {
        const fieldValues = new Map<EntityFieldInfo, unknown>();
        for (const f of EncryptedFieldsIncludingInherited(entity.EntityInfo)) {
            if (f.Name in snapshot) fieldValues.set(f, snapshot[f.Name]);
        }
        if (fieldValues.size === 0) {
            return snapshot;
        }
        try {
            await this.EncryptFieldValuesForSave(entity, fieldValues, user, false);
        } catch (e) {
            LogError(`Record Change snapshot of ${entity.EntityInfo.Name}: encrypted fields are masked because encryption failed: ${e instanceof Error ? e.message : String(e)}`);
            return snapshot;
        }
        const encrypted = { ...snapshot };
        for (const [f, v] of fieldValues) {
            encrypted[f.Name] = v;
        }
        return encrypted;
    }

    /**
     * The record snapshot a delete's Record Change carries: the full-width snapshot {@link Delete}
     * captured, else `narrow` (the object's own values, which are already full width whenever no
     * snapshot was needed).
     */
    protected RecordChangeDeleteSnapshot(entity: BaseEntity, narrow: Record<string, unknown>): Record<string, unknown> {
        // Optional chaining: a provider built without running its constructor (a test host made
        // with Object.create) has no snapshot map, and then there is nothing captured.
        return this._deleteSnapshots?.get(entity) ?? narrow;
    }

    /**
     * Reads the stored values of `columns` — the fields a snapshot lacks — for a Record Change
     * snapshot. Provider-internal: no row-level filter and no field-security check, because the
     * payload is stored unprojected and projected for each reader. The row gets the same
     * post-processing as a `Load` (binary to base64, datetime adjustment, decryption,
     * fixed-width trimming). Runs on the connection the save is generated for when one was named
     * ({@link GenerateSaveSQLReadingOn}), else on the save's usual connection. Kept out of the SQL
     * log, which records the save itself.
     */
    protected async ReadStoredRowForRecordChange(entity: BaseEntity, user: UserInfo, columns: ReadonlySet<string>): Promise<Record<string, unknown> | null> {
        const entityInfo = entity.EntityInfo;
        const pkClause = this.BuildParameterizedPrimaryKeyWhereClause(entityInfo, entity.PrimaryKey);
        const selectList = [...columns].map(name => this.QuoteIdentifier(name)).join(', ');
        const sql = `SELECT ${selectList} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${pkClause.whereClause}`;
        const options: ExecuteSQLOptions = {
            description: `Record Change snapshot of ${entityInfo.Name}`,
            ignoreLogging: true,
            connectionSource: this._snapshotConnections?.get(entity),
        };
        const rawRows = await this.ExecuteSQL<Record<string, unknown>>(
            sql,
            pkClause.parameters.length > 0 ? pkClause.parameters : undefined,
            options,
            user,
        );
        const rows = await this.PostProcessRows(rawRows, entityInfo, user);
        if (!rows || rows.length === 0) {
            return null;
        }
        return this.TrimFixedWidthValues(entityInfo, rows[0]);
    }

    /**
     * Builds a platform-specific pagination clause.
     * SQL Server: `OFFSET X ROWS FETCH NEXT Y ROWS ONLY`
     * PostgreSQL: `LIMIT Y OFFSET X`
     */
    protected abstract BuildPaginationSQL(maxRows: number, startRow: number): string;

    /**
     * Builds a platform-specific TOP/LIMIT clause for non-paginated row limits.
     * SQL Server: `TOP N`; PostgreSQL returns empty (uses LIMIT via BuildPaginationSQL).
     * Default: returns empty string. SQL Server overrides.
     */
    protected BuildTopClause(_maxRows: number): string {
        return '';
    }

    /**
     * Builds a platform-specific non-paginated row limit clause appended at end of query.
     * SQL Server: returns '' (already handled by TOP in SELECT clause).
     * PostgreSQL: returns `LIMIT N`.
     * Default: returns empty string. PG overrides.
     */
    protected BuildNonPaginatedLimitSQL(_maxRows: number): string {
        return '';
    }

    /**
     * Builds the `SELECT COUNT(*) AS TotalRowCount FROM ...` SQL used to compute the total
     * row count for paginated views. Returns `null` when the view isn't row-limited (no count
     * query needed).
     *
     * Two PG-parity details this method encapsulates — both caught real regressions:
     *
     * 1. **When to emit the count query.** Returns non-null whenever rows are being limited
     *    — either explicit pagination or MaxRows/UserViewMaxRows. Earlier code keyed off
     *    `topSQL.length > 0`, which was SQL-Server-specific: PG's `BuildTopClause` returns
     *    empty (PG uses `LIMIT` appended at end via `BuildNonPaginatedLimitSQL`, not `TOP`
     *    in the SELECT). So the old condition missed every PG case where MaxRows was set
     *    without explicit StartRow — Explorer's Entity list was one such case and showed
     *    "100 of 100" (no pagination) instead of "100 of 299".
     *
     * 2. **Quote the alias via `QuoteIdentifier`.** PostgreSQL folds unquoted column aliases
     *    to lowercase, so `AS TotalRowCount` returns a row keyed `totalrowcount` on PG. The
     *    caller reads `countResult[0].TotalRowCount` (PascalCase) and gets `undefined` — the
     *    count falls back to `retData.length` (the page size), so pagination breaks silently.
     *    SQL Server is case-insensitive so it worked unquoted there. Quoting via
     *    `QuoteIdentifier` produces `"TotalRowCount"` on PG and `[TotalRowCount]` on SQL
     *    Server — both preserve case.
     */
    /**
     * Determines whether a count query can be safely executed against the entity's physical
     * `BaseTable` instead of the generated `BaseView`.
     *
     * Generated `BaseView`s only `LEFT OUTER JOIN` related lookup tables on single-row primary
     * keys and do not alter row cardinality. When 100% of columns referenced in `whereSQL`
     * are physical non-virtual columns on `BaseTable`, counting directly from `BaseTable`
     * bypasses expensive joins, outer applies, and view expansion while returning identical counts.
     */
    public CanCountFromBaseTable(entityInfo: EntityInfo, whereSQL: string): boolean {
        if (!entityInfo) {
            return false;
        }
        // 1) BaseView must be generated by CodeGen (hand-written custom views may filter rows)
        if (entityInfo.BaseViewGenerated !== true) {
            return false;
        }
        // 2) Must have a physical BaseTable and not be a virtual entity
        if (entityInfo.VirtualEntity || !entityInfo.BaseTable) {
            return false;
        }
        // 3) IS-A child entities join parent tables and inherit columns — never rewrite IS-A child entities
        if (entityInfo.IsChildType || Boolean(entityInfo.ParentID) || Boolean(entityInfo.ParentEntityInfo)) {
            return false;
        }
        // 4) Layered base views have an application-owned outer view that might filter rows
        if (entityInfo.HasLayeredBaseView) {
            return false;
        }
        // 5) Soft-delete entities have `WHERE [DeletedAt] IS NULL` in the view; base table contains deleted rows
        if (entityInfo.DeleteType === 'Soft') {
            return false;
        }

        const trimmed = (whereSQL ?? '').trim();
        if (!trimmed) {
            return true;
        }

        if (!entityInfo.Fields || entityInfo.Fields.length === 0) {
            return false;
        }

        const tokens = GenericDatabaseProvider.extractWhereTokens(trimmed);
        if (tokens === null) {
            return false;
        }

        const physicalColumns = new Set(
            entityInfo.Fields
                .filter(f => !f.IsVirtual || Boolean(f.IsComputed))
                .map(f => f.Name.toLowerCase())
        );
        const virtualColumns = new Set(
            entityInfo.Fields
                .filter(f => f.IsVirtual && !f.IsComputed)
                .map(f => f.Name.toLowerCase())
        );
        const schemaLower = (entityInfo.SchemaName ?? '').trim().toLowerCase();
        const baseTableLower = entityInfo.BaseTable.trim().toLowerCase();
        const baseViewLower = (entityInfo.BaseView ?? '').trim().toLowerCase();

        let parenDepth = 0;
        const subqueryStartDepths: number[] = [];

        for (let idx = 0; idx < tokens.length; idx++) {
            const t = tokens[idx];
            if (t.kind === 'lparen') {
                parenDepth++;
                const next = tokens[idx + 1];
                if (next && next.kind === 'ident' && (next.value === 'select' || next.value === 'with')) {
                    subqueryStartDepths.push(parenDepth);
                }
                continue;
            }
            if (t.kind === 'rparen') {
                if (parenDepth === 0) {
                    return false;
                }
                if (subqueryStartDepths.length > 0 && subqueryStartDepths[subqueryStartDepths.length - 1] === parenDepth) {
                    subqueryStartDepths.pop();
                }
                parenDepth--;
                continue;
            }
            if (t.kind !== 'ident' && t.kind !== 'quoted') {
                continue;
            }

            const inSubquery = subqueryStartDepths.length > 0;
            const prev = tokens[idx - 1];
            const next = tokens[idx + 1];
            const isAfterDot = prev?.kind === 'dot';
            const isBeforeDot = next?.kind === 'dot';

            if (inSubquery) {
                if (baseViewLower && t.value === baseViewLower) {
                    return false;
                }
                if (!isAfterDot && !isBeforeDot && next?.kind !== 'lparen' &&
                    virtualColumns.has(t.value) && !physicalColumns.has(t.value)) {
                    return false;
                }
                continue;
            }

            // Outer WHERE level: forbid joins/set-ops/bare SELECT; allow EXISTS (SELECT ...)
            if (t.kind === 'ident') {
                if (t.value === 'exists') {
                    const afterParen = tokens[idx + 2];
                    if (next?.kind === 'lparen' && afterParen?.kind === 'ident' &&
                        (afterParen.value === 'select' || afterParen.value === 'with')) {
                        continue;
                    }
                    return false;
                }
                if (GenericDatabaseProvider._forbiddenCountKeywords.has(t.value)) {
                    return false;
                }
            }

            if (isBeforeDot) {
                const isBaseTableQualifier = t.value === baseTableLower;
                const isSchemaForBaseTable = Boolean(schemaLower) && t.value === schemaLower &&
                    (tokens[idx + 2]?.kind === 'ident' || tokens[idx + 2]?.kind === 'quoted') &&
                    tokens[idx + 2].value === baseTableLower;
                if (!isBaseTableQualifier && !isSchemaForBaseTable) {
                    return false;
                }
                continue;
            }

            if (isAfterDot) {
                if (t.value !== baseTableLower && !physicalColumns.has(t.value)) {
                    return false;
                }
                continue;
            }

            if (t.kind === 'ident' && GenericDatabaseProvider._allowedCountKeywords.has(t.value)) {
                continue;
            }
            if (!physicalColumns.has(t.value)) {
                return false;
            }
        }

        return parenDepth === 0;
    }

    private static readonly _forbiddenCountKeywords = new Set([
        'select', 'from', 'join', 'exists', 'apply', 'with', 'union', 'intersect', 'except',
    ]);

    private static readonly _allowedCountKeywords = new Set([
        'and', 'or', 'not', 'is', 'null', 'in', 'between', 'like', 'ilike', 'escape',
        'true', 'false', 'asc', 'desc', 'cast', 'convert', 'coalesce', 'isnull', 'nullif',
        'lower', 'upper', 'ltrim', 'rtrim', 'trim', 'len', 'length',
        'getdate', 'getutcdate', 'sysdatetime', 'sysutcdatetime', 'now', 'current_timestamp', 'current_date',
        'dateadd', 'datediff', 'year', 'month', 'day', 'hour', 'minute', 'second',
        'at', 'time', 'zone', 'interval', 'extract', 'date_trunc', 'date_part', 'epoch',
        'as', 'case', 'when', 'then', 'else', 'end', 'where',
        'int', 'integer', 'bigint', 'smallint', 'tinyint',
        'varchar', 'nvarchar', 'char', 'nchar', 'text',
        'date', 'time', 'datetime', 'datetime2', 'datetimeoffset', 'timestamptz', 'decimal', 'numeric',
        'float', 'real', 'bit', 'boolean', 'uuid', 'uniqueidentifier', 'max',
    ]);

    /**
     * Linear O(N) character scanner (zero regexes — immune to ReDoS) that strips single-quoted
     * SQL string literals and `@p` / `$n` parameter placeholders, tokenizes bracketed `[Col]`,
     * double-quoted `"Col"`, bare identifiers, parentheses, and dots, and returns `null` if an
     * unclosed quote/bracket or comment token (`--`, `/*`) is encountered.
     */
    private static extractWhereTokens(
        sql: string,
    ): Array<{ kind: 'ident' | 'quoted' | 'lparen' | 'rparen' | 'dot' | 'other'; value: string }> | null {
        const tokens: Array<{ kind: 'ident' | 'quoted' | 'lparen' | 'rparen' | 'dot' | 'other'; value: string }> = [];
        const len = sql.length;
        let i = 0;

        const isIdentStart = (ch: number): boolean =>
            (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95;
        const isIdentPart = (ch: number): boolean =>
            isIdentStart(ch) || (ch >= 48 && ch <= 57);
        const isDigit = (ch: number): boolean => ch >= 48 && ch <= 57;

        while (i < len) {
            const code = sql.charCodeAt(i);

            // Reject SQL line/block comments conservatively
            if ((code === 45 && i + 1 < len && sql.charCodeAt(i + 1) === 45) ||
                (code === 47 && i + 1 < len && sql.charCodeAt(i + 1) === 42)) {
                return null;
            }

            // N'...' national string literal prefix
            if ((code === 78 || code === 110) && i + 1 < len && sql.charCodeAt(i + 1) === 39) {
                i += 2;
                let closed = false;
                while (i < len) {
                    if (sql.charCodeAt(i) === 39) {
                        if (i + 1 < len && sql.charCodeAt(i + 1) === 39) {
                            i += 2;
                            continue;
                        }
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }
                if (!closed) return null;
                tokens.push({ kind: 'other', value: '' });
                continue;
            }

            // '...' single-quoted string literal
            if (code === 39) {
                i++;
                let closed = false;
                while (i < len) {
                    if (sql.charCodeAt(i) === 39) {
                        if (i + 1 < len && sql.charCodeAt(i + 1) === 39) {
                            i += 2;
                            continue;
                        }
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }
                if (!closed) return null;
                tokens.push({ kind: 'other', value: '' });
                continue;
            }

            // @param token
            if (code === 64) {
                i++;
                while (i < len && isIdentPart(sql.charCodeAt(i))) {
                    i++;
                }
                tokens.push({ kind: 'other', value: '' });
                continue;
            }

            // $1 positional parameter token
            if (code === 36 && i + 1 < len && isDigit(sql.charCodeAt(i + 1))) {
                i += 2;
                while (i < len && isDigit(sql.charCodeAt(i))) {
                    i++;
                }
                tokens.push({ kind: 'other', value: '' });
                continue;
            }

            // [Identifier] bracketed column
            if (code === 91) {
                const start = i + 1;
                const end = sql.indexOf(']', start);
                if (end === -1) return null;
                const ident = sql.slice(start, end).trim().toLowerCase();
                if (ident.length > 0) {
                    tokens.push({ kind: 'quoted', value: ident });
                }
                i = end + 1;
                continue;
            }

            // "Identifier" double-quoted column
            if (code === 34) {
                const start = i + 1;
                const end = sql.indexOf('"', start);
                if (end === -1) return null;
                const ident = sql.slice(start, end).trim().toLowerCase();
                if (ident.length > 0) {
                    tokens.push({ kind: 'quoted', value: ident });
                }
                i = end + 1;
                continue;
            }

            // Numeric literal (skip digits so e.g. 1e5 isn't treated as identifier e5)
            if (isDigit(code)) {
                i++;
                while (i < len && (isIdentPart(sql.charCodeAt(i)) || sql.charCodeAt(i) === 46)) {
                    i++;
                }
                tokens.push({ kind: 'other', value: '' });
                continue;
            }

            // Bare identifier or keyword
            if (isIdentStart(code)) {
                const start = i;
                i++;
                while (i < len && isIdentPart(sql.charCodeAt(i))) {
                    i++;
                }
                tokens.push({ kind: 'ident', value: sql.slice(start, i).toLowerCase() });
                continue;
            }

            if (code === 40) {
                tokens.push({ kind: 'lparen', value: '(' });
            } else if (code === 41) {
                tokens.push({ kind: 'rparen', value: ')' });
            } else if (code === 46) {
                tokens.push({ kind: 'dot', value: '.' });
            } else if (code > 32) {
                tokens.push({ kind: 'other', value: sql[i] });
            }

            i++;
        }

        return tokens;
    }

    protected BuildTotalRowCountSQL(
        entityInfo: EntityInfo,
        usingPagination: boolean,
        maxRowsForQuery: number,
        baseViewOverride?: string,
        schemaNameOverride?: string,
        whereSQL?: string
    ): string | null {
        const rowsAreLimited = usingPagination || maxRowsForQuery > 0;
        if (!rowsAreLimited) return null;

        const effectiveBaseView = baseViewOverride ?? entityInfo.BaseView;
        const effectiveSchema = schemaNameOverride ?? entityInfo.SchemaName;

        const isStandardBaseView = !baseViewOverride ||
            (entityInfo.BaseView && baseViewOverride.trim().toLowerCase() === entityInfo.BaseView.trim().toLowerCase());

        const target = (isStandardBaseView && this.CanCountFromBaseTable(entityInfo, whereSQL ?? ''))
            ? this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable)
            : this.QuoteSchemaAndView(effectiveSchema, effectiveBaseView);

        return `SELECT COUNT(*) AS ${this.QuoteIdentifier('TotalRowCount')} FROM ${target}`;
    }

    /**
     * Resolves the effective semantic `AlternateBaseView` name for a `RunViewParams` object and
     * optional loaded `MJUserViewEntityExtended`. An explicit empty string (`""`) on
     * `params.AlternateBaseView` overrides any saved view pin back to `BaseView` (`undefined`).
     */
    protected resolveEffectiveAbvNameFromParams(
        params: RunViewParams | undefined,
        viewEntity?: MJUserViewEntityExtended | null,
    ): string | undefined {
        return GetEffectiveAlternateBaseViewName(params, viewEntity);
    }

    /**
     * Resolves the view a RunView reads from: an explicit or pinned `AlternateBaseView` when present,
     * the entity's materialized wrapper view when `DataSource: 'Materialized'`, or the entity's live
     * `BaseView` by default.
     */
    protected GetEffectiveBaseView(
        entityInfo: EntityInfo,
        params: RunViewParams,
        viewEntity?: MJUserViewEntityExtended | null,
        suppressDeprecationWarning = false,
    ): string {
        const effectiveAbvName = this.resolveEffectiveAbvNameFromParams(params, viewEntity);
        if (effectiveAbvName) {
            if (IsMaterializedDataSource(params?.DataSource)) {
                throw MarkClientSafeRefusal(new Error(
                    `AlternateBaseView '${effectiveAbvName}' on entity '${entityInfo.Name}' cannot be combined with DataSource: 'Materialized'.`
                ));
            }
            const resolution = GenericDatabaseProvider.resolveAlternateView({
                entity: entityInfo,
                alternateBaseViewName: effectiveAbvName,
                suppressDeprecationWarning,
                callerName: 'GetEffectiveBaseView',
            });
            return resolution.effectiveViewName;
        }
        // Case-INSENSITIVE prefix test (matches the sibling guard in providerBase.IsServerCacheAllowedForEntity):
        // a BaseView returned with non-lowercase casing (e.g. 'Materialized_vwFoo' from a case-insensitive SQL
        // Server, or a hand-authored entity) is still an already-materialized view — a case-sensitive check
        // would miss it and wrongly derive materialized_vw<CodeName>, targeting a non-existent object.
        if (IsMaterializedDataSource(params.DataSource) && !entityInfo.BaseView?.toLowerCase().startsWith('materialized_vw')) {
            return `materialized_vw${entityInfo.CodeName}`;
        }
        return entityInfo.BaseView;
    }

    /**
     * Async status-aware wrapper around {@link GetEffectiveBaseView} for the BASE-VIEW materialization case.
     */
    protected async resolveEffectiveBaseView(
        entityInfo: EntityInfo,
        params: RunViewParams,
        contextUser?: UserInfo,
        viewEntity?: MJUserViewEntityExtended | null
    ): Promise<string> {
        const effectiveAbvName = this.resolveEffectiveAbvNameFromParams(params, viewEntity);
        if (effectiveAbvName) {
            return this.GetEffectiveBaseView(entityInfo, params, viewEntity);
        }
        if (!IsMaterializedDataSource(params.DataSource) || entityInfo.BaseView?.toLowerCase().startsWith('materialized_vw')) {
            return this.GetEffectiveBaseView(entityInfo, params, viewEntity);
        }
        const rv = new RunView(this);
        const res = await rv.RunView<{ Status: string; ViewName: string | null }>(
            {
                EntityName: 'MJ: Materialized Results',
                ExtraFilter: `SourceType='EntityBaseView' AND SourceEntityID='${entityInfo.ID}'`, // entityInfo.ID: trusted metadata PK
                Fields: ['Status', 'ViewName'],
                ResultType: 'simple',
                MaxRows: 1,
                SkipTotalRowCount: true,
                BypassCache: true,
            },
            contextUser,
        );
        // A FAILED lookup must not masquerade as "no materialization exists" — see MaterializationLookupFailed
        // for why the two must stay distinguishable. Falling back to the LIVE base view is correct in BOTH
        // cases; only the silence was the defect.
        if (this.MaterializationLookupFailed(res, `entity "${entityInfo.Name}" (base-view materialization status)`)) {
            return entityInfo.BaseView;
        }
        const row = res.Results?.length > 0 ? res.Results[0] : null;
        if (row?.Status !== 'Active') return entityInfo.BaseView;
        // Use the AUTHORITATIVE wrapper-view name persisted on the row rather than re-deriving
        // materialized_vw<CodeName>: the row's ViewName is what the mint/migration actually created, so it stays
        // correct for a migration-provided (non-conventionally-named) view or an entity renamed since mint (whose
        // current CodeName no longer matches the view). Matches how the query path reads ViewName from the row.
        // Fall back to the convention only if the row somehow lacks a ViewName. (SchemaName stays the entity's —
        // base-view materialization always mints into the source entity's own schema.)
        return row.ViewName?.trim() || `materialized_vw${entityInfo.CodeName}`;
    }

    private static resolveAlternateView(options: Parameters<typeof ResolveAlternateBaseView>[0]) {
        try {
            return ResolveAlternateBaseView(options);
        } catch (error) {
            if (error instanceof Error && /^AlternateBaseView '[^'\n]+' (?:is not registered on entity|on entity '[^'\n]+' is disabled)/.test(error.message)) {
                throw MarkClientSafeRefusal(error);
            }
            throw error;
        }
    }

    /**
     * Resolves both the effective `{ schemaName, viewName }` for a RunView call, honoring:
     * 1. Explicit `params.AlternateBaseView` (including `""` to force `BaseView` over a saved view pin)
     * 2. Saved `UserView.DisplayState.alternateBaseView` (from `viewEntity`, `params.ViewEntity`, or loaded by `ViewID`/`ViewName`)
     * 3. `DataSource: 'Materialized'`
     * 4. `entityInfo.BaseView`
     */
    protected async resolveEffectiveBaseViewTarget(
        entityInfo: EntityInfo,
        params: RunViewParams,
        contextUser?: UserInfo,
        viewEntity?: MJUserViewEntityExtended | null
    ): Promise<{ schemaName: string; viewName: string }> {
        let resolvedViewEntity = viewEntity ?? (params?.ViewEntity as MJUserViewEntityExtended | null | undefined) ?? null;
        if (!resolvedViewEntity && typeof params?.AlternateBaseView !== 'string') {
            try {
                if (params?.ViewID && params.ViewID.length > 0) {
                    resolvedViewEntity = (await ViewInfo.GetViewEntity(params.ViewID, contextUser)) ?? null;
                } else if (params?.ViewName && params.ViewName.length > 0) {
                    resolvedViewEntity = (await ViewInfo.GetViewEntityByName(params.ViewName, contextUser)) ?? null;
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                LogError(
                    `GenericDatabaseProvider.resolveEffectiveBaseViewTarget: failed to load User View (${params?.ViewID || params?.ViewName}) on entity "${entityInfo.Name}": ${msg}`,
                );
                throw e;
            }
        }

        const effectiveAbvName = this.resolveEffectiveAbvNameFromParams(params, resolvedViewEntity);
        if (effectiveAbvName) {
            if (IsMaterializedDataSource(params?.DataSource)) {
                throw MarkClientSafeRefusal(new Error(
                    `AlternateBaseView '${effectiveAbvName}' on entity '${entityInfo.Name}' cannot be combined with DataSource: 'Materialized'.`
                ));
            }
            const resolution = GenericDatabaseProvider.resolveAlternateView({
                entity: entityInfo,
                alternateBaseViewName: effectiveAbvName,
                contextUser,
                callerName: 'resolveEffectiveBaseViewTarget',
            });
            return { schemaName: resolution.effectiveSchemaName, viewName: resolution.effectiveViewName };
        }

        const viewName = await this.resolveEffectiveBaseView(entityInfo, params, contextUser, resolvedViewEntity);
        return { schemaName: entityInfo.SchemaName, viewName };
    }

    /**
     * Reports whether a materialization-metadata `RunView` FAILED, logging the failure when it did.
     *
     * Every materialization read path falls back to LIVE data when it cannot confirm an Active snapshot, and
     * that fallback is correct — live data is always right, materialization is a transparent optimization,
     * never a correctness dependency. The defect this guards is the **silence**: `RunView` signals an
     * authorization or query failure through `Success === false` rather than by throwing, so collapsing a
     * failure into the same branch as the legitimate "no materialization row exists" case makes the two
     * indistinguishable to operator and caller alike.
     *
     * That matters because read access to the materialization entities is role-gated (`CanRead` is granted
     * only to the UI / Developer / Integration roles). A user on a restricted role — including MJ's
     * magic-link / external-access pattern — therefore has every one of these lookups fail, and so
     * permanently reads LIVE data for every `DataSource:'Materialized'` request, while an admin issuing the
     * identical request is served the snapshot. Two users, different data, no error surfaced to either.
     * Logging leaves the safe fallback intact but makes the divergence diagnosable.
     *
     * @param result the `RunView` result to inspect (structurally a `RunViewResult`).
     * @param context human-readable description of what was being resolved, for the log message.
     * @returns `true` if the lookup failed and the caller should take its live-data fallback; `false` otherwise.
     */
    protected MaterializationLookupFailed(result: { Success: boolean; ErrorMessage: string }, context: string): boolean {
        if (result.Success) return false;
        LogError(
            `GenericDatabaseProvider: materialization metadata lookup failed for ${context} — falling back to LIVE data. ` +
                `The fallback is safe (live data is always correct), but the snapshot will NEVER be served for this caller. ` +
                `The most likely cause is the current user's roles lacking CanRead on the materialization entities. ` +
                `Error: ${result.ErrorMessage || 'unknown error'}`,
        );
        return true;
    }

    /**
     * Validates that the entity and RunViewParams are compatible with keyset (AfterKey) pagination,
     * then returns the SQL predicate (`<pk> > 'value'` or `<pk> < 'value'`) and the resolved
     * order-by direction.
     *
     * See {@link AfterKeyNotSupportedError} for the validation rules and {@link RunViewParams.AfterKey}
     * for the API contract.
     *
     * @throws AfterKeyNotSupportedError on validation failure
     */
    protected BuildKeysetSeekClause(
        entityInfo: EntityInfo,
        params: RunViewParams
    ): { seekPredicate: string; direction: 'ASC' | 'DESC'; pkColumnName: string } {
        const afterKey = params.AfterKey!;

        // 1. Single-column PK requirement
        const pkFields = entityInfo.PrimaryKeys;
        if (!pkFields || pkFields.length === 0) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'CompositePK',
                `AfterKey requires a primary key on entity "${entityInfo.Name}", but none is defined.`
            );
        }
        if (pkFields.length > 1) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'CompositePK',
                `AfterKey requires a single-column primary key. Entity "${entityInfo.Name}" has a composite PK (${pkFields.length} columns: ${pkFields.map(f => f.Name).join(', ')}). Use StartRow-based pagination for composite-PK entities, or restructure the workload.`
            );
        }
        const pkField = pkFields[0];

        // 2. Orderable PK type
        if (!IsKeysetPaginationOrderableType(pkField.Type)) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'UnsupportedPKType',
                `AfterKey is not supported for entity "${entityInfo.Name}" because its PK column "${pkField.Name}" has type "${pkField.Type}", which is not in the keyset-orderable allowlist.`
            );
        }

        // 3. StartRow conflict
        if (params.StartRow !== undefined && params.StartRow > 0) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'StartRowConflict',
                `AfterKey cannot be combined with StartRow > 0. Use one or the other.`
            );
        }

        // 4. AfterKey shape — must contain exactly one key matching the PK column
        const pairs = afterKey.KeyValuePairs ?? [];
        if (pairs.length !== 1) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey must contain exactly one key/value pair matching the entity's PK column "${pkField.Name}". Got ${pairs.length} pairs.`
            );
        }
        const pair = pairs[0];
        if (pair.FieldName?.toLowerCase().trim() !== pkField.Name.toLowerCase().trim()) {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey key name "${pair.FieldName}" does not match the entity's PK column "${pkField.Name}".`
            );
        }
        if (pair.Value === null || pair.Value === undefined || pair.Value === '') {
            throw new AfterKeyNotSupportedError(
                entityInfo.Name, 'AfterKeyShape',
                `AfterKey value for "${pkField.Name}" is null/empty. To request the first page, omit AfterKey entirely.`
            );
        }

        // 5. OrderBy compatibility — must be empty, or reference only the PK column
        let direction: 'ASC' | 'DESC' = 'ASC';
        const rawOrderBy = (params.OrderBy as string | undefined)?.trim() ?? '';
        if (rawOrderBy.length > 0) {
            // Accept: "ID", "ID ASC", "ID DESC", "[ID]", "[ID] DESC", '"ID"', etc.
            // Strip quoting characters and split on whitespace.
            const stripped = rawOrderBy.replace(/[\[\]"`]/g, '').trim();
            const tokens = stripped.split(/\s+/);
            const colName = tokens[0]?.trim();
            const dirToken = tokens[1]?.toUpperCase().trim();
            if (!colName || colName.toLowerCase() !== pkField.Name.toLowerCase()) {
                throw new AfterKeyNotSupportedError(
                    entityInfo.Name, 'IncompatibleOrderBy',
                    `When AfterKey is set, OrderBy must reference only the PK column "${pkField.Name}". Got "${rawOrderBy}".`
                );
            }
            if (tokens.length > 2 || (dirToken && dirToken !== 'ASC' && dirToken !== 'DESC')) {
                throw new AfterKeyNotSupportedError(
                    entityInfo.Name, 'IncompatibleOrderBy',
                    `When AfterKey is set, OrderBy may only specify a direction (ASC/DESC). Got "${rawOrderBy}".`
                );
            }
            if (dirToken === 'DESC') direction = 'DESC';
        }

        // 6. Build the seek predicate. Comparison operator depends on direction.
        const op = direction === 'ASC' ? '>' : '<';
        const pkColumnName = this.QuoteIdentifier(pkField.Name);
        const literalValue = this.formatKeysetSeekValue(pair.Value, pkField.Type);
        const seekPredicate = `${pkColumnName} ${op} ${literalValue}`;

        return { seekPredicate, direction, pkColumnName };
    }

    /**
     * Formats a CompositeKey value as a SQL literal for use in a keyset seek predicate.
     *
     * This bypasses parameter binding because the entire WHERE clause is built as a string
     * elsewhere in this provider (consistent with ExtraFilter / OrderBy handling). The seek
     * value comes from server-side application code, not raw user input — but we still type-
     * check and escape to defend against any caller passing a tainted value.
     *
     * Strategy:
     * - UUID types: validate strict UUID format, wrap in single quotes
     * - Numeric types: validate finite number, output bare
     * - Boolean: output 0/1 (SQL Server) or TRUE/FALSE (caller can override if needed)
     * - Date/time types: validate ISO-ish string, wrap in single quotes
     * - String types: escape single quotes by doubling, wrap in single quotes
     *
     * @throws AfterKeyNotSupportedError if the value fails type-specific validation
     */
    protected formatKeysetSeekValue(value: unknown, sqlType: string): string {
        const t = (sqlType || '').replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
        const asStr = String(value);

        // UUIDs — validate format strictly
        if (t === 'uniqueidentifier' || t === 'uuid') {
            const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            if (!uuidPattern.test(asStr)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value "${asStr}" is not a valid UUID for ${sqlType} primary key.`
                );
            }
            return `'${asStr}'`;
        }

        // Numeric types
        const numericTypes = new Set([
            'int', 'bigint', 'smallint', 'tinyint', 'integer', 'bigserial', 'serial',
            'decimal', 'numeric', 'money', 'smallmoney', 'float', 'real', 'double precision'
        ]);
        if (numericTypes.has(t)) {
            const n = typeof value === 'number' ? value : Number(asStr);
            if (!Number.isFinite(n)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value "${asStr}" is not a valid numeric value for ${sqlType} primary key.`
                );
            }
            return String(n);
        }

        // Boolean / bit
        if (t === 'bit' || t === 'boolean') {
            const v = value === true || asStr === 'true' || asStr === '1';
            return v ? '1' : '0';
        }

        // Date / time — accept anything ISO-ish; quote and escape single quotes
        const dateTypes = new Set([
            'date', 'datetime', 'datetime2', 'datetimeoffset', 'smalldatetime', 'time',
            'timestamp', 'timestamp with time zone', 'timestamp without time zone'
        ]);
        if (dateTypes.has(t)) {
            const escaped = asStr.replace(/'/g, "''");
            // Reject anything containing semicolons or comment markers as a defense-in-depth check
            if (/;|--|\/\*|\*\//.test(escaped)) {
                throw new AfterKeyNotSupportedError(
                    '', 'AfterKeyShape',
                    `AfterKey value for ${sqlType} primary key contains disallowed characters.`
                );
            }
            return `'${escaped}'`;
        }

        // String types (default)
        const escaped = asStr.replace(/'/g, "''");
        if (/;|--|\/\*|\*\//.test(escaped)) {
            throw new AfterKeyNotSupportedError(
                '', 'AfterKeyShape',
                `AfterKey value contains disallowed characters.`
            );
        }
        return `'${escaped}'`;
    }

    /**
     * Transforms a user-provided SQL clause (ExtraFilter, OrderBy, etc.) for platform compatibility.
     * PostgreSQL overrides to quote mixed-case identifiers and convert bracket notation.
     * Default: returns the clause unchanged.
     */
    protected TransformExternalSQLClause(clause: string, _entityInfo: EntityInfo): string {
        return clause;
    }

    /**
     * Throws unless a caller-supplied WHERE piece (ExtraFilter, OverrideExcludeFilter, a stored view
     * WhereClause) stays inside the parentheses this provider puts around it, read with this
     * provider's SQL dialect (see `IsBalancedSQLFragment`). The pieces are ANDed with row-level
     * security, which also carries API-key row filters and guest scope; a piece that closes its
     * parentheses early, such as `1=1) OR (1=1`, would leave those filters on one side of an OR the
     * caller controls.
     */
    protected AssertClauseBalanced(clause: string, label: string, options?: BalancedFragmentOptions): void {
        const check = IsBalancedSQLFragment(clause, this.Dialect, options);
        if (!check.IsBalanced) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: ${check.Reason}`));
        }
    }

    /**
     * Rewrites `@paramName` placeholders in `extraFilter` into dialect-specific bound parameter
     * placeholders (`@p0` on SQL Server, `$1` on PostgreSQL) using token-level lexing (`SqlTokens.Lex`)
     * and non-overlapping span edits (`EditSet`), and appends the corresponding {@link NamedQueryParameter}
     * entries to `queryParameters`.
     *
     * Token-level lexing ensures `@foo` inside string literals (`'...@foo...'`), SQL comments (`/* @foo *\/`,
     * `-- @foo`), quoted identifiers (`[@foo]`, `"@foo"`), and system variables (`@@ROWCOUNT`) are never
     * mistaken for parameter references.
     */
    protected BindExtraFilterParameters(
        extraFilter: string,
        parameters: RunViewParameters | undefined,
        queryParameters?: RowFilterBoundParameter[],
    ): string {
        const normalizedParams = NormalizeRunViewParameters(parameters);

        if (!extraFilter) {
            return '';
        }

        const lexed = SqlTokens.Lex(extraFilter, this.Dialect);
        const tokens = lexed.Tokens;
        let edits = EditSet.For(extraFilter);
        const boundPlaceholdersByParam = new Map<string, string>();
        const targetParams = queryParameters ?? [];

        const bindScalar = (paramName: string, scalar: RunViewParameterScalar): string => {
            if (scalar === null || typeof scalar === 'string') {
                const index = targetParams.length;
                const placeholder = this.Dialect.Binding.ParameterPlaceholder(index);
                const driverName = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
                targetParams.push(new NamedQueryParameter(driverName, scalar));
                return placeholder;
            }
            if (typeof scalar === 'boolean') {
                const index = targetParams.length;
                const placeholder = this.Dialect.Binding.ParameterPlaceholder(index);
                const driverName = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
                const boundBool = this.Dialect.Binding.BooleanParameterValue(scalar);
                targetParams.push(new NamedQueryParameter(driverName, boundBool));
                return placeholder;
            }
            if (typeof scalar === 'number') {
                if (!Number.isFinite(scalar)) {
                    throw MarkClientSafeRefusal(new Error(`Invalid RunView parameter '@${paramName}': numeric parameter values must be finite numbers.`));
                }
                const index = targetParams.length;
                const placeholder = this.Dialect.Binding.ParameterPlaceholder(index);
                const driverName = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
                targetParams.push(new NamedQueryParameter(driverName, scalar));
                return placeholder;
            }
            if (scalar instanceof Date) {
                if (Number.isNaN(scalar.getTime())) {
                    throw MarkClientSafeRefusal(new Error(`Invalid RunView parameter '@${paramName}': Date parameter value is invalid.`));
                }
                const index = targetParams.length;
                const placeholder = this.Dialect.Binding.ParameterPlaceholder(index);
                const driverName = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
                targetParams.push(new NamedQueryParameter(driverName, scalar));
                return placeholder;
            }
            throw MarkClientSafeRefusal(new Error(`Invalid RunView parameter '@${paramName}': unsupported value type '${typeof scalar}'.`));
        };

        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.Kind !== 'Word') continue;
            // On dialects that don't natively quote with `[...]` (e.g. PostgreSQL before TransformExternalSQLClause
            // rewrites `[col]` to `"col"`), `[@col]` is lexed as `[` + Word(`@col`) + `]`. Skip bracketed identifiers.
            const prev = tokens[i - 1];
            const next = tokens[i + 1];
            if (prev?.Text === '[' && prev.Span.End === token.Span.Start && next?.Text === ']' && next.Span.Start === token.Span.End) {
                continue;
            }
            const match = /^@([A-Za-z_][A-Za-z0-9_]*)$/.exec(token.Text);
            if (!match) continue;
            const paramName = match[1];
            if (!normalizedParams.has(paramName)) {
                throw MarkClientSafeRefusal(new Error(`RunView ExtraFilter references parameter '@${paramName}', but no value was provided in RunViewParams.Parameters.`));
            }

            let replacement = boundPlaceholdersByParam.get(paramName);
            if (replacement === undefined) {
                const rawValue = normalizedParams.get(paramName)!;
                if (Array.isArray(rawValue)) {
                    if (rawValue.length === 0) {
                        throw MarkClientSafeRefusal(new Error(`RunView parameter '@${paramName}' cannot be an empty array.`));
                    }
                    const itemPlaceholders = rawValue.map((item: RunViewParameterScalar) => bindScalar(paramName, item));
                    replacement = itemPlaceholders.join(', ');
                } else {
                    replacement = bindScalar(paramName, rawValue as RunViewParameterScalar);
                }
                boundPlaceholdersByParam.set(paramName, replacement);
            }
            edits = edits.Replace(token.Span, replacement);
        }

        return edits.IsEmpty ? extraFilter : edits.Apply().Text;
    }

    /**
     * Rewrites `@paramName` word tokens to `@replacementName` using dialect-aware token lexing
     * (`SqlTokens.Lex`) and non-overlapping span edits (`EditSet`), so `@paramName` inside string
     * literals, quoted/bracketed identifiers, line/nested block comments, and `@@system` variables
     * is never modified.
     */
    protected static RewriteSqlParameterReferences(
        sqlText: string,
        paramName: string,
        replacementName: string,
        dialect: SQLDialect,
    ): string {
        if (!sqlText) {
            return sqlText;
        }
        const targetToken = `@${paramName}`;
        const replacementToken = `@${replacementName}`;
        const lexed = SqlTokens.Lex(sqlText, dialect);
        let edits = EditSet.For(sqlText);
        for (const token of lexed.Tokens) {
            if (token.Kind === 'Word' && token.Text === targetToken) {
                edits = edits.Replace(token.Span, replacementToken);
            }
        }
        return edits.IsEmpty ? sqlText : edits.Apply().Text;
    }

    /**
     * Applies {@link BindExtraFilterParameters} and {@link TransformExternalSQLClause} to a caller's
     * ExtraFilter and checks the result with {@link AssertClauseBalanced}. When the transform changes
     * the text and the filter is a chain of top-level AND terms, each term is transformed, checked
     * and parenthesized on its own. A PreRunView hook that ANDs a server predicate (such as tenant
     * scope) onto the caller's filter runs before this transform, so a rewrite that changes the
     * caller's term cannot reach the hook's term.
     */
    protected PrepareExtraFilterSQL(
        extraFilter: string,
        entityInfo: EntityInfo,
        parameters?: RunViewParameters,
        queryParameters?: RowFilterBoundParameter[],
    ): string {
        const targetParams = queryParameters ?? [];
        if (!extraFilter) {
            this.BindExtraFilterParameters(extraFilter, parameters, targetParams);
            return '';
        }
        this.AssertClauseBalanced(extraFilter, 'ExtraFilter');
        const priorParamCount = targetParams.length;
        const boundFilter = this.BindExtraFilterParameters(extraFilter, parameters, targetParams);
        if (!boundFilter) return '';
        const allowedPlaceholders = new Set<string>();
        for (let i = priorParamCount; i < targetParams.length; i++) {
            allowedPlaceholders.add(this.Dialect.Binding.ParameterPlaceholder(i));
        }
        const balanceOptions: BalancedFragmentOptions | undefined =
            allowedPlaceholders.size > 0 ? { AllowedParameterPlaceholders: allowedPlaceholders } : undefined;
        const transformed = this.TransformExternalSQLClause(boundFilter, entityInfo);
        const terms = transformed === boundFilter ? null : SplitTopLevelAndTerms(boundFilter, this.Dialect);
        if (!terms || terms.length < 2) {
            this.AssertClauseBalanced(transformed, 'ExtraFilter', balanceOptions);
            return transformed;
        }
        return terms
            .map((term) => {
                const termSQL = this.TransformExternalSQLClause(term.trim(), entityInfo);
                this.AssertClauseBalanced(termSQL, 'ExtraFilter', balanceOptions);
                return `(${termSQL})`;
            })
            .join(' AND ');
    }

    /**
     * Parses a saved view's `FilterState` when it must be compiled at runtime (related hops,
     * list memberships, or rolling dates) rather than executing its fail-closed placeholder
     * `WhereClause` (`1 = 0`). Returns `null` for CustomWhereClause, SmartFilterEnabled, or
     * static single-entity views.
     */
    protected parseRuntimeCompiledViewFilter(
        viewEntity: MJUserViewEntityExtended | null | undefined,
    ): FilterNode | null {
        return ParseRuntimeCompiledUserViewFilter(viewEntity);
    }

    /**
     * Pre-validates every `ListFilterDescriptor` referenced in `filter` for BOTH `'any'` and
     * `'none'` quantifiers before SQL compilation. Fails closed with {@link ListFilterError} if
     * any referenced list is missing/deleted, belongs to another entity, or cannot be read by
     * `user` under entity permissions.
     */
    protected async validateListFiltersForRunView(
        filter: FilterNode | CompositeFilter | null | undefined,
        entityInfo: EntityInfo,
        user: UserInfo,
    ): Promise<UUIDSet> {
        const listIds = CollectListFilterIds(filter);
        const validated = new UUIDSet();
        if (listIds.length === 0) {
            return validated;
        }

        const uniqueIds = [...new UUIDSet(listIds)];
        const listsEntity = this.EntityByName('MJ: Lists');
        const listDetailsEntity = this.EntityByName('MJ: List Details');
        if (!listsEntity || !listDetailsEntity) {
            throw new ListFilterError(
                'LIST_NOT_FOUND',
                uniqueIds[0],
                "Metadata for 'MJ: Lists' and 'MJ: List Details' is required to evaluate list membership filters.",
            );
        }
        if (
            !listsEntity.GetUserPermisions(user)?.CanRead ||
            !listDetailsEntity.GetUserPermisions(user)?.CanRead
        ) {
            throw new ListFilterError(
                'LIST_PERMISSION_DENIED',
                uniqueIds[0],
                `User '${user.Email ?? user.Name ?? user.ID}' does not have Read permission on 'MJ: Lists' and 'MJ: List Details'.`,
            );
        }

        const lookupResult = await this.InternalRunView<{ ID: string; EntityID: string }>(
            {
                EntityName: 'MJ: Lists',
                Filter: {
                    logic: 'and',
                    filters: [{ field: 'ID', operator: 'in', value: uniqueIds }],
                },
                Fields: ['ID', 'EntityID'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            user,
        );
        if (!lookupResult.Success) {
            throw new ListFilterError(
                'LIST_PERMISSION_DENIED',
                uniqueIds[0],
                `Unable to validate referenced list(s): ${lookupResult.ErrorMessage ?? 'unknown error'}`,
            );
        }

        const byId = IndexByUUID(lookupResult.Results ?? [], (r) => r.ID);
        for (const listId of uniqueIds) {
            const row = byId.Get(listId);
            if (!row) {
                throw new ListFilterError(
                    'LIST_NOT_FOUND',
                    listId,
                    `Referenced list '${listId}' was not found or is not readable.`,
                );
            }
            if (!UUIDsEqual(row.EntityID, entityInfo.ID)) {
                throw new ListFilterError(
                    'LIST_ENTITY_MISMATCH',
                    listId,
                    `Referenced list '${listId}' targets entity '${row.EntityID}', not '${entityInfo.Name}' ('${entityInfo.ID}').`,
                );
            }
            validated.Add(listId);
        }
        return validated;
    }

    /**
     * Builds the per-hop security & RLS callback passed to {@link CompositeFilterSQLCompiler.Compile}.
     * Enforces `CanRead`, protected/system-only entity refusals, and effective RLS rewritten to
     * each hop's generated subquery alias with collision-free parameter binding.
     */
    protected buildEntityHopSecurityCallback(
        user: UserInfo,
    ): NonNullable<CompositeFilterSQLCompileOptions['resolveEntityHopSecurity']> {
        return ({ entityInfo: hopEntity, alias }): EntityHopSecurityResult => {
            if (!hopEntity.GetUserPermisions(user)?.CanRead) {
                throw new Error(
                    `User '${user.Email ?? user.Name ?? user.ID}' does not have Read permission on related entity '${hopEntity.Name}'.`,
                );
            }
            if (
                ClientClauseScreen.IsSystemOnlyEntity(hopEntity.Name) &&
                !WellKnownUserSource.Instance.IsSystemUser(user)
            ) {
                throw new Error(
                    `Related filter refused: entity '${hopEntity.Name}' is a server-only store and cannot be read by non-system callers.`,
                );
            }
            if (
                ClientClauseScreen.IsRecordAccessIndexEntity(hopEntity.Name) &&
                !WellKnownUserSource.Instance.IsSystemUser(user)
            ) {
                throw new Error(
                    `Related filter refused: internal record-access index entity '${hopEntity.Name}' cannot be read by non-system callers.`,
                );
            }
            if (this.IsPostRunViewProtectedEntity(hopEntity.Name)) {
                throw new Error(
                    `Related filter refused: entity '${hopEntity.Name}' enforces row-level access via server PostRunView hooks and cannot be queried in a related-entity filter subquery.`,
                );
            }

            const skipRole = this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(hopEntity, user, false);
            const hopParams: Record<string, string> = {};
            let hopParamIdx = 0;
            const hopBinder: RowFilterParameterBinder = {
                Bind: (_token: string, value: string): string => {
                    const key = `_hoprls_${hopParamIdx++}`;
                    hopParams[key] = value;
                    return `@${key}`;
                },
            };
            const rawRls = hopEntity.GetEffectiveRowFilterWhereClause(
                user,
                EntityPermissionType.Read,
                '',
                hopBinder,
                this.PlatformKey,
                skipRole ? { SkipRoleClause: true } : undefined,
            );
            if (!rawRls || rawRls.trim().length === 0) {
                return {};
            }
            const rewritten = this.RewriteRLSClauseForTargetRelation(
                rawRls,
                hopEntity,
                alias,
                undefined,
                user,
                hopBinder,
            );
            return {
                rlsWhereClause: rewritten,
                parameters: hopParamIdx > 0 ? hopParams : undefined,
            };
        };
    }

    /**
     * Compiles a structured filter tree (from `params.Filter` or a runtime-compiled saved view's
     * `FilterState`) against the resolved `outerRelation` with per-hop security, fail-closed list
     * validation, and a single shared `compileNow` clock instant.
     */
    protected async compileStructuredFilterForTarget(
        filter: FilterNode | CompositeFilter | null | undefined,
        entityInfo: EntityInfo,
        user: UserInfo,
        outerRelation: { schemaName: string; viewName: string; alias?: string },
        compileNow: Date,
        queryParameters?: RowFilterBoundParameter[],
        allowSourcePrefix: boolean = false,
        timeZone?: string,
    ): Promise<string> {
        if (!filter) {
            return '';
        }
        const validatedLists = await this.validateListFiltersForRunView(filter, entityInfo, user);
        const compiled = CompositeFilterSQLCompiler.Compile(filter, entityInfo, {
            platform: this.PlatformKey,
            user,
            parameterPrefix: '_cf_',
            now: compileNow,
            timeZone,
            entities: this.Entities,
            outerRelation,
            allowSourcePrefix,
            resolveEntityHopSecurity: this.buildEntityHopSecurityCallback(user),
            validateListReference: ({ listId }) => {
                if (!validatedLists.Has(listId)) {
                    throw new ListFilterError(
                        'LIST_NOT_FOUND',
                        listId,
                        `Referenced list '${listId}' was not validated for '${entityInfo.Name}'.`,
                    );
                }
            },
        });
        if (!compiled.whereClause) {
            return '';
        }
        return this.BindExtraFilterParameters(compiled.whereClause, compiled.parameters, queryParameters);
    }

    /**
     * Compiles `params.Filter` (a structured `CompositeFilter` / `CompositeFilterDescriptor`) into a
     * parameterized SQL WHERE fragment for `entityInfo` using {@link CompositeFilterSQLCompiler.Compile}
     * and binds its parameters onto `queryParameters` via {@link BindExtraFilterParameters}.
     */
    protected CompileStructuredRunViewFilter(
        params: RunViewParams,
        entityInfo: EntityInfo,
        user: UserInfo,
        queryParameters?: RowFilterBoundParameter[],
    ): string {
        if (!params.Filter) {
            return '';
        }
        const compiled = CompositeFilterSQLCompiler.Compile(params.Filter, entityInfo, {
            platform: this.PlatformKey,
            user,
            parameterPrefix: '_cf_',
            timeZone: params.TimeZone,
            entities: this.Entities,
            resolveEntityHopSecurity: this.buildEntityHopSecurityCallback(user),
        });
        if (!compiled.whereClause) {
            return '';
        }
        return this.BindExtraFilterParameters(compiled.whereClause, compiled.parameters, queryParameters);
    }

    /**
     * Optionally wraps a view query with user view run logging.
     * SQL Server overrides to use spCreateUserViewRunWithDetail.
     * Default: returns null (no view run logging).
     */
    protected async executeSQLForUserViewRunLogging(
        _viewId: number,
        _entityInfo: EntityInfo,
        _effectiveBaseView: string,
        _whereSQL: string,
        _orderBySQL: string,
        _user: UserInfo,
        _schemaNameOverride?: string,
        _queryParameters?: RowFilterBoundParameter[],
    ): Promise<{ executeViewSQL: string; runID: string } | null> {
        return null;
    }

    /**
     * Maximum number of concurrent database view executions allowed within a single
     * {@link InternalRunViews} batch. Prevents large `RunViews` batches from exhausting
     * the connection pool in a single tick. Set to 0 or Infinity to disable the cap.
     * Default: 8.
     */
    public static MaxConcurrentViewsPerBatch: number = 8;

    /**
     * Process-wide single-flight coalescing registry for in-flight read-only RunView executions.
     * When multiple concurrent requests (across any per-request provider instance on the same
     * server process) execute an identical non-transactional RunView simultaneously, only the
     * first caller queries the database; joiners await the same promise and receive a shallow-cloned
     * result object and Results array.
     */
    private static readonly _inFlightRunViews = new Map<string, {
        promise: Promise<RunViewResult<unknown>>;
        hasJoiners: boolean;
    }>();

    /**
     * Number of currently in-flight coalesced RunView executions across this process.
     */
    public static get InFlightRunViewCount(): number {
        return GenericDatabaseProvider._inFlightRunViews.size;
    }

    /** Guard the final payload, including cache hits and post-read hook replacements. */
    public override async RunView<T = RunViewResult['Results'][number]>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const result = await super.RunView<T>(params, contextUser);
            return this.checkViewResult(limits, params, contextUser, result);
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.ViewFailure<T>(error);
        }
    }

    public override async RunViews<T = RunViewResult['Results'][number]>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            const results = await super.RunViews<T>(params, contextUser);
            return results.map((result, i) => this.checkViewResult(limits, params[i], contextUser, result));
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return params.map(() => ReadLimits.ViewFailure<T>(error));
        }
    }

    private checkViewResult<T>(limits: ReadLimits, params: RunViewParams, user: UserInfo | undefined, result: RunViewResult<T>): RunViewResult<T> {
        if (!result.Success) return result;
        if (IsSystemUser(user)) return result;
        try {
            const max = limits.ViewRows(params, user, this.resolveEntityInfoForCacheCheck(params)?.UserViewMaxRows);
            const { Results, ...metadata } = result;
            limits.Charge(Results, max, metadata);
            return result;
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.ViewFailure<T>(error);
        }
    }

    public override async RunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const result = await super.RunQuery(params, contextUser);
            return this.checkQueryResult(limits, params, result, contextUser);
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.QueryFailure(params, error);
        }
    }

    public override async RunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        try {
            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            const results = await super.RunQueries(params, contextUser);
            return results.map((result, i) => this.checkQueryResult(limits, params[i], result, contextUser));
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return params.map(p => ReadLimits.QueryFailure(p, error));
        }
    }

    private checkQueryResult(limits: ReadLimits, params: RunQueryParams, result: RunQueryResult, user?: UserInfo): RunQueryResult {
        if (!result.Success || IsSystemUser(user)) return result;
        try {
            const { Results, ...metadata } = result;
            const isSaved = !params.SQL;
            limits.Charge(Results, limits.QueryRows(params.MaxRows, user, isSaved), metadata, isSaved ? 'view_rows' : 'query_rows');
            return result;
        } catch (error) {
            if (!(error instanceof ReadLimitError)) throw error;
            return ReadLimits.QueryFailure(params, error);
        }
    }

    /**
     * Shared InternalRunView implementation.
     * Handles: view resolution, permissions, field selection, WHERE clause building
     * (view + extra filter + user search + exclude + RLS), ORDER BY, pagination,
     * aggregates, parallel query execution, post-processing, and audit logging.
     */
    protected override async InternalRunView<T = unknown>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return this.RunViewCore<T>(params, contextUser);
    }

    /**
     * Determines whether a RunView invocation is eligible for process-wide single-flight
     * coalescing across concurrent requests.
     */
    protected canCoalesceRunViewInFlight(
        params: RunViewParams | null | undefined,
        countExecutor?: (countSQL: string) => Promise<CountOnlyRow[]>,
    ): boolean {
        if (!params || countExecutor || GetServerSecuritySessionScope(params)) {
            return false;
        }
        if (params.ResultType && params.ResultType !== 'simple' && params.ResultType !== 'count_only') {
            return false;
        }
        if (params.SaveViewResults || params.ForceAuditLog) {
            return false;
        }
        if (this.IsCallerInAmbientTransaction() || this.CurrentTransactionDepth > 0 || this.HasPhysicalTransaction) {
            return false;
        }
        return true;
    }

    /**
     * Builds the deterministic single-flight key for an in-flight RunView execution.
     * Includes connection string, entity/view identity, filter, orderBy, fields, resultType,
     * pagination/keyset cursor, aggregates, and effective user role/row-filter security context.
     */
    protected buildSingleFlightRunViewKey(
        params: RunViewParams,
        contextUser?: UserInfo,
        rlsClauseOut?: { value?: string },
    ): string | null {
        try {
            const user = contextUser ?? this.CurrentUser;
            if (!user) {
                return null;
            }
            const entityInfo = params.EntityName ? this.EntityByName(params.EntityName) : undefined;
            if (entityInfo?.AuditViewRuns && (params.ViewID || params.ViewName || params.ViewEntity)) {
                return null;
            }
            const baseFingerprint = LocalCacheManager.Instance.GenerateRunViewFingerprint(
                params,
                this.InstanceConnectionString,
            );
            const fieldsKey = params.Fields && params.Fields.length > 0
                ? [...params.Fields].map(f => f.trim().toLowerCase()).sort().join(',')
                : '*';
            const rlsClause = entityInfo && typeof entityInfo.GetEffectiveRowFilterWhereClause === 'function'
                ? entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '', undefined, undefined, {
                      HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, 'Read'),
                  })
                : `user:${user.ID ?? ''}`;
            if (rlsClauseOut && entityInfo && typeof entityInfo.GetEffectiveRowFilterWhereClause === 'function') {
                rlsClauseOut.value = rlsClause;
            }
            const roleKey = user.UserRoles && user.UserRoles.length > 0
                ? user.UserRoles.map(r => (r.RoleID ?? '').trim().toLowerCase()).sort().join(',')
                : `user:${user.ID ?? ''}`;
            const aggregatesKey = params.Aggregates && params.Aggregates.length > 0
                ? JSON.stringify(params.Aggregates)
                : '';
            const afterKey = params.AfterKey ? params.AfterKey.ToConcatenatedString() : '';
            const ve = params.ViewEntity as MJUserViewEntityExtended | undefined;
            const viewEntityKey = ve
                ? `${ve.ID ?? ''}:${ve.WhereClause ?? ''}:${ve.SmartFilterWhereClause ?? ''}:${ve.AlternateBaseView ?? ''}`
                : '';
            const abvKey = IsExplicitBaseViewOverride(params)
                ? '__base_override__'
                : (NormalizeAlternateBaseViewName(GetEffectiveAlternateBaseViewName(params)) ?? '');
            return [
                baseFingerprint,
                `f:${fieldsKey}`,
                `rt:${params.ResultType || 'simple'}`,
                `uss:${params.UserSearchString ?? ''}`,
                `vid:${params.ViewID ?? ''}`,
                `vn:${params.ViewName ?? ''}`,
                `ve:${viewEntityKey}`,
                `exRun:${params.ExcludeUserViewRunID ?? ''}`,
                `exAll:${params.ExcludeDataFromAllPriorViewRuns ? '1' : '0'}`,
                `ovEx:${params.OverrideExcludeFilter ?? ''}`,
                `system:${IsSystemUser(contextUser)}`,
                `limit:${GetOrCreateReadLimits().ViewRows(params, contextUser, entityInfo?.UserViewMaxRows)}`,
                `igMax:${params.IgnoreMaxRows ? '1' : '0'}`,
                `max:${params.MaxRows ?? ''}`,
                `start:${params.StartRow ?? ''}`,
                `after:${afterKey}`,
                `ds:${params.DataSource ?? ''}`,
                `abv:${abvKey}`,
                `agg:${aggregatesKey}`,
                `roles:${roleKey}`,
                `rls:${rlsClause}`,
                // Relative date filters resolve against the request time zone, so concurrent requests in different zones must not share a coalesced result.
                ...(params.TimeZone ? [`tz:${params.TimeZone}`] : []),
            ].join('|');
        } catch {
            return null;
        }
    }

    /**
     * Shallow-clones a shared single-flight RunViewResult and its row objects so concurrent
     * callers cannot mutate each other's result arrays or row properties in place.
     */
    protected cloneSingleFlightRunViewResult<T>(result: RunViewResult<unknown>): RunViewResult<T> {
        if (!result) {
            return result as RunViewResult<T>;
        }
        return {
            ...result,
            Results: Array.isArray(result.Results)
                ? result.Results.map(row => (row && typeof row === 'object' ? ({ ...(row as Record<string, unknown>) } as T) : (row as T)))
                : [],
            AggregateResults: result.AggregateResults
                ? result.AggregateResults.map(a => ({ ...a }))
                : undefined,
        };
    }

    /**
     * Returns true when an identical read-only RunView is already in flight in the process-wide
     * single-flight registry. Used by {@link InternalRunViews} so duplicate views in a batch can
     * join an active query immediately without consuming a concurrency slot.
     */
    protected hasInFlightSingleFlightView(params: RunViewParams, contextUser?: UserInfo): boolean {
        if (!this.canCoalesceRunViewInFlight(params)) {
            return false;
        }
        const key = this.buildSingleFlightRunViewKey(params, contextUser);
        return !!key && GenericDatabaseProvider._inFlightRunViews.has(key);
    }

    /**
     * The body of {@link InternalRunView}. `countExecutor`, when supplied, replaces the
     * direct execution of a `count_only` view's COUNT query — {@link InternalRunViews} uses
     * it to coalesce an all-`count_only` batch into one statement (see countOnlyBatch.ts).
     * Everything before that step — permissions, RLS, filter screening — is unchanged.
     */
    protected async RunViewCore<T = unknown>(
        params: RunViewParams,
        contextUser?: UserInfo,
        countExecutor?: (countSQL: string) => Promise<CountOnlyRow[]>,
    ): Promise<RunViewResult<T>> {
        const sessionScope = GetServerSecuritySessionScope(params);
        const effectiveContextUser =
            sessionScope && contextUser
                ? (Object.assign(
                      Object.create(Object.getPrototypeOf(contextUser) as object),
                      contextUser,
                      {
                          SupportAccessScope: {
                              ...(sessionScope.SupportScopeUserID ? { UserID: sessionScope.SupportScopeUserID } : {}),
                              ...(sessionScope.SupportScopeConversationID
                                  ? { ConversationID: sessionScope.SupportScopeConversationID }
                                  : {}),
                          },
                      }
                  ) as UserInfo)
                : contextUser;

        const precomputedRls: { value?: string } = {};
        const singleFlightKey = this.canCoalesceRunViewInFlight(params, countExecutor)
            ? this.buildSingleFlightRunViewKey(params, effectiveContextUser, precomputedRls)
            : null;

        if (singleFlightKey) {
            const existing = GenericDatabaseProvider._inFlightRunViews.get(singleFlightKey);
            if (existing) {
                existing.hasJoiners = true;
                const shared = await existing.promise;
                return this.cloneSingleFlightRunViewResult<T>(shared);
            }

            const entry: {
                promise: Promise<RunViewResult<unknown>>;
                hasJoiners: boolean;
            } = {
                promise: null as unknown as Promise<RunViewResult<unknown>>,
                hasJoiners: false,
            };

            const executionPromise = this.executeRunViewCore<unknown>(params, effectiveContextUser, countExecutor, precomputedRls.value)
                .finally(() => {
                    if (GenericDatabaseProvider._inFlightRunViews.get(singleFlightKey) === entry) {
                        GenericDatabaseProvider._inFlightRunViews.delete(singleFlightKey);
                    }
                });
            entry.promise = executionPromise;
            GenericDatabaseProvider._inFlightRunViews.set(singleFlightKey, entry);

            const result = await executionPromise;
            return entry.hasJoiners
                ? this.cloneSingleFlightRunViewResult<T>(result)
                : (result as RunViewResult<T>);
        }

        return this.executeRunViewCore<T>(params, effectiveContextUser, countExecutor, precomputedRls.value);
    }

    private async executeRunViewCore<T = unknown>(
        params: RunViewParams,
        contextUser?: UserInfo,
        countExecutor?: (countSQL: string) => Promise<CountOnlyRow[]>,
        precomputedUnboundRlsClause?: string,
    ): Promise<RunViewResult<T>> {
        if (params?.Aggregates?.length) {
            LogStatus(`[GenericDatabaseProvider] InternalRunView received aggregates: entityName=${params.EntityName}, viewID=${params.ViewID}, viewName=${params.ViewName}, aggregateCount=${params.Aggregates.length}`);
        }

        const startTime = new Date();
        // The entity the view reads, once resolved — the catch below needs it to tell a restricted
        // caller's "no such column" apart from any other failure.
        let resolvedEntity: EntityInfo | null = null;
        try {
            if (!params) return null as unknown as RunViewResult<T>;

            const user = contextUser ?? this.CurrentUser;
            if (!user) throw MarkClientSafeRefusal(new Error('User not found in metadata and no contextUser provided to RunView()'));

            // ── View / Entity resolution ──
            let viewEntity: MJUserViewEntityExtended | null = null;
            let entityInfo: EntityInfo | null = null;

            viewEntity = await this.LoadRunViewEntity(params, contextUser);

            if (!viewEntity) {
                if (!params.EntityName || params.EntityName.length === 0) throw MarkClientSafeRefusal(new Error('EntityName is required when ViewID or ViewName is not provided'));
                entityInfo = this.EntityByName(params.EntityName) ?? null;
                if (!entityInfo) throw new Error(`Entity ${params.EntityName} not found in metadata`);
            } else {
                entityInfo = this.EntityByID(viewEntity!.EntityID) ?? null;
                if (!entityInfo) throw new Error(`Entity ID: ${viewEntity.EntityID} not found in metadata`);
                if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
                    const requestedEntity = this.EntityByName(params.EntityName.trim());
                    if (!requestedEntity || !UUIDsEqual(requestedEntity.ID, entityInfo.ID)) {
                        throw new Error(
                            `EntityName '${params.EntityName}' does not match view '${viewEntity.Name ?? viewEntity.ID}' target entity '${entityInfo.Name}'.`
                        );
                    }
                }
            }

            this.CheckUserReadPermissions(entityInfo.Name, user);
            this.assertRecordAccessIndexEntityReadAllowed(entityInfo, user);
            resolvedEntity = entityInfo;

            if (
                params.Aggregates &&
                params.Aggregates.length > 0 &&
                this.IsPostRunViewProtectedEntity(entityInfo.Name) &&
                !this.isSystemCaller(user)
            ) {
                throw MarkClientSafeRefusal(new Error(
                    `Access denied: aggregate queries are not allowed on PostRunView-protected entity '${entityInfo.Name}' because PostRunView hooks cannot filter SQL aggregates.`
                ));
            }

            // A stored view's properties: refused here (Success:false, naming the property) before any SQL runs.
            const propertyFilter = this.BuildViewPropertyFilter(viewEntity, entityInfo, params, user);

            const limits = GetOrCreateReadLimits();
            const rowLimit = limits.ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
            // Complete reads (IgnoreMaxRows without explicit MaxRows) probe beyond the deployment ceiling.
            const hasExplicitOrEntityPageCap =
                (params.MaxRows != null && params.MaxRows > 0) ||
                (params.IgnoreMaxRows !== true && (
                    Boolean(params.AfterKey) ||
                    (entityInfo.UserViewMaxRows != null && entityInfo.UserViewMaxRows > 0)
                ));
            const fetchRows = rowLimit === Infinity
                ? 0
                : (hasExplicitOrEntityPageCap ? rowLimit : ReadLimits.FetchRows(rowLimit));

            // ── External data source dispatch ──
            // Entities backed by an external data source are proxied live through a
            // driver and have no view/sproc in the MJ DB, so delegate before any SQL
            // generation. This is a no-op for every MJ-DB entity (ExternalDataSourceID null).
            if (entityInfo.ExternalDataSourceID) {
                // Refuse rather than silently bypass Row-Level Security — a remote system can't
                // enforce MJ's RLS WHERE clauses, so returning unfiltered rows would be a data leak.
                this.assertExternalReadAllowedUnderRLS(entityInfo, user);
                // Refuse params we can't honor remotely rather than silently dropping them — most
                // importantly AfterKey, which would otherwise return the same page on every call.
                this.assertExternalRunViewParamsSupported(params, entityInfo.Name, viewEntity);
                if (propertyFilter) {
                    throw new Error(`View properties are not supported for external-data-source entity '${entityInfo.Name}'.`);
                }
                // A saved view's stored WhereClause/OrderBy live on viewEntity, not params, and the
                // normal SQL path that applies them runs below this early return — so fold them in
                // here, else a UserView over an external entity silently returns unfiltered rows.
                const externalParams = await this.mergeExternalViewParams(params, viewEntity, user, entityInfo);
                this.assertExternalClausesRespectFieldSecurity(entityInfo, externalParams, user);
                const externalRouter = this.resolveExternalReadRouterOrThrow(`Entity '${entityInfo.Name}'`);
                const request = Number.isFinite(rowLimit) ? { ...externalParams, MaxRows: fetchRows, IgnoreMaxRows: false } : externalParams;
                const externalResult = await externalRouter.RunViewExternal<T>(entityInfo, request, user, this);
                if (!externalResult.Success) return IsClientSafeRefusal(externalResult) ? externalResult : ReadLimits.ViewFailure<T>(new Error());
                limits.AssertRows(externalResult.Results.length, rowLimit);
                // Apply the same row post-processing MJ-DB reads get (field decryption + datetime
                // normalization). Without this, an Encrypt-flagged external field surfaces as ciphertext.
                if (externalResult.Success && externalResult.Results && externalResult.Results.length > 0) {
                    // Generic-erasure boundary: PostProcessRows operates on Record<string,unknown>[]
                    // but Results is typed T[]; the double-cast bridges that erasure (not a lazy `any`).
                    const rows = externalResult.Results as unknown as Record<string, unknown>[];
                    const processed = (await this.PostProcessRows(rows, entityInfo, user, {
                        preserveRestrictedApiCiphertext: Boolean(params.PreserveRestrictedApiCiphertext),
                        preserveAllCiphertext: Boolean(params.PreserveAllCiphertext),
                    })) as unknown as T[];
                    externalResult.Results = this.projectExternalRowsForCaller(processed, entityInfo, externalParams, user);
                }
                return externalResult;
            }

            // ── Parameters (transform user-provided SQL clauses for platform compatibility) ──
            const compileNow = new Date();
            const queryParameters: RowFilterBoundParameter[] = [];
            const extraFilter: string = this.PrepareExtraFilterSQL((params.ExtraFilter as string) || '', entityInfo, params.Parameters, queryParameters);
            const userSearchString: string = params.UserSearchString ?? '';
            const excludeUserViewRunID: string = params.ExcludeUserViewRunID ?? '';
            const overrideExcludeFilter: string = params.OverrideExcludeFilter ?? '';
            const saveViewResults: boolean = params.SaveViewResults ?? false;
            this.AssertClauseFragmentIsSingleStatement(extraFilter, 'ExtraFilter');
            this.AssertClauseFragmentIsSingleStatement(overrideExcludeFilter, 'OverrideExcludeFilter');
            // Field-level security on the clauses as this provider runs them, now that a ViewID- or
            // ViewName-only request has an entity. Before any SQL, like every other screen here.
            this.AssertClausesRespectFieldSecurityForEntity(entityInfo, [
                extraFilter,
                overrideExcludeFilter,
                ...(params.Aggregates ?? []).map(a => a?.expression),
            ], user);

            // ── TOP / pagination mode ──
            // Keyset (AfterKey) takes precedence: validate now so failures are early, predictable,
            // and never silently degrade to OFFSET. Throws AfterKeyNotSupportedError if invalid.
            const usingKeyset = !!params.AfterKey;
            let keysetSeekPredicate = '';
            let keysetDirection: 'ASC' | 'DESC' = 'ASC';
            let keysetPkColumnName = '';
            if (usingKeyset) {
                const seek = this.BuildKeysetSeekClause(entityInfo, params);
                keysetSeekPredicate = seek.seekPredicate;
                keysetDirection = seek.direction;
                keysetPkColumnName = seek.pkColumnName;
            }

            // usingPagination is the OFFSET-based path; keyset uses TOP/LIMIT semantics like a
            // non-paginated query, so we never set usingPagination=true when AfterKey is present.
            const usingPagination = !usingKeyset && !!(params.MaxRows && params.MaxRows > 0 && params.StartRow !== undefined && params.StartRow >= 0);
            const maxRowsForQuery = Number.isFinite(fetchRows) ? fetchRows : 0;
            const topSQL = (!usingPagination || !entityInfo.PrimaryKeys.length) && maxRowsForQuery ? this.BuildTopClause(maxRowsForQuery) : '';

            // ── Field selection ──
            const fields: string = this.getRunTimeViewFieldString(params, viewEntity, user);

            // ── Build SELECT and COUNT SQL ──
            // DataSource:'Materialized' routes the read to the entity's materialized wrapper view
            // (same shape, so RLS/paging/fields all apply identically); AlternateBaseView routes to
            // a registered alternate base view (which may also live in a custom schema); default stays the live base view.
            const effectiveTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, params, contextUser, viewEntity);
            const effectiveBaseView = effectiveTarget.viewName;
            const effectiveSchemaName = effectiveTarget.schemaName;
            const topFragment = topSQL ? topSQL + ' ' : '';
            let viewSQL = `SELECT ${topFragment}${fields} FROM ${this.QuoteSchemaAndView(effectiveSchemaName, effectiveBaseView)}`;
            let countSQL: string | null = null;

            // ── WHERE clause assembly ──
            let whereSQL = '';
            let bHasWhere = false;

            const structuredFilter: string = params.Filter
                ? await this.compileStructuredFilterForTarget(
                    params.Filter,
                    entityInfo,
                    user,
                    { schemaName: effectiveSchemaName, viewName: effectiveBaseView },
                    compileNow,
                    queryParameters,
                    false,
                    params.TimeZone,
                )
                : '';

            // 1. View where clause (or runtime-compiled structured FilterState)
            const runtimeViewFilter = this.parseRuntimeCompiledViewFilter(viewEntity);
            if (runtimeViewFilter) {
                const compiledViewWhere = await this.compileStructuredFilterForTarget(
                    runtimeViewFilter,
                    entityInfo,
                    user,
                    { schemaName: effectiveSchemaName, viewName: effectiveBaseView },
                    compileNow,
                    queryParameters,
                    true,
                    params.TimeZone,
                );
                if (compiledViewWhere.length > 0) {
                    whereSQL = `(${compiledViewWhere})`;
                    bHasWhere = true;
                }
            } else if (viewEntity?.WhereClause && viewEntity.WhereClause.length > 0) {
                const runtimeFragments = new Map<string, string>();
                const renderedWhere = await this.RenderViewWhereClause(
                    viewEntity,
                    user,
                    [],
                    queryParameters,
                    compileNow,
                    runtimeFragments,
                    undefined,
                    undefined,
                    params.TimeZone,
                );
                // SECURITY: a stored view WhereClause originates from a client save, so the rendered
                // clause passes the full client-clause screen (ScreenStoredViewWhereClause) and the
                // keyword denylist ExtraFilter gets. The one exemption is CustomWhereClause views:
                // those are admin-authored (MJUserViewEntityServer's save gate restricts setting/
                // changing them to Owner-type users) and may legitimately contain constructs the
                // screens block. Auto-generated clauses (FilterState / SmartFilter / nested
                // {%UserView%} templates) are written against entity base views, which the screens
                // permit when the running user reads each of those entities unscoped.
                // Nested runtime-compiled {%UserView%} subqueries were already compiled with per-hop
                // permission/FLS/RLS enforcement and native dialect SQL, and are held in
                // runtimeFragments until after screening and external-SQL rewriting of the outer clause.
                this.ScreenStoredViewWhereClause(viewEntity, renderedWhere, user);
                // Field-level security covers CustomWhereClause views too: their clause is
                // admin-written, but it still runs as the acting user and could read a column
                // that user is denied.
                this.AssertClausesRespectFieldSecurityForEntity(entityInfo, [renderedWhere], user);
                const isCustomWhereClause = !!viewEntity.CustomWhereClause; // truthy — the DB may hand back true or 1
                if (!isCustomWhereClause && !this.ValidateUserProvidedSQLClause(renderedWhere)) {
                    throw MarkClientSafeRefusal(new Error(`Invalid view WhereClause for view '${viewEntity.Name ?? viewEntity.ID}': contains one or more forbidden keywords`));
                }
                // The filter builder saves WhereClauses in SQL Server syntax (`[Field] LIKE ...`), so the
                // rendered clause gets the same platform rewrite as ExtraFilter. Without it PostgreSQL
                // rejects every filtered saved view run here: `syntax error at or near "["`.
                let viewWhereSQL = this.TransformExternalSQLClause(renderedWhere, entityInfo);
                // CustomWhereClause views too: an unbalanced clause would take row-level security
                // out of force for everyone who runs the view. Only their admin-written text may
                // carry comments. Checked after the rewrite, since that is the text that runs.
                this.AssertClauseBalanced(viewWhereSQL, `view WhereClause for view '${viewEntity.Name ?? viewEntity.ID}'`, {
                    AllowComments: isCustomWhereClause,
                });
                for (const [placeholder, compiledFragment] of runtimeFragments.entries()) {
                    viewWhereSQL = viewWhereSQL.replace(placeholder, () => compiledFragment);
                }
                whereSQL = `(${viewWhereSQL})`;
                bHasWhere = true;
            }

            // 2. ExtraFilter
            if (extraFilter.length > 0) {
                if (!this.ValidateUserProvidedSQLClause(extraFilter))
                    throw MarkClientSafeRefusal(new Error('Invalid ExtraFilter: contains one or more forbidden keywords'));
                whereSQL = bHasWhere ? `${whereSQL} AND (${extraFilter})` : `(${extraFilter})`;
                bHasWhere = true;
            }

            // 2a. Structured Filter (CompositeFilter / CompositeFilterDescriptor)
            if (structuredFilter.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${structuredFilter})` : `(${structuredFilter})`;
                bHasWhere = true;
            }

            // 2b. View properties: one typed predicate per property with a value, after the view's
            //     own clause and ExtraFilter. Row-level security is still ANDed on below.
            if (propertyFilter.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${propertyFilter})` : `(${propertyFilter})`;
                bHasWhere = true;
            }

            // 3. User search string
            //
            // 🚨 NOT screened by ValidateUserProvidedSQLClause (#4392). That denylist exists for
            // caller-supplied SQL FRAGMENTS (ExtraFilter / OrderBy / OverrideExcludeFilter, both
            // still screened above and below). UserSearchString is not a fragment — it is the free
            // text a person typed into a search box, and createViewUserSearchSQL never splices it
            // into SQL as one: it builds every predicate itself from IncludeInUserSearchAPI
            // metadata and lands the text only INSIDE a string literal, with single quotes doubled
            // and LIKE metacharacters escaped under an explicit ESCAPE.
            //
            // Screening it as SQL rejected ordinary searches. The denylist word-boundary-matches
            // keywords against the raw text, so "Union Pacific", "Update Request" and "drop
            // shipment" were all refused — and the grid surfaced a null error message, so the
            // search box simply appeared broken.
            //
            // Quote-doubling, not keyword matching, is the correct protection for a value landing
            // in a literal: it is what keeps the text inside the quotes, where no keyword it
            // contains can mean anything to the parser.
            if (userSearchString.length > 0) {
                const sUserSearchSQL = this.createViewUserSearchSQL(entityInfo, userSearchString, user, this.ResolveRequestDeniedReadFields(params, entityInfo, user));
                if (sUserSearchSQL.length > 0) {
                    whereSQL = bHasWhere ? `${whereSQL} AND (${sUserSearchSQL})` : `(${sUserSearchSQL})`;
                    bHasWhere = true;
                }
            }

            // 4. Exclude UserViewRunID
            if ((excludeUserViewRunID.length > 0) || params.ExcludeDataFromAllPriorViewRuns === true) {
                // vwUserViewRunDetails.RecordID holds ONE bare primary-key value per row (see
                // executeSQLForUserViewRunLogging, which fills it from a single-column SELECT), so the
                // `<pk> NOT IN (SELECT RecordID ...)` exclusion is only meaningful for a single-column key.
                // For a composite key a one-column NOT IN would silently drop every row that shares the
                // first column's value with a prior run — refuse rather than return the wrong rows.
                this.assertSingleColumnPrimaryKey(entityInfo, 'ExcludeUserViewRunID / ExcludeDataFromAllPriorViewRuns');
                let sExcludeSQL = `${this.QuoteIdentifier(entityInfo.FirstPrimaryKey.Name)} NOT IN (SELECT RecordID FROM ${this.QuoteSchemaAndView(this.MJCoreSchemaName, 'vwUserViewRunDetails')} WHERE EntityID='${viewEntity?.EntityID}' AND`; // first-pk-ok: guarded above — view-run RecordID is a single bare key value, PrimaryKeys.length === 1 enforced
                if (params.ExcludeDataFromAllPriorViewRuns === true) {
                    // SECURITY: the view ID is interpolated; a loaded view's ID is always a GUID.
                    if (!IsValidUUID(String(viewEntity?.ID ?? '')))
                        throw MarkClientSafeRefusal(new Error(`ExcludeDataFromAllPriorViewRuns requires a saved view with a GUID ID`));
                    sExcludeSQL += ` UserViewID='${viewEntity?.ID}')`;
                }
                else {
                    // SECURITY: excludeUserViewRunID is user-supplied (GraphQL input) and is
                    // interpolated directly into SQL here. Unlike ExtraFilter/OrderBy/
                    // OverrideExcludeFilter (all passed through ValidateUserProvidedSQLClause —
                    // UserSearchString is free text and is escaped into a literal instead, #4392),
                    // this value historically had NO validation — allowing SQL injection into the
                    // view WHERE clause. It is only ever a UserViewRun.ID (a GUID), so reject
                    // anything that is not a well-formed GUID before it reaches the query.
                    if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(excludeUserViewRunID))
                        throw MarkClientSafeRefusal(new Error(`Invalid ExcludeUserViewRunID: must be a GUID`));
                    sExcludeSQL += ` UserViewRunID='${excludeUserViewRunID}')`;
                }

                if (overrideExcludeFilter.length > 0) {
                    if (!this.ValidateUserProvidedSQLClause(overrideExcludeFilter))
                        throw new Error(`Invalid OverrideExcludeFilter: ${overrideExcludeFilter}, contains one more for forbidden keywords`);
                    this.AssertClauseBalanced(overrideExcludeFilter, 'OverrideExcludeFilter');
                    sExcludeSQL += ' OR (' + overrideExcludeFilter + ')';
                }
                whereSQL = bHasWhere ? `${whereSQL} AND (${sExcludeSQL})` : `(${sExcludeSQL})`;
                bHasWhere = true;
            }

            if (bHasWhere) {
                const preserveCountCoalescerLiteralPath =
                    Boolean(countExecutor) && params.ResultType === 'count_only' && queryParameters.length === 0;
                if (!preserveCountCoalescerLiteralPath) {
                    const autoParam = AutoParameterizeLiteralUUIDs(
                        [whereSQL],
                        entityInfo,
                        this.Entities ?? [],
                        this.Dialect,
                        queryParameters.length,
                    );
                    if (autoParam.RewroteAny) {
                        whereSQL = autoParam.Clauses[0];
                        queryParameters.push(...autoParam.Parameters);
                    }
                }
            }

            // 5. Row-Level Security — role RLS AND API-key row filters (GetEffectiveRowFilterWhereClause; the role-RLS exemption applies only to the role layer)
            //    When a PreRunView security hook explicitly opted in (`SubsumesRoleFilter: true` with an
            //    explicit `SubsumedRoleFilterIDs` allow-list) AND positive DB RLS health proof holds for
            //    this entity AND every active role filter for the caller is in that allow-list, skip
            //    duplicating the role-RLS SQL clause in the outer WHERE (API-key row filters still apply).
            //    In EVERY other case (null report, non-healthy status, exempt login, non-passed probe,
            //    missing/drifted/needs-reconciliation entity, non-opting-in predicate, or any custom
            //    role filter), keep the app-layer role filter (slower and correct).
            const serverSecurityPredicates = GetServerSecurityPredicates(params);
            const isMaterializedRead =
                IsMaterializedDataSource(params?.DataSource) ||
                effectiveBaseView.trim().toLowerCase().startsWith('materialized_');
            const skipAppLayerRoleRLS = this.shouldSkipAppLayerRoleRLS(params, entityInfo, user, isMaterializedRead);
            const logsViewRun = !!(viewEntity?.ID && String(viewEntity.ID).length > 0 && saveViewResults && user);
            const rlsBinder = countExecutor || logsViewRun
                ? null
                : this.CreateRowFilterParameterBinder(queryParameters.length);
            const rawRlsWhereClause =
                precomputedUnboundRlsClause === '' || (!rlsBinder && !skipAppLayerRoleRLS && precomputedUnboundRlsClause !== undefined)
                    ? precomputedUnboundRlsClause
                    : entityInfo.GetEffectiveRowFilterWhereClause(
                        user,
                        EntityPermissionType.Read,
                        '',
                        rlsBinder ?? undefined,
                        undefined,
                        {
                            ...(skipAppLayerRoleRLS ? { SkipRoleClause: true } : {}),
                            HasNativePolicy: !isMaterializedRead && this.entityHasNativeRLSPolicy(entityInfo, 'Read'),
                        }
                    );
            const rlsWhereClause = rawRlsWhereClause
                ? this.RewriteRLSClauseForTargetRelation(
                    rawRlsWhereClause,
                    entityInfo,
                    effectiveBaseView,
                    effectiveSchemaName,
                    user,
                    rlsBinder,
                )
                : '';
            const rlsParameters: RowFilterBoundParameter[] = rlsBinder?.Parameters ?? [];
            const combinedBoundParameters: RowFilterBoundParameter[] = [...queryParameters, ...rlsParameters];
            const boundParameters: RowFilterBoundParameter[] | undefined =
                combinedBoundParameters.length > 0 ? combinedBoundParameters : undefined;
            if (rlsWhereClause && rlsWhereClause.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${rlsWhereClause})` : `(${rlsWhereClause})`;
                bHasWhere = true;
            }

            // 5b. Server-authored PreRunView security predicates (Finding 427): attached via the
            //     AttachServerSecurityPredicate Symbol channel so server security hooks (such as
            //     PostgreSQL's bounded WITH RECURSIVE artifact delegation walk) are ANDed beside
            //     Row-Level Security without weakening ValidateUserProvidedSQLClause for caller ExtraFilter.
            for (const pred of serverSecurityPredicates) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${pred})` : `(${pred})`;
                bHasWhere = true;
            }

            // 6. Keyset (AfterKey) seek predicate — only on the data query, NOT the count query.
            //    The count is the total matching the user-visible filters; the seek predicate is
            //    a pagination cursor, conceptually distinct from "how many records match overall".
            const seekPredicateForData = usingKeyset ? keysetSeekPredicate : '';

            // ── COUNT query assembly (with automatic BaseTable rewrite when safe) ──
            const isCountOnly = params.ResultType === 'count_only';
            if (isCountOnly) {
                const isStandardBaseView = !effectiveBaseView ||
                    (entityInfo.BaseView && effectiveBaseView.trim().toLowerCase() === entityInfo.BaseView.trim().toLowerCase());
                const countTarget = (isStandardBaseView && this.CanCountFromBaseTable(entityInfo, whereSQL))
                    ? this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable)
                    : this.QuoteSchemaAndView(effectiveSchemaName, effectiveBaseView);
                countSQL = `SELECT COUNT(*) AS ${this.QuoteIdentifier('TotalRowCount')} FROM ${countTarget}`;
            } else {
                countSQL = this.BuildTotalRowCountSQL(entityInfo, usingPagination, maxRowsForQuery, effectiveBaseView, effectiveSchemaName, whereSQL);
            }

            if (bHasWhere) {
                viewSQL += ` WHERE ${whereSQL}`;
                if (countSQL) countSQL += ` WHERE ${whereSQL}`;
            }
            if (seekPredicateForData) {
                viewSQL += bHasWhere ? ` AND (${seekPredicateForData})` : ` WHERE (${seekPredicateForData})`;
            }

            // ── ORDER BY (transform user-provided clause for platform compatibility) ──
            // For keyset (AfterKey) mode, we force ORDER BY <pk> <direction> regardless of the
            // caller's OrderBy — BuildKeysetSeekClause already validated that any caller-provided
            // OrderBy referenced the PK and we use the resolved direction.
            let rawOrderBy: string;
            let orderByIsPkFallback = false;
            if (usingKeyset) {
                rawOrderBy = `${keysetPkColumnName} ${keysetDirection}`;
            } else {
                rawOrderBy = params.OrderBy ? (params.OrderBy as string) : (viewEntity ? viewEntity.OrderByClause ?? '' : '');
                // An overflow probe never serves a partial page. Avoid introducing a sort on a complete read.
                const needsPageOrder = (params.MaxRows ?? 0) > 0 || (entityInfo.UserViewMaxRows ?? 0) > 0;
                if (rawOrderBy.trim().length === 0 && needsPageOrder && maxRowsForQuery > 0 && entityInfo.PrimaryKeys.length > 0) {
                    // ── DETERMINISM FALLBACK ──
                    // A row-LIMITED query with no ORDER BY returns an ARBITRARY subset: `TOP N` /
                    // `LIMIT N` without an ordering is undefined by definition, and the engine is
                    // free to return different rows run to run (or between two runs of the *same*
                    // walk). Order by the PK so "the first N rows" means something.
                    //
                    // This is what broke keyset (AfterKey) pagination end to end. Page 1 of a walk
                    // has no cursor yet, so `usingKeyset` is false and it landed here unordered,
                    // while page 2+ force `ORDER BY <pk>` + `<pk> > @afterKey`. The two pages were
                    // ordered differently, so a walk both RE-RETURNED page-1 rows and could silently
                    // MISS others. Reproduced as 4 duplicates in an 8-row page (IT25 V10).
                    //
                    // OFFSET pagination already had exactly this fallback (see the pagination block
                    // below); it was simply never applied to the TOP/LIMIT path. Same PK, so a
                    // keyset walk's page 1 now agrees with every later page.
                    //
                    // Every PK column is listed: for a composite key, ordering by the first column
                    // alone leaves rows that share that value in undefined order — the same
                    // arbitrary-subset problem this fallback exists to remove. Single-column keys
                    // produce exactly `ORDER BY <pk>` as before.
                    rawOrderBy = this.buildPrimaryKeyOrderBy(entityInfo);
                    orderByIsPkFallback = true;
                }
            }
            const orderBy: string = rawOrderBy.length > 0
                ? (usingKeyset || orderByIsPkFallback ? rawOrderBy : this.TransformExternalSQLClause(rawOrderBy, entityInfo))
                : '';
            if (orderBy.length > 0 && !usingKeyset && !orderByIsPkFallback) {
                this.AssertClauseFragmentIsSingleStatement(orderBy, 'OrderBy');
                this.AssertSortRespectsFieldSecurityForEntity(entityInfo, [orderBy], user);
                // No caller OrderBy means the sort came from the saved view's stored sort state.
                if (!params.OrderBy && viewEntity) this.ScreenStoredViewOrderBy(orderBy, user);
            }

            // View run logging (SQL Server-specific, others return null)
            let userViewRunID = '';
            if (viewEntity?.ID && String(viewEntity.ID).length > 0 && saveViewResults && user) {
                // Pass entityInfo + effectiveBaseView so the logged read honors DataSource:'Materialized'
                // (reads the snapshot). effectiveBaseView === entityInfo.BaseView on the default live path,
                // so non-materialized reads are unchanged.
                const logResult = await this.executeSQLForUserViewRunLogging(
                    Number(viewEntity.ID), entityInfo, effectiveBaseView, whereSQL, orderBy, user, effectiveSchemaName, queryParameters,
                );
                if (logResult) {
                    viewSQL = logResult.executeViewSQL;
                    userViewRunID = logResult.runID;
                } else if (orderBy.length > 0) {
                    if (!usingKeyset && !orderByIsPkFallback && !this.ValidateUserProvidedSQLClause(orderBy)) throw new Error(FormatInvalidSQLClauseError('OrderBy', orderBy));
                    viewSQL += ` ORDER BY ${orderBy}`;
                }
            } else if (orderBy.length > 0) {
                if (!usingKeyset && !orderByIsPkFallback && !this.ValidateUserProvidedSQLClause(orderBy)) throw new Error(FormatInvalidSQLClauseError('OrderBy', orderBy));
                viewSQL += ` ORDER BY ${orderBy}`;
            }

            // ── Pagination / Non-paginated limit ──
            if (usingPagination && entityInfo.PrimaryKeys.length > 0) {
                // Belt-and-braces: the determinism fallback above already supplies ORDER BY <PK>
                // for every row-limited query (pagination included), so `orderBy` is normally
                // non-empty here. Kept because OFFSET/FETCH is a hard SYNTAX error without an
                // ORDER BY — if the fallback above is ever narrowed, this must still hold.
                if (!orderBy) {
                    viewSQL += ` ORDER BY ${this.buildPrimaryKeyOrderBy(entityInfo)}`;
                }
                viewSQL += ' ' + this.BuildPaginationSQL(params.MaxRows!, params.StartRow!);
            } else if (!topSQL && maxRowsForQuery > 0) {
                // Platform doesn't use TOP (e.g., PG uses LIMIT at end of query).
                // This also covers the usingKeyset case on PG: topSQL is set to empty by PG's
                // BuildTopClause, so we fall here and emit LIMIT N at the end.
                const limitSQL = this.BuildNonPaginatedLimitSQL(maxRowsForQuery);
                if (limitSQL) viewSQL += ' ' + limitSQL;
            }

            // ── Aggregates ──
            let aggregateSQL: string | null = null;
            let aggregateValidationErrors: AggregateResult[] = [];
            if (params.Aggregates && params.Aggregates.length > 0) {
                // Aggregate over the SAME source the rows/count came from — effectiveBaseView, so a caller
                // asking for DataSource:'Materialized' gets aggregates over the snapshot, not the live view.
                const aggregateBuild = this.BuildAggregateSQL(
                    params.Aggregates, entityInfo, effectiveSchemaName, effectiveBaseView, whereSQL,
                );
                aggregateSQL = aggregateBuild.aggregateSQL;
                aggregateValidationErrors = aggregateBuild.validationErrors;
                this.assertAggregateRefusalsAreNotColumnProbes(aggregateValidationErrors, entityInfo, user);
            }

            // ── Execute queries (single TDS batch via ExecuteSQLBatch when multiple SQL statements are needed) ──
            const sqlQueries: string[] = [];
            const sqlQueryKeys: string[] = [];
            let countExecutorPromise: Promise<unknown> | null = null;

            if (params.ResultType !== 'count_only') {
                sqlQueries.push(viewSQL);
                sqlQueryKeys.push('data');
            }

            const maxRowsUsed = maxRowsForQuery;
            // SkipTotalRowCount is an explicit caller opt-out of the count (see RunViewParams);
            // count_only still counts — that result IS the count, the flag cannot mean anything there.
            const skipCount = params.SkipTotalRowCount === true && params.ResultType !== 'count_only';
            const willNeedCount = countSQL && ((usingPagination && !skipCount) || params.ResultType === 'count_only');
            if (willNeedCount) {
                if (countExecutor && params.ResultType === 'count_only' && combinedBoundParameters.length === 0) {
                    countExecutorPromise = countExecutor(countSQL!);
                } else {
                    sqlQueries.push(countSQL!);
                    sqlQueryKeys.push('count');
                }
            }

            const aggregateStartTime = Date.now();
            if (aggregateSQL) {
                sqlQueries.push(aggregateSQL);
                sqlQueryKeys.push('aggregate');
            }

            // Combine ExtraFilter / structured / auto-parameterized UUID parameters with RLS binder
            // parameters (whose indices/prefixes start after `queryParameters.length`).
            const boundParams: RowFilterBoundParameter[] | undefined = boundParameters;
            const boundBatchParams = boundParams ? sqlQueries.map(() => boundParams) : undefined;
            const resultMap: Record<string, unknown> = {};
            if (sqlQueries.length === 1 && !countExecutorPromise) {
                resultMap[sqlQueryKeys[0]] = await this.ExecuteSQL(sqlQueries[0], boundParams, undefined, contextUser);
            } else if (sqlQueries.length > 1 && boundParams && !countExecutorPromise) {
                const batchResults = await this.ExecuteSQLBatchWithSharedParameters(sqlQueries, boundParams, undefined, contextUser);
                sqlQueryKeys.forEach((key, index) => { resultMap[key] = batchResults[index]; });
            } else if (sqlQueries.length > 0 && countExecutorPromise) {
                const [batchResults, countRes] = await Promise.all([
                    sqlQueries.length === 1
                        ? this.ExecuteSQL(sqlQueries[0], boundParams, undefined, contextUser).then(r => [r])
                        : this.ExecuteSQLBatch(sqlQueries, boundBatchParams, undefined, contextUser),
                    countExecutorPromise,
                ]);
                sqlQueryKeys.forEach((key, index) => { resultMap[key] = batchResults[index]; });
                resultMap['count'] = countRes;
            } else if (sqlQueries.length > 1) {
                const batchResults = await this.ExecuteSQLBatch(sqlQueries, boundBatchParams, undefined, contextUser);
                sqlQueryKeys.forEach((key, index) => { resultMap[key] = batchResults[index]; });
            } else if (countExecutorPromise) {
                resultMap['count'] = await countExecutorPromise;
            }

            // ── Process data rows ──
            let retData = (resultMap['data'] as Record<string, unknown>[]) || [];
            limits.AssertRows(retData.length, rowLimit);
            if (retData.length > 0 && params.ResultType !== 'count_only') {
                retData = await this.PostProcessRows(retData, entityInfo, user, {
                    preserveRestrictedApiCiphertext: Boolean(params.PreserveRestrictedApiCiphertext),
                    preserveAllCiphertext: Boolean(params.PreserveAllCiphertext),
                });
            }

            // ── Process count ──
            let rowCount: number | null = null;
            if (willNeedCount && resultMap['count']) {
                const countResult = resultMap['count'] as { TotalRowCount: number }[];
                if (countResult && countResult.length > 0) rowCount = countResult[0].TotalRowCount;
            } else if (countSQL && maxRowsUsed && retData.length === maxRowsUsed && !skipCount) {
                // A row-limited read that came back FULL may have been truncated, so the total is
                // worth a second round trip: this is what makes Explorer's "100 of 299" correct.
                //
                // That round trip is SEQUENTIAL: it runs after the data query has already resolved,
                // so it is a full extra trip on the critical path, not a parallel one. For a
                // single-row probe it fires on every hit. Measured on a live tenant over a
                // 120-second census: 1,000 record-map lookups fired 721 of these counts and 800 row
                // lookups fired 600 — 1,321 extra round trips totalling 9,760 ms, 11.4% of ALL SQL
                // time in the window, with nothing reading a single result. Callers that only read
                // `Results` opt out explicitly with RunViewParams.SkipTotalRowCount; the provider
                // never infers that from the value of MaxRows.
                const countResult = await this.ExecuteSQL<{ TotalRowCount: number }>(countSQL, boundParams, undefined, contextUser);
                if (countResult && countResult.length > 0) rowCount = countResult[0].TotalRowCount;
            }

            // ── Process aggregates ──
            let aggregateResults: AggregateResult[] | undefined;
            let aggregateExecutionTime: number | undefined;
            if (params.Aggregates && params.Aggregates.length > 0) {
                aggregateExecutionTime = Date.now() - aggregateStartTime;
                if (resultMap['aggregate']) {
                    const rawAggregateResult = resultMap['aggregate'] as Record<string, unknown>[];
                    if (rawAggregateResult && rawAggregateResult.length > 0) {
                        const row = rawAggregateResult[0];
                        aggregateResults = [];
                        let validExprIndex = 0;
                        for (let i = 0; i < params.Aggregates.length; i++) {
                            const agg = params.Aggregates[i];
                            const alias = agg.alias || agg.expression;
                            const validationError = aggregateValidationErrors.find(e => e.expression === agg.expression);
                            if (validationError) {
                                aggregateResults.push(validationError);
                            } else {
                                const rawValue = row[`Agg_${validExprIndex}`];
                                const value: AggregateValue = rawValue === undefined ? null : rawValue as AggregateValue;
                                aggregateResults.push({ expression: agg.expression, alias, value, error: undefined });
                                validExprIndex++;
                            }
                        }
                    }
                } else if (aggregateValidationErrors.length > 0) {
                    aggregateResults = aggregateValidationErrors;
                }
            }

            // ── Audit log ──
            const stopTime = new Date();
            if (params.ForceAuditLog || (viewEntity?.ID && (!extraFilter || extraFilter.trim().length === 0) && entityInfo.AuditViewRuns)) {
                this.CreateAuditLogRecord(user, 'Run View', 'Run View', 'Success',
                    JSON.stringify({ ViewID: viewEntity?.ID, ViewName: viewEntity?.Name, Description: params.AuditLogDescription, RowCount: retData.length, SQL: viewSQL }),
                    entityInfo.ID, null, params.AuditLogDescription ?? null, null,
                );
            }

            const rowLimitApplied = params.ResultType !== 'count_only' &&
                GenericDatabaseProvider.wasRowLimitApplied(params, retData.length, maxRowsUsed, rowCount);
            return {
                RowCount: params.ResultType === 'count_only' ? rowCount : retData.length,
                TotalRowCount: skipCount ? undefined : rowCount ?? retData.length,
                Results: retData as T[],
                ...(rowLimitApplied ? { RowLimitApplied: true } : {}),
                UserViewRunID: userViewRunID,
                ExecutionTime: stopTime.getTime() - startTime.getTime(),
                Success: true,
                ErrorMessage: '',
                AggregateResults: aggregateResults,
                AggregateExecutionTime: aggregateExecutionTime,
            } as RunViewResult<T>;
        } catch (e) {
            // A field-security refusal throws, as the provider's pre-cache gate does, and a
            // restricted caller's "no such column" becomes the same refusal — so a denied column
            // and a missing one look identical however the request reached this point.
            const fieldSecurityError = this.fieldSecurityErrorFor(e, resolvedEntity, contextUser ?? this.CurrentUser);
            if (fieldSecurityError) {
                throw fieldSecurityError;
            }

            LogError(e);
            const failed = ReadLimits.ViewFailure<T>(e instanceof Error ? e : new Error());
            failed.ExecutionTime = Date.now() - startTime.getTime();
            return failed;
        }
    }

    /**
     * True when a row cap the caller did not ask for (the entity's `UserViewMaxRows`) cut the
     * result short: no explicit `MaxRows` and no keyset page, the read came back full, and the
     * total is larger than what was returned (or unknown because the count was skipped).
     */
    private static wasRowLimitApplied(
        params: RunViewParams,
        returnedRows: number,
        maxRowsUsed: number,
        totalRowCount: number | null,
    ): boolean {
        const callerSetPage = (params.MaxRows != null && params.MaxRows > 0) || Boolean(params.AfterKey);
        if (callerSetPage || maxRowsUsed <= 0 || returnedRows < maxRowsUsed) {
            return false;
        }
        return totalRowCount == null || totalRowCount > returnedRows;
    }

    /** Returns true when `entityName` is registered as requiring PostRunView row-level ACL hooks. */
    protected IsPostRunViewProtectedEntity(entityName: string): boolean {
        return IsPostRunViewProtectedEntity(entityName);
    }

    /** Returns true when `user` represents the trusted internal server system identity. */
    protected isSystemCaller(user?: UserInfo): boolean {
        if (!user) {
            return false;
        }
        return IsSystemUser(user) || WellKnownUserSource.Instance.IsSystemUser(user);
    }

    /** The stored view a run names (ViewEntity, else ViewID, else ViewName), or null for an entity run. */
    protected async LoadRunViewEntity(params: RunViewParams, contextUser?: UserInfo): Promise<MJUserViewEntityExtended | null> {
        if (params.ViewEntity) return params.ViewEntity as MJUserViewEntityExtended;
        if (params.ViewID && params.ViewID.length > 0) return await ViewInfo.GetViewEntity(params.ViewID, contextUser) ?? null;
        if (params.ViewName && params.ViewName.length > 0) return await ViewInfo.GetViewEntityByName(params.ViewName, contextUser) ?? null;
        return null;
    }

    /**
     * Works out a stored view's property values before the cache lookup (see
     * {@link ProviderBase.PrepareRunViewProperties}). The resolved values, token defaults included,
     * replace `Properties` and `ServerProperties`, so the fingerprint keys on what the run will use,
     * and RunViewCore resolving them again yields the same predicates. A run that would be refused
     * is left as it is and kept out of the cache; RunViewCore refuses it with its message. A view
     * that cannot be loaded is left to RunViewCore too, which reports it as it always has.
     */
    protected override async PrepareRunViewProperties(params: RunViewParams, contextUser?: UserInfo): Promise<void> {
        if (!params.ViewEntity && !params.ViewID && !params.ViewName) {
            return; // an entity run: RunViewCore refuses any properties it carries
        }
        let viewEntity: MJUserViewEntityExtended | null;
        try {
            viewEntity = await this.LoadRunViewEntity(params, contextUser);
        } catch {
            return;
        }
        const entityInfo = viewEntity ? this.EntityByID(viewEntity.EntityID) : undefined;
        const user = contextUser ?? this.CurrentUser;
        if (!viewEntity || !entityInfo || !user) {
            return;
        }
        try {
            const resolved = this.ResolveRunViewPropertyValues(viewEntity, entityInfo, params, user);
            if (resolved) {
                params.ServerProperties = resolved.Values;
                delete params.Properties;
            }
        } catch {
            params.BypassCache = true;
        }
    }

    /**
     * Checks a stored view's declared properties and works out each one's value for this run.
     * @returns null when the view declares none and the run sends none
     * @throws on a malformed definition, any refusal {@link ResolveViewPropertyValues} makes, or a
     *   property with a value whose target field the user cannot read
     */
    protected ResolveRunViewPropertyValues(
        viewEntity: MJUserViewEntityExtended | null,
        entityInfo: EntityInfo,
        params: RunViewParams,
        user: UserInfo,
    ): { Declared: UserViewProperty[]; Values: ViewPropertyValues } | null {
        const declared: UserViewProperty[] = viewEntity?.PropertiesObject ?? [];
        const sent = params.Properties !== undefined || params.ServerProperties !== undefined;
        if (!viewEntity) {
            if (sent) throw MarkClientSafeRefusal(new Error('Properties apply only to a stored view: run it by ViewID, ViewName or ViewEntity.'));
            return null;
        }
        if (declared.length === 0 && !sent) {
            return null;
        }
        const definitionErrors = ValidateUserViewProperties(declared, entityInfo.Fields.map(f => f.Name));
        if (definitionErrors.length > 0) {
            throw MarkClientSafeRefusal(new Error(`View '${viewEntity.Name ?? viewEntity.ID}' has invalid properties: ${definitionErrors.join(' ')}`));
        }
        let values: ViewPropertyValues;
        try {
            values = ResolveViewPropertyValues(declared, params.Properties, params.ServerProperties, { User: user, TimeZone: params.TimeZone });
        } catch (error) {
            // The default evaluator may include an underlying exception. Only pass through input validation.
            if (error instanceof Error && /^(?:Unknown view property "|View property "[^"]+" (?:is set by the server|is required|takes one value|needs a ))/.test(error.message)) {
                throw MarkClientSafeRefusal(error);
            }
            throw error;
        }
        this.assertViewPropertyFieldsReadable(declared, values, entityInfo, user);
        return { Declared: declared, Values: values };
    }

    /**
     * The WHERE clause a stored view's properties add to this run: '' when there are none.
     * Screened like any caller clause, though it is built only from typed literals.
     */
    protected BuildViewPropertyFilter(viewEntity: MJUserViewEntityExtended | null, entityInfo: EntityInfo, params: RunViewParams, user: UserInfo): string {
        const resolved = this.ResolveRunViewPropertyValues(viewEntity, entityInfo, params, user);
        if (!resolved) {
            return '';
        }
        const filter = BuildViewPropertyFilter(resolved.Declared, resolved.Values, entityInfo.Fields.map(f => f.Name), this.Dialect);
        if (filter.length > 0 && !this.ValidateUserProvidedSQLClause(filter)) {
            throw MarkClientSafeRefusal(new Error(`Invalid view property filter: contains one or more forbidden keywords`));
        }
        return filter;
    }

    /** The field-security check other predicates get: a property with a value may not filter a field the user cannot read. */
    private assertViewPropertyFieldsReadable(declared: UserViewProperty[], values: ViewPropertyValues, entityInfo: EntityInfo, user: UserInfo): void {
        if (!entityInfo.EffectiveReadFieldSecurityApplies) {
            return;
        }
        const denied = entityInfo.GetEffectiveDeniedReadFields(user);
        for (const property of declared) {
            if (values[property.Name] !== null && denied.has(property.Target.Field.trim().toLowerCase())) {
                throw new FieldSecurityError(property.Target.Field, entityInfo.Name);
            }
        }
    }

    /** A subclass can supply its own scheduling or key rules. Preserve its per-probe hooks. */
    private static canIndexBatchedViews(provider: GenericDatabaseProvider): boolean {
        const standard = GenericDatabaseProvider.prototype;
        return provider.hasInFlightSingleFlightView === standard.hasInFlightSingleFlightView
            && provider.canCoalesceRunViewInFlight === standard.canCoalesceRunViewInFlight
            && provider.buildSingleFlightRunViewKey === standard.buildSingleFlightRunViewKey
            && provider.runBatchedView === standard.runBatchedView
            && provider.InternalRunView === standard.InternalRunView
            && provider.RunViewCore === standard.RunViewCore;
    }

    /** Keep only a batch-local index of misses. A key used to decide whether
     * to schedule a join must never substitute for the live execution key. */
    private indexQueuedViews(
        params: RunViewParams[], contextUser: UserInfo | undefined,
        fromIndex: number, started: readonly boolean[], join: (index: number) => void,
    ): Map<string, number[]> {
        const pending = new Map<string, number[]>();
        for (let i = fromIndex; i < params.length; i++) {
            if (started[i] || !this.canCoalesceRunViewInFlight(params[i])) continue;
            const key = this.buildSingleFlightRunViewKey(params[i], contextUser);
            if (!key) continue;
            if (GenericDatabaseProvider._inFlightRunViews.has(key)) {
                join(i);
            } else {
                const group = pending.get(key);
                if (group) group.push(i);
                else pending.set(key, [i]);
            }
        }
        return pending;
    }

    /** Scan the smaller set. When several groups match, launch the joiners in input order. */
    private static activeBatchCandidates(pending: Map<string, number[]>): number[] {
        const active = GenericDatabaseProvider._inFlightRunViews;
        const keys = active.size <= pending.size ? active.keys() : pending.keys();
        const matches: number[] = [];
        for (const key of keys) {
            const group = pending.get(key);
            if (group && active.has(key)) {
                pending.delete(key);
                for (const index of group) {
                    matches.push(index);
                }
            }
        }
        return matches.sort((a, b) => a - b);
    }

    protected override async InternalRunViews<T = unknown>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        if (IsCoalescibleCountBatch(params)) {
            return this.RunCoalescedCountBatch<T>(params, contextUser);
        }
        if (params.length === 0) {
            return [];
        }
        const limit = GenericDatabaseProvider.MaxConcurrentViewsPerBatch;
        if (!limit || !Number.isFinite(limit) || limit <= 0 || params.length <= limit) {
            const promises = params.map((p) => this.runBatchedView<T>(p, contextUser));
            return Promise.all(promises);
        }

        const results = new Array<RunViewResult<T>>(params.length);
        const started = new Array<boolean>(params.length).fill(false);
        const joinerPromises: Promise<void>[] = [];
        let cursor = 0;

        const join = (index: number): void => {
            started[index] = true;
            const joined = this.runBatchedView<T>(params[index], contextUser).then(res => {
                results[index] = res;
            });
            // A worker failure can exit before Promise.all observes the joiners.
            // Observe now, retaining the original promise to propagate failures.
            void joined.catch(() => {});
            joinerPromises.push(joined);
        };

        let pending: Map<string, number[]> | undefined;
        const attachInFlightDuplicates = (fromIndex: number): void => {
            if (typeof this.hasInFlightSingleFlightView !== 'function') {
                return;
            }
            if (!GenericDatabaseProvider.canIndexBatchedViews(this)) {
                pending = undefined;
                for (let j = fromIndex; j < params.length; j++) {
                    if (!started[j] && this.hasInFlightSingleFlightView(params[j], contextUser)) {
                        join(j);
                    }
                }
                return;
            }

            // A provider transaction may end between worker turns. Ineligible
            // reads must not leave an empty index behind for the next turn.
            if (this.IsCallerInAmbientTransaction() || this.CurrentTransactionDepth > 0 || this.HasPhysicalTransaction) {
                pending = undefined;
                return;
            }

            // The first scan already builds each queued key. Keep misses as hints for later
            // turns. Never dispatch on a saved key alone. If a queued view changes, it can
            // miss an early join but still runs through the bounded worker with its live inputs.
            if (!pending) {
                pending = this.indexQueuedViews(params, contextUser, fromIndex, started, join);
                return;
            }
            for (const j of GenericDatabaseProvider.activeBatchCandidates(pending)) {
                if (!started[j] && this.hasInFlightSingleFlightView(params[j], contextUser)) {
                    join(j);
                }
            }
        };

        const runWorker = async (): Promise<void> => {
            while (cursor < params.length) {
                const idx = cursor++;
                if (started[idx]) {
                    continue;
                }
                started[idx] = true;
                const viewPromise = this.runBatchedView<T>(params[idx], contextUser);
                attachInFlightDuplicates(idx + 1);
                results[idx] = await viewPromise;
            }
        };

        const workerCount = Math.min(limit, params.length);
        const workers: Promise<void>[] = [];
        for (let w = 0; w < workerCount; w++) {
            workers.push(runWorker());
        }
        await Promise.all(workers);
        if (joinerPromises.length > 0) {
            await Promise.all(joinerPromises);
        }
        return results;
    }

    /**
     * All-`count_only` batch: every view runs the normal per-view path (so every
     * security gate applies per view), but their COUNT queries are executed as ONE
     * `UNION ALL` statement — one database round trip for, e.g., every related-section
     * badge on a form. A view that fails keeps its own `Success:false` result; a connection
     * failure stops retries and is redacted on the per-view path.
     */
    protected async RunCoalescedCountBatch<T = unknown>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        const batch = new CountOnlyBatchCoalescer(
            params.length,
            (sql) => this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, contextUser),
            (name) => this.QuoteIdentifier(name),
            (error) => this.isConnectionError(error),
        );
        return Promise.all(params.map((p, index) =>
            this.RunViewCore<T>(p, contextUser, (countSQL) => batch.Execute(index, countSQL))
                .catch((error: unknown) => GenericDatabaseProvider.fieldSecurityRefusalAsResult<T>(error))
                .finally(() => batch.MarkSettled(index)),
        ));
    }

    /**
     * One view of a `RunViews` batch. A field-security refusal of this view becomes this view's
     * `Success: false` result, carrying the refusal's message, so it does not fail the views
     * batched with it. Any other error is thrown, as a single RunView throws it.
     */
    protected async runBatchedView<T = unknown>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        try {
            return await this.InternalRunView<T>(params, contextUser);
        } catch (error: unknown) {
            return GenericDatabaseProvider.fieldSecurityRefusalAsResult<T>(error);
        }
    }

    /**************************************************************************/
    // InternalRunView Helpers
    /**************************************************************************/

    /**
     * Builds the aggregate query without running the caller's text. Each expression must be a single
     * aggregate function call over this entity's columns: the query runs the SQL that
     * {@link CheckAggregateExpression} rebuilds from the checked parse tree (with this provider's
     * dialect), once the keyword validator has also accepted that SQL. A refused expression becomes a
     * per-aggregate error in request order. The accepted ones are aliased `Agg_0`, `Agg_1`, … in
     * request order, which is how `RunViewCore` reads their values back.
     */
    protected override BuildAggregateSQL(
        aggregates: { expression: string; alias?: string }[],
        entityInfo: EntityInfo,
        schemaName: string,
        baseView: string,
        whereSQL: string,
    ): { aggregateSQL: string | null; validationErrors: AggregateResult[] } {
        const columns = entityInfo.Fields.map((f) => f.Name);
        const items: string[] = [];
        const validationErrors: AggregateResult[] = [];
        for (const agg of aggregates ?? []) {
            const screened = this.screenAggregateExpression(agg.expression, columns);
            if ('SQL' in screened) {
                items.push(`${screened.SQL} AS ${this.QuoteIdentifier(`Agg_${items.length}`)}`);
            } else {
                validationErrors.push(MarkClientSafeRefusal({ expression: agg.expression, alias: agg.alias || agg.expression, value: null, error: screened.Error }));
            }
        }
        if (items.length === 0) return { aggregateSQL: null, validationErrors };
        const where = whereSQL ? ` WHERE ${whereSQL}` : '';
        return { aggregateSQL: `SELECT ${items.join(', ')} FROM ${this.QuoteSchemaAndView(schemaName, baseView)}${where}`, validationErrors };
    }

    /** The SQL to run for one caller aggregate expression, or why it is refused. */
    private screenAggregateExpression(expression: string, columns: string[]): { SQL: string } | { Error: string } {
        const check = CheckAggregateExpression(expression, this.Dialect, columns);
        if (!check.IsAllowed || check.SQL === null) return { Error: `Invalid aggregate expression: ${check.Reason}` };
        const keywordCheck = SQLExpressionValidator.Instance.validate(check.SQL, { context: 'aggregate', entityFields: columns });
        return keywordCheck.valid ? { SQL: check.SQL } : { Error: keywordCheck.error || 'Validation failed' };
    }

    /**
     * Returns the SELECT list for a single-record load: `*` normally, or an explicit list of
     * the columns this user is allowed to read when field security or a withheld declared
     * column denies them any (`GetEffectiveDeniedReadFields`). With
     * `tableAlias`, every column (or the `*`) is qualified with it.
     *
     * Deliberately NOT routed through RunView, which is the other way to get this behavior.
     * That reroute is the tidier long-term shape and is planned separately (it must pass
     * `BypassCache` — a PK load has never been cache-served and must not silently start being
     * — and it changes relationship loading, which stays on its current path). Filtering the
     * column list here buys the same protection without touching either.
     */
    protected buildFieldSecuritySelectList(entityInfo: EntityInfo, user: UserInfo | undefined, tableAlias?: string): string {
        const prefix = tableAlias ? `${tableAlias}.` : '';
        if (!user || !entityInfo.EffectiveReadFieldSecurityApplies) {
            return `${prefix}*`; // the overwhelmingly common case — one boolean, unchanged SQL
        }
        const denied = entityInfo.GetEffectiveDeniedReadFields(user);
        if (denied.size === 0) {
            return `${prefix}*`;
        }
        const allowed = entityInfo.Fields.filter(f => !denied.has(f.Name.trim().toLowerCase()));
        if (allowed.length === 0) {
            return `${prefix}*`; // degenerate; PKs are unrestrictable so this should be unreachable
        }
        return allowed.map(f => `${prefix}${this.QuoteIdentifier(f.Name)}`).join(', ');
    }

    /**
     * Builds the SQL field list string for a view query, using dialect-neutral quoting.
     * Returns '*' if no specific fields are resolved.
     */
    protected getRunTimeViewFieldString(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null, contextUser?: UserInfo): string {
        const fieldList = this.getRunTimeViewFieldArray(params, viewEntity, contextUser);
        if (fieldList.length === 0) return '*';
        return fieldList
            .map((f) => {
                const asString = f.CodeName === f.Name ? '' : ` AS ${this.QuoteIdentifier(f.CodeName)}`;
                return `${this.QuoteIdentifier(f.Name)}${asString}`;
            })
            .join(',');
    }

    /**
     * Resolves the list of EntityFieldInfo objects for a view query.
     * Priority: params.Fields > view columns > all entity fields (wildcard).
     *
     * Field-level security intersects every resolution path with the user's ALLOWED set, so a
     * denied column never appears in the SELECT list and its values never leave the database:
     *  - explicit `params.Fields` and saved-view columns are silently narrowed (a denied entry
     *    is dropped without the "Field not found" error — `Fields` describes output shape, not
     *    a predicate, and the caller learns nothing projection didn't already show them);
     *  - an empty field list, which otherwise emits `SELECT *`, becomes the explicit
     *    allowed-column list;
     *  - `entity_object` requests are EXEMPT — entities must hydrate from every column (see
     *    ApplyFieldSecurityProjection) and their enforcement stays at the output boundary;
     *  - PKs are unrestrictable and always survive (the existing force-add).
     */
    protected getRunTimeViewFieldArray(params: RunViewParams, viewEntity: MJUserViewEntityExtended | null, contextUser?: UserInfo): EntityFieldInfo[] {
        const fieldList: EntityFieldInfo[] = [];
        try {
            let entityInfo: EntityInfo | null = null;
            if (viewEntity) {
                entityInfo = viewEntity.ViewEntityInfo;
            } else {
                entityInfo = (params.EntityName ? this.EntityByName(params.EntityName) : undefined) ?? null;
                if (!entityInfo) throw new Error(`Entity ${params.EntityName} not found in metadata`);
            }

            // Binary columns are omitted from every implicit field list (saved-view columns and
            // the no-Fields wildcard) unless requested; an explicit params.Fields entry is honoured.
            const includeBinary = params.IncludeBinaryFields === true;
            // The request's own denied set, shared with its cache key (ResolveRequestDeniedReadFields),
            // so the slot this fill lands in is keyed for the columns it actually selects.
            const flsUser = contextUser ?? this.CurrentUser;
            const serverOnlyDenied = params.ResultType !== 'entity_object' ? GetDeniedServerOnlyFields(entityInfo.Name) : null;
            const baseDenied: Set<string> = params.ResultType !== 'entity_object'
                ? this.ResolveRequestDeniedReadFields(params, entityInfo, flsUser)
                : new Set<string>();
            // Always copy before mutating: ResolveRequestDeniedReadFields returns EntityInfo's
            // memoized Set, which must NEVER be polluted with scope-dependent server-only fields.
            const denied: Set<string> = serverOnlyDenied && serverOnlyDenied.size > 0
                ? new Set<string>([...baseDenied, ...serverOnlyDenied])
                : baseDenied;

            if (params.Fields) {
                for (const ef of entityInfo.PrimaryKeys) {
                    if (!params.Fields.find((f) => f.trim().toLowerCase() === ef.Name.toLowerCase())) fieldList.push(ef);
                }
                params.Fields.forEach((f) => {
                    if (denied.has(f.trim().toLowerCase())) return; // silent narrowing — deliberately NOT the "not found" error
                    const field = entityInfo!.FieldByName(f); // O(1) index (was O(F) Fields.find → O(F²) over the loop)
                    if (field) fieldList.push(field);
                    else LogError(`Field ${f} not found in entity ${entityInfo!.Name}`);
                });
            } else if (viewEntity) {
                viewEntity.Columns.forEach((c: { hidden?: boolean; EntityField?: EntityFieldInfo; Name?: string }) => {
                    if (!c.hidden) {
                        if (c.EntityField) {
                            if (denied.has(c.EntityField.Name.trim().toLowerCase())) return; // silent narrowing
                            if (!includeBinary && c.EntityField.IsBinaryFieldType) return; // binary only on request
                            fieldList.push(c.EntityField);
                        } else {
                            LogError(`View Field ${c.Name} doesn't match an Entity Field in entity ${entityInfo!.Name}.`);
                        }
                    }
                });
                for (const ef of entityInfo.PrimaryKeys) {
                    if (!fieldList.find((f) => f.Name?.trim().toLowerCase() === ef.Name?.toLowerCase())) fieldList.push(ef);
                }
            } else if (denied.size > 0 || (entityInfo.HasBinaryFields && !includeBinary)) {
                // No explicit fields and no saved view would emit `SELECT *`. For a restricted
                // user that pulls denied columns out of the database, and for an entity with
                // binary columns it pulls large values nobody asked for — so emit the explicit
                // column list instead (PKs are unrestrictable and always included).
                for (const ef of entityInfo.Fields) {
                    if (denied.has(ef.Name.trim().toLowerCase())) continue;
                    if (!includeBinary && ef.IsBinaryFieldType && !ef.IsPrimaryKey) continue;
                    fieldList.push(ef);
                }
            }
        } catch (e) {
            LogError(e);
        }
        return fieldList;
    }

    /**
     * Builds user search SQL for the given entity and search string.
     *
     * Supports full-text search (if enabled) and field-by-field LIKE searching.
     * For the LIKE path:
     *   - honors EntityField.UserSearchPredicateAPI (Exact / BeginsWith / EndsWith / Contains)
     *     so index-seekable predicates can be expressed,
     *   - escapes LIKE metacharacters (%, _, [, ]) in user input with ESCAPE '\\',
     *   - skips fields that are not sensible text-search targets (non-text types,
     *     unbounded text columns when FTX is off).
     *
     * @param deniedFields - The request's denied set (see ResolveRequestDeniedReadFields), so the
     *   searched columns match the ones its cache key and SELECT list were built from. Read from
     *   the entity for `contextUser` when omitted.
     */
    protected createViewUserSearchSQL(entityInfo: EntityInfo, userSearchString: string, contextUser?: UserInfo, deniedFields?: Set<string>): string {
        let sUserSearchSQL = '';
        const safeUserSearchString = userSearchString.replace(/'/g, "''");

        // Field-level security: never search fields the user cannot read. Matching against a
        // denied column is a value oracle — "search for 250000 → the row comes back" probes the
        // secret one term at a time. UserSearchString is not rejected (the term is not a
        // caller-authored predicate; see AssertPredicatesRespectFieldSecurity) — the denied
        // fields are simply excluded from the searched set. Computed once per call, never per
        // field (the per-request precompute contract).
        const user = contextUser ?? this.CurrentUser;
        const deniedSearchFields: Set<string> = deniedFields
            ?? (user && entityInfo.EffectiveReadFieldSecurityApplies ? entityInfo.GetEffectiveDeniedReadFields(user) : new Set<string>());

        // The full-text index spans its indexed columns as one unit — a denied FTS-indexed
        // column cannot be excluded from the index function. When (and only when) a denied
        // field is FTS-indexed, fall back to the per-field LIKE path, which CAN exclude it.
        const ftsCoversDeniedField = deniedSearchFields.size > 0 &&
            entityInfo.Fields.some(f => f.FullTextSearchEnabled && deniedSearchFields.has(f.Name.trim().toLowerCase()));

        // `FullTextSearchEnabled` alone is NOT enough to take this branch: the branch names
        // `FullTextSearchFunction` and, when that is null or blank, the `?? ''` below emitted
        // `... FROM "schema".""('term')` — a syntax error, thrown on EVERY user search of such an
        // entity, with no fallback. The two columns are independent (the flag can be set by hand
        // or by a metadata sync before CodeGen has minted the function), so the name has to be
        // checked, not assumed. A blank name now falls through to the per-field LIKE path, which
        // needs no database object and returns results.
        //
        // Composed with, not substituted for, the field-security condition above — both have to
        // hold to search through the index.
        const ftsFunctionName = entityInfo.FullTextSearchFunction;
        const hasFTSFunction = typeof ftsFunctionName === 'string' && ftsFunctionName.trim().length > 0;

        if (entityInfo.FullTextSearchEnabled && hasFTSFunction && !ftsCoversDeniedField) {
            let u = safeUserSearchString;
            const uUpper = u.toUpperCase();
            // WORD-boundary tests, not substring tests (#4392). As substrings, `OR` matches
            // "C-OR-PORATE" and `AND` matches "ST-AND-ARD", so ordinary two-word searches —
            // "Corporate Office", "Standard Rate", "North America" — fell into the branch below
            // and were emitted as `Corporate%Office`. `%` is not a full-text operator, so those
            // searches produced a syntax error instead of results. Only a STANDALONE AND/OR/NOT
            // is a boolean operator the caller meant.
            if (/ (AND|OR|NOT) /.test(uUpper)) {
                u = uUpper.replace(/ /g, '%').replace(/%AND%/g, ' AND ').replace(/%OR%/g, ' OR ').replace(/%NOT%/g, ' NOT ');
            } else if (/\b(AND|OR|NOT)\b/.test(uUpper)) {
                u = u.replace(/ /g, '%');
            } else if (u.includes(' ')) {
                if (!(u.startsWith('"') && u.endsWith('"'))) {
                    u = StripStopWords(safeUserSearchString);
                    u = u.replace(/ /g, ' AND ');
                }
            }
            // A full-text index is keyed on a single-column unique index (an engine requirement), and
            // the generated search function returns that one key column — single-column by design.
            const pkName = this.QuoteIdentifier(entityInfo.FirstPrimaryKey.Name); // first-pk-ok: full-text search functions key on the single-column unique index the engine requires
            sUserSearchSQL = `${pkName} IN (SELECT ${pkName} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.FullTextSearchFunction ?? '')}('${u}'))`;
        } else {
            // 🚨 SECURITY (#4392): the search term is free text, and on every predicate this
            // method builds itself it is CONFINED — wrapped in a string literal with single
            // quotes doubled — so no keyword it contains can reach the parser and the SQL
            // fragment denylist is neither needed nor appropriate.
            //
            // `UserSearchParamFormatAPI` is the ONE exception. That format is admin-authored and
            // may splice `{0}` in UNQUOTED: ` = {0}` on a numeric field is a documented, tested
            // case (see createViewUserSearchSQL.test.ts). There the term IS SQL, with no quote
            // keeping it contained, so the fragment denylist still has to apply. Screen only when
            // such a field actually participates — ordinary entities keep accepting the ordinary
            // searches that #4392 was about.
            //
            // Note this restores the pre-#4392 screen for this path; it does not close the
            // unquoted-format hole, which the denylist never covered (`1) OR 1=1` carries no
            // forbidden keyword). Quoting `{0}` in the format is what actually closes that.
            //
            // The screen reads the quote-doubled term, because that is the text `{0}` becomes.
            const termIsSQL = this.userSearchFieldsUseCustomFormat(entityInfo, deniedSearchFields);
            if (termIsSQL && user) {
                // Spliced in unquoted, the term is a predicate the caller wrote, so it gets the
                // field-security gate every other caller predicate gets.
                this.AssertClausesRespectFieldSecurityForEntity(entityInfo, [safeUserSearchString], user);
            }
            if (termIsSQL && !this.ValidateUserProvidedSQLClause(safeUserSearchString)) {
                throw new Error(
                    `Invalid User Search string: this entity has a field using UserSearchParamFormatAPI, ` +
                    `which splices the term directly into SQL, and the term is not allowed there: it contains ` +
                    `a forbidden keyword, a comment or a semicolon, or text that cannot be read as complete SQL ` +
                    `tokens, such as an unbalanced quote or bracket.`,
                );
            }
            // The denylist alone cannot close the unquoted-format hole its own comment above
            // describes. Outside a string literal the only safe value is a plain number, so when a
            // format splices the term unquoted, the term must be one. Anything else there would be
            // read as SQL, not data (a word becomes a column reference). A format that quotes its
            // slot (` = '{0}'`) keeps the quote-doubled term inside the literal, so text stays allowed there.
            if (this.userSearchFieldsSpliceTermUnquoted(entityInfo, deniedSearchFields) && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(safeUserSearchString)) {
                throw new Error(
                    `Invalid User Search string: this entity has a field using UserSearchParamFormatAPI, ` +
                    `which splices the term directly into SQL unquoted, so the term must be a plain number; ` +
                    `text and structural SQL characters are not allowed in the term.`,
                );
            }
            // The built-in predicates have no phrase syntax, so they search a quoted phrase without its
            // quotes (UnwrapPhraseQuotes). A custom format is SQL, screened above as typed, so it gets
            // the term as typed.
            const phraseTerm = UnwrapPhraseQuotes(safeUserSearchString);
            const escapedTerm = this.escapeLikeTerm(phraseTerm);
            for (const field of entityInfo.Fields) {
                if (!field.IncludeInUserSearchAPI) continue;
                if (deniedSearchFields.has(field.Name.trim().toLowerCase())) continue; // field security: not searchable
                const sParam = this.buildPerFieldSearchPredicate(field, escapedTerm, field.UserSearchParamFormatAPI ? safeUserSearchString : phraseTerm);
                if (!sParam) continue;
                if (sUserSearchSQL.length > 0) sUserSearchSQL += ' OR ';
                sUserSearchSQL += `(${this.QuoteIdentifier(field.Name)} ${sParam})`;
            }
            if (sUserSearchSQL.length > 0) {
                sUserSearchSQL = '(' + sUserSearchSQL + ')';
            } else if (userSearchString && userSearchString.trim().length > 0 && entityInfo.HasSearchFields) {
                // A term was supplied and this entity DOES declare searchable fields, but every one of
                // them dropped out of the loop above — denied by field-level security, or not a sensible
                // text-search target. Returning the whole table would imply the search ran when it did
                // not, and in the FLS case would hand back rows the caller tried to narrow by a field
                // they cannot see. So return an unsatisfiable predicate.
                //
                // An entity that declares NO searchable field at all is a DIFFERENT case and stays a
                // no-op. The caller asked to filter by a surface the entity does not have; nothing was
                // withheld from them, and blanking a generic grid is the wrong answer. That no-op is
                // pinned by integration check runview-matrix.RVM9. See MJ#4581.
                sUserSearchSQL = '(1=0)';
            }
        }
        // A UserSearchParamFormatAPI format may splice the term outside quotes; the term must not end the statement there.
        this.AssertClauseFragmentIsSingleStatement(sUserSearchSQL, 'UserSearchString');
        return sUserSearchSQL;
    }

    /**
     * ORDER BY column list covering EVERY primary key column of the entity, quoted for the dialect
     * — `[ID]` for a single-column key, `[OrderID], [LineNo]` for a composite one. Used as the
     * determinism fallback for row-limited queries with no caller ORDER BY: a composite key ordered
     * by its first column alone leaves rows sharing that value in undefined order.
     */
    protected buildPrimaryKeyOrderBy(entityInfo: EntityInfo): string {
        return entityInfo.PrimaryKeys.map(pk => this.QuoteIdentifier(pk.Name)).join(', ');
    }

    /**
     * Throws unless `entityInfo` has exactly one primary key column. For the few view features that
     * store or compare ONE bare key value per row (user view run logging / exclusion, the
     * `{%UserView%}` template's `IN (subquery)`), a composite key has no single column to use and
     * silently truncating it to the first column would return the wrong rows — so refuse loudly.
     */
    protected assertSingleColumnPrimaryKey(entityInfo: EntityInfo, feature: string): void {
        if (entityInfo.PrimaryKeys.length === 1) return;
        const columns = entityInfo.PrimaryKeys.map(pk => pk.Name).join(', ');
        throw new Error(`${feature} requires a single-column primary key. Entity "${entityInfo.Name}" has ${entityInfo.PrimaryKeys.length} primary key columns (${columns}).`);
    }

    /**
     * True when a field that will ACTUALLY PARTICIPATE in this search carries a
     * `UserSearchParamFormatAPI`. Such a format is admin-authored and may place `{0}` outside
     * quotes, so for those entities the search term is not guaranteed to land inside a literal
     * and still needs the SQL-fragment denylist (#4392).
     *
     * `deniedFields` must be the same field-level-security exclusion set the predicate loop
     * applies. A field the caller may not read is skipped there, so its format never reaches the
     * SQL — screening the term on its behalf would refuse ordinary searches ("Union Pacific") for
     * exactly the users with the LEAST access. Participation, not mere configuration, is what
     * makes the denylist necessary.
     */
    protected userSearchFieldsUseCustomFormat(entityInfo: EntityInfo, deniedFields?: Set<string>): boolean {
        return entityInfo.Fields.some(
            f => f.IncludeInUserSearchAPI &&
                 !!f.UserSearchParamFormatAPI && f.UserSearchParamFormatAPI.length > 0 &&
                 !deniedFields?.has(f.Name.trim().toLowerCase()),
        );
    }

    /**
     * True when a searchable field's custom format puts the term outside a string literal, as
     * ` = {0}` does. Fields denied by field security are left out, as in
     * {@link userSearchFieldsUseCustomFormat}.
     */
    protected userSearchFieldsSpliceTermUnquoted(entityInfo: EntityInfo, deniedFields?: Set<string>): boolean {
        return entityInfo.Fields.some(
            f => f.IncludeInUserSearchAPI &&
                 !!f.UserSearchParamFormatAPI &&
                 !deniedFields?.has(f.Name.trim().toLowerCase()) &&
                 !this.customSearchFormatQuotesTerm(f.UserSearchParamFormatAPI),
        );
    }

    /**
     * True when the `{0}` slot of a custom search format sits inside a single-quoted SQL string
     * literal, or the format has no slot. Only the first `{0}` is substituted, so only it is read.
     */
    protected customSearchFormatQuotesTerm(format: string): boolean {
        const slot = format.indexOf('{0}');
        if (slot < 0) return true;
        const closers: Record<string, string> = { "'": "'", '[': ']', '"': '"' };
        let openedBy: string | null = null;
        for (const ch of format.slice(0, slot)) {
            if (openedBy === null) {
                if (ch in closers) openedBy = ch;
            } else if (ch === closers[openedBy]) {
                // A doubled quote inside a literal closes and reopens it, which leaves the state right.
                openedBy = null;
            }
        }
        return openedBy === "'";
    }

    /**
     * Build the SQL fragment that compares one EntityField against a user search term.
     *
     * `createViewUserSearchSQL` passes the term without wrapping phrase quotes (`UnwrapPhraseQuotes`)
     * as `escapedTerm`, and as `rawSafeTerm` for a field without a custom format; a custom format
     * receives the term as typed. An override receives the same values.
     *
     * Resolution order:
     *   1. UserSearchParamFormatAPI (custom override) wins if set, with `{0}` replaced
     *      by the single-quote-escaped raw term. Caller is responsible for escaping
     *      LIKE metacharacters in their format string if needed.
     *   2. Otherwise, the field must be a text-searchable type. Non-text and unbounded-
     *      text fields return '' (caller skips them).
     *   3. Otherwise, the predicate is chosen from UserSearchPredicateAPI:
     *        Exact      -> = N'term'                     (index-seekable)
     *        BeginsWith -> LIKE N'term%' ESCAPE '\\'     (index-seekable)
     *        EndsWith   -> LIKE N'%term' ESCAPE '\\'
     *        Contains   -> LIKE N'%term%' ESCAPE '\\'   (default, non-seekable)
     */
    protected buildPerFieldSearchPredicate(
        field: EntityFieldInfo,
        escapedTerm: string,
        rawSafeTerm: string,
    ): string {
        if (field.UserSearchParamFormatAPI && field.UserSearchParamFormatAPI.length > 0) {
            // Function replacement: the term is end-user input, so `$&`/`` $` ``/`$'`/`$$`
            // in it must be data, not splice directives. See issue #3171.
            return field.UserSearchParamFormatAPI.replace('{0}', () => rawSafeTerm);
        }
        if (!this.isTextSearchableType(field)) return '';
        const pred = (field.UserSearchPredicateAPI ?? 'Contains').trim();
        switch (pred) {
            case 'Exact':
                return ` = N'${rawSafeTerm}'`;
            case 'BeginsWith':
                return ` LIKE N'${escapedTerm}%' ESCAPE '\\'`;
            case 'EndsWith':
                return ` LIKE N'%${escapedTerm}' ESCAPE '\\'`;
            case 'Contains':
            default:
                return ` LIKE N'%${escapedTerm}%' ESCAPE '\\'`;
        }
    }

    /**
     * Escape characters that have special meaning in SQL Server LIKE patterns.
     * The backslash itself must be escaped first so its replacement isn't reprocessed.
     * Pair with `ESCAPE '\\'` on the LIKE clause.
     */
    protected escapeLikeTerm(safeTerm: string): string {
        return safeTerm.replace(/[\\%_\[\]]/g, m => '\\' + m);
    }

    /**
     * True if the field's column type is appropriate for text-pattern search.
     * Non-text types are rejected because LIKE forces an implicit per-row CONVERT
     * to nvarchar. Unbounded (MAX/ntext/text) columns are rejected because the
     * LIKE path cannot seek them; FTX is the right tool for those.
     */
    protected isTextSearchableType(field: EntityFieldInfo): boolean {
        const t = (field.Type ?? '').toLowerCase();
        if (t !== 'nvarchar' && t !== 'varchar' && t !== 'char' && t !== 'nchar') return false;
        if (field.Length === -1) return false;
        return true;
    }

    /**************************************************************************/
    // Client clause screening
    /**************************************************************************/

    /**
     * SECURITY — refuses a statement separator or comment in a filter, sort or search fragment.
     * Runs for every RunView caller, server-internal ones included, and cannot refuse a legitimate
     * fragment. The full base-view screen runs at the client entry points; see {@link ClientClauseScreen}.
     */
    protected AssertClauseFragmentIsSingleStatement(clause: string, label: string): void {
        ClientClauseScreen.AssertSingleStatementFragment(clause, label, this.Dialect);
    }

    /**
     * SECURITY — the full client-clause screen ({@link ClientClauseScreen.AssertClauseUsesEntityBaseViews})
     * against this provider's entities and dialect, with `contextUser` as the acting user. With
     * `entityInfo`, the clause is screened in the form this provider runs a client clause for that
     * entity ({@link TransformExternalSQLClause}). Server code that hands client SQL text to RunView
     * outside the API entry points calls this: ad-hoc list sources (`ListOperations`) and the
     * saved-view save gate (`MJUserViewEntityServer`).
     */
    public ScreenClientClause(clause: string | null | undefined, label: string, contextUser?: UserInfo, entityInfo?: EntityInfo): void {
        const text = clause && entityInfo ? this.TransformExternalSQLClause(clause, entityInfo) : clause;
        const protectedBaseTables =
            typeof this.GetProtectedRLSBaseTables === 'function' ? this.GetProtectedRLSBaseTables() : undefined;
        ClientClauseScreen.AssertClauseUsesEntityBaseViews(
            text,
            label,
            this.Entities,
            this.Dialect,
            contextUser,
            protectedBaseTables && protectedBaseTables.size > 0 ? { ProtectedBaseTables: protectedBaseTables } : undefined,
        );
    }

    /**
     * The field-security error a failed RunView must raise, or null to report the failure as
     * usual: a {@link FieldSecurityError} raised along the way, or — for a caller denied fields on
     * `entity` — a database "no such column" rejection, rewritten into the error a denied column
     * gets ({@link FieldSecuritySQLGate.ErrorForInvalidColumn}).
     */
    protected fieldSecurityErrorFor(error: unknown, entity: EntityInfo | null, user: UserInfo | undefined): Error | null {
        if (error instanceof Error && (error instanceof FieldSecurityError || error.name === FieldSecurityError.ErrorName)) {
            return error;
        }
        return FieldSecuritySQLGate.ErrorForInvalidColumn(error, entity, user);
    }

    /**
     * For a caller denied fields on `entity`, throws the field-security error when an aggregate was
     * refused because it names a column the entity does not have. A denied column in an aggregate is
     * refused by the gate with that error, so an unknown one must not answer differently.
     */
    protected assertAggregateRefusalsAreNotColumnProbes(errors: AggregateResult[], entity: EntityInfo, user: UserInfo): void {
        if (errors.length === 0 || !FieldSecuritySQLGate.UserCarriesDenials([entity], user)) {
            return;
        }
        for (const refused of errors) {
            const match = /references "((?:[^"]|"")*)", which (?:is not a column|matches more than one column) of this entity/.exec(refused.error ?? '');
            if (match) {
                // Named the way the gate names a denied column in the same expression, so the two
                // refusals read the same whatever case the caller typed.
                const column = FieldSecuritySQLGate.ReportedColumnName(refused.expression, match[1].replace(/""/g, '"'), this.PlatformKey);
                throw new FieldSecurityError(column, entity.Name);
            }
        }
    }

    /**
     * SECURITY — screens a saved view's rendered WhereClause with the full client-clause screen.
     * Any user who can save a view can write its WhereClause, directly or through FilterState or a
     * Smart Filter. Exempt: a CustomWhereClause view loaded as an entity, whose clause only an Owner
     * can set (MJUserViewEntityServer). The flag on any other object, such as one built from a
     * request body, is not trusted. The exemption tests `instanceof BaseEntity`, so a second copy of
     * `@memberjunction/core` in the process makes loaded custom views fail closed, not open.
     */
    protected ScreenStoredViewWhereClause(viewEntity: MJUserViewEntityExtended, renderedWhere: string, user: UserInfo): void {
        if (viewEntity instanceof BaseEntity && !!viewEntity.CustomWhereClause) return; // truthy — the DB may hand back true or 1
        this.AssertClauseFragmentIsSingleStatement(renderedWhere, 'view WhereClause');
        this.ScreenClientClause(renderedWhere, 'view WhereClause', user);
    }

    /**
     * SECURITY — screens the ORDER BY a saved view builds from its stored SortState / GridState with
     * the full client-clause screen. Any user who can save a view can write those.
     */
    protected ScreenStoredViewOrderBy(orderBy: string, user: UserInfo): void {
        this.ScreenClientClause(orderBy, 'OrderBy', user);
    }

    /**************************************************************************/
    // RenderViewWhereClause — View Template Rendering
    /**************************************************************************/

    /**
     * Renders the WHERE clause for a saved view, replacing template variables
     * like {%UserView "viewId"%} with subquery SQL. Handles nested/recursive
     * templates with circular reference detection.
     *
     * Uses QuoteIdentifier/QuoteSchemaAndView for dialect-neutral SQL generation.
     */
    protected async RenderViewWhereClause(
        viewEntity: MJUserViewEntityExtended,
        user: UserInfo,
        stack: string[] = [],
        queryParameters?: RowFilterBoundParameter[],
        compileNow: Date = new Date(),
        runtimeFragments?: Map<string, string>,
        outerAlias?: string,
        aliasCounter?: { next: number },
        timeZone?: string,
    ): Promise<string> {
        try {
            const innerAliasCounter = aliasCounter ?? { next: 0 };
            const runtimeFilter = this.parseRuntimeCompiledViewFilter(viewEntity);
            if (runtimeFilter) {
                if (!queryParameters) {
                    throw new Error(
                        `View '${viewEntity.Name ?? viewEntity.ID}' uses runtime-compiled structured filters and cannot be rendered without a parameter bag.`,
                    );
                }
                const targetEntityInfo = viewEntity.ViewEntityInfo;
                const target = await this.resolveEffectiveBaseViewTarget(
                    targetEntityInfo,
                    { EntityName: targetEntityInfo.Name, ViewEntity: viewEntity } as RunViewParams,
                    user,
                    viewEntity,
                );
                return await this.compileStructuredFilterForTarget(
                    runtimeFilter,
                    targetEntityInfo,
                    user,
                    { schemaName: target.schemaName, viewName: target.viewName, alias: outerAlias },
                    compileNow,
                    queryParameters,
                    true,
                    timeZone,
                );
            }
            let sWhere: string = viewEntity.WhereClause ?? '';
            if (sWhere && sWhere.length > 0) {
                const templateRegex = /{%([^%]+)%}/g;
                const matches = sWhere.match(templateRegex);
                if (matches) {
                    for (const match of matches) {
                        const variable = match.substring(2, match.length - 2);
                        const parts = variable.split(' ');
                        const variableName = parts[0];
                        if (variableName.trim().toLowerCase() === 'userview') {
                            let variableValue = parts.length > 1 ? parts[1] : null;
                            if (variableValue && variableValue.startsWith('"') && variableValue.endsWith('"'))
                                variableValue = variableValue.substring(1, variableValue.length - 1);

                            if (stack.includes(variable)) throw new Error(`Circular reference detected in view where clause for variable ${variable}`);
                            else stack.push(variable);

                            const innerViewEntity = variableValue ? await ViewInfo.GetViewEntity(variableValue, user) : null;
                            if (innerViewEntity) {
                                const innerIsRuntime = this.parseRuntimeCompiledViewFilter(innerViewEntity) != null;
                                const innerRawAlias = innerIsRuntime ? `_mj_uv${innerAliasCounter.next++}` : undefined;
                                const innerWhere = await this.RenderViewWhereClause(
                                    innerViewEntity,
                                    user,
                                    stack,
                                    queryParameters,
                                    compileNow,
                                    runtimeFragments,
                                    innerRawAlias,
                                    innerAliasCounter,
                                    timeZone,
                                );
                                // The template is substituted into a `<column> IN ({%UserView "x"%})` predicate, which
                                // takes a one-column subquery — an entity with a composite key has no single column to return.
                                const innerEntityInfo = innerViewEntity.ViewEntityInfo;
                                this.assertSingleColumnPrimaryKey(innerEntityInfo, `The {%UserView%} template variable ${match}`);
                                const innerTarget = await this.resolveEffectiveBaseViewTarget(
                                    innerEntityInfo,
                                    { EntityName: innerEntityInfo.Name, ViewEntity: innerViewEntity } as RunViewParams,
                                    user,
                                    innerViewEntity,
                                );
                                let innerSQL: string;
                                if (innerIsRuntime) {
                                    const quotedInnerAlias = this.QuoteIdentifier(innerRawAlias!);
                                    const innerClauses: string[] = [];
                                    if (innerWhere.trim().length > 0) {
                                        innerClauses.push(`(${innerWhere})`);
                                    }
                                    // Runtime-compiled inner view bypasses the outer ScreenClientClause (via runtimeFragments),
                                    // so enforce read permission, system/protected gates, and RLS on the inner view's target entity too.
                                    // Pass the bare alias (matching `_mj_rN` in related hops) so RewriteRLSClauseForTargetRelation
                                    // quotes it once rather than double-quoting a pre-quoted `[schema].[view]` reference.
                                    const hopSecurity = this.buildEntityHopSecurityCallback(user);
                                    const innerTargetSecurity = hopSecurity({
                                        entityInfo: innerEntityInfo,
                                        alias: innerRawAlias!,
                                        user,
                                    });
                                    if (innerTargetSecurity?.rlsWhereClause && innerTargetSecurity.rlsWhereClause.trim().length > 0) {
                                        const boundRls = this.BindExtraFilterParameters(
                                            innerTargetSecurity.rlsWhereClause.trim(),
                                            innerTargetSecurity.parameters,
                                            queryParameters,
                                        );
                                        innerClauses.push(`(${boundRls})`);
                                    }
                                    const innerWherePart = innerClauses.length > 0 ? ` WHERE ${innerClauses.join(' AND ')}` : '';
                                    innerSQL = `SELECT ${quotedInnerAlias}.${this.QuoteIdentifier(innerEntityInfo.FirstPrimaryKey.Name)} FROM ${this.QuoteSchemaAndView(innerTarget.schemaName, innerTarget.viewName)} AS ${quotedInnerAlias}${innerWherePart}`; // first-pk-ok: guarded above — IN (subquery) takes one column, PrimaryKeys.length === 1 enforced
                                } else {
                                    // P2: preserve exact BASE output for non-runtime inner views (including empty innerWhere).
                                    innerSQL = `SELECT ${this.QuoteIdentifier(innerEntityInfo.FirstPrimaryKey.Name)} FROM ${this.QuoteSchemaAndView(innerTarget.schemaName, innerTarget.viewName)} WHERE (${innerWhere})`; // first-pk-ok: guarded above — IN (subquery) takes one column, PrimaryKeys.length === 1 enforced
                                }
                                if (innerIsRuntime && runtimeFragments) {
                                    // P10: per-call cryptographic nonce so client-authored WhereClause text can never forge or collide with a placeholder.
                                    const nonce = crypto.randomUUID().replace(/-/g, '');
                                    const placeholder = `SELECT '__MJ_RV_${nonce}_${runtimeFragments.size}__'`;
                                    runtimeFragments.set(placeholder, innerSQL);
                                    sWhere = sWhere.replace(match, () => placeholder);
                                } else {
                                    // Function replacement — `innerSQL` is generated SQL that can
                                    // legitimately contain `$`. See issue #3171.
                                    sWhere = sWhere.replace(match, () => innerSQL);
                                }
                            } else throw new Error(`View ID ${variableValue} not found in metadata`);
                        } else {
                            throw new Error(`Unknown variable ${variableName} as part of template match ${match} in view where clause`);
                        }
                    }
                }
            }
            return sWhere;
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /**************************************************************************/
    // Cache Check Utilities
    /**************************************************************************/

    /**
     * Parses a timestamp string sent by the client.
     *
     * Accepts both ISO 8601 strings (the canonical form) and all-digit strings
     * representing milliseconds since epoch. The numeric form has been observed
     * in the wild from clients whose cache layer round-tripped a Date through a
     * lossy serializer — `new Date('1778004618383')` returns `Invalid Date`,
     * but `new Date(Number('1778004618383'))` is a valid timestamp. Returning
     * `null` on unparseable input lets callers degrade to a stale-cache fallback
     * instead of throwing `RangeError: Invalid time value` on a downstream
     * `.toISOString()`.
     */
    protected parseClientTimestamp(raw: string | null | undefined): Date | null {
        if (!raw) return null;
        const d = /^\d+$/.test(raw) ? new Date(Number(raw)) : new Date(raw);
        return isNaN(d.getTime()) ? null : d;
    }

    /**
     * Compares client cache status with server status to determine if cache is current.
     * Checks both row count and maxUpdatedAt timestamp.
     */
    protected isCacheCurrent(
        clientStatus: { maxUpdatedAt: string; rowCount: number },
        serverStatus: { maxUpdatedAt?: string; rowCount?: number },
    ): boolean {
        if (clientStatus.rowCount !== serverStatus.rowCount) return false;

        // Handle empty result sets: if both sides report no timestamp, matching row count is sufficient
        const clientEmpty = !clientStatus.maxUpdatedAt || clientStatus.maxUpdatedAt === '';
        const serverEmpty = !serverStatus.maxUpdatedAt || serverStatus.maxUpdatedAt === '';
        if (clientEmpty && serverEmpty) return true;

        const clientDate = this.parseClientTimestamp(clientStatus.maxUpdatedAt);
        if (!clientDate) return false;
        const serverDate = serverStatus.maxUpdatedAt ? new Date(serverStatus.maxUpdatedAt) : null;
        // Server has no timestamp (e.g., empty table) — current if row counts match (already checked above)
        if (!serverDate) return clientStatus.rowCount === 0;
        if (isNaN(serverDate.getTime())) return false;

        // Compare as epoch milliseconds with 1-second tolerance to handle timestamp
        // precision differences between SQL Server and JavaScript Date.toISOString()
        return Math.abs(clientDate.getTime() - serverDate.getTime()) < 1000;
    }

    /**************************************************************************/
    // RunViewsWithCacheCheck — Shared Implementation
    /**************************************************************************/

    /**
     * Row count and newest `__mj_UpdatedAt` for each view, read from the database and never from
     * a cache. Uses the same WHERE clause (filter, user search, row-level security, pre-run hooks)
     * and the same batched status query as {@link RunViewsWithCacheCheck}. One entry per param,
     * in order; a failure is reported per entry.
     */
    public async GetRunViewsDatabaseStatus(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewDatabaseStatus[]> {
        const user = contextUser || this.CurrentUser;
        if (!IsSystemUser(contextUser)) GetOrCreateReadLimits().ChargeBatchItems(params.length);
        const statuses: RunViewDatabaseStatus[] = params.map(() => ({ Success: false, ErrorMessage: 'not checked' }));
        if (!user) {
            return statuses.map(() => ({ Success: false, ErrorMessage: 'No user context available' }));
        }
        const items = await this.buildDatabaseStatusItems(params, user, statuses);
        const results = await this.getBatchedServerCacheStatus(items, contextUser);
        for (const { index } of items) {
            const status = results.get(index);
            statuses[index] = status?.success
                ? { Success: true, RowCount: status.rowCount ?? 0, MaxUpdatedAt: status.maxUpdatedAt }
                : { Success: false, ErrorMessage: ResolvePublicOperationError({ Operation: 'View' }).Message };
        }
        return statuses;
    }

    /** Status-query inputs for {@link GetRunViewsDatabaseStatus}; entries that cannot be built record their error. */
    private async buildDatabaseStatusItems(
        params: RunViewParams[],
        user: UserInfo,
        statuses: RunViewDatabaseStatus[],
    ): Promise<Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string; queryParameters?: RowFilterBoundParameter[] }>> {
        const items: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string; queryParameters?: RowFilterBoundParameter[] }> = [];
        for (let index = 0; index < params.length; index++) {
            try {
                const viewParams: RunViewParams = { ...params[index] };
                this.ResolvePlatformSQLInParams(viewParams);
                const hooked = await this.RunPreRunViewHooks(viewParams, user);
                const entityInfo = hooked.EntityName ? this.EntityByName(hooked.EntityName) : undefined;
                if (!entityInfo) {
                    statuses[index] = { Success: false, ErrorMessage: `Entity ${hooked.EntityName ?? '(none)'} not found` };
                    continue;
                }
                const queryParameters: RowFilterBoundParameter[] = [];
                const whereSQL = await this.buildWhereClauseForCacheCheck(hooked, entityInfo, user, queryParameters);
                items.push({
                    index,
                    item: { params: hooked },
                    entityInfo,
                    whereSQL,
                    queryParameters: queryParameters.length > 0 ? queryParameters : undefined,
                });
            } catch (e) {
                statuses[index] = ReadLimits.ViewFailure(e instanceof Error ? e : new Error());
            }
        }
        return items;
    }

    /**
     * The field-security key of one request, built once per request (`params` object) and user.
     * A smart-cache-check item asks for it from each leg — its browser freshness check, the
     * server-cache lookup and the cache write — and the answer cannot change within the request:
     * the denied set it is built from is already resolved once per request.
     */
    protected override ComputeRunViewFLSFingerprintKey(params: RunViewParams, contextUser?: UserInfo): string {
        const user = contextUser ?? this.CurrentUser;
        const memo = this._requestFLSKeys?.get(params);
        if (memo && memo.User === user && memo.Target === GenericDatabaseProvider.flsKeyTarget(params)) {
            return memo.Key;
        }
        const key = super.ComputeRunViewFLSFingerprintKey(params, user);
        this._requestFLSKeys?.set(params, { User: user, Target: GenericDatabaseProvider.flsKeyTarget(params), Key: key });
        return key;
    }
    private readonly _requestFLSKeys = new WeakMap<RunViewParams, { User: UserInfo | undefined; Target: string; Key: string }>();

    /** What a request's field-security key is about: its entity, or the saved view it names. */
    private static flsKeyTarget(params: RunViewParams): string {
        return `${params.EntityName ?? ''}|${params.ViewID ?? ''}|${params.ViewName ?? ''}|${params.ViewEntity ? 'loaded' : ''}`;
    }

    /**
     * Refuses non-system callers from reading internal record-access index entities directly via
     * RunView/RunViewsWithCacheCheck even when an EntityPermission row grants `CanRead` or RLS mode is `off`.
     */
    private assertRecordAccessIndexEntityReadAllowed(entityInfo: EntityInfo, user: UserInfo): void {
        if (ClientClauseScreen.IsRecordAccessIndexEntity(entityInfo.Name) && !this.isSystemCaller(user)) {
            throw MarkClientSafeRefusal(new Error(
                `Access denied: ${entityInfo.Name} is an internal server-only entity and cannot be read directly via RunView by non-system callers.`,
            ));
        }
    }

    /** The error refusing `user` Read on `entityInfo`, or null when the user may read it. */
    private readPermissionError(entityInfo: EntityInfo, user: UserInfo): Error | null {
        try {
            this.CheckUserReadPermissions(entityInfo.Name, user);
            this.assertRecordAccessIndexEntityReadAllowed(entityInfo, user);
            return null;
        } catch (e) {
            return e instanceof Error ? e : new Error(String(e));
        }
    }

    private static cacheViewFailure<T>(viewIndex: number, error: unknown): RunViewWithCacheCheckResult<T> {
        const failure = ResolvePublicOperationError({ Operation: 'View', Error: error instanceof Error ? error : undefined });
        return MarkClientSafeRefusal<RunViewWithCacheCheckResult<T>>({ viewIndex, status: 'error', errorMessage: failure.Message });
    }

    /**
     * Smart cache validation for batch RunViews.
     * For each view request, if cacheStatus is provided, checks if the cache is current
     * by comparing MAX(__mj_UpdatedAt) and COUNT(*) with client's values.
     * Returns 'current' if cache is valid (no data), 'stale' with fresh data, or 'differential'
     * with only changed rows for entities that track record changes.
     */
    public async RunViewsWithCacheCheck<T = unknown>(
        params: RunViewWithCacheCheckParams[],
        contextUser?: UserInfo,
    ): Promise<RunViewsWithCacheCheckResponse<T>> {
        try {
            const user = contextUser || this.CurrentUser;
            if (!user) {
                return { success: false, results: [], errorMessage: 'No user context available' };
            }

            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            // ── Superset/projection contract (same as the ProviderBase pipeline) ──
            // For every cache-eligible item: widen Fields to ALL entity fields so any
            // cache write stores every column the user's permission class may read (the
            // slot is keyed by that class), and remember the caller's requested shape
            // (∪ primary keys — platform contract) so every serve leg projects back down
            // before returning rows to the client. This path
            // previously cached narrow rows under the Fields-agnostic fingerprint and
            // served cached rows unprojected — one client's shape poisoned the slot
            // for every subsequent caller.
            const callerFieldsByIndex = new Map<number, string[]>();
            // Field-security predicate rejections, per item. This operation is directly
            // client-invokable over GraphQL and its legs call InternalRunView / the cache
            // directly — the AssertPredicatesRespectFieldSecurity gate that PreRunView/
            // PreRunViews run is otherwise SKIPPED here, leaving ExtraFilter/OrderBy/
            // Aggregates over denied fields as a live reconstruction channel on this path.
            // Rejection is per-item (the response shape has per-item error status), with
            // the same deliberately ambiguous message as every other rejection path.
            const gateRejectedByIndex = new Map<number, unknown>();
            for (let i = 0; i < params.length; i++) {
                // Shallow-clone: widening must never leak into the caller's objects
                params[i] = { ...params[i], params: { ...params[i].params } };
                // ── PreRunView data hooks (same enforcement seam as the standard
                // PreRunView/PreRunViews pipeline) ──
                // This path executes queries via buildWhereClauseForCacheCheck and
                // InternalRunView directly, so registered hooks (e.g. tenant-filter
                // middleware injecting scoping into ExtraFilter) would otherwise be
                // SKIPPED for every CacheLocal read — and this operation is directly
                // client-invokable over GraphQL. Apply them here, once per item,
                // BEFORE the cache-currency WHERE clause is built and before any
                // execution leg, so the currency check and the returned rows always
                // agree with what the hooked non-cached path would produce.
                // PlatformSQL resolves first (hooks expect plain-string filters),
                // mirroring PreRunView's ordering.
                this.ResolvePlatformSQLInParams(params[i].params);
                params[i].params = await this.RunPreRunViewHooks(params[i].params, user);
                const p = params[i].params;
                // Gate AFTER hooks (injected filters are scanned too), same as PreRunViews.
                try {
                    this.AssertPredicatesRespectFieldSecurity(p, user);
                } catch (gateError: unknown) {
                    gateRejectedByIndex.set(i, gateError);
                    continue;
                }
                const widenEntity = p.EntityName ? this.EntityByName(p.EntityName) : null;
                if (widenEntity && this.runViewCacheEligible(p)) {
                    const requested = p.Fields && p.Fields.length > 0
                        ? p.Fields.map(f => f.trim().toLowerCase())
                        : null;
                    // ALL fields requested, for every user: the SELECT built from this list leaves
                    // out the columns this user may not read, and the slot is keyed by the user's
                    // permission class, so a slot holds only what its class may read.
                    // ApplyFieldSecurityProjection still runs on every serve as a backstop.
                    this.ResolveIncludeBinaryFields(p, widenEntity);
                    p.Fields = this.ComputeRunViewFetchFields(widenEntity, p);
                    if (requested) {
                        callerFieldsByIndex.set(i, ProviderBase.UnionFieldsWithPrimaryKeys(requested, widenEntity));
                    }
                }
                // A status the browser computed for other columns than this user may read now
                // describes a slot with the wrong columns, even if no row changed. Dropping it sends
                // the item down the "nothing cached" path, which answers with fresh rows.
                if (this.cacheStatusFieldSecurityDiffers(params[i].cacheStatus, p, user)) {
                    params[i].cacheStatus = undefined;
                }
            }
            /** Projects rows down to the caller's requested shape for a given item index. */
            const projectForCaller = (index: number, rows: unknown[]): unknown[] => {
                const callerFields = callerFieldsByIndex.get(index);
                return callerFields
                    ? ProjectRowsToFields(rows as Record<string, unknown>[], callerFields)
                    : rows;
            };

            // Separate items by type: no cache check, needs validation
            const itemsWithoutCacheCheck: Array<{ index: number; item: RunViewWithCacheCheckParams }> = [];
            const itemsNeedingValidation: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo }> = [];
            const errorResults: RunViewWithCacheCheckResult<T>[] = [];

            for (let i = 0; i < params.length; i++) {
                const item = params[i];
                // Field-security gate rejections short-circuit every leg for this item —
                // no cache consult, no currency check, no execution.
                if (gateRejectedByIndex.has(i)) {
                    const gateError = gateRejectedByIndex.get(i);
                    errorResults.push(GenericDatabaseProvider.cacheViewFailure<T>(i, gateError));
                    continue;
                }
                const entityInfo = this.resolveEntityInfoForCacheCheck(item.params);
                // Read-permission gate for EVERY item whose entity is known, before any leg can answer:
                // an item with no cache status, and an external entity, are served from the server cache
                // on a hit WITHOUT re-entering InternalRunView, so a CanRead check that lived only on the
                // cache-miss path would let a user lacking permission receive rows another user warmed.
                if (entityInfo) {
                    const permissionError = this.readPermissionError(entityInfo, user);
                    if (permissionError !== null) {
                        const denied: RunViewWithCacheCheckResult<T> = { viewIndex: i, status: 'error', errorMessage: permissionError.message };
                        errorResults.push(IsClientSafeRefusal(permissionError) ? MarkClientSafeRefusal(denied) : denied);
                        continue;
                    }
                    if (
                        item.params.Aggregates &&
                        item.params.Aggregates.length > 0 &&
                        this.IsPostRunViewProtectedEntity(entityInfo.Name) &&
                        !this.isSystemCaller(user)
                    ) {
                        errorResults.push(MarkClientSafeRefusal<RunViewWithCacheCheckResult<T>>({
                            viewIndex: i,
                            status: 'error',
                            errorMessage: `Access denied: aggregate queries are not allowed on PostRunView-protected entity '${entityInfo.Name}' because PostRunView hooks cannot filter SQL aggregates.`,
                        }));
                        continue;
                    }
                }

                // Keyset queries bypass the cache entirely (per the AfterKey API contract):
                // each call uses a different seek key, so cached entries would never be
                // reusable. Route directly to standard execution path.
                if (!item.cacheStatus || item.params.AfterKey) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                if (!entityInfo) {
                    errorResults.push({ viewIndex: i, status: 'error', errorMessage: `Entity ${item.params.EntityName} not found in metadata` });
                    continue;
                }

                // External-data-source entities can't participate in DB-side cache validation
                // (no MJ base view / __mj_UpdatedAt to COUNT/MAX against). Route them to the
                // standard execution path, which dispatches to the external driver and TTL-caches
                // correctly via runFullQueryAndCacheResult. Mirrors the AfterKey bypass above.
                if (entityInfo.ExternalDataSourceID) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                // PostRunView-protected entities enforce per-caller ACL filtering inside PostRunView
                // hooks driven by sibling permission tables (e.g., ArtifactPermission / CollectionPermission).
                // Global COUNT(*)/MAX(__mj_UpdatedAt) checks cannot detect ACL revocations on sibling tables,
                // so never return status: 'current'; always run the full query + PostRunView hook.
                if (this.IsPostRunViewProtectedEntity(entityInfo.Name)) {
                    itemsWithoutCacheCheck.push({ index: i, item });
                    continue;
                }

                itemsNeedingValidation.push({ index: i, item, entityInfo });
            }

            // Phase 1: Check server's LocalCacheManager first (zero DB hits when within freshness window)
            const currentResults: RunViewWithCacheCheckResult<T>[] = [];
            const serverCacheStaleItems: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; serverCached: CachedRunViewResult }> = [];
            const staleItemsNoTracking: Array<{ index: number; params: RunViewParams }> = [];
            const serverCacheMissItems: Array<{
                index: number;
                item: RunViewWithCacheCheckParams;
                entityInfo: EntityInfo;
                serverCached?: CachedRunViewResult;
                fingerprint?: string;
            }> = [];

            await this.readServerCacheSlots(itemsNeedingValidation, contextUser, ({ index, item, entityInfo }, slot) => {
                const entityLabel = item.params.EntityName || 'unknown';
                if (slot) {
                    const requireLiveVerification = this.hasReadRowLevelSecurityScope(item.params, entityInfo, user);
                    const resolved = this.resolveFromServerCache(item, index, entityLabel, slot.cached, requireLiveVerification);
                    if (resolved.status === 'evict') {
                        serverCacheMissItems.push({ index, item, entityInfo });
                        return 'evict';
                    }
                    if (resolved.status === 'current') {
                        currentResults.push(resolved.result);
                    } else if (resolved.status === 'needs_verification') {
                        serverCacheMissItems.push({
                            index,
                            item,
                            entityInfo,
                            serverCached: resolved.serverCached,
                            fingerprint: slot.fingerprint,
                        });
                    } else if (this.IsPostRunViewProtectedEntity(entityInfo.Name)) {
                        // PostRunView-protected entities bypass differential / cached delta transport and run full query + PostRunView.
                        staleItemsNoTracking.push({ index, params: item.params });
                    } else if (entityInfo.TrackRecordChanges) {
                        // The client's copy is older and the entity tracks record changes: Phase 2 reads
                        // the DB status and sends only the changed rows, not the full cached copy.
                        serverCacheMissItems.push({ index, item, entityInfo });
                    } else {
                        LogStatusEx({ message: `    📦 [SmartCache SERVE-FROM-CACHE] "${entityLabel}" — serving ${resolved.serverCached!.rowCount} rows from server cache, no DB hit`, verboseOnly: true });
                        serverCacheStaleItems.push({ index, item, entityInfo, serverCached: resolved.serverCached! });
                    }
                } else {
                    serverCacheMissItems.push({ index, item, entityInfo });
                }
            });

            // Phase 2: For server cache misses and TTL-expired server slots, validate against DB
            const differentialItems: Array<{
                index: number; params: RunViewParams; entityInfo: EntityInfo; whereSQL: string;
                queryParameters?: RowFilterBoundParameter[];
                clientMaxUpdatedAt: string; clientRowCount: number;
                serverStatus: { maxUpdatedAt?: string; rowCount?: number };
            }> = [];
            /** Queues a differential reply: the rows changed since the client's copy, and the deleted IDs. */
            const queueDifferential = (
                index: number,
                item: RunViewWithCacheCheckParams,
                entityInfo: EntityInfo,
                whereSQL: string,
                serverStatus: { maxUpdatedAt?: string; rowCount?: number },
                queryParameters?: RowFilterBoundParameter[],
            ): void => {
                LogStatusEx({ message: `    🔄 [SmartCache DIFFERENTIAL] "${item.params.EntityName || 'unknown'}" — sending only changed rows (from DB)`, verboseOnly: true });
                differentialItems.push({
                    index, params: item.params, entityInfo, whereSQL, queryParameters,
                    clientMaxUpdatedAt: item.cacheStatus!.maxUpdatedAt,
                    clientRowCount: item.cacheStatus!.rowCount,
                    serverStatus,
                });
            };

            if (serverCacheMissItems.length > 0) {
                // Build WHERE clauses and run batched DB status check only for cache misses / TTL-expired slots
                const itemsForDBCheck: Array<{
                    index: number;
                    item: RunViewWithCacheCheckParams;
                    entityInfo: EntityInfo;
                    whereSQL: string;
                    queryParameters?: RowFilterBoundParameter[];
                    serverCached?: CachedRunViewResult;
                    fingerprint?: string;
                }> = [];
                for (const { index, item, entityInfo, serverCached, fingerprint } of serverCacheMissItems) {
                    try {
                        const queryParameters: RowFilterBoundParameter[] = [];
                        const whereSQL = await this.buildWhereClauseForCacheCheck(item.params, entityInfo, user, queryParameters);
                        itemsForDBCheck.push({
                            index,
                            item,
                            entityInfo,
                            whereSQL,
                            queryParameters: queryParameters.length > 0 ? queryParameters : undefined,
                            serverCached,
                            fingerprint,
                        });
                    } catch (e) {
                        errorResults.push(GenericDatabaseProvider.cacheViewFailure<T>(index, e));
                    }
                }

                const cacheStatusResults = await this.getBatchedServerCacheStatus(itemsForDBCheck, contextUser);

                for (const { index, item, entityInfo, whereSQL, queryParameters, serverCached, fingerprint } of itemsForDBCheck) {
                    const serverStatus = cacheStatusResults.get(index);
                    if (!serverStatus || !serverStatus.success) {
                        const statusError = serverStatus?.errorMessage || 'Failed to get cache status';
                        const fieldSecurityError = FieldSecuritySQLGate.ErrorForInvalidColumn(statusError, entityInfo, user);
                        errorResults.push(fieldSecurityError
                            ? MarkClientSafeRefusal<RunViewWithCacheCheckResult<T>>({ viewIndex: index, status: 'error', errorMessage: fieldSecurityError.message })
                            : { viewIndex: index, status: 'error', errorMessage: statusError });
                        continue;
                    }

                    const entityLabel = item.params.EntityName || 'unknown';
                    const hasRLSScope = this.hasReadRowLevelSecurityScope(item.params, entityInfo, user);
                    if (serverCached && fingerprint) {
                        const cachedSlotStatus = {
                            maxUpdatedAt: serverCached.maxUpdatedAt,
                            rowCount: serverCached.totalRowCount ?? serverCached.rowCount,
                        };
                        if (this.isCacheCurrent(cachedSlotStatus, serverStatus)) {
                            // Server cache slot is confirmed current against SQL — refresh its verification timestamp in O(1)
                            LocalCacheManager.Instance.TouchRunViewResultVerifiedAt(fingerprint);
                            if (!this.IsPostRunViewProtectedEntity(entityInfo.Name) && this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                                LogStatusEx({ message: `    ✅ [SmartCache CURRENT] "${entityLabel}" — server cache verified against DB and matches client cache`, verboseOnly: true });
                                currentResults.push({ viewIndex: index, status: 'current' });
                            } else if (this.IsPostRunViewProtectedEntity(entityInfo.Name)) {
                                staleItemsNoTracking.push({ index, params: item.params });
                            } else if (entityInfo.TrackRecordChanges && !hasRLSScope) {
                                queueDifferential(index, item, entityInfo, whereSQL, serverStatus, queryParameters);
                            } else {
                                LogStatusEx({ message: `    📦 [SmartCache SERVE-FROM-VERIFIED-CACHE] "${entityLabel}" — server cache verified against DB, serving ${serverCached.rowCount} rows without full SQL query`, verboseOnly: true });
                                serverCacheStaleItems.push({ index, item, entityInfo, serverCached });
                            }
                            continue;
                        } else {
                            // Out-of-band SQL mutation or missed invalidation occurred!
                            // Evict the stale server slot and refresh from DB so LocalCacheManager and the client self-heal.
                            LogStatusEx({ message: `    ♻️ [SmartCache RECONCILE-EVICT] "${entityLabel}" — server cache slot disagreed with DB status; invalidating and refreshing from DB`, verboseOnly: true });
                            await LocalCacheManager.Instance.InvalidateRunViewResult(fingerprint);
                            if (!this.IsPostRunViewProtectedEntity(entityInfo.Name) && this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                                currentResults.push({ viewIndex: index, status: 'current' });
                            } else {
                                staleItemsNoTracking.push({ index, params: item.params });
                            }
                            continue;
                        }
                    }

                    if (!this.IsPostRunViewProtectedEntity(entityInfo.Name) && this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                        LogStatusEx({ message: `    ✅ [SmartCache CURRENT] "${entityLabel}" — client cache matches DB (server cache miss)`, verboseOnly: true });
                        currentResults.push({ viewIndex: index, status: 'current' });
                    } else if (entityInfo.TrackRecordChanges && !this.IsPostRunViewProtectedEntity(entityInfo.Name) && !hasRLSScope) {
                        queueDifferential(index, item, entityInfo, whereSQL, serverStatus, queryParameters);
                    } else {
                        LogStatusEx({ message: `    🔍 [SmartCache STALE] "${entityLabel}" — full refresh from DB (no change tracking, RLS-scoped, or PostRunView-protected)`, verboseOnly: true });
                        staleItemsNoTracking.push({ index, params: item.params });
                    }
                }
            }

            // Phase 3: For items without cacheStatus (client has nothing), check server cache before hitting DB.
            // RLS-scoped items bypass serving unverified server cache slots because access grants on related
            // tables (e.g. attendee/membership/grant rows) do not invalidate this entity's slot or alter its
            // filter text, so a previously cached empty result would otherwise be served indefinitely.
            const noCacheStatusServedFromCache: Array<{ index: number; params: RunViewParams; serverCached: CachedRunViewResult }> = [];
            const noCacheStatusNeedsDB: Array<{ index: number; item: RunViewWithCacheCheckParams }> = [];
            const noCacheStatusEligibleForCache: Array<{ index: number; item: RunViewWithCacheCheckParams }> = [];
            for (const entry of itemsWithoutCacheCheck) {
                const entryEntity = this.resolveEntityInfoForCacheCheck(entry.item.params);
                if (this.hasReadRowLevelSecurityScope(entry.item.params, entryEntity, user)) {
                    noCacheStatusNeedsDB.push(entry);
                } else {
                    noCacheStatusEligibleForCache.push(entry);
                }
            }

            // Phase 2 may have evicted a slot requested here, so read this group only now.
            await this.readServerCacheSlots(noCacheStatusEligibleForCache, user, (entry, slot) => {
                if (slot) {
                    const entityLabel = entry.item.params.EntityName || 'unknown';
                    LogStatusEx({ message: `    📦 [SmartCache SERVE-FROM-CACHE] "${entityLabel}" — client has no cache, serving ${slot.cached.rowCount} rows from server cache, no DB hit`, verboseOnly: true });
                    noCacheStatusServedFromCache.push({ index: entry.index, params: entry.item.params, serverCached: slot.cached });
                } else {
                    noCacheStatusNeedsDB.push(entry);
                }
            });

            // Phase 4: Run queries in parallel for items needing data.
            // Every leg that returns rows projects them down to the caller's requested
            // shape (callerFieldsByIndex) — the cache holds every field the slot's
            // permission class may read.
            const queryPromises: Promise<RunViewWithCacheCheckResult<T>>[] = [
                // Items without cache check — served from server cache
                ...noCacheStatusServedFromCache.map(({ index, params: viewParams, serverCached }) =>
                    this.serveFromServerCache<T>(index, serverCached, callerFieldsByIndex.get(index) ?? null, viewParams, user),
                ),
                // Items without cache check — server cache miss, must hit DB
                ...noCacheStatusNeedsDB.map(({ index, item }) =>
                    this.runFullQueryAndCacheResult<T>(item.params, index, contextUser, callerFieldsByIndex.get(index) ?? null),
                ),
                // Server cache newer than the client, no change tracking — serve from server's cached data (zero DB)
                ...serverCacheStaleItems.map(({ index, item, serverCached }) =>
                    this.serveFromServerCache<T>(index, serverCached, callerFieldsByIndex.get(index) ?? null, item.params, user),
                ),
                // DB-validated stale items (no change tracking)
                ...staleItemsNoTracking.map(({ index, params: viewParams }) =>
                    this.runFullQueryAndCacheResult<T>(viewParams, index, contextUser, callerFieldsByIndex.get(index) ?? null),
                ),
                // DB-validated differential items
                ...differentialItems.map(({ index, params: viewParams, entityInfo, whereSQL, queryParameters, clientMaxUpdatedAt, clientRowCount, serverStatus }) =>
                    this.runDifferentialQueryAndReturn<T>(viewParams, entityInfo, clientMaxUpdatedAt, clientRowCount, serverStatus, whereSQL, index, contextUser, callerFieldsByIndex.get(index) ?? null, queryParameters),
                ),
            ];

            const fullQueryResults = await Promise.all(queryPromises);
            const allResults = [...errorResults, ...currentResults, ...fullQueryResults];
            allResults.sort((a, b) => a.viewIndex - b.viewIndex);

            // ── PostRunView data hooks (OUTPUT half of the enforcement seam) ──
            // The Pre hooks were applied to each item's params up front; the
            // matching Post hooks (data masking / audit) run HERE, once per
            // row-bearing item at the outbound boundary — mirroring
            // ProviderBase.PostRunViews — so rows returned via ANY leg (fresh
            // query, server-cache serve, or differential) get the same masking
            // the hooked non-cached path applies. Applied AFTER projection
            // (item.results is already the caller's shape) and PER REQUEST, so
            // masking is never baked into the shared cache. 'current' and
            // 'error' items carry no rows: a 'current' client keeps its own
            // cache, which was masked when an earlier 'stale'/'differential'
            // response populated it. Uses params[viewIndex] — the same hooked
            // params object the Pre hooks produced.
            // ── Field-level security projection (OUTPUT boundary of this path) ──
            // Every row-bearing leg above (serve-from-cache, full query, differential)
            // returns rows WITHOUT traversing PostRunView, so the projections that guard
            // the standard pipeline never run here — and unrestricted users' slots and
            // full-width DB reads can carry denied columns. Apply them per item, for BOTH
            // full results and differential updatedRows, before the Post hooks run.
            //
            // BOTH projections, in this order — they are siblings, not alternatives, and
            // `PostRunView` calls them as a pair at all four of its projection points. Applying
            // only the first leaves the audit trail leaking: `ApplyFieldSecurityProjection`
            // short-circuits when field security does not apply to the RunView entity, and
            // `MJ: Record Changes` has field security OFF by design, so it is a no-op on exactly the
            // rows that matter. The denied values there are INSIDE the `ChangesJSON` /
            // `FullRecordJSON` payload columns, which no amount of column stripping reaches —
            // `ApplyRecordChangeFieldSecurityProjection` is what projects them against the entity
            // each row is about. Reachable from a browser: this transport is selected when
            // `params.some(p => p.CacheLocal)` (providerBase.ts), so a Record Changes view
            // batched alongside any cache-local view rides onto it.
            for (const item of allResults) {
                const flsBearing = item as { viewIndex: number; results?: T[]; differentialData?: { updatedRows?: unknown[] } };
                const flsParams = params[flsBearing.viewIndex]?.params;
                if (!flsParams) {
                    continue;
                }
                if (Array.isArray(flsBearing.results)) {
                    flsBearing.results = this.ApplyFieldSecurityProjection(flsBearing.results, flsParams, user);
                    flsBearing.results = this.ApplyRecordChangeFieldSecurityProjection(flsBearing.results, flsParams, user);
                }
                if (Array.isArray(flsBearing.differentialData?.updatedRows)) {
                    flsBearing.differentialData.updatedRows =
                        this.ApplyFieldSecurityProjection(flsBearing.differentialData.updatedRows, flsParams, user);
                    flsBearing.differentialData.updatedRows =
                        this.ApplyRecordChangeFieldSecurityProjection(flsBearing.differentialData.updatedRows, flsParams, user);
                }
            }

            for (const item of allResults) {
                const rowBearing = item as { viewIndex: number; results?: T[]; rowCount?: number };
                if (!Array.isArray(rowBearing.results)) {
                    continue;
                }
                const viewParams = params[rowBearing.viewIndex]?.params;
                if (!viewParams) {
                    continue;
                }
                const hooked = await this.RunPostRunViewHooks(
                    viewParams,
                    {
                        Success: true,
                        Results: rowBearing.results,
                        RowCount: rowBearing.results.length,
                        TotalRowCount: rowBearing.rowCount ?? rowBearing.results.length,
                    } as unknown as RunViewResult<T>,
                    user,
                );
                if (hooked && Array.isArray(hooked.Results)) {
                    rowBearing.results = hooked.Results as T[];
                    if (typeof hooked.TotalRowCount === 'number') {
                        rowBearing.rowCount = hooked.TotalRowCount;
                    } else {
                        rowBearing.rowCount = hooked.Results.length;
                    }
                }
            }

            const entities = params.map(p => p.params.EntityName || 'unknown').join(', ');
            const totalServerCacheHits = (itemsNeedingValidation.length - serverCacheMissItems.length) + noCacheStatusServedFromCache.length;
            const totalChecked = itemsNeedingValidation.length + itemsWithoutCacheCheck.length;
            const totalDBQueries = noCacheStatusNeedsDB.length + staleItemsNoTracking.length + differentialItems.length;
            LogStatusEx({ message: `  📊 [SmartCache] Batch [${entities}] — ${currentResults.length} current, ${serverCacheStaleItems.length + noCacheStatusServedFromCache.length} served-from-cache, ${differentialItems.length} differential, ${totalDBQueries} full-query, ${errorResults.length} errors (server cache: ${totalServerCacheHits}/${totalChecked} hits)`, verboseOnly: true });

            const results = allResults.map((item): RunViewWithCacheCheckResult<T> => {
                if (item.status === 'error') {
                    if (IsClientSafeRefusal(item)) return item;
                    return { viewIndex: item.viewIndex, status: 'error', errorMessage: ResolvePublicOperationError({ Operation: 'View' }).Message };
                }
                try {
                    const request = params[item.viewIndex].params;
                    const max = limits.ViewRows(request, contextUser, this.resolveEntityInfoForCacheCheck(request)?.UserViewMaxRows);
                    if (item.status === 'current' || item.status === 'differential') {
                        limits.AssertRows(item.rowCount ?? params[item.viewIndex].cacheStatus?.rowCount ?? 0, max);
                    }
                    const { results, differentialData, ...metadata } = item;
                    if (!IsSystemUser(contextUser)) limits.Charge(results ?? differentialData?.updatedRows ?? [], max, {
                        ...metadata, deletedRecordIDs: differentialData?.deletedRecordIDs,
                    });
                    return item;
                } catch (error) {
                    if (!(error instanceof ReadLimitError)) throw error;
                    return MarkClientSafeRefusal<RunViewWithCacheCheckResult<T>>({
                        viewIndex: item.viewIndex, status: 'error',
                        errorMessage: ResolvePublicOperationError({ Operation: 'View', Error: error }).Message,
                    });
                }
            });
            return { success: true, results };
        } catch (e) {
            LogError(e);
            const failure = ResolvePublicOperationError({ Operation: 'View', Error: e instanceof Error ? e : undefined });
            return MarkClientSafeRefusal({ success: false, results: [], errorMessage: failure.Message });
        }
    }

    /**
     * Builds the WHERE clause for cache status check, using same logic as InternalRunView.
     * Handles ExtraFilter, UserSearch, and Row-Level Security.
     * Subclasses can override to add platform-specific SQL transformations (e.g., identifier quoting).
     */
    protected async buildWhereClauseForCacheCheck(
        params: RunViewParams,
        entityInfo: EntityInfo,
        user: UserInfo,
        queryParameters?: RowFilterBoundParameter[],
    ): Promise<string> {
        let whereSQL = '';
        let bHasWhere = false;

        // PrepareExtraFilterSQL transforms and balance-checks the filter; the single-statement
        // check and post-bind field-security gate then run on the result, as on the main view path.
        const extraFilter = this.PrepareExtraFilterSQL((params.ExtraFilter as string) || '', entityInfo, params.Parameters, queryParameters);
        this.AssertClauseFragmentIsSingleStatement(extraFilter, 'ExtraFilter');
        this.AssertClausesRespectFieldSecurityForEntity(entityInfo, [extraFilter], user);
        if (extraFilter.length > 0) {
            if (!this.ValidateUserProvidedSQLClause(extraFilter))
                throw MarkClientSafeRefusal(new Error('Invalid ExtraFilter: contains one or more forbidden keywords'));
            whereSQL = `(${extraFilter})`;
            bHasWhere = true;
        }

        let structuredFilter = '';
        if (params.Filter) {
            if (RequiresRuntimeFilterCompilation(params.Filter)) {
                const cacheCheckTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, params, user);
                structuredFilter = await this.compileStructuredFilterForTarget(
                    params.Filter,
                    entityInfo,
                    user,
                    { schemaName: cacheCheckTarget.schemaName, viewName: cacheCheckTarget.viewName },
                    new Date(),
                    queryParameters,
                    false,
                    params.TimeZone,
                );
            } else {
                structuredFilter = this.CompileStructuredRunViewFilter(params, entityInfo, user, queryParameters);
            }
        }
        if (structuredFilter.length > 0) {
            whereSQL = bHasWhere ? `${whereSQL} AND (${structuredFilter})` : `(${structuredFilter})`;
            bHasWhere = true;
        }

        // Free text, not a SQL fragment — deliberately NOT run through
        // ValidateUserProvidedSQLClause. See the equivalent note on the view path above (#4392).
        if (params.UserSearchString && params.UserSearchString.length > 0) {
            const sUserSearchSQL = this.createViewUserSearchSQL(entityInfo, params.UserSearchString, user, this.ResolveRequestDeniedReadFields(params, entityInfo, user));
            if (sUserSearchSQL.length > 0) {
                whereSQL = bHasWhere ? `${whereSQL} AND (${sUserSearchSQL})` : `(${sUserSearchSQL})`;
                bHasWhere = true;
            }
        }

        if (bHasWhere && queryParameters) {
            const autoParam = AutoParameterizeLiteralUUIDs(
                [whereSQL],
                entityInfo,
                this.Entities ?? [],
                this.Dialect,
                queryParameters.length,
            );
            if (autoParam.RewroteAny) {
                whereSQL = autoParam.Clauses[0];
                queryParameters.push(...autoParam.Parameters);
            }
        }

        const isMaterializedRead = IsMaterializedDataSource(params?.DataSource);
        const skipAppLayerRoleRLS = this.shouldSkipAppLayerRoleRLS(params, entityInfo, user, isMaterializedRead);
        const rlsBinder = queryParameters
            ? this.CreateRowFilterParameterBinder(queryParameters.length)
            : null;
        const rawRlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(
            user,
            EntityPermissionType.Read,
            '',
            rlsBinder ?? undefined,
            undefined,
            {
                ...(skipAppLayerRoleRLS ? { SkipRoleClause: true } : {}),
                HasNativePolicy: !isMaterializedRead && this.entityHasNativeRLSPolicy(entityInfo, 'Read'),
            },
        );
        if (rawRlsWhereClause && rawRlsWhereClause.length > 0) {
            const targetView = rawRlsWhereClause.includes('.')
                ? await this.resolveEffectiveBaseViewTarget(entityInfo, params, user)
                : { schemaName: entityInfo.SchemaName, viewName: entityInfo.BaseView };
            const rlsWhereClause = this.RewriteRLSClauseForTargetRelation(
                rawRlsWhereClause,
                entityInfo,
                targetView.viewName,
                targetView.schemaName,
                user,
                rlsBinder,
            );
            if (queryParameters && rlsBinder && rlsBinder.Parameters.length > 0) {
                queryParameters.push(...rlsBinder.Parameters);
            }
            whereSQL = bHasWhere ? `${whereSQL} AND (${rlsWhereClause})` : `(${rlsWhereClause})`;
            bHasWhere = true;
        }

        const serverSecurityPredicates = GetServerSecurityPredicates(params);
        for (const pred of serverSecurityPredicates) {
            whereSQL = bHasWhere ? `${whereSQL} AND (${pred})` : `(${pred})`;
            bHasWhere = true;
        }

        return whereSQL;
    }

    /**
     * The freshness probe for one view: a row count, plus the newest `__mj_UpdatedAt` **when the
     * entity has that column**. Selecting it unconditionally made the probe fail outright for an
     * entity whose view does not carry it, instead of comparing by count alone the way
     * `BaseEngine.SweepAgainstDatabase` documents.
     */
    protected BuildCacheStatusSQL(
        entityInfo: EntityInfo,
        effectiveView: string,
        whereSQL: string,
        schemaNameOverride?: string
    ): string {
        const from = `FROM ${this.QuoteSchemaAndView(schemaNameOverride ?? entityInfo.SchemaName, effectiveView)}${whereSQL ? ' WHERE ' + whereSQL : ''}`;
        const count = `COUNT(*) AS ${this.QuoteIdentifier('TotalRows')}`;
        // `Fields` absent (a partial EntityInfo) degrades to the count-only probe rather than
        // throwing: a freshness check must not be the thing that breaks a sweep.
        if (!entityInfo.Fields?.some(f => f.IsUpdatedAtField)) {
            return `SELECT ${count} ${from}`;
        }
        return `SELECT ${count}, MAX(${this.QuoteIdentifier('__mj_UpdatedAt')}) AS ${this.QuoteIdentifier('MaxUpdatedAt')} ${from}`;
    }

    /**
     * Executes cache status checks for multiple views.
     * Default: parallel individual queries (works on all platforms).
     * SQL Server overrides to use ExecuteSQLBatch for multi-result-set efficiency.
     */
    protected async getBatchedServerCacheStatus(
        items: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string; queryParameters?: RowFilterBoundParameter[] }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();
        if (items.length === 0) return results;

        const promises = items.map(async ({ index, item, entityInfo, whereSQL, queryParameters }) => {
            try {
                // Probe the SAME physical view the read targets — for a DataSource:'Materialized' read that's
                // the materialized_vw<CodeName> snapshot (a full SELECT * of the base view, so it carries
                // __mj_UpdatedAt), NOT the live base view. Probing the live view would compare the client's
                // snapshot cache against an unrelated source, yielding a meaningless current/stale verdict.
                // (Materialized reads are normally kept out of the client cache by runViewCacheEligible; this
                // matches the SQL Server override and is defense-in-depth on the PG/default path.)
                const effectiveTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, item.params, contextUser);
                const statusSQL = this.BuildCacheStatusSQL(entityInfo, effectiveTarget.viewName, whereSQL, effectiveTarget.schemaName);
                const boundParams = queryParameters && queryParameters.length > 0 ? queryParameters : undefined;
                const rows = await this.ExecuteSQL<Record<string, unknown>>(statusSQL, boundParams, undefined, contextUser);
                if (rows && rows.length > 0) {
                    const row = rows[0];
                    results.set(index, {
                        success: true,
                        rowCount: Number(row['TotalRows']),
                        maxUpdatedAt: row['MaxUpdatedAt'] ? new Date(String(row['MaxUpdatedAt'])).toISOString() : undefined,
                    });
                } else {
                    results.set(index, { success: true, rowCount: 0, maxUpdatedAt: undefined });
                }
            } catch (e) {
                results.set(index, { success: false, errorMessage: e instanceof Error ? e.message : String(e) });
            }
        });

        await Promise.all(promises);
        return results;
    }

    /**
     * Runs a full view query and returns results with cache metadata.
     */
    protected async runFullQueryAndReturn<T = unknown>(
        params: RunViewParams,
        viewIndex: number,
        contextUser?: UserInfo,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        let result: RunViewResult<T>;
        try {
            result = await this.InternalRunView<T>(
                { ...params, PreserveRestrictedApiCiphertext: true },
                contextUser,
            );
        } catch (e: unknown) {
            // A field-security refusal fails this item only, as the up-front gate does on this path.
            if (e instanceof Error && e.name === FieldSecurityError.ErrorName) {
                return MarkClientSafeRefusal<RunViewWithCacheCheckResult<T>>({ viewIndex, status: 'error', errorMessage: e.message });
            }
            throw e;
        }
        if (!result.Success) {
            const failure: RunViewWithCacheCheckResult<T> = { viewIndex, status: 'error', errorMessage: result.ErrorMessage };
            return IsClientSafeRefusal(result) ? MarkClientSafeRefusal(failure) : failure;
        }
        const maxUpdatedAt = this.extractMaxUpdatedAt(result.Results);
        // aggregateResults must ride along (B40): InternalRunView computed them, the contract
        // type declares the field, but this return omitted them — so every CacheLocal request
        // that took the cache-check transport got Success with NO aggregates, even on a cold
        // miss. The subset/aggregate differential gate routes aggregate-bearing params through
        // THIS path, which makes the omission total rather than occasional.
        return { viewIndex, status: 'stale', results: result.Results, maxUpdatedAt, rowCount: result.TotalRowCount, aggregateResults: result.AggregateResults };
    }

    /**
     * Runs a full query and stores the result in the server's LocalCacheManager.
     * Used by RunViewsWithCacheCheck to populate the server cache for future requests.
     */
    protected async runFullQueryAndCacheResult<T = unknown>(
        params: RunViewParams,
        viewIndex: number,
        contextUser?: UserInfo,
        callerFields: string[] | null = null,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        const result = await this.runFullQueryAndReturn<T>(params, viewIndex, contextUser);
        if (result.status !== 'error' && result.results) {
            // Cache the WIDE result (params.Fields was widened by RunViewsWithCacheCheck
            // for eligible items) so subsequent calls can serve any field subset. The
            // eligibility gate matters: BypassCache/AfterKey/count_only results were
            // never widened and must NOT be written under the superset fingerprint.
            if (this.runViewCacheEligible(params) && LocalCacheManager.Instance.IsInitialized) {
                // External entities cache with a TTL (no BaseEntity events to invalidate them);
                // MJ-DB entities get undefined (event-invalidated as before). A 0 means the
                // external source has caching disabled — skip the write to avoid stale data.
                const ttlMs = await this.resolveExternalCacheTTLMs(params, contextUser);
                if (ttlMs !== 0) {
                    const fingerprint = this.ComputeRunViewCacheFingerprint(params, contextUser);
                    const maxUpdatedAt = result.maxUpdatedAt || new Date().toISOString();
                    const cacheEntity = this.resolveEntityForRunViewParams(params);
                    // Pass the aggregates (B38-family omission #4). This slot is ALSO written by
                    // InternalRunView's normal PostRunView path WITH aggregates — two writers,
                    // one slot, and this one dropped them. Whichever write landed last won, so a
                    // later server-cache hit served rows with or without aggregates depending on
                    // a write race. That is exactly the standalone-passes / aggregator-fails
                    // flake client-cache C13 exhibited.
                    await LocalCacheManager.Instance.SetRunViewResult(
                        fingerprint,
                        params,
                        this.PrepareRowsForCacheStorage(result.results, cacheEntity),
                        maxUpdatedAt,
                        result.aggregateResults,
                        result.rowCount,
                        this,
                        ttlMs,
                    );
                }
            }
            // Project the response down to the caller's requested shape AFTER the
            // cache write — the cache keeps the superset, the caller gets their fields.
            if (callerFields) {
                result.results = ProjectRowsToFields(result.results as Record<string, unknown>[], callerFields) as T[];
            }
        }
        return result;
    }

    /**
     * Resolves the cache TTL (in ms) for a RunView's entity, or `undefined` for MJ-DB entities
     * (which use event-based cache invalidation, not TTL). External-data-source entities MUST be
     * time-bounded — their remote data changes never emit BaseEntity events — so this returns the
     * data source's DefaultCacheTTLSeconds (via the external router) in ms, or `0` to signal "do
     * not cache" (TTL disabled on the source, or no router available to resolve one).
     */
    protected async resolveExternalCacheTTLMs(params: RunViewParams, contextUser?: UserInfo): Promise<number | undefined> {
        if (!params.EntityName) return undefined;
        const entityInfo = this.EntityByName(params.EntityName);
        if (!entityInfo?.ExternalDataSourceID) return undefined; // MJ-DB entity — event-invalidated, no TTL
        // Must check GetRegistration, not CreateInstance's return: CreateInstance returns an instance of
        // the ABSTRACT base (never null) when unregistered, so a `!router` check would be dead code.
        const cf = MJGlobal.Instance.ClassFactory;
        if (!cf.GetRegistration(ExternalDataSourceReadRouter)) return 0; // no router — don't cache (avoid stale-forever)
        const router = cf.CreateInstance<ExternalDataSourceReadRouter>(ExternalDataSourceReadRouter)!;
        const ttlSeconds = await router.GetCacheTTLSeconds(entityInfo.ExternalDataSourceID, contextUser, this);
        return ttlSeconds > 0 ? ttlSeconds * 1000 : 0;
    }

    /**
     * Resolve the External Data Sources read router, or throw a CLEAR error when the EDS engine isn't
     * loaded. IMPORTANT: `ClassFactory.CreateInstance` returns an instance of the ABSTRACT base class
     * (not null) when no concrete class is registered, so a `if (!router)` guard is dead code and the
     * caller would instead hit a cryptic "router.X is not a function" TypeError. Gate on GetRegistration.
     */
    private resolveExternalReadRouterOrThrow(context: string): ExternalDataSourceReadRouter {
        const cf = MJGlobal.Instance.ClassFactory;
        if (!cf.GetRegistration(ExternalDataSourceReadRouter)) {
            throw new Error(`${context} is backed by an external data source but no ExternalDataSourceReadRouter is registered. Ensure @memberjunction/external-data-sources is loaded.`);
        }
        return cf.CreateInstance<ExternalDataSourceReadRouter>(ExternalDataSourceReadRouter)!;
    }

    /**
     * Guards external-data-source reads against silently bypassing Row-Level Security. A remote
     * system can't enforce MJ's RLS WHERE clauses, so if RLS would filter this user's rows we
     * refuse the read with a clear error rather than returning unfiltered data. Users exempt from
     * RLS (e.g. admins) get an empty clause and pass through — RLS wouldn't restrict them on an
     * MJ-DB entity either. Called from the external RunView and Load dispatch points.
     */
    protected assertExternalReadAllowedUnderRLS(entityInfo: EntityInfo, user: UserInfo): void {
        const rlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '');
        if (rlsWhereClause && rlsWhereClause.length > 0) {
            throw new Error(
                `Entity '${entityInfo.Name}' is backed by an external data source and has Row-Level Security that applies ` +
                `to this user. RLS cannot be enforced on a remote system, so external reads are refused for RLS-protected ` +
                `entities to avoid returning unfiltered data. Remove the RLS filter, or do not back this entity with an external data source.`,
            );
        }
    }

    /**
     * Rejects RunView params an external data source can't honor, rather than silently dropping
     * them. Most important is AfterKey (keyset pagination): the external read path only supports
     * offset paging, so a silently-dropped AfterKey would return the same page on every call — an
     * infinite loop / duplicate processing in deep-pagination jobs. Aggregates and a non-empty
     * UserSearchString likewise can't be evaluated remotely. Throws a clear error naming the param.
     */
    protected assertExternalRunViewParamsSupported(
        params: RunViewParams,
        entityName: string,
        viewEntity?: MJUserViewEntityExtended | null
    ): void {
        if (this.resolveEffectiveAbvNameFromParams(params, viewEntity)) {
            throw new Error(`AlternateBaseView is not supported for external-data-source entity '${entityName}'.`);
        }
        if (params.AfterKey) {
            throw new Error(`Keyset pagination (AfterKey) is not supported for external-data-source entity '${entityName}'. Use StartRow/MaxRows offset paging instead.`);
        }
        if (params.Aggregates && params.Aggregates.length > 0) {
            throw new Error(`Aggregates are not supported for external-data-source entity '${entityName}'. Author an external MJ Query for aggregate results instead.`);
        }
        if (typeof params.UserSearchString === 'string' && params.UserSearchString.trim().length > 0) {
            throw new Error(`UserSearchString is not supported for external-data-source entity '${entityName}'. Use ExtraFilter instead.`);
        }
        if (params.Parameters && Object.keys(params.Parameters).some((k) => params.Parameters![k] !== undefined)) {
            throw new Error(`Parameterized ExtraFilter (Parameters) is not supported for external-data-source entity '${entityName}'.`);
        }
        if (GetServerSecurityPredicates(params).length > 0) {
            throw new Error(`Server security predicates cannot be enforced on external-data-source entity '${entityName}'.`);
        }
        // Apply the same forbidden-keyword screen the MJ-DB path runs on caller-supplied SQL
        // clauses before they're passed to the remote driver. The driver still parameterizes
        // values, but this blocks obvious injection of statement-terminating / DDL keywords.
        // NOTE: this is a deliberately conservative cross-dialect pre-filter applied to EVERY
        // external source, including MongoDB (whose real parser is MongoFilterTranslator) — a Mongo
        // filter containing a SQL-ish token is screened here even though Mongo never builds SQL.
        // Acceptable belt-and-suspenders; scope to SQL drivers if it ever proves noisy.
        const extraFilter = (params.ExtraFilter as string) || '';
        if (extraFilter && !this.ValidateUserProvidedSQLClause(extraFilter)) {
            throw new Error(`Invalid ExtraFilter clause for external-data-source entity '${entityName}': contains one or more forbidden keywords.`);
        }
        const orderBy = (params.OrderBy as string) || '';
        if (orderBy && !this.ValidateUserProvidedSQLClause(orderBy)) {
            throw new Error(`Invalid OrderBy clause for external-data-source entity '${entityName}': contains one or more forbidden keywords.`);
        }
    }

    /**
     * Field-level security on the clauses an external-data-source read hands its driver: the
     * caller's own, merged with a saved view's stored ones. The same gates the SQL path applies to
     * the clauses it runs; the external dispatch returns before that path, and the driver runs
     * the clauses remotely, where nothing else checks them.
     */
    protected assertExternalClausesRespectFieldSecurity(entityInfo: EntityInfo, params: RunViewParams, user: UserInfo): void {
        this.AssertClausesRespectFieldSecurityForEntity(entityInfo, [params.ExtraFilter, params.OverrideExcludeFilter], user);
        this.AssertSortRespectsFieldSecurityForEntity(entityInfo, [params.OrderBy], user);
    }

    /**
     * An external driver's rows without the columns `user` may not read. The driver returns the
     * entity's columns at full width, and the result-path projection resolves the entity only from
     * an `EntityName` or a loaded `ViewEntity`, so a request naming only a `ViewID` would keep
     * them: the entity resolved here is named explicitly.
     */
    protected projectExternalRowsForCaller<T>(rows: T[], entityInfo: EntityInfo, params: RunViewParams, user: UserInfo): T[] {
        const entityParams: RunViewParams = { ...params, EntityName: entityInfo.Name };
        const projected = this.ApplyFieldSecurityProjection(rows, entityParams, user);
        this.carryCiphertextRowsForCache(rows, projected, entityParams, user);
        return projected;
    }

    /**
     * Keys the ciphertext copy that {@link PostProcessRows} kept for `rows` to their projection,
     * narrowed the same way, so {@link PrepareRowsForCacheStorage} stores ciphertext at the
     * caller's width instead of finding no copy and falling back to the decrypted rows.
     */
    private carryCiphertextRowsForCache<T>(rows: T[], projected: T[], params: RunViewParams, user: UserInfo): void {
        if (projected === rows) return;
        const ciphertextRows = GenericDatabaseProvider._preDecryptionRowsByResult.get(rows);
        if (ciphertextRows) {
            GenericDatabaseProvider._preDecryptionRowsByResult.set(projected, this.ApplyFieldSecurityProjection(ciphertextRows, params, user));
        }
    }

    /**
     * Folds a saved view's stored WhereClause and OrderByClause into the RunView params before
     * external dispatch. The external branch returns before the normal SQL path that applies
     * them, so without this a UserView over an external entity would silently return unfiltered,
     * unordered rows. The view's WhereClause is ANDed with any caller ExtraFilter; the view's
     * OrderByClause is used only when the caller supplied no OrderBy. Returns params unchanged
     * when there is no saved view.
     */
    protected async mergeExternalViewParams(
        params: RunViewParams,
        viewEntity: MJUserViewEntityExtended | null,
        user: UserInfo,
        entityInfo?: EntityInfo,
    ): Promise<RunViewParams> {
        if (!viewEntity && !params.Filter) return params;
        const merged: RunViewParams = { ...params };
        let callerFilter = (params.ExtraFilter as string) || '';
        if (params.Filter && entityInfo) {
            const literalStructured = CompositeFilterSQLCompiler.CompileLiteral(params.Filter, entityInfo, {
                platform: this.PlatformKey,
                user,
            }).trim();
            if (literalStructured) {
                callerFilter = callerFilter ? `(${callerFilter}) AND (${literalStructured})` : literalStructured;
                merged.ExtraFilter = callerFilter;
            }
            delete merged.Filter;
        }
        if (!viewEntity) return merged;
        if (viewEntity.WhereClause && viewEntity.WhereClause.length > 0) {
            const renderedWhere = (await this.RenderViewWhereClause(viewEntity, user))?.trim();
            if (renderedWhere) {
                merged.ExtraFilter = callerFilter ? `(${callerFilter}) AND (${renderedWhere})` : renderedWhere;
            }
        }
        if ((!params.OrderBy || (params.OrderBy as string).length === 0) && viewEntity.OrderByClause) {
            merged.OrderBy = viewEntity.OrderByClause;
        }
        // The view's WhereClause/OrderByClause weren't covered by the pre-merge screen in
        // assertExternalRunViewParamsSupported — validate the MERGED clauses before they reach the
        // remote driver (mirrors the MJ-DB path, which validates the post-merge OrderBy).
        const mergedFilter = (merged.ExtraFilter as string) || '';
        if (mergedFilter && !this.ValidateUserProvidedSQLClause(mergedFilter)) {
            throw new Error(`Invalid effective filter for external-data-source view '${viewEntity.Name}': the saved view's WhereClause contains one or more forbidden keywords.`);
        }
        const mergedOrderBy = (merged.OrderBy as string) || '';
        if (mergedOrderBy && !this.ValidateUserProvidedSQLClause(mergedOrderBy)) {
            throw new Error(`Invalid effective OrderBy for external-data-source view '${viewEntity.Name}': the saved view's OrderByClause contains one or more forbidden keywords.`);
        }
        return merged;
    }

    /**
     * True when a browser's cache status carries a field-security key (see
     * `ProviderBase.ComputeFieldSecurityCacheStatusKey`) other than the one this server computes
     * for `user` and `params`: the browser's slot was filled for a different set of columns, so
     * its row count and newest timestamp say nothing about whether it is current. False when the
     * status carries no key.
     */
    private cacheStatusFieldSecurityDiffers(status: RunViewWithCacheCheckParams['cacheStatus'], params: RunViewParams, user: UserInfo): boolean {
        if (status?.fieldSecurityKey == null) {
            return false; // an older client: no key, no check
        }
        return status.fieldSecurityKey !== this.ComputeFieldSecurityCacheStatusKey(params, user);
    }

    /**
     * Read one phase in order, batching only distinct eligible keys. Repeated keys need
     * independent reads: an earlier item may evict the slot, and a storage provider may
     * return private mutable copies. Consume the batch synchronously until an eviction.
     */
    private async readServerCacheSlots<T extends { item: RunViewWithCacheCheckParams }>(
        entries: T[],
        user: UserInfo | undefined,
        visit: (entry: T, slot: { fingerprint: string; cached: CachedRunViewResult } | null) => 'evict' | void,
    ): Promise<void> {
        if (!entries.length) return;
        const cache = LocalCacheManager.Instance;
        const keyFor = ({ item: { params } }: T): string | undefined => {
            // A missing client status is not permission to read a bypassed or unresolved saved view.
            if (params.BypassCache || !this.runViewCacheEligible(params) ||
                this.cacheDeniedForViewOnlyRequest(params, user ?? this.CurrentUser) ||
                (params.EntityName && this.IsPostRunViewProtectedEntity(params.EntityName))) {
                LogStatusEx({ message: `    🚫 [SmartCache BYPASS] "${params.EntityName || 'unknown'}" — cache ineligible or BypassCache requested, going to the database`, verboseOnly: true });
                return undefined;
            }
            if (!cache.IsInitialized) return undefined;
            return this.ComputeRunViewCacheFingerprint(params, user);
        };
        const fingerprints = entries.map(keyFor);
        const keys = fingerprints.filter((key): key is string => key !== undefined);
        let hits = keys.length > 1 && new Set(keys).size === keys.length
            ? await cache.GetRunViewResults(keys)
            : undefined;
        for (const [i, entry] of entries.entries()) {
            // After a scalar read or invalidation, an earlier gate or key may no longer apply.
            const fingerprint = hits || i === 0 ? fingerprints[i] : keyFor(entry);
            if (fingerprint === undefined) {
                visit(entry, null);
                continue;
            }
            const cached = hits ? hits.get(fingerprint) : await cache.GetRunViewResult(fingerprint);
            if (visit(entry, cached ? { fingerprint, cached } : null) === 'evict') {
                await cache.InvalidateRunViewResult(fingerprint);
                // Other slots could have changed during the await. Resume with fresh reads.
                hits = undefined;
            }
        }
    }

    /** Resolves the `EntityInfo` for a cache-check item from `EntityName` or a loaded `ViewEntity`. */
    private resolveEntityInfoForCacheCheck(params: RunViewParams): EntityInfo | undefined {
        if (params.EntityName) {
            return this.EntityByName(params.EntityName);
        }
        const viewEntity = params.ViewEntity as MJUserViewEntityExtended | undefined;
        return viewEntity?.EntityID ? this.EntityByID(viewEntity.EntityID) : undefined;
    }

    /**
     * Returns true when `user`'s read access to `entityInfo` is narrowed by row-level security
     * (a non-empty effective read filter clause, or `RecordAccessModel === 'RecordGrant'`).
     *
     * Row-level security predicates frequently depend on related tables (e.g. attendee,
     * membership, or grant rows) whose mutations do not invalidate this entity's server cache
     * slot and do not alter the predicate text, so the cache fingerprint remains identical.
     */
    private hasReadRowLevelSecurityScope(
        params: RunViewParams,
        entityInfo: EntityInfo | undefined,
        user: UserInfo,
    ): boolean {
        if (!entityInfo) {
            return false;
        }
        if (entityInfo.RecordAccessModel === 'RecordGrant') {
            return true;
        }
        if (this.ComputeRunViewRLSWhereClause(params, user).length > 0) {
            return true;
        }
        if (!params.EntityName && typeof entityInfo.GetEffectiveRowFilterWhereClause === 'function') {
            return entityInfo.GetEffectiveRowFilterWhereClause(
                user,
                EntityPermissionType.Read,
                '',
                undefined,
                undefined,
                { HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, 'Read') },
            ).length > 0;
        }
        return false;
    }

    /** Classify one server-cache hit against the client's status. */
    private resolveFromServerCache(
        item: RunViewWithCacheCheckParams,
        index: number,
        entityLabel: string,
        cached: CachedRunViewResult,
        requireLiveVerification: boolean = false,
    ):
        | { status: 'current'; result: RunViewWithCacheCheckResult<never> }
        | { status: 'stale'; serverCached: CachedRunViewResult }
        | { status: 'needs_verification'; serverCached: CachedRunViewResult }
        | { status: 'evict' } {
        // 1. Client Monotonicity Guard:
        // If the client's cacheStatus has a timestamp newer than the server's cached slot,
        // the server slot is provably stale (e.g., client received a newer write from another
        // replica or after an out-of-band update). Never serve stale rows backward in time:
        // evict the server slot immediately and route to Phase 2 DB validation.
        const clientDate = this.parseClientTimestamp(item.cacheStatus!.maxUpdatedAt);
        const serverCachedDate = this.parseClientTimestamp(cached.maxUpdatedAt);
        const serverCachedRowCount = cached.totalRowCount ?? cached.rowCount;
        if (
            clientDate &&
            serverCachedDate &&
            ((clientDate.getTime() - serverCachedDate.getTime()) >= 1000 ||
                (clientDate.getTime() > serverCachedDate.getTime() && item.cacheStatus!.rowCount !== serverCachedRowCount))
        ) {
            LogStatusEx({
                message: `    ⚠️ [SmartCache MONOTONICITY-EVICT] "${entityLabel}" — client timestamp (${item.cacheStatus!.maxUpdatedAt}) is newer than server cache (${cached.maxUpdatedAt}); evicting stale server slot`,
                verboseOnly: true,
            });
            return { status: 'evict' };
        }

        // 2. Bounded Server-Slot Freshness Window:
        // If the server slot has not been verified against SQL within ServerCacheVerificationTTLMs,
        // or the caller is subject to row-level security (whose predicates can depend on related
        // tables whose mutations do not invalidate this entity's slot), route to Phase 2's batched
        // SQL status check before trusting it.
        const verifiedAt = cached.lastVerifiedAt ?? cached.cachedAt;
        const needsVerification =
            requireLiveVerification ||
            this.ServerCacheVerificationTTLMs <= 0 ||
            (verifiedAt !== undefined && (Date.now() - verifiedAt) > this.ServerCacheVerificationTTLMs);
        if (needsVerification) {
            LogStatusEx({
                message: `    ⏱️ [SmartCache VERIFY-TTL] "${entityLabel}" — server cache slot requires live DB verification, routing to batched DB status check`,
                verboseOnly: true,
            });
            return { status: 'needs_verification', serverCached: cached };
        }

        const serverStatus = { maxUpdatedAt: cached.maxUpdatedAt, rowCount: serverCachedRowCount };
        if (this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
            LogStatusEx({ message: `    ✅ [SmartCache CURRENT] "${entityLabel}" — client cache matches server cache, no DB hit`, verboseOnly: true });
            return { status: 'current', result: { viewIndex: index, status: 'current' } };
        }

        // Server has newer data than the client; the caller decides between the cached copy and a differential
        return { status: 'stale', serverCached: cached };
    }

    /**
     * Packages server-cached data as a RunViewWithCacheCheckResult for return to the client.
     */
    private async serveFromServerCache<T = unknown>(
        viewIndex: number,
        serverCached: CachedRunViewResult,
        callerFields: string[] | null = null,
        viewParams?: RunViewParams,
        contextUser?: UserInfo,
    ): Promise<RunViewWithCacheCheckResult<T>> {
        // The server cache stores every field the slot's permission class may read (with encrypted
        // fields stored as ciphertext at rest). Materialize allowed API decryptions first, then
        // project down to the caller's requested fields (∪ PK) before returning, exactly like the
        // ProviderBase hit path.
        const cacheEntity = viewParams ? this.resolveEntityForRunViewParams(viewParams) : undefined;
        const materialized = await this.MaterializeCachedRowsForCaller(
            serverCached.results as Record<string, unknown>[],
            cacheEntity,
            contextUser,
            true,
        );
        const results = callerFields
            ? ProjectRowsToFields(materialized, callerFields, { PreserveFrozen: true })
            : materialized;
        return {
            viewIndex,
            status: 'stale',
            results: results as T[],
            maxUpdatedAt: serverCached.maxUpdatedAt,
            rowCount: serverCached.totalRowCount ?? serverCached.rowCount,
            // Carry aggregates through (B40-family, 4th drop). The server slot stores them and
            // GetRunViewResult returns them, but this serve-leg's inline serverCached type omitted
            // the field, so TypeScript could not flag the drop. Both legs now share the canonical
            // CachedRunViewResult type, so a future field can no longer be silently dropped here.
            aggregateResults: serverCached.aggregateResults,
        };
    }

    /**
     * Runs a differential query and returns only changes since the client's cached state.
     * Includes updated/created rows and deleted record IDs.
     * Falls back to full query if the client timestamp is not a date or hidden deletes are detected.
     */
    protected async runDifferentialQueryAndReturn<T = unknown>(
        params: RunViewParams,
        entityInfo: EntityInfo,
        clientMaxUpdatedAt: string,
        clientRowCount: number,
        serverStatus: { maxUpdatedAt?: string; rowCount?: number },
        whereSQL: string,
        viewIndex: number,
        contextUser?: UserInfo,
        callerFields: string[] | null = null,
        queryParameters?: RowFilterBoundParameter[],
    ): Promise<RunViewWithCacheCheckResult<T>> {
        try {
            if (this.IsPostRunViewProtectedEntity(entityInfo.Name)) {
                return await this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            // A client cannot reconstruct a page boundary or an aggregate from a row delta,
            // even if a defensive MaxRows happens to exceed the current count. Once we know
            // the client is stale, take the full-refresh path before fetching changed rows
            // and deleted IDs. Keep the earlier status check so current clients stay cheap.
            const isSubsetShape = (params.MaxRows != null && params.MaxRows > 0)
                || (params.StartRow != null && params.StartRow > 0);
            const hasAggregateShape = !!params.Aggregates && params.Aggregates.length > 0;
            if (isSubsetShape || hasAggregateShape) {
                LogStatus(`Differential skipped for ${entityInfo.Name}: ${isSubsetShape ? 'subset (MaxRows/StartRow)' : 'aggregate-bearing'} params cannot be merged from a delta. Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            const clientMaxUpdatedDate = this.parseClientTimestamp(clientMaxUpdatedAt);
            if (!clientMaxUpdatedDate) {
                // Unparseable client timestamp — can't trust the differential math; fall
                // back to a full refresh (cached wide + projected, like every other leg).
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }
            const since = clientMaxUpdatedDate.toISOString();
            let updatedRows: T[];
            let deletedRecordIDs: string[];
            try {
                updatedRows = await this.getUpdatedRowsSince<T>(params, entityInfo, since, whereSQL, contextUser, queryParameters);
                const rowLimit = GetOrCreateReadLimits().ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
                deletedRecordIDs = await this.getDeletedRecordIDsSince(entityInfo.ID, since, contextUser, rowLimit);
            } catch (diffErr) {
                if (diffErr instanceof ReadLimitError) {
                    LogStatus(`Differential skipped for ${entityInfo.Name}: delta exceeded read limit. Falling back to full refresh.`);
                    return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
                }
                throw diffErr;
            }

            // Validation: detect hidden deletes not tracked in RecordChanges
            const newInserts = updatedRows.filter(row => {
                const createdAt = (row as Record<string, unknown>)['__mj_CreatedAt'];
                if (!createdAt) return false;
                const created = new Date(String(createdAt));
                return !isNaN(created.getTime()) && created > clientMaxUpdatedDate;
            }).length;

            const serverRowCount = serverStatus.rowCount ?? 0;
            const impliedDeletes = clientRowCount + newInserts - serverRowCount;
            const actualDeletes = deletedRecordIDs.length;

            if (impliedDeletes < 0) {
                LogStatus(`Differential validation failed for ${entityInfo.Name}: impliedDeletes=${impliedDeletes} (negative). Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            if (impliedDeletes > actualDeletes) {
                LogStatus(`Differential validation failed for ${entityInfo.Name}: hidden deletes detected (implied=${impliedDeletes}, actual=${actualDeletes}). Falling back to full refresh.`);
                return this.runFullQueryAndCacheResult<T>(params, viewIndex, contextUser, callerFields);
            }

            // Compute maxUpdatedAt BEFORE projection — the caller may not have
            // requested __mj_UpdatedAt, and projection would strip it.
            const newMaxUpdatedAt = updatedRows.length > 0
                ? this.extractMaxUpdatedAt(updatedRows)
                : serverStatus.maxUpdatedAt || new Date().toISOString();

            // Project differential rows to the caller's shape — the client merges these
            // into its per-Fields cache slot, so the shapes must match by construction.
            const projectedRows = callerFields
                ? ProjectRowsToFields(updatedRows as Record<string, unknown>[], callerFields) as T[]
                : updatedRows;

            return {
                viewIndex,
                status: 'differential',
                differentialData: { updatedRows: projectedRows, deletedRecordIDs },
                maxUpdatedAt: newMaxUpdatedAt,
                rowCount: serverStatus.rowCount,
            };
        } catch (e) {
            LogError(e);
            return GenericDatabaseProvider.cacheViewFailure<T>(viewIndex, e);
        }
    }

    /**
     * Formats a client timestamp as ISO 8601 for a SQL literal.
     * Throws when the value is not a date.
     */
    private toSQLTimestamp(raw: string): string {
        const date = this.parseClientTimestamp(raw);
        if (!date) throw new Error('Client timestamp is not a valid date');
        return date.toISOString();
    }

    /**
     * Gets IDs of records deleted since a given timestamp.
     * Uses dialect-neutral quoting and sends the timestamp in ISO 8601 form.
     * Subclasses can override for parameterized queries.
     */
    protected async getDeletedRecordIDsSince(
        entityID: string,
        sinceTimestamp: string,
        contextUser?: UserInfo,
        rowLimit = GetOrCreateReadLimits().ViewRows({}, contextUser),
    ): Promise<string[]> {
        const since = this.toSQLTimestamp(sinceTimestamp);
        const top = Number.isFinite(rowLimit) ? this.BuildTopClause(rowLimit + 1) : '';
        const limit = Number.isFinite(rowLimit) ? this.BuildNonPaginatedLimitSQL(rowLimit + 1) : '';
        const sql = `SELECT DISTINCT ${top} ${this.QuoteIdentifier('RecordID')} FROM ${this.QuoteSchemaAndView(this.MJCoreSchemaName, 'vwRecordChanges')} ` +
            `WHERE ${this.QuoteIdentifier('EntityID')} = '${EscapeSQLString(entityID)}' AND ${this.QuoteIdentifier('Type')} = 'Delete' ` +
            `AND (${this.QuoteIdentifier('ChangedAt')} > '${since}') ${limit}`;
        const results = await this.ExecuteSQL<Record<string, unknown>>(sql, undefined, undefined, contextUser);
        GetOrCreateReadLimits().AssertRows(results.length, rowLimit);
        return results.map(r => String(r['RecordID']));
    }

    /**
     * Gets rows updated/created since a given timestamp.
     * Uses dialect-neutral quoting and TransformExternalSQLClause for OrderBy, and sends the
     * timestamp in ISO 8601 form as its own predicate group.
     */
    protected async getUpdatedRowsSince<T = unknown>(
        params: RunViewParams,
        entityInfo: EntityInfo,
        sinceTimestamp: string,
        whereSQL: string,
        contextUser?: UserInfo,
        queryParameters?: RowFilterBoundParameter[],
    ): Promise<T[]> {
        const timestampFilter = `(${this.QuoteIdentifier('__mj_UpdatedAt')} > '${this.toSQLTimestamp(sinceTimestamp)}')`;
        const combinedWhere = whereSQL
            ? `(${whereSQL}) AND ${timestampFilter}`
            : timestampFilter;

        const fields = params.Fields && params.Fields.length > 0
            ? params.Fields.map(f => this.QuoteIdentifier(f)).join(', ')
            : '*';

        const effectiveTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, params, contextUser);
        const limits = GetOrCreateReadLimits();
        const rowLimit = limits.ViewRows(params, contextUser, entityInfo.UserViewMaxRows);
        const top = Number.isFinite(rowLimit) ? this.BuildTopClause(rowLimit + 1) : '';
        let sql = `SELECT ${top} ${fields} FROM ${this.QuoteSchemaAndView(effectiveTarget.schemaName, effectiveTarget.viewName)} WHERE ${combinedWhere}`;

        const orderBy = this.TransformExternalSQLClause((params.OrderBy as string) || '', entityInfo);
        if (orderBy.length > 0) {
            if (!this.ValidateUserProvidedSQLClause(orderBy))
                throw new Error(`Invalid OrderBy clause: ${orderBy}`);
            this.AssertClauseFragmentIsSingleStatement(orderBy, 'OrderBy');
            sql += ` ORDER BY ${orderBy}`;
        }

        const boundParams = queryParameters && queryParameters.length > 0 ? queryParameters : undefined;
        if (Number.isFinite(rowLimit)) sql += ' ' + this.BuildNonPaginatedLimitSQL(rowLimit + 1);
        const rawRows = await this.ExecuteSQL<Record<string, unknown>>(sql, boundParams, undefined, contextUser);
        limits.AssertRows(rawRows.length, rowLimit);
        const processed = await this.PostProcessRows(
            rawRows,
            entityInfo,
            (contextUser ?? this.CurrentUser) as UserInfo,
            { preserveRestrictedApiCiphertext: true },
        );
        return processed as unknown as T[];
    }

    /**************************************************************************/
    // RunQueriesWithCacheCheck — Shared Implementation
    /**************************************************************************/

    /**
     * Smart cache validation for batch RunQueries.
     * For each query, if cacheStatus is provided, checks CacheValidationSQL to determine staleness.
     * Returns 'current' if cache is valid, 'stale' with fresh data, or 'no_validation' if
     * the query has no CacheValidationSQL configured.
     */
    public async RunQueriesWithCacheCheck<T = unknown>(
        params: RunQueryWithCacheCheckParams[],
        contextUser?: UserInfo,
    ): Promise<RunQueriesWithCacheCheckResponse<T>> {
        try {
            const user = this.resolveQueryExecutionUser(contextUser);
            if (!user) {
                return { success: false, results: [], errorMessage: 'No user context available' };
            }

            const limits = GetOrCreateReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(params.length);
            const itemsNeedingCacheCheck: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const itemsWithoutCacheCheck: Array<{ index: number; item: RunQueryWithCacheCheckParams }> = [];
            const itemsWithoutValidationSQL: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const firstFetchWithValidation: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }> = [];
            const errorResults: RunQueryWithCacheCheckResult<T>[] = [];
            const definitionHashes = new Map<number, string>();

            for (let i = 0; i < params.length; i++) {
                const item = params[i];
                const query = this.resolveQuery(item.params);
                if (!query) {
                    errorResults.push(MarkClientSafeRefusal<RunQueryWithCacheCheckResult<T>>({ queryIndex: i, queryId: item.params.QueryID || '', status: 'error', errorMessage: GenericDatabaseProvider.QueryUnavailableMessage(GenericDatabaseProvider.RequestedQueryLabel(item.params)) }));
                    continue;
                }

                const definition = this.QueryDefinitionSignatureFor(query);
                const runCheck = this.authorizeCacheCheckedQuery(query, item, definition, user);
                if (!runCheck.canRun) {
                    const errorMessage = runCheck.renderError
                        ?? this.queryRunRefusalMessage(GenericDatabaseProvider.RequestedQueryLabel(item.params));
                    errorResults.push(MarkClientSafeRefusal<RunQueryWithCacheCheckResult<T>>({
                        queryIndex: i, queryId: query.ID, status: 'error', errorMessage,
                    }));
                    continue;
                }

                if (definition) {
                    definitionHashes.set(i, definition.Hash);
                }

                if (!item.cacheStatus || this.clientSlotDefinitionDiffers(item.cacheStatus, definition)) {
                    // No slot, or the client's slot holds rows of another definition of the query:
                    // whatever CacheValidationSQL says about the data, those rows came from other SQL.
                    if (GenericDatabaseProvider.validationSQLOf(query)) {
                        // First fetch for a validated query — run the validation status
                        // anyway so the fresh response is STAMPED with the validation
                        // SQL's maxUpdatedAt/rowCount. Slots stamped from result rows
                        // (always '' for aggregate queries) could never validate
                        // 'current' on subsequent checks.
                        firstFetchWithValidation.push({ index: i, item, query });
                    } else {
                        itemsWithoutCacheCheck.push({ index: i, item });
                    }
                    continue;
                }

                if (!GenericDatabaseProvider.validationSQLOf(query)) {
                    itemsWithoutValidationSQL.push({ index: i, item, query });
                    continue;
                }

                // If caller supplied OrderBy on a cache-check item that could otherwise return 'current'
                // without running the query, validate OrderBy against the rendered statement's described
                // output columns + FLS policy here so invalid or FLS-denied OrderBy never shortcuts to 'current'.
                if (item.params.OrderBy?.length) {
                    try {
                        GenericDatabaseProvider.assertOrderByShape(item.params.OrderBy);
                        if (!query.ExternalDataSourceID) {
                            const renderedForOrderCheck = this.processQueryParameters(
                                query,
                                item.params.Parameters,
                                user,
                                { ServerParameters: item.params.ServerParameters, TimeZone: item.params.TimeZone },
                            );
                            const label = GenericDatabaseProvider.RequestedQueryLabel(item.params);
                            const authForOrderCheck = this.ValidateRenderedQueryForExecution(
                                query,
                                renderedForOrderCheck.finalSQL,
                                user,
                                label,
                            );
                            const colFilter = authForOrderCheck.NeedsColumnFiltering
                                ? await this.queryColumnFilter(query, renderedForOrderCheck.finalSQL, label, user)
                                : null;
                            await this.validateAndResolveQueryOrderBy(
                                item.params.OrderBy,
                                renderedForOrderCheck.finalSQL,
                                colFilter,
                                label,
                                user,
                            );
                        }
                    } catch (orderErr) {
                        errorResults.push({
                            queryIndex: i,
                            queryId: query.ID,
                            status: 'error',
                            errorMessage: orderErr instanceof Error ? orderErr.message : String(orderErr),
                        });
                        continue;
                    }
                }

                itemsNeedingCacheCheck.push({ index: i, item, query });
            }

            const cacheStatusResults = await this.getBatchedQueryCacheStatus(
                [...itemsNeedingCacheCheck, ...firstFetchWithValidation], user);

            const staleItems: Array<{ index: number; params: RunQueryParams; query: MJQueryEntityExtended }> = [];
            const currentResults: RunQueryWithCacheCheckResult<T>[] = [];

            for (const { index, item, query } of itemsNeedingCacheCheck) {
                const serverStatus = cacheStatusResults.get(index);
                if (!serverStatus || !serverStatus.success) {
                    errorResults.push({ queryIndex: index, queryId: query.ID, status: 'error', errorMessage: serverStatus?.errorMessage || 'Failed to get cache status' });
                    continue;
                }

                if (this.isCacheCurrent(item.cacheStatus!, serverStatus)) {
                    currentResults.push({ queryIndex: index, queryId: query.ID, status: 'current' });
                } else {
                    staleItems.push({ index, params: item.params, query });
                }
            }

            const fullQueryPromises: Promise<RunQueryWithCacheCheckResult<T>>[] = [
                ...itemsWithoutCacheCheck.map(({ index, item }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'stale', user),
                ),
                ...itemsWithoutValidationSQL.map(({ index, item, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'no_validation', user, query.ID),
                ),
                // First fetches for validated queries — fresh rows stamped with the
                // validation SQL's status so the slot can validate 'current' later
                ...firstFetchWithValidation.map(({ index, item, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(item.params, index, 'stale', user, query.ID, cacheStatusResults.get(index)),
                ),
                // Stale items — same stamping rationale; the status was already computed
                ...staleItems.map(({ index, params: queryParams, query }) =>
                    this.runFullQueryAndReturnForQuery<T>(queryParams, index, 'stale', user, query.ID, cacheStatusResults.get(index)),
                ),
            ];

            const fullQueryResults = await Promise.all(fullQueryPromises);
            const allResults = [...errorResults, ...currentResults, ...fullQueryResults]
                .map(result => result.status === 'error' || !definitionHashes.has(result.queryIndex)
                    ? result
                    : { ...result, definitionHash: definitionHashes.get(result.queryIndex) });
            allResults.sort((a, b) => a.queryIndex - b.queryIndex);

            const results = allResults.map((item): RunQueryWithCacheCheckResult<T> => {
                if (item.status === 'error') {
                    if (IsClientSafeRefusal(item)) return item;
                    return { queryIndex: item.queryIndex, queryId: item.queryId, status: 'error', errorMessage: ResolvePublicOperationError({ Operation: 'Query' }).Message };
                }
                try {
                    const queryParams = params[item.queryIndex].params;
                    const isSaved = !queryParams.SQL;
                    const max = limits.QueryRows(queryParams.MaxRows, contextUser, isSaved);
                    if (item.status === 'current' && !queryParams.MaxRows) {
                        limits.AssertRows(params[item.queryIndex].cacheStatus?.rowCount ?? 0, max, isSaved ? 'view_rows' : 'query_rows');
                    }
                    const { results, ...metadata } = item;
                    if (!IsSystemUser(contextUser)) limits.Charge(results ?? [], max, metadata, isSaved ? 'view_rows' : 'query_rows');
                    return item;
                } catch (error) {
                    if (!(error instanceof ReadLimitError)) throw error;
                    return MarkClientSafeRefusal<RunQueryWithCacheCheckResult<T>>({
                        queryIndex: item.queryIndex, queryId: item.queryId, status: 'error',
                        errorMessage: ResolvePublicOperationError({ Operation: 'Query', Error: error }).Message,
                    });
                }
            });
            return { success: true, results };
        } catch (e) {
            LogError(e);
            const failure = ResolvePublicOperationError({ Operation: 'Query', Error: e instanceof Error ? e : undefined });
            return MarkClientSafeRefusal({ success: false, results: [], errorMessage: failure.Message });
        }
    }

    /**
     * The authorization of one {@link RunQueriesWithCacheCheck} item before it is routed. An item
     * that may be answered "current" without running — it carries a cache status for this
     * definition and the query has validation SQL — is checked in full on its rendering here. Every
     * other item runs, and the run checks the rendering it executes, so only the render-free part
     * is checked here rather than rendering the query twice.
     */
    private authorizeCacheCheckedQuery(
        query: MJQueryEntityExtended,
        item: RunQueryWithCacheCheckParams,
        definition: QueryDefinitionSignature | undefined,
        user: UserInfo,
    ): { canRun: boolean; deniedEntities: string[]; renderError?: string } {
        const mayAnswerWithoutRunning = !!item.cacheStatus
            && !this.clientSlotDefinitionDiffers(item.cacheStatus, definition)
            && !!GenericDatabaseProvider.validationSQLOf(query);
        if (mayAnswerWithoutRunning) {
            return this.authorizeQueryRun(query, item.params.Parameters, user, true, item.params);
        }
        const result = query.UserCanRun(user);
        if (!result.canRun) {
            // RunQueriesWithCacheCheck short-circuits on !canRun before reaching
            // runFullQueryAndReturnForQuery, so this refusal would otherwise never log.
            this.logQueryRunRefusal(query, user, result);
        }
        return result;
    }

    /**
     * B45 override of the RunQuery cache-serve seam — enforce the SAME authorization on a
     * cache HIT that the miss path enforces. Resolution uses `resolveQuery()` (QueryEngine as
     * the single source of truth, with CategoryPath disambiguation of same-named queries — the
     * B46 pairing), and authorization is the FULL `MJQueryEntityExtended.UserCanRun` (roles +
     * entity CanRead + recursive composition) — exactly the check `ValidateQueryForExecution`
     * applies before a real execution. The base's roles-only check would let a user read cached
     * rows of a query whose underlying entities they cannot read.
     *
     * The run-time checks (`UserCanRunRenderedSQL`: entities read by the SQL itself, and field-level
     * security) run against the query rendered with the request's own parameters: the SQL the miss
     * path would check and execute for this slot, since the slot's fingerprint carries those
     * parameters and its definition hash the query's SQL. A user the miss path would refuse is never
     * served the slot; a rendering that fails is treated as not authorized, so the request falls
     * through to execution and gets that path's error.
     *
     * Non-throwing by contract: any resolution error degrades to `resolvable: false`, which the
     * gate treats as "fall through to authorized execution" — one extra query run, never an
     * unauthorized serve and never a crashed cache path.
     */
    protected override ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
        try {
            const query = this.resolveQuery(params);
            if (!query) {
                return { resolvable: false, authorized: false };
            }
            // Pre-cache probe: a denial here falls through to execution, which logs at its own
            // gate, so this probe does not log (no duplicate refusal lines on cached runs).
            const run = user ? this.authorizeQueryRun(query, params.Parameters, user, false, params) : null;
            const skipCache = this.queryTouchesRecordChanges(query, run?.renderedSQL, false);
            const rlsPostureKey = this.computeQueryRLSPostureKey(query, run?.renderedSQL, user);
            const defaultCacheTTLMs = GenericDatabaseProvider.readQueryCacheTTLMs(query);
            return {
                resolvable: true,
                authorized: !run || run.canRun,
                // A run that drops denied columns returns rows shaped by the user's denials, so its
                // slot is the user's field-security segment's alone.
                fieldSecurityKey: user && run?.needsColumnFiltering ? FieldSecuritySQLGate.CatalogDenialProfileKey(this.Entities, user) : undefined,
                skipCache: skipCache || undefined,
                rlsPostureKey,
                defaultCacheTTLMs,
                categoryPath: query.CategoryPath,
                queryName: query.Name,
                contextTokens: this.queryContextTokens(query),
                queryId: query.ID,
                definition: this.QueryDefinitionSignatureFor(query)
            };
        } catch (e) {
            LogStatusEx({ message: `ResolveQueryCacheAuthorization: resolution failed (${e instanceof Error ? e.message : String(e)}) — treating as unresolvable.`, verboseOnly: true });
            return { resolvable: false, authorized: false };
        }
    }

    protected override IsQueryCacheEnabledByMetadata(params: RunQueryParams): boolean {
        try {
            const query = this.resolveQuery(params);
            // Queries with CacheValidationSQL rely on smart validation rather than pure TTL caching.
            return !!query && query.CacheEnabled === true && !GenericDatabaseProvider.validationSQLOf(query);
        } catch {
            return false;
        }
    }

    private static readQueryCacheTTLMs(query: MJQueryEntityExtended): number | undefined {
        try {
            const minutes = query.CacheTTLMinutes;
            return typeof minutes === 'number' && minutes > 0 ? minutes * 60_000 : undefined;
        } catch {
            return undefined;
        }
    }

    private static readonly EMPTY_STRING_SET: ReadonlySet<string> = new Set<string>();

    /**
     * Computes the shared RLS posture key for a saved query when native RLS session stamping is
     * enabled and rendered SQL is available. Returns undefined to fall back to the per-user key
     * whenever the query is unrendered, touches an unresolvable/unverified relation, or is unsafe
     * to share across callers.
     */
    private computeQueryRLSPostureKey(
        query: MJQueryEntityExtended,
        renderedSQL: string | undefined,
        user: UserInfo | undefined
    ): string | undefined {
        if (!this.EnableRLSSessionStamping || query.ExternalDataSourceID || !user || !renderedSQL) {
            return undefined;
        }
        // Fail closed to per-user whenever the loaded view graph and the last live RLS health
        // verification do not describe the exact same database catalog stamp.
        if (!this._rlsViewGraph || !this._verifiedRLSCatalogStamp || this._verifiedRLSCatalogStamp !== this._rlsViewGraph.CatalogStamp) {
            return undefined;
        }
        const declaredRoots = this.declaredQueryEntities(query)
            .filter(e => e.SchemaName && e.BaseView)
            .map(e => NormalizeCatalogObjectKey(e.SchemaName, e.BaseView));
        const verifiedNative = this._verifiedNativeReadEntitiesRef === this.Entities
            ? this._verifiedNativeReadEntities
            : GenericDatabaseProvider.EMPTY_STRING_SET;
        const verifiedView = this._verifiedViewReadEntitiesRef === this.Entities
            ? this._verifiedViewReadEntities
            : GenericDatabaseProvider.EMPTY_STRING_SET;
        const driftEntities = this._rlsDriftEntities && this._rlsDriftEntities.size > 0
            ? new Set(this._rlsDriftEntities.keys())
            : GenericDatabaseProvider.EMPTY_STRING_SET;
        const posture = ComputeRLSCachePosture({
            Platform: this.PlatformKey as DatabasePlatform,
            Dialect: this.Dialect,
            Entities: this.Entities,
            User: user,
            ViewGraph: this._rlsViewGraph,
            VerifiedNativeReadEntities: verifiedNative,
            VerifiedViewReadEntities: verifiedView,
            DriftEntities: driftEntities,
            RenderedSQL: renderedSQL,
            RootRelations: declaredRoots,
            DeclaredRelationReferences: (schema, obj) => GenericDatabaseProvider.GetDeclaredQueryRelationReferences(schema, obj),
            IsCallerNarrowed: this.isCallerNarrowedForRLSCache(user),
            DefaultSchema: this.MJCoreSchemaName,
        });
        return posture.Kind === 'per-user' ? undefined : posture.PostureKey;
    }

    /**
     * The definition signature of `query` on this provider's platform: what a RunQuery cache slot
     * of the query must have been written under to be served. Computed by `QueryEngine` from the
     * same metadata this provider executes. Undefined when the engine cannot compute it, which
     * disables the definition check for that read rather than failing it.
     */
    protected QueryDefinitionSignatureFor(query: MJQueryEntityExtended): QueryDefinitionSignature | undefined {
        try {
            return QueryEngine.Instance.GetDefinitionSignature(query.ID, this.PlatformKey as DatabasePlatform);
        } catch (e) {
            LogStatusEx({ message: `QueryDefinitionSignatureFor: could not compute the definition of query '${query.Name}' (${e instanceof Error ? e.message : String(e)}) — skipping the definition check.`, verboseOnly: true });
            return undefined;
        }
    }

    /**
     * True when a client sent the definition hash its slot was written under and it is not this
     * server's. A client that sends none (a release before the hash existed) gets no definition check.
     */
    private clientSlotDefinitionDiffers(cacheStatus: RunQueryCacheStatus, definition: QueryDefinitionSignature | undefined): boolean {
        if (cacheStatus.definitionHash == null || !definition) {
            return false;
        }
        return cacheStatus.definitionHash !== definition.Hash;
    }

    /**
     * Resolves a query from RunQueryParams (by ID or Name+CategoryPath).
     * Uses QueryEngine as the single source of truth for query metadata.
     */
    protected resolveQuery(params: RunQueryParams): MJQueryEntityExtended | undefined {
        const engineQueries = QueryEngine.Instance?.Queries;
        if (!engineQueries || engineQueries.length === 0) return undefined;

        if (params.QueryID) {
            return engineQueries.find(q => UUIDsEqual(q.ID, params.QueryID));
        }

        if (params.QueryName) {
            const lowerName = params.QueryName.trim().toLowerCase();
            const matches = engineQueries.filter(q => q.Name.trim().toLowerCase() === lowerName);
            if (matches.length === 0) return undefined;
            if (matches.length === 1) return matches[0];

            if (params.CategoryPath) {
                const byPath = matches.find(
                    q => q.CategoryPath.toLowerCase() === params.CategoryPath?.toLowerCase(),
                );
                if (byPath) return byPath;
            }

            if (params.CategoryID) {
                const byId = matches.find(q => UUIDsEqual(q.CategoryID, params.CategoryID));
                if (byId) return byId;

                const resolvedCategoryId = this.resolveCategoryPath(params.CategoryPath ?? '');
                if (resolvedCategoryId) {
                    const byResolvedPath = matches.find(q => UUIDsEqual(q.CategoryID, resolvedCategoryId));
                    if (byResolvedPath) return byResolvedPath;
                }
            }

            return matches[0];
        }

        return undefined;
    }

    /**
     * Validates that a query can be executed by the given user. Checks both permissions
     * and approval status. Permission failures throw an error. Non-approved status
     * emits a console warning but allows execution to proceed, enabling query testing
     * before formal approval.
     *
     * @param query - The resolved MJQueryEntityExtended to validate
     * @param contextUser - The user attempting to execute the query
     * @param requestedLabel - The identifier the caller supplied ({@link RequestedQueryLabel}); the
     *   refusal echoes it and nothing else. The query's ID when omitted.
     * @throws Error if the user does not have permission to run the query
     */
    private static readonly RESTRICTED_MAGIC_LINK_ARTIFACT_QUERY_IDS = new Set<string>([
        '34d2d4d2-c727-4366-996f-3aaf87fc103e', // GetArtifactVersionsByID
        '8f84dfb4-c38e-4b8d-80e7-9ccf30039e77', // GetConversationComplete
        'ee272535-9d1d-4e4b-8613-1332cb564501', // GetConversationArtifactsMap
        'a1b2c3d4-e5f6-4789-abcd-123456789abc', // GetConversationArtifactsForAgent
    ]);

    private static isMagicLinkRestrictedArtifactQuery(query: MJQueryEntityExtended, user: UserInfo | undefined): boolean {
        if (!user || (!user.IsMagicLinkAnonymous && !user.MagicLinkScope)) {
            return false;
        }
        if (query.ID && GenericDatabaseProvider.RESTRICTED_MAGIC_LINK_ARTIFACT_QUERY_IDS.has(NormalizeUUID(query.ID))) {
            return true;
        }
        const normalized = (query.Name ?? '').trim().toLowerCase();
        return (
            normalized === 'getartifactversionsbyid' ||
            normalized === 'getconversationcomplete' ||
            normalized === 'getconversationartifactsmap' ||
            normalized === 'getconversationartifactsforagent'
        );
    }

    private static isSystemOrOwnerUser(user: UserInfo | undefined): boolean {
        if (!user) {
            return false;
        }
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return true;
        }
        // Finding 437: unified system-user detection combining WellKnownUserSource and UserCache.
        if (WellKnownUserSource.Instance.IsSystemUser(user)) {
            return true;
        }
        const sysUser = UserCache.Instance.GetSystemUser();
        return Boolean(sysUser?.ID && user.ID && UUIDsEqual(user.ID, sysUser.ID));
    }

    /**
     * Findings 401, 428 & 429: `IsPostRunViewProtectedEntity` entities that MUST NOT be read via
     * saved `RunQuery` by non-Owner, non-system callers (even when Approved or carrying a role list).
     *
     * Note on `MJ: Record Changes` (Finding 428): NOT refused up front here so shipped non-graph
     * audit queries (`ExternalChangeDetection_DetectCreations`, `_DetectDeletions`,
     * `recent-entity-changes`, `user-activity-summary`, and host audit queries) keep working for
     * non-Owner callers; instead, `InternalRunQuery` passes returned rows through the registered
     * `RecordChangeQueryRowFilter` (`evaluateGraphRecordChangeRows`) and refuses only when rows
     * cannot be evaluated and the SQL references a graph entity.
     */
    private static readonly RUN_QUERY_RESTRICTED_POST_RUN_VIEW_ENTITIES = new Set<string>([
        'mj: graph concepts',
        'mj: graph contradiction sweep verdicts',
        'mj: search scope graphs',
        'mj: ai agent learning cycle proposals',
        'mj: ai agent learning cycle proposal sources',
        'mj: ai agent proposal blind reviews',
        'mj: ai agent context items',
    ]);

    /**
     * Entities that are strictly system-user-only across EVERY SQL/query path — even `Owner`
     * callers are refused regardless of entity permissions or query approval status (Decision A50 / Finding 771).
     */
    private static readonly SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES = new Set<string>([
        'mj: ai agent proposal blind reviews',
        'mj: principal group members',
        'mj: record hierarchy closures',
        'mj: record access grants',
    ]);

    /**
     * Returns true when `entityName` is strictly system-user-only across SQL/dataset paths
     * (matching {@link resolveDatasetItemScope}'s refusal for non-system callers).
     */
    public static IsSystemOnlyDatasetEntity(entityName: string): boolean {
        return typeof entityName === 'string' && GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(entityName.trim().toLowerCase());
    }

    private static readonly RECORD_CHANGES_ENTITY_LOWER = 'mj: record changes';

    /**
     * Maximum number of rows loaded into memory when executing a saved query over `MJ: Record Changes`
     * for a non-Owner, non-system caller (Finding 506 / D38).
     *
     * Rationale: non-exempt `MJ: Record Changes` saved queries bypass SQL-level paging so every row
     * can be authoritatively re-read and filtered without leaking hidden-row counts across pages
     * (Finding 471). Bounding the load at 5,000 rows (`limit + 1` fetched) prevents unbounded memory
     * growth and oversized re-read batches while accommodating typical audit-history queries. Queries
     * exceeding the ceiling are REFUSED rather than truncated (D38).
     *
     * Overridable via `MJ_RECORD_CHANGES_QUERY_MAX_ROWS` (positive integer).
     */
    public static readonly RECORD_CHANGES_QUERY_MAX_ROWS = 5000;
    public static readonly RECORD_CHANGES_QUERY_MAX_ROWS_ENV = 'MJ_RECORD_CHANGES_QUERY_MAX_ROWS';

    public static ResolveRecordChangesQueryMaxRows(): number {
        const raw = process.env[GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV];
        if (typeof raw === 'string' && raw.trim().length > 0) {
            const parsed = Number.parseInt(raw.trim(), 10);
            if (Number.isFinite(parsed) && parsed > 0) {
                return parsed;
            }
            LogError(
                `GenericDatabaseProvider: invalid ${GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS_ENV} value '${raw}'; falling back to default ${GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS}.`,
            );
        }
        return GenericDatabaseProvider.RECORD_CHANGES_QUERY_MAX_ROWS;
    }

    private resolveQueryExecutionUser(contextUser?: UserInfo): UserInfo | undefined {
        return RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined;
    }

    /**
     * The user a saved query runs as, from `contextUser` or the ambient row-level security session.
     * A run with neither is refused, as `RunView` refuses: every permission and field-level security
     * check needs a user, and running unchecked would return rows and columns no caller may read.
     * Server code running on its own behalf passes the system user explicitly.
     *
     * @throws Error when no user resolves
     */
    private requireQueryExecutionUser(contextUser?: UserInfo): UserInfo {
        const user = this.resolveQueryExecutionUser(contextUser);
        if (!user) {
            throw MarkClientSafeRefusal(new Error('User not found in metadata and no contextUser provided to RunQuery()'));
        }
        return user;
    }

    private enforceRecordChangesRowCeiling(
        rows: readonly Record<string, unknown>[],
        maxRows: number,
        requestedLabel: string,
        query: MJQueryEntityExtended,
        contextUser?: UserInfo,
    ): void {
        if (rows.length > maxRows) {
            const user = this.resolveQueryExecutionUser(contextUser);
            if (user) {
                this.logQueryRunRefusal(query, user, { deniedEntities: ['MJ: Record Changes'] });
            }
            throw MarkClientSafeRefusal(new Error(`This query allows a maximum of ${maxRows} rows. Narrow the filter and try again.`));
        }
    }

    private isRunQueryRestrictedProtectedEntity(entityName: string): boolean {
        return (
            this.IsPostRunViewProtectedEntity(entityName) &&
            GenericDatabaseProvider.RUN_QUERY_RESTRICTED_POST_RUN_VIEW_ENTITIES.has(entityName.trim().toLowerCase())
        );
    }

    /**
     * True when any RunQuery-restricted protected entity or `MJ: Record Changes` is registered as
     * PostRunView-protected on this server (Finding 470).
     */
    private hasAnyRunQueryProtectedEntityRegistered(): boolean {
        if (this.IsPostRunViewProtectedEntity('MJ: Record Changes')) {
            return true;
        }
        for (const entityName of GenericDatabaseProvider.RUN_QUERY_RESTRICTED_POST_RUN_VIEW_ENTITIES) {
            if (this.IsPostRunViewProtectedEntity(entityName)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Finding 470: verifies that every non-CTE `FROM`/`JOIN` relation in `renderedSQL` resolves to
     * a registered entity in `this.Entities` (`BaseView`, `BaseTable`, or usable alternate view) so
     * a non-Owner, non-system saved query cannot bypass protected-entity / Record Changes screening
     * through an unrecognized wrapper view. Returns a diagnostic refusal message when unrecognized
     * relations or unparseable SQL are found, or `null` when every relation is recognized.
     */
    private findUnrecognizedRelationError(query: MJQueryEntityExtended, renderedSQL: string): string | null {
        if (query.ExternalDataSourceID || !this.hasAnyRunQueryProtectedEntityRegistered()) {
            return null;
        }
        const trimmed = renderedSQL.trim();
        if (!trimmed) {
            return null;
        }
        try {
            ClientClauseScreen.ResolveStatementEntities(
                trimmed,
                this.Entities,
                this.Dialect,
                `query '${query.Name}'`,
                this.GetProtectedRLSBaseTables(),
                GenericDatabaseProvider.SavedQueryRelationOptions,
            );
            return null;
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }

    /** True when `query` / `renderedSQL` requires Record Changes row filtering for `contextUser` (Finding 471). */
    private isNonExemptRecordChangesQuery(
        query: MJQueryEntityExtended,
        renderedSQL: string,
        contextUser?: UserInfo,
    ): boolean {
        const user = this.resolveQueryExecutionUser(contextUser);
        if (!user || GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
            return false;
        }
        return this.queryTouchesRecordChanges(query, renderedSQL);
    }

    /** Matches a SQL identifier token (including bracketed/quoted or schema-qualified names). */
    private static sqlMentionsIdentifier(sqlLower: string, rawName: string): boolean {
        const clean = rawName.replace(/^\[|\]$|^"|"$/g, '').trim().toLowerCase();
        if (!clean) {
            return false;
        }
        const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'i');
        return re.test(sqlLower);
    }

    /**
     * Findings 401, 429 & 437: returns names of any RunQuery-restricted `IsPostRunViewProtectedEntity`
     * entities referenced by `query`'s declared `QueryEntities` OR by `sqlToInspect` (checking both
     * AST relation extraction AND alternate base views on the main path, and failing closed when SQL
     * cannot be parsed and names a restricted protected base view, base table, or alternate base view).
     */
    private findSystemOnlyEntitiesInRenderedSQL(sql: string, queryName: string): string[] {
        const found: string[] = [];
        const seen = new Set<string>();
        const add = (name: string): void => {
            const key = name.trim().toLowerCase();
            if (GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(key) && !seen.has(key)) {
                seen.add(key);
                found.push(name);
            }
        };
        if (typeof sql !== 'string' || sql.trim().length === 0) {
            return found;
        }
        const relations = FieldSecuritySQLGate.RelationEntities(sql, this.Entities, this.PlatformKey);
        if (relations !== null) {
            for (const ent of relations) {
                add(ent.Name);
            }
        }
        const sqlLower = sql.toLowerCase();
        for (const ent of this.Entities) {
            if (!GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(ent.Name.trim().toLowerCase())) {
                continue;
            }
            const candidates: string[] = [];
            if (ent.BaseView) candidates.push(ent.BaseView);
            if (ent.BaseTable) candidates.push(ent.BaseTable);
            for (const abv of ent.AlternateBaseViews ?? []) {
                if (abv.ViewName) candidates.push(abv.ViewName);
            }
            if (candidates.some((rawName) => GenericDatabaseProvider.sqlMentionsIdentifier(sqlLower, rawName))) {
                add(ent.Name);
            }
        }
        // Fail closed when SQL is unparseable and mentions a system-only entity name directly.
        if (relations === null && queryName) {
            for (const sysName of GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES) {
                if (sqlLower.includes(sysName)) add(sysName);
            }
        }
        return found;
    }

    private findSystemOnlyEntitiesInQuery(query: MJQueryEntityExtended, sqlToInspect?: string): string[] {
        const found: string[] = [];
        const seen = new Set<string>();
        const add = (name: string | null | undefined): void => {
            if (!name) return;
            const key = name.trim().toLowerCase();
            if (GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(key) && !seen.has(key)) {
                seen.add(key);
                found.push(name.trim());
            }
        };
        const entitiesById = IndexByUUID(this.Entities);
        for (const qe of query.QueryEntities ?? []) {
            const meta = qe.EntityID ? entitiesById.Get(qe.EntityID) : undefined;
            add(meta?.Name ?? qe.Entity);
        }
        const sql =
            sqlToInspect ??
            (typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? ''));
        for (const name of this.findSystemOnlyEntitiesInRenderedSQL(sql, query.Name)) {
            add(name);
        }
        return found;
    }

    private findPostRunViewProtectedEntitiesInQuery(
        query: MJQueryEntityExtended,
        sqlToInspect?: string,
    ): string[] {
        const found: string[] = [];
        const seen = new Set<string>();
        const addProtected = (entityName: string | null | undefined): void => {
            if (!entityName) return;
            const trimmed = entityName.trim();
            if (!trimmed || !this.isRunQueryRestrictedProtectedEntity(trimmed)) return;
            const key = trimmed.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                found.push(trimmed);
            }
        };

        const entitiesById = IndexByUUID(this.Entities);
        for (const qe of query.QueryEntities ?? []) {
            const meta = qe.EntityID ? entitiesById.Get(qe.EntityID) : undefined;
            addProtected(meta?.Name ?? qe.Entity);
        }

        const sql =
            sqlToInspect ??
            (typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? ''));
        if (typeof sql === 'string' && sql.trim().length > 0) {
            const sqlLower = sql.toLowerCase();
            const relations = FieldSecuritySQLGate.RelationEntities(sql, this.Entities, this.PlatformKey);
            if (relations !== null) {
                for (const ent of relations) {
                    addProtected(ent.Name);
                }
                // Finding 437: also check alternate base views on the main path (RelationEntities may
                // only index BaseView/BaseTable, not every AlternateBaseView).
                for (const ent of this.Entities) {
                    if (!this.isRunQueryRestrictedProtectedEntity(ent.Name)) {
                        continue;
                    }
                    for (const abv of ent.AlternateBaseViews ?? []) {
                        if (abv.ViewName && GenericDatabaseProvider.sqlMentionsIdentifier(sqlLower, abv.ViewName)) {
                            addProtected(ent.Name);
                            break;
                        }
                    }
                }
            } else {
                // Fail closed when SQL cannot be parsed by the relation extractor (for example
                // unrendered Nunjucks blocks or platform-specific syntax): scan for any restricted
                // protected entity's base view, base table, or alternate base view identifier token.
                for (const ent of this.Entities) {
                    if (!this.isRunQueryRestrictedProtectedEntity(ent.Name)) {
                        continue;
                    }
                    const candidates: string[] = [];
                    if (ent.BaseView) candidates.push(ent.BaseView);
                    if (ent.BaseTable) candidates.push(ent.BaseTable);
                    for (const abv of ent.AlternateBaseViews ?? []) {
                        if (abv.ViewName) candidates.push(abv.ViewName);
                    }
                    for (const rawName of candidates) {
                        if (GenericDatabaseProvider.sqlMentionsIdentifier(sqlLower, rawName)) {
                            addProtected(ent.Name);
                            break;
                        }
                    }
                }
            }
        }

        return found;
    }

    /** True when `query` or `sqlToInspect` reads `MJ: Record Changes` (Finding 428 / 811). */
    private queryTouchesRecordChanges(
        query: MJQueryEntityExtended,
        sqlToInspect?: string,
        requireRegisteredHook: boolean = true,
    ): boolean {
        if (requireRegisteredHook && !this.IsPostRunViewProtectedEntity('MJ: Record Changes')) {
            return false;
        }
        const entitiesById = IndexByUUID(this.Entities);
        for (const qe of query.QueryEntities ?? []) {
            const meta = qe.EntityID ? entitiesById.Get(qe.EntityID) : undefined;
            const name = (meta?.Name ?? qe.Entity ?? '').trim().toLowerCase();
            if (name === GenericDatabaseProvider.RECORD_CHANGES_ENTITY_LOWER) {
                return true;
            }
        }
        const sql =
            sqlToInspect ??
            (typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? ''));
        if (typeof sql !== 'string' || sql.trim().length === 0) {
            return false;
        }
        const relations = FieldSecuritySQLGate.RelationEntities(sql, this.Entities, this.PlatformKey);
        if (relations !== null) {
            if (relations.some((ent) => ent.Name.trim().toLowerCase() === GenericDatabaseProvider.RECORD_CHANGES_ENTITY_LOWER)) {
                return true;
            }
        }
        const rcEntity = this.EntityByName('MJ: Record Changes');
        if (!rcEntity) {
            return false;
        }
        const sqlLower = sql.toLowerCase();
        const candidates: string[] = [];
        if (rcEntity.BaseView) candidates.push(rcEntity.BaseView);
        if (rcEntity.BaseTable) candidates.push(rcEntity.BaseTable);
        for (const abv of rcEntity.AlternateBaseViews ?? []) {
            if (abv.ViewName) candidates.push(abv.ViewName);
        }
        return candidates.some((name) => GenericDatabaseProvider.sqlMentionsIdentifier(sqlLower, name));
    }

    /**
     * Finding 428: when a saved query reads `MJ: Record Changes` for a non-Owner, non-system user,
     * passes its rows through the registered `RecordChangeQueryRowFilter` (`evaluateGraphRecordChangeRows`).
     * Non-graph audit rows pass through untouched; inaccessible graph rows are dropped or redacted;
     * queries whose rows cannot be evaluated and whose SQL references a graph entity are refused.
     */
    private async filterRecordChangeQueryRowsIfNeeded(
        query: MJQueryEntityExtended,
        renderedSQL: string,
        rows: Record<string, unknown>[],
        requestedLabel: string,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[]> {
        const user = this.resolveQueryExecutionUser(contextUser);
        if (!user || WellKnownUserSource.Instance.IsSystemUser(user)) {
            return rows;
        }
        // Decision A50 / Finding 811: check whether the query reads vwRecordChanges unconditionally
        // (even before PostRunView hook registration) so Owner queries NEVER expose blind-review rows.
        if (!this.queryTouchesRecordChanges(query, renderedSQL, false)) {
            return rows;
        }
        const blindEntity = this.EntityByName('MJ: AI Agent Proposal Blind Reviews');
        if (GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
            if (!blindEntity) {
                return rows;
            }
            // Finding 877: strip any projected blind-review rows without refusing unprojected Owner
            // aggregate queries (e.g., user-activity-summary / detect-deletions / COUNT(*)), since
            // MJ: AI Agent Proposal Blind Reviews has TrackRecordChanges=false and never writes change rows.
            return rows.filter((row) => {
                const eid = row['EntityID'] ?? row['entityid'];
                return typeof eid !== 'string' || !UUIDsEqual(eid, blindEntity.ID);
            });
        }
        if (!this.IsPostRunViewProtectedEntity('MJ: Record Changes')) {
            return rows;
        }
        const rowFilter = GetRecordChangeQueryRowFilter();
        if (!rowFilter) {
            // Fail closed: MJ: Record Changes is PostRunView-protected but no query row filter is registered.
            this.logQueryRunRefusal(query, user, { deniedEntities: ['MJ: Record Changes'] });
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        const evaluation = await rowFilter(rows, renderedSQL, user, this);
        if (!evaluation.Allowed) {
            this.logQueryRunRefusal(query, user, { deniedEntities: ['MJ: Record Changes'] });
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        return evaluation.Rows;
    }

    protected ValidateQueryForExecution(query: MJQueryEntityExtended, contextUser?: UserInfo, requestedLabel: string = query.ID): void {
        const user = this.requireQueryExecutionUser(contextUser);
        if (GenericDatabaseProvider.isMagicLinkRestrictedArtifactQuery(query, user)) {
            this.logQueryRunRefusal(query, user, { deniedEntities: ['MJ: Artifacts', 'MJ: Conversations'] });
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        if (!WellKnownUserSource.Instance.IsSystemUser(user)) {
            const rawSql = typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? '');
            if (ClientClauseScreen.ContainsDynamicSQL(rawSql, this.Dialect)) {
                this.logQueryRunRefusal(query, user, {
                    deniedEntities: [],
                    unrecognizedRelationRefusal: 'dynamic SQL execution (EXEC/EXECUTE/sp_executesql/DO) is prohibited in saved queries (Finding 809)',
                });
                throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
            }
            const systemOnlyEntities = this.findSystemOnlyEntitiesInQuery(query);
            if (systemOnlyEntities.length > 0) {
                this.logQueryRunRefusal(query, user, { deniedEntities: systemOnlyEntities });
                throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
            }
        }
        if (!GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
            const protectedEntities = this.findPostRunViewProtectedEntitiesInQuery(query);
            if (protectedEntities.length > 0) {
                this.logQueryRunRefusal(query, user, { deniedEntities: protectedEntities });
                throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
            }
        }
        if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
            const actorUser = user.ImpersonationActorUser;
            const rawSqlForImp = typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? '');
            if (
                !actorUser ||
                actorUser.ImpersonationContext ||
                Boolean(query.ExternalDataSourceID) ||
                /\{\{\s*context\b/i.test(rawSqlForImp)
            ) {
                this.logQueryRunRefusal(query, user, {
                    deniedEntities: [],
                    unrecognizedRelationRefusal:
                        "saved query execution refused under impersonation scopeMode 'targetWithinActor' (missing/nested actor, external data source, or dynamic {{Context.*}} template)",
                });
                throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
            }
        }
        const result = query.UserCanRun(user);
        if (!result.canRun) {
            // This gate, not the rendered-SQL one, is where a role-list denial lands: it
            // short-circuits before any SQL is rendered.
            this.logQueryRunRefusal(query, user, result);
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }

        if (query.Status !== 'Approved') {
            LogStatus(`WARNING: Executing query '${query.Name}' (ID: ${query.ID}) with status '${query.Status}'. Query has not been approved.`);
        }
    }

    /**
     * For a `RequireApproved` run: refuses unless the query, and every query it composes, has a
     * current approval — status Approved and a stored fingerprint equal to the fingerprint of the
     * definition this run executes. The fingerprint is worked out here, from the same
     * `QueryEngine` metadata the run renders, never from a caller's value.
     *
     * D55: when an Approved query has no fingerprint on record, server-side recording is invoked
     * and awaited before comparing so unedited seeded queries execute cleanly while post-edit
     * runs are refused.
     *
     * @throws Error naming the first query whose approval is not current
     */
    protected async ValidateQueryApprovalAsync(query: MJQueryEntityExtended, render: RenderResult, contextUser?: UserInfo): Promise<void> {
        if (RenderPipeline.HasCompositionTokens(query.GetPlatformSQL(this.PlatformKey)) && !render.HasCompositions) {
            throw MarkClientSafeRefusal(new Error(`Query '${query.Name}' (ID: ${query.ID}) composes other queries, which requires a context user so every composed query's approval can be verified.`));
        }
        const engine = QueryEngine.Instance;
        const depsByQueryID = GroupByUUID(engine.Dependencies, d => d.QueryID);
        const queriesByID = IndexByUUID(engine.Queries);
        const composedIDs = new UUIDSet(render.CTEs.map(c => c.QueryID));
        const queue = [query.ID, ...render.CTEs.map(c => c.QueryID)];
        while (queue.length > 0) {
            const currentID = queue.shift()!;
            for (const dep of depsByQueryID.Get(currentID) ?? []) {
                if (dep.DependsOnQueryID && !composedIDs.Has(dep.DependsOnQueryID) && !UUIDsEqual(dep.DependsOnQueryID, query.ID)) {
                    composedIDs.Add(dep.DependsOnQueryID);
                    queue.push(dep.DependsOnQueryID);
                }
            }
        }
        const toVerify: MJQueryEntityExtended[] = [query];
        for (const cte of render.CTEs) {
            const found = queriesByID.Get(cte.QueryID);
            if (!found) {
                throw MarkClientSafeRefusal(new Error(`Query '${cte.QueryName || cte.QueryID}' composed by '${query.Name}' is not a saved query in QueryEngine, so its approval cannot be verified.`));
            }
        }
        for (const depID of composedIDs) {
            const found = queriesByID.Get(depID);
            if (!found) {
                throw MarkClientSafeRefusal(new Error(`Query dependency (ID: ${depID}) composed by '${query.Name}' is not found in QueryEngine, so its approval cannot be verified.`));
            }
            toVerify.push(found);
        }
        const readUser = UserCache.Instance.GetSystemUser() ?? contextUser ?? this.CurrentUser;
        for (const q of toVerify) {
            const state = await GetQueryApprovalStateAsync(q, undefined, {
                Provider: this,
                RecordMissingFingerprint: true,
                ContextUser: readUser,
            }).catch(error => {
                LogError(error);
                throw MarkClientSafeRefusal(new Error(`The approval of query '${q.Name}' (ID: ${q.ID}) cannot be verified.`));
            });
            if (state !== 'Current') {
                const reason = state === 'NotApproved'
                    ? `its status is '${q.Status}'`
                    : 'its definition changed after it was approved (or it was approved before approvals were fingerprinted)';
                throw MarkClientSafeRefusal(new Error(`Query '${q.Name}' (ID: ${q.ID}) is not approved in its current form: ${reason}. The run requires an approved query.`));
            }
        }
    }

    /** The context tokens a query reads, with every query it composes, as the `QueryEngine` holds them. */
    private queryContextTokens(query: MJQueryEntityExtended): ContextToken[] {
        const engine = QueryEngine.Instance;
        return FindQueryContextTokens(
            query.ID,
            id => [engine.Queries.find(q => UUIDsEqual(q.ID, id))?.SQL, ...engine.QuerySQLs.filter(s => UUIDsEqual(s.QueryID, id)).map(s => s.SQL)],
            id => engine.Dependencies.filter(d => UUIDsEqual(d.QueryID, id)).map(d => d.DependsOnQueryID)
        );
    }

    /**
     * SECURITY — authorizes a saved query against the SQL the run will execute (fully composed and
     * rendered), after {@link ValidateQueryForExecution} has passed: the entities that SQL reads,
     * and field-level security on every column it references. A template that injects an
     * identifier, a `{% if %}` branch and a `{{query:"..."}}` composition are all checked as they
     * render. A query carrying `MJ: Query Permissions` rows is authorized by its role list alone.
     *
     * A refusal reads exactly like the message for a query that does not exist
     * ({@link QueryUnavailableMessage}): it never says which field, clause or entity caused it.
     *
     * @param requestedLabel - The identifier the caller supplied ({@link RequestedQueryLabel}); the
     *   refusal echoes it and nothing else. The query's ID when omitted.
     * @returns Whether the run must drop denied columns from its rows: true when a plain `*` or
     *   `alias.*` that reaches only the output reads an entity the user is denied a field on.
     * @throws Error when the user may not run this rendering of the query
     */
    protected ValidateRenderedQueryForExecution(
        query: MJQueryEntityExtended,
        renderedSQL: string,
        contextUser?: UserInfo,
        requestedLabel: string = query.ID,
    ): { NeedsColumnFiltering: boolean } {
        const user = this.requireQueryExecutionUser(contextUser);
        const result = this.checkRenderedQuery(query, renderedSQL, user);
        if (!result.canRun) {
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        return { NeedsColumnFiltering: result.needsColumnFiltering === true };
    }

    /**
     * The message for a saved query that does not exist or that the caller may not run. The two
     * are worded identically, so a refusal does not confirm that the query, or anything it reads,
     * exists.
     *
     * It echoes only the identifier the caller supplied ({@link RequestedQueryLabel}), never one
     * looked up from the resolved query: a refusal of a request by ID that named the query would
     * both differ from that request's not-found message and disclose the query's name.
     *
     * @param label - What the caller asked for, as {@link RequestedQueryLabel} gives it
     */
    public static QueryUnavailableMessage(label: string): string {
        return `Query '${label}' does not exist or you do not have permission to run it.`;
    }

    /**
     * The identifier a request supplied, for {@link QueryUnavailableMessage}: its category path and
     * name (`Sales/Reports/Top Customers`) when it names a query, its ID otherwise.
     */
    public static RequestedQueryLabel(params: Pick<RunQueryParams, 'QueryID' | 'QueryName' | 'CategoryPath'>): string {
        if (params.QueryName) {
            const path = (params.CategoryPath ?? '').split('/').map(s => s.trim()).filter(s => s.length > 0).join('/');
            return path ? `${path}/${params.QueryName}` : params.QueryName;
        }
        return params.QueryID ?? '';
    }

    /** The refusal for a request the caller may not run, echoing `requestedLabel` ({@link QueryUnavailableMessage}). */
    private queryRunRefusalMessage(requestedLabel: string): string {
        return GenericDatabaseProvider.QueryUnavailableMessage(requestedLabel);
    }

    /**
     * The OPERATOR's record of why a run was refused. The refusal returned to the caller is
     * {@link QueryUnavailableMessage}, worded like not-found and naming no field, clause or entity:
     * that is the information-disclosure guard, and it is unchanged. This is the server-side copy.
     *
     * Without it a refusal is unattributable: the query's own role list, SQL the field-security
     * gate could not read, and a field-security violation all end in the same caller message.
     *
     * Previously only the field-security case logged anything, and only at `verboseOnly`, which
     * CI does not enable — so a recurring ~3% integration-tier failure (ten checks across four
     * bundles refusing together) could not be diagnosed from the logs at all. Called from every
     * refusal gate, so no path is silent.
     *
     * The loaded-role count is here because an empty or undefined `UserRoles` denies every
     * permission-bearing query at once — exactly the all-or-nothing signature those runs show.
     * Telling "no roles loaded" apart from "roles loaded but not granted" is the first question
     * to ask and it costs one integer.
     */
    private logQueryRunRefusal(
        query: MJQueryEntityExtended,
        user: UserInfo,
        result: {
            deniedEntities: string[];
            fieldSecurityViolation?: FieldSecurityViolation;
            draftScreenRefusal?: string;
            unrecognizedRelationRefusal?: string;
        },
    ): void {
        const v = result.fieldSecurityViolation;
        const queryRoles = (query.QueryPermissions ?? []).map(p => p.Role).join(', ');
        const reason = result.unrecognizedRelationRefusal
            ? `the protected-entity relation gate (unrecognized relation): ${result.unrecognizedRelationRefusal}`
            : result.draftScreenRefusal
            ? `the draft screen (status '${query.Status}', and the user does not hold Queries: Approve): ${result.draftScreenRefusal}`
            : v
            ? `field-level security (${v.Kind}: ${v.Reference}${v.Entity ? ` on ${v.Entity.Name}` : ''})`
            : result.deniedEntities.length > 0
                ? `unreadable entities (${result.deniedEntities.join(', ')})`
                : `the query's own role list (MJ: Query Permissions: [${queryRoles}])`;
        const userRoles = user.UserRoles
            ? `${user.UserRoles.length} ([${user.UserRoles.map(r => r.Role).join(', ')}])`
            : 'undefined';
        LogStatus(
            `RunQuery: query '${query.Name}' (${query.ID}) refused for user '${user.Email}' by ${reason}. ` +
            `Roles loaded for this user: ${userRoles}.`
        );
    }

    /**
     * The run-time checks of `query` for `user` on this provider's entities and dialect; logs a
     * refusal unless `logRefusal` is false. For a user denied a field anywhere, the statement's
     * projection stars are read first ({@link projectionStarOffsets}), so a plain `*` can run with
     * its denied columns dropped instead of being refused.
     */
    private checkRenderedQuery(query: MJQueryEntityExtended, renderedSQL: string, user: UserInfo, logRefusal = true): QueryRunCheckResult {
        // Decision A50 / Findings 771 & 809: unconditionally refuse dynamic SQL and any reference
        // to server-only blind-review tables for ALL non-system callers (including Owner & role-list queries).
        if (!WellKnownUserSource.Instance.IsSystemUser(user)) {
            if (ClientClauseScreen.ContainsDynamicSQL(renderedSQL, this.Dialect)) {
                const refusal: QueryRunCheckResult = {
                    canRun: false,
                    deniedEntities: [],
                    unrecognizedRelationRefusal: 'dynamic SQL execution (EXEC/EXECUTE/sp_executesql/DO) is prohibited in saved queries (Finding 809)',
                };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
            const systemOnlyEntities = this.findSystemOnlyEntitiesInQuery(query, renderedSQL);
            if (systemOnlyEntities.length > 0) {
                const refusal: QueryRunCheckResult = { canRun: false, deniedEntities: systemOnlyEntities };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
        }
        // Finding 401 (388) & Finding 470: refuse rendered SQL that touches any PostRunView-protected
        // entity OR references any relation unrecognized in entity metadata (including Approved queries,
        // role-list queries, and composed/templated queries) for non-Owner, non-system callers.
        if (!GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
            const protectedEntities = this.findPostRunViewProtectedEntitiesInQuery(query, renderedSQL);
            if (protectedEntities.length > 0) {
                const refusal: QueryRunCheckResult = { canRun: false, deniedEntities: protectedEntities };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
            const unrecognizedRelationRefusal = this.findUnrecognizedRelationError(query, renderedSQL);
            if (unrecognizedRelationRefusal) {
                const refusal: QueryRunCheckResult = { canRun: false, deniedEntities: [], unrecognizedRelationRefusal };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
        }
        const draftScreenRefusal = this.draftScreenRefusal(query, renderedSQL, user);
        const stars = draftScreenRefusal ? undefined : this.projectionStarOffsets(renderedSQL, user);
        const result: QueryRunCheckResult = draftScreenRefusal
            ? { canRun: false, deniedEntities: [], draftScreenRefusal }
            : query.UserCanRunRenderedSQL(user, renderedSQL, this.Entities, this.PlatformKey, stars ? { ProjectionStarOffsets: stars } : undefined);
        if (!result.canRun && logRefusal) {
            this.logQueryRunRefusal(query, user, result);
        }
        return result;
    }

    /**
     * SECURITY — the draft screen. A draft (any status but Approved) is SQL nobody holding
     * `Queries: Approve` has vouched for, so for a user who does not hold that authorization it gets
     * the screen ad-hoc SQL gets ({@link ClientClauseScreen.AssertStatementReadsUnscopedEntityViews}),
     * on the SQL as it will run: one read statement whose every SELECT is accounted for, reading only
     * entity base views that user reads unscoped — no row-level or API-key row filter, no denied
     * field, not confined by RunView's server hooks. Base tables, system catalogs, table functions,
     * and SQL the statement reader cannot fully account for are refused. Raw SQL applies none of the
     * policy RunView applies, so a draft must not read where that policy would narrow the user.
     *
     * Not screened: an Approved query, which runs with its approver's trust; a query with a role list
     * (`MJ: Query Permissions`), which authorizes on its own; and a user who holds `Queries: Approve`
     * (or is an Owner), who could approve the draft and run anything it reads, so screening them
     * would protect nothing, unless their session carries an API-key row filter.
     *
     * @returns why the screen refused the draft, for the operator log; null when it may run
     */
    /**
     * Built-in Approved queries that embed their own caller-scoped authorization in SQL
     * (`Context.UserID`) and are therefore permitted to run without an explicit role list
     * even though they read `PostRunView`-protected entities.
     */
    private static isSelfScopedProtectedQuery(query: MJQueryEntityExtended): boolean {
        return Boolean(
            query.ID &&
            GenericDatabaseProvider.RESTRICTED_MAGIC_LINK_ARTIFACT_QUERY_IDS.has(NormalizeUUID(query.ID))
        );
    }

    private draftScreenRefusal(query: MJQueryEntityExtended, renderedSQL: string, user: UserInfo): string | null {
        // Under targetWithinActor, saved queries CANNOT bypass the operator's RLS/FLS ceiling
        // via Approved status, explicit role lists, or Queries: Approve exemption. Screen every
        // referenced relation against the impersonating actor (fail closed on any scoped/denied/
        // unrecognized/external relation or dynamic {{Context.*}} template).
        if (user.ImpersonationContext?.ScopeMode === 'targetWithinActor') {
            const actorRefusal = this.impersonationActorQueryRefusal(query, renderedSQL, user);
            if (actorRefusal) {
                return actorRefusal;
            }
        }
        if (GenericDatabaseProvider.roleListGrants(query)) return null;

        // PostRunView-protected entities (such as Conversations, Conversation Details, Artifacts,
        // and their children) enforce per-user read authorization in server hooks that raw SQL
        // cannot invoke. Role-less queries reading these entities — whether Pending drafts (even
        // for Queries: Approve / Owner holders) or Approved queries outside the built-in
        // self-scoped set — require an explicit MJ: Query Permissions role list.
        const isAllowedBuiltIn =
            query.Status === 'Approved' && GenericDatabaseProvider.isSelfScopedProtectedQuery(query);
        if (!WellKnownUserSource.Instance.IsSystemUser(user)) {
            const systemOnlyInSql = this.findSystemOnlyEntitiesInRenderedSQL(renderedSQL, query.Name);
            if (systemOnlyInSql.length > 0) {
                const names = systemOnlyInSql.map((n) => `'${n}'`).join(', ');
                return `query '${query.Name}' reads server-only entity ${names} which cannot be queried by non-system callers (Decision A50)`;
            }
        }
        if (!isAllowedBuiltIn && !WellKnownUserSource.Instance.IsSystemUser(user)) {
            let protectedEntities: EntityInfo[];
            try {
                protectedEntities = ClientClauseScreen.FindPostRunViewProtectedEntities(
                    renderedSQL,
                    this.Entities,
                    this.Dialect,
                    `query '${query.Name}'`,
                    query.Status !== 'Approved',
                );
            } catch (e) {
                return e instanceof Error ? e.message : String(e);
            }
            const isOwner = GenericDatabaseProvider.isSystemOrOwnerUser(user);
            const blockedProtected = protectedEntities.filter((e) => {
                const normName = e.Name.trim().toLowerCase();
                if (GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(normName)) {
                    return true;
                }
                if (query.Status !== 'Approved') {
                    return true;
                }
                if (
                    normName === GenericDatabaseProvider.RECORD_CHANGES_ENTITY_LOWER &&
                    GetRecordChangeQueryRowFilter() !== null
                ) {
                    return false;
                }
                if (isOwner && GenericDatabaseProvider.RUN_QUERY_RESTRICTED_POST_RUN_VIEW_ENTITIES.has(normName)) {
                    return false;
                }
                return true;
            });
            if (blockedProtected.length > 0) {
                const names = blockedProtected.map((e) => `'${e.Name}'`).join(', ');
                return `query '${query.Name}' reads PostRunView-protected entity ${names} without an explicit MJ: Query Permissions role list`;
            }
        }

        if (query.Status === 'Approved') return null;
        if (GenericDatabaseProvider.exemptFromDraftScreen(user, this)) return null;
        try {
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                renderedSQL,
                this.Entities,
                this.Dialect,
                user,
                `draft query '${query.Name}'`,
                this.GetProtectedRLSBaseTables(),
            );
            return null;
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }

    /**
     * Whether a user's runs of drafts skip the screen: they hold `Queries: Approve` (or are an
     * Owner), and the session carries no API-key row filter. A key's row filter narrows what the
     * session may read whatever its user could approve, so such a session is screened.
     */
    private impersonationActorQueryRefusal(
        query: MJQueryEntityExtended,
        renderedSQL: string,
        user: UserInfo
    ): string | null {
        const actorUser = user.ImpersonationActorUser;
        if (!actorUser || actorUser.ImpersonationContext) {
            return `query '${query.Name}' refused under 'targetWithinActor': missing or nested impersonating actor context`;
        }
        if (query.ExternalDataSourceID) {
            return `query '${query.Name}' refused under 'targetWithinActor': external data source queries cannot be verified against actor ceiling`;
        }
        const rawSql = typeof query.GetPlatformSQL === 'function' ? query.GetPlatformSQL(this.PlatformKey) : (query.SQL ?? '');
        if (/\{\{\s*context\b/i.test(rawSql) || /\{\{\s*context\b/i.test(renderedSQL)) {
            return `query '${query.Name}' refused under 'targetWithinActor': {{Context.*}} templates cannot be verified against actor ceiling`;
        }
        try {
            ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                renderedSQL,
                this.Entities,
                this.Dialect,
                actorUser,
                `impersonated query '${query.Name}'`,
                this.GetProtectedRLSBaseTables(),
            );
            return null;
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }

    private static exemptFromDraftScreen(user: UserInfo, provider: GenericDatabaseProvider): boolean {
        return !user.APIKeyRowFilters?.length && !user.ImpersonationContext && UserCanApproveQueries(user, provider);
    }

    /** Projection-star offsets per rendered statement and dialect ({@link FindProjectionStars}). */
    private static readonly projectionStarMemo = new StatementMemo<ReadonlySet<number>>(500);

    /**
     * The projection stars of `renderedSQL` ({@link FindProjectionStars}), read only for a user
     * denied a field on some entity and only when the text holds a `*`; undefined otherwise.
     */
    private projectionStarOffsets(renderedSQL: string, user: UserInfo): ReadonlySet<number> | undefined {
        if (!renderedSQL.includes('*') || !FieldSecuritySQLGate.CatalogHasDenialsForUser(this.Entities, user)) {
            return undefined;
        }
        const key = StatementMemo.KeyOf(renderedSQL, this.Dialect.Key);
        return GenericDatabaseProvider.projectionStarMemo.GetOrCompute(key, () => FindProjectionStars(renderedSQL, this.Dialect));
    }

    /**
     * The full authorization of a saved query for one request: {@link MJQueryEntityExtended.UserCanRun}
     * and the run-time checks on the query rendered with `parameters`. A rendering that fails
     * refuses, carrying the rendering's error.
     */
    private authorizeQueryRun(
        query: MJQueryEntityExtended,
        parameters: Record<string, string> | undefined,
        user: UserInfo,
        logRefusal = true,
        serverSet?: Pick<RunQueryParams, 'ServerParameters' | 'TimeZone'>,
    ): { canRun: boolean; deniedEntities: string[]; renderError?: string; needsColumnFiltering?: boolean; renderedSQL?: string } {
        if (GenericDatabaseProvider.isMagicLinkRestrictedArtifactQuery(query, user)) {
            const refusal = { canRun: false, deniedEntities: ['MJ: Artifacts', 'MJ: Conversations'] };
            if (logRefusal) {
                this.logQueryRunRefusal(query, user, refusal);
            }
            return refusal;
        }
        if (!GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
            const protectedEntities = this.findPostRunViewProtectedEntitiesInQuery(query);
            if (protectedEntities.length > 0) {
                const refusal = { canRun: false, deniedEntities: protectedEntities };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
        }
        const base = query.UserCanRun(user);
        if (!base.canRun) {
            if (logRefusal) {
                // The batch/cache-checked path returns rather than throws, so this refusal would
                // otherwise never reach a log at all.
                this.logQueryRunRefusal(query, user, base);
            }
            return base;
        }
        if (GenericDatabaseProvider.roleListGrants(query)) {
            // A role list authorizes on its own, EXCEPT:
            // 1. Server-only entity fields (e.g. MJ: Pages.PasswordHash) — refused for ALL callers
            //    outside a trusted server read scope, including Owners and role-listed queries.
            // 2. PostRunView-protected entities (Finding 401) and unrecognized relations (Finding 470)
            //    for non-System/non-Owner callers.
            // Render SQL for all callers (including Owner/System) so shared RLS posture keying and
            // Record Changes composition checks receive renderedSQL on role-list queries too.
            const rawSQL = query.GetPlatformSQL(this.PlatformKey) ?? '';
            let sqlToCheck = rawSQL;
            if (rawSQL.includes('{{') || rawSQL.includes('{%')) {
                try {
                    sqlToCheck = this.processQueryParameters(query, parameters, user, serverSet, this.Dialect?.Key).finalSQL;
                } catch (e) {
                    return { canRun: false, deniedEntities: [], renderError: ResolvePublicOperationError({ Operation: 'Query', Error: e instanceof Error ? e : undefined }).Message };
                }
            }
            const serverOnlyViolation = FieldSecuritySQLGate.FindServerOnlyFieldViolation(sqlToCheck, {
                User: user,
                Dialect: this.PlatformKey,
                Catalog: this.Entities,
            });
            if (serverOnlyViolation) {
                const refusal = { canRun: false, deniedEntities: [], fieldSecurityViolation: serverOnlyViolation };
                if (logRefusal) {
                    this.logQueryRunRefusal(query, user, refusal);
                }
                return refusal;
            }
            if (!GenericDatabaseProvider.isSystemOrOwnerUser(user)) {
                const protectedEntities = this.findPostRunViewProtectedEntitiesInQuery(query, sqlToCheck);
                if (protectedEntities.length > 0) {
                    const refusal = { canRun: false, deniedEntities: protectedEntities };
                    if (logRefusal) {
                        this.logQueryRunRefusal(query, user, refusal);
                    }
                    return refusal;
                }
                const unrecognizedRelationRefusal = this.findUnrecognizedRelationError(query, sqlToCheck);
                if (unrecognizedRelationRefusal) {
                    const refusal = { canRun: false, deniedEntities: [], unrecognizedRelationRefusal };
                    if (logRefusal) {
                        this.logQueryRunRefusal(query, user, refusal);
                    }
                    return refusal;
                }
            }
            return { ...base, renderedSQL: sqlToCheck };
        }
        let renderedSQL: string;
        try {
            renderedSQL = this.processQueryParameters(query, parameters, user, serverSet, this.Dialect?.Key).finalSQL;
        } catch (e) {
            return { canRun: false, deniedEntities: [], renderError: ResolvePublicOperationError({ Operation: 'Query', Error: e instanceof Error ? e : undefined }).Message };
        }
        return { ...this.checkRenderedQuery(query, renderedSQL, user, logRefusal), renderedSQL };
    }

    /**
     * The query's `CacheValidationSQL` when a cache check may run it: only for an Approved query.
     * That SQL runs as written, with none of the checks the query's own SQL goes through, so a
     * draft's is never run. A draft goes down the `no_validation` route instead, whose fresh rows
     * come from the normal (checked) run.
     */
    private static validationSQLOf(query: MJQueryEntityExtended): string | null {
        return query.Status === 'Approved' && query.CacheValidationSQL ? query.CacheValidationSQL : null;
    }

    /** True when the query carries a role list (`MJ: Query Permissions` rows), which authorizes a run by itself. */
    private static roleListGrants(query: MJQueryEntityExtended): boolean {
        const permissions = query.QueryPermissions;
        return !!permissions && permissions.length > 0;
    }

    /**
     * Resolves a category path string to a query category ID, from `QueryEngine`.
     */
    protected resolveCategoryPath(categoryPath: string): string | null {
        if (!categoryPath) return null;
        const segments = categoryPath.split('/').map(s => s.trim()).filter(s => s.length > 0);
        if (segments.length === 0) return null;

        const categories = QueryEngine.Instance.QueryCategories;
        let currentCategory: MJQueryCategoryEntity | null = null;
        for (const segment of segments) {
            const parentId: string | null = currentCategory !== null ? currentCategory.ID : null;
            currentCategory = categories.find(cat =>
                cat.Name.trim().toLowerCase() === segment.toLowerCase() && UUIDsEqual(cat.ParentID, parentId),
            ) ?? null;
            if (!currentCategory) return null;
        }
        return currentCategory?.ID || null;
    }

    /**
     * Executes cache status checks for multiple queries using their CacheValidationSQL.
     * Default: parallel individual queries. SQL Server overrides for batch execution.
     */
    protected async getBatchedQueryCacheStatus(
        items: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }>,
        contextUser?: UserInfo,
    ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
        const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();
        if (items.length === 0) return results;

        const promises = items.map(async ({ index, query }) => {
            try {
                const rows = await this.ExecuteSQL<Record<string, unknown>>(query.CacheValidationSQL!, undefined, undefined, contextUser);
                results.set(index, this.QueryCacheStatusFromRow(rows?.[0]));
            } catch (e) {
                results.set(index, { success: false, errorMessage: e instanceof Error ? e.message : String(e) });
            }
        });

        await Promise.all(promises);
        return results;
    }

    /**
     * Reads the first row a query's CacheValidationSQL returned into a cache status. No row means
     * an empty result: zero rows, no timestamp.
     *
     * Both spellings of the count are accepted. The shipped `CacheValidationSQL` field description
     * tells authors to return `TotalRows`, while older queries return `RowCount`. Reading only one
     * of them yields `Number(undefined)` = NaN for the other, `NaN !== NaN` makes the slot never
     * validate, and NaN is then written back into the client's cache entry where `??` cannot clear
     * it: a silent, permanent degradation to always-refetch, with no error. Platform providers that
     * batch the validation SQL read their rows through this too.
     */
    protected QueryCacheStatusFromRow(row: Record<string, unknown> | undefined): { success: boolean; maxUpdatedAt?: string; rowCount?: number } {
        if (!row) {
            return { success: true, rowCount: 0, maxUpdatedAt: undefined };
        }
        const maxUpdatedAt = row['MaxUpdatedAt'];
        return {
            success: true,
            rowCount: Number(row['RowCount'] ?? row['TotalRows']),
            maxUpdatedAt: maxUpdatedAt
                ? (maxUpdatedAt instanceof Date ? maxUpdatedAt : new Date(String(maxUpdatedAt))).toISOString()
                : undefined,
        };
    }

    /**
     * Runs a full query and returns results with cache metadata.
     */
    protected async runFullQueryAndReturnForQuery<T = unknown>(
        params: RunQueryParams,
        queryIndex: number,
        status: 'stale' | 'no_validation',
        contextUser?: UserInfo,
        queryId?: string,
        validationStamp?: { maxUpdatedAt?: string; rowCount?: number },
    ): Promise<RunQueryWithCacheCheckResult<T>> {
        const result = await this.InternalRunQuery(params, contextUser);
        if (!result.Success) {
            const failure: RunQueryWithCacheCheckResult<T> = {
                queryIndex,
                queryId: queryId || result.QueryID || '',
                status: 'error',
                errorMessage: result.ErrorMessage,
            };
            return IsClientSafeRefusal(result) ? MarkClientSafeRefusal(failure) : failure;
        }
        // Stamp the response with the VALIDATION SQL's status when available.
        // Extracting maxUpdatedAt from result rows is meaningless for aggregate
        // queries (no __mj_UpdatedAt column → always '') — a slot stamped that way
        // could never validate 'current' against the validation SQL's MAX once
        // underlying rows exist. The validation stamp is exactly the value the next
        // cache check compares against, so slots stamped with it validate correctly
        // by construction.
        const maxUpdatedAt = validationStamp?.maxUpdatedAt ?? this.extractMaxUpdatedAt(result.Results);
        const rowCount = validationStamp?.rowCount ?? result.Results.length;
        return {
            queryIndex,
            queryId: result.QueryID,
            status,
            results: result.Results as T[],
            maxUpdatedAt,
            rowCount,
        };
    }

    /**************************************************************************/
    // InternalRunQuery — Shared Pipeline Implementation
    /**************************************************************************/

    /**
     * Full query execution pipeline: resolve → validate → compose → template → cache check →
     * execute → paginate → audit → cache store. Platform providers inherit this; only
     * `ExecuteSQL()` is platform-specific.
     */
    /**
     * Phase 2 read-time filter predicate — the runtime mirror of CodeGen's persisted `ReadFilterSpec`
     * entry. Duplicated here (not imported) because the provider must not depend on the dev-time
     * CodeGenLib; the JSON shape is the contract (plan §4).
     */
    private static readonly RUNTIME_SAFE_READ_FILTER_OPERATORS: ReadonlySet<string> = new Set<string>([
        '=', '!=', '<>', '<', '>', '<=', '>=', 'IN', 'NOT IN',
    ]);

    /**
     * The stable surrogate row-id column every materialized snapshot table carries (CodeGenLib's
     * `MATERIALIZATION_SURROGATE_COLUMN`). Duplicated here (not imported) for the same reason as the operator
     * set above — the provider must not depend on dev-time CodeGenLib. The wrapper view exposes it (`SELECT *`),
     * so ordering by it gives paged materialized reads a deterministic, refresh-stable order (see
     * {@link buildMaterializedReadQuery}).
     */
    private static readonly MATERIALIZED_SURROGATE_ORDER_COLUMN = '__mj_MaterializedRowID';

    /**
     * PURE, dialect-aware builder for the Phase-2 materialized read query (plan §5). Given the query's
     * output columns, the materialized view (schema + name), the persisted read-filter spec, the caller's
     * parameter values, and the dialect, returns `{ sql, parameters }` whose WHERE injects each spec
     * predicate as `column <op> <placeholder>` with the value **bound** — never interpolating a caller
     * value (SQL-injection-safe by construction).
     *
     * With `columnTypes` (the snapshot's column types, as the server describes them) every value binds as
     * a {@link TypedQueryParameter} of the filtered column's own type, referenced by the dialect's typed
     * placeholder (`DialectBinding.TypedParameter`): a named, declared parameter on SQL Server, so a
     * varchar column is compared with a varchar value and keeps its index seek; `$n::type` on PostgreSQL.
     * Without `columnTypes` (deprecated) values bind untyped: with a `dialect`, as named parameters
     * ({@link NamedQueryParameter}, referenced `@pN` on SQL Server, `$n` on PostgreSQL); with neither a
     * dialect nor column types, as the legacy positional array (SQL Server `?`, PostgreSQL `$n`).
     *
     * Returns null on ANY condition that would make the materialized read UNFAITHFUL to the live query, so
     * the caller falls back to running live (always correct): an operator outside the safe set, a spec
     * parameter the caller did not supply (the live query would apply the param's default), a null value,
     * an empty/non-array value for a list (`IN`/`NOT IN`) predicate, or (typed) a filtered column with no
     * known type or a value its type cannot hold. No IO — fully unit-testable.
     */
    public static buildMaterializedReadQuery(opts: {
        outputColumns: string[];
        schemaName: string;
        viewName: string;
        spec: Array<{ column: string; operator: string; paramName: string; kind: 'scalar' | 'list' }>;
        paramValues: Record<string, unknown> | undefined;
        /** Declared parameter type per paramName (from MJ: Query Parameters). Drives type-faithful binding so a
         *  scalar value matches the live path's typed literal instead of a raw string the DB implicitly coerces. */
        paramTypes?: Record<string, string>;
        /** The dialect the read runs in: identifier quoting and parameter references. */
        dialect?: SQLDialect;
        /** @deprecated Pass {@link dialect}. True for PostgreSQL when no dialect is given. */
        isPostgres?: boolean;
        /** The snapshot's column types, column name → SQL type (`varchar(50)`, `datetime2(7)`). Names match ignoring case. */
        columnTypes?: Record<string, string>;
        /** Optional validated caller sort order; emitted ahead of the surrogate tie-breaker column. */
        orderBy?: ReadonlyArray<RunQueryOrderBy>;
    }): { sql: string; parameters: unknown[] } | null {
        const { outputColumns, schemaName, viewName, spec } = opts;
        if (!outputColumns || outputColumns.length === 0) return null;
        if (!spec || spec.length === 0) return null;
        const dialect = opts.dialect ?? GetDialect(opts.isPostgres ? 'postgresql' : 'sqlserver');
        const binder = GenericDatabaseProvider.materializedBinder(opts, dialect);
        // A typed binding converts the value itself, so it takes native forms (a boolean, a UTC ISO date with
        // its 'Z'); so does an untyped one whose driver binds booleans natively (PostgreSQL). SQL Server's
        // untyped binding takes BIT 1/0 and a zone-less ISO string.
        const nativeForms = binder.Typed || (opts.dialect ? typeof dialect.Binding.BooleanParameterValue(true) === 'boolean' : opts.isPostgres === true);
        const predicates: string[] = [];
        for (const e of spec) {
            const predicate = GenericDatabaseProvider.materializedPredicate(e, opts, dialect, binder, nativeForms);
            if (predicate === null) return null;
            predicates.push(predicate);
        }
        const q = (name: string) => dialect.Writer.QuoteIdentifier(name);
        const cols = outputColumns.map(c => q(c)).join(', ');
        // Deterministic page order. The snapshot's stable surrogate row-id — exposed by the wrapper view and
        // unchanged between refreshes — gives a total, refresh-stable order; it need not appear in the SELECT
        // list to be an ORDER BY target, and buildDataSQL detects this ORDER BY and pages against it instead
        // of the dialect default. When the caller supplied a validated OrderBy, emit it ahead of the surrogate
        // tie-breaker directly on the single-view query (no JOIN ambiguity).
        let orderByClause = q(GenericDatabaseProvider.MATERIALIZED_SURROGATE_ORDER_COLUMN);
        if (opts.orderBy && opts.orderBy.length > 0) {
            const outputColMap = new Map<string, string>();
            for (const col of outputColumns) {
                outputColMap.set(col.toLowerCase(), col);
            }
            const clauses: string[] = [];
            for (const item of opts.orderBy) {
                if (!item || typeof item.Field !== 'string' || (item.Direction !== 'ASC' && item.Direction !== 'DESC')) {
                    return null;
                }
                const matchedCol = outputColMap.get(item.Field.trim().toLowerCase());
                if (!matchedCol) {
                    return null;
                }
                clauses.push(`${q(matchedCol)} ${item.Direction}`);
            }
            clauses.push(q(GenericDatabaseProvider.MATERIALIZED_SURROGATE_ORDER_COLUMN));
            orderByClause = clauses.join(', ');
        }
        const sql = `SELECT ${cols} FROM ${q(schemaName)}.${q(viewName)} WHERE ${predicates.join(' AND ')} ORDER BY ${orderByClause}`;
        return { sql, parameters: binder.Parameters };
    }

    /**
     * The parameter list one materialized read builds, and how a value joins it: typed by the filtered
     * column when the snapshot's column types are known, otherwise untyped (the deprecated form).
     */
    private static materializedBinder(
        opts: { isPostgres?: boolean; dialect?: SQLDialect; columnTypes?: Record<string, string> },
        dialect: SQLDialect,
    ): MaterializedBinder {
        const parameters: unknown[] = [];
        const types = opts.columnTypes
            ? new Map(Object.entries(opts.columnTypes).map(([name, type]): [string, string] => [name.toLowerCase(), type]))
            : null;
        const untypedPlaceholder = (index: number): string => (opts.isPostgres ? `$${index + 1}` : '?');
        return {
            Parameters: parameters,
            Typed: types !== null,
            Bind(column: string, value: unknown): string | null {
                if (types === null && opts.dialect) {
                    return GenericDatabaseProvider.bindNamedParameter(parameters, dialect, value);
                }
                if (types === null) {
                    parameters.push(value);
                    return untypedPlaceholder(parameters.length - 1);
                }
                const sqlType = types.get(column.toLowerCase());
                const bound = sqlType === undefined ? undefined : TypedBindValue(value, sqlType);
                if (sqlType === undefined || bound === undefined) return null;
                const reference = dialect.Binding.TypedParameter(parameters.length, sqlType);
                parameters.push(new TypedQueryParameter(reference.Name, sqlType, bound));
                return reference.Placeholder;
            },
        };
    }

    /**
     * Adds `value` to `parameters` as a {@link NamedQueryParameter} and returns the dialect's placeholder for
     * it (`@p0` bound as `p0` on SQL Server, `$1` on PostgreSQL). Passing the value by name keeps a SQL Server
     * provider from rewriting `?` in the statement text, which the legacy positional array form does
     * everywhere, inside a quoted identifier included. Null (→ live) for a value no parameter can carry.
     */
    private static bindNamedParameter(parameters: unknown[], dialect: SQLDialect, value: unknown): string | null {
        const bound = GenericDatabaseProvider.namedParameterValue(value);
        if (bound === undefined) return null;
        const placeholder = dialect.Binding.ParameterPlaceholder(parameters.length);
        parameters.push(new NamedQueryParameter(placeholder.startsWith('@') ? placeholder.slice(1) : placeholder, bound));
        return placeholder;
    }

    /** `value` as a bind parameter value, or undefined when it is not a scalar a parameter can carry. */
    private static namedParameterValue(value: unknown): TypedQueryParameterValue | undefined {
        if (value === null || value instanceof Date) return value;
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
        return undefined;
    }

    /** One spec element as a bound predicate, or null when it cannot be served faithfully (→ live). */
    private static materializedPredicate(
        e: { column: string; operator: string; paramName: string; kind: 'scalar' | 'list' },
        opts: { paramValues: Record<string, unknown> | undefined; paramTypes?: Record<string, string> },
        dialect: SQLDialect,
        binder: MaterializedBinder,
        nativeForms: boolean,
    ): string | null {
        // Defensive: the spec is parsed from a persisted JSON string, so validate each element's shape
        // before use — a malformed element (missing/non-string column/operator/paramName) returns null
        // (→ caller falls back to live), never throws mid-build (Phase 2 §2: any uncertainty → live).
        if (!e || typeof e.column !== 'string' || typeof e.operator !== 'string' || typeof e.paramName !== 'string') return null;
        if (!GenericDatabaseProvider.RUNTIME_SAFE_READ_FILTER_OPERATORS.has(e.operator)) return null;
        const val = opts.paramValues ? opts.paramValues[e.paramName] : undefined;
        if (val === undefined || val === null) return null; // caller omitted it → live applies the default
        const col = dialect.Writer.QuoteIdentifier(e.column);
        if (e.operator === 'IN' || e.operator === 'NOT IN') {
            if (!Array.isArray(val) || val.length === 0) return null; // empty/non-array IN → live
            const placeholders = val.map(item => binder.Bind(e.column, item));
            return placeholders.some(p => p === null) ? null : `${col} ${e.operator} (${placeholders.join(', ')})`;
        }
        // Bind the value AS ITS DECLARED TYPE. The live path renders params as typed SQL literals via the
        // Nunjucks pipeline; binding the raw string here would instead make the DB implicitly coerce it,
        // which can (a) error on PostgreSQL (text vs numeric/date) and (b) silently match DIFFERENT rows
        // than live on SQL Server for format/whitespace-sensitive values. Coercing to the declared type
        // aligns the two; an unconvertible value fails closed → live (never a wrong-rows materialized read).
        const coerced = GenericDatabaseProvider.coerceMaterializedScalarValue(val, opts.paramTypes?.[e.paramName], nativeForms);
        if (!coerced.ok) return null;
        const placeholder = binder.Bind(e.column, coerced.value);
        return placeholder === null ? null : `${col} ${e.operator} ${placeholder}`;
    }

    /**
     * Coerces a scalar row-filter value to its declared `MJ: Query Parameters`.Type for type-faithful binding
     * (see {@link buildMaterializedReadQuery}). This mirrors the TYPE-CONVERSION SWITCH of the live path's
     * `@memberjunction/queryprocessor` `QueryParameterProcessor.validateParameters` (number/boolean/date/string),
     * so the materialized read binds the same value the live query renders. Keep in sync with that switch. It does
     * NOT replay the subsequent ValidationFilters chain: value-TRANSFORMING filters (trim/upper/lower/etc.) are
     * already excluded from RowFilterBroad materialization at classify time (materializationParamClassifier's
     * `isValuePassthrough`), so they never reach here. Pure VALIDATORS (min/max/email/...) are a documented low
     * residual — they reject invalid input at runtime on the live path only, so an invalid caller value can make
     * live error while the materialized read returns rows (divergence on the error path only; tracked as a
     * follow-up to refuse validator-bearing row-filter params at classify time). Returns `{ok:false}` only where
     * the live TYPE conversion would ALSO reject the value (→ caller falls back to live).
     *   - `number`  → `Number(value)` (JS trims); non-finite → refuse (live pushes a validation error → live).
     *   - `boolean` → live truthiness: ONLY 'true' (case-insensitive) or a real boolean `true` is true; everything
     *                 else is false (live never refuses a boolean). Native forms keep the boolean; otherwise BIT 1/0.
     *   - `date`    → `new Date(value).toISOString()` — the UTC ISO string, exactly what live stores/renders. NOT
     *                 the naive input string: live applies the local→UTC shift, so binding the raw string would
     *                 diverge for any timed value. Invalid date → refuse. Without native forms the ISO 'Z' zone
     *                 suffix is dropped, because SQL Server rejects it for an untyped datetime2/datetime value
     *                 (error 241); the zone-less string is the same UTC wall-clock.
     *   - `string`  → `String(value)` (matches live); `array`-element / unspecified → bound as-is.
     *
     * @param nativeForms - Keep booleans as booleans and the ISO zone suffix (typed bindings, PostgreSQL).
     */
    private static coerceMaterializedScalarValue(value: unknown, type: string | undefined, nativeForms: boolean): { ok: true; value: unknown } | { ok: false } {
        switch (type) {
            case 'number': {
                const n = Number(typeof value === 'string' ? value.trim() : value);
                return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
            }
            case 'boolean': {
                const b = typeof value === 'boolean' ? value : String(value).toLowerCase() === 'true';
                return { ok: true, value: nativeForms ? b : b ? 1 : 0 };
            }
            case 'date': {
                const d = value instanceof Date ? value : new Date(String(value));
                if (Number.isNaN(d.getTime())) return { ok: false };
                const iso = d.toISOString();
                return { ok: true, value: nativeForms ? iso : iso.replace(/Z$/, '') };
            }
            case 'string':
                return { ok: true, value: String(value) };
            default: // 'array' (element-wise, no declared element type) or unknown → bind verbatim
                return { ok: true, value };
        }
    }

    /**
     * The snapshot's column types (lower-cased column name → SQL type) for a materialization, read by
     * describing `SELECT * FROM <schema>.<view>` and kept until the snapshot is refreshed: the key carries
     * the materialization's ID and `LastRefreshedAt`, which every refresh moves. Null when the view cannot
     * be described (→ live).
     */
    private async materializedColumnTypes(
        mat: { ID: string; SchemaName: string; ViewName: string; LastRefreshedAt: Date | string | null },
        contextUser?: UserInfo,
    ): Promise<Record<string, string> | null> {
        const refreshed = mat.LastRefreshedAt instanceof Date ? mat.LastRefreshedAt.toISOString() : String(mat.LastRefreshedAt ?? '');
        const key = StatementMemo.KeyOf(`${NormalizeUUID(mat.ID)}|${refreshed}|${mat.SchemaName}.${mat.ViewName}`, this.Dialect.Key);
        const kept = GenericDatabaseProvider.materializedColumnTypeMemo.Get(key);
        if (kept) return kept;
        const writer = this.Dialect.Writer;
        const described = await this.DescribeStatement(`SELECT * FROM ${writer.QuoteIdentifier(mat.SchemaName)}.${writer.QuoteIdentifier(mat.ViewName)}`, contextUser);
        if (!described.Success) {
            LogStatusEx({ message: `Materialized read: the column types of ${mat.SchemaName}.${mat.ViewName} could not be read (${described.Diagnostics.join('; ')}) — serving live.`, verboseOnly: true });
            return null;
        }
        const types: Record<string, string> = {};
        for (const c of described.Columns) types[c.Name.toLowerCase()] = c.SQLFullType;
        GenericDatabaseProvider.materializedColumnTypeMemo.Set(key, types);
        return types;
    }

    /** Snapshot column types per materialization and refresh ({@link materializedColumnTypes}). */
    private static readonly materializedColumnTypeMemo = new StatementMemo<Record<string, string>>(500);

    /** Top-level ORDER BY answers per (SQL, dialect) ({@link queryHasTopLevelOrderBy}). */
    private static readonly topLevelOrderByMemo = new StatementMemo<boolean>(1000);

    /**
     * True if `sql`'s top-level query carries an ORDER BY. Used to refuse a materialized RowFilterBroad read:
     * {@link buildMaterializedReadQuery} orders by the snapshot's row id and the snapshot is built with the
     * source's top-level ORDER BY stripped, so an ordered query must be served LIVE (where its ordering — and
     * therefore its pagination under StartRow/MaxRows — is preserved) rather than from the snapshot. Read with
     * `SqlDocument.TopLevelOrderBy()`; SQL that is not read completely, or that is not one query, returns `true`
     * (refuse-to-live: treat unknown as ordered rather than risk serving mis-ordered pages). Memoized per
     * (SQL, dialect) in a bounded memo.
     *
     * @internal Materialized-read ordering-fidelity gate — NOT part of this package's supported public API;
     * `static` only so it can be unit-tested. Do not call from outside `@memberjunction/generic-database-provider`.
     */
    public static queryHasTopLevelOrderBy(sql: string, platformKey: string | undefined): boolean {
        if (!sql || sql.trim().length === 0) return false;
        const dialect = GetDialect(platformKey ?? 'sqlserver');
        return GenericDatabaseProvider.topLevelOrderByMemo.GetOrCompute(StatementMemo.KeyOf(sql, dialect.Key), () => {
            const doc = SqlDocument.Parse(sql, dialect);
            if (doc.TopLevelQuery() === null || doc.HasStackedStatements().Value) return true;
            const orderBy = doc.TopLevelOrderBy();
            return !orderBy.Complete || orderBy.Value !== null;
        });
    }

    /**
     * Phase 2 (plan §5): resolve a materialized read plan for a query IF the caller opted into
     * `DataSource:'Materialized'` AND the query has a fresh, Active `RowFilterBroad` materialization whose
     * persisted spec fully covers the query's parameters. Returns null on ANY uncertainty → the caller runs
     * the live query (serving live is always correct — this is a transparent optimization, never a
     * correctness dependency).
     *
     * @param renderedSQL - The SQL the live path runs for this call (rendered, not paged). The ordering
     *   check reads it; without it the check reads the platform SQL, where template syntax makes any
     *   template query read as ordered (→ live).
     */
    protected async tryBuildMaterializedQueryPlan(
        query: MJQueryEntityExtended,
        params: RunQueryParams,
        contextUser?: UserInfo,
        contextValues?: Record<string, string>,
        renderedSQL?: string,
        validatedOrderBy?: ReadonlyArray<RunQueryOrderBy>,
    ): Promise<{ sql: string; parameters: unknown[] } | null> {
        if (!IsMaterializedDataSource(params.DataSource)) return null; // not opted in → live
        // A snapshot is shared by every caller and was built without this caller's Context (user, date), so a
        // run whose template read Context is served live: its rows depend on who runs it and when.
        if (contextValues && Object.keys(contextValues).length > 0) return null;
        if (query.ExternalDataSourceID) return null;                   // external source → materialized table is local; live
        // The query<->materialization link lives in the MaterializedResultQuery join table — there is no
        // Query.MaterializedResultID column (that direct FK, paired with MaterializedResult.SourceQueryID,
        // formed a circular dependency). Resolve this query's materialization via the join; absent → live.
        // query.ID is our own metadata UUID (never caller input), so it is safe to interpolate.
        const linkRv = new RunView(this);
        const linkRes = await linkRv.RunView<{ MaterializedResultID: string }>(
            {
                EntityName: 'MJ: Materialized Result Queries',
                ExtraFilter: `QueryID='${query.ID}'`,
                Fields: ['MaterializedResultID'],
                ResultType: 'simple',
                MaxRows: 1,
                SkipTotalRowCount: true,
            },
            contextUser,
        );
        // Same failure-vs-absence distinction as the base-view path: a permission/query failure here would
        // otherwise be indistinguishable from "this query is not materialized", silently pinning the caller to
        // live data forever. Still fall back to live (correct either way) — just not silently.
        if (this.MaterializationLookupFailed(linkRes, `query "${query.Name}" (materialization join lookup)`)) return null;
        if (!linkRes.Results || linkRes.Results.length === 0) return null; // query not materialized → live
        const matId = linkRes.Results[0].MaterializedResultID;
        if (!matId) return null;                                       // query not materialized → live
        // Ordering fidelity: buildMaterializedReadQuery emits no ORDER BY, and the snapshot was built with the
        // source's top-level ORDER BY stripped (it has no inherent order). A query that carries a top-level ORDER
        // BY would therefore page differently from the live query. Refuse → live (which preserves the ordering)
        // rather than serve a divergent page order — consistent with this method's "any uncertainty → live".
        // Check the SQL the live path executes: the rendered statement when the caller has it (a template decides
        // its ORDER BY only when it renders, and the structural reader does not read template syntax, so the
        // template text of every template query would read as ordered), otherwise the PLATFORM-resolved SQL — not
        // the base query.SQL: a per-platform QuerySQL variant (e.g. a PostgreSQL variant) may add a top-level
        // ORDER BY the base SQL lacks, and parsing the base SQL would miss it and serve mis-ordered snapshot pages.
        const orderingSQL = renderedSQL ?? query.GetPlatformSQL(this.PlatformKey) ?? '';
        if (GenericDatabaseProvider.queryHasTopLevelOrderBy(orderingSQL, this.PlatformKey)) return null;

        // Load the materialization metadata. matId is our own UUID (from committed metadata), so it is safe
        // to interpolate into ExtraFilter — it never carries caller input.
        const rv = new RunView(this);
        // BypassCache is REQUIRED here (H6): this read gates whether we route to the materialized table, and the
        // decisive column is Status. A refresher/CodeGen run can flip Status to 'DriftHold' or 'Disabled' out of
        // band, but a cached 'Active' row would let this plan keep serving the held/disabled snapshot — the exact
        // stale-serve the DriftHold mechanism exists to prevent. Reading straight from the DB guarantees we see
        // the current terminal status. This is a single-row point lookup, so the bypass cost is negligible.
        const res = await rv.RunView<{ Status: string; ParamMode: string; ReadFilterSpec: string | null; SchemaName: string; ViewName: string; LastRefreshedAt: Date | string | null }>(
            {
                EntityName: 'MJ: Materialized Results',
                ExtraFilter: `ID='${matId}'`,
                Fields: ['Status', 'ParamMode', 'ReadFilterSpec', 'SchemaName', 'ViewName', 'LastRefreshedAt'],
                ResultType: 'simple',
                MaxRows: 1,
                SkipTotalRowCount: true,
                BypassCache: true,
            },
            contextUser,
        );
        if (this.MaterializationLookupFailed(res, `query "${query.Name}" (materialization metadata)`)) return null;
        if (!res.Results || res.Results.length === 0) return null;
        const mat = res.Results[0];
        if (mat.Status !== 'Active') return null;                 // Building / DriftHold / stale → live
        if (mat.ParamMode !== 'RowFilterBroad') return null;      // None / PerValueCache → live (this path only serves Bucket 1)
        if (!mat.ReadFilterSpec) return null;

        let spec: Array<{ column: string; operator: string; paramName: string; kind: 'scalar' | 'list' }>;
        try {
            spec = JSON.parse(mat.ReadFilterSpec);
        } catch {
            return null; // malformed spec → live
        }
        if (!Array.isArray(spec) || spec.length === 0) return null;

        // Coverage invariant (BOTH directions): a RowFilterBroad query's parameters are ALL row-filters (a mix
        // refuses at classify time), so the query's parameter set and the persisted spec's parameter set MUST be
        // identical. A query param missing from the spec → we would UNDER-filter; a spec param the query no longer
        // has (stale metadata after an out-of-band edit — the same window H6 guards against) → we would OVER-filter
        // vs. live, silently returning fewer rows. Either mismatch means the spec is inconsistent → refuse to live.
        const specNames = new Set(spec.map((s) => s.paramName));
        const queryParamNames = (query.QueryParameters ?? []).map((p) => p.Name);
        const queryParamNameSet = new Set(queryParamNames);
        if (queryParamNames.some((n) => !specNames.has(n))) return null;        // query param not in spec → under-filter
        if (spec.some((s) => !queryParamNameSet.has(s.paramName))) return null;  // spec param not in query → over-filter

        const outputColumns = (query.QueryFields ?? []).map((f) => f.Name).filter((n): n is string => !!n);
        if (outputColumns.length === 0) return null;

        // Declared parameter types (name → Type) so the row-filter values bind type-faithfully (see
        // buildMaterializedReadQuery / coerceMaterializedScalarValue), matching the live path's typed literals.
        const paramTypes: Record<string, string> = {};
        for (const p of query.QueryParameters ?? []) paramTypes[p.Name] = p.Type;

        // Each value binds with the type of the snapshot column it is compared with (read once per refresh;
        // the status read above stays uncached). Unknown types → live.
        const columnTypes = await this.materializedColumnTypes({ ID: matId, SchemaName: mat.SchemaName, ViewName: mat.ViewName, LastRefreshedAt: mat.LastRefreshedAt ?? null }, contextUser);
        if (!columnTypes) return null;

        return GenericDatabaseProvider.buildMaterializedReadQuery({
            outputColumns,
            schemaName: mat.SchemaName,
            viewName: mat.ViewName,
            spec,
            // Server-set parameters take their values from ServerParameters (a caller value for one was
            // already refused when the template rendered), so the row filter sees both.
            paramValues: params.ServerParameters ? { ...params.Parameters, ...params.ServerParameters } : params.Parameters,
            paramTypes,
            dialect: this.Dialect,
            columnTypes,
            orderBy: validatedOrderBy,
        });
    }

    private static renderReadQuery(...args: Parameters<typeof RenderPipeline.Run>): RenderResult {
        try {
            return RenderPipeline.Run(...args);
        } catch (error) {
            if (error instanceof Error && !IsClientSafeRefusal(error)) {
                if (/^(?:Referenced query not found: "[^"\n]+"|Parameter validation failed: |Unknown parameter: '[^'\n]+'|Required parameter '[^'\n]+' is missing)/.test(error.message)) {
                    throw MarkClientSafeRefusal(error);
                }
                const boolIdx = error.message.indexOf('Invalid boolean: ');
                if (boolIdx >= 0) {
                    const marker = '(expected true, false, 1 or 0)';
                    const markerIdx = error.message.indexOf(marker, boolIdx);
                    const lineEnd = error.message.indexOf('\n', boolIdx);
                    if (markerIdx > boolIdx && (lineEnd < 0 || markerIdx < lineEnd)) {
                        throw MarkClientSafeRefusal(new Error(error.message.slice(boolIdx, markerIdx + marker.length)));
                    }
                }
            }
            throw error;
        }
    }

    protected async InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        // Ad-hoc SQL is always bounded for non-system callers (unless inside an explicit unbounded server read scope).
        const limits = params.SQL ? GetEnforcedReadLimits() : GetOrCreateReadLimits();
        try {
            const isSaved = !params.SQL;
            const max = limits.QueryRows(params.MaxRows, contextUser, isSaved);
            const result = await this.executeReadQuery(params, contextUser, limits);
            // Public single, batch and cache-check paths charge the final payload exactly once.
            if (result.Success) limits.AssertRows(result.Results.length, max, isSaved ? 'view_rows' : 'query_rows');
            return result;
        } catch (error) {
            if (!(error instanceof ReadLimitError)) LogError(error);
            return ReadLimits.QueryFailure(params, error instanceof Error ? error : undefined);
        }
    }

    private async executeReadQuery(params: RunQueryParams, contextUser: UserInfo | undefined, limits: ReadLimits): Promise<RunQueryResult> {
        const effectiveContextUser = this.resolveQueryExecutionUser(contextUser);
        // Route ad-hoc SQL queries to dedicated handler
        if (params.SQL) {
            if (params.RequireApproved) {
                return {
                    Success: false,
                    QueryID: '',
                    QueryName: 'Ad-Hoc Query',
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: 'Ad-hoc SQL has no approved query definition and cannot run when RequireApproved is set.',
                };
            }
            return this.ExecuteAdhocQuery(params, effectiveContextUser, limits);
        }

        let finalSQL: string | undefined;
        try {
            // Find and validate query
            const query = this.findAndValidateQuery(params, effectiveContextUser);
            const requestedLabel = GenericDatabaseProvider.RequestedQueryLabel(params);

            // Process parameters (composition + Nunjucks templates). A query on an external data source
            // renders its values with that source's dialect, so its literals read as the remote database reads them.
            const dialectKey = query.ExternalDataSourceID ? await this.externalQueryDialectKey(query, effectiveContextUser) : undefined;
            const resolved = this.processQueryParameters(query, params.Parameters, effectiveContextUser, params, dialectKey);
            finalSQL = resolved.finalSQL;
            const appliedParameters = resolved.appliedParameters;

            // Opt-in: the approval must be current for the definition about to run
            if (params.RequireApproved) {
                await this.ValidateQueryApprovalAsync(query, resolved.renderResult, effectiveContextUser);
            }
            // Authorize what will actually run, before any cache, materialized or external read.
            const authorization = this.ValidateRenderedQueryForExecution(query, finalSQL, effectiveContextUser, requestedLabel);
            // A projection star over an entity the user is denied a field on: the run drops the denied
            // columns, chosen by the database's description of the statement. An external source's
            // statement cannot be described here, so such a run is refused.
            if (authorization.NeedsColumnFiltering && query.ExternalDataSourceID) {
                throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
            }
            const columnFilter = authorization.NeedsColumnFiltering ? await this.queryColumnFilter(query, finalSQL, requestedLabel, effectiveContextUser) : null;
            // Validate OrderBy against the statement's described output columns and FLS policy
            // BEFORE cache lookup or materialized redirect so both Live and Materialized paths
            // enforce identical output-column and FLS rules (external data sources validate and
            // sort inside runExternalQueryWithCache because remote SQL cannot be described locally).
            const validatedOrderBy = !query.ExternalDataSourceID
                ? await this.validateAndResolveQueryOrderBy(
                      params.OrderBy,
                      finalSQL,
                      columnFilter,
                      requestedLabel,
                      effectiveContextUser,
                  )
                : undefined;
            const cacheSlot = this.isQueryResultCacheEnabled
                ? this.queryResultCacheSlot(query, finalSQL, authorization.NeedsColumnFiltering, effectiveContextUser, validatedOrderBy)
                : null;
            // Finding 471: whenever a saved query touches MJ: Record Changes for a non-exempt caller,
            // NEVER use SQL-level paging (whose raw COUNT(*) leaks dropped rows on other pages even
            // when 0 rows were dropped on the current page); always filter the full set in memory so
            // TotalRowCount reflects the exact visible row count across all pages.
            const isFilteredRecordChangesQuery = this.isNonExemptRecordChangesQuery(query, finalSQL, effectiveContextUser);

            // ── Phase 2: materialized read redirect (plan §5) ──
            // If the caller opted into DataSource:'Materialized' and this query has a fresh, Active
            // RowFilterBroad materialization, serve from the materialized table with the row-filter params
            // injected as BOUND predicates. On ANY uncertainty tryBuildMaterializedQueryPlan returns null and
            // we fall through to the live execution below — a materialized read can never diverge from live.
            const matPlan = await this.tryBuildMaterializedQueryPlan(
                query,
                params,
                effectiveContextUser,
                resolved.renderResult.ContextValues,
                finalSQL,
                validatedOrderBy,
            );
            if (matPlan) {
                // Use a LOCAL for the materialized SQL — never overwrite `finalSQL` (which stays the
                // live-rendered SQL), so a fallback below runs the live path unchanged.
                try {
                    const materializedSQL = matPlan.sql;
                    // SQL-level paging parity with the live path: when the caller requested a page, wrap the
                    // materialized read with OFFSET/FETCH (SQL Server) / LIMIT-OFFSET (PostgreSQL) plus a parallel
                    // COUNT — via the same QueryPagingEngine the live path uses — so only the requested page is
                    // pulled from the snapshot. Without this the whole (potentially multi-million-row) filtered
                    // snapshot was loaded into Node and sliced in memory, defeating the large-dataset case
                    // materialization targets. The bound row-filter parameters (matPlan.parameters) are preserved
                    // in both the data and count SQL; StartRow/MaxRows are inlined by WrapWithPaging. The materialized
                    // read carries an explicit `ORDER BY <surrogate row-id>` (buildMaterializedReadQuery), so paging
                    // is deterministic and refresh-stable across pages rather than relying on the dialect default
                    // order. No cache layer — materialized reads bypass the query cache by design. When no page is
                    // requested (or when Record Changes row filtering applies), keep the full-load path.
                    const matRequestedPaging = QueryPagingEngine.ShouldPage(params.StartRow, params.MaxRows);
                    const matUseSQLPaging = matRequestedPaging && !isFilteredRecordChangesQuery;
                    let rows: Record<string, unknown>[];
                    let matTotalRowCount: number;
                    let matExecutionTime: number;
                    if (matUseSQLPaging) {
                        const matStartRow = QueryPagingEngine.ResolveStartRow(params.StartRow);
                        const paging = QueryPagingEngine.WrapWithPaging(materializedSQL, matStartRow, params.MaxRows!, this.PlatformKey as DatabasePlatform);
                        const start = Date.now();
                        const [dataResult, countResult] = await Promise.all([
                            this.ExecuteSQL<Record<string, unknown>>(paging.DataSQL, matPlan.parameters, undefined, effectiveContextUser),
                            this.ExecuteSQL<{ TotalRowCount: number }>(paging.CountSQL, matPlan.parameters, undefined, effectiveContextUser),
                        ]);
                        matExecutionTime = Date.now() - start;
                        rows = dataResult ?? [];
                        this.ConvertByteArrayValuesToBase64(rows);
                        rows = this.filterQueryRows(rows, columnFilter);
                        matTotalRowCount = countResult?.[0]?.TotalRowCount != null ? Number(countResult[0].TotalRowCount) : rows.length;
                    } else {
                        const rcMaxRows = isFilteredRecordChangesQuery
                            ? GenericDatabaseProvider.ResolveRecordChangesQueryMaxRows()
                            : null;
                        const ceiling = Math.min(rcMaxRows ?? Infinity, limits.QueryRows(undefined, contextUser, true));
                        // One extra row distinguishes an exact fit from an incomplete result.
                        const matExecSQL = Number.isFinite(ceiling) ? QueryPagingEngine.WrapWithMaxRows(materializedSQL, ceiling + 1, this.PlatformKey as DatabasePlatform) : materializedSQL;
                        const timing = await this.executeQueryWithTiming(matExecSQL, effectiveContextUser, matPlan.parameters);
                        matExecutionTime = timing.executionTime;
                        limits.AssertRows(timing.result.length, limits.QueryRows(undefined, contextUser, true), 'view_rows');
                        if (rcMaxRows != null) {
                            this.enforceRecordChangesRowCeiling(timing.result, rcMaxRows, requestedLabel, query, effectiveContextUser);
                        }
                        const filteredFull = await this.filterRecordChangeQueryRowsIfNeeded(
                            query,
                            finalSQL,
                            this.filterQueryRows(timing.result, columnFilter),
                            requestedLabel,
                            effectiveContextUser,
                        );
                        const paginated = this.applyQueryPagination(filteredFull, params);
                        rows = paginated.paginatedResult;
                        matTotalRowCount = paginated.totalRowCount;
                    }
                    if (params.Enrichment?.EnricherKey) {
                        rows = await this.enrichQueryResults(rows, params, query, effectiveContextUser);
                    }
                    this.auditQueryExecution(query, params, materializedSQL, rows.length, matTotalRowCount, matExecutionTime, effectiveContextUser);
                    return {
                        Success: true,
                        QueryID: query.ID,
                        QueryName: query.Name,
                        Results: rows,
                        RowCount: rows.length,
                        TotalRowCount: matTotalRowCount,
                        PageNumber: matRequestedPaging
                            ? Math.floor(QueryPagingEngine.ResolveStartRow(params.StartRow) / params.MaxRows!) + 1
                            : undefined,
                        PageSize: matRequestedPaging ? params.MaxRows! : undefined,
                        ExecutionTime: matExecutionTime,
                        ErrorMessage: '',
                        AppliedParameters: appliedParameters,
                        RenderedSQL: materializedSQL,
                        CacheHit: false,
                    };
                } catch (matErr) {
                    // A connection error is fatal for the live path too — let the outer handler surface it.
                    if (matErr instanceof ReadLimitError || IsClientSafeRefusal(matErr) || this.isConnectionError(matErr)) throw matErr;
                    // Any other materialized-read failure (e.g. the wrapper view was rebuilt/dropped between the
                    // freshness check and execution, or a column/grant mismatch) FALLS BACK to the live query.
                    // Serving live is always correct, so a materialized-read failure must never fail a request
                    // that would otherwise succeed (Phase 2 §2 safety model). `finalSQL` is still the live SQL.
                    LogError(`Materialized read failed for query '${query.Name}' — falling back to live: ${matErr instanceof Error ? matErr.message : String(matErr)}`);
                }
            }

            // ── External data source dispatch ──
            // Queries bound to an external data source execute their (now fully-rendered)
            // native SQL via the driver, not the MJ DB. No-op for MJ-DB queries.
            //
            // NOTE (RLS asymmetry — intentional): unlike the external RunView/Load paths, which REFUSE
            // to run when an entity has a Row-Level-Security clause (assertExternalReadAllowedUnderRLS,
            // since RLS can't be enforced on the remote system), the Query path does NOT apply that
            // refusal. This matches MJ's general model that a saved Query is trusted, admin-authored
            // raw SQL gated by query-level permissions — not by per-entity RLS. If a source backs an
            // RLS-protected entity, the query author is responsible for scoping the SQL (and the source
            // credential should be least-privilege). Do not assume EDS RLS covers the Query path.
            if (query.ExternalDataSourceID) {
                const externalRouter = this.resolveExternalReadRouterOrThrow(`Query '${query.Name}'`);
                return await this.runExternalQueryWithCache(query, finalSQL, params, externalRouter, effectiveContextUser, resolved.renderResult.ContextValues);
            }

            // Execute query — use SQL-level paging when requested (except Record Changes queries
            // filtered for non-exempt callers, which filter the full result in memory per Finding 471)
            const requestedPaging = QueryPagingEngine.ShouldPage(params.StartRow, params.MaxRows);
            const useSQLPaging = requestedPaging && !isFilteredRecordChangesQuery;
            let paginatedResult: Record<string, unknown>[];
            let totalRowCount: number;
            let executionTime: number;
            let fullResult: Record<string, unknown>[] | undefined;
            let renderedSQLForResult = finalSQL;

            if (useSQLPaging) {
                // The paging wrapper may order by output position (`ORDER BY 1` on PostgreSQL) when no explicit
                // validated OrderBy is supplied; a page ordered by a column the caller is denied would reveal
                // how its values rank, so such a run is refused.
                if (!validatedOrderBy?.length && columnFilter && columnFilter.Columns.length > 0 && columnFilter.Withheld.has(columnFilter.Columns[0].Name)) {
                    throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
                }
                // Check paged cache before executing SQL
                const pagedCacheHit = cacheSlot
                    ? await this.checkPagedQueryCache(query, params, appliedParameters, cacheSlot.PageKey(params))
                    : null;
                if (pagedCacheHit) {
                    const columnFilteredCached = this.filterQueryRows(pagedCacheHit.Results, columnFilter);
                    return {
                        ...pagedCacheHit,
                        Results: columnFilteredCached,
                        RowCount: columnFilteredCached.length,
                    };
                }

                const paging = QueryPagingEngine.WrapWithPaging(
                    finalSQL,
                    QueryPagingEngine.ResolveStartRow(params.StartRow),
                    params.MaxRows!,
                    this.PlatformKey as DatabasePlatform,
                    validatedOrderBy,
                );
                if (validatedOrderBy?.length) {
                    renderedSQLForResult = paging.DataSQL;
                }

                // Execute data + count queries in parallel
                const start = Date.now();
                const [dataResult, countResult] = await Promise.all([
                    this.ExecuteSQL<Record<string, unknown>>(paging.DataSQL, undefined, undefined, effectiveContextUser),
                    this.ExecuteSQL<Record<string, unknown>>(paging.CountSQL, undefined, undefined, effectiveContextUser),
                ]);
                executionTime = Date.now() - start;
                if (!dataResult) throw new Error('Error executing paged query SQL');

                this.ConvertByteArrayValuesToBase64(dataResult);
                paginatedResult = this.filterQueryRows(dataResult, columnFilter);
                totalRowCount = countResult?.[0]?.TotalRowCount != null
                    ? Number(countResult[0].TotalRowCount)
                    : paginatedResult.length;
            } else {
                const rcMaxRows = isFilteredRecordChangesQuery
                    ? GenericDatabaseProvider.ResolveRecordChangesQueryMaxRows()
                    : null;
                // Check full-result cache before executing
                const cachedResult = cacheSlot
                    ? await this.checkQueryCache(query, params, appliedParameters, cacheSlot.Key)
                    : null;
                if (cachedResult) {
                    limits.AssertRows(cachedResult.Results.length, limits.QueryRows(undefined, contextUser, true), 'view_rows');
                    if (rcMaxRows != null) {
                        this.enforceRecordChangesRowCeiling(cachedResult.Results, rcMaxRows, requestedLabel, query, effectiveContextUser);
                    }
                    const filteredCached = await this.filterRecordChangeQueryRowsIfNeeded(
                        query,
                        finalSQL,
                        this.filterQueryRows(cachedResult.Results, columnFilter),
                        requestedLabel,
                        effectiveContextUser,
                    );
                    const paginatedCached = this.applyQueryPagination(filteredCached, params);
                    return {
                        ...cachedResult,
                        Results: paginatedCached.paginatedResult,
                        RowCount: paginatedCached.paginatedResult.length,
                        TotalRowCount: paginatedCached.totalRowCount,
                        PageNumber: requestedPaging
                            ? Math.floor(QueryPagingEngine.ResolveStartRow(params.StartRow) / params.MaxRows!) + 1
                            : undefined,
                        PageSize: requestedPaging ? params.MaxRows! : undefined,
                    };
                }

                // Execute full query and filter the full result before in-memory pagination
                // so TotalRowCount reflects the exact visible row count across the entire result (Findings 443 & 471).
                // Finding 506 / D38: bound non-exempt MJ: Record Changes full-memory loads by fetching limit + 1
                // rows and refusing (never truncating) when the result exceeds the configured ceiling.
                const sortedSQL = validatedOrderBy?.length
                    ? QueryPagingEngine.WrapWithOrderBy(finalSQL, validatedOrderBy, this.PlatformKey as DatabasePlatform)
                    : finalSQL;
                if (validatedOrderBy?.length) {
                    renderedSQLForResult = sortedSQL;
                }
                const ceiling = Math.min(rcMaxRows ?? Infinity, limits.QueryRows(undefined, contextUser, true));
                // One extra row distinguishes an exact fit from an incomplete result.
                const fullExecSQL = Number.isFinite(ceiling)
                    ? QueryPagingEngine.WrapWithMaxRows(sortedSQL, ceiling + 1, this.PlatformKey as DatabasePlatform)
                    : sortedSQL;
                const timing = await this.executeQueryWithTiming(fullExecSQL, effectiveContextUser);
                executionTime = timing.executionTime;
                fullResult = timing.result;
                limits.AssertRows(fullResult.length, limits.QueryRows(undefined, contextUser, true), 'view_rows');
                if (rcMaxRows != null) {
                    this.enforceRecordChangesRowCeiling(fullResult, rcMaxRows, requestedLabel, query, effectiveContextUser);
                }

                const rowFilteredFull = await this.filterRecordChangeQueryRowsIfNeeded(
                    query,
                    finalSQL,
                    this.filterQueryRows(fullResult, columnFilter),
                    requestedLabel,
                    effectiveContextUser,
                );
                const paginated = this.applyQueryPagination(rowFilteredFull, params);
                paginatedResult = paginated.paginatedResult;
                totalRowCount = paginated.totalRowCount;

                // Cache full (unpaginated) results if enabled (fire-and-forget)
                if (cacheSlot) {
                    void this.cacheQueryResults(query, params.Parameters || {}, fullResult, cacheSlot.Key);
                }
            }

            // Optional, additive post-query enrichment (e.g. append an ML prediction
            // column). Awaited so the appended columns are present in the response.
            // Fully decoupled + resilient: resolves the enricher via the ClassFactory
            // (no-op when none is registered — i.e. the providing package isn't loaded),
            // and on ANY failure logs and leaves the rows untouched so a scoring problem
            // never breaks the query. Runs after paging so only the returned page is scored.
            if (params.Enrichment?.EnricherKey) {
                paginatedResult = await this.enrichQueryResults(paginatedResult, params, query, effectiveContextUser);
            }

            // Handle audit logging (fire-and-forget)
            this.auditQueryExecution(query, params, renderedSQLForResult, paginatedResult.length, totalRowCount, executionTime, effectiveContextUser);

            return {
                Success: true,
                QueryID: query.ID,
                QueryName: query.Name,
                Results: paginatedResult,
                RowCount: paginatedResult.length,
                TotalRowCount: totalRowCount,
                PageNumber: requestedPaging
                    ? Math.floor(QueryPagingEngine.ResolveStartRow(params.StartRow) / params.MaxRows!) + 1
                    : undefined,
                PageSize: requestedPaging ? params.MaxRows! : undefined,
                ExecutionTime: executionTime,
                ErrorMessage: '',
                AppliedParameters: appliedParameters,
                RenderedSQL: renderedSQLForResult,
                CacheHit: false
            };
        } catch (e) {
            LogError(e);
            return ReadLimits.QueryFailure(params, e instanceof Error ? e : undefined);
        }
    }

    /** Descriptions of rendered statements, shared by every caller; schema-dependent, so they expire. */
    private static readonly describedStatementMemo = new StatementMemo<readonly DescribedColumn[]>(500, 10 * 60 * 1000);

    /**
     * Describes the result set of `sql` without returning its rows: each output column's name,
     * position, exact type, nullability and, for a pass-through column, the table or view column it
     * comes from. The statement is never run for its rows (SQL Server compiles it only; PostgreSQL
     * runs it under `LIMIT 0` in a transaction that is rolled back).
     *
     * This base implementation describes nothing: it reports a failure. Providers for a database
     * that can describe a statement override it.
     *
     * @param sql - The rendered statement, in this provider's dialect.
     * @param _contextUser - The user the description is for.
     */
    public async DescribeStatement(sql: string, _contextUser?: UserInfo): Promise<DescribeStatementResult> {
        return DescribeStatementFailure(`${this.constructor.name} cannot describe a statement.`);
    }

    /**
     * Shared cached wrapper around {@link DescribeStatement} backed by {@link describedStatementMemo}.
     * Used by both FLS column filtering and `OrderBy` output-column validation so a query that needs
     * both describes the rendered statement at most once.
     */
    private async describeRenderedStatement(
        renderedSQL: string,
        user?: UserInfo,
    ): Promise<
        | { Success: true; Key: string; Columns: readonly DescribedColumn[] }
        | { Success: false; Key: string; Diagnostics: readonly string[] }
    > {
        const key = StatementMemo.KeyOf(renderedSQL, this.Dialect.Key);
        const cached = GenericDatabaseProvider.describedStatementMemo.Get(key);
        if (cached) {
            return { Success: true, Key: key, Columns: cached };
        }
        const described = await this.DescribeStatement(renderedSQL, user);
        if (!described.Success) {
            return { Success: false, Key: key, Diagnostics: described.Diagnostics };
        }
        GenericDatabaseProvider.describedStatementMemo.Set(key, described.Columns);
        return { Success: true, Key: key, Columns: described.Columns };
    }

    /**
     * Validates structural shape of caller-supplied `OrderBy` entries before any DB call or cache lookup.
     */
    private static assertOrderByShape(orderBy: ReadonlyArray<RunQueryOrderBy>): RunQueryOrderBy[] {
        if (!Array.isArray(orderBy)) {
            throw MarkClientSafeRefusal(new Error('OrderBy must be an array of { Field, Direction } entries.'));
        }
        return orderBy.map(item => {
            const field = typeof item?.Field === 'string' ? item.Field.trim() : '';
            if (!field) {
                throw MarkClientSafeRefusal(new Error('OrderBy entry must specify a non-empty Field name.'));
            }
            if (item.Direction !== 'ASC' && item.Direction !== 'DESC') {
                throw MarkClientSafeRefusal(new Error(
                    `OrderBy Direction for '${field}' must be 'ASC' or 'DESC', received '${String(item.Direction)}'.`,
                ));
            }
            return { Field: field, Direction: item.Direction };
        });
    }

    /**
     * SECURITY — validates every requested `OrderBy` field against the query's described output
     * columns and field-level security withholdings, returning canonical output column names (matching
     * the target database's exact casing, critical for PostgreSQL `AutoQuoteIdentifiers`).
     *
     * Uniform refusal: missing columns and FLS-withheld columns produce the EXACT same error message
     * (never listing valid columns and never distinguishing "denied" vs "missing") to prevent an
     * existence or ranking side-channel oracle on withheld columns.
     */
    private async validateAndResolveQueryOrderBy(
        orderBy: ReadonlyArray<RunQueryOrderBy> | undefined,
        renderedSQL: string,
        columnFilter: QueryColumnFilter | null,
        requestedLabel: string,
        contextUser?: UserInfo,
    ): Promise<RunQueryOrderBy[] | undefined> {
        if (!orderBy || orderBy.length === 0) {
            return undefined;
        }
        const normalized = GenericDatabaseProvider.assertOrderByShape(orderBy);
        try {
            QueryPagingEngine.AssertOrderBySupported(renderedSQL, this.PlatformKey as DatabasePlatform);
        } catch (err) {
            throw err instanceof Error ? MarkClientSafeRefusal(err) : err;
        }

        let columns: readonly DescribedColumn[];
        if (columnFilter) {
            columns = columnFilter.Columns;
        } else {
            const described = await this.describeRenderedStatement(renderedSQL, contextUser);
            if (!described.Success) {
                LogStatusEx({
                    message: `RunQuery: OrderBy refused on '${requestedLabel}' because statement columns could not be described (${described.Diagnostics.join('; ')}).`,
                    verboseOnly: true,
                });
                throw MarkClientSafeRefusal(new Error(
                    `OrderBy cannot be applied to '${requestedLabel}' because its output columns could not be described.`,
                ));
            }
            columns = described.Columns;
        }

        // Derived-table hygiene (SQL Server Msg 8155 unnamed column / Msg 8156 duplicate column name).
        // Never name specific columns in this error so FLS-withheld column names cannot leak.
        const seenLower = new Set<string>();
        for (const col of columns) {
            const trimmedName = (col.Name ?? '').trim();
            if (!trimmedName) {
                throw MarkClientSafeRefusal(new Error(
                    'OrderBy cannot be applied because the query contains an unnamed output column. Alias all selected expressions to support OrderBy.',
                ));
            }
            const lower = trimmedName.toLowerCase();
            if (seenLower.has(lower)) {
                throw MarkClientSafeRefusal(new Error(
                    'OrderBy cannot be applied because the query returns duplicate output column names. Alias duplicate columns uniquely to support OrderBy.',
                ));
            }
            seenLower.add(lower);
        }

        const withheld = columnFilter?.Withheld ?? new Set<string>();
        const withheldLower = new Set<string>(Array.from(withheld, name => name.toLowerCase()));
        const visibleByExact = new Map<string, string>();
        const visibleByLower = new Map<string, string>();
        for (const col of columns) {
            if (withheld.has(col.Name)) {
                continue;
            }
            visibleByExact.set(col.Name, col.Name);
            visibleByLower.set(col.Name.toLowerCase(), col.Name);
        }

        const resolved: RunQueryOrderBy[] = [];
        const seenResolvedLower = new Set<string>();
        for (const item of normalized) {
            const matched = visibleByExact.get(item.Field) ?? visibleByLower.get(item.Field.toLowerCase());
            if (!matched) {
                if (withheldLower.has(item.Field.toLowerCase())) {
                    LogStatusEx({
                        message: `RunQuery: OrderBy field '${item.Field}' on '${requestedLabel}' denied by field-level security.`,
                        verboseOnly: true,
                    });
                }
                // Intentionally identical error for missing and FLS-withheld columns (zero oracle).
                throw MarkClientSafeRefusal(new Error(`OrderBy field '${item.Field}' is not a valid output column for this query.`));
            }
            // SQL Server rejects duplicate columns in the same ORDER BY list ("specified more than once");
            // keep the first resolved entry after validating every requested field.
            const key = matched.toLowerCase();
            if (!seenResolvedLower.has(key)) {
                seenResolvedLower.add(key);
                resolved.push({ Field: matched, Direction: item.Direction });
            }
        }
        return resolved;
    }

    /**
     * SECURITY — the output columns of `renderedSQL` that `user` must not receive
     * ({@link WithheldColumnNames}), from the statement's description, kept per statement and dialect.
     *
     * @throws Error with the refusal message when the statement cannot be described: without the
     *   description no column can be shown to be safe, so the run is refused.
     */
    private async queryColumnFilter(query: MJQueryEntityExtended, renderedSQL: string, requestedLabel: string, contextUser?: UserInfo): Promise<QueryColumnFilter> {
        const user = this.resolveQueryExecutionUser(contextUser);
        if (!user) {
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        const described = await this.describeRenderedStatement(renderedSQL, user);
        if (!described.Success) {
            LogStatusEx({ message: `RunQuery: query '${query.Name}' refused for user '${user.Email}': its columns could not be described for field-level security (${described.Diagnostics.join('; ')}).`, verboseOnly: true });
            throw MarkClientSafeRefusal(new Error(this.queryRunRefusalMessage(requestedLabel)));
        }
        const read = FieldSecuritySQLGate.RelationEntities(renderedSQL, this.Entities, this.PlatformKey, { IncludeDeclaredRelations: true });
        if (read === null) {
            LogStatusEx({ message: `RunQuery: query '${query.Name}' refused for user '${user.Email}': its relations could not be resolved for field-level security.`, verboseOnly: true });
            throw new Error(this.queryRunRefusalMessage(requestedLabel));
        }
        const readEntities = [...read, ...this.declaredQueryEntities(query)];
        return { Key: described.Key, Columns: described.Columns, Withheld: WithheldColumnNames(described.Columns, this.Entities, readEntities, user) };
    }

    /** The catalog entities `query`'s `QueryEntities` rows name. */
    private declaredQueryEntities(query: MJQueryEntityExtended): EntityInfo[] {
        const byID = IndexByUUID(this.Entities);
        return (query.QueryEntities ?? []).map(qe => byID.Get(qe.EntityID)).filter((e): e is EntityInfo => !!e);
    }

    /**
     * `rows` with the filter's withheld columns dropped, as new row objects. A column the
     * description does not list is dropped too, and the description is forgotten: the statement's
     * shape changed since it was described (a view redefined), so the next run describes it again.
     */
    private filterQueryRows<T extends Record<string, unknown>>(rows: T[], filter: QueryColumnFilter | null): T[] {
        if (!filter || rows.length === 0) return rows;
        const undescribed = UndescribedColumnNames(rows, filter.Columns);
        if (undescribed.size > 0) {
            GenericDatabaseProvider.describedStatementMemo.Delete(filter.Key);
        }
        return WithholdColumns(rows, undescribed.size > 0 ? new Set([...filter.Withheld, ...undescribed]) : filter.Withheld);
    }

    /**
     * Batch query execution — runs all queries in parallel.
     */
    protected async InternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        return Promise.all(params.map(p => this.InternalRunQuery(p, contextUser)));
    }

    /**
     * Executes an ad-hoc SQL query directly, with security validation.
     * SQL must be a SELECT or WITH (CTE) statement — mutations are rejected.
     */
    protected async ExecuteAdhocQuery(params: RunQueryParams, contextUser?: UserInfo, limits?: ReadLimits): Promise<RunQueryResult> {
        try {
            const validator = SQLExpressionValidator.Instance;
            const validation = validator.ValidateFullQuery(params.SQL!, this.PlatformKey);
            const statementCheck = IsReadOnlyQuery(params.SQL!, this.Dialect);
            if (!validation.valid || !statementCheck.IsReadOnly) {
                const reason = !validation.valid
                    ? (validation.error || 'SQL validation failed')
                    : `Ad-hoc SQL must be a single read query: ${statementCheck.Reason}.`;
                return ReadLimits.QueryFailure({ QueryName: 'Ad-Hoc Query' }, MarkClientSafeRefusal(new Error(reason)));
            }

            const effectiveLimits = limits ?? GetEnforcedReadLimits();
            const { rows, totalRowCount, executionTime } = await this.runAdhocSQL(params, contextUser, effectiveLimits);

            return {
                Success: true,
                QueryID: '',
                QueryName: 'Ad-Hoc Query',
                Results: rows,
                RowCount: rows.length,
                TotalRowCount: totalRowCount,
                ExecutionTime: executionTime,
                ErrorMessage: '',
            };
        } catch (e) {
            LogError(e);
            if (IsQuerySafetyError(e)) {
                return ReadLimits.QueryFailure(
                    { QueryName: 'Ad-Hoc Query' },
                    MarkClientSafeRefusal(new Error(`Ad-hoc query execution failed: ${e.message}`)),
                );
            }
            return ReadLimits.QueryFailure({ QueryName: 'Ad-Hoc Query' }, e instanceof Error ? e : undefined);
        }
    }

    /**
     * Runs validated ad-hoc SQL. It is rendered the way caller-supplied SQL always is: composition
     * tokens resolved, comments removed, and a single read query required. With `MaxRows` the
     * database returns that page and a count runs beside it, as for saved queries, so the server
     * sends one page rather than every row; without it every row is returned, offset by `StartRow`
     * when one is given. `TimeoutSeconds` limits every statement the run sends.
     */
    private async runAdhocSQL(
        params: RunQueryParams,
        contextUser?: UserInfo,
        limits: ReadLimits = GetEnforcedReadLimits(),
    ): Promise<{ rows: Record<string, unknown>[]; totalRowCount: number; executionTime: number }> {
        const syntheticAdhocQuery = { ID: 'adhoc', Name: 'Ad-Hoc Query', QueryEntities: [] } as unknown as MJQueryEntityExtended;
        const preRenderTouchesRC =
            !IsSystemUser(contextUser) && this.queryTouchesRecordChanges(syntheticAdhocQuery, params.SQL ?? '');
        const usePaging = !preRenderTouchesRC && QueryPagingEngine.ShouldPage(params.StartRow, params.MaxRows);
        const startRow = QueryPagingEngine.ResolveStartRow(params.StartRow);
        const maxRows = limits.QueryRows(undefined, contextUser);
        const hasOrderBy = (params.OrderBy?.length ?? 0) > 0;
        const rendered = GenericDatabaseProvider.renderReadQuery(params.SQL!, {
            Platform: this.PlatformKey as DatabasePlatform,
            ContextUser: contextUser,
            RequireReadStatement: true,
            ProtectedBaseTables: this.GetProtectedRLSBaseTables(),
            Entities: this.Entities,
            SkipRelationAllowList: contextUser ? IsSystemUser(contextUser) : false,
            ...(usePaging && !hasOrderBy
                ? { Paging: { StartRow: startRow, MaxRows: params.MaxRows! } }
                // One extra row lets the caller distinguish overflow from a complete read.
                : !usePaging && !hasOrderBy && Number.isFinite(maxRows)
                    ? { MaxRows: maxRows + 1 }
                    : {}),
        });
        this.AssertAdhocReadAllowed(rendered.Trace.AfterTemplates, contextUser);
        const validatedOrderBy = hasOrderBy
            ? await this.validateAndResolveQueryOrderBy(
                  params.OrderBy,
                  rendered.Trace.AfterTemplates,
                  null,
                  'Ad-Hoc Query',
                  contextUser,
              )
            : undefined;
        const options = this.adhocSQLOptions(params);
        if (!usePaging) {
            let execSQL = validatedOrderBy?.length
                ? QueryPagingEngine.WrapWithOrderBy(
                      rendered.Trace.AfterTemplates,
                      validatedOrderBy,
                      this.PlatformKey as DatabasePlatform,
                  )
                : rendered.FinalSQL;
            if (validatedOrderBy?.length && Number.isFinite(maxRows)) {
                execSQL = QueryPagingEngine.WrapWithMaxRows(execSQL, maxRows + 1, this.PlatformKey as DatabasePlatform);
            }
            const { result, executionTime } = await this.executeQueryWithTiming(execSQL, contextUser, undefined, options);
            limits.AssertRows(result.length, maxRows, 'query_rows');
            const filteredResult = await this.filterRecordChangeQueryRowsIfNeeded(
                syntheticAdhocQuery,
                rendered.Trace.AfterTemplates,
                result,
                'Ad-Hoc Query',
                contextUser,
            );
            const { paginatedResult, totalRowCount } = this.applyQueryPagination(filteredResult, params);
            return { rows: paginatedResult, totalRowCount, executionTime };
        }
        const paging = validatedOrderBy?.length
            ? QueryPagingEngine.WrapWithPaging(
                  rendered.Trace.AfterTemplates,
                  startRow,
                  params.MaxRows!,
                  this.PlatformKey as DatabasePlatform,
                  validatedOrderBy,
              )
            : rendered.PagingResult;
        const dataSQL = paging ? paging.DataSQL : rendered.FinalSQL;
        const countSQL = paging ? paging.CountSQL : null;
        const start = Date.now();
        const [dataResult, total] = await Promise.all([
            this.ExecuteSQL<Record<string, unknown>>(dataSQL, undefined, options, contextUser),
            this.countAdhocRows(countSQL, options, contextUser),
        ]);
        const rows = await this.filterRecordChangeQueryRowsIfNeeded(
            syntheticAdhocQuery,
            rendered.Trace.AfterTemplates,
            dataResult ?? [],
            'Ad-Hoc Query',
            contextUser,
        );
        return { rows, totalRowCount: total ?? startRow + rows.length, executionTime: Date.now() - start };
    }

    /**
     * SECURITY — what ad-hoc SQL may read, checked in the provider so that every in-process caller
     * (agents, data contexts, actions) is covered, not only the API's resolvers. `sql` is the
     * rendered statement, before the server's own paging wrap. Every table it reads must be an
     * entity base view the caller can read unscoped: CanRead with no row-level filter and no denied
     * field, because raw SQL applies neither ({@link ClientClauseScreen.AssertStatementReadsUnscopedEntityViews}).
     * The system user runs the server's own SQL and is not checked, but only when passed
     * explicitly: no user at all refuses, rather than falling back to the provider's own user,
     * which on a server is the system user.
     *
     * @throws Error when the caller may not run `sql`
     */
    protected AssertAdhocReadAllowed(sql: string, contextUser?: UserInfo): void {
        if (!contextUser) {
            throw MarkClientSafeRefusal(new Error('Invalid ad-hoc SQL: no acting user was passed — refusing'));
        }
        if (IsSystemUser(contextUser)) {
            return;
        }
        ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
            sql,
            this.Entities,
            ClientClauseScreen.DialectFor(this),
            contextUser,
            'ad-hoc SQL',
            this.GetProtectedRLSBaseTables(),
        );
    }

    /**
     * The total row count for a page of ad-hoc SQL, or `null` when it cannot be had. A count that
     * fails does not fail the run: some queries page fine but cannot be counted (duplicate column
     * names are legal in a result but not inside the count's wrap), so the caller reports a lower
     * bound instead.
     */
    private async countAdhocRows(countSQL: string | null, options: ExecuteSQLOptions, contextUser?: UserInfo): Promise<number | null> {
        if (!countSQL) return null;
        try {
            const countResult = await this.ExecuteSQL<{ TotalRowCount: number }>(countSQL, undefined, options, contextUser);
            const total = Number(countResult?.[0]?.TotalRowCount);
            return Number.isFinite(total) && total >= 0 ? Math.floor(total) : null;
        } catch (e) {
            LogError(`Ad-hoc query row count failed; reporting a lower-bound total. ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /** The options every statement of an ad-hoc run uses: caller-SQL protections, plus its timeout. */
    private adhocSQLOptions(params: RunQueryParams): ExecuteSQLOptions {
        const seconds = params.TimeoutSeconds;
        return seconds && seconds > 0 ? { ...CALLER_SQL_OPTIONS, timeoutMs: seconds * 1000 } : CALLER_SQL_OPTIONS;
    }

    /**
     * Finds a query from RunQueryParams and validates user permissions.
     * Uses `resolveQuery()` for lookup and `ValidateQueryForExecution()` for permissions.
     */
    /**
     * A saved query is "external" when it resolves to a Query bound to an external data source.
     * Used by the base RunQuery CacheLocal layer to defer external-query caching to
     * InternalRunQuery's runExternalQueryWithCache. Non-throwing — resolves from cached metadata.
     */
    protected override IsExternalQuery(params: RunQueryParams): boolean {
        if (params.SQL || (!params.QueryID && !params.QueryName)) return false; // ad-hoc SQL is never external-cached here
        return !!this.resolveQuery(params)?.ExternalDataSourceID;
    }

    protected findAndValidateQuery(params: RunQueryParams, contextUser?: UserInfo): MJQueryEntityExtended {
        const query = this.resolveQuery(params);
        if (!query) {
            // Worded exactly as a refusal (QueryUnavailableMessage), so neither confirms the query exists.
            throw MarkClientSafeRefusal(new Error(GenericDatabaseProvider.QueryUnavailableMessage(GenericDatabaseProvider.RequestedQueryLabel(params))));
        }

        this.ValidateQueryForExecution(query, contextUser, GenericDatabaseProvider.RequestedQueryLabel(params));
        return query;
    }

    /**
     * Processes query parameters: resolves `{{query:"..."}}` composition tokens,
     * then applies Nunjucks template substitution for `{{param}}` tokens.
     *
     * Delegates to {@link RenderPipeline.Run} for the composition → template
     * pipeline. Paging is handled separately by the caller (InternalRunQuery).
     *
     * @param dialectKey - The dialect the template's values render for (`sqlString` literals,
     *   booleans); this provider's platform when omitted. An external data source's query passes
     *   the source's dialect.
     */
    protected processQueryParameters(
        query: MJQueryEntityExtended,
        parameters?: Record<string, string>,
        contextUser?: UserInfo,
        serverSet?: Pick<RunQueryParams, 'ServerParameters' | 'TimeZone'>,
        dialectKey?: string,
    ): { finalSQL: string; appliedParameters: Record<string, string>; renderResult: RenderResult } {
        const effectiveContextUser = this.resolveQueryExecutionUser(contextUser);
        const result = GenericDatabaseProvider.renderReadQuery(
            query.GetPlatformSQL(this.PlatformKey),
            {
                Platform: this.PlatformKey as DatabasePlatform,
                DialectKey: dialectKey,
                QueryID: query.ID,
                QueryName: query.Name,
                ContextUser: effectiveContextUser,
                Parameters: parameters,
                ServerParameters: serverSet?.ServerParameters,
                TimeZone: serverSet?.TimeZone,
                UsesTemplate: query.UsesTemplate ?? false,
                QueryInfo: {
                    SQL: query.SQL ?? '',
                    UsesTemplate: query.UsesTemplate ?? false,
                    Parameters: query.QueryParameters,
                },
                ProtectedBaseTables: query.ExternalDataSourceID ? undefined : this.GetProtectedRLSBaseTables(),
                Entities: this.Entities,
                SkipRelationAllowList: query.Status === 'Approved',
            }
        );

        if (!result.HasCompositions && !query.UsesTemplate && parameters && Object.keys(parameters).length > 0) {
            LogStatus('Warning: Parameters provided but query does not use templates. Parameters will be ignored.');
        }

        return { finalSQL: result.FinalSQL, appliedParameters: result.AppliedParameters, renderResult: result };
    }

    /**
     * The dialect key of the external data source `query` reads, so its template values render as
     * that database reads literals; undefined when the source has no SQL dialect (a document
     * store), in which case the query renders with this provider's platform as before.
     */
    private async externalQueryDialectKey(query: MJQueryEntityExtended, contextUser?: UserInfo): Promise<string | undefined> {
        const router = this.resolveExternalReadRouterOrThrow(`Query '${query.Name}'`);
        const key = await router.GetQueryDialectKey(query.ExternalDataSourceID!, contextUser, this);
        return key ?? undefined;
    }

    /**
     * Checks the columns an external-data-source query returned against the fields the Query
     * *declares* (its QueryField metadata) and logs a warning naming any declared field that
     * is missing — the signature of a remote object whose columns have drifted (renamed or
     * dropped).
     *
     * Per the External Data Sources plan this is intentionally NON-FATAL: the rows are still
     * returned unchanged. Drift is surfaced for diagnosis, not treated as a hard failure —
     * the declared field metadata can legitimately lag the remote schema, and the plan calls
     * for "a warning logged, rows still returned." Matching is case-insensitive because remote
     * dialects differ in column casing (e.g. Snowflake uppercases unquoted identifiers). No-op
     * when the query declares no fields or returned no rows (columns can't be inspected without
     * a row, and an empty result is legitimate). Extra columns beyond the declared set are fine.
     */
    /**
     * Executes an external-data-source query with TTL-based result caching keyed off the data
     * source's DefaultCacheTTLSeconds. External queries can't be event-invalidated (their data
     * lives on a remote system), so a time-bounded cache is the read-cost mitigation the plan
     * calls for — notably for warehouses like Snowflake. The data source's TTL is the source of
     * truth (a TTL of <= 0 disables caching for the source); field-drift warnings still apply to
     * freshly-fetched rows. Ad-hoc SQL (params.SQL) is never cached.
     */
    protected async runExternalQueryWithCache(
        query: MJQueryEntityExtended,
        finalSQL: string,
        params: RunQueryParams,
        router: ExternalDataSourceReadRouter,
        contextUser?: UserInfo,
        contextValues?: Record<string, string>,
    ): Promise<RunQueryResult> {
        const externalDataSourceID = query.ExternalDataSourceID!;
        const validatedExternalOrderBy = params.OrderBy?.length
            ? GenericDatabaseProvider.assertOrderByShape(params.OrderBy)
            : undefined;
        const normalizedExternalOrderBy = NormalizeRunQueryOrderBy(validatedExternalOrderBy);
        const ttlSeconds = await router.GetCacheTTLSeconds(externalDataSourceID, contextUser, this);
        // A result that read Context.Now depends on the instant it ran and is never reused.
        const cacheable = !params.SQL && ttlSeconds > 0 && LocalCacheManager.Instance.IsInitialized && !(contextValues && 'Now' in contextValues);

        let fingerprint: string | undefined;
        let definition: QueryDefinitionSignature | undefined;
        if (cacheable) {
            // MaxRows/StartRow/OrderBy shape the result set, and the data source ID disambiguates slots.
            const fingerprintParams: Record<string, unknown> = {
                ...(params.Parameters ?? {}),
                __maxRows: params.MaxRows ?? -1,
                __startRow: params.StartRow ?? 0,
                ...(normalizedExternalOrderBy ? { __orderBy: normalizedExternalOrderBy } : {}),
                __eds: externalDataSourceID,
                // What the server set shapes the result too, so one user's slot never answers another's.
                ...this.serverSetFingerprintSegment(params, contextValues),
            };
            const callerUser = RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined;
            const callerScope = this.queryResultNeedsRLSScopeSegment(query, finalSQL, callerUser)
                ? ComputeRunQueryRLSScopeKey(callerUser)
                : undefined;
            fingerprint = LocalCacheManager.Instance.GenerateRunQueryFingerprint(
                query.ID,
                query.Name,
                fingerprintParams,
                this.InstanceConnectionString,
                query.CategoryPath,
                callerScope,
            );
            definition = this.QueryDefinitionSignatureFor(query);
            // TTL-enforced, and a miss when the slot was written under another definition of the query.
            const cached = await LocalCacheManager.Instance.GetRunQueryResult(fingerprint, definition);
            if (cached) {
                return {
                    QueryID: cached.queryId ?? query.ID,
                    QueryName: query.Name,
                    Success: true,
                    // Transport boundary: `cached.results` is readonly (shared, deep-frozen cache
                    // rows) while the outbound Results is mutable — the runtime freeze is the
                    // enforcement. Same cast as the RunView hit paths in ProviderBase.
                    Results: cached.results as RunQueryResult['Results'],
                    RowCount: cached.results.length,
                    TotalRowCount: cached.rowCount ?? cached.results.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    CacheHit: true,
                    CacheKey: fingerprint,
                };
            }
        }

        const externalResult = await router.RunQueryExternal(externalDataSourceID, query.ID, query.Name, finalSQL, params, contextUser, this);
        const checked = this.warnIfExternalQueryFieldsMissing(query, externalResult);
        if (!checked.Success) {
            return IsClientSafeRefusal(checked) ? checked : ReadLimits.QueryFailure(params);
        }

        const limits = GetOrCreateReadLimits();
        limits.AssertRows(checked.Results.length, limits.QueryRows(undefined, contextUser, true), 'view_rows');
        // The external router returns the FULL result set (drivers don't apply Query paging or OrderBy),
        // so honor OrderBy and StartRow/MaxRows here in-memory. The fingerprint already varies by
        // __orderBy/__startRow/__maxRows, so we cache the per-page slice; TotalRowCount carries the full count.
        const rawRows = checked.Results as Record<string, unknown>[];
        const sortedRows = validatedExternalOrderBy?.length
            ? GenericDatabaseProvider.sortExternalQueryRows(rawRows, query, validatedExternalOrderBy)
            : rawRows;
        const { paginatedResult, totalRowCount } = this.applyQueryPagination(sortedRows, params);

        if (cacheable && fingerprint) {
            // Fire-and-forget store with the data source's TTL (ms).
            LocalCacheManager.Instance.SetRunQueryResult(
                fingerprint, query.Name, paginatedResult, '', totalRowCount, query.ID, ttlSeconds * 1000,
                undefined, definition,
            ).catch(e => LogError(`External RunQuery cache write failed: ${e}`));
        }
        return { ...checked, Results: paginatedResult as RunQueryResult['Results'], RowCount: paginatedResult.length, TotalRowCount: totalRowCount };
    }

    /**
     * The result-cache fingerprint segment for what the server set on a run: its `ServerParameters`
     * and the `Context` values the template read. Empty when there are neither, so the fingerprint
     * is exactly what it was before either existed.
     */
    private serverSetFingerprintSegment(params: RunQueryParams, contextValues?: Record<string, string>): Record<string, unknown> {
        const segment: Record<string, unknown> = {};
        if (params.ServerParameters && Object.keys(params.ServerParameters).length > 0) {
            segment.__serverParameters = params.ServerParameters;
        }
        if (contextValues && Object.keys(contextValues).length > 0) {
            segment.__context = contextValues;
        }
        return segment;
    }

    protected warnIfExternalQueryFieldsMissing(query: MJQueryEntityExtended, result: RunQueryResult): RunQueryResult {
        if (!result.Success || !result.Results || result.Results.length === 0) {
            return result;
        }
        const declaredFields = query.QueryFields;
        if (!declaredFields || declaredFields.length === 0) {
            return result;
        }
        const presentKeys = new Set(
            Object.keys(result.Results[0] as Record<string, unknown>).map(k => k.trim().toLowerCase()),
        );
        const missing = declaredFields
            .map(f => f.Name)
            .filter(name => name && !presentKeys.has(name.trim().toLowerCase()));
        if (missing.length > 0) {
            LogStatus(
                `Warning: external query '${query.Name}' returned rows missing declared field(s): ${missing.join(', ')}. ` +
                `The remote object's columns may have drifted from the query's field metadata. Rows are returned as-is.`,
            );
        }
        return result;
    }

    /**
     * Lower-layer execution: resolves composition, processes templates, executes SQL.
     * This is the single execution pathway used by both saved queries (via RunQuery upper layer)
     * and transient test queries (via TestQuerySQL resolver).
     *
     * Processing order:
     * 1. Resolve {{query:"..."}} composition tokens → CTEs (inline deps checked first, then Metadata)
     * 2. Process {{ param }} Nunjucks templates (if UsesTemplate or any dependency uses templates)
     * 3. Apply MaxRows safety limit (wrap with TOP/LIMIT if specified)
     * 4. Execute the fully resolved SQL
     * 5. Return results with execution metadata
     */
    protected override async InternalExecuteQueryFromSpec(
        spec: QueryExecutionSpec,
        contextUser?: UserInfo,
    ): Promise<RunQueryResult> {
        const effectiveContextUser = this.resolveQueryExecutionUser(contextUser);
        let finalSQL: string | undefined;
        try {
            // Ad-hoc SQL is always bounded for non-system callers (unless inside an explicit unbounded server read scope).
            const limits = GetEnforcedReadLimits();
            if (!IsSystemUser(contextUser)) limits.ChargeBatchItems(1);
            const max = limits.QueryRows(spec.MaxRows, contextUser);
            const resolved = this.resolveSpecParameters({ ...spec, MaxRows: Number.isFinite(max) ? ReadLimits.FetchRows(max, spec.MaxRows) : undefined }, effectiveContextUser);
            finalSQL = resolved.finalSQL;
            // Checked on this rendering, the one that runs: a check a caller made on its own
            // rendering of the same input is not proof of what this one reads.
            this.AssertAdhocReadAllowed(resolved.renderResult.Trace.AfterTemplates, effectiveContextUser);

            // Execute
            const { result, executionTime } = await this.executeQueryWithTiming(finalSQL, effectiveContextUser, undefined, CALLER_SQL_OPTIONS);

            if (!IsSystemUser(contextUser)) limits.Charge(result ?? [], max, undefined, 'query_rows');
            return {
                Success: true,
                QueryID: '',
                QueryName: '',
                Results: result ?? [],
                RowCount: result?.length ?? 0,
                TotalRowCount: result?.length ?? 0,
                ExecutionTime: executionTime,
                ErrorMessage: '',
                AppliedParameters: resolved.appliedParameters,
                RenderedSQL: finalSQL,
            };
        } catch (e) {
            LogError(e);
            return ReadLimits.QueryFailure({}, e instanceof Error ? e : undefined);
        }
    }

    /**
     * Resolves composition tokens and Nunjucks templates for a QueryExecutionSpec.
     *
     * Delegates to {@link RenderPipeline.Run} for the composition → template
     * pipeline. Supports inline dependencies for transient query testing.
     */
    private resolveSpecParameters(
        spec: QueryExecutionSpec,
        contextUser?: UserInfo,
    ): { finalSQL: string; appliedParameters: Record<string, string>; renderResult: RenderResult } {
        // QueryExecutionSpec.ParameterDefinitions is QueryParameterInfo[] (MJCore),
        // while RenderContext expects MJQueryParameterEntity[] (core-entities).
        // Both share the structural shape the processor needs (Name, DataType, IsRequired).
        const paramDefs = spec.ParameterDefinitions as MJQueryParameterEntity[] | undefined;
        const result = GenericDatabaseProvider.renderReadQuery(
            spec.SQL,
            {
                Platform: this.PlatformKey as DatabasePlatform,
                ContextUser: contextUser,
                Parameters: spec.Parameters,
                ParameterDefinitions: paramDefs,
                UsesTemplate: spec.UsesTemplate,
                Dependencies: spec.Dependencies,
                OriginalSQL: spec.SQL,
                MaxRows: spec.MaxRows,
                RequireReadStatement: true,
                ProtectedBaseTables: this.GetProtectedRLSBaseTables(),
                Entities: this.Entities,
                SkipRelationAllowList: contextUser ? IsSystemUser(contextUser) : false,
            }
        );

        if (!result.HasCompositions && !spec.UsesTemplate && spec.Parameters && Object.keys(spec.Parameters).length > 0) {
            LogStatus('Warning: Parameters provided but query does not use templates. Parameters will be ignored.');
        }

        return { finalSQL: result.FinalSQL, appliedParameters: result.AppliedParameters, renderResult: result };
    }

    // wrapWithMaxRows is now handled by RenderPipeline.applyMaxRows

    private get isQueryResultCacheEnabled(): boolean {
        return (
            this.checkQueryCache !== GenericDatabaseProvider.prototype.checkQueryCache ||
            this.checkPagedQueryCache !== GenericDatabaseProvider.prototype.checkPagedQueryCache ||
            this.cacheQueryResults !== GenericDatabaseProvider.prototype.cacheQueryResults
        );
    }

    private static readonly CANONICAL_NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
    private static readonly NUMERIC_SQL_TYPE_RE = /\b(?:int|bigint|smallint|tinyint|numeric|decimal|money|smallmoney|float|real|double|number)\b/i;
    private static readonly TEXT_SQL_TYPE_RE = /\b(?:character(?:\s+varying)?|char|varchar|nchar|nvarchar|text|ntext|uniqueidentifier|uuid|xml)\b/i;
    private static readonly DATE_SQL_TYPE_RE = /\b(?:date|datetime|datetime2|datetimeoffset|smalldatetime|timestamp)\b/i;

    /**
     * Validates and sorts external-data-source rows in memory because remote drivers cannot be
     * described by the local database. Validates requested fields against declared `QueryFields`
     * (when present) or returned row keys (case-insensitive), deduplicates repeated fields, sorts
     * nulls last regardless of direction, and chooses one comparison mode (`'numeric' | 'date' | 'text'`)
     * per column up front so mixed text columns never produce non-transitive pairwise comparisons.
     */
    private static sortExternalQueryRows(
        rows: Record<string, unknown>[],
        query: MJQueryEntityExtended,
        orderBy: ReadonlyArray<RunQueryOrderBy>,
    ): Record<string, unknown>[] {
        const declaredFields = (query.QueryFields ?? []).filter(f => Boolean(f?.Name));
        const sampleKeys = rows.length > 0 ? Object.keys(rows[0]) : [];
        const knownLower = new Map<string, string>();
        const sqlTypeByLower = new Map<string, string>();
        for (const f of declaredFields) {
            const lower = f.Name.toLowerCase();
            knownLower.set(lower, f.Name);
            if (f.SQLBaseType) {
                sqlTypeByLower.set(lower, f.SQLBaseType);
            }
        }
        for (const k of sampleKeys) {
            knownLower.set(k.toLowerCase(), k);
        }

        const resolvedSort: Array<{ Field: string; Direction: 'ASC' | 'DESC'; Mode: 'numeric' | 'date' | 'text' }> = [];
        const seenLower = new Set<string>();
        for (const item of orderBy) {
            const lower = item.Field.toLowerCase();
            let matched = item.Field;
            if (knownLower.size > 0) {
                const candidate = knownLower.get(lower);
                if (!candidate) {
                    throw new Error(`OrderBy field '${item.Field}' is not a valid output column for this query.`);
                }
                matched = candidate;
            }
            const resolvedLower = matched.toLowerCase();
            if (!seenLower.has(resolvedLower)) {
                seenLower.add(resolvedLower);
                const sqlType = sqlTypeByLower.get(resolvedLower);
                resolvedSort.push({
                    Field: matched,
                    Direction: item.Direction,
                    Mode: GenericDatabaseProvider.resolveExternalSortMode(rows, matched, sqlType),
                });
            }
        }

        if (rows.length <= 1) {
            return rows;
        }
        return [...rows].sort((a, b) => {
            for (const spec of resolvedSort) {
                const av = a[spec.Field];
                const bv = b[spec.Field];
                const aNull = av === null || av === undefined;
                const bNull = bv === null || bv === undefined;
                if (aNull && bNull) continue;
                // Nulls always sort last regardless of ASC / DESC direction.
                if (aNull) return 1;
                if (bNull) return -1;
                const cmp = GenericDatabaseProvider.compareNonNullSortValues(av, bv, spec.Mode);
                if (cmp !== 0) {
                    return spec.Direction === 'DESC' ? -cmp : cmp;
                }
            }
            return 0;
        });
    }

    /**
     * Resolves a single total-order comparison mode for a column before sorting:
     * - declared numeric SQL type -> `'numeric'`
     * - declared text SQL type (including PostgreSQL `character varying` / `character`) -> `'text'`
     * - declared date/timestamp SQL type -> `'date'`
     * - otherwise -> `'numeric'` ONLY when every non-null value in the column is numeric (number,
     *   bigint, or canonical numeric string), `'date'` when every non-null value is a `Date`, else `'text'`.
     */
    private static resolveExternalSortMode(
        rows: Record<string, unknown>[],
        field: string,
        declaredSqlType?: string,
    ): 'numeric' | 'date' | 'text' {
        if (declaredSqlType) {
            if (GenericDatabaseProvider.NUMERIC_SQL_TYPE_RE.test(declaredSqlType)) return 'numeric';
            if (GenericDatabaseProvider.TEXT_SQL_TYPE_RE.test(declaredSqlType)) return 'text';
            if (GenericDatabaseProvider.DATE_SQL_TYPE_RE.test(declaredSqlType)) return 'date';
        }

        let hasNonNull = false;
        let allNumeric = true;
        let allDates = true;
        let hasRealDate = false;
        for (const row of rows) {
            const v = row[field];
            if (v === null || v === undefined) continue;
            hasNonNull = true;
            if (allNumeric) {
                const isNum =
                    typeof v === 'number' ||
                    typeof v === 'bigint' ||
                    (typeof v === 'string' && GenericDatabaseProvider.isNumericSortLiteral(v.trim()));
                if (!isNum) allNumeric = false;
            }
            if (allDates) {
                if (v instanceof Date) {
                    hasRealDate = true;
                } else if (!GenericDatabaseProvider.isInfinityDateValue(v)) {
                    allDates = false;
                }
            }
            if (!allNumeric && !allDates) {
                return 'text';
            }
        }
        if (hasNonNull && allDates && hasRealDate) return 'date';
        if (hasNonNull && allNumeric) return 'numeric';
        return 'text';
    }

    private static isNumericSortLiteral(trimmed: string): boolean {
        return GenericDatabaseProvider.CANONICAL_NUMERIC_LITERAL_RE.test(trimmed) || /^(?:[+-]?infinity|nan)$/i.test(trimmed);
    }

    private static isInfinityDateValue(v: unknown): boolean {
        return v === Number.POSITIVE_INFINITY ||
            v === Number.NEGATIVE_INFINITY ||
            (typeof v === 'string' && /^[+-]?infinity$/i.test(v.trim()));
    }

    /**
     * Classifies a value into a strict total-order numeric rank matching PostgreSQL float8/numeric
     * semantics: `-Infinity` (rank -1) < finite number (rank 0) < `+Infinity` (rank 1) < `NaN` (rank 2)
     * < non-numeric fallback (rank 3).
     */
    private static classifyNumericSortValue(v: unknown): { Rank: number; Decimal?: string } {
        if (typeof v === 'number') {
            if (Number.isNaN(v)) return { Rank: 2 };
            if (v === Number.NEGATIVE_INFINITY) return { Rank: -1 };
            if (v === Number.POSITIVE_INFINITY) return { Rank: 1 };
            return { Rank: 0, Decimal: String(v) };
        }
        if (typeof v === 'bigint') {
            return { Rank: 0, Decimal: v.toString() };
        }
        if (typeof v === 'string') {
            const trimmed = v.trim();
            if (/^nan$/i.test(trimmed)) return { Rank: 2 };
            if (/^-infinity$/i.test(trimmed)) return { Rank: -1 };
            if (/^\+?infinity$/i.test(trimmed)) return { Rank: 1 };
            if (GenericDatabaseProvider.CANONICAL_NUMERIC_LITERAL_RE.test(trimmed)) {
                return { Rank: 0, Decimal: trimmed };
            }
        }
        return { Rank: 3 };
    }

    /**
     * Classifies a value into a strict total-order date rank matching PostgreSQL date/timestamp
     * semantics: `-infinity` (-Infinity) < finite epoch ms < `+infinity` (+Infinity) < unparseable.
     */
    private static classifyDateSortValue(v: unknown): { Rank: number; TimeMs: number } {
        if (v instanceof Date) {
            const t = v.getTime();
            return Number.isNaN(t) ? { Rank: 2, TimeMs: 0 } : { Rank: 0, TimeMs: t };
        }
        if (v === Number.NEGATIVE_INFINITY) return { Rank: -1, TimeMs: 0 };
        if (v === Number.POSITIVE_INFINITY) return { Rank: 1, TimeMs: 0 };
        if (typeof v === 'string') {
            const trimmed = v.trim();
            if (/^-infinity$/i.test(trimmed)) return { Rank: -1, TimeMs: 0 };
            if (/^\+?infinity$/i.test(trimmed)) return { Rank: 1, TimeMs: 0 };
            const parsed = Date.parse(trimmed);
            if (!Number.isNaN(parsed)) {
                return { Rank: 0, TimeMs: parsed };
            }
        }
        return { Rank: 2, TimeMs: 0 };
    }

    private static compareNonNullSortValues(a: unknown, b: unknown, mode: 'numeric' | 'date' | 'text'): number {
        if (mode === 'numeric') {
            const ca = GenericDatabaseProvider.classifyNumericSortValue(a);
            const cb = GenericDatabaseProvider.classifyNumericSortValue(b);
            if (ca.Rank !== cb.Rank) {
                return ca.Rank - cb.Rank;
            }
            if (ca.Rank === 0) {
                if (typeof a === 'number' && typeof b === 'number') {
                    return a < b ? -1 : a > b ? 1 : 0;
                }
                if (typeof a === 'bigint' && typeof b === 'bigint') {
                    return a < b ? -1 : a > b ? 1 : 0;
                }
                return GenericDatabaseProvider.compareExactDecimalStrings(ca.Decimal!, cb.Decimal!);
            }
            if (ca.Rank !== 3) {
                return 0;
            }
        }

        if (mode === 'date') {
            const ca = GenericDatabaseProvider.classifyDateSortValue(a);
            const cb = GenericDatabaseProvider.classifyDateSortValue(b);
            if (ca.Rank !== cb.Rank) {
                return ca.Rank - cb.Rank;
            }
            if (ca.Rank === 0) {
                return ca.TimeMs < cb.TimeMs ? -1 : ca.TimeMs > cb.TimeMs ? 1 : 0;
            }
            if (ca.Rank !== 2) {
                return 0;
            }
        }

        if (typeof a === 'boolean' && typeof b === 'boolean') {
            return a === b ? 0 : a ? 1 : -1;
        }
        return String(a).localeCompare(String(b));
    }

    /**
     * Exact arbitrary-precision comparator for canonical numeric strings (e.g. PostgreSQL `numeric`
     * / `bigint` or Snowflake `NUMBER`) so large integers and fixed-scale decimals sort numerically
     * without IEEE-754 precision loss.
     */
    private static compareExactDecimalStrings(aRaw: string, bRaw: string): number {
        if (/[eE]/.test(aRaw) || /[eE]/.test(bRaw)) {
            const an = Number(aRaw);
            const bn = Number(bRaw);
            if (Number.isFinite(an) && Number.isFinite(bn)) {
                return an < bn ? -1 : an > bn ? 1 : 0;
            }
        }

        const parseParts = (raw: string): { neg: boolean; intPart: string; fracPart: string } => {
            let neg = false;
            let body = raw;
            if (body.startsWith('-')) {
                neg = true;
                body = body.slice(1);
            } else if (body.startsWith('+')) {
                body = body.slice(1);
            }
            const dotIdx = body.indexOf('.');
            const intRaw = dotIdx >= 0 ? body.slice(0, dotIdx) : body;
            const fracRaw = dotIdx >= 0 ? body.slice(dotIdx + 1) : '';
            let intStart = 0;
            while (intStart < intRaw.length && intRaw[intStart] === '0') {
                intStart++;
            }
            const intPart = intStart < intRaw.length ? intRaw.slice(intStart) : '0';
            let fracEnd = fracRaw.length;
            while (fracEnd > 0 && fracRaw[fracEnd - 1] === '0') {
                fracEnd--;
            }
            const fracPart = fracEnd > 0 ? fracRaw.slice(0, fracEnd) : '';
            if (intPart === '0' && fracPart === '') {
                neg = false;
            }
            return { neg, intPart, fracPart };
        };

        const a = parseParts(aRaw);
        const b = parseParts(bRaw);
        if (a.neg !== b.neg) {
            return a.neg ? -1 : 1;
        }

        let magCmp = 0;
        if (a.intPart.length !== b.intPart.length) {
            magCmp = a.intPart.length < b.intPart.length ? -1 : 1;
        } else if (a.intPart !== b.intPart) {
            magCmp = a.intPart < b.intPart ? -1 : 1;
        } else {
            const maxFrac = Math.max(a.fracPart.length, b.fracPart.length);
            for (let i = 0; i < maxFrac; i++) {
                const ac = a.fracPart[i] ?? '0';
                const bc = b.fracPart[i] ?? '0';
                if (ac !== bc) {
                    magCmp = ac < bc ? -1 : 1;
                    break;
                }
            }
        }

        return a.neg ? -magCmp : magCmp;
    }

    /**
     * Where a server-side result cache keeps this run's rows: one slot per rendered statement and
     * dialect, and, when the caller is denied a field the statement's projection star reads, per
     * field-security profile ({@link FieldSecuritySQLGate.CatalogDenialProfileKey}). Callers whose
     * runs drop the same columns share a slot; a restricted caller and an unrestricted one never do.
     * The rendered statement carries every parameter value, server-set ones included, so they need
     * no separate part of the key. Computed lazily on first `Key` / `PageKey()` read so inactive
     * cache paths pay zero SQL-parsing or catalog work.
     */
    private queryResultCacheSlot(
        query: MJQueryEntityExtended,
        renderedSQL: string,
        needsColumnFiltering: boolean,
        contextUser?: UserInfo,
        orderBy?: ReadonlyArray<RunQueryOrderBy>,
    ): QueryResultCacheSlot {
        let computedKey: string | undefined;
        const computeKey = (): string => {
            if (computedKey === undefined) {
                const user = RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined;
                const profile = needsColumnFiltering && user ? FieldSecuritySQLGate.CatalogDenialProfileKey(this.Entities, user) : '';
                const rlsSegment = this.queryResultNeedsRLSScopeSegment(query, renderedSQL, user)
                    ? `|rls:${LocalCacheManager.Instance.HashSecuritySegment(ComputeRunQueryRLSScopeKey(user))}`
                    : '';
                const orderSegment = orderBy && orderBy.length > 0
                    ? `|ord:${orderBy.map(o => `${o.Field}:${o.Direction}`).join(',')}`
                    : '';
                computedKey = `${query.ID}|${StatementMemo.KeyOf(renderedSQL, this.Dialect.Key)}|fs:${profile}${rlsSegment}${orderSegment}`;
            }
            return computedKey;
        };
        return {
            get Key(): string {
                return computeKey();
            },
            PageKey: (params: RunQueryParams) =>
                `${computeKey()}|page:${QueryPagingEngine.ResolveStartRow(params.StartRow)}:${params.MaxRows ?? ''}`,
        };
    }

    protected override entityHasRowLevelSecurity(entity: EntityInfo | undefined): boolean {
        if (!entity) {
            return false;
        }
        if (super.entityHasRowLevelSecurity(entity)) {
            return true;
        }
        return EvaluateRLSEntityRollout(entity, this.RLSEnforcementRolloutConfig, SENSITIVE_RLS_ENTITY_NAMES).Enabled;
    }

    /**
     * Single canonical decision across `ProviderBase.RunQuery` (`CacheLocal`), external query TTL
     * caching (`runExternalQueryWithCache`), and server-side query result caching (`queryResultCacheSlot`):
     * returns `true` when the cache slot MUST partition by the caller's RLS/identity scope.
     *
     * External data sources execute remotely outside MJ DB native RLS, so ordinary callers share slots
     * unless narrowed. Queries against the MJ database ALWAYS split by caller identity whenever native
     * RLS session stamping is enabled (`EnableRLSSessionStamping === true`) because an unprotected base
     * view or stored view (such as `vwAPIKeyScopes`) can join an RLS-protected table invisibly to
     * entity/SQL relation inspection.
     */
    private queryResultNeedsRLSScopeSegment(
        query: MJQueryEntityExtended | undefined,
        _renderedSQL: string | undefined,
        user?: UserInfo,
    ): boolean {
        if (this.isCallerNarrowedForRLSCache(user)) {
            return true;
        }
        if (!query) {
            return true;
        }
        if (query.ExternalDataSourceID) {
            return false;
        }
        return this.EnableRLSSessionStamping;
    }

    protected override QueryRequiresCallerRLSCacheScope(
        params: RunQueryParams,
        auth: QueryCacheAuthorization,
        callerUser: UserInfo | undefined,
        _hasExplicitContextUser: boolean
    ): boolean {
        const query = auth.resolvable ? this.resolveQuery(params) : undefined;
        return this.queryResultNeedsRLSScopeSegment(query, undefined, callerUser);
    }

    /**
     * Checks the query cache for existing results and returns them if valid.
     * Currently always returns null (query caching is not active).
     *
     * An override must look results up by `slotKey` alone, the same key {@link cacheQueryResults}
     * stores under: it separates rendered statements and field-security profiles, so a slot never
     * serves one caller rows shaped for another. The returned rows must be the statement's full
     * output; the caller's withheld columns are dropped from them after the hit.
     */
    protected async checkQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
        _slotKey: string,
    ): Promise<RunQueryResult | null> {
        return null;
    }

    /**
     * Checks the paged cache for a specific page of query results.
     * Returns a full RunQueryResult on hit, null on miss.
     * Currently always returns null (query caching is not active).
     *
     * An override must look the page up by `slotKey` alone: it names the rendered statement, the
     * caller's field-security profile and the page, so a page cached for a restricted caller is
     * never served to an unrestricted one or the reverse. The caller's withheld columns are dropped
     * from the returned rows after the hit.
     */
    protected async checkPagedQueryCache(
        _query: MJQueryEntityExtended,
        _params: RunQueryParams,
        _appliedParameters: Record<string, string>,
        _slotKey: string,
    ): Promise<RunQueryResult | null> {
        return null;
    }

    /**
     * Executes the query SQL and tracks execution time.
     */
    protected async executeQueryWithTiming(
        sql: string,
        contextUser?: UserInfo,
        parameters?: unknown[],
        options?: ExecuteSQLOptions,
    ): Promise<{ result: Record<string, unknown>[]; executionTime: number }> {
        const start = Date.now();
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, parameters, options, contextUser);
        const executionTime = Date.now() - start;

        if (!result) {
            throw new Error('Error executing query SQL');
        }
        // Query results carry no entity metadata, so binary columns are found by value.
        this.ConvertByteArrayValuesToBase64(result);

        return { result, executionTime };
    }

    /**
     * Applies in-memory pagination to query results based on StartRow and MaxRows parameters.
     */
    protected applyQueryPagination(
        results: Record<string, unknown>[],
        params: RunQueryParams,
    ): { paginatedResult: Record<string, unknown>[]; totalRowCount: number } {
        const totalRowCount = results.length;
        const startRow = params.StartRow || 0;

        let paginatedResult = results;
        if (startRow > 0) {
            paginatedResult = paginatedResult.slice(startRow);
        }
        if (params.MaxRows && params.MaxRows > 0) {
            paginatedResult = paginatedResult.slice(0, params.MaxRows);
        }

        return { paginatedResult, totalRowCount };
    }

    /**
     * Optional, additive post-query enrichment step. Resolves the {@link QueryResultEnricherBase}
     * registered under `params.Enrichment.EnricherKey` via the MJGlobal ClassFactory and awaits
     * it on the result rows, returning whatever (column-appended) rows it produces.
     *
     * Fully decoupled + resilient by design:
     * - **Decoupled**: the enricher is resolved by string key through the ClassFactory, so this
     *   provider takes no static dependency on any concrete enricher (e.g. Predictive Studio's
     *   ML-scoring enricher). When no enricher is registered under the key — i.e. the providing
     *   package isn't loaded — {@link resolveQueryResultEnricher} returns `null` and we no-op,
     *   returning the original rows.
     * - **Resilient**: the whole call is wrapped in try/catch. On ANY failure (resolution,
     *   scorer error, bad config) we LogError and return the ORIGINAL un-enriched rows. A
     *   scoring problem must NEVER break the underlying query.
     *
     * The loaded {@link QueryInfo} (when resolvable from the executed query's id) is passed
     * through so an enricher can read the query's associated entity/fields.
     *
     * @param rows the assembled, paginated result rows to enrich
     * @param params the run params carrying the {@link RunQueryEnrichment} directive
     * @param query the executed query entity (used to resolve its {@link QueryInfo} metadata)
     * @param contextUser the request user, threaded through for isolation/audit
     * @returns the enriched rows on success, or the original rows on any failure / no-op
     */
    protected async enrichQueryResults(
        rows: Record<string, unknown>[],
        params: RunQueryParams,
        query: MJQueryEntityExtended,
        contextUser?: UserInfo,
    ): Promise<Record<string, unknown>[]> {
        const enrichment = params.Enrichment;
        if (!enrichment?.EnricherKey) {
            return rows;
        }
        try {
            const enricher = resolveQueryResultEnricher(enrichment.EnricherKey);
            if (!enricher) {
                // No enricher registered under this key (providing package not loaded) — no-op.
                return rows;
            }
            // The QueryInfo metadata exists only when this provider loads query metadata; the ID
            // always reaches the enricher, which can resolve the query from QueryEngine.
            const queryInfo: QueryInfo | undefined = this.LoadsQueryMetadata ? this.Queries.find(q => UUIDsEqual(q.ID, query.ID)) : undefined;
            return await enricher.EnrichResults({
                rows,
                config: enrichment.Config ?? {},
                query: queryInfo,
                queryID: query.ID,
                contextUser,
                provider: this,
            });
        } catch (e) {
            LogError(e);
            // A scoring/enrichment failure must never break the query — return the original rows.
            return rows;
        }
    }

    protected override AuditCachedQueryHit(
        params: RunQueryParams,
        _auth: QueryCacheAuthorization,
        result: RunQueryResult,
        contextUser?: UserInfo,
    ): void {
        const query = this.resolveQuery(params);
        if (!query) {
            return;
        }
        this.auditQueryExecution(query, params, result.RenderedSQL ?? '', result.RowCount, result.TotalRowCount, 0, contextUser, true);
    }

    /**
     * Creates an audit log record for query execution (fire-and-forget).
     * Only logs if the query has `AuditQueryRuns` enabled or `ForceAuditLog` is set.
     */
    protected auditQueryExecution(
        query: MJQueryEntityExtended,
        params: RunQueryParams,
        finalSQL: string,
        rowCount: number,
        totalRowCount: number,
        executionTime: number,
        contextUser?: UserInfo,
        cacheHit?: boolean,
    ): void {
        if (!params.ForceAuditLog && !query.AuditQueryRuns) {
            return;
        }

        const user = this.resolveQueryExecutionUser(contextUser) ?? this.CurrentUser;
        if (!user) return;

        const queriesEntityId = this.EntityByName('MJ: Queries')?.ID ?? '';
        this.CreateAuditLogRecord(
            user,
            'Run Query',
            'Run Query',
            'Success',
            JSON.stringify({
                QueryID: query.ID,
                QueryName: query.Name,
                CategoryPath: query.CategoryPath,
                Description: params.AuditLogDescription,
                Parameters: params.Parameters,
                ...(params.OrderBy?.length ? { OrderBy: params.OrderBy } : {}),
                RowCount: rowCount,
                TotalRowCount: totalRowCount,
                ExecutionTime: executionTime,
                SQL: finalSQL,
                ...(cacheHit ? { CacheHit: true } : {}),
            }),
            queriesEntityId,
            query.ID,
            params.AuditLogDescription ?? null,
            { IgnoreDirtyState: true },
        ).catch(error => {
            console.error('Error creating audit log:', error);
        });
    }

    /**
     * Caches query results if caching is enabled for the query.
     * Currently a no-op (query caching is not active).
     *
     * `results` is the statement's full output, before the caller's withheld columns are dropped.
     * An override must store it under `slotKey`, the key {@link checkQueryCache} reads.
     */
    protected async cacheQueryResults(_query: MJQueryEntityExtended, _parameters: Record<string, string>, _results: Record<string, unknown>[], _slotKey: string): Promise<void> {
        // No-op: query caching has been removed
    }

    /**************************************************************************/
    // Load — Shared Implementation
    /**************************************************************************/

    /**
     * Whether this provider's driver binding accepts `sqlType` for typed query parameter declaration.
     * Providers with a finite typed-parameter allowlist override this to return `false` for
     * unsupported SQL types so {@link resolveMappedKeySQLType} falls back to {@link NamedQueryParameter}.
     */
    protected CanBindTypedParameterSQLType(_sqlType: string): boolean {
        return true;
    }

    /**
     * Resolves a dialect-safe SQL type string for binding a primary/foreign key column as a
     * {@link TypedQueryParameter}, or `null` when metadata lacks sufficient type info (so the
     * caller falls back to {@link NamedQueryParameter}).
     */
    private resolveMappedKeySQLType(dialect: SQLDialect, field: EntityFieldInfo | undefined): string | null {
        const baseType = field?.Type?.trim();
        if (!baseType) {
            return null;
        }
        const normalized = baseType.toLowerCase();
        // Fixed-width char/nchar without positive MaxLength would default to CHAR(1) in SQLServerSchemaDDL and truncate keys.
        if ((normalized === 'char' || normalized === 'nchar') && !(field!.MaxLength > 0)) {
            return null;
        }
        // Decimal/numeric without positive Precision would lose scale when bound without explicit precision/scale.
        if ((normalized === 'decimal' || normalized === 'numeric') && !(field!.Precision > 0)) {
            return null;
        }
        const isBinary = /^(var)?binary$/i.test(normalized);
        const charLength = field!.Length === -1 || isBinary
            ? (field!.Length === -1 || field!.Length > 0 ? field!.Length : undefined)
            : (field!.MaxLength > 0 ? field!.MaxLength : undefined);
        const precision = field!.Precision > 0 ? field!.Precision : undefined;
        const scale = precision !== undefined && field!.Scale >= 0 ? field!.Scale : undefined;
        const mapped = dialect.MapDataTypeToString(baseType, charLength, precision, scale);
        if (!mapped || !this.CanBindTypedParameterSQLType(mapped)) {
            return null;
        }
        return mapped;
    }

    /**
     * Validates a key value and binds it as a dialect {@link TypedQueryParameter} when the column's
     * SQL type is safely resolvable, falling back to {@link NamedQueryParameter} otherwise. Keeping
     * declared types aligned prevents `CONVERT_IMPLICIT` scans on non-Unicode keys (e.g. `varchar`)
     * and preserves exact plan shapes across users/records.
     */
    protected BindTypedOrNamedKeyParameter(
        dialect: SQLDialect,
        field: EntityFieldInfo | undefined,
        value: unknown,
        needsQuotes: boolean,
        fieldName: string | undefined,
        entityName: string,
        paramIndex: number,
    ): { placeholder: string; parameter: RowFilterBoundParameter } {
        let normalizedValue: unknown = value;
        let safeForTypedNumeric = true;
        if (!needsQuotes) {
            const raw = String(value);
            if (!/^-?\d+(\.\d+)?$/.test(raw)) {
                throw new Error(`Invalid non-numeric value provided for numeric key field ${fieldName} on entity ${entityName}`);
            }
            const num = Number(raw);
            if (Number.isFinite(num)) {
                if (!raw.includes('.') && !Number.isSafeInteger(num)) {
                    // Preserve 64-bit integer precision rather than silently rounding through IEEE-754 double.
                    safeForTypedNumeric = false;
                    normalizedValue = raw;
                } else {
                    normalizedValue = num;
                }
            }
        }

        const mappedSqlType = safeForTypedNumeric ? this.resolveMappedKeySQLType(dialect, field) : null;
        if (mappedSqlType) {
            const typedVal = TypedBindValue(normalizedValue, mappedSqlType);
            if (typedVal !== undefined) {
                const ref = dialect.Binding.TypedParameter(paramIndex, mappedSqlType);
                return {
                    placeholder: ref.Placeholder,
                    parameter: new TypedQueryParameter(ref.Name, mappedSqlType, typedVal),
                };
            }
        }

        const placeholder = dialect.Binding.ParameterPlaceholder(paramIndex);
        const name = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
        const namedVal: TypedQueryParameterValue =
            normalizedValue === null ||
            normalizedValue instanceof Date ||
            typeof normalizedValue === 'string' ||
            typeof normalizedValue === 'number' ||
            typeof normalizedValue === 'boolean'
                ? normalizedValue
                : String(normalizedValue);
        return {
            placeholder,
            parameter: new NamedQueryParameter(name, namedVal),
        };
    }

    /**
     * Parameterized counterpart to {@link BuildPrimaryKeyWhereClause}. When a dialect is present,
     * binds every key value using {@link BindTypedOrNamedKeyParameter} starting at `startParamIndex`
     * (after any preceding row-filter parameters). Falls back to literal rendering when `getDialect()`
     * returns null (minimal test doubles).
     */
    protected BuildParameterizedPrimaryKeyWhereClause(
        entityInfo: EntityInfo,
        compositeKey: CompositeKey,
        startParamIndex: number = 0,
    ): { whereClause: string; parameters: RowFilterBoundParameter[] } {
        return this.buildParameterizedKeyPairsWhereClause(
            entityInfo,
            compositeKey.KeyValuePairs.map(kvp => ({ FieldName: kvp.FieldName, Value: kvp.Value })),
            startParamIndex,
            true,
        );
    }

    private buildParameterizedKeyPairsWhereClause(
        entityInfo: EntityInfo,
        keyPairs: ReadonlyArray<{ FieldName: string; Value: unknown }>,
        startParamIndex: number,
        requireMetadataField: boolean,
    ): { whereClause: string; parameters: RowFilterBoundParameter[] } {
        const dialect = typeof this.getDialect === 'function' ? this.getDialect() : null;
        if (!dialect) {
            const whereClause = keyPairs.map(val => {
                const fieldInfo = requireMetadataField
                    ? entityInfo.PrimaryKeys.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase())
                    : (typeof entityInfo.FieldByName === 'function'
                        ? entityInfo.FieldByName(val.FieldName)
                        : entityInfo.PrimaryKeys?.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase()));
                if (requireMetadataField && !fieldInfo) {
                    throw new Error(`Primary key ${val.FieldName} not found in entity ${entityInfo.Name}`);
                }
                const colIdent = requireMetadataField ? fieldInfo!.CodeName : val.FieldName;
                return `${this.QuoteIdentifier(colIdent)}=${this.RenderPrimaryKeyLiteral(fieldInfo, val.Value, entityInfo.Name)}`;
            }).join(' AND ');
            return { whereClause, parameters: [] };
        }

        const parameters: RowFilterBoundParameter[] = [];
        const clauses = keyPairs.map(val => {
            const fieldInfo = requireMetadataField
                ? entityInfo.PrimaryKeys.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase())
                : (typeof entityInfo.FieldByName === 'function'
                    ? entityInfo.FieldByName(val.FieldName)
                    : entityInfo.PrimaryKeys?.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase()));
            if (requireMetadataField && !fieldInfo) {
                throw new Error(`Primary key ${val.FieldName} not found in entity ${entityInfo.Name}`);
            }
            const colIdent = requireMetadataField ? fieldInfo!.CodeName : val.FieldName;
            const bound = this.BindTypedOrNamedKeyParameter(
                dialect,
                fieldInfo,
                val.Value,
                fieldInfo?.NeedsQuotes ?? false,
                fieldInfo?.Name,
                entityInfo.Name,
                startParamIndex + parameters.length,
            );
            parameters.push(bound.parameter);
            return `${this.QuoteIdentifier(colIdent)}=${bound.placeholder}`;
        });
        return { whereClause: clauses.join(' AND '), parameters };
    }

    /**
     * The `WHERE` predicate that selects one record by its composite key, using dialect-neutral
     * quoting. Quoted key values have embedded single quotes escaped: a key value can contain
     * apostrophes (an object-valued soft key whose JSON carries free text), and an unescaped quote
     * both breaks the statement and is an injection vector.
     */
    protected BuildPrimaryKeyWhereClause(entityInfo: EntityInfo, compositeKey: CompositeKey): string {
        return compositeKey.KeyValuePairs.map(val => {
            const pk = entityInfo.PrimaryKeys.find(p => p.Name.trim().toLowerCase() === val.FieldName.trim().toLowerCase());
            if (!pk) throw new Error(`Primary key ${val.FieldName} not found in entity ${entityInfo.Name}`);
            return `${this.QuoteIdentifier(pk.CodeName)}=${this.RenderPrimaryKeyLiteral(pk, val.Value, entityInfo.Name)}`;
        }).join(' AND ');
    }

    /**
     * A primary key value as a SQL literal: quoted with embedded quotes escaped, or a plain number
     * for a key that takes no quotes. These statements are built as text, and a key value can come
     * from the client, so an unquoted value that isn't a number throws, and a value for a UUID key
     * that isn't a well-formed UUID throws.
     */
    protected RenderPrimaryKeyLiteral(field: EntityFieldInfo | undefined, value: unknown, entityName: string): string {
        if (field?.IsUniqueIdentifier) {
            return this.RenderKeyLiteral(this.ValidatedUUIDKeyValue(value, field.Name, entityName), true, field.Name, entityName);
        }
        return this.RenderKeyLiteral(value, field?.NeedsQuotes ?? false, field?.Name, entityName);
    }

    /**
     * The UUID text of a UUID key value, trimmed and without surrounding braces. Throws when the
     * value is not a well-formed UUID, so no SQL is built from it.
     */
    protected ValidatedUUIDKeyValue(value: unknown, fieldName: string, entityName: string): string {
        const text = typeof value === 'string' ? value.trim() : '';
        const unbraced = text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1) : text;
        if (!IsValidUUID(unbraced) || unbraced !== unbraced.trim()) {
            throw new Error(`Invalid UUID value provided for key field ${fieldName} on entity ${entityName}`);
        }
        return unbraced;
    }

    /**
     * {@link RenderPrimaryKeyLiteral} for a caller that has the key's quoting rule but not its field.
     */
    protected RenderKeyLiteral(value: unknown, needsQuotes: boolean, fieldName: string | undefined, entityName: string): string {
        if (needsQuotes) {
            return `'${String(value).replace(/'/g, "''")}'`;
        }
        const raw = String(value);
        if (!/^-?\d+(\.\d+)?$/.test(raw)) {
            throw new Error(`Invalid non-numeric value provided for numeric key field ${fieldName} on entity ${entityName}`);
        }
        return raw;
    }

    /**
     * Trims the trailing pad from fixed-width char fields (char/nchar pad with spaces on both SQL
     * Server and PostgreSQL), in place, and returns the row.
     */
    protected TrimFixedWidthValues(entityInfo: EntityInfo, row: Record<string, unknown>): Record<string, unknown> {
        for (const field of entityInfo.Fields) {
            const isFixedWidth = field.FixedWidthColumn ?? (field.TSType === EntityFieldTSType.String && (field.Type.trim().toLowerCase() === 'char' || field.Type.trim().toLowerCase() === 'nchar'));
            if (isFixedWidth) {
                const val = row[field.Name];
                if (typeof val === 'string') row[field.Name] = val.trimEnd();
            }
        }
        return row;
    }

    /**
     * Loads a single entity record by composite key, with optional relationship loading.
     * Uses dialect-neutral quoting for all SQL construction.
     */
    public async Load(
        entity: BaseEntity,
        compositeKey: CompositeKey,
        entityRelationshipsToLoad: string[] | null = null,
        user: UserInfo,
    ): Promise<Record<string, unknown> | null> {
        const entityInfo = entity.EntityInfo;

        // ── External data source dispatch ──
        // Entities backed by an external data source have no MJ view/sproc, so proxy the
        // single-record load through the external router's LoadExternalRecord, which builds a
        // quoted, parameter-bound primary-key predicate at the driver boundary (composite-key
        // aware; mixed-case / reserved-word PK columns work on case-sensitive dialects). No-op
        // for every MJ-DB entity (ExternalDataSourceID null). Relationship loading is intentionally
        // not supported for external entities (they are read-only leaf records);
        // entityRelationshipsToLoad is ignored here.
        if (entityInfo.ExternalDataSourceID) {
            // Refuse rather than silently bypass Row-Level Security (a remote system can't enforce it).
            this.assertExternalReadAllowedUnderRLS(entityInfo, user);
            const externalRouter = this.resolveExternalReadRouterOrThrow(`Entity '${entityInfo.Name}'`);
            const externalResult = await externalRouter.LoadExternalRecord<Record<string, unknown>>(
                entityInfo,
                compositeKey,
                user,
                this,
            );
            if (!externalResult.Success) {
                throw new Error(`External Load failed for '${entityInfo.Name}': ${externalResult.ErrorMessage}`);
            }
            if (externalResult.Results && externalResult.Results.length > 0) {
                // Same post-processing MJ-DB Load applies (field decryption + datetime normalization).
                const processed = await this.PostProcessRows(externalResult.Results as Record<string, unknown>[], entityInfo, user);
                return processed.length > 0 ? processed[0] : null;
            }
            return null;
        }

        // Collect Read row filters first so RLS placeholder indices (0..k-1) precede PK parameters (k..)
        // without colliding on positional dialects like PostgreSQL ($1, $2, ...).
        let rlsWhereClause = '';
        let rlsParameters: RowFilterBoundParameter[] = [];
        if (user) {
            const rlsBinder = this.CreateRowFilterParameterBinder();
            const skipRoleClause = this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(entityInfo, user, false);
            const rawRlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(
                user,
                EntityPermissionType.Read,
                '',
                rlsBinder ?? undefined,
                undefined,
                {
                    ...(skipRoleClause ? { SkipRoleClause: true } : {}),
                    HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, 'Read'),
                }
            );
            if (rawRlsWhereClause && rawRlsWhereClause.length > 0) {
                rlsWhereClause = this.RewriteRLSClauseForTargetRelation(
                    rawRlsWhereClause,
                    entityInfo,
                    entityInfo.BaseView,
                    entityInfo.SchemaName,
                    user,
                    rlsBinder,
                );
            }
            if (rlsBinder?.Parameters?.length) {
                rlsParameters = rlsBinder.Parameters;
            }
        }

        const pkClause = this.BuildParameterizedPrimaryKeyWhereClause(entityInfo, compositeKey, rlsParameters.length);
        const fullWhere = rlsWhereClause ? `${pkClause.whereClause} AND (${rlsWhereClause})` : pkClause.whereClause;

        // Field security: a user with denied columns gets an explicit allowed-column list
        // instead of `SELECT *`, so denied values never leave the database — not even into
        // server memory. This is the single-record counterpart of the SELECT-list filtering
        // RunView already does, and it is what stops an agent running under a restricted
        // service account from holding values its user may not read. The columns that ARE
        // omitted come back as absent keys, which marks them not-loaded on the entity, so the
        // next save skips them and the stored values survive.
        //
        // Unrestricted users keep the literal `SELECT *` — byte-identical SQL, no plan churn.
        const selectList = this.buildFieldSecuritySelectList(entityInfo, user);
        const sql = `SELECT ${selectList} FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${fullWhere}`;
        const combinedParams = [...rlsParameters, ...pkClause.parameters];
        const queryParams = combinedParams.length > 0 ? combinedParams : undefined;
        const rawData = await this.ExecuteSQL<Record<string, unknown>>(sql, queryParams, undefined, user);
        const d = await this.PostProcessRows(rawData, entityInfo, user);

        if (d && d.length > 0) {
            const ret = this.TrimFixedWidthValues(entityInfo, d[0]);

            // Load entity relationships if requested
            if (entityRelationshipsToLoad && entityRelationshipsToLoad.length > 0) {
                for (const rel of entityRelationshipsToLoad) {
                    const relInfo = entityInfo.RelatedEntities.find(r => r.RelatedEntity === rel);
                    if (!relInfo) continue;

                    const relEntityInfo = this.EntityByName(relInfo.RelatedEntity);
                    if (!relEntityInfo) continue;

                    // The related entity may itself be external-data-source-backed (no local base view to
                    // query). Running the SELECT below against the local DB would fail (view doesn't exist)
                    // and abort the whole parent-record load. Loading external relationships isn't supported
                    // in this pass, so skip with a warning rather than throw. (Consistent with external
                    // records not auto-loading their own relationships.)
                    if (relEntityInfo.ExternalDataSourceID) {
                        LogStatus(`[GenericDatabaseProvider] Skipping relationship '${rel}' on '${entityInfo.Name}': related entity '${relEntityInfo.Name}' is external-data-source-backed (relationship loading not supported for external entities).`);
                        continue;
                    }

                    // An EntityRelationship joins on ONE column (RelatedEntityJoinField / JoinEntityJoinField)
                    // that references this entity's key — a single-column foreign-key target by metadata design.
                    const relBuilt = this.BuildParameterizedRelatedRowsLoadSQL(
                        relInfo,
                        relEntityInfo,
                        ret[entity.FirstPrimaryKey.Name], // first-pk-ok: relationship join field is a single-column FK target
                        entity.FirstPrimaryKey.NeedsQuotes, // first-pk-ok: relationship join field is a single-column FK target
                        user,
                        entityInfo.FirstPrimaryKey, // first-pk-ok: relationship join field is a single-column FK target
                    );
                    if (relBuilt === null) {
                        LogStatus(`[GenericDatabaseProvider] Skipping relationship '${rel}' on '${entityInfo.Name}': the user cannot read '${relEntityInfo.Name}'.`);
                        continue;
                    }

                    const rawRelData = await this.ExecuteSQL<Record<string, unknown>>(
                        relBuilt.sql,
                        relBuilt.parameters.length > 0 ? relBuilt.parameters : undefined,
                        undefined,
                        user,
                    );
                    if (rawRelData && rawRelData.length > 0) {
                        ret[rel] = await this.PostProcessRows(rawRelData, relEntityInfo, user);
                    }
                }
            }
            return ret;
        }
        return null;
    }

    /**
     * Parameterized counterpart to {@link BuildRelatedRowsLoadSQL}. Uses bound FK and Read-RLS
     * parameters when a dialect is present, falling back to literal {@link BuildRelatedRowsLoadSQL}
     * when `getDialect()` returns null.
     */
    protected BuildParameterizedRelatedRowsLoadSQL(
        relInfo: EntityRelationshipInfo,
        relEntityInfo: EntityInfo,
        pkValue: unknown,
        pkNeedsQuotes: boolean,
        user: UserInfo | undefined,
        pkField?: EntityFieldInfo,
    ): { sql: string; parameters: RowFilterBoundParameter[] } | null {
        const dialect = typeof this.getDialect === 'function' ? this.getDialect() : null;
        if (!dialect) {
            const sql = this.BuildRelatedRowsLoadSQL(relInfo, relEntityInfo, pkValue, pkNeedsQuotes, user);
            return sql === null ? null : { sql, parameters: [] };
        }
        if (
            GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(relEntityInfo.Name.trim().toLowerCase()) &&
            (!user || !WellKnownUserSource.Instance.IsSystemUser(user))
        ) {
            return null;
        }
        if (user && !relEntityInfo.GetUserPermisions(user)?.CanRead) {
            return null;
        }

        const rlsBinder = user ? this.CreateRowFilterParameterBinder() : null;
        const skipRoleClause = user
            ? this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(relEntityInfo, user, false)
            : false;
        const rawRowFilter = user
            ? relEntityInfo.GetEffectiveRowFilterWhereClause(
                  user,
                  EntityPermissionType.Read,
                  '',
                  rlsBinder ?? undefined,
                  undefined,
                  skipRoleClause ? { SkipRoleClause: true } : undefined
              )
            : '';
        const rowFilter = rawRowFilter
            ? this.RewriteRLSClauseForTargetRelation(
                rawRowFilter,
                relEntityInfo,
                relInfo.RelatedEntityBaseView,
                relEntityInfo.SchemaName,
                user,
                rlsBinder,
            )
            : '';
        const rlsParameters = rlsBinder?.Parameters ?? [];

        const fkField = pkField ?? (typeof relEntityInfo.FieldByName === 'function'
            ? relEntityInfo.FieldByName(relInfo.RelatedEntityJoinField)
            : undefined);
        const boundKey = this.BindTypedOrNamedKeyParameter(
            dialect,
            fkField,
            pkValue,
            pkNeedsQuotes,
            relInfo.RelatedEntityJoinField,
            relEntityInfo.Name,
            rlsParameters.length,
        );
        const parameters = [...rlsParameters, boundKey.parameter];
        const relatedView = this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.RelatedEntityBaseView);

        if (relInfo.Type.trim().toLowerCase() === 'one to many') {
            const filterClause = rowFilter ? ` AND (${rowFilter})` : '';
            return {
                sql: `SELECT ${this.buildFieldSecuritySelectList(relEntityInfo, user)} FROM ${relatedView} WHERE ${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = ${boundKey.placeholder}${filterClause}`,
                parameters,
            };
        }

        const columns = this.buildFieldSecuritySelectList(relEntityInfo, user, '_theview');
        const source = rowFilter ? `(SELECT * FROM ${relatedView} WHERE (${rowFilter}))` : relatedView;
        return {
            sql: `SELECT ${columns} FROM ${source} _theview INNER JOIN ${this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.JoinView)} _jv ON _theview.${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = _jv.${this.QuoteIdentifier(relInfo.JoinEntityInverseJoinField)} WHERE _jv.${this.QuoteIdentifier(relInfo.JoinEntityJoinField)} = ${boundKey.placeholder}`,
            parameters,
        };
    }

    /**
     * Builds the SELECT for one relationship of a single-record load, or returns null when the
     * user may not read the related entity at all (the caller skips the relationship).
     *
     * The related rows get the same protection the parent row gets: the column list leaves out
     * fields the user may not read, and the user's Read row filter narrows the rows. A user with
     * no field denials and no row filter gets the same SQL as before. With no user (server-side
     * system work) nothing is narrowed, which matches the parent load.
     *
     * For a many-to-many relationship the row filter is applied inside a derived table over the
     * related view, so its column names cannot clash with the join view's.
     */
    protected BuildRelatedRowsLoadSQL(
        relInfo: EntityRelationshipInfo,
        relEntityInfo: EntityInfo,
        pkValue: unknown,
        pkNeedsQuotes: boolean,
        user: UserInfo | undefined,
    ): string | null {
        if (
            GenericDatabaseProvider.SYSTEM_ONLY_POST_RUN_VIEW_ENTITIES.has(relEntityInfo.Name.trim().toLowerCase()) &&
            (!user || !WellKnownUserSource.Instance.IsSystemUser(user))
        ) {
            return null;
        }
        if (user && !relEntityInfo.GetUserPermisions(user)?.CanRead) {
            return null;
        }
        const keyLiteral = this.RenderKeyLiteral(pkValue, pkNeedsQuotes, relInfo.RelatedEntityJoinField, relEntityInfo.Name);
        const skipRoleClause = user
            ? this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(relEntityInfo, user, false)
            : false;
        const rawRowFilter = user
            ? relEntityInfo.GetEffectiveRowFilterWhereClause(
                  user,
                  EntityPermissionType.Read,
                  '',
                  undefined,
                  undefined,
                  skipRoleClause ? { SkipRoleClause: true } : undefined
              )
            : '';
        const rowFilter = rawRowFilter
            ? this.RewriteRLSClauseForTargetRelation(
                rawRowFilter,
                relEntityInfo,
                relInfo.RelatedEntityBaseView,
                relEntityInfo.SchemaName,
                user,
                null,
            )
            : '';
        const relatedView = this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.RelatedEntityBaseView);

        if (relInfo.Type.trim().toLowerCase() === 'one to many') {
            const filterClause = rowFilter ? ` AND (${rowFilter})` : '';
            return `SELECT ${this.buildFieldSecuritySelectList(relEntityInfo, user)} FROM ${relatedView} WHERE ${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = ${keyLiteral}${filterClause}`;
        }

        // many to many — through the join view
        const columns = this.buildFieldSecuritySelectList(relEntityInfo, user, '_theview');
        const source = rowFilter ? `(SELECT * FROM ${relatedView} WHERE (${rowFilter}))` : relatedView;
        return `SELECT ${columns} FROM ${source} _theview INNER JOIN ${this.QuoteSchemaAndView(relEntityInfo.SchemaName, relInfo.JoinView)} _jv ON _theview.${this.QuoteIdentifier(relInfo.RelatedEntityJoinField)} = _jv.${this.QuoteIdentifier(relInfo.JoinEntityInverseJoinField)} WHERE _jv.${this.QuoteIdentifier(relInfo.JoinEntityJoinField)} = ${keyLiteral}`;
    }

    /**************************************************************************/
    // Row-Level Security Checks
    /**************************************************************************/

    /**
     * Checks whether an existing record passes the RLS filter for a given permission type.
     * Executes: SELECT COUNT(*) AS cnt FROM view WHERE PK=value AND (RLS filter)
     * Returns true if the record matches (cnt > 0), false otherwise.
     */
    protected override async CheckRecordRLS(
        entity: BaseEntity,
        user: UserInfo,
        type: EntityPermissionType
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsBinder = this.CreateRowFilterParameterBinder();
        const skipRoleClause =
            type === EntityPermissionType.Read &&
            this.shouldSkipAppLayerRoleRLSForVerifiedNativeRead(entityInfo, user, false);
        const rawRlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(
            user,
            type,
            '',
            rlsBinder ?? undefined,
            undefined,
            {
                ...(skipRoleClause ? { SkipRoleClause: true } : {}),
                HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, type === EntityPermissionType.Read ? 'Read' : type === EntityPermissionType.Update ? 'Update' : type === EntityPermissionType.Create ? 'Create' : 'Delete'),
            }
        );
        if (!rawRlsWhereClause || rawRlsWhereClause.length === 0) {
            return true;
        }
        const rlsWhereClause = this.RewriteRLSClauseForTargetRelation(
            rawRlsWhereClause,
            entityInfo,
            entityInfo.BaseView,
            entityInfo.SchemaName,
            user,
            rlsBinder,
        );

        const rlsParameters = rlsBinder?.Parameters ?? [];
        const pkClause = this.buildParameterizedKeyPairsWhereClause(
            entityInfo,
            entity.PrimaryKeys.map(pk => ({ FieldName: pk.Name, Value: pk.Value })),
            rlsParameters.length,
            false,
        );

        const sql = `SELECT COUNT(*) AS cnt FROM ${this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseView)} WHERE ${pkClause.whereClause} AND (${rlsWhereClause})`;
        const combinedParams = [...rlsParameters, ...pkClause.parameters];
        const queryParams = combinedParams.length > 0 ? combinedParams : undefined;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, queryParams, undefined, user);
        return result && result.length > 0 && Number(result[0]['cnt']) > 0;
    }

    /**
     * Checks whether a new record's field values pass the Create RLS filter.
     * Builds a synthetic single-row subquery from entity field values, then tests the RLS filter against it.
     * Null fields are projected as typed NULLs (see {@link BuildRLSSyntheticRowProjections}), so a
     * filter that references a column the new row leaves NULL evaluates instead of failing to bind.
     * The row is what the caller sends: a column the database fills on insert (a non-literal default
     * or a trigger) is seen as NULL here.
     */
    protected override async CheckCreateRLS(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsBinder = this.CreateRowFilterParameterBinder();
        const rawRlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(
            user,
            EntityPermissionType.Create,
            '',
            rlsBinder ?? undefined,
            undefined,
            { HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, 'Create') }
        );
        if (!rawRlsWhereClause || rawRlsWhereClause.length === 0) {
            return true;
        }
        const rlsWhereClause = this.RewriteRLSClauseForTargetRelation(
            rawRlsWhereClause,
            entityInfo,
            'newrow',
            undefined,
            user,
            rlsBinder,
        );

        const syntheticRow = this.BuildRLSSyntheticRowProjectionsParameterized(
            entity,
            entityInfo,
            true,
            rlsBinder?.Parameters?.length ?? 0
        );
        const allParams: RowFilterBoundParameter[] = [
            ...(rlsBinder?.Parameters ?? []),
            ...syntheticRow.parameters
        ];
        const sql = `SELECT CASE WHEN (${rlsWhereClause}) THEN 1 ELSE 0 END AS pass FROM (SELECT ${syntheticRow.projections}) AS newrow`;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, allParams.length > 0 ? allParams : undefined, undefined, user);
        return result && result.length > 0 && Number(result[0]['pass']) === 1;
    }

    /**
     * Checks whether an UPDATE's pending values still pass the Update RLS filter — the
     * post-image side of the check. {@link CheckRecordRLS} validates the row as stored
     * (pre-image); without this, a caller can update a row they legitimately own into a
     * state they don't (e.g. reassign its owning organization) — privilege escalation the
     * pre-image check cannot see.
     *
     * Cost control: when the resolved filter FULLY decomposes into a conjunction of simple
     * `column <op> value` terms and none of those columns is dirty, the post-image equals
     * the pre-image on every column the predicate reads, so the (already-passed) pre-image
     * check suffices and the query is skipped. Any filter the decomposer does not fully
     * understand runs the check — a fail-open optimization in an authorization path is a
     * vulnerability with a benchmark attached, so partial understanding never skips.
     */
    protected override async CheckUpdateRLSPostImage(
        entity: BaseEntity,
        user: UserInfo
    ): Promise<boolean> {
        const entityInfo = entity.EntityInfo;
        const rlsBinder = this.CreateRowFilterParameterBinder();
        const skipRoleClause = this.shouldSkipAppLayerRoleRLSForVerifiedNativeOp(
            entityInfo,
            user,
            'Update',
            false
        );
        const rawRlsWhereClause = entityInfo.GetEffectiveRowFilterWhereClause(
            user,
            EntityPermissionType.Update,
            '',
            rlsBinder ?? undefined,
            undefined,
            {
                ...(skipRoleClause ? { SkipRoleClause: true } : {}),
                HasNativePolicy: this.entityHasNativeRLSPolicy(entityInfo, 'Update'),
            }
        );
        if (!rawRlsWhereClause || rawRlsWhereClause.length === 0) {
            return true;
        }

        const referencedColumns = this.TryExtractSimpleFilterColumns(rawRlsWhereClause);
        if (referencedColumns) {
            const dirtyNames = this.collectDirtyFieldNamesWithISAParents(entity);
            const touchesFilterColumn = referencedColumns.some(c => dirtyNames.has(c));
            if (!touchesFilterColumn) {
                return true; // pre-image check already passed and no filter-referenced column changed
            }
        }
        const rlsWhereClause = this.RewriteRLSClauseForTargetRelation(
            rawRlsWhereClause,
            entityInfo,
            'newrow',
            undefined,
            user,
            rlsBinder,
        );

        const syntheticRow = this.BuildRLSSyntheticRowProjectionsParameterized(
            entity,
            entityInfo,
            true,
            rlsBinder?.Parameters?.length ?? 0
        );
        const allParams: RowFilterBoundParameter[] = [
            ...(rlsBinder?.Parameters ?? []),
            ...syntheticRow.parameters
        ];
        const sql = `SELECT CASE WHEN (${rlsWhereClause}) THEN 1 ELSE 0 END AS pass FROM (SELECT ${syntheticRow.projections}) AS newrow`;
        const result = await this.ExecuteSQL<Record<string, unknown>>(sql, allParams.length > 0 ? allParams : undefined, undefined, user);
        return result && result.length > 0 && Number(result[0]['pass']) === 1;
    }

    /**
     * Evaluates an arbitrary SQL `whereClause` against an entity's pending in-memory field values
     * using the same typed synthetic-row subquery (`SELECT CASE WHEN (...) THEN 1 ELSE 0 END`)
     * used by Create/Update RLS post-image enforcement, without taking or blocking on table locks.
     *
     * When `dirtyOnlyOptimization` is `true` and `whereClause` decomposes cleanly into simple
     * column comparisons whose referenced columns are all clean on `entity`, returns `true`
     * without a database round-trip (safe only when the pre-image was already verified).
     */
    public async EvaluateSyntheticRowWhereClause(
        entity: BaseEntity,
        whereClause: string,
        user: UserInfo,
        dirtyOnlyOptimization: boolean = false
    ): Promise<boolean> {
        const trimmed = whereClause.trim();
        if (trimmed.length === 0) {
            return true;
        }
        const parentFieldNames = entity.EntityInfo?.ParentEntityFieldNames;
        const nonIsaVirtualNames = new Set(
            (entity.EntityInfo?.Fields ?? [])
                .filter(f =>
                    f.IsVirtual &&
                    !this.isFieldComputedIncludingISAParents(entity.EntityInfo, f) &&
                    !parentFieldNames?.has(f.Name)
                )
                .map(f => f.Name.trim().toLowerCase())
        );
        if (nonIsaVirtualNames.size > 0) {
            const matchedVirtual = ClientClauseScreen.ExtractStatementIdentifierTokens(trimmed, this.Dialect).filter(
                tok => nonIsaVirtualNames.has(tok.trim().toLowerCase())
            );
            if (matchedVirtual.length > 0) {
                LogError(
                    `EvaluateSyntheticRowWhereClause refused for entity '${entity.EntityInfo?.Name}': write-side whereClause references non-IS-A virtual view column(s) [${matchedVirtual.join(', ')}]`
                );
                return false;
            }
        }
        if (dirtyOnlyOptimization) {
            const referencedColumns = this.TryExtractSimpleFilterColumns(trimmed);
            if (referencedColumns) {
                const dirtyNames = this.collectDirtyFieldNamesWithISAParents(entity);
                const touchesFilterColumn = referencedColumns.some(c => dirtyNames.has(c));
                if (!touchesFilterColumn) {
                    return true;
                }
            }
        }
        const effectiveWhere = entity.EntityInfo
            ? this.RewriteRLSClauseForTargetRelation(trimmed, entity.EntityInfo, 'newrow', undefined, user, null)
            : trimmed;
        const syntheticRow = this.BuildRLSSyntheticRowProjectionsParameterized(entity, entity.EntityInfo, true);
        const sql = `SELECT CASE WHEN (${effectiveWhere}) THEN 1 ELSE 0 END AS pass FROM (SELECT ${syntheticRow.projections}) AS newrow`;
        try {
            const result = await this.ExecuteSQL<Record<string, number | string | boolean | null>>(
                sql,
                syntheticRow.parameters.length > 0 ? syntheticRow.parameters : undefined,
                undefined,
                user
            );
            return Boolean(result && result.length > 0 && Number(result[0]['pass']) === 1);
        } catch (err) {
            LogError(`EvaluateSyntheticRowWhereClause failed for entity '${entity.EntityInfo?.Name}': ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    }

    /**
     * Collects all lower-cased dirty field names on `entity` and every ancestor in its IS-A
     * parent chain (`entity.ISAParent`) so parent-side mutations never bypass post-image RLS checks.
     */
    private collectDirtyFieldNamesWithISAParents(entity: BaseEntity): Set<string> {
        const dirtyNames = new Set<string>();
        const visited = new Set<BaseEntity>();
        for (let cur: BaseEntity | null = entity; cur && !visited.has(cur); cur = cur.ISAParent) {
            visited.add(cur);
            for (const f of cur.Fields ?? []) {
                if (f.Dirty) {
                    dirtyNames.add(f.Name.trim().toLowerCase());
                }
            }
        }
        return dirtyNames;
    }

    /**
     * Rewrites table-qualified outer entity or IS-A parent column references inside an RLS
     * WHERE clause (e.g. `[Artifact].[DelegateRecordUUID]`, `[Conversation].[LinkedRecordUUID]`)
     * so they bind cleanly against `targetRelationName` (such as `entityInfo.BaseView`).
     */
    public override RewriteRowFilterForTargetRelation(
        rlsClause: string,
        entityInfo: EntityInfo,
        targetRelationName: string,
        targetSchemaName?: string,
        user?: UserInfo
    ): string {
        return this.RewriteRLSClauseForTargetRelation(
            rlsClause,
            entityInfo,
            targetRelationName,
            targetSchemaName,
            user,
            null
        );
    }

    /**
     * Rewrites table-qualified outer entity or IS-A parent column references inside an RLS
     * WHERE clause (e.g. `[Conversation].[LinkedRecordUUID]`) to target the executing SQL
     * statement's outer `FROM` relation (`BaseView`, `AlternateBaseView`, `BaseTable`, or
     * synthetic `newrow`) while keeping columns qualified to preserve anti-shadowing.
     */
    protected RewriteRLSClauseForTargetRelation(
        rlsClause: string,
        entityInfo: EntityInfo,
        targetRelationName: string,
        targetSchemaName?: string,
        _user?: UserInfo,
        _rlsBinder?: RowFilterParameterBinder | null
    ): string {
        return RewriteRLSClauseForTargetRelation(
            rlsClause,
            entityInfo,
            targetRelationName,
            this.PlatformKey,
            {
                TargetSchemaName: targetSchemaName,
                QuoteIdent: (name: string) => this.QuoteIdentifier(name),
                EntityByID: typeof this.EntityByID === 'function' ? (id: string) => this.EntityByID(id) : undefined,
            }
        );
    }

    /**
     * Attempts to fully decompose an RLS WHERE clause into the lower-cased column names it
     * references. Returns the columns ONLY when the whole clause is a conjunction of simple
     * `column <op> literal` terms — anything else (OR, parentheses beyond term grouping,
     * functions, subqueries, arithmetic, unrecognized syntax) returns null, meaning "not
     * fully understood, run the post-image check". Partial extraction is never returned:
     * a missed column reference here would silently skip a required authorization check.
     */
    protected TryExtractSimpleFilterColumns(rlsWhereClause: string): string[] | null {
        // Strip string literals first so quoted content can't confuse the term parser;
        // a literal containing AND/OR must not affect decomposition.
        const noStrings = rlsWhereClause.replace(/'(?:[^']|'')*'/g, "''");
        if (/\bOR\b|\(|\)|\bSELECT\b|\bCASE\b|[+*/]/i.test(noStrings.replace(/^\s*\(|\)\s*$/g, ''))) {
            return null;
        }
        const terms = noStrings.replace(/^\s*\(|\)\s*$/g, '').split(/\bAND\b/i);
        const columns: string[] = [];
        const simpleTerm = /^\s*(?:\[([^\]]+)\]|"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))\s*(?:=|<>|!=|<=|>=|<|>|\bLIKE\b|\bIS\s+(?:NOT\s+)?NULL\b|\bIN\b)/i;
        for (const term of terms) {
            const m = simpleTerm.exec(term);
            if (!m) {
                return null; // unrecognized term shape — do not skip the check
            }
            columns.push((m[1] ?? m[2] ?? m[3]).trim().toLowerCase());
        }
        return columns.length > 0 ? columns : null;
    }

    private static readonly _computedRecordUuidLength = 36; // Canonical hyphenated UUID character length for persisted computed RecordUUID projections
    private static readonly _computedRecordIdPrefixLength = 3; // Character length of 'id|' prefix on composite single-PK RecordID values
    private static readonly _computedRecordPrefixedLength = GenericDatabaseProvider._computedRecordIdPrefixLength + GenericDatabaseProvider._computedRecordUuidLength; // Combined length (39) of 'id|<36-char-uuid>' composite strings

    private resolveISAParentEntity(entityInfo: EntityInfo): EntityInfo | null {
        if (entityInfo.ParentEntityInfo) {
            return entityInfo.ParentEntityInfo;
        }
        if (entityInfo.ParentID && typeof this.EntityByID === 'function') {
            return this.EntityByID(entityInfo.ParentID) ?? null;
        }
        return null;
    }

    private findFieldOnEntityOrISAParents(entityInfo: EntityInfo, fieldName: string): EntityFieldInfo | undefined {
        const lower = fieldName.trim().toLowerCase();
        const visited = new Set<EntityInfo>();
        for (let cur: EntityInfo | null = entityInfo; cur && !visited.has(cur); cur = this.resolveISAParentEntity(cur)) {
            visited.add(cur);
            const found = typeof cur.FieldByName === 'function'
                ? cur.FieldByName(fieldName)
                : (cur.Fields ?? []).find(f => f.Name.trim().toLowerCase() === lower);
            if (found) {
                return found;
            }
        }
        return undefined;
    }

    private isFieldComputedIncludingISAParents(entityInfo: EntityInfo, field: EntityFieldInfo): boolean {
        if (field.IsComputed) {
            return true;
        }
        const lower = field.Name.trim().toLowerCase();
        const visited = new Set<EntityInfo>([entityInfo]);
        for (let parent = this.resolveISAParentEntity(entityInfo); parent && !visited.has(parent); parent = this.resolveISAParentEntity(parent)) {
            visited.add(parent);
            const parentField = typeof parent.FieldByName === 'function'
                ? parent.FieldByName(field.Name)
                : (parent.Fields ?? []).find(f => f.Name.trim().toLowerCase() === lower);
            if (parentField?.IsComputed) {
                return true;
            }
        }
        return false;
    }

    /**
     * Collects the ordered list of fields to project into the synthetic `newrow` subquery for
     * write-side RLS evaluation. Includes physical columns, persisted computed columns (both on
     * `entityInfo` itself and inherited from any ancestor in its IS-A parent chain — note that
     * `EntityInfo.ParentEntityFieldNames` intentionally omits virtual/computed parent columns
     * because they are read-only), and IS-A parent columns when `includeISAParentFields` is true.
     */
    private collectSyntheticRowFields(
        entityInfo: EntityInfo,
        includeISAParentFields: boolean
    ): EntityFieldInfo[] {
        const parentFieldNames = includeISAParentFields ? entityInfo.ParentEntityFieldNames : undefined;
        const projected: EntityFieldInfo[] = [];
        const seenLower = new Set<string>();

        for (const field of entityInfo.Fields ?? []) {
            const isComputed = includeISAParentFields
                ? this.isFieldComputedIncludingISAParents(entityInfo, field)
                : Boolean(field.IsComputed);
            if (field.IsVirtual && !isComputed && !parentFieldNames?.has(field.Name)) {
                continue;
            }
            const lower = field.Name.trim().toLowerCase();
            if (seenLower.has(lower)) {
                continue;
            }
            seenLower.add(lower);
            projected.push(field);
        }

        if (includeISAParentFields) {
            const visited = new Set<EntityInfo>([entityInfo]);
            for (let parent = this.resolveISAParentEntity(entityInfo); parent && !visited.has(parent); parent = this.resolveISAParentEntity(parent)) {
                visited.add(parent);
                for (const parentField of parent.Fields ?? []) {
                    if (!parentField.IsComputed) {
                        continue;
                    }
                    const lower = parentField.Name.trim().toLowerCase();
                    if (seenLower.has(lower)) {
                        continue;
                    }
                    seenLower.add(lower);
                    projected.push(parentField);
                }
            }
        }

        return projected;
    }

    private readEntityOrISAParentValue(entity: BaseEntity, fieldName: string): unknown {
        const direct = this.readRawEntityFieldValue(entity, fieldName);
        if (direct !== undefined) {
            return direct;
        }
        const visited = new Set<BaseEntity>([entity]);
        for (let cur = entity.ISAParent; cur && !visited.has(cur); cur = cur.ISAParent) {
            visited.add(cur);
            const val = this.readRawEntityFieldValue(cur, fieldName);
            if (val !== undefined) {
                return val;
            }
        }
        return undefined;
    }

    /**
     * Reads a field's raw `EntityField.Value` for framework-internal write-side RLS evaluation.
     *
     * Deliberately bypasses `BaseEntity.Get()`: `Get()` runs the field-level-security read gate
     * (`assertFieldReadable`) and throws `FieldSecurityError` for a column the current user may
     * not read. The synthetic `newrow` projects EVERY physical column, so an entity combining
     * write-side RLS with an FLS read-denied column (e.g. `MJ: Meetings.PasscodeHash`) would
     * otherwise fail every save by a restricted user. `BaseEntity` documents that save/RLS
     * machinery reads `EntityField.Value` directly; hydration leaves denied values empty for a
     * restricted user, so no denied value can leak through this read. The value never leaves
     * the server — it is bound as a parameter of the RLS check query.
     *
     * Mirrors `Get()` otherwise: IS-A parent-owned fields route to the authoritative parent
     * instance, and string/number dates convert to `Date` (without mutating the field). Returns
     * `undefined` when the field does not exist on this instance so the caller's IS-A parent
     * walk still runs. Falls back to `Get()` only for lightweight stubs without `GetFieldByName`.
     */
    private readRawEntityFieldValue(entity: BaseEntity, fieldName: string): unknown {
        if (typeof entity.GetFieldByName !== 'function') {
            return entity.Get(fieldName);
        }
        const parent = entity.ISAParent;
        if (parent && parent !== entity && entity.EntityInfo?.ParentEntityFieldNames?.has(fieldName)) {
            return this.readRawEntityFieldValue(parent, fieldName);
        }
        const field = entity.GetFieldByName(fieldName);
        if (!field) {
            return undefined;
        }
        const value: unknown = field.Value;
        if (field.EntityFieldInfo?.TSType === EntityFieldTSType.Date && (typeof value === 'string' || typeof value === 'number')) {
            return new Date(value);
        }
        return value;
    }

    private static parsePersistedComputedRecordUuid(rawValue: unknown): string | null {
        if (rawValue === null || rawValue === undefined) {
            return null;
        }
        // Mirror SQL Server / PostgreSQL LTRIM(RTRIM(...)) space trimming exactly before matching 36-char UUID or 'id|<uuid>'.
        // Linear O(n) scan avoids trailing regex backtracking (CodeQL js/polynomial-redos).
        const rawStr = String(rawValue);
        let start = 0;
        let end = rawStr.length;
        while (start < end && rawStr.charCodeAt(start) === 0x20) {
            start++;
        }
        while (end > start && rawStr.charCodeAt(end - 1) === 0x20) {
            end--;
        }
        const trimmed = start === 0 && end === rawStr.length ? rawStr : rawStr.slice(start, end);
        if (
            trimmed.length === GenericDatabaseProvider._computedRecordPrefixedLength &&
            trimmed.slice(0, GenericDatabaseProvider._computedRecordIdPrefixLength).toLowerCase() === 'id|'
        ) {
            const candidate = trimmed.slice(GenericDatabaseProvider._computedRecordIdPrefixLength);
            return IsValidUUID(candidate) ? NormalizeUUID(candidate) : null;
        }
        if (trimmed.length === GenericDatabaseProvider._computedRecordUuidLength) {
            return IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : null;
        }
        return null;
    }

    /**
     * Resolves the synthetic `newrow` projection value for pre-write RLS checks, deriving
     * persisted computed `*RecordUUID` columns (`LinkedRecordUUID`, `DelegateRecordUUID`,
     * `ScopeRecordUUID`, `RecordUUID` — including IS-A inherited computed parent columns) from
     * their companion `*RecordID` field so newly created or modified rows evaluate with exact DB parity.
     */
    private resolveSyntheticRowFieldValue(
        entity: BaseEntity,
        entityInfo: EntityInfo,
        field: EntityFieldInfo
    ): unknown {
        if (
            this.isFieldComputedIncludingISAParents(entityInfo, field) &&
            /RecordUUID$/i.test(field.Name)
        ) {
            const sourceFieldName = field.Name.replace(/RecordUUID$/i, 'RecordID');
            const sourceField = this.findFieldOnEntityOrISAParents(entityInfo, sourceFieldName);
            if (sourceField) {
                return GenericDatabaseProvider.parsePersistedComputedRecordUuid(
                    this.readEntityOrISAParentValue(entity, sourceField.Name)
                );
            }
        }
        return this.readEntityOrISAParentValue(entity, field.Name);
    }

    /**
     * Builds field projections and query parameters for an RLS synthetic-row subquery.
     * Null fields are projected as typed `CAST(NULL AS <sqltype>)`.
     * Non-null fields are bound as query parameters rather than interpolated literals.
     */
    protected BuildRLSSyntheticRowProjectionsParameterized(
        entity: BaseEntity,
        entityInfo: EntityInfo,
        includeISAParentFields: boolean = false,
        paramStartIndex: number = 0
    ): { projections: string; parameters: RowFilterBoundParameter[] } {
        const dialect = this.getDialect();
        const parts: string[] = [];
        const parameters: RowFilterBoundParameter[] = [];
        const fieldsToProject = this.collectSyntheticRowFields(entityInfo, includeISAParentFields);

        for (const field of fieldsToProject) {
            const val = this.resolveSyntheticRowFieldValue(entity, entityInfo, field);

            if (val == null) {
                parts.push(`${this.renderRLSProjectionValue(field, val)} AS ${this.QuoteIdentifier(field.Name)}`);
            } else if (val instanceof Uint8Array) {
                const hex = Buffer.from(val).toString('hex');
                const hexExpr = dialect?.BinaryTypeNames.includes('bytea')
                    ? `decode('${hex}', 'hex')`
                    : (hex.length > 0 ? `0x${hex}` : '0x');
                parts.push(`${hexExpr} AS ${this.QuoteIdentifier(field.Name)}`);
            } else {
                const paramIdx = paramStartIndex + parameters.length;
                const placeholder = dialect ? dialect.Binding.ParameterPlaceholder(paramIdx) : `@_syn_p${paramIdx}`;
                const paramName = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;

                let boundValue: TypedQueryParameterValue;
                if (typeof val === 'boolean' || val instanceof Date || typeof val === 'number') {
                    boundValue = val;
                } else if (field.NeedsQuotes) {
                    boundValue = String(val);
                } else {
                    const num = Number(String(val));
                    if (!Number.isFinite(num)) {
                        throw new Error(
                            `Cannot build RLS projection: value for numeric field ${field.Name} does not parse as a number`
                        );
                    }
                    boundValue = num;
                }

                const baseType = field.Type;
                let projectionType: string | undefined;
                if (baseType && baseType.trim().length > 0) {
                    const isBinary = /^(var)?binary$/i.test(baseType.trim());
                    const charLength = field.Length === -1 || isBinary ? field.Length : field.MaxLength;
                    const mapped = dialect?.MapDataTypeToString(baseType, charLength, field.Precision, field.Scale);
                    projectionType = mapped ?? field.SQLFullType ?? baseType;
                } else if (field.SQLFullType && field.SQLFullType.trim().length > 0) {
                    projectionType = field.SQLFullType;
                }

                // The CAST types the projected column, but SQL Server also keys the plan on the
                // input declaration. Inferring nvarchar(n) from each message length recompiles the
                // same permission check. Only pin unbounded Unicode text, never truncate to a width.
                if (typeof boundValue === 'string' && projectionType?.toUpperCase() === 'NVARCHAR(MAX)' &&
                    this.CanBindTypedParameterSQLType(projectionType)) {
                    parameters.push(new TypedQueryParameter(paramName, projectionType, boundValue));
                } else {
                    parameters.push(new NamedQueryParameter(paramName, boundValue));
                }
                const expression = projectionType ? `CAST(${placeholder} AS ${projectionType})` : placeholder;
                parts.push(`${expression} AS ${this.QuoteIdentifier(field.Name)}`);
            }
        }

        return { projections: parts.join(', '), parameters };
    }

    /**
     * Builds field projections for an RLS synthetic-row subquery (Create post-image and
     * Update post-image checks).
     *
     * Every non-virtual field is projected, null fields included: a filter referencing a
     * column the row leaves NULL must see SQL NULL, not a missing column (which fails to
     * bind with `Invalid column name` instead of evaluating). A bare `SELECT NULL AS Col` is
     * untyped and can evaluate differently from a real row, so nulls are emitted as
     * `CAST(NULL AS <sqltype>)` using the field's metadata-resolved type. An unresolvable
     * type fails the save (throw) rather than emitting an untyped NULL.
     */
    protected BuildRLSSyntheticRowProjections(
        entity: BaseEntity,
        entityInfo: EntityInfo,
        includeISAParentFields: boolean = false
    ): string {
        const parts: string[] = [];
        const fieldsToProject = this.collectSyntheticRowFields(entityInfo, includeISAParentFields);
        for (const field of fieldsToProject) {
            const val = this.resolveSyntheticRowFieldValue(entity, entityInfo, field);
            parts.push(`${this.renderRLSProjectionValue(field, val)} AS ${this.QuoteIdentifier(field.Name)}`);
        }
        return parts.join(', ');
    }

    /**
     * Renders one field value for the RLS synthetic row. Every branch either escapes or
     * validates: quoted values are `''`-escaped, booleans render as 1/0, and non-quoted
     * (numeric) values must parse as finite numbers — a non-numeric value in a numeric
     * field is rejected rather than interpolated raw (the same injection class as the
     * quoted branch, previously unhandled).
     */
    private renderRLSProjectionValue(field: EntityFieldInfo, val: unknown): string {
        if (val == null) {
            // Metadata records field types in SQL Server's vocabulary, so interpolating one raw
            // emits `CAST(NULL AS uniqueidentifier)` on PostgreSQL, where that type does not exist.
            // The statement throws — and because this is the RLS post-image gate, the caller gets a
            // type error in place of the row-scope rejection it was testing for: an authorization
            // decision surfacing as a SQL fault. Translate through the dialect, the same mapping
            // CodeGen and the converter use.
            //
            // Map from `field.Type` (the BASE type), NOT `field.SQLFullType`, which already has the
            // length formatted in as `nvarchar(50)`. `MapDataTypeToString` looks the base type up
            // and returns anything unrecognized UNCHANGED, so a full type string maps to itself and
            // the translation silently no-ops. `uniqueidentifier` carries no length and so maps
            // correctly either way — which is precisely how a half-fixed version of this passes a
            // spot check and still emits `CAST(NULL AS nvarchar(50))` on the very next field.
            const baseType = field.Type;
            if (!baseType || baseType.trim().length === 0) {
                throw new Error(
                    `Cannot build RLS row projection: field ${field.Name} has no resolvable SQL type for a typed NULL`
                );
            }
            // `field.Length` is the SYSTEM (byte) length from `sys.columns`, but
            // `MapDataTypeToString` takes a CHARACTER count — `RuntimeSchemaManager` calls it as
            // `('NVARCHAR', 200)` meaning 200 characters. `SQLFullType` knows the difference and
            // halves it for the n-types; passing the raw byte length instead DOUBLES every
            // `nvarchar`/`nchar` width. That is not cosmetic: SQL Server caps `NVARCHAR` at 4000,
            // and 119 fields in a stock database — including the shipped
            // `MJ: Conversation Detail Attachments.FileName` at 8000 — exceed it once doubled, so
            // the CAST becomes illegal and the RLS post-image gate throws on SQL SERVER: the exact
            // failure this change set out to remove from PostgreSQL, relocated to the primary
            // platform. `MaxLength` does the halving, but flattens the `-1` MAX sentinel to 0, so
            // the sentinel is passed through explicitly. `MaxLength` is also 0 for `binary`/`varbinary`,
            // whose length is a byte count, and SQL Server rejects `VARBINARY(0)`, so those keep
            // `field.Length`.
            const isBinary = /^(var)?binary$/i.test(baseType.trim());
            const charLength = field.Length === -1 || isBinary ? field.Length : field.MaxLength;
            // `getDialect()` is nullable on this base. Falling back to `SQLFullType` — the exact
            // string this used to emit — keeps SQL Server, whose vocabulary that already is,
            // byte-identical to its previous behaviour.
            const mapped = this.getDialect()?.MapDataTypeToString(baseType, charLength, field.Precision, field.Scale);
            return `CAST(NULL AS ${mapped ?? field.SQLFullType})`;
        }
        if (typeof val === 'boolean') {
            return val ? '1' : '0';
        }
        if (field.NeedsQuotes) {
            return `'${String(val).replace(/'/g, "''")}'`;
        }
        if (val instanceof Date) {
            return `'${val.toISOString().replace(/'/g, "''")}'`;
        }
        const num = typeof val === 'number' ? val : Number(String(val));
        if (!Number.isFinite(num)) {
            throw new Error(
                `Cannot build RLS projection: value for numeric field ${field.Name} does not parse as a number`
            );
        }
        return String(num);
    }

    /**************************************************************************/
    // GetDatasetByName — Shared Implementation
    /**************************************************************************/

    /**
     * Whether a dataset's reads run on the pool regardless of the ambient transaction. The
     * metadata dataset is read by a timer-driven refresh that is not part of any caller's unit of
     * work, so it must never land on a transaction's connection beside its COMMIT (#4514). Every
     * other dataset keeps joining the ambient transaction: a caller that writes and then loads a
     * dataset inside one transaction expects to see its own rows.
     *
     * {@link ProviderBase.RefreshWithinTransaction} is the exception: the caller owns the
     * transaction and is waiting for the reload, so the metadata reads join that transaction and
     * see the caller's uncommitted rows (MJ#4836).
     */
    protected datasetReadsOnPool(datasetName: string): boolean {
        return datasetName === GenericDatabaseProvider._mjMetadataDatasetName
            && !this.MetadataReadsJoinTransaction;
    }

    /**
     * Builds a parameter placeholder for parameterized queries.
     * Default: PG-style ($1, $2, ...). SQL Server overrides to @p0, @p1, etc.
     */
    public BuildParameterPlaceholder(index: number): string {
        return `$${index + 1}`;
    }

    /** An ItemFilter that is exactly `1=0` (spacing aside): the caller wants no rows from the item. */
    private static readonly _noRowItemFilter = /^\s*1\s*=\s*0\s*$/;

    /** Whether a dataset ItemFilter asks for no rows at all, so the item needs no read. */
    private static isNoRowItemFilter(filter: string | undefined): boolean {
        return !!filter && GenericDatabaseProvider._noRowItemFilter.test(filter);
    }

    /**
     * Resolves how one dataset item reads for the caller. A caller's ItemFilter must pass the same
     * denylist as a RunView ExtraFilter. With a context user, the item's entity must be readable by
     * that user and the user's effective read row filter applies. MJ_Metadata is exempt from the
     * user checks: every authenticated client loads it to learn the schema, including principals
     * (widget guests, magic-link sessions) whose roles hold no read grant on the metadata entities.
     */
    private resolveDatasetItemScope(
        datasetName: string,
        item: Record<string, unknown>,
        itemFilters: DatasetItemFilterType[] | undefined,
        contextUser: UserInfo | undefined,
    ): DatasetItemScope {
        const code = String(item['Code']);
        const whereClause = item['WhereClause'] ? String(item['WhereClause']) : '';
        const clientFilter = itemFilters?.find(f => f?.ItemCode === code)?.Filter ?? '';
        if (clientFilter && !this.ValidateUserProvidedSQLClause(clientFilter)) {
            return { Filter: '', RowFilter: '', Refusal: `Invalid ItemFilter for dataset item '${code}': contains one or more forbidden keywords` };
        }
        const filter = whereClause && clientFilter ? `${whereClause} AND (${clientFilter})` : (whereClause || clientFilter);
        const entityName = String(item['Entity']);
        // Decision A50 / Finding 801: unconditionally refuse server-only blind review store on Datasets
        // for every non-system caller (including Owner), regardless of CanRead grants.
        if (
            GenericDatabaseProvider.IsSystemOnlyDatasetEntity(entityName) &&
            (!contextUser || !WellKnownUserSource.Instance.IsSystemUser(contextUser))
        ) {
            const isD41 = entityName.trim().toLowerCase() === 'mj: ai agent proposal blind reviews';
            return {
                Filter: '',
                RowFilter: '',
                Refusal: isD41
                    ? `Access denied: ${entityName} is a server-only D41 blind-sample holdout store and cannot be read via Datasets by non-system callers (Decision A50).`
                    : `Access denied: ${entityName} is an internal server-only entity and cannot be read via Datasets by non-system callers.`,
            };
        }
        if (!contextUser || datasetName === GenericDatabaseProvider._mjMetadataDatasetName) {
            return { Filter: filter, RowFilter: '', Refusal: null };
        }

        const entity = this.EntityByName(entityName);
        if (!entity) {
            return { Filter: filter, RowFilter: '', Refusal: `Entity '${entityName}' of dataset item '${code}' not found in metadata` };
        }
        if (!entity.GetUserPermisions(contextUser)?.CanRead) {
            return { Filter: filter, RowFilter: '', Refusal: `User ${contextUser.Email} does not have read permissions on ${entity.Name}` };
        }
        const fieldSecurityRefusal = this.datasetItemFilterFieldSecurityRefusal(entity, clientFilter, contextUser);
        if (fieldSecurityRefusal) {
            return { Filter: filter, RowFilter: '', Refusal: fieldSecurityRefusal };
        }
        return { Filter: filter, RowFilter: entity.GetEffectiveRowFilterWhereClause(contextUser, EntityPermissionType.Read, ''), Refusal: null };
    }

    /**
     * Why a caller's ItemFilter is refused by the field-level security gate — the same gate every
     * RunView filter passes — or null when it may run. The item's stored WhereClause is
     * administrator-defined dataset metadata, not a predicate the caller chose, so it is not checked.
     */
    private datasetItemFilterFieldSecurityRefusal(entity: EntityInfo, clientFilter: string, contextUser: UserInfo): string | null {
        try {
            this.AssertClausesRespectFieldSecurityForEntity(entity, [clientFilter], contextUser);
            return null;
        } catch (e: unknown) {
            if (e instanceof Error && e.name === FieldSecurityError.ErrorName) {
                return e.message;
            }
            throw e;
        }
    }

    /**
     * The fields of a dataset item's entity the caller may not read, lowercased; empty when none,
     * when there is no caller, or for MJ_Metadata, which every principal loads to learn the schema.
     */
    private datasetItemDeniedFields(datasetName: string, entity: EntityInfo | undefined, contextUser: UserInfo | undefined): Set<string> {
        if (!entity || !contextUser || datasetName === GenericDatabaseProvider._mjMetadataDatasetName) {
            return new Set<string>();
        }
        const serverOnly = GetDeniedServerOnlyFields(entity.Name);
        if (!entity.EffectiveReadFieldSecurityApplies) {
            return new Set<string>(serverOnly);
        }
        const denied = entity.GetEffectiveDeniedReadFields(contextUser);
        return serverOnly.size > 0 ? new Set<string>([...denied, ...serverOnly]) : new Set<string>(denied);
    }

    /**
     * The error a failed dataset batch reports to the caller. When the caller is denied fields on
     * an item's entity and the database rejected a column that does not exist, every item reports
     * the field-security error a denied column gets instead, so the two cannot be told apart.
     */
    private datasetBatchErrorForCaller(
        batchError: string,
        items: Record<string, unknown>[],
        datasetName: string,
        contextUser: UserInfo | undefined,
    ): string {
        if (!contextUser || datasetName === GenericDatabaseProvider._mjMetadataDatasetName) {
            return batchError;
        }
        for (const item of items) {
            const converted = FieldSecuritySQLGate.ErrorForInvalidColumn(batchError, this.EntityByName(String(item['Entity'])), contextUser);
            if (converted) return converted.message;
        }
        return batchError;
    }

    /**
     * Dataset item rows as the caller may see them: denied columns removed, and Record Changes
     * payloads narrowed. Cached rows are shared and full width, so this always builds new rows
     * rather than narrowing the cached ones. MJ_Metadata is exempt for the reason given on
     * {@link datasetItemDeniedFields}.
     */
    private projectDatasetRowsForCaller(
        datasetName: string,
        entity: EntityInfo | undefined,
        rows: Record<string, unknown>[],
        contextUser: UserInfo | undefined,
    ): Record<string, unknown>[] {
        if (!entity || !contextUser || datasetName === GenericDatabaseProvider._mjMetadataDatasetName) {
            return rows;
        }
        const flsProjected = ProjectEntityValueRowsForUser(this, entity, rows, contextUser) ?? rows;
        const serverOnly = GetDeniedServerOnlyFields(entity.Name);
        if (serverOnly.size === 0) {
            return flsProjected;
        }
        return flsProjected.map((row) => {
            if (!row || typeof row !== 'object') {
                return row;
            }
            let copy: Record<string, unknown> | null = null;
            for (const key of Object.keys(row)) {
                if (serverOnly.has(key.trim().toLowerCase())) {
                    copy ??= { ...row };
                    delete copy[key];
                }
            }
            return copy ?? row;
        });
    }

    /**
     * The WHERE text for a dataset item: the caller's row filter AND'd with the item's filter. The
     * item's filter sits two parentheses deep because a client ItemFilter is screened inside one
     * level, so an OR it reaches by closing a parenthesis still cannot widen the row filter.
     */
    private datasetItemWhereClause(scope: DatasetItemScope): string {
        if (!scope.RowFilter) return scope.Filter;
        if (!scope.Filter) return scope.RowFilter;
        return `(${scope.RowFilter}) AND ((${scope.Filter}))`;
    }

    /**
     * Retrieves a dataset by name, executing all item queries via ExecuteSQLBatch
     * and aggregating results. Uses dialect-neutral quoting for all SQL construction.
     *
     * ExecuteSQLBatch gives SQL Server true multi-result-set batching automatically,
     * while PG (and the default) use parallel individual queries.
     *
     * An ItemFilter that fails the denylist refuses its item. With a context user, each item needs
     * CanRead on its entity and gets the user's read row filter (MJ_Metadata excepted). A refused
     * item runs no SQL and fails the dataset. An item whose ItemFilter is exactly `1=0` runs no SQL
     * either: it returns an empty, successful result.
     */
    protected override supportsNativeDatasetItemDelta(): boolean {
        return true;
    }

    public override async GetDatasetItemsByCode(
        datasetName: string,
        itemCodes: string[],
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
    ): Promise<DatasetResultType> {
        return this.GetDatasetByName(datasetName, itemFilters, contextUser, providerToUse, false, itemCodes);
    }

    public async GetDatasetByName(
        datasetName: string,
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
        forceRefresh?: boolean,
        itemCodes?: string[],
    ): Promise<DatasetResultType> {
        const provider = (providerToUse ?? this) as GenericDatabaseProvider;
        const schema = provider.MJCoreSchemaName;

        // Build metadata SQL with dialect-neutral quoting
        const sSQL = `SELECT di.*, ` +
            `e.${provider.QuoteIdentifier('BaseView')} AS ${provider.QuoteIdentifier('EntityBaseView')}, ` +
            `e.${provider.QuoteIdentifier('SchemaName')} AS ${provider.QuoteIdentifier('EntitySchemaName')}, ` +
            `di.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetItemUpdatedAt')}, ` +
            `d.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetUpdatedAt')} ` +
            `FROM ${provider.QuoteSchemaAndView(schema, 'vwDatasets')} d ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwDatasetItems')} di ON d.${provider.QuoteIdentifier('ID')} = di.${provider.QuoteIdentifier('DatasetID')} ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwEntities')} e ON di.${provider.QuoteIdentifier('EntityID')} = e.${provider.QuoteIdentifier('ID')} ` +
            `WHERE d.${provider.QuoteIdentifier('Name')} = ${provider.BuildParameterPlaceholder(0)}`;

        const readOptions: ExecuteSQLOptions = { ignoreAmbientTransaction: this.datasetReadsOnPool(datasetName) };
        let items = await provider.ExecuteSQL<Record<string, unknown>>(sSQL, [datasetName], readOptions, contextUser);

        if (!items || items.length === 0) {
            return {
                DatasetID: '',
                DatasetName: datasetName,
                Success: false,
                Status: 'No Dataset or Items found for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                Results: [],
            };
        }

        // Check before narrowing to a delta. A status entry has no item code,
        // so even a single requested item can have an ambiguous status.
        const repeated = GenericDatabaseProvider.RepeatedDatasetEntities(items, item => String(item['EntityID']));
        if (itemCodes && itemCodes.length > 0) {
            const wantedCodes = new Set(itemCodes.map((c) => c.trim().toLowerCase()).filter((c) => c.length > 0));
            const datasetIDForEmpty = String(items[0]['DatasetID'] ?? '');
            items = items.filter((item) => wantedCodes.has(String(item['Code'] ?? '').trim().toLowerCase()));
            if (items.length === 0) {
                return {
                    DatasetID: datasetIDForEmpty,
                    DatasetName: datasetName,
                    Success: true,
                    Status: 'Success',
                    LatestUpdateDate: new Date(0),
                    Results: [],
                };
            }
        }

        // Phase 1: Check LocalCacheManager for each item, build SQL only for cache misses
        // When forceRefresh is true (e.g. from a hard Refresh() call), skip the cache entirely
        // so we get fresh data from the database.
        const overallStart = performance.now();
        const cache = LocalCacheManager.Instance;
        const cacheAvailable = !forceRefresh && cache.IsInitialized && this.TrustLocalCacheCompletely;

        const errorResults: DatasetItemResultType[] = [];
        const cachedResults: DatasetItemResultType[] = [];
        // Items the caller asked for with a no-row ItemFilter: answered without a read.
        const noRowResults: DatasetItemResultType[] = [];
        const uncachedQueries: string[] = [];
        const uncachedItems: Record<string, unknown>[] = [];
        // Track fingerprints for uncached items so we can write-through after SQL
        const uncachedFingerprints: string[] = [];
        // Track per-entity mutation versions before SQL execution so an in-flight read does not
        // overwrite LocalCacheManager with pre-mutation rows if a save/delete lands mid-fetch.
        const uncachedMutationVersions: number[] = [];

        let cacheHitCount = 0;
        let cacheMissCount = 0;

        interface PreparedDatasetItem {
            item: Record<string, unknown>;
            entitySchemaName: string;
            entityBaseView: string;
            code: string;
            entityName: string;
            entityID: string;
            /** The item's entity, used to project rows for the caller. */
            itemEntity: EntityInfo | undefined;
            scope: DatasetItemScope;
            rowFilterKey: string | undefined;
            fingerprint: string;
            cached: CachedRunViewResult | null;
        }
        const preparedItems: PreparedDatasetItem[] = [];

        for (const item of items) {
            const entitySchemaName = String(item['EntitySchemaName'] ?? schema);
            const entityBaseView = String(item['EntityBaseView']);
            const code = String(item['Code']);
            const entityName = String(item['Entity']);
            const entityID = String(item['EntityID']);

            // External-data-source entities have no MJ base view — their data is proxied live and
            // can't be served through the dataset's batched MJ-DB SQL path. Fail loud for that item
            // rather than silently querying a non-existent (or wrongly same-named) local view.
            const itemEntity = this.EntityByName(entityName);
            if (itemEntity?.ExternalDataSourceID) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: `Dataset item '${code}' references external-data-source entity '${entityName}', which is not supported in datasets (its data is proxied live, not stored in MJ).`,
                    Success: false,
                });
                continue;
            }

            // The item's filter and the caller's row filter, or why it is refused. A refused item
            // never reaches the cache or the database.
            const scope = provider.resolveDatasetItemScope(datasetName, item, itemFilters, contextUser);
            if (scope.Refusal) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: scope.Refusal,
                    Success: false,
                });
                continue;
            }
            // An ItemFilter of exactly `1=0` asks for no rows, whatever the stored WhereClause or the
            // caller's row filter add to it, so the item is answered without a read. The scoped
            // metadata reload (ProviderBase.TryPartialMetadataReload) sends it for every item it does
            // not reload; each used to run its own empty SELECT, one pool connection apiece.
            if (GenericDatabaseProvider.isNoRowItemFilter(itemFilters?.find(f => f?.ItemCode === code)?.Filter)) {
                noRowResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: this.computeLatestUpdateDate([], String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt'), item),
                    Success: true,
                });
                continue;
            }
            // The row filter keys the slot, so one user's filtered rows are never served to another.
            const rowFilterKey = scope.RowFilter || undefined;
            const fingerprint = cacheAvailable && !repeated.Has(entityID)
                ? cache.GenerateRunViewFingerprint(
                    { EntityName: entityName, ExtraFilter: scope.Filter } as RunViewParams,
                    this.InstanceConnectionString,
                    rowFilterKey,
                    this.datasetDefinitionSegment(datasetName, code, item)
                )
                : '';
            preparedItems.push({
                item,
                entitySchemaName,
                entityBaseView,
                code,
                entityName,
                entityID,
                itemEntity,
                scope,
                rowFilterKey,
                fingerprint,
                cached: null,
            });
        }

        // Resolve every scope first. One storage read can then pipeline the
        // eligible slots, returning misses independently in definition order.
        if (cacheAvailable) {
            const eligible = preparedItems.filter(p => !!p.fingerprint);
            if (eligible.length === 1) {
                eligible[0].cached = await cache.GetRunViewResult(eligible[0].fingerprint);
            } else if (eligible.length > 1) {
                const hits = await cache.GetRunViewResults(eligible.map(p => p.fingerprint));
                for (const item of eligible) item.cached = hits.get(item.fingerprint) ?? null;
            }
        }

        // Reconcile cached dataset slots against live SQL status (GetDatasetStatusByName)
        // when status was recently fetched, when GetDatasetStatusByName is overridden/spied,
        // or when any cached item's verification TTL (ServerCacheVerificationTTLMs) has elapsed.
        let liveStatus: DatasetStatusResultType | undefined;
        if (cacheAvailable && preparedItems.some(p => p.cached !== null)) {
            const statusKey = this.buildDatasetStatusCacheKey(datasetName, itemFilters);
            const recorded = provider._lastDatasetStatusByName.get(statusKey) ?? this._lastDatasetStatusByName.get(statusKey);
            const isStatusMethodOverridden =
                this.GetDatasetStatusByName !== GenericDatabaseProvider.prototype.GetDatasetStatusByName ||
                provider.GetDatasetStatusByName !== GenericDatabaseProvider.prototype.GetDatasetStatusByName;
            const anyCachedExpired = preparedItems.some(p => {
                if (!p.cached) return false;
                const verifiedAt = p.cached.lastVerifiedAt ?? p.cached.cachedAt;
                return (
                    this.ServerCacheVerificationTTLMs <= 0 ||
                    (verifiedAt !== undefined && (Date.now() - verifiedAt) > this.ServerCacheVerificationTTLMs)
                );
            });

            if (
                isStatusMethodOverridden ||
                (anyCachedExpired && (!recorded || (Date.now() - recorded.timestamp) > this.ServerCacheVerificationTTLMs))
            ) {
                try {
                    const fetched = await provider.GetDatasetStatusByName(datasetName, itemFilters, contextUser, providerToUse);
                    if (fetched?.Success) {
                        liveStatus = fetched;
                    }
                } catch (statusErr) {
                    LogError(`GetDatasetByName("${datasetName}"): status verification failed: ${statusErr instanceof Error ? statusErr.message : String(statusErr)}`);
                }
            } else if (
                recorded?.status?.Success &&
                this.ServerCacheVerificationTTLMs > 0 &&
                (Date.now() - recorded.timestamp) <= this.ServerCacheVerificationTTLMs
            ) {
                liveStatus = recorded.status;
            }
        }

        const statusByEntityID = liveStatus?.Success && Array.isArray(liveStatus.EntityUpdateDates)
            ? IndexByUUID(liveStatus.EntityUpdateDates.filter(e => Boolean(e.EntityID)), e => e.EntityID)
            : null;
        const statusByEntityName = new Map<string, DatasetStatusResultType['EntityUpdateDates'][number]>();
        if (liveStatus?.Success && Array.isArray(liveStatus.EntityUpdateDates)) {
            for (const e of liveStatus.EntityUpdateDates) {
                if (e.EntityName) {
                    statusByEntityName.set(e.EntityName.trim().toLowerCase(), e);
                }
            }
        }

        for (const prepared of preparedItems) {
            const { item, entitySchemaName, entityBaseView, code, entityName, entityID, itemEntity, scope, fingerprint } = prepared;
            let cached = prepared.cached;

            if (cached) {
                const dateFieldToCheck = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');
                const latestUpdateDate = this.computeLatestUpdateDate(cached.results, dateFieldToCheck, item);

                if (liveStatus?.Success && Array.isArray(liveStatus.EntityUpdateDates)) {
                    const statusEntry = (entityID ? statusByEntityID?.Get(entityID) : undefined)
                        ?? statusByEntityName.get(entityName.trim().toLowerCase());
                    if (statusEntry) {
                        const rowCountMatches = cached.results.length === statusEntry.RowCount;
                        // Use the same item maximum we return on the wire. The slot's
                        // maxUpdatedAt can be a fallback clock or refer to a different
                        // field. A newer SQL stamp is significant even within one second.
                        const statusTime = statusEntry.UpdateDate ? new Date(statusEntry.UpdateDate).getTime() : 0;
                        const timestampMatches = !Number.isFinite(statusTime) || statusTime <= 0 ||
                            statusTime === latestUpdateDate.getTime();

                        if (!rowCountMatches || !timestampMatches) {
                            LogStatusEx({
                                message: `    ♻️ [Dataset RECONCILE-EVICT] "${datasetName}/${code}" (${entityName}) — cached slot (rows=${cached.results.length}) disagreed with SQL status (rows=${statusEntry.RowCount}); invalidating and re-fetching from SQL`,
                                verboseOnly: true,
                            });
                            await cache.InvalidateRunViewResult(fingerprint);
                            cached = null;
                        } else {
                            cache.TouchRunViewResultVerifiedAt(fingerprint);
                        }
                    }
                }

                if (cached) {
                    cacheHitCount++;
                    const materializedDatasetRows = await provider.MaterializeCachedRowsForCaller(
                        cached.results as Record<string, unknown>[],
                        itemEntity,
                        contextUser,
                        false,
                    );
                    cachedResults.push({
                        EntityID: entityID,
                        EntityName: entityName,
                        Code: code,
                        Results: this.projectDatasetRowsForCaller(datasetName, itemEntity, materializedDatasetRows, contextUser),
                        LatestUpdateDate: latestUpdateDate,
                        Success: true,
                    });
                    continue; // Skip SQL for this item
                }
            }

            // Cache miss (or invalidated stale slot) — validate columns and build SQL
            cacheMissCount++;
            // A caller denied fields never has them selected; such a narrowed read is not written to
            // the shared slot, which holds full-width rows for every caller.
            const deniedFields = this.datasetItemDeniedFields(datasetName, itemEntity, contextUser);
            const columns = provider.getColumnsForDatasetItem(item, datasetName, deniedFields);
            if (!columns) {
                errorResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: undefined,
                    Status: 'Invalid columns specified for dataset item',
                    Success: false,
                });
                continue;
            }

            const whereSQL = this.datasetItemWhereClause(scope);
            const filterSQL = whereSQL ? 'WHERE ' + whereSQL : '';
            uncachedQueries.push(`SELECT ${columns} FROM ${provider.QuoteSchemaAndView(entitySchemaName, entityBaseView)} ${filterSQL}`);
            uncachedItems.push(item);
            // A narrowed read (the caller is denied fields) is never written to the shared slot.
            uncachedFingerprints.push(deniedFields.size === 0 ? fingerprint : '');
            uncachedMutationVersions.push(provider.GetEntityMutationVersion(entityName));
        }

        // Phase 2: Execute SQL only for cache misses
        let batchResults: Record<string, unknown>[][] = [];
        // A batch that throws is a FAILED read, not an empty one. Falling through with empty
        // results made every uncached item report Success with zero rows, the dataset report
        // Success overall, and — for MJ_Metadata — GetAllMetadata replace a good metadata cache
        // with an empty one, after which every EntityByName in the process fails until restart.
        // One dropped connection during a background refresh did exactly that (#4486). The
        // error is carried on each affected item and on the dataset so callers can keep what
        // they already have.
        let batchError: string | null = null;
        if (uncachedQueries.length > 0) {
            try {
                batchResults = await provider.ExecuteSQLBatch(
                    uncachedQueries, undefined, { ignoreAmbientTransaction: readOptions.ignoreAmbientTransaction }, contextUser,
                );
            } catch (err) {
                batchError = err instanceof Error ? err.message : String(err);
                LogError(`GetDatasetByName("${datasetName}"): Batch execution failed: ${batchError}`);
                batchError = this.datasetBatchErrorForCaller(batchError, uncachedItems, datasetName, contextUser);
            }
        }

        // Phase 3: Process SQL results and write-through to cache
        const sqlResults: DatasetItemResultType[] = [];

        for (let i = 0; i < uncachedItems.length; i++) {
            const item = uncachedItems[i];
            const entityName = String(item['Entity']);
            const entityID = String(item['EntityID']);
            const code = String(item['Code']);
            const dateFieldToCheck = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');

            if (batchError !== null) {
                // Nothing is written through to the cache for a failed read: an empty slot
                // would be served as a genuine empty result until it expired.
                sqlResults.push({
                    EntityID: entityID,
                    EntityName: entityName,
                    Code: code,
                    Results: [],
                    LatestUpdateDate: new Date(0),
                    Success: false,
                    Status: batchError,
                });
                continue;
            }

            let itemData = batchResults[i] || [];
            // Binary columns become base64 whether or not the entity post-processing below runs —
            // at boot there is no context user, and a raw Buffer must never reach the metadata
            // cache or the wire (it serializes as {"type":"Buffer","data":[...]}).
            this.ConvertByteArrayValuesToBase64(itemData);

            // Post-process rows for encryption/datetime
            if (itemData.length > 0) {
                const entityInfo = provider.EntityByName(entityName);
                if (entityInfo && contextUser) {
                    itemData = await provider.PostProcessRows(itemData, entityInfo, contextUser);
                }
            }

            const latestUpdateDate = this.computeLatestUpdateDate(itemData, dateFieldToCheck, item);

            // Write-through: cache this result for future requests (including empty results),
            // unless the entity was mutated while ExecuteSQLBatch / PostProcessRows was in flight.
            const mutatedDuringFetch = provider.GetEntityMutationVersion(entityName) !== uncachedMutationVersions[i];
            if (cacheAvailable && uncachedFingerprints[i] && !mutatedDuringFetch) {
                const maxUpdatedAt = itemData.length > 0
                    ? this.extractMaxUpdatedAtFromRows(itemData, dateFieldToCheck)
                    : new Date(0).toISOString();
                const syntheticParams = { EntityName: entityName } as RunViewParams;
                // Every dataset's slots — MJ_Metadata's included — hold rows that later readers are
                // served (BaseEngine.Load hands item.Results to every engine subclass; the GraphQL
                // dataset resolver hands MJ_Metadata to every client), so they are frozen like any
                // RunView result. The metadata assembly copies the rows it writes to.
                await cache.SetRunViewResult(
                    uncachedFingerprints[i], syntheticParams,
                    provider.PrepareRowsForCacheStorage(itemData, provider.EntityByName(entityName)), maxUpdatedAt,
                    undefined, undefined, this
                );
            }

            sqlResults.push({
                EntityID: entityID,
                EntityName: entityName,
                Code: code,
                Results: this.projectDatasetRowsForCaller(datasetName, provider.EntityByName(entityName), itemData, contextUser),
                LatestUpdateDate: latestUpdateDate,
                Success: itemData !== null && itemData !== undefined,
            });
        }

        // Merge results: errors + no-row + cached + SQL (maintain original item order via code matching)
        const results: DatasetItemResultType[] = [];
        for (const item of items) {
            const code = String(item['Code']);
            const found = errorResults.find(r => r.Code === code)
                ?? noRowResults.find(r => r.Code === code)
                ?? cachedResults.find(r => r.Code === code)
                ?? sqlResults.find(r => r.Code === code);
            if (found) results.push(found);
        }

        const elapsedMs = (performance.now() - overallStart).toFixed(1);
        LogStatusEx({
            message: `📊 [Dataset] GetDatasetByName("${datasetName}"): ${cacheHitCount} cache hits, ${cacheMissCount} cache misses, ${errorResults.length} errors — ${elapsedMs}ms`,
            verboseOnly: true
        });

        // Aggregate results. A failed item fails the dataset, and its error becomes the
        // dataset's Status so the caller sees WHY rather than an empty success.
        const bSuccess = results.every(result => result.Success);
        const firstFailure = results.find(result => !result.Success);
        const latestUpdateDate = results.reduce(
            (acc, result) => {
                if (result?.LatestUpdateDate) {
                    const theDate = new Date(result.LatestUpdateDate);
                    if (theDate.getTime() > acc.getTime()) return theDate;
                }
                return acc;
            },
            new Date(0),
        );

        return {
            DatasetID: String(items[0]['DatasetID']),
            DatasetName: datasetName,
            Success: bSuccess,
            Status: bSuccess ? '' : (firstFailure?.Status ?? 'One or more dataset items failed to load'),
            LatestUpdateDate: latestUpdateDate,
            Results: results,
        };
    }

    /**************************************************************************/
    // GetDatasetStatusByName — Shared Implementation
    /**************************************************************************/

    /**
     * Retrieves status information for a dataset by name: per-entity row count and
     * latest update date. Uses ExecuteSQLBatch for per-item status queries.
     *
     * Items read with the same scope as {@link GetDatasetByName}. When any item is refused, the
     * status fails with the refusal and no status SQL runs.
     */
    public async GetDatasetStatusByName(
        datasetName: string,
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
    ): Promise<DatasetStatusResultType> {
        const overallStart = performance.now();
        const provider = (providerToUse ?? this) as GenericDatabaseProvider;
        const schema = provider.MJCoreSchemaName;

        // Only status needs this projection. Keep the item and dataset timestamps as
        // separate change floors, and read both the definition and aggregates live.
        const statusFields = ['DatasetID', 'EntityID', 'Entity', 'Code', 'WhereClause', 'DateFieldToCheck']
            .map(field => 'di.' + provider.QuoteIdentifier(field)).join(', ');
        const sSQL = `SELECT ${statusFields}, ` +
            `e.${provider.QuoteIdentifier('BaseView')} AS ${provider.QuoteIdentifier('EntityBaseView')}, ` +
            `e.${provider.QuoteIdentifier('SchemaName')} AS ${provider.QuoteIdentifier('EntitySchemaName')}, ` +
            `d.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetUpdatedAt')}, ` +
            `di.${provider.QuoteIdentifier('__mj_UpdatedAt')} AS ${provider.QuoteIdentifier('DatasetItemUpdatedAt')} ` +
            `FROM ${provider.QuoteSchemaAndView(schema, 'vwDatasets')} d ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwDatasetItems')} di ON d.${provider.QuoteIdentifier('ID')} = di.${provider.QuoteIdentifier('DatasetID')} ` +
            `INNER JOIN ${provider.QuoteSchemaAndView(schema, 'vwEntities')} e ON di.${provider.QuoteIdentifier('EntityID')} = e.${provider.QuoteIdentifier('ID')} ` +
            `WHERE d.${provider.QuoteIdentifier('Name')} = ${provider.BuildParameterPlaceholder(0)}`;

        const readOptions: ExecuteSQLOptions = { ignoreAmbientTransaction: this.datasetReadsOnPool(datasetName) };
        const items = await provider.ExecuteSQL<Record<string, unknown>>(
            sSQL, [datasetName], readOptions, contextUser,
        );

        if (!items || items.length === 0) {
            return {
                DatasetID: '',
                DatasetName: datasetName,
                Success: false,
                Status: 'No Dataset or Items found for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        // Status ALWAYS comes from SQL — never from cached dataset slots. This method is the
        // staleness ORACLE: RefreshIfNeeded/CheckToSeeIfRefreshNeeded compare its answer against
        // locally held metadata to decide whether that metadata is stale, and the client's
        // smart-cache checks ride it over the wire. Deriving the answer from the very cache whose
        // freshness is in question closes a loop: a slot the write path failed to maintain
        // reports itself current forever, and stale permission metadata is then served until
        // process restart (the FLS over-the-wire leak). The queries are cheap — one batched
        // MAX/COUNT aggregate per item — and the cache remains fully in play for the DATA reads
        // in GetDatasetByName.
        const updateDates: DatasetStatusEntityUpdateDateType[] = [];
        let overallLatestDate = new Date(1900, 1, 1);

        // Same scope as GetDatasetByName's data read — the stored item WhereClause, the caller's
        // ItemFilter and the caller's row filter — so status and data describe the same row set.
        // (Every shipped MJ_Metadata item has a NULL WhereClause and no row filter, so for
        // metadata this is an unfiltered aggregate.)
        const scopes = items.map(item => provider.resolveDatasetItemScope(datasetName, item, itemFilters, contextUser));
        const refusal = scopes.find(scope => scope.Refusal)?.Refusal;
        if (refusal) {
            return {
                DatasetID: String(items[0]['DatasetID']),
                DatasetName: datasetName,
                Success: false,
                Status: refusal,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        // Each aggregate is a separate result set. The aliases travel both in
        // the batch text and again in every result header. Keep them private:
        // callers still receive UpdateDate and RowCount below.
        const dateAlias = 'd';
        const countAlias = 'n';
        const queries: string[] = [];
        const itemMeta = items.map((item, index) => {
            const field = String(item['DateFieldToCheck'] ?? '__mj_UpdatedAt');
            const definition = GenericDatabaseProvider.datasetDefinitionTime(item);
            if (!Number.isFinite(definition)) throw new RangeError('Invalid dataset definition timestamp');
            const native = item['DatasetItemUpdatedAt'] instanceof Date || item['DatasetUpdatedAt'] instanceof Date;
            const common = { definition, native };
            // Scope checks have already succeeded for every item. Mirror the
            // data path only for its exact empty filter, never for a substring.
            const filter = itemFilters?.find(f => f?.ItemCode === item['Code'])?.Filter;
            if (GenericDatabaseProvider.isNoRowItemFilter(filter)) {
                return { ...common, query: -1 };
            }

            // Compare the definition in the same precision as the data path.
            // SQL CASE could round it to a custom column's coarser date type.
            const expression = `MAX(${provider.QuoteIdentifier(field)})`;
            const where = this.datasetItemWhereClause(scopes[index]);
            const view = provider.QuoteSchemaAndView(String(item['EntitySchemaName'] ?? schema), String(item['EntityBaseView']));
            const query = queries.length;
            queries.push(`SELECT ${expression} AS ${provider.QuoteIdentifier(dateAlias)}, ` +
                `COUNT(*) AS ${provider.QuoteIdentifier(countAlias)} FROM ${view}${where ? ' WHERE ' + where : ''}`);
            return { ...common, query };
        });

        let batchResults: Record<string, unknown>[][] = [];
        if (queries.length > 0) {
            try {
                batchResults = await provider.ExecuteSQLBatch(
                    queries, undefined, { ignoreAmbientTransaction: readOptions.ignoreAmbientTransaction }, contextUser,
                );
            } catch (err) {
                LogError(`GetDatasetStatusByName: Batch execution failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        for (let i = 0; i < itemMeta.length; i++) {
            const meta = itemMeta[i];
            const skipped = meta.query < 0;
            const result = batchResults[meta.query];
            if (!skipped && result?.length !== 1) break;
            const row = result?.[0];
            const rawDate = skipped ? null : row?.[dateAlias];
            const rawCount = skipped ? 0 : row?.[countAlias];
            // PostgreSQL returns COUNT(*) as a decimal string. Missing values
            // cannot establish freshness. A SQL NULL maximum is valid.
            const count = typeof rawCount === 'number' ? rawCount :
                typeof rawCount === 'bigint' || (typeof rawCount === 'string' && /^\d+$/.test(rawCount))
                    ? Number(rawCount) : NaN;
            if (!Number.isSafeInteger(count) || count < 0) break;
            const value = rawDate === null ? meta.definition : GenericDatabaseProvider.datasetTimestamp(rawDate);
            if (!Number.isFinite(value)) break;
            const updateDate = new Date(Math.max(value, meta.definition));
            if (datasetName === GenericDatabaseProvider._mjMetadataDatasetName &&
                (rawDate instanceof Date || (rawDate == null && meta.native))) {
                GenericDatabaseProvider.MarkNativeStatusDate(updateDate);
            }
            updateDates.push({
                EntityID: String(items[i]['EntityID']),
                EntityName: String(items[i]['Entity']),
                RowCount: count,
                UpdateDate: updateDate,
            });
            if (updateDate > overallLatestDate) overallLatestDate = updateDate;
        }

        const elapsedMs = (performance.now() - overallStart).toFixed(1);
        LogStatusEx({
            message: `📊 [Dataset Status] GetDatasetStatusByName("${datasetName}"): ${queries.length} SQL status queries — ${elapsedMs}ms`,
            verboseOnly: true
        });

        if (batchResults.length !== queries.length || updateDates.length !== items.length) {
            return {
                DatasetID: String(items[0]['DatasetID']),
                DatasetName: datasetName,
                Success: false,
                Status: 'Incomplete update dates for DatasetName: ' + datasetName,
                LatestUpdateDate: new Date(0),
                EntityUpdateDates: [],
            };
        }

        const statusResult: DatasetStatusResultType = {
            DatasetID: String(items[0]['DatasetID']),
            DatasetName: datasetName,
            Success: true,
            Status: '',
            LatestUpdateDate: overallLatestDate,
            EntityUpdateDates: updateDates,
        };
        const statusKey = this.buildDatasetStatusCacheKey(datasetName, itemFilters);
        const now = Date.now();
        this._lastDatasetStatusByName.set(statusKey, { status: statusResult, timestamp: now });
        provider._lastDatasetStatusByName.set(statusKey, { status: statusResult, timestamp: now });
        return statusResult;
    }

    /**
     * Builds the lookup key for {@link _lastDatasetStatusByName} from dataset name and item filters.
     */
    private buildDatasetStatusCacheKey(datasetName: string, itemFilters?: DatasetItemFilterType[]): string {
        return `${datasetName}::${this.ConvertItemFiltersToUniqueKey(itemFilters ?? [])}`;
    }

    /**************************************************************************/
    // getColumnsForDatasetItem — Column Validation
    /**************************************************************************/

    /**
     * Validates columns for a dataset item and returns the column list string.
     * Returns null if columns are invalid.
     *
     * An item that names no columns selects every column EXCEPT binary ones, matching RunView's
     * default (binary columns are large and rarely wanted; see guides/BINARY_FIELDS_GUIDE.md). A
     * binary column can still be named explicitly. When the entity's metadata is not loaded yet —
     * the first `MJ_Metadata` read at boot — the item falls back to `*`, and the rows' byte arrays
     * are converted to base64 by the caller.
     *
     * `deniedFields` (lowercased) are the columns the caller may not read. They are never
     * selected: a named one is dropped, and an item that names none selects every readable column.
     */
    protected getColumnsForDatasetItem(item: Record<string, unknown>, datasetName: string, deniedFields?: Set<string>): string | null {
        const specifiedColumns = item['Columns'] ? String(item['Columns']).split(',').map(col => col.trim()) : [];
        const entity = this.EntityByID(item['EntityID'] as string);
        const denied = deniedFields ?? new Set<string>();
        if (specifiedColumns.length === 0) {
            if (entity && denied.size > 0) {
                return this.readableDatasetColumns(entity.Fields.filter(f => !f.IsBinaryFieldType).map(f => f.Name), entity, denied);
            }
            if (entity?.HasBinaryFields) {
                return entity.Fields.filter(f => !f.IsBinaryFieldType).map(f => this.QuoteIdentifier(f.Name)).join(',');
            }
            return '*';
        }
        if (!entity && this.Entities.length > 0) {
            LogError(`Entity not found for dataset item ${item['Code']} in dataset ${datasetName}`);
            return null;
        }
        if (entity) {
            const invalidColumns = specifiedColumns.filter(col => !entity.FieldByName(col));
            if (invalidColumns.length > 0) {
                LogError(`Invalid columns specified for dataset item ${item['Code']} in dataset ${datasetName}: ${invalidColumns.join(', ')}`);
                return null;
            }
        }
        // Ensure DateFieldToCheck is included
        const dateField = item['DateFieldToCheck'] ? String(item['DateFieldToCheck']).trim() : '';
        if (dateField.length > 0 && specifiedColumns.indexOf(dateField) === -1) {
            if (!entity || entity.FieldByName(dateField))
                specifiedColumns.push(dateField);
        }
        if (entity && denied.size > 0) {
            return this.readableDatasetColumns(specifiedColumns, entity, denied);
        }
        return specifiedColumns.map(col => this.QuoteIdentifier(col.trim())).join(',');
    }

    /**
     * `columns` without the denied ones, quoted and joined. When every one is denied, the primary
     * key columns are selected instead, which are never denied, so the read still has a shape.
     */
    private readableDatasetColumns(columns: string[], entity: EntityInfo, denied: Set<string>): string {
        const readable = columns.filter(col => !denied.has(col.trim().toLowerCase()));
        const selected = readable.length > 0 ? readable : entity.PrimaryKeys.map(pk => pk.Name);
        return selected.map(col => this.QuoteIdentifier(col.trim())).join(',');
    }

    /**************************************************************************/
    // Dataset Cache Helpers
    /**************************************************************************/

    /**
     * Key namespace for a dataset item's cached rows.
     *
     * Dataset items are cached through the same fingerprint builder ordinary RunViews use, with
     * only `{ EntityName, ExtraFilter }` — and every shipped item has a NULL `WhereClause`, so
     * without this segment a dataset item and a plain unfiltered read of the same entity produce
     * an IDENTICAL key and share one slot. That leaks the `MJ_Metadata` scaffolding exemption
     * (deliberately unfrozen rows) to ordinary callers of `MJ: Entities` / `MJ: Entity Fields`,
     * and lets an ordinary read repopulate an evicted slot FROZEN, which then breaks the next
     * metadata refresh.
     *
     * Keyed by dataset + item code so two items over the same entity also stay distinct.
     * Callers must use this on the read, the write-through, and the status paths alike — the
     * three must agree or dataset reads stop finding dataset writes.
     */
    protected datasetCacheSegment(datasetName: string, itemCode: string): string {
        return `${datasetName}/${itemCode}`;
    }

    /** A definition edit changes the rows belonging in a slot. Applying today's
     * definition timestamp to yesterday's projection would certify stale rows.
     * Include both dates independently and keep column names out of key delimiters. */
    protected datasetDefinitionSegment(datasetName: string, code: string, item: Record<string, unknown>): string {
        const version = JSON.stringify([
            GenericDatabaseProvider.datasetTimestamp(item['DatasetUpdatedAt']),
            GenericDatabaseProvider.datasetTimestamp(item['DatasetItemUpdatedAt']),
            item['Columns'] ?? null,
            item['DateFieldToCheck'] ?? '__mj_UpdatedAt',
        ]);
        return this.datasetCacheSegment(datasetName, code) + '/' + encodeURIComponent(version);
    }

    /** The status SQL floor and the data path must agree even after a Redis round trip. */
    private static datasetDefinitionTime(item: Record<string, unknown>): number {
        return Math.max(
            GenericDatabaseProvider.datasetTimestamp(item['DatasetItemUpdatedAt']),
            GenericDatabaseProvider.datasetTimestamp(item['DatasetUpdatedAt'])
        );
    }

    /** String(Date) discards milliseconds. Retain them for same-second writes and
     * consistent headers across SQL, local hits and Redis ISO strings. Keep custom coercions. */
    private static datasetTimestamp(value: unknown): number {
        if (value instanceof Date && Object.getPrototypeOf(value) === Date.prototype &&
            !Object.prototype.hasOwnProperty.call(value, Symbol.toPrimitive) &&
            !Object.prototype.hasOwnProperty.call(value, 'toString')) {
            return Date.prototype.getTime.call(value);
        }
        return Date.parse(String(value));
    }

    /**
     * Computes the latest update date for a dataset item from its result rows and dataset metadata.
     * Used by both the cache-hit and cache-miss paths in GetDatasetByName.
     * @param rows - The result rows (from cache or SQL). `readonly` because cache-hit callers
     *               pass the cache's shared, frozen rows; this method only scans them.
     * @param dateFieldToCheck - The field name to scan for latest date
     * @param item - The dataset item metadata row (contains DatasetItemUpdatedAt, DatasetUpdatedAt)
     * @returns The latest date across all rows and dataset metadata
     */
    protected computeLatestUpdateDate(
        rows: unknown[],
        dateFieldToCheck: string,
        item: Record<string, unknown>
    ): Date {
        // Preserve the existing floor when either definition timestamp is invalid.
        const definitionTime = GenericDatabaseProvider.datasetDefinitionTime(item);
        let latest = new Date(1900, 1, 1).getTime();
        if (definitionTime > latest) latest = definitionTime;
        for (const row of rows ?? []) {
            const value = (row as Record<string, unknown>)[dateFieldToCheck];
            if (!value) continue;
            const time = GenericDatabaseProvider.datasetTimestamp(value);
            if (time > latest) latest = time;
        }
        return new Date(latest);
    }

    /**
     * Extracts the MAX value of a specified date field from result rows as an ISO string.
     * Used for write-through caching of dataset item results.
     * @param rows - The result rows
     * @param dateFieldToCheck - The field name to scan
     * @returns ISO string of the max date, or current time if no dates found
     */
    protected extractMaxUpdatedAtFromRows(rows: unknown[], dateFieldToCheck: string): string {
        let maxDate: Date | null = null;
        for (const row of rows) {
            const record = row as Record<string, unknown>;
            const val = record[dateFieldToCheck];
            if (val) {
                const d = val instanceof Date ? val : new Date(val as string);
                if (!isNaN(d.getTime()) && (!maxDate || d > maxDate)) {
                    maxDate = d;
                }
            }
        }
        return maxDate ? maxDate.toISOString() : new Date().toISOString();
    }

    /**
     * Server-side semantic ranking pass for {@link ProviderBase.SearchEntity}
     * (and, by extension, the batched {@link ProviderBase.SearchEntities}).
     *
     * The query embedding MUST be generated with the same model that produced
     * the indexed vectors — otherwise cosine scores compare apples to oranges
     * and rankings are garbage. We look up the EntityDocument's `AIModelID` via
     * `AIEngine.Models` to recover the driver class / APIName and call
     * `EmbedText(model, text)` directly. If the EntityDocument does not specify
     * a model (or the model isn't loaded) we fall back to
     * `EmbedTextLocal` (the default local model) only as a last resort. The search
     * text is embedded as a query (`inputType: 'query'`). The index's
     * `VectorIndex.Dimensions` is not passed, so this pass assumes an index stored at
     * the model's native size.
     *
     * Vector ranking runs against the in-process `SimpleVectorServiceProvider`,
     * which rehydrates the vector pool for `entityDocumentId` from
     * `MJ: Entity Record Documents.VectorJSON` rows.
     *
     * Failures (no embedding model available, vector index miss) degrade to an
     * empty result set so hybrid mode can still surface lexical matches.
     */
    protected override async searchEntitiesSemanticPass(
        entityDocumentId: string,
        searchText: string,
        overFetch: number,
        embeddingAIModelId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<ScoredCandidate[]> {
        // Ensure AIEngine is loaded so Models / EmbedText are usable. Config()
        // is a no-op when already initialized — safe to call on every search.
        try {
            await AIEngine.Instance.Config(false, contextUser);
        } catch (e) {
            LogError(`searchEntitiesSemanticPass: AIEngine.Config failed: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }

        const vectorProvider = new SimpleVectorServiceProvider();
        let queryVector: number[] | null = null;
        try {
            if (embeddingAIModelId) {
                const model = AIEngine.Instance.Models.find(m => UUIDsEqual(m.ID, embeddingAIModelId));
                if (!model) {
                    LogError(`searchEntitiesSemanticPass: EntityDocument AIModelID="${embeddingAIModelId}" not found in AIEngine.Models. Index/query model mismatch is likely — refusing to fall back silently.`);
                    return [];
                }
                // The index depends on the resolved document and user, not the query vector.
                // Overlap the cold read with inference, keeping both inside the requested search.
                const [result, ready] = await Promise.all([
                    AIEngine.Instance.EmbedText(model, searchText, undefined, { inputType: 'query' }),
                    contextUser ? vectorProvider.PrepareIndex(entityDocumentId, contextUser) : true,
                ]);
                if (!ready) return [];
                queryVector = result?.vector ?? null;
            } else {
                // No model on the EntityDocument — last-resort fallback to the
                // highest-power local embedder. Logged because this path means
                // indexing-time and query-time models can diverge.
                LogError(`searchEntitiesSemanticPass: no AIModelID on EntityDocument "${entityDocumentId}"; falling back to the default local embedding model. Index/query mismatch possible.`);
                const embed = await AIEngine.Instance.EmbedTextLocal(searchText, { inputType: 'query' });
                queryVector = embed?.result?.vector ?? null;
            }
        } catch (e) {
            LogError(`searchEntitiesSemanticPass: query embedding or index preparation failed: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }
        if (!queryVector) return [];

        const result = await vectorProvider.QueryIndex(
            { id: entityDocumentId, vector: queryVector, topK: overFetch },
            contextUser
        );
        if (!result.success) return [];

        const data = result.data as { matches?: Array<{ id: string; score: number; metadata?: Record<string, unknown> }> } | null;
        const matches = data?.matches ?? [];

        const out: ScoredCandidate[] = [];
        const seenRecordIds = new Set<string>();
        for (const m of matches) {
            const recordId = String(m.metadata?.['RecordID'] ?? '');
            if (!recordId) continue;
            const normalizedKey = recordId.toLowerCase();
            if (seenRecordIds.has(normalizedKey)) continue;
            seenRecordIds.add(normalizedKey);
            out.push({
                ID: recordId,
                Score: m.score,
                Metadata: { entityRecordDocumentId: m.id },
            });
        }
        return out;
    }

    // ─── Nested transactions ─────────────────────────────────────────
    //
    // Depth 1 = physical BEGIN. Depth 2+ = a dialect savepoint on that same
    // transaction. Nested begin with no physical TX is corruption, not a
    // chance to start a second physical TX (that commits inner work after the
    // outer transaction was already aborted).

    private _transactionDepth = 0;
    private _savepointCounter = 0;
    private _savepointStack: string[] = [];
    /** Physical handle is gone but outer frames still must settle. Queued nested begins must not become outermost. */
    private _doomed = false;
    /**
     * Set when an outermost commit failed and the physical handle was already abandoned (rolled
     * back) on the way out. A caller's own rollback in its catch block then finds no transaction —
     * which is the CORRECT state, not a second failure — so that rollback is a no-op instead of
     * throwing 'No active transaction to rollback' on top of the real error (#4447).
     */
    private _abandonedByFailedCommit = false;
    /**
     * Work waiting for the outermost commit (see {@link RunAfterCommit}). `Depth` is the frame that
     * currently owns the entry: a savepoint rollback drops the entries its frame owns, a savepoint
     * release hands them to the enclosing frame.
     */
    private _postCommitTasks: PostCommitEntry[] = [];
    /** Identity of each open frame and the fate of recent transactions, for {@link PostCommitToken}s. */
    private readonly _frameTracker = new TransactionFrameTracker();
    /** Which async scope the open transaction belongs to (#4786). See {@link IsCallerInAmbientTransaction}. */
    private readonly _affinity = new TransactionAffinity();
    /** Epoch whose foreign join was already reported, so a transaction reports at most one (#4786). */
    private _foreignJoinReportedEpoch: number | null = null;

    protected override get CurrentTransactionDepth(): number {
        return this._transactionDepth;
    }

    /** Copy of the savepoint stack, outermost first. */
    public get SavepointStack(): string[] {
        return [...this._savepointStack];
    }

    /** @deprecated Use {@link SavepointStack}. */
    public get savepointStack(): string[] {
        return this.SavepointStack;
    }

    /** True after the ambient physical TX was abandoned and frames are still settling. */
    protected get IsDoomed(): boolean {
        return this._doomed;
    }

    /**
     * A debounced metadata refresh is timer-driven, so it can fire at any point of a caller's
     * unit of work — including the microtask window while the ambient transaction is being
     * committed. Joining that transaction puts the metadata batch on the transaction's single
     * connection alongside the COMMIT, which tedious rejects (EINVALIDSTATE) or drops (ECLOSE)
     * once the handle is torn down, and a transactional query is deliberately never retried.
     * Metadata reads are not part of anyone's unit of work, so wait for the transaction to end
     * before starting one (#4486).
     *
     * Under scope affinity (#4786) the timer inherits the membership of the code that scheduled it
     * (re-arms included), so the refresh can only ever join the transaction whose scope scheduled
     * it — and only if that transaction is still open when the batch is issued, several round trips
     * after this check ran. It never joins a transaction someone else begins later. That remaining
     * window is harmless to the process — the batch fails, the dataset reports it, and the loaded
     * metadata stays — but the refresh itself is lost until the next member write. The check is
     * instance-wide, so an unrelated transaction also defers the refresh. Running the metadata
     * batch on the pool regardless of the ambient transaction is #4514 (alongside #4454, the
     * commit-side half of the same window).
     */
    protected override get MetadataMemberRefreshMustWait(): boolean {
        return this.CurrentTransactionDepth > 0 || this.HasPhysicalTransaction;
    }

    /**
     * Unlike {@link MetadataMemberRefreshMustWait} (which defers a local member-entity write until
     * that transaction commits), a peer metadata notice comes from another server whose write has
     * already committed and persisted its snapshot to the shared cache. Because
     * {@link datasetReadsOnPool} runs `MJ_Metadata` status and dataset reads on the connection pool
     * (`ignoreAmbientTransaction: true`) whenever {@link MetadataReadsJoinTransaction} is false, an
     * unrelated local transaction on the global provider (such as a scheduled job saving
     * `MJ: Entity Record Documents`) must not defer adopting a peer's metadata update.
     */
    protected override get PeerMetadataNoticeMustWait(): boolean {
        return this.MetadataReadsJoinTransaction && this.MetadataMemberRefreshMustWait;
    }

    /**
     * Throw if a statement from a member of the ambient transaction would run on the pool while its
     * frames are still open after a server abort. Keyed on `_doomed`, not "depth > 0 with no handle"
     * — outermost begin has depth 1 before the handle is published, and concurrent reads on SQL
     * Server legitimately use the pool in that window. Callers outside the transaction's scope
     * (see {@link IsCallerInAmbientTransaction}) do not use its handle, so a subclass should apply
     * this check only to members' statements.
     */
    protected AssertAmbientTransactionUsable(): void {
        if (this._doomed) {
            throw new DoomedTransactionError(
                `SQL issued at depth ${this._transactionDepth} while the ambient transaction is doomed would autocommit on the pool`,
            );
        }
    }

    /**
     * Whether the calling async scope is part of this provider's ambient transaction (#4786). A shared
     * provider's open transaction belongs to the scope that began it and its descendants; every other
     * caller must run on the pool, as if no transaction were open. Subclasses consult this — not merely
     * "is a handle open" — before routing a statement to the transaction handle.
     */
    protected override IsCallerInAmbientTransaction(): boolean {
        return this._affinity.IsCallerMember;
    }

    /** See {@link IEntityDataProvider.RunOutsideAmbientTransaction}: `fn` runs with no membership in this provider's transaction. */
    public RunOutsideAmbientTransaction<T>(fn: () => Promise<T>): Promise<T> {
        return this._affinity.RunDetached(fn);
    }

    /** Members of the open transaction share RunViews only with each other (see {@link ProviderBase.RunViewDedupScope}). */
    protected override get RunViewDedupScope(): string {
        return this.IsCallerInAmbientTransaction() ? `tx:${this._affinity.CurrentEpoch}` : '';
    }

    /**
     * True when the driver has a begun physical transaction object.
     * Must be truthful: a published-but-unbegun handle is a poison state.
     */
    protected abstract get HasPhysicalTransaction(): boolean;

    /**
     * Outermost BEGIN. Publish the driver object only after it has begun.
     * Must not call public Begin/Commit/Rollback (the mutex is not reentrant).
     */
    protected abstract BeginPhysicalTransaction(): Promise<void>;

    /**
     * Outermost COMMIT. Release the driver object in `finally` even if commit rejects.
     * Must not call public Begin/Commit/Rollback.
     */
    protected abstract CommitPhysicalTransaction(): Promise<void>;

    /**
     * Outermost ROLLBACK. Release the driver object in `finally` even if rollback rejects.
     * Must not call public Begin/Commit/Rollback.
     */
    protected abstract RollbackPhysicalTransaction(): Promise<void>;

    /**
     * Drop a dead physical handle without going through public RollbackTransaction.
     * Default is RollbackPhysicalTransaction if one is open. Subclasses override
     * to unpublish even when the driver rollback itself rejects (EABORT).
     */
    protected async AbandonPhysicalTransaction(): Promise<void> {
        if (!this.HasPhysicalTransaction) {
            return;
        }
        try {
            await this.RollbackPhysicalTransaction();
        } catch (e) {
            LogError('AbandonPhysicalTransaction: rollback of doomed handle failed', undefined, e);
        }
    }

    protected SavepointName(n: number): string {
        return `SavePoint_${n}`;
    }

    private _txMutex: Promise<void> = Promise.resolve();

    /** Serialize begin/commit/rollback so depth/stack mutations cannot interleave. */
    protected async WithTransactionLock<T>(fn: () => Promise<T>): Promise<T> {
        const previous = this._txMutex;
        let release!: () => void;
        this._txMutex = new Promise<void>((resolve) => { release = resolve; });
        try {
            await previous;
            return await fn();
        } finally {
            release();
        }
    }

    /**
     * Queue `task` until the outermost commit of the caller's transaction, or start it now when
     * there is none. See {@link DatabaseProviderBase.RunAfterCommit} for the contract. Work
     * registered by a caller outside the open transaction's scope (#4786) is not tied to that
     * transaction: it starts now, detached, on the pool, whether or not that transaction is open.
     *
     * - Queued tasks run once, in registration order, after the outermost commit succeeds and the
     *   transaction lock is released — so a task may begin its own transaction. The committer
     *   awaits them; a failing task is logged and does not stop later tasks or reject the commit.
     * - Outermost rollback, a failed commit, a doomed/abandoned handle, and
     *   {@link ResetTransactionState} discard the queue.
     * - A savepoint release keeps its tasks (they now belong to the enclosing frame); a savepoint
     *   rollback discards only the tasks registered inside that savepoint.
     * - With a `token`, the task follows the transaction the token was captured in: it runs once
     *   that transaction has committed; it is dropped if that transaction, or any savepoint the
     *   token was captured in, rolled back — including a savepoint rolled back inside a transaction
     *   that went on to commit — or if the token matches nothing this provider knows; otherwise it
     *   is queued at the deepest captured frame that is still open. A token captured outside any
     *   transaction always runs.
     * - "Starts now" means fire-and-forget under {@link TransactionAffinity.RunDetached}: the task is
     *   in no transaction on this provider (its statements run on the pool), the caller never awaits
     *   it, and a `BeginTransaction` in the task's synchronous prefix stays in the task's own scope.
     *   If the task begins a transaction while another is open on this instance, it joins that one as
     *   a savepoint (logged) — a task that needs its own transaction belongs on an independent instance.
     */
    private bindTaskToCurrentRLSIdentity(task: PostCommitTask): PostCommitTask {
        const capturedUser = RLSSessionContext.Instance.GetAmbientUser();
        return () => RLSSessionContext.Instance.RunWithUser(capturedUser, task);
    }

    public override RunAfterCommit(task: PostCommitTask, description: string = 'post-commit task', token?: PostCommitToken): void {
        const boundTask = this.bindTaskToCurrentRLSIdentity(task);
        if (token) {
            this.registerPostCommitTaskWithToken(boundTask, description, token);
            return;
        }
        if (!this.IsCallerInAmbientTransaction()) {
            // No transaction open, or not the caller's: either way the task is not tied to one.
            this.runDetachedTask(boundTask, description);
            return;
        }
        this._postCommitTasks.push({ Task: boundTask, Description: description, Depth: this._transactionDepth });
    }

    /**
     * Savepoint- and token-aware coalesced post-commit scheduling.
     *
     * Entries recorded inside an open transaction retain their owning depth so savepoint rollbacks
     * drop rolled-back registrations without touching earlier frames' registrations under the same
     * key; surviving entries deduplicate once at outermost commit (`'last-wins'` or `'first-wins'`).
     */
    public override ScheduleAfterCommit(
        coalesceKey: string,
        task: PostCommitTask,
        description: string = 'post-commit task',
        token?: PostCommitToken,
        mode: PostCommitCoalesceMode = 'last-wins',
    ): void {
        if (!coalesceKey) {
            this.RunAfterCommit(task, description, token);
            return;
        }
        const boundTask = this.bindTaskToCurrentRLSIdentity(task);
        if (token) {
            this.registerPostCommitTaskWithToken(boundTask, description, token, coalesceKey, mode);
            return;
        }
        if (!this.IsCallerInAmbientTransaction()) {
            this.EnqueueDetachedCoalescedTask(coalesceKey, boundTask, description, mode);
            return;
        }
        this._postCommitTasks.push({
            Task: boundTask,
            Description: description,
            Depth: this._transactionDepth,
            CoalesceKey: coalesceKey,
            CoalesceMode: mode,
        });
    }

    protected override ExecuteDetachedPostCommitTask(task: PostCommitTask, description: string): void {
        this.runDetachedTask(task, description);
    }

    /**
     * Snapshot of the caller's transaction frames. Synchronous, and never `undefined` on this
     * provider: outside a transaction it returns a token whose epoch is `null`, which says the work
     * is already durable rather than saying nothing. See
     * {@link DatabaseProviderBase.CapturePostCommitToken}. Work registered by a caller outside the
     * open transaction's scope (#4786) is not tied to that transaction, so such a caller gets the
     * same `null`-epoch token.
     */
    public override CapturePostCommitToken(): PostCommitToken {
        if (!this.IsCallerInAmbientTransaction()) {
            return { Epoch: null, FrameIds: [] };
        }
        return this._frameTracker.Capture();
    }

    private registerPostCommitTaskWithToken(
        task: PostCommitTask,
        description: string,
        token: PostCommitToken,
        coalesceKey?: string,
        coalesceMode?: PostCommitCoalesceMode,
    ): void {
        const resolution = this._frameTracker.Resolve(token, this._doomed);
        switch (resolution.Kind) {
            case 'run':
                if (coalesceKey) {
                    this.EnqueueDetachedCoalescedTask(coalesceKey, task, description, coalesceMode ?? 'last-wins');
                } else {
                    this.runDetachedTask(task, description);
                }
                return;
            case 'queue':
                this._postCommitTasks.push({
                    Task: task,
                    Description: description,
                    Depth: resolution.Depth,
                    ...(coalesceKey ? { CoalesceKey: coalesceKey, CoalesceMode: coalesceMode ?? 'last-wins' } : {}),
                });
                return;
            case 'drop':
                if (resolution.Unknown) {
                    // Not a rollback: durable work is being dropped because its transaction cannot be
                    // identified. That is data loss, so it must not read as routine housekeeping.
                    LogError(`Dropped post-commit task '${description}': ${resolution.Reason}`);
                } else {
                    LogStatus(`Dropped post-commit task '${description}': ${resolution.Reason}`);
                }
                return;
        }
    }

    /** Number of tasks waiting for the outermost commit. */
    public get PendingPostCommitTaskCount(): number {
        return this._postCommitTasks.length;
    }

    /**
     * @deprecated Always 0. Post-commit work not tied to the caller's transaction used to be held
     * until this provider went idle; with scope affinity (#4786) it starts immediately on the pool, so
     * there is no idle queue left to count. Kept for one release.
     */
    public get PendingIdlePostCommitTaskCount(): number {
        return 0;
    }

    /**
     * Start work that is not tied to the caller's transaction now, fire-and-forget; never throws.
     * Detached so it is in no transaction on this provider — its statements run on the pool, even
     * while an unrelated transaction is open — and so a begin in its synchronous prefix cannot make
     * the caller a member (see {@link TransactionAffinity.Claim}).
     */
    private runDetachedTask(task: PostCommitTask, description: string): void {
        void this._affinity.RunDetached(() => this.RunPostCommitTaskSafely(task, description));
    }

    /** Run tasks detached from a committed transaction, one at a time, in order. Never throws. */
    private async runPostCommitTasks(tasks: PostCommitEntry[]): Promise<void> {
        const effectiveTasks = this.coalescePostCommitTasks(tasks);
        if (effectiveTasks.length === 0) {
            return;
        }
        LogStatus(`Running ${effectiveTasks.length} post-commit task(s) after transaction commit`);
        for (const entry of effectiveTasks) {
            // Detached from the committer's (now stale) membership explicitly, not merely by epoch mismatch.
            await this._affinity.RunDetached(() => this.RunPostCommitTaskSafely(entry.Task, entry.Description));
        }
    }

    /** Deduplicates entries sharing a `CoalesceKey` after savepoint rollbacks have already been pruned. */
    private coalescePostCommitTasks(tasks: PostCommitEntry[]): PostCommitEntry[] {
        let hasCoalesced = false;
        const winnerIndex = new Map<string, number>();
        for (let i = 0; i < tasks.length; i++) {
            const entry = tasks[i];
            if (!entry.CoalesceKey) {
                continue;
            }
            hasCoalesced = true;
            if ((entry.CoalesceMode ?? 'last-wins') === 'first-wins') {
                if (!winnerIndex.has(entry.CoalesceKey)) {
                    winnerIndex.set(entry.CoalesceKey, i);
                }
            } else {
                winnerIndex.set(entry.CoalesceKey, i);
            }
        }
        if (!hasCoalesced) {
            return tasks;
        }
        return tasks.filter((entry, idx) => !entry.CoalesceKey || winnerIndex.get(entry.CoalesceKey) === idx);
    }

    /** Detach the whole queue (outermost commit succeeded). */
    private takePostCommitTasks(): PostCommitEntry[] {
        const tasks = this._postCommitTasks;
        this._postCommitTasks = [];
        return tasks;
    }

    /** Drop every task owned by `depth` or deeper; they belonged to work that will never commit. */
    private discardPostCommitTasks(depth: number, reason: string): void {
        const kept = this._postCommitTasks.filter((entry) => entry.Depth < depth);
        const dropped = this._postCommitTasks.length - kept.length;
        this._postCommitTasks = kept;
        if (dropped > 0) {
            LogStatus(`Cleared ${dropped} post-commit task(s): ${reason}`);
        }
    }

    /** A released savepoint's tasks now belong to the enclosing frame. */
    private promotePostCommitTasks(releasedDepth: number): void {
        for (const entry of this._postCommitTasks) {
            if (entry.Depth >= releasedDepth) {
                entry.Depth = releasedDepth - 1;
            }
        }
    }

    /**
     * After a successful outermost commit, once depth is 0, the transaction lock is released, and
     * the {@link RunAfterCommit} queue has been drained. Subclass hook; no-op by default.
     */
    protected async AfterPhysicalCommit(): Promise<void> {
        /* no-op */
    }

    /** Called when a begin fails and depth is back to 0 — unpublish any leftover driver object. */
    protected async OnBeginFailedAtDepthZero(): Promise<void> {
        /* subclasses clear the physical TX handle */
    }

    /**
     * Nested savepoint rollback failed. Abandon the physical handle and keep
     * frames until the outer settle.
     */
    protected async HandleFailedSavepointRollback(savepointName: string, error: unknown): Promise<void> {
        LogError(`Savepoint rollback to ${savepointName} failed`, undefined, error);
        await this.AbandonPhysicalTransaction();
        this.markDoomed();
    }

    protected markDoomed(): void {
        this._doomed = true;
        // A doomed transaction can never commit, so nothing queued for its commit may run.
        this.discardPostCommitTasks(0, 'the ambient transaction was abandoned');
    }

    /**
     * Drop a dead physical handle and reset depth/stack. Safe to call when
     * already at depth 0. Does not go through {@link RollbackTransaction}
     * (that would re-enter the mutex).
     */
    public async ResetTransactionState(): Promise<void> {
        await this.withBatchAccounting(async (cacheWork) => {
            await this.abandonDoomedTransaction();
            this.abandonBatch(cacheWork);
        });
    }

    /**
     * Cache maintenance for the saves inside a transaction waits for the outermost settle: one
     * rewrite per cached slot on commit instead of one per save, and nothing written for work that
     * is rolled back.
     *
     * The batch is opened HERE, on the raw primitive, not only in
     * `DatabaseProviderBase.BeginEntityTransaction` — 41 call sites across the repo use
     * `BeginTransaction()` directly, including new-user creation on first login, the magic-link
     * service, the roles/users sync resolver, `MergeRecords` and every generated cascade-delete
     * override. Those saves each published their own cache write, and a rollback left rows in the
     * shared cache that were never committed. `BeginEntityTransaction` still opens
     * its own level on top; the levels are depth-counted, so the batch applies once, at the
     * outermost settle, either way.
     */
    public async BeginTransaction(): Promise<void> {
        // Claimed before the first await (the lock's): see TransactionAffinity.Claim for why.
        const membership = this._affinity.Claim();
        try {
            await this.withBatchAccounting(async (cacheWork) => {
                await this.beginTransactionCore(membership, cacheWork);
                LocalCacheManager.Instance.BeginEntityEventBatch(this);
                this._openBatchLevels++;
            });
        } catch (e) {
            // Every failure path, including a begin refused while doomed. A no-op for a membership
            // already bound (a member's failed nested begin): see TransactionAffinity.Release.
            this._affinity.Release(membership);
            throw e;
        }
    }

    /**
     * Batch levels this provider has opened and not yet closed.
     *
     * The open happens only after a begin SUCCEEDS, while a commit or rollback closes in a
     * `finally` — so a rollback issued for a begin that threw would close a level it never opened.
     * That happens for real: a nested begin whose savepoint creation fails leaves the caller's
     * catch to roll back, and the seventeen generated cascade-delete overrides are written exactly
     * that way. Closing an outer unit of work's batch early un-batches the rest of its saves, which
     * then write to the shared cache one by one — the uncommitted-rows-in-the-fleet failure the
     * batch exists to prevent.
     */
    private _openBatchLevels = 0;

    /**
     * Runs `fn` under the transaction lock, then waits for the cache work it started once the lock is
     * released. The batch closes together with the depth change, while a slow cache store delays only
     * this caller and not the other transactions on this provider.
     */
    private async withBatchAccounting<T>(fn: (cacheWork: Promise<void>[]) => Promise<T>): Promise<T> {
        const cacheWork: Promise<void>[] = [];
        try {
            return await this.WithTransactionLock(() => fn(cacheWork));
        } finally {
            await Promise.all(cacheWork);
        }
    }

    /**
     * Closes one batch level, but only if this provider opened one. The level closes synchronously;
     * the cache work that follows is added to `cacheWork`. @internal
     */
    private endBatchLevelIfOpen(succeeded: boolean, cacheWork: Promise<void>[]): void {
        if (this._openBatchLevels <= 0) {
            return;
        }
        this._openBatchLevels--;
        cacheWork.push(LocalCacheManager.Instance.EndEntityEventBatch(this, succeeded));
    }

    /** Drops every open batch level synchronously; the invalidation is added to `cacheWork`. @internal */
    private abandonBatch(cacheWork: Promise<void>[]): void {
        this._openBatchLevels = 0;
        cacheWork.push(LocalCacheManager.Instance.AbandonEntityEventBatch(this));
    }

    public async CommitTransaction(): Promise<void> {
        // null = not the outermost commit, so nothing drains and the subclass hook does not run.
        const committedTasks = await this.withBatchAccounting(async (cacheWork): Promise<PostCommitEntry[] | null> => {
            const wasDoomed = this._doomed;
            const outermost = this._transactionDepth === 1;
            let tasks: PostCommitEntry[];
            try {
                tasks = await this.commitTransactionCore();
            } catch (e) {
                // The commit failed: settle the batch as a failure so affected slots are invalidated.
                this.endBatchLevelIfOpen(false, cacheWork);
                throw e;
            }
            this.endBatchLevelIfOpen(!wasDoomed, cacheWork);
            if (outermost) {
                this.BumpTransactionEpoch();
            }
            return outermost ? tasks : null;
        });
        if (committedTasks) {
            await this.runPostCommitTasks(committedTasks);
            await this.AfterPhysicalCommit();
        }
    }

    public async RollbackTransaction(): Promise<void> {
        await this.withBatchAccounting(async (cacheWork) => {
            try {
                await this.rollbackTransactionCore();
            } finally {
                if (this._transactionDepth === 0) {
                    this.BumpTransactionEpoch();
                }
                this.endBatchLevelIfOpen(false, cacheWork);
            }
        });
    }

    private async beginTransactionCore(membership: TransactionMembership, cacheWork: Promise<void>[]): Promise<void> {
        if (this._doomed) {
            throw new DoomedTransactionError();
        }
        this._transactionDepth++;
        this._frameTracker.PushFrame();
        try {
            if (this._transactionDepth === 1) {
                this._abandonedByFailedCommit = false;
                await this.BeginPhysicalTransaction();
                this._affinity.OpenEpoch();
                this._affinity.Bind(membership);
                return;
            }
            if (!this.HasPhysicalTransaction) {
                throw new Error(
                    `Transaction state corrupted: nested BeginTransaction at depth ${this._transactionDepth} with no physical transaction`,
                );
            }
            const savepointName = this.SavepointName(++this._savepointCounter);
            this._savepointStack.push(savepointName);
            try {
                await this.createSavepoint(savepointName);
            } catch (savepointError) {
                this._savepointStack.pop();
                this._savepointCounter--;
                throw savepointError;
            }
            // Only once the savepoint exists (as the outermost binds only after BEGIN): a begin that
            // failed to join must not leave its caller's statements routed to the transaction handle.
            this.bindJoiningMembership(membership);
        } catch (e) {
            if (this._transactionDepth > 0) {
                if (this._transactionDepth > 1) {
                    this.promotePostCommitTasks(this._transactionDepth);
                }
                this._transactionDepth--;
                // The frame never opened, so it undid nothing; any work captured in it belongs to its parent.
                this._frameTracker.ReleaseFrame();
            }
            if (e instanceof DoomedTransactionError || this._doomed) {
                throw e;
            }
            if (this._transactionDepth === 0 || !this.HasPhysicalTransaction) {
                this.clearTransactionState();
                if (this._openBatchLevels > 0) {
                    this.abandonBatch(cacheWork);
                }
                await this.OnBeginFailedAtDepthZero();
            }
            LogError(e);
            throw e;
        }
    }

    /**
     * A nested begin joins the open transaction as a savepoint. When the caller was not already part of
     * it, that is an unrelated unit of work entangling itself with someone else's transaction on a shared
     * instance: its savepoint commits only if the owner commits, and settling out of order corrupts both.
     * Joining keeps pre-#4786 behaviour — waiting for the owner instead can deadlock when the owner is
     * itself waiting on this work (a coalesced entity-action rerun) — so it is reported, once per
     * transaction, instead of silently happening. The joiner stays bound to the owner's transaction
     * after its own savepoint is released: its later plain statements keep running on that
     * transaction until the owner ends it.
     */
    private bindJoiningMembership(membership: TransactionMembership): void {
        const epoch = this._affinity.CurrentEpoch;
        if (membership.Epoch !== epoch && this._foreignJoinReportedEpoch !== epoch) {
            this._foreignJoinReportedEpoch = epoch;
            LogError(
                `${this.constructor.name}: a transaction was begun by code outside the async scope of the transaction ` +
                `already open on this provider instance, so it joins that transaction as a savepoint. Its writes now ` +
                `commit or roll back with a unit of work it is not part of, and its later statements keep running ` +
                `in that transaction until its owner ends it. Run independent units of work on ` +
                `CreateIndependentInstance() or a per-request provider (#4786).`,
            );
        }
        this._affinity.Bind(membership);
    }

    /** Savepoint SQL is the provider's own bookkeeping: it must reach the handle whichever scope settles the frame. */
    private async executeTransactionControlSQL(sql: string, description: string): Promise<void> {
        await this._affinity.RunAsMember(() =>
            this.ExecuteSQL(sql, undefined, MarkInternalRLSSessionStampSkip({ description, ignoreLogging: true }, 'tx-control'))
        );
    }

    private async createSavepoint(savepointName: string): Promise<void> {
        const sql = this.Dialect.CreateSavepointSQL(savepointName);
        try {
            await this.executeTransactionControlSQL(sql, `Creating savepoint ${savepointName} at depth ${this._transactionDepth}`);
        } catch (savepointError) {
            if (this.HasPhysicalTransaction && this.isDoomedPhysicalTransactionError(savepointError)) {
                await this.AbandonPhysicalTransaction();
                this.markDoomed();
                throw new DoomedTransactionError(undefined, { cause: savepointError });
            }
            throw savepointError;
        }
    }

    /**
     * Driver codes for a server-aborted ambient TX. Walk `cause` because some
     * wrappers nest the original error. Do not match English message text.
     */
    private isDoomedPhysicalTransactionError(error: unknown): boolean {
        let current: unknown = error;
        for (let i = 0; i < 5 && current; i++) {
            if (current && typeof current === 'object' && 'code' in current) {
                const code = String((current as { code: unknown }).code);
                // PostgreSQL: 25P02 in_failed_sql_transaction ("current transaction is aborted") is the code
                // an aborted transaction answers with; 25P01 no_active_sql_transaction means it is gone.
                if (code === 'ENOTBEGUN' || code === 'EABORT' || code === '25P01' || code === '25P02') {
                    return true;
                }
            }
            current =
                current && typeof current === 'object' && 'cause' in current
                    ? (current as { cause: unknown }).cause
                    : undefined;
        }
        return false;
    }

    private async abandonDoomedTransaction(): Promise<void> {
        await this.AbandonPhysicalTransaction();
        this.clearTransactionState();
        await this.OnBeginFailedAtDepthZero();
    }

    /**
     * Returns the post-commit tasks detached by a successful outermost commit; empty otherwise.
     */
    private async commitTransactionCore(): Promise<PostCommitEntry[]> {
        if (this._doomed) {
            this.popDoomedFrame();
            if (this._transactionDepth === 0) {
                throw new DoomedTransactionError();
            }
            return [];
        }
        if (!this.HasPhysicalTransaction) {
            throw new Error('No active transaction to commit');
        }
        if (this._transactionDepth === 0) {
            throw new Error('Transaction depth mismatch - no transaction to commit');
        }
        if (this._transactionDepth === 1) {
            try {
                await this.CommitPhysicalTransaction();
            } catch (e) {
                await this.AbandonPhysicalTransaction();
                this.clearTransactionState();
                this._abandonedByFailedCommit = true;
                LogError(e);
                throw e;
            }
            this._frameTracker.EndEpoch('committed');
            const tasks = this.takePostCommitTasks();
            this.clearTransactionState();
            return tasks;
        }
        const savepointName = this._savepointStack[this._savepointStack.length - 1];
        if (!savepointName) {
            throw new Error(`Savepoint stack mismatch — expected savepoint at depth ${this._transactionDepth}.`);
        }
        const releaseSQL = this.Dialect.ReleaseSavepointSQL(savepointName);
        if (releaseSQL) {
            try {
                await this.executeTransactionControlSQL(releaseSQL, `Releasing savepoint ${savepointName}`);
            } catch (e) {
                await this.AbandonPhysicalTransaction();
                this.markDoomed();
                this.popDoomedFrame();
                throw new DoomedTransactionError(undefined, { cause: e });
            }
        }
        this.promotePostCommitTasks(this._transactionDepth);
        this._savepointStack.pop();
        this._transactionDepth--;
        this._frameTracker.ReleaseFrame();
        return [];
    }

    private async rollbackTransactionCore(): Promise<void> {
        if (this._doomed) {
            this.popDoomedFrame();
            return;
        }
        if (this._abandonedByFailedCommit) {
            // The failed commit already rolled the doomed handle back; there is nothing left to undo.
            this._abandonedByFailedCommit = false;
            return;
        }
        if (!this.HasPhysicalTransaction) {
            throw new Error('No active transaction to rollback');
        }
        if (this._transactionDepth === 0) {
            throw new Error('Transaction depth mismatch - no transaction to rollback');
        }
        if (this._transactionDepth === 1) {
            try {
                await this.RollbackPhysicalTransaction();
            } finally {
                this.clearTransactionState();
            }
            return;
        }
        const savepointName = this._savepointStack[this._savepointStack.length - 1];
        if (!savepointName) {
            throw new Error('Savepoint stack mismatch - no savepoint to rollback to');
        }
        try {
            await this.executeTransactionControlSQL(
                this.Dialect.RollbackToSavepointSQL(savepointName),
                `Rolling back to savepoint ${savepointName}`,
            );
            const releaseSQL = this.Dialect.ReleaseSavepointSQL(savepointName);
            if (releaseSQL) {
                await this.executeTransactionControlSQL(releaseSQL, `Releasing savepoint ${savepointName} after rollback`);
            }
            this.discardPostCommitTasks(this._transactionDepth, `savepoint ${savepointName} was rolled back`);
            this._savepointStack.pop();
            this._transactionDepth--;
            this._frameTracker.RollBackFrame();
        } catch (savepointError) {
            await this.HandleFailedSavepointRollback(savepointName, savepointError);
            this.popDoomedFrame();
            return;
        }
    }

    /**
     * Drop one doomed frame without SQL. Depth 1 clears the flag so the next
     * begin is a real outermost. Nested commit-while-doomed uses this too.
     */
    private popDoomedFrame(): void {
        if (this._transactionDepth <= 1) {
            this.clearTransactionState();
            return;
        }
        this._savepointStack.pop();
        this._transactionDepth--;
        this._frameTracker.RollBackFrame();
    }

    private clearSavepointState(): void {
        this._savepointStack = [];
        this._savepointCounter = 0;
    }

    /**
     * Back to depth 0 — every ending of the transaction goes through here, so it is also where the
     * transaction's memberships go stale. A successful commit detaches the post-commit queue first, so
     * anything still queued here belongs to a transaction that rolled back, failed, or was abandoned.
     */
    private clearTransactionState(): void {
        this._affinity.CloseEpoch();
        this._transactionDepth = 0;
        this._doomed = false;
        this.clearSavepointState();
        this._frameTracker.EndEpoch('rolledBack');
        this.discardPostCommitTasks(0, 'the transaction ended without committing');
    }
}
