/**
 * TelemetryManager - Lightweight instrumentation system for tracking operation performance,
 * detecting patterns, and surfacing optimization opportunities.
 *
 * Features:
 * - Session-level event tracking for RunView, RunQuery, Engine, AI, Cache operations
 * - Pattern detection for identifying duplicate calls and optimization opportunities
 * - Pluggable analyzer system for custom analysis rules
 * - WarningManager integration for debounced console output
 * - Configurable via local storage for per-client settings
 * - Strongly-typed parameter interfaces for each telemetry category
 *
 * @example
 * ```typescript
 * const tm = TelemetryManager.Instance;
 *
 * // Enable telemetry
 * tm.SetEnabled(true);
 *
 * // Track a RunView operation with typed params
 * const eventId = tm.StartEvent('RunView', 'ProviderBase.RunView', {
 *     EntityName: 'Users',
 *     ExtraFilter: 'IsActive = 1',
 *     ResultType: 'entity_object'
 * });
 * // ... perform operation
 * tm.EndEvent(eventId, { cacheHit: false, resultCount: 50 });
 *
 * // Get patterns for analysis
 * const patterns = tm.GetPatterns({ category: 'RunView', minCount: 2 });
 * ```
 */

import { BaseSingleton, GetGlobalObjectStore, WarningManager } from '@memberjunction/global';
import type { BaseEngineRegistry } from './baseEngineRegistry.js';
import { Metadata } from './metadata.js';
import { GetDiagnosticContext, IsDiagnosticCaptureSuppressed } from './logging.js';

// ============================================================================
// TYPES - Using union types per MJ style guide
// ============================================================================

/**
 * Telemetry detail levels - controls what information is captured
 */
export type TelemetryLevel = 'off' | 'basic' | 'standard' | 'verbose' | 'debug';

/**
 * Numeric mapping for level comparisons
 */
export const TelemetryLevelValue: Record<TelemetryLevel, number> = {
    'off': 0,
    'basic': 1,        // Timing only (operation, elapsed ms)
    'standard': 2,     // Timing + key params (entity, filter, etc.)
    'verbose': 3,      // + stack traces (cleaned)
    'debug': 4         // + memory snapshots before/after
};

/**
 * Categories of operations that can be tracked
 */
export type TelemetryCategory =
    | 'RunView'
    | 'RunQuery'
    | 'Engine'
    | 'Network'
    | 'AI'
    | 'Cache'
    | 'Coalesce'
    | 'Custom'
    | 'Integration';

/**
 * Severity levels for telemetry insights
 */
export type TelemetryInsightSeverity = 'info' | 'warning' | 'optimization';

// ============================================================================
// STRONGLY-TYPED PARAMETER INTERFACES
// ============================================================================

/**
 * Result type for RunView operations
 */
export type RunViewResultType = 'simple' | 'entity_object' | 'count_only';

/**
 * Telemetry params for a single RunView operation.
 * Maps to core properties of RunViewParams.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryRunViewParams {
    /** Entity name being queried */
    EntityName?: string;
    /** View ID if running a saved view */
    ViewID?: string;
    /** View name if running a saved view */
    ViewName?: string;
    /** Effective semantic AlternateBaseView name (explicit or pinned on ViewEntity) */
    AlternateBaseView?: string;
    /** SQL WHERE clause filter */
    ExtraFilter?: string;
    /** SQL ORDER BY clause */
    OrderBy?: string;
    /** Type of result to return */
    ResultType?: RunViewResultType;
    /** Maximum rows to return */
    MaxRows?: number;
    /** Starting row for offset pagination */
    StartRow?: number;
    /** Serialized keyset pagination cursor (CompositeKey) when present — keeps each sweep page a distinct fingerprint */
    AfterKey?: string;
    /** Whether to cache locally */
    CacheLocal?: boolean;
    /** Internal marker for engine-initiated calls */
    _fromEngine?: boolean;
    /** Whether result was served from cache (set after operation completes) */
    cacheHit?: boolean;
    /** When true, this view opted out of optimization/redundancy analyzers (RunViewParams.Telemetry.Exempt). */
    Exempt?: boolean;
    /** Optional caller-provided justification for the exemption (RunViewParams.Telemetry.Reason). */
    ExemptReason?: string;
}

/**
 * Telemetry params for batch RunViews operation.
 * Used when multiple views are executed in a single call.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryRunViewsBatchParams {
    /** Number of views in the batch */
    BatchSize: number;
    /**
     * Entity names being queried in the batch, one entry per view. A view identified only by
     * `ViewEntity` (no EntityName/ViewName/ViewID) is recorded as `''` rather than dropped, so
     * this array stays index-parallel to {@link Filters}/{@link OrderBys}/{@link StartRows}/
     * {@link AfterKeys}. The fingerprint skips falsy entries; display sites should too.
     */
    Entities: string[];
    /**
     * Per-view SQL WHERE clause filters, parallel to {@link Entities} (one entry per view,
     * same order). Populated where the batch event is recorded so the fingerprint can
     * distinguish two batches over the SAME entity set but with DIFFERENT filters
     * (e.g. an expiry sweep vs. a decay sweep both over {AI Agent Notes, AI Agent Examples}).
     * An entry may be undefined when a view supplied no filter.
     */
    Filters?: (string | undefined)[];
    /**
     * Per-view SQL ORDER BY clauses, parallel to {@link Entities} (one entry per view,
     * same order). See {@link Filters} for why per-view detail is needed at batch granularity.
     */
    OrderBys?: (string | undefined)[];
    /**
     * Per-view offset-pagination cursors (`StartRow`), parallel to {@link Entities} (one entry
     * per view, same order). Required for the same reason the single-RunView fingerprint carries
     * `StartRow`: consecutive pages of a sweep differ ONLY in the cursor, so omitting it collapses
     * every page onto one fingerprint and the Duplicate analyzer fires from page 2 onward.
     * This matters for size-1 batches too — a server-side `RunView` with `BypassCache` or `AfterKey`
     * is routed through `RunViews([params])` (see ProviderBase.RunView), and on the client EVERY
     * RunView takes that route.
     */
    StartRows?: (number | undefined)[];
    /**
     * Per-view keyset-pagination cursors (serialized `AfterKey`), parallel to {@link Entities}
     * (one entry per view, same order). See {@link StartRows}.
     */
    AfterKeys?: (string | undefined)[];
    /**
     * Per-view effective semantic `AlternateBaseView` names, parallel to {@link Entities}
     * (one entry per view, same order). Keeps reads of the same entity over different
     * alternate base views on distinct telemetry fingerprints so the Duplicate analyzer
     * does not falsely flag them as redundant.
     */
    AlternateBaseViews?: (string | undefined)[];
    /** Internal marker for engine-initiated calls */
    _fromEngine?: boolean;
    /** When true, every view in the batch opted out of optimization/redundancy analyzers. */
    Exempt?: boolean;
    /** Optional caller-provided justification for the exemption (first non-empty across the batch). */
    ExemptReason?: string;
}

/**
 * Telemetry params for a single RunQuery operation.
 * Maps to core properties of RunQueryParams.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryRunQueryParams {
    /** Query ID if running by ID */
    QueryID?: string;
    /** Query name if running by name */
    QueryName?: string;
    /** Category path for the query */
    CategoryPath?: string;
    /** Category ID for the query */
    CategoryID?: string;
    /** Maximum rows to return */
    MaxRows?: number;
    /** Starting row for pagination */
    StartRow?: number;
    /** Whether to cache locally */
    CacheLocal?: boolean;
    /** Whether parameters were provided */
    HasParameters?: boolean;
    /** Whether result was served from cache (set after operation completes) */
    cacheHit?: boolean;
}

/**
 * Telemetry params for batch RunQueries operation.
 * Used when multiple queries are executed in a single call.
 */
export interface TelemetryRunQueriesBatchParams {
    /** Number of queries in the batch */
    BatchSize: number;
    /** Query names/IDs in the batch */
    Queries: string[];
}

/**
 * Engine operation types
 */
export type EngineOperationType = 'Config' | 'Load' | 'AdditionalLoading' | 'Refresh' | 'initial' | 'refresh';

/**
 * Telemetry params for Engine operations.
 * Tracks engine lifecycle and loading events.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryEngineParams {
    /** Name of the engine class */
    engineClass: string;
    /** Type of engine operation */
    operation: EngineOperationType;
    /** Number of entities loaded (if applicable) */
    entityCount?: number;
    /** Number of configs being loaded */
    configCount?: number;
    /** Entity names being loaded */
    entityNames?: string[];
    /** Dataset names being loaded */
    datasetNames?: string[];
}

/**
 * Telemetry params for AI operations.
 * Tracks AI model invocations and token usage.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryAIParams {
    /** AI Model ID */
    modelID?: string;
    /** AI Model name */
    modelName?: string;
    /** Prompt ID if using a saved prompt */
    promptID?: string;
    /** Prompt name if using a saved prompt */
    promptName?: string;
    /** Number of input tokens */
    inputTokens?: number;
    /** Number of output tokens */
    outputTokens?: number;
    /** AI operation type */
    operationType?: 'chat' | 'embedding' | 'classification' | 'summary';
}

/**
 * Cache operation types
 */
export type CacheOperationType = 'get' | 'set' | 'invalidate' | 'validate';

/**
 * Cache status results
 */
export type CacheStatusType = 'hit' | 'miss' | 'stale' | 'current';

/**
 * Telemetry params for Cache operations.
 * Tracks cache hits, misses, and validation.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryCacheParams {
    /** Type of cache (local or server) */
    cacheType: 'local' | 'server';
    /** Cache operation being performed */
    operation: CacheOperationType;
    /** Entity name (if applicable) */
    entityName?: string;
    /** Cache fingerprint for identification */
    fingerprint?: string;
    /** Result status of the cache operation */
    status?: CacheStatusType;
}

/**
 * Telemetry params for request coalescing operations.
 * Tracks when concurrent RunViews calls are merged into a single mega-batch,
 * capturing the merge shape and entity composition for performance analysis.
 */
export interface TelemetryCoalesceParams {
    /** Number of independent RunViews callers that were merged into this batch */
    CallerCount: number;
    /** Total number of RunViewParams across all merged callers */
    TotalEntityCount: number;
    /** Entity/view names included in the mega-batch */
    Entities: string[];
    /** Per-caller boundary info showing how many params each caller contributed */
    CallerBoundaries: Array<{ start: number; count: number }>;
}

/**
 * Telemetry params for Network operations.
 * Tracks API calls and network requests.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryNetworkParams {
    /** HTTP method */
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    /** Request URL or endpoint */
    url?: string;
    /** GraphQL or RPC operation kind/type */
    operationType?: string;
    /** GraphQL or RPC operation name */
    operationName?: string;
    /** Response status code */
    statusCode?: number;
    /** Alias for status code / status */
    status?: number | string;
    /** Request size in bytes */
    requestSize?: number;
    /** Response size in bytes */
    responseSize?: number;
    /** W3C traceparent trace ID */
    traceId?: string;
    /** Number of retries performed (e.g. JWT_EXPIRED refresh) */
    retryCount?: number;
}

/**
 * Telemetry params for Custom operations.
 * Allows arbitrary key-value pairs for custom tracking.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryCustomParams {
    /** Custom operation name */
    operationName?: string;
    /** Any additional custom data */
    [key: string]: unknown;
}

/**
 * Union type of all telemetry param types.
 * Used for type-safe fingerprint generation and event creation.
 */
export type TelemetryParamsUnion =
    | TelemetryRunViewParams
    | TelemetryRunViewsBatchParams
    | TelemetryRunQueryParams
    | TelemetryRunQueriesBatchParams
    | TelemetryEngineParams
    | TelemetryAIParams
    | TelemetryCacheParams
    | TelemetryCoalesceParams
    | TelemetryNetworkParams
    | TelemetryCustomParams;

/**
 * Map of category to its param type for type inference
 */
export interface TelemetryCategoryParamsMap {
    RunView: TelemetryRunViewParams | TelemetryRunViewsBatchParams;
    RunQuery: TelemetryRunQueryParams | TelemetryRunQueriesBatchParams;
    Engine: TelemetryEngineParams;
    AI: TelemetryAIParams;
    Cache: TelemetryCacheParams;
    Coalesce: TelemetryCoalesceParams;
    Network: TelemetryNetworkParams;
    Custom: TelemetryCustomParams;
    Integration: TelemetryCustomParams;
}

// ============================================================================
// CONFIGURATION INTERFACES
// ============================================================================

/**
 * Configuration for the telemetry system
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetrySettings {
    /** Global on/off switch */
    enabled: boolean;
    /** Default detail level for all categories */
    level: TelemetryLevel;
    /** Per-category overrides */
    categoryOverrides: Partial<Record<TelemetryCategory, {
        enabled: boolean;
        level?: TelemetryLevel;
    }>>;
    /** Auto-trim settings for memory management */
    autoTrim: {
        enabled: boolean;
        maxEvents?: number;
        /**
         * Cap on retained analyzer insights. Like `maxEvents`, but for the derived collection:
         * one insight is appended per emitted warning and they were never released.
         */
        maxInsights?: number;
        /**
         * Cap on concurrently open in-flight events (`_activeEvents`) to prevent leaks
         * when `StartEvent` is not matched by `EndEvent`. Defaults to 2000.
         */
        maxActiveEvents?: number;
        maxAgeMs?: number;
    };
    /** Duplicate detection settings */
    duplicateDetection: {
        enabled: boolean;
        windowMs: number;
    };
    /** Analyzer settings */
    analyzers: {
        enabled: boolean;
        dedupeWindowMs: number;
    };
}

/**
 * Memory snapshot for detailed tracking
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MemorySnapshot {
    heapUsed: number;
    heapTotal: number;
    timestamp: number;
}

/**
 * Lifecycle phase an {@link TelemetryEventCallback} is notified for: `'start'` when an event is
 * created (via {@link TelemetryManager.StartEvent}), `'end'` when it completes (via
 * {@link TelemetryManager.EndEvent} or {@link TelemetryManager.RecordEvent}).
 */
export type TelemetryEventLifecycleType = 'start' | 'end';

/**
 * Configuration options for {@link TelemetryManager.OnEvent}.
 */
export interface TelemetryOnEventOptions {
    /**
     * Which lifecycle phases to receive. Defaults to:
     * - `['start', 'end']` when `listener.length >= 2`
     * - `['end']` when `listener.length < 2`
     */
    Phases?: readonly TelemetryEventLifecycleType[];
}

/**
 * Callback signature for {@link TelemetryManager.OnEvent}. Invoked synchronously; must never throw
 * in a way that should disrupt the producer — `OnEvent` already catches and swallows exceptions,
 * but implementations should still avoid relying on that as a substitute for their own error
 * handling.
 */
export type TelemetryEventCallback = (event: TelemetryEvent, type: TelemetryEventLifecycleType) => void;

/**
 * A single telemetry event
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryEvent<T extends TelemetryParamsUnion = TelemetryParamsUnion> {
    /** Unique event ID */
    id: string;
    /** Category of operation */
    category: TelemetryCategory;
    /** Specific operation name (e.g., 'RunView.Execute') */
    operation: string;
    /** Hash for duplicate detection */
    fingerprint: string;

    // Timing
    startTime: number;
    endTime?: number;
    elapsedMs?: number;

    // Context
    userId?: string;
    params: T;
    tags?: string[];

    // Optional detailed info (based on level)
    stackTrace?: string;
    memoryBefore?: MemorySnapshot;
    memoryAfter?: MemorySnapshot;

    // Hierarchy
    parentEventId?: string;
    /** Correlation trace ID (from W3C traceparent or DiagnosticContext) */
    traceId?: string;
    /** Active diagnostic session ID if captured inside a diagnostic session */
    sessionId?: string;
}

/**
 * Aggregated pattern for a specific operation fingerprint
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryPattern {
    fingerprint: string;
    category: TelemetryCategory;
    operation: string;
    sampleParams: TelemetryParamsUnion;

    // Aggregates
    count: number;
    totalElapsedMs: number;
    avgElapsedMs: number;
    minElapsedMs: number;
    maxElapsedMs: number;

    // Call site tracking
    callerLocations: Map<string, number>;

    // Timing
    firstSeen: number;
    lastSeen: number;
    windowStartTime: number;
}

/**
 * Insight generated by an analyzer
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TelemetryInsight {
    id: string;
    severity: TelemetryInsightSeverity;
    analyzerName: string;
    category: string;
    title: string;
    message: string;
    suggestion: string;
    relatedEventIds: string[];
    entityName?: string;
    metadata?: Record<string, unknown>;
    timestamp: number;
}

/**
 * Context provided to analyzers
 */
export interface TelemetryAnalyzerContext {
    /** Recent events (last N or time window) */
    recentEvents: TelemetryEvent[];  // case-violation-ok-legacy-back-compat: existing plugins construct the public analyzer context as an object literal
    /** Aggregated patterns */
    patterns: Map<string, TelemetryPattern>;  // case-violation-ok-legacy-back-compat: existing plugins construct the public analyzer context as an object literal
    /** Access to engine registry for cross-referencing */
    getEngineLoadedEntities(): Map<string, string[]>;  // case-violation-ok-legacy-back-compat: existing plugins construct the public analyzer context as an object literal
}

/**
 * Interface for pluggable analyzers
 */
export interface TelemetryAnalyzer {
    /** Unique name for this analyzer */
    name: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Category for grouping warnings in UI */
    category: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Analyze an event and optionally return an insight */
    analyze(event: TelemetryEvent, context: TelemetryAnalyzerContext): TelemetryInsight | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

// ============================================================================
// TYPE GUARDS
// ============================================================================

/**
 * Type guard to check if params represent a batch RunViews operation
 */
export function IsBatchRunViewParams(params: TelemetryParamsUnion): params is TelemetryRunViewsBatchParams {
    return typeof params === 'object' &&
           params !== null &&
           'Entities' in params &&
           Array.isArray((params as TelemetryRunViewsBatchParams).Entities);
}

/** @deprecated Use {@link IsBatchRunViewParams}. */
export function isBatchRunViewParams(params: TelemetryParamsUnion): params is TelemetryRunViewsBatchParams {
    return IsBatchRunViewParams(params);
}

/**
 * Type guard to check if params represent a single RunView operation
 */
export function IsSingleRunViewParams(params: TelemetryParamsUnion): params is TelemetryRunViewParams {
    return typeof params === 'object' &&
           params !== null &&
           !IsBatchRunViewParams(params) &&
           ('EntityName' in params || 'ViewID' in params || 'ViewName' in params);
}

/** @deprecated Use {@link IsSingleRunViewParams}. */
export function isSingleRunViewParams(params: TelemetryParamsUnion): params is TelemetryRunViewParams {
    return IsSingleRunViewParams(params);
}

/**
 * Type guard to check if params represent a single RunQuery operation
 */
export function IsSingleRunQueryParams(params: TelemetryParamsUnion): params is TelemetryRunQueryParams {
    return typeof params === 'object' &&
           params !== null &&
           !IsBatchRunQueryParams(params) &&
           ('QueryID' in params || 'QueryName' in params);
}

/** @deprecated Use {@link IsSingleRunQueryParams}. */
export function isSingleRunQueryParams(params: TelemetryParamsUnion): params is TelemetryRunQueryParams {
    return IsSingleRunQueryParams(params);
}

/**
 * Type guard to check if params represent a batch RunQueries operation
 */
export function IsBatchRunQueryParams(params: TelemetryParamsUnion): params is TelemetryRunQueriesBatchParams {
    return typeof params === 'object' &&
           params !== null &&
           'Queries' in params &&
           Array.isArray((params as TelemetryRunQueriesBatchParams).Queries);
}

/** @deprecated Use {@link IsBatchRunQueryParams}. */
export function isBatchRunQueryParams(params: TelemetryParamsUnion): params is TelemetryRunQueriesBatchParams {
    return IsBatchRunQueryParams(params);
}

/**
 * Type guard to check if params represent an Engine operation
 */
export function IsEngineParams(params: TelemetryParamsUnion): params is TelemetryEngineParams {
    return typeof params === 'object' &&
           params !== null &&
           'engineClass' in params &&
           'operation' in params;
}

/** @deprecated Use {@link IsEngineParams}. */
export function isEngineParams(params: TelemetryParamsUnion): params is TelemetryEngineParams {
    return IsEngineParams(params);
}

/**
 * Type guard to check if params represent an AI operation
 */
export function IsAIParams(params: TelemetryParamsUnion): params is TelemetryAIParams {
    return typeof params === 'object' &&
           params !== null &&
           ('modelID' in params || 'modelName' in params || 'promptID' in params);
}

/** @deprecated Use {@link IsAIParams}. */
export function isAIParams(params: TelemetryParamsUnion): params is TelemetryAIParams {
    return IsAIParams(params);
}

/**
 * Type guard to check if params represent a Cache operation
 */
export function IsCacheParams(params: TelemetryParamsUnion): params is TelemetryCacheParams {
    return typeof params === 'object' &&
           params !== null &&
           'cacheType' in params &&
           'operation' in params;
}

/** @deprecated Use {@link IsCacheParams}. */
export function isCacheParams(params: TelemetryParamsUnion): params is TelemetryCacheParams {
    return IsCacheParams(params);
}

/**
 * Type guard to check if params represent a Network operation
 */
export function IsNetworkParams(params: TelemetryParamsUnion): params is TelemetryNetworkParams {
    return typeof params === 'object' &&
           params !== null &&
           ('method' in params || 'url' in params || 'statusCode' in params);
}

/** @deprecated Use {@link IsNetworkParams}. */
export function isNetworkParams(params: TelemetryParamsUnion): params is TelemetryNetworkParams {
    return IsNetworkParams(params);
}

// ============================================================================
// BUILT-IN ANALYZERS
// ============================================================================

// The analyzer contract counts the last 1,000 completions before filtering exemptions.
const ANALYZER_WINDOW_SIZE = 1000;

// Only manager-owned analyzers use these shortcuts. Calls through GetAnalyzers() and
// custom analyzers continue to work against a plain TelemetryAnalyzerContext.
class BuiltInAnalyzerContext implements TelemetryAnalyzerContext {
    private events?: TelemetryEvent[];

    constructor(
        public readonly patterns: TelemetryAnalyzerContext['patterns'],
        public readonly getEngineLoadedEntities: TelemetryAnalyzerContext['getEngineLoadedEntities'],
        private readonly snapshot: () => TelemetryEvent[],
        public readonly HasThreeVariations: (entityName: string) => boolean,
        public readonly IsSuppressed: (analyzer: string, title: string, entityName?: string) => boolean,
    ) {}

    public get recentEvents(): TelemetryEvent[] {
        return this.events ??= this.snapshot();
    }

    /** Older registry bridges expose only the full tracking map. Both lookups use exact names. */
    public GetEnginesLoadingEntity(entityName: string): string[] | undefined {
        const registry: Partial<Pick<BaseEngineRegistry, 'GetEnginesLoadingEntity'>> | undefined =
            GetGlobalObjectStore()?.__MJ_ENGINE_REGISTRY__;
        if (!registry) return undefined;
        return registry.GetEnginesLoadingEntity?.(entityName) ?? this.getEngineLoadedEntities().get(entityName);
    }
}

/**
 * Detects when RunView is called for an entity already loaded by an engine.
 * Suggests using the engine's cached data instead.
 *
 * Note: Skips RunView calls marked with _fromEngine=true, as these are
 * engine-initiated calls (e.g., BaseEngine loading its config entities).
 */
class EngineOverlapAnalyzer implements TelemetryAnalyzer {
    name = 'EngineOverlapAnalyzer';
    category = 'Optimization';

    analyze(event: TelemetryEvent, context: TelemetryAnalyzerContext): TelemetryInsight | null {
        if (event.category !== 'RunView') return null;

        const params = event.params as TelemetryRunViewParams | TelemetryRunViewsBatchParams;

        // Skip engine-initiated RunView calls to avoid false positives
        if (params._fromEngine) return null;

        // Only check single RunView operations, not batches
        if (!IsSingleRunViewParams(params)) return null;

        const entityName = params.EntityName;
        if (!entityName) return null;

        const title = 'Entity Already in Engine';
        if (context instanceof BuiltInAnalyzerContext && context.IsSuppressed(this.name, title, entityName)) return null;

        const engines = context instanceof BuiltInAnalyzerContext
            ? context.GetEnginesLoadingEntity(entityName)
            : context.getEngineLoadedEntities().get(entityName);

        if (engines && engines.length > 0) {
            return {
                id: `engine-overlap-${event.id}`,
                severity: 'optimization',
                analyzerName: this.name,
                category: this.category,
                title,
                entityName,
                message: `RunView for "${entityName}" called, but this entity is already loaded by: ${engines.join(', ')}`,
                suggestion: `Consider using ${engines[0]} cached data instead of a separate RunView call`,
                relatedEventIds: [event.id],
                timestamp: Date.now()
            };
        }
        return null;
    }
}

/**
 * Detects when the same entity is queried multiple times with different filters.
 * Suggests creating an engine to centralize access.
 */
class SameEntityMultipleCallsAnalyzer implements TelemetryAnalyzer {
    name = 'SameEntityMultipleCallsAnalyzer';
    category = 'Optimization';

    analyze(event: TelemetryEvent, context: TelemetryAnalyzerContext): TelemetryInsight | null {
        if (event.category !== 'RunView') return null;

        const params = event.params as TelemetryRunViewParams | TelemetryRunViewsBatchParams;
        if (!IsSingleRunViewParams(params)) return null;

        const entityName = params.EntityName;
        if (!entityName) return null;

        const title = 'Multiple Queries for Same Entity';
        if (context instanceof BuiltInAnalyzerContext) {
            if (context.IsSuppressed(this.name, title, entityName) || !context.HasThreeVariations(entityName)) return null;
        }

        // Count distinct RunViews for same entity in recent events
        const entityEvents = context.recentEvents.filter(e => {
            if (e.category !== 'RunView') return false;
            const p = e.params as TelemetryRunViewParams | TelemetryRunViewsBatchParams;
            return IsSingleRunViewParams(p) && p.EntityName === entityName;
        });

        // Get unique fingerprints (different filter/orderBy combinations)
        const uniqueFingerprints = new Set(entityEvents.map(e => e.fingerprint));

        if (uniqueFingerprints.size >= 3) {
            return {
                id: `multi-call-${entityName}-${Date.now()}`,
                severity: 'optimization',
                analyzerName: this.name,
                category: this.category,
                title,
                entityName,
                message: `Entity "${entityName}" queried ${entityEvents.length} times with ${uniqueFingerprints.size} different filter combinations`,
                suggestion: `Consider creating a dedicated engine to load and cache ${entityName} data centrally`,
                relatedEventIds: entityEvents.map(e => e.id),
                metadata: {
                    totalCalls: entityEvents.length,
                    uniqueVariations: uniqueFingerprints.size
                },
                timestamp: Date.now()
            };
        }
        return null;
    }
}

/**
 * Detects sequential **single** RunView calls that could be merged into one parallel RunViews batch.
 *
 * Two guards keep this from firing on calls that can't actually be merged — the source of the
 * boot-time false positive where independent recovery subsystems (engine config loads, the session
 * janitor's keyset sweep, orphaned-sync resume) happen to overlap inside the timing window:
 *
 * 1. **Batch events are not candidates** (all telemetry levels). An event that is already a
 *    `RunViews` batch can't be "batched" — suggesting it is incoherent (the prior bug listed `batch`
 *    entries and then said "Use RunViews batch"). Both the trigger event and its neighbors must be
 *    SINGLE RunViews. This guard alone clears the reported boot trace, where the lone single RunView
 *    (the session janitor's keyset sweep) was surrounded only by `batch` engine-config loads.
 * 2. **Best-effort same-call-site** (verbose+ only, when stack traces are captured). When call sites
 *    are available, neighbors must share the trigger's call site — only single RunViews issued from
 *    the *same* caller are a real merge opportunity; calls from unrelated subsystems that merely
 *    overlap in time are not. (A keyset-paginated loop's pages are data-dependent — page N needs
 *    page N-1's `AfterKey` — so they're sequential by necessity and not a parallelization target.)
 *    At `standard` and below there are no stack traces, so this guard is skipped and Guard 1 carries.
 */
class ParallelizationOpportunityAnalyzer implements TelemetryAnalyzer {
    name = 'ParallelizationOpportunityAnalyzer';
    category = 'Performance';

    private readonly SEQUENCE_THRESHOLD_MS = 100;

    analyze(event: TelemetryEvent, context: TelemetryAnalyzerContext): TelemetryInsight | null {
        if (event.category !== 'RunView') return null;

        // Guard 1: an already-batched RunViews call is not a candidate to be batched.
        if (!IsSingleRunViewParams(event.params)) return null;

        const title = 'Sequential Queries Could Be Parallelized';
        if (context instanceof BuiltInAnalyzerContext && context.IsSuppressed(this.name, title)) return null;

        // Guard 2 (best-effort): when this event carries a stack trace, attribute it to a caller and
        // require neighbors to match. Absent stack traces (standard level), callSite is null and the
        // per-neighbor match is skipped — Guard 1's single-only filter still applies.
        const callSite = event.stackTrace ? this.callSiteOf(event.stackTrace) : null;

        // Find SINGLE RunView events that completed just before this one started (same caller when known).
        const recentSequential = context.recentEvents.filter(e => {
            if (e.category !== 'RunView') return false;
            if (e.id === event.id) return false;
            if (!e.endTime) return false;
            // Guard 1 (neighbors): only single RunViews can be merged into a batch.
            if (!IsSingleRunViewParams(e.params)) return false;
            // Guard 2 (neighbors): when both sides have call sites, they must match.
            if (callSite && e.stackTrace && this.callSiteOf(e.stackTrace) !== callSite) return false;
            // Previous event ended shortly before this one started.
            const gap = event.startTime - e.endTime;
            return gap >= 0 && gap < this.SEQUENCE_THRESHOLD_MS;
        });

        if (recentSequential.length >= 2) {
            const allEvents = [...recentSequential, event];
            const entities = allEvents.map(e => {
                const p = e.params as TelemetryRunViewParams | TelemetryRunViewsBatchParams;
                return IsSingleRunViewParams(p) ? p.EntityName : 'batch';
            });

            return {
                id: `parallel-${event.id}`,
                severity: 'optimization',
                analyzerName: this.name,
                category: this.category,
                title,
                message: `${allEvents.length} RunView calls executed sequentially: ${entities.join(', ')}`,
                suggestion: `Use RunViews (batch) to execute these queries in parallel for better performance`,
                relatedEventIds: allEvents.map(e => e.id),
                metadata: { entities },
                timestamp: Date.now()
            };
        }
        return null;
    }

    /** First meaningful (already-cleaned) stack frame, used to attribute a RunView to its caller. */
    private callSiteOf(stackTrace: string): string | null {
        const first = stackTrace.split('\n').map(l => l.trim()).find(Boolean);
        return first || null;
    }
}

/**
 * Detects exact duplicate RunView calls (same fingerprint).
 */
class DuplicateRunViewAnalyzer implements TelemetryAnalyzer {
    name = 'DuplicateRunViewAnalyzer';
    category = 'Redundancy';

    analyze(event: TelemetryEvent, context: TelemetryAnalyzerContext): TelemetryInsight | null {
        if (event.category !== 'RunView') return null;

        const pattern = context.patterns.get(event.fingerprint);
        if (pattern && pattern.count >= 2) {
            const params = event.params as TelemetryRunViewParams | TelemetryRunViewsBatchParams;

            // Handle both single RunView (EntityName) and batch RunViews (Entities array)
            let entityName = 'Unknown';
            if (IsSingleRunViewParams(params)) {
                entityName = params.EntityName || 'Unknown';
            } else if (IsBatchRunViewParams(params)) {
                entityName = params.Entities.length === 1
                    ? params.Entities[0] || ''
                    : params.Entities.filter(Boolean).join(', ');
            }

            const title = 'Duplicate RunView Detected';
            if (context instanceof BuiltInAnalyzerContext && context.IsSuppressed(this.name, title, entityName)) return null;

            return {
                id: `duplicate-${event.fingerprint}-${Date.now()}`,
                severity: 'warning',
                analyzerName: this.name,
                category: this.category,
                title,
                entityName,
                message: `Identical RunView (${entityName}, same filter/orderBy) called ${pattern.count} times`,
                suggestion: `Cache the result or use an engine to avoid redundant database queries`,
                relatedEventIds: [event.id],
                metadata: {
                    callCount: pattern.count,
                    totalTimeMs: pattern.totalElapsedMs,
                    avgTimeMs: pattern.avgElapsedMs
                },
                timestamp: Date.now()
            };
        }
        return null;
    }
}

// ============================================================================
// CONSTANTS
// ============================================================================

const TELEMETRY_SETTINGS_KEY = '__MJ_TELEMETRY_SETTINGS__';

const DEFAULT_SETTINGS: TelemetrySettings = {
    enabled: false,
    level: 'standard',
    categoryOverrides: {},
    autoTrim: {
        enabled: true,
        maxEvents: 10000,
        maxInsights: 1000,
        maxActiveEvents: 2000,
        maxAgeMs: 30 * 60 * 1000  // 30 minutes
    },
    duplicateDetection: {
        enabled: true,
        windowMs: 60 * 1000  // 1 minute
    },
    analyzers: {
        enabled: true,
        dedupeWindowMs: 30000  // 30 seconds
    }
};

const SENSITIVE_TELEMETRY_KEYS = /(?:token|password|secret|authorization|apikey|api_key|connectionstring|connection_string)/i;

const SAFE_NUMERIC_TOKEN_KEYS: ReadonlySet<string> = new Set([
    'inputTokens',
    'outputTokens',
    'promptTokens',
    'completionTokens',
    'totalTokens',
    'cachedInputTokens',
]);

type TelemetryParamValue = string | number | boolean | object | null | undefined;

/**
 * Sanitizes telemetry params by redacting values whose key looks sensitive (credentials, secrets,
 * auth tokens, connection strings). Finite numeric values for allowlisted token keys
 * ({@link SAFE_NUMERIC_TOKEN_KEYS}) are preserved untouched so `mj.ai.tokens` OTel counters and
 * cost-tracking analyzers keep working. All other matching sensitive keys (including non-allowlisted
 * numeric secrets, NaN/Infinity token values, objects, and strings) are redacted to `'[REDACTED]'`.
 */
function sanitizeTelemetryParams<T extends TelemetryParamsUnion>(params: T): T {
    if (!params || typeof params !== 'object') {
        return params;
    }
    let cloned: Record<string, TelemetryParamValue> | null = null;
    const record = params as Record<string, TelemetryParamValue>;
    for (const [key, val] of Object.entries(record)) {
        if (SENSITIVE_TELEMETRY_KEYS.test(key) && val !== undefined && val !== null) {
            const isSafeNumericToken = SAFE_NUMERIC_TOKEN_KEYS.has(key) && typeof val === 'number' && Number.isFinite(val);
            if (!isSafeNumericToken) {
                if (!cloned) {
                    cloned = { ...record };
                }
                cloned[key] = '[REDACTED]';
            }
        }
    }
    return (cloned ?? params) as T;
}

/**
 * How often the O(n) map sweeps in `trimIfNeeded` are allowed to run. `trimIfNeeded` is called on
 * every recorded event; walking `_patterns` and `_insightDedupeWindow` that often would make
 * telemetry cost scale with its own history.
 */
const DEEP_TRIM_INTERVAL_MS = 60000;

// ============================================================================
// TELEMETRY MANAGER
// ============================================================================

/**
 * Singleton manager for telemetry tracking and analysis.
 *
 * Provides:
 * - Event recording for various operation types with strongly-typed parameters
 * - Pattern detection for identifying optimization opportunities
 * - Pluggable analyzer system for custom rules
 * - Integration with WarningManager for console output
 */
export class TelemetryManager extends BaseSingleton<TelemetryManager> {
    private _settings: TelemetrySettings;
    private _events: TelemetryEvent[] = [];
    private analyzerDepth = 0;
    private _patterns: Map<string, TelemetryPattern> = new Map();
    private _activeEvents: Map<string, TelemetryEvent> = new Map();

    // Analyzer infrastructure
    private readonly builtInAnalyzers: TelemetryAnalyzer[] = [
        new EngineOverlapAnalyzer(),
        new SameEntityMultipleCallsAnalyzer(),
        new ParallelizationOpportunityAnalyzer(),
        new DuplicateRunViewAnalyzer(),
    ];
    private _analyzers: TelemetryAnalyzer[] = [];
    private _insights: TelemetryInsight[] = [];
    private _insightDedupeWindow: Map<string, number> = new Map();
    private _listeners: Map<TelemetryEventCallback, ReadonlySet<TelemetryEventLifecycleType>> = new Map();

    /**
     * Subscribe to telemetry events as they start and complete (zero-polling flight recorder /
     * OpenTelemetry span-bridge hook).
     *
     * - **2-arg listeners** `(event, type) => ...`: receive balanced `'start'` and `'end'` notifications
     *   from both `StartEvent`+`EndEvent` and `RecordEvent` (which fires both in immediate succession).
     * - **1-arg listeners** `(event) => ...`: fire **only once** on `'end'` (when `elapsedMs` is populated)
     *   for both `StartEvent`+`EndEvent` and `RecordEvent`.
     * - Listeners can explicitly select phases by passing `{ Phases: ['start', 'end'] }` (or `['start']`, `['end']`).
     *
     * Exceptions thrown by `listener` are caught and swallowed — an observer must never disrupt
     * the producer it is observing. Notification is skipped entirely while diagnostic capture is
     * suppressed ({@link IsDiagnosticCaptureSuppressed}).
     *
     * @returns An idempotent unsubscribe function.
     */
    public OnEvent(listener: TelemetryEventCallback, options?: TelemetryOnEventOptions): () => void {
        const phases: ReadonlySet<TelemetryEventLifecycleType> = options?.Phases
            ? new Set(options.Phases)
            : listener.length >= 2
                ? new Set(['start', 'end'])
                : new Set(['end']);

        this._listeners.set(listener, phases);
        let unsubscribed = false;
        return () => {
            if (unsubscribed) return;
            unsubscribed = true;
            this._listeners.delete(listener);
        };
    }

    /**
     * Epoch time origin (milliseconds) for converting relative `performance.now()` timestamps
     * (`startTime` / `endTime`) to UTC wall-clock milliseconds.
     */
    public get TimeOrigin(): number {
        if (typeof performance !== 'undefined' && typeof performance.timeOrigin === 'number') {
            return performance.timeOrigin;
        }
        return 0;
    }

    private notifyEventListeners(event: TelemetryEvent, type: TelemetryEventLifecycleType): void {
        if (this._listeners.size === 0 || IsDiagnosticCaptureSuppressed()) {
            return;
        }
        for (const [listener, phases] of this._listeners) {
            if (!phases.has(type)) {
                continue;
            }
            try {
                listener(event, type);
            } catch {
                // Listeners must never disrupt telemetry recording
            }
        }
    }

    /**
     * When the two map sweeps in {@link trimIfNeeded} last ran. They are O(n) over their maps,
     * while `trimIfNeeded` itself runs on every recorded event, so they are throttled rather than
     * paid per event.
     */
    private _lastDeepTrimAt = 0;

    /**
     * Returns the singleton instance of TelemetryManager
     */
    public static get Instance(): TelemetryManager {
        return super.getInstance<TelemetryManager>();
    }

    protected constructor() {
        super();
        this._settings = this.loadSettings();
        for (const analyzer of this.builtInAnalyzers) {
            this.RegisterAnalyzer(analyzer);
        }
    }

    // ========== CONFIGURATION ==========

    /**
     * Get a copy of current settings
     */
    public get Settings(): TelemetrySettings {
        return { ...this._settings };
    }

    /**
     * Update telemetry settings
     */
    public UpdateSettings(settings: Partial<TelemetrySettings>): void {
        this._settings = { ...this._settings, ...settings };
        this.saveSettings();
    }

    /**
     * Check if telemetry is globally enabled
     */
    public get IsEnabled(): boolean {
        return this._settings.enabled;
    }

    /**
     * Enable or disable telemetry globally
     */
    public SetEnabled(enabled: boolean): void {
        this._settings.enabled = enabled;
        this.saveSettings();
    }

    /**
     * Check if a specific category is enabled
     */
    public IsCategoryEnabled(category: TelemetryCategory): boolean {
        if (!this._settings.enabled) return false;
        const override = this._settings.categoryOverrides[category];
        return override?.enabled ?? true;
    }

    /**
     * Get the telemetry level for a specific category
     */
    public GetLevelForCategory(category: TelemetryCategory): TelemetryLevel {
        const override = this._settings.categoryOverrides[category];
        return override?.level ?? this._settings.level;
    }

    /**
     * Get the numeric value for a telemetry level
     */
    public GetLevelValue(level: TelemetryLevel): number {
        return TelemetryLevelValue[level];
    }

    // ========== EVENT RECORDING WITH STRONG TYPING ==========

    /**
     * Start tracking a RunView event
     */
    public StartEvent(
        category: 'RunView',
        operation: string,
        params: TelemetryRunViewParams | TelemetryRunViewsBatchParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking a RunQuery event
     */
    public StartEvent(
        category: 'RunQuery',
        operation: string,
        params: TelemetryRunQueryParams | TelemetryRunQueriesBatchParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking an Engine event
     */
    public StartEvent(
        category: 'Engine',
        operation: string,
        params: TelemetryEngineParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking an AI event
     */
    public StartEvent(
        category: 'AI',
        operation: string,
        params: TelemetryAIParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking a Cache event
     */
    public StartEvent(
        category: 'Cache',
        operation: string,
        params: TelemetryCacheParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking a Coalesce event
     */
    public StartEvent(
        category: 'Coalesce',
        operation: string,
        params: TelemetryCoalesceParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking a Network event
     */
    public StartEvent(
        category: 'Network',
        operation: string,
        params: TelemetryNetworkParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking a Custom event
     */
    public StartEvent(
        category: 'Custom',
        operation: string,
        params: TelemetryCustomParams,
        userId?: string
    ): string | null;

    /**
     * Start tracking an event. Returns event ID for later completion, or null if disabled.
     * Uses strongly-typed params based on the category.
     */
    public StartEvent<C extends TelemetryCategory>(
        category: C,
        operation: string,
        params: TelemetryCategoryParamsMap[C],
        userId?: string
    ): string | null {
        if (!this.IsCategoryEnabled(category)) return null;

        const level = this.GetLevelForCategory(category);
        const levelValue = this.GetLevelValue(level);
        const diagCtx = GetDiagnosticContext();
        const sanitizedParams = sanitizeTelemetryParams(params);
        const paramTraceId = (sanitizedParams as { traceId?: string })?.traceId;

        const event: TelemetryEvent = {
            id: this.generateId(),
            category,
            operation,
            fingerprint: this.generateFingerprint(category, sanitizedParams),
            startTime: this.getTimestamp(),
            userId: userId ?? diagCtx?.userId,
            traceId: paramTraceId ?? diagCtx?.traceId,
            sessionId: diagCtx?.sessionId,
            params: levelValue >= TelemetryLevelValue['standard'] ? sanitizedParams : ({} as TelemetryParamsUnion),
            stackTrace: levelValue >= TelemetryLevelValue['verbose'] ? this.captureStackTrace() : undefined,
            memoryBefore: levelValue >= TelemetryLevelValue['debug'] ? this.captureMemory() : undefined
        };

        const maxActive = this._settings.autoTrim.maxActiveEvents ?? 2000;
        if (this._settings.autoTrim.enabled && maxActive > 0 && this._activeEvents.size >= maxActive) {
            const oldestKey = this._activeEvents.keys().next().value;
            if (oldestKey !== undefined) {
                const evicted = this._activeEvents.get(oldestKey);
                this._activeEvents.delete(oldestKey);
                if (evicted) {
                    evicted.endTime = this.getTimestamp();
                    evicted.elapsedMs = evicted.endTime - evicted.startTime;
                    this.notifyEventListeners(evicted, 'end');
                }
            }
        }

        this._activeEvents.set(event.id, event);
        this.notifyEventListeners(event, 'start');
        return event.id;
    }

    /**
     * Complete an event that was started with StartEvent
     * @param eventId - The event ID returned from StartEvent
     * @param additionalParams - Optional additional parameters to merge into the event's params
     *                           Useful for adding context like cacheHit, resultCount, etc.
     */
    public EndEvent(eventId: string | null, additionalParams?: Record<string, unknown>): TelemetryEvent | null {
        if (!eventId) return null;

        const event = this._activeEvents.get(eventId);
        if (!event) return null;

        this._activeEvents.delete(eventId);

        // Merge additional params if provided
        if (additionalParams) {
            event.params = sanitizeTelemetryParams({ ...event.params, ...additionalParams } as TelemetryParamsUnion);
            const mergedTraceId = (event.params as { traceId?: string })?.traceId;
            if (mergedTraceId && !event.traceId) {
                event.traceId = mergedTraceId;
            }
        }

        event.endTime = this.getTimestamp();
        event.elapsedMs = event.endTime - event.startTime;

        const level = this.GetLevelForCategory(event.category);
        if (this.GetLevelValue(level) >= TelemetryLevelValue['debug']) {
            event.memoryAfter = this.captureMemory();
        }

        this._events.push(event);
        this.updatePattern(event);
        this.runAnalyzers(event);
        this.trimIfNeeded();
        this.notifyEventListeners(event, 'end');

        return event;
    }

    /**
     * Record a completed RunView event directly
     */
    public RecordEvent(
        category: 'RunView',
        operation: string,
        params: TelemetryRunViewParams | TelemetryRunViewsBatchParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed RunQuery event directly
     */
    public RecordEvent(
        category: 'RunQuery',
        operation: string,
        params: TelemetryRunQueryParams | TelemetryRunQueriesBatchParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed Engine event directly
     */
    public RecordEvent(
        category: 'Engine',
        operation: string,
        params: TelemetryEngineParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed AI event directly
     */
    public RecordEvent(
        category: 'AI',
        operation: string,
        params: TelemetryAIParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed Cache event directly
     */
    public RecordEvent(
        category: 'Cache',
        operation: string,
        params: TelemetryCacheParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed Coalesce event directly
     */
    public RecordEvent(
        category: 'Coalesce',
        operation: string,
        params: TelemetryCoalesceParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed Network event directly
     */
    public RecordEvent(
        category: 'Network',
        operation: string,
        params: TelemetryNetworkParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Record a completed Custom event directly
     */
    public RecordEvent(
        category: 'Custom',
        operation: string,
        params: TelemetryCustomParams,
        elapsedMs: number,
        userId?: string
    ): void;

    /**
     * Convenience method for recording a completed event directly with strong typing
     */
    public RecordEvent<C extends TelemetryCategory>(
        category: C,
        operation: string,
        params: TelemetryCategoryParamsMap[C],
        elapsedMs: number,
        userId?: string
    ): void {
        if (!this.IsCategoryEnabled(category)) return;

        const level = this.GetLevelForCategory(category);
        const levelValue = this.GetLevelValue(level);
        const now = this.getTimestamp();
        const diagCtx = GetDiagnosticContext();
        const sanitizedParams = sanitizeTelemetryParams(params);
        const paramTraceId = (sanitizedParams as { traceId?: string })?.traceId;

        const event: TelemetryEvent = {
            id: this.generateId(),
            category,
            operation,
            fingerprint: this.generateFingerprint(category, sanitizedParams),
            startTime: now - elapsedMs,
            endTime: now,
            elapsedMs,
            userId: userId ?? diagCtx?.userId,
            traceId: paramTraceId ?? diagCtx?.traceId,
            sessionId: diagCtx?.sessionId,
            params: levelValue >= TelemetryLevelValue['standard'] ? sanitizedParams : ({} as TelemetryParamsUnion),
            stackTrace: levelValue >= TelemetryLevelValue['verbose'] ? this.captureStackTrace() : undefined
        };

        this._events.push(event);
        this.updatePattern(event);
        this.runAnalyzers(event);
        this.trimIfNeeded();
        // RecordEvent has no real "start" moment (the event is already complete), but both
        // lifecycle phases fire in immediate succession so OTel-style span bridges that track
        // open spans by event id see a balanced start/end pair rather than an orphaned 'end'.
        this.notifyEventListeners(event, 'start');
        this.notifyEventListeners(event, 'end');
    }

    // ========== PATTERN DETECTION ==========

    private updatePattern(event: TelemetryEvent): void {
        if (!this._settings.duplicateDetection.enabled) return;
        // Exempt events don't form or contribute to duplicate-RunView patterns.
        if (this.isEventExempt(event)) return;

        let pattern = this._patterns.get(event.fingerprint);
        const now = this.getTimestamp();

        if (!pattern) {
            pattern = {
                fingerprint: event.fingerprint,
                category: event.category,
                operation: event.operation,
                sampleParams: event.params,
                count: 0,
                totalElapsedMs: 0,
                avgElapsedMs: 0,
                minElapsedMs: Infinity,
                maxElapsedMs: 0,
                callerLocations: new Map(),
                firstSeen: now,
                lastSeen: now,
                windowStartTime: now
            };
            this._patterns.set(event.fingerprint, pattern);
        }

        // Reset window if expired
        if (now - pattern.windowStartTime > this._settings.duplicateDetection.windowMs) {
            pattern.count = 0;
            pattern.totalElapsedMs = 0;
            pattern.callerLocations.clear();
            pattern.windowStartTime = now;
        }

        // Update stats
        pattern.count++;
        pattern.lastSeen = now;
        if (event.elapsedMs != null) {
            pattern.totalElapsedMs += event.elapsedMs;
            pattern.avgElapsedMs = pattern.totalElapsedMs / pattern.count;
            pattern.minElapsedMs = Math.min(pattern.minElapsedMs, event.elapsedMs);
            pattern.maxElapsedMs = Math.max(pattern.maxElapsedMs, event.elapsedMs);
        }

        // Track call sites
        if (event.stackTrace) {
            const location = this.extractCallerLocation(event.stackTrace);
            pattern.callerLocations.set(
                location,
                (pattern.callerLocations.get(location) || 0) + 1
            );
        }
    }

    // ========== QUERIES ==========

    /**
     * Get events matching the filter criteria
     */
    public GetEvents(filter?: {
        category?: TelemetryCategory;
        operation?: string;
        minElapsedMs?: number;
        since?: number;
        limit?: number;
    }): TelemetryEvent[] {
        let results = [...this._events];

        if (filter?.category) {
            results = results.filter(e => e.category === filter.category);
        }
        if (filter?.operation) {
            results = results.filter(e => e.operation === filter.operation);
        }
        if (filter?.minElapsedMs != null) {
            results = results.filter(e => (e.elapsedMs ?? 0) >= filter.minElapsedMs!);
        }
        if (filter?.since != null) {
            results = results.filter(e => e.startTime >= filter.since!);
        }
        if (filter?.limit) {
            results = results.slice(-filter.limit);
        }

        return results;
    }

    /**
     * Get patterns matching the filter criteria
     */
    public GetPatterns(filter?: {
        category?: TelemetryCategory;
        minCount?: number;
        sortBy?: 'count' | 'totalTime' | 'avgTime';
    }): TelemetryPattern[] {
        let results = [...this._patterns.values()];

        if (filter?.category) {
            results = results.filter(p => p.category === filter.category);
        }
        if (filter?.minCount != null) {
            results = results.filter(p => p.count >= filter.minCount!);
        }

        const sortBy = filter?.sortBy ?? 'count';
        results.sort((a, b) => {
            switch (sortBy) {
                case 'count': return b.count - a.count;
                case 'totalTime': return b.totalElapsedMs - a.totalElapsedMs;
                case 'avgTime': return b.avgElapsedMs - a.avgElapsedMs;
            }
        });

        return results;
    }

    /**
     * Get patterns with duplicate calls (count >= minCount)
     */
    public GetDuplicates(minCount: number = 2): TelemetryPattern[] {
        return this.GetPatterns({ minCount, sortBy: 'count' });
    }

    /**
     * Get active events that haven't completed yet
     */
    public GetActiveEvents(): TelemetryEvent[] {
        return [...this._activeEvents.values()];
    }

    // ========== ANALYZER SYSTEM ==========

    /**
     * Register a custom analyzer
     */
    public RegisterAnalyzer(analyzer: TelemetryAnalyzer): void {
        this._analyzers.push(analyzer);
    }

    /**
     * Unregister an analyzer by name
     */
    public UnregisterAnalyzer(name: string): void {
        this._analyzers = this._analyzers.filter(a => a.name !== name);
    }

    /**
     * Get all registered analyzers
     */
    public GetAnalyzers(): TelemetryAnalyzer[] {
        return [...this._analyzers];
    }

    /**
     * Get insights matching the filter criteria
     */
    public GetInsights(filter?: {
        severity?: TelemetryInsightSeverity;
        category?: string;
        entityName?: string;
        limit?: number;
    }): TelemetryInsight[] {
        let results = [...this._insights];

        if (filter?.severity) {
            results = results.filter(i => i.severity === filter.severity);
        }
        if (filter?.category) {
            results = results.filter(i => i.category === filter.category);
        }
        if (filter?.entityName) {
            results = results.filter(i => i.entityName === filter.entityName);
        }
        if (filter?.limit) {
            results = results.slice(-filter.limit);
        }

        return results;
    }

    /**
     * True when an event opted out of the optimization/redundancy analyzers via
     * `RunViewParams.Telemetry.Exempt` (threaded into the event params as `Exempt`).
     */
    private isEventExempt(event: TelemetryEvent): boolean {
        const p = event.params as { Exempt?: boolean } | undefined;
        return p?.Exempt === true;
    }

    /**
     * Verbose-only breadcrumb so an exempted query — and the caller's justification — is still
     * auditable in telemetry logging even though it produced no warning.
     */
    private logExemptEvent(event: TelemetryEvent): void {
        const level = this.GetLevelForCategory(event.category);
        if (this.GetLevelValue(level) < TelemetryLevelValue['verbose']) return;
        const p = event.params as { EntityName?: string; Entities?: string[]; ExemptReason?: string };
        const target = p.EntityName ?? (Array.isArray(p.Entities) ? p.Entities.filter(Boolean).join(', ') : event.operation);
        const reason = p.ExemptReason ? ` — ${p.ExemptReason}` : '';
        // eslint-disable-next-line no-console
        console.log(`💡 [Telemetry] Analysis exempt for ${event.category} "${target}"${reason}`);
    }

    private runAnalyzers(event: TelemetryEvent): void {
        if (!this._settings.analyzers.enabled) return;

        // Caller explicitly opted this query out of the optimization/redundancy analyzers. It is also
        // excluded from the analyzer context (buildAnalyzerContext) and from duplicate-pattern counts
        // (updatePattern), so it neither produces nor contributes to noise warnings.
        if (this.isEventExempt(event)) {
            this.logExemptEvent(event);
            return;
        }

        this.analyzerDepth++;
        try {
            this.dispatchAnalyzers(event, this.buildAnalyzerContext());
        } finally {
            this.analyzerDepth--;
        }
    }

    private dispatchAnalyzers(event: TelemetryEvent, context: TelemetryAnalyzerContext): void {
        for (const analyzer of this._analyzers) {
            try {
                const insight = analyzer.analyze(event, context);
                if (insight && this.shouldEmitInsight(insight)) {
                    // Correct cache-oriented advice for entities that have caching disabled — the
                    // finding stands, but "cache it" is replaced with a dedupe/consolidate suggestion.
                    this.adjustSuggestionForCacheability(insight);
                    this._insights.push(insight);
                    this.emitInsightWarning(insight);
                }
            } catch (error) {
                // Don't let analyzer errors break telemetry
                console.warn(`Telemetry analyzer ${analyzer.name} error:`, error);
            }
        }
    }

    private buildAnalyzerContext(): TelemetryAnalyzerContext {
        // Fix both boundaries before dispatch, even if a nested notification appends another event.
        const history = this._events;
        const end = history.length;
        const start = Math.max(0, end - ANALYZER_WINDOW_SIZE);
        const snapshot = () => history.slice(start, end).filter(e => !this.isEventExempt(e));

        // A plugin can keep the context beyond this call or modify its snapshot. Preserve the
        // original eager, shared array in that case and never hand it a reference to the full log.
        if (this._analyzers.some(analyzer => !this.builtInAnalyzers.includes(analyzer))) {
            return { recentEvents: snapshot(), patterns: this._patterns, getEngineLoadedEntities: this.getEngineLoadedEntities };
        }

        return new BuiltInAnalyzerContext(
            this._patterns, this.getEngineLoadedEntities, snapshot,
            entity => this.hasThreeVariations(history, start, end, entity),
            (name, title, entity) => this.recentlyEmitted(this.dedupeKey(name, title, entity), Date.now()),
        );
    }

    /**
     * Reject the common repeated read without allocating a history snapshot, event lists or a Set.
     * Once three fingerprints exist the analyzer still computes exact counts and IDs in log order.
     * Read live events because callers can retain and mutate params, including their exemption.
     */
    private hasThreeVariations(history: TelemetryEvent[], start: number, end: number, entityName: string): boolean {
        let first: string | undefined;
        let second: string | undefined;
        for (let i = end - 1; i >= start; i--) {
            const event = history[i];
            if (event.category !== 'RunView' || event.fingerprint === first || event.fingerprint === second) continue;
            if (!IsSingleRunViewParams(event.params) || event.params.EntityName !== entityName || this.isEventExempt(event)) continue;
            if (first === undefined) first = event.fingerprint;
            else if (second === undefined) second = event.fingerprint;
            else return true;
        }
        return false;
    }

    private getEngineLoadedEntities(): Map<string, string[]> {
        const g = GetGlobalObjectStore();
        return g?.__MJ_ENGINE_REGISTRY__?.GetEntityLoadTracking?.() || new Map();
    }

    /**
     * Analyzers whose advice is "load/cache this entity in a dedicated engine". That advice is
     * nonsensical for entities that have explicitly opted out of caching (`EntityInfo.AllowCaching`
     * = false) — typically large, append-only tables (agent sessions, prompt runs, record changes)
     * that should never be bulk-loaded into a process-wide engine cache.
     */
    private static readonly ENGINE_CACHE_SUGGESTION_ANALYZERS = new Set<string>([
        'SameEntityMultipleCallsAnalyzer',
        'EngineOverlapAnalyzer',
    ]);

    /**
     * Analyzers whose FINDING is valid for any entity, but whose default suggestion recommends
     * caching. For an `AllowCaching=false` entity we keep the finding (a real duplicate / redundant
     * read is worth knowing) but swap the suggestion — "cache it" is not actionable when caching is
     * deliberately disabled, so we steer the reader to dedupe/consolidate at the call site instead.
     */
    private static readonly CACHE_SUGGESTION_REWRITE_ANALYZERS = new Set<string>([
        'DuplicateRunViewAnalyzer',
    ]);

    /** Replacement suggestion for cache-oriented findings on a non-cacheable entity. */
    private static readonly NON_CACHEABLE_DEDUPE_SUGGESTION =
        'This entity has caching disabled (AllowCaching=false), so caching is not an option — ' +
        'deduplicate or consolidate the identical call at the call site (read once and reuse), or ' +
        'mark an intentional repeat with RunView Telemetry.Exempt';

    /**
     * True when the entity has explicitly opted out of caching (`EntityInfo.AllowCaching = false`).
     * Reuses that metadata flag as the single source of truth. Fails open (false) when metadata is
     * unavailable, or when `entityName` isn't a single resolvable entity (e.g. a batch insight whose
     * entityName is a comma-joined list).
     */
    private isNonCacheableEntity(entityName?: string): boolean {
        if (!entityName) return false;
        try {
            // telemetry aggregates RunView calls process-wide; AllowCaching is structural entity
            // metadata and this check fails open if the provider is unavailable.
            return Metadata.Provider?.EntityByName?.(entityName)?.AllowCaching === false; // global-provider-ok: process-wide telemetry, structural metadata, fails open
        } catch {
            return false;
        }
    }

    /**
     * True when `insight` is a pure engine-caching suggestion for an entity that has caching disabled.
     * Such insights have no residual value once the cache advice is removed, so they are fully suppressed.
     */
    private isCacheSuggestionForNonCachedEntity(insight: TelemetryInsight): boolean {
        return TelemetryManager.ENGINE_CACHE_SUGGESTION_ANALYZERS.has(insight.analyzerName)
            && this.isNonCacheableEntity(insight.entityName);
    }

    /**
     * For a non-cacheable entity, rewrite a caching-oriented suggestion (e.g. DuplicateRunView's
     * "Cache the result or use an engine") to a dedupe/consolidate one. The finding is unchanged and
     * still emitted — only the advice is corrected. No-op for cacheable entities and other analyzers.
     */
    private adjustSuggestionForCacheability(insight: TelemetryInsight): void {
        if (TelemetryManager.CACHE_SUGGESTION_REWRITE_ANALYZERS.has(insight.analyzerName)
            && this.isNonCacheableEntity(insight.entityName)) {
            insight.suggestion = TelemetryManager.NON_CACHEABLE_DEDUPE_SUGGESTION;
        }
    }

    private dedupeKey(analyzer: string, title: string, entityName?: string): string {
        return `${analyzer}:${entityName || ''}:${title}`;
    }

    private recentlyEmitted(key: string, now: number): boolean {
        const lastEmit = this._insightDedupeWindow.get(key);
        return !!lastEmit && now - lastEmit < this._settings.analyzers.dedupeWindowMs;
    }

    private shouldEmitInsight(insight: TelemetryInsight): boolean {
        // Suppress "create/use a dedicated engine" suggestions for entities that have opted out of
        // caching — the AllowCaching=false flag already declares them unsuitable for engine caching.
        if (this.isCacheSuggestionForNonCachedEntity(insight)) {
            return false;
        }

        const now = Date.now();
        const key = this.dedupeKey(insight.analyzerName, insight.title, insight.entityName);
        if (this.recentlyEmitted(key, now)) return false;

        this._insightDedupeWindow.set(key, now);
        return true;
    }

    private emitInsightWarning(insight: TelemetryInsight): void {
        // Emit through WarningManager for console output
        this.recordTelemetryInsightToWarningManager(insight);
    }

    /**
     * Record a telemetry insight to the warning manager for debounced output
     */
    private recordTelemetryInsightToWarningManager(insight: TelemetryInsight): void {
        const config = WarningManager.Instance.GetConfig();
        if (config.DisableWarnings) return;

        const severityIcon = {
            'info': 'ℹ️',
            'warning': '⚠️',
            'optimization': '💡'
        }[insight.severity];

        const message = `${severityIcon} [Telemetry/${insight.category}] ${insight.title}\n` +
            `   ${insight.message}\n` +
            `   💡 ${insight.suggestion}`;

        // Use console.info for telemetry insights to distinguish from warnings
        console.info(message);
    }

    // ========== FINGERPRINT GENERATION WITH TYPE GUARDS ==========

    private generateId(): string {
        return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
    }

    /**
     * Generate a fingerprint for duplicate detection using type guards
     */
    private generateFingerprint(
        category: TelemetryCategory,
        params: TelemetryParamsUnion
    ): string {
        let keyParams: Record<string, unknown>;

        switch (category) {
            case 'RunView':
                keyParams = this.generateRunViewFingerprint(params as TelemetryRunViewParams | TelemetryRunViewsBatchParams);
                break;
            case 'RunQuery':
                keyParams = this.generateRunQueryFingerprint(params as TelemetryRunQueryParams);
                break;
            case 'Engine':
                keyParams = this.generateEngineFingerprint(params as TelemetryEngineParams);
                break;
            case 'AI':
                keyParams = this.generateAIFingerprint(params as TelemetryAIParams);
                break;
            case 'Cache':
                keyParams = this.generateCacheFingerprint(params as TelemetryCacheParams);
                break;
            case 'Network':
                keyParams = this.generateNetworkFingerprint(params as TelemetryNetworkParams);
                break;
            default:
                keyParams = params as Record<string, unknown>;
        }

        return `${category}:${JSON.stringify(keyParams)}`;
    }

    /**
     * Generate fingerprint for RunView operations
     */
    private generateRunViewFingerprint(params: TelemetryRunViewParams | TelemetryRunViewsBatchParams): Record<string, unknown> {
        if (IsBatchRunViewParams(params)) {
            // Batch operation - fingerprint from per-view (entity, filter, orderBy, cursor) tuples.
            // Including the per-view filter/orderBy (when recorded) means two batches over the
            // SAME entity set but DIFFERENT filters get DISTINCT fingerprints — previously they
            // collided on entity-set alone and were falsely flagged as duplicate RunViews.
            // The pagination cursors (StartRow / AfterKey) are in the tuple for the same reason
            // the single-view branch carries them: a paginated sweep issues page after page over
            // one entity+filter+orderBy, and without the cursor every page collapses onto one
            // fingerprint and trips the Duplicate analyzer from page 2 onward. That path is hit
            // even by size-1 batches, because ProviderBase.RunView routes BypassCache / AfterKey
            // reads (server) and ALL reads (client) through RunViews([params]).
            // Tuples are sorted so batch ordering doesn't affect the fingerprint (parity with
            // the prior entity-only behavior, which sorted the entity list).
            const viewTuples = params.Entities
                .map((entity, index) => {
                    const e = entity?.toLowerCase().trim();
                    if (!e) {
                        return undefined;
                    }
                    const filter = params.Filters?.[index]?.toLowerCase().trim() ?? '';
                    const orderBy = params.OrderBys?.[index]?.toLowerCase().trim() ?? '';
                    // StartRow 0 and "no StartRow" are the same query, so both normalize to ''.
                    // Otherwise an explicit 0 wouldn't match an omitted cursor and a genuinely
                    // duplicated first-page read would go undetected.
                    const rawStartRow = params.StartRows?.[index];
                    const startRow = rawStartRow ? String(rawStartRow) : '';
                    const afterKey = params.AfterKeys?.[index]?.trim() ?? '';
                    const abv = params.AlternateBaseViews?.[index]?.toLowerCase().trim() ?? '';
                    return abv
                        ? `${e}\x1f${filter}\x1f${orderBy}\x1f${startRow}\x1f${afterKey}\x1f${abv}`
                        : `${e}\x1f${filter}\x1f${orderBy}\x1f${startRow}\x1f${afterKey}`;
                })
                .filter((t): t is string => Boolean(t))
                .sort();
            // Use a hash for long batches to keep the fingerprint manageable
            const viewKey = viewTuples.length > 5
                ? this.simpleHash(viewTuples.join('|'))
                : viewTuples.join('|');
            return {
                batch: true,
                batchSize: params.BatchSize,
                views: viewKey
            };
        } else {
            // Single operation. Pagination cursors (StartRow / AfterKey) are part of the key so that
            // consecutive pages of a sweep over the same entity+filter+orderBy are DISTINCT
            // fingerprints — otherwise page 2 collides with page 1 and trips the Duplicate analyzer.
            // StartRow 0 and "no StartRow" are the same query (same rule as the batch branch above):
            // both normalize to undefined so JSON.stringify drops the key for both and a genuinely
            // duplicated first-page read is still detected.
            return {
                entity: params.EntityName?.toLowerCase().trim(),
                alternateBaseView: params.AlternateBaseView?.toLowerCase().trim() || undefined,
                filter: params.ExtraFilter?.toLowerCase().trim(),
                orderBy: params.OrderBy?.toLowerCase().trim(),
                resultType: params.ResultType,
                startRow: params.StartRow || undefined,
                afterKey: params.AfterKey?.trim() || undefined
            };
        }
    }

    /**
     * Generate fingerprint for RunQuery operations
     */
    private generateRunQueryFingerprint(params: TelemetryRunQueryParams | TelemetryRunQueriesBatchParams): Record<string, unknown> {
        if (IsBatchRunQueryParams(params)) {
            // Batch operation - create fingerprint from sorted query list
            const sortedQueries = [...params.Queries]
                .map(q => q?.toLowerCase().trim())
                .filter(Boolean)
                .sort();
            const queryKey = sortedQueries.length > 5
                ? this.simpleHash(sortedQueries.join('|'))
                : sortedQueries.join('|');
            return {
                batch: true,
                batchSize: params.BatchSize,
                queries: queryKey
            };
        } else {
            return {
                queryId: params.QueryID,
                queryName: params.QueryName?.toLowerCase().trim(),
                categoryPath: params.CategoryPath?.toLowerCase().trim()
            };
        }
    }

    /**
     * Generate fingerprint for Engine operations
     */
    private generateEngineFingerprint(params: TelemetryEngineParams): Record<string, unknown> {
        return {
            engine: params.engineClass,
            operation: params.operation
        };
    }

    /**
     * Generate fingerprint for AI operations
     */
    private generateAIFingerprint(params: TelemetryAIParams): Record<string, unknown> {
        return {
            modelId: params.modelID,
            modelName: params.modelName?.toLowerCase().trim(),
            promptId: params.promptID,
            promptName: params.promptName?.toLowerCase().trim(),
            operationType: params.operationType
        };
    }

    /**
     * Generate fingerprint for Cache operations
     */
    private generateCacheFingerprint(params: TelemetryCacheParams): Record<string, unknown> {
        return {
            cacheType: params.cacheType,
            operation: params.operation,
            entityName: params.entityName?.toLowerCase().trim(),
            fingerprint: params.fingerprint
        };
    }

    /**
     * Generate fingerprint for Network operations
     */
    private generateNetworkFingerprint(params: TelemetryNetworkParams): Record<string, unknown> {
        return {
            method: params.method,
            url: params.url
        };
    }

    /**
     * Simple hash function for creating short fingerprints from long strings.
     * Not cryptographic, just for deduplication purposes.
     */
    private simpleHash(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32-bit integer
        }
        // Convert to hex and ensure positive
        return (hash >>> 0).toString(16);
    }

    private captureStackTrace(): string {
        const stack = new Error().stack || '';
        return this.cleanStackTrace(stack);
    }

    private cleanStackTrace(stack: string): string {
        const lines = stack.split('\n');
        return lines
            .filter(line => {
                // Filter out noise
                if (line.includes('TelemetryManager')) return false;
                if (line.includes('node_modules')) return false;
                if (line.includes('webpack')) return false;
                if (line.includes('zone.js')) return false;
                if (line.includes('<anonymous>')) return false;
                return true;
            })
            .slice(0, 10)  // Limit depth
            .join('\n');
    }

    private extractCallerLocation(stack: string): string {
        const lines = stack.split('\n');
        // Return first meaningful line
        return lines[0] || 'unknown';
    }

    private captureMemory(): MemorySnapshot {
        // Node.js
        if (typeof process !== 'undefined' && process.memoryUsage) {
            const mem = process.memoryUsage();
            return {
                heapUsed: mem.heapUsed,
                heapTotal: mem.heapTotal,
                timestamp: Date.now()
            };
        }

        // Browser (Chrome only)
        if (typeof performance !== 'undefined') {
            const perfWithMemory = performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } };
            if (perfWithMemory.memory) {
                return {
                    heapUsed: perfWithMemory.memory.usedJSHeapSize,
                    heapTotal: perfWithMemory.memory.totalJSHeapSize,
                    timestamp: Date.now()
                };
            }
        }

        return { heapUsed: 0, heapTotal: 0, timestamp: Date.now() };
    }

    private getTimestamp(): number {
        // Use performance.now() if available for better precision
        if (typeof performance !== 'undefined' && performance.now) {
            return performance.now();
        }
        return Date.now();
    }

    private trimIfNeeded(): void {
        if (!this._settings.autoTrim.enabled) return;

        const { maxEvents, maxAgeMs } = this._settings.autoTrim;
        const now = this.getTimestamp();

        // Trim by age (fast-path O(1) check on head when oldest event is still within maxAgeMs)
        if (maxAgeMs && this._events.length > 0 && now - this._events[0].startTime >= maxAgeMs) {
            this._events = this._events.filter(e => now - e.startTime < maxAgeMs);
        }

        // Trim by count
        if (maxEvents && this._events.length > maxEvents) {
            // In steady state we retire just one event. A nested completion must
            // leave the outer analyzer's lazy snapshot and its indices intact.
            if (this.analyzerDepth === 0 && this._events.length === maxEvents + 1) {
                this._events.shift();
            } else {
                this._events = this._events.slice(-maxEvents);
            }
        }

        // Three collections derived from `_events` need bounding on the same schedule: `_insights`
        // gains an entry per emitted warning, `_patterns` one per distinct fingerprint — and every
        // new filter combination is a distinct fingerprint — and `_insightDedupeWindow` one per
        // dedupe key. Unbounded, they retain for the life of the process.
        const maxInsights = this._settings.autoTrim.maxInsights ?? 1000;
        if (maxInsights && this._insights.length > maxInsights) {
            this._insights = this._insights.slice(-maxInsights);
        }

        // The sweeps below walk whole maps, so they are throttled rather than run per event. Both
        // collections are bounded by time rather than count: an entry that stops recurring should age
        // out, while one that keeps recurring is live data a count cap would evict for nothing.
        if (now - this._lastDeepTrimAt > DEEP_TRIM_INTERVAL_MS) {
            this._lastDeepTrimAt = now;
            if (maxAgeMs) {
                for (const [fingerprint, pattern] of this._patterns) {
                    if (now - pattern.lastSeen > maxAgeMs) {
                        this._patterns.delete(fingerprint);
                    }
                }
            }
            // Dedupe keys are stamped with wall-clock time (see the dedupe check), not the
            // performance clock `now` reads, so they must age against the same clock.
            const dedupeWindowMs = this._settings.analyzers?.dedupeWindowMs ?? 30000;
            const wallNow = Date.now();
            for (const [key, seenAt] of this._insightDedupeWindow) {
                if (wallNow - seenAt > dedupeWindowMs) {
                    this._insightDedupeWindow.delete(key);
                }
            }
        }
    }

    private loadSettings(): TelemetrySettings {
        try {
            // Use localStorage if available (browser), otherwise use global store
            if (typeof localStorage !== 'undefined') {
                const stored = localStorage.getItem(TELEMETRY_SETTINGS_KEY);
                if (stored) {
                    return { ...DEFAULT_SETTINGS, ...JSON.parse(stored) };
                }
            }
        } catch {
            // Ignore storage errors
        }
        return { ...DEFAULT_SETTINGS };
    }

    private saveSettings(): void {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(TELEMETRY_SETTINGS_KEY, JSON.stringify(this._settings));
            }
        } catch {
            // Ignore storage errors
        }
    }

    // ========== CLEAR / RESET ==========

    /**
     * Clear all recorded events and patterns
     */
    public Clear(): void {
        this._events = [];
        this._patterns.clear();
        this._activeEvents.clear();
    }

    /**
     * Clear only patterns (keeps events)
     */
    public ClearPatterns(): void {
        this._patterns.clear();
    }

    /**
     * Clear insights
     */
    public ClearInsights(): void {
        this._insights = [];
        this._insightDedupeWindow.clear();
    }

    /**
     * Reset everything including settings
     */
    public Reset(): void {
        this.Clear();
        this.ClearInsights();
        this._settings = { ...DEFAULT_SETTINGS };
        this.saveSettings();
    }

    // ========== STATISTICS ==========

    /**
     * Get summary statistics
     */
    public GetStats(): {
        totalEvents: number;
        totalPatterns: number;
        totalInsights: number;
        activeEvents: number;
        byCategory: Record<TelemetryCategory, { events: number; avgMs: number }>;
    } {
        const byCategory: Record<TelemetryCategory, { events: number; totalMs: number }> = {
            RunView: { events: 0, totalMs: 0 },
            RunQuery: { events: 0, totalMs: 0 },
            Engine: { events: 0, totalMs: 0 },
            Network: { events: 0, totalMs: 0 },
            AI: { events: 0, totalMs: 0 },
            Cache: { events: 0, totalMs: 0 },
            Coalesce: { events: 0, totalMs: 0 },
            Custom: { events: 0, totalMs: 0 },
            Integration: { events: 0, totalMs: 0 }
        };

        for (const event of this._events) {
            byCategory[event.category].events++;
            byCategory[event.category].totalMs += event.elapsedMs || 0;
        }

        const byCategoryWithAvg: Record<TelemetryCategory, { events: number; avgMs: number }> = {} as Record<TelemetryCategory, { events: number; avgMs: number }>;
        for (const cat of Object.keys(byCategory) as TelemetryCategory[]) {
            const data = byCategory[cat];
            byCategoryWithAvg[cat] = {
                events: data.events,
                avgMs: data.events > 0 ? data.totalMs / data.events : 0
            };
        }

        return {
            totalEvents: this._events.length,
            totalPatterns: this._patterns.size,
            totalInsights: this._insights.length,
            activeEvents: this._activeEvents.size,
            byCategory: byCategoryWithAvg
        };
    }
}
