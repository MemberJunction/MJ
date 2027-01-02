import { BaseEntity, BaseEntityEvent } from "./baseEntity";
import { CheckedViewProjection } from './checkedViewProjection';
import { FrozenViewProjection } from './frozenViewProjection';
import { FrozenViewNormalization, type NativeViewBudget } from './frozenViewNormalization';
import { MetadataSnapshotTimes } from './metadataSnapshotTimes';
import { IsTransportError } from './transportError';
import { PickPreferredEntityDocument, type EntityDocumentCandidate } from "./entityDocumentSelection";
import { EntityDependency, EntityDocumentTypeInfo, EntityFieldTSType, EntityIndexInfo, EntityInfo, EntityPermissionType, FieldSecurityDenialMessage, FieldSecurityError, IsClientSafeRefusal, MarkClientSafeRefusal, RecordDependency, RecordMergeRequest, RecordMergeResult } from "./entityInfo";
import { GetEffectiveAlternateBaseViewName, IsExplicitBaseViewOverride } from "./alternateBaseViews";
import { IEntityDataProvider, IMetadataProvider, MetadataSweepResult, ProviderConfigDataBase, MetadataInfo, ILocalStorageProvider, IFileSystemProvider, DatasetResultType, DatasetItemResultType, DatasetStatusResultType, DatasetItemFilterType, EntityRecordNameInput, EntityRecordNameResult, ProviderType, PotentialDuplicateRequest, PotentialDuplicateResponse, EntityMergeOptions, GetEntityObjectOptions, GetRecordDependenciesOptions, AllMetadata, IRunViewProvider, RunViewResult, IRunQueryProvider, RunQueryResult, RunViewWithCacheCheckParams, RunViewsWithCacheCheckResponse, RunViewCacheStatus, RunViewWithCacheCheckResult, FullTextSearchParams, FullTextSearchResult, FullTextSearchResultItem, SearchEntityParams, SearchEntitiesOptions, EntitySearchResult, IRemoteOperationProvider, RemoteOpInvokeOptions, RemoteOpResult } from "./interfaces";
import { RecordChangeEntityIDField, RecordChangeFieldSecurityProjector, RecordChangePayloadFields } from "./recordChangeFieldSecurity";
import { ComputeRRF, ScoredCandidate } from "./scoring/ReciprocalRankFusion";
import { CODE_FALLBACK_LIMITS, LimitsConfigResolver } from "./limitsConfig";
import { RunQueryParams } from "./runQuery";
import { LocalCacheManager, CachedRunViewResult, CacheCategory } from "./localCacheManager";
import type { CacheChangedEvent, QueryDefinitionSignature } from "./localCacheManager";
import { ApplicationInfo } from "../generic/applicationInfo";
import { AuditLogTypeInfo, AuthorizationInfo, AuthorizationRoleInfo, RoleInfo, RowLevelSecurityFilterInfo, UserInfo } from "./securityInfo";
import { TransactionGroupBase } from "./transactionGroup";
import { MJGlobal, MJEvent, MJEventType, NormalizeUUID, SafeJSONParse, UUIDsEqual, UUIDSet, GroupByUUID, IndexByUUID, EscapeSQLString, ordinalCompare } from "@memberjunction/global";
import { FieldSecuritySQLContext, FieldSecuritySQLGate, FieldSecurityViolation } from "./fieldSecuritySQLGate";
import { TelemetryManager } from "./telemetryManager";
import { LogDebug, LogError, LogStatus, LogStatusEx, LogWarning } from "./logging";
import { CoalescedCaller, SettleCoalescedBatch } from "./coalescedBatch";
import { QueryCategoryInfo, QueryFieldInfo, QueryInfo, QueryPermissionInfo, QueryEntityInfo, QueryParameterInfo, QueryDependencyInfo, SQLDialectInfo, QuerySQLInfo } from "./queryInfo";
import { QueryExecutionSpec } from "./queryExecutionSpec";
import { LibraryInfo } from "./libraryInfo";
import { CompositeKey } from "./compositeKey";
import { ExplorerNavigationItem } from "./explorerNavigationItem";
import { Metadata } from "./metadata";
import { RunView, RunViewParams, GetServerSecurityPredicates, IsMaterializedDataSource, ExtractRunViewParameterNames } from "../views/runView";
import { DatabasePlatform, PlatformSQL, IsPlatformSQL } from "./platformSQL";
import { Observable, Subscription } from "rxjs";
import { GetDataHooks, IsPostRunViewProtectedEntity, PreRunViewHook, PostRunViewHook } from "./dataHooks";
import { TransformSimpleObjectToEntityObject } from "./util";
import { LoadRelatedRecordsBatched } from "./relatedRecordBatchLoader";
import { ContextToken, GetLocalTimeZone } from "./contextTokens";
import { FindQueryContextTokens, QueryContextCacheValues } from "./queryTemplateContext";
import { CompositeFilterSQLCompiler } from "./filters/compositeFilterSQL";
import { RequiresRuntimeFilterCompilation, UserViewRequiresRuntimeFilterCompilation, type RuntimeFilterUserViewLike } from "./filters/filter.types";
import { WellKnownUserSource } from "./wellKnownUserSource";
import { ComputeRunQueryRLSScopeKey, RLSSessionContext } from "./rlsSessionIdentity";
import { AgentExecutionContext } from "./agentExecutionContext";



/**
 * Creates a new instance of AllMetadata from a simple object.
 * Handles deserialization and proper instantiation of all metadata classes.
 * @param data - The raw metadata object to convert
 * @param md - The metadata provider for context
 * @returns A fully populated AllMetadata instance with proper type instances
 */
export function MetadataFromSimpleObject(data: any, md: IMetadataProvider): AllMetadata | undefined {
    try {
        const newObject = MetadataFromSimpleObjectWithoutUser(data, md);
        if (!newObject) {
            LogError('MetadataFromSimpleObject: MetadataFromSimpleObjectWithoutUser returned undefined');
            return undefined;
        }
        newObject.CurrentUser = data.CurrentUser ? new UserInfo(md, data.CurrentUser) : null;

        return newObject;
    }
    catch (e) {
        LogError(`MetadataFromSimpleObject failed: ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
    }
}

/**
 * Creates a new instance of AllMetadata from a simple object, but does NOT set the CurrentUser property
 * Handles deserialization and proper instantiation of all metadata classes.
 * @param data - The raw metadata object to convert
 * @param md - The metadata provider for context
 * @returns A fully populated AllMetadata instance with proper type instances
 */
export function MetadataFromSimpleObjectWithoutUser(data: any, md: IMetadataProvider): AllMetadata | undefined {
    try {
        const returnMetadata: AllMetadata = new AllMetadata();
        // now iterate through the AllMetadataMapping array and construct the return type
        for (let m of AllMetadataArrays) {
            let simpleKey = m.key;
            if (!data.hasOwnProperty(simpleKey)) {
                simpleKey = simpleKey.substring(3); // remove the All prefix
            }
            if (data.hasOwnProperty(simpleKey)) {
                // at this point, only do this particular property if we have a match, it is either prefixed with All or not
                // for example in our strongly typed AllMetadata class we have AllQueryCategories, but in the simple allMetadata object we have QueryCategories
                // so we need to check for both which is what the above is doing.

                // Build the array of the correct type and initialize with the simple object.
                // Individual item failures are logged but do not abort the entire deserialization —
                // a cache with 514 of 515 entities is far better than no cache at all.
                const items: any[] = [];
                for (const d of data[simpleKey]) {
                    try {
                        items.push(new m.class(d, md));
                    }
                    catch (itemErr) {
                        LogError(`MetadataFromSimpleObject: failed to construct ${m.class?.name || m.key} item: ${itemErr instanceof Error ? itemErr.message : String(itemErr)}`);
                    }
                }
                returnMetadata[m.key] = items;
            }
        }
        return returnMetadata;
    }
    catch (e) {
        LogError(`MetadataFromSimpleObjectWithoutUser failed: ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
    }
}

/**
 * This is a list of all metadata classes that are used in the AllMetadata class.
 * Used to automatically determine the class type when deserializing the metadata and
 * for iterating through all metadata collections.
 * Each entry maps a property key to its corresponding class constructor.
 */
/**
 * Result of `ProviderBase.ResolveQueryCacheAuthorization` — the single pre-fingerprint
 * resolution + authorization computation the RunQuery TTL cache gate relies on (B45/B46).
 * See the method JSDoc for the full contract.
 */
export interface QueryCacheAuthorization {
    /** Metadata could resolve the request (by ID, or by name [+ stated category]). */
    resolvable: boolean;
    /** The user may run the resolved query. Meaningful only when `resolvable` is true. */
    authorized: boolean;
    /** Canonical full category path of the RESOLVED query (e.g. '/MJ/AI/Agents/'; '' when uncategorized). */
    categoryPath?: string;
    /** Resolved query name — for log messages when the request was by ID only. */
    queryName?: string;
    /**
     * The context tokens the resolved query's template reads, with every query it composes
     * (`FindQueryContextTokens`). Their values join the fingerprint, so a result that depends on
     * the user or the date is never served to another user or on another day.
     */
    contextTokens?: ContextToken[];
    /**
     * Resolved query ID. With `queryName`, the identity the RunQuery fingerprint is built from, so
     * a request by ID, by name, or by both reaches the same slot.
     */
    queryId?: string;
    /**
     * The definition the provider would execute on a miss. Set by providers that execute queries
     * themselves; a slot written under another definition is then a miss. Undefined where the
     * provider cannot compute one (a client, whose slots the server validates instead).
     */
    definition?: QueryDefinitionSignature;
    /**
     * The user's field-security profile (`FieldSecuritySQLGate.CatalogDenialProfileKey`) when the
     * run drops denied columns from its rows; it joins the fingerprint, so users with different
     * denials never share a slot. Undefined when the rows are the same for every authorized user.
     */
    fieldSecurityKey?: string;
    /**
     * When true, `RunQuery` must skip `LocalCacheManager` reads and writes for this query
     * (for example, queries that read post-SQL row-filtered entities such as `MJ: Record Changes`).
     */
    skipCache?: boolean;
    /**
     * Canonical RLS posture scope key computed from the query's resolved read set and the caller's
     * effective row filters. When present, replaces the per-user key in the cache fingerprint so
     * callers with identical effective database filters share a slot. Undefined falls back to the
     * per-user key (`ComputeRunQueryRLSScopeKey`).
     */
    rlsPostureKey?: string;
    /**
     * Default finite TTL in milliseconds derived from the query's `CacheTTLMinutes` when the
     * caller did not pass an explicit `CacheLocalTTL`.
     */
    defaultCacheTTLMs?: number;
}

export const AllMetadataArrays = [
    { key: 'AllEntities', class: EntityInfo  },
    { key: 'AllApplications', class: ApplicationInfo  },
    { key: 'AllRoles', class: RoleInfo },
    { key: 'AllRowLevelSecurityFilters', class: RowLevelSecurityFilterInfo },
    { key: 'AllAuditLogTypes', class: AuditLogTypeInfo},
    { key: 'AllAuthorizations', class: AuthorizationInfo},
    /**
     * Flat join-table records linking authorizations to roles.
     * Consumed lazily by `AuthorizationInfo.Roles` — no post-processing
     * in `GetAllMetadata` is required.  Mirrors the QueryFields pattern.
     */
    { key: 'AllAuthorizationRoles', class: AuthorizationRoleInfo},
    { key: 'AllQueryCategories', class: QueryCategoryInfo},
    { key: 'AllQueries', class: QueryInfo },
    { key: 'AllQueryFields', class: QueryFieldInfo },
    { key: 'AllQueryPermissions', class: QueryPermissionInfo },
    { key: 'AllQueryEntities', class: QueryEntityInfo },
    { key: 'AllQueryParameters', class: QueryParameterInfo },
    { key: 'AllQueryDependencies', class: QueryDependencyInfo },
    { key: 'AllSQLDialects', class: SQLDialectInfo },
    { key: 'AllQuerySQLs', class: QuerySQLInfo },
    { key: 'AllEntityDocumentTypes', class: EntityDocumentTypeInfo },
    { key: 'AllLibraries', class: LibraryInfo },
    { key: 'AllExplorerNavigationItems', class: ExplorerNavigationItem }
];


/**
 * Raw entity-metadata row shapes flowing into `PostProcessEntityMetadata` from the
 * dataset loader. These rows are untyped JSON off the wire; we capture only the
 * properties this code path actually reads or writes, with an `unknown` index
 * signature for the rest — matching the `Record<string, unknown> & {…}` pattern
 * already used by `EntityInfo`'s constructor.
 */
type BaseMetadataRow = Record<string, unknown>;
export type EntityMetadataRow = BaseMetadataRow & {
    ID: string;
    Name: string;
    SchemaName?: string;
    EntityFields?: unknown[];
    EntityPermissions?: unknown[];
    EntityRelationships?: unknown[];
    EntitySettings?: unknown[];
    EntityOrganicKeys?: unknown[];
    EntityAlternateBaseViews?: unknown[];
    EntityUniqueKeys?: unknown[];
};
export type EntityFieldMetadataRow = BaseMetadataRow & {
    ID: string;
    EntityID: string;
    Sequence: number;
    Name?: string;
    EntityFieldValues?: unknown[];
    EntityFieldPermissions?: unknown[];
};
export type EntityFieldPermissionMetadataRow = BaseMetadataRow & { EntityFieldID: string };
export type EntityFieldValueMetadataRow = BaseMetadataRow & { EntityFieldID: string };
export type EntityChildMetadataRow = BaseMetadataRow & { EntityID: string };
export type OrganicKeyMetadataRow = BaseMetadataRow & {
    ID: string;
    EntityID: string;
    Status: string;
    EntityOrganicKeyRelatedEntities?: unknown[];
};
export type OrganicKeyRelatedEntityMetadataRow = BaseMetadataRow & { EntityOrganicKeyID: string };

/**
 * Options controlling mutability vs. frozen-reference preservation in {@link ProjectRowsToFields}.
 */
export interface ProjectRowsToFieldsOptions {
    /**
     * When `true`, callers that treat returned rows as read-only (e.g. server GraphQL wire
     * serialization) allow frozen cached inputs (including L1 CoW cached arrays) to be returned
     * untouched when `requestedFields` covers 100% of row keys, and allow subset projections of
     * frozen rows to be memoized as frozen objects so downstream serialization caches
     * (`FrozenRowSerializationCache`) stay warm. Defaults to `false` so direct callers receive
     * mutable unfrozen copies.
     */
    PreserveFrozen?: boolean;
}

/**
 * Produces a canonical, order- and case-insensitive key for a requested `Fields` list, suitable
 * for keying memoized row projections and wire-serialization caches. Returns `''` when no field
 * list is provided.
 */
export function CanonicalFieldsKey(fields: string[] | null | undefined): string {
    if (!fields || fields.length === 0) {
        return '';
    }
    const unique = new Set<string>();
    for (const f of fields) {
        const normalized = f.trim().toLowerCase();
        if (normalized.length > 0) {
            // Preserve field boundaries for names containing the separator or its escape.
            unique.add(normalized.includes(',') || normalized.includes('\\')
                ? normalized.replaceAll('\\', '\\\\').replaceAll(',', '\\,')
                : normalized);
        }
    }
    if (unique.size === 0) {
        return '';
    }
    return Array.from(unique).sort().join(',');
}

/**
 * Projects plain-object rows down to a caller-requested field subset, matching
 * field names case-insensitively (and ignoring surrounding whitespace).
 *
 * Used by the RunView caching pipeline: when a query is cacheable, the provider
 * widens `params.Fields` to ALL entity fields so the cache entry is a universal
 * superset that satisfies any future field subset. This helper restores the
 * caller's originally requested shape — on cache hits (filtering the cached
 * superset) AND on cache misses (filtering the widened DB result) — so callers
 * always receive the same columns regardless of cache temperature.
 *
 * Returns the original array untouched when no projection is requested
 * (`requestedFields` null/empty) or there are no rows. Never mutates input rows.
 *
 * @param rows - Plain-object result rows (NOT BaseEntity objects)
 * @param requestedFields - The caller's original Fields list, or null for "all fields"
 * @param options - Optional mutability/freeze preservation controls
 */
export function ProjectRowsToFields<T = Record<string, unknown>>(
    rows: T[],
    requestedFields: string[] | null | undefined,
    options?: ProjectRowsToFieldsOptions
): T[] {
    if (!requestedFields || requestedFields.length === 0 || !rows || rows.length === 0) {
        return rows;
    }
    const preserveFrozen = Boolean(options?.PreserveFrozen);
    const rowsAreFrozen = Object.isFrozen(rows);
    const canonicalKey = preserveFrozen ? CanonicalFieldsKey(requestedFields) : '';

    // O(1) array-level hit for repeat subset projections over the same frozen cached array.
    if (preserveFrozen && rowsAreFrozen && canonicalKey.length > 0) {
        const cachedArray = CheckedViewProjection.Find(rows, canonicalKey);
        if (cachedArray) return cachedArray;
    }

    const requestedFieldSet = new Set(requestedFields.map(f => f.trim().toLowerCase()));

    // No-op probe: SQL result rows are uniform (same SELECT list), so if every key of
    // the first row is requested, the projection would copy every row unchanged —
    // return the original array and skip the per-row object rebuilds entirely. This
    // is the common case for entity_object-widened requests and full-coverage Fields.
    const probe = rows[0] as Record<string, unknown>;
    if (probe && typeof probe === 'object') {
        let allKept = true;
        for (const key of Object.keys(probe)) {
            if (!requestedFieldSet.has(key.toLowerCase())) {
                allKept = false;
                break;
            }
        }
        if (allKept) {
            // ...but only when handing the input back is safe. A `Fields` request is documented
            // to yield a per-caller row set the caller may mutate, and full coverage is not a
            // narrower promise than partial coverage — it just happens to project to the same
            // shape. Frozen input means `rows` is the cache's shared array, so returning it here
            // would quietly hand a Fields caller immutable rows and break that contract unless
            // the caller explicitly opts into `PreserveFrozen: true` (read-only wire transport).
            if (preserveFrozen || !rowsAreFrozen) {
                return rows;
            }
        }
    }

    if (canonicalKey) return CheckedViewProjection.Project(rows, canonicalKey, requestedFieldSet, rowsAreFrozen);

    // Cache lowercase key→keep decisions across rows to avoid repeated allocations
    const keyCache = new Map<string, boolean>();
    const projected = rows.map((row) => {
        const source = row as Record<string, unknown>;
        const filtered: Record<string, unknown> = {};
        for (const key of Object.keys(source)) {
            let keep = keyCache.get(key);
            if (keep === undefined) {
                keep = requestedFieldSet.has(key.toLowerCase());
                keyCache.set(key, keep);
            }
            if (keep) {
                filtered[key] = source[key];
            }
        }

        return filtered as T;
    });
    return projected;
}

/**
 * How the field-security row projection treats every row with one key shape: `Keys` is the shape
 * (the row's own keys, in order), and `Keep` the keys to copy, or null when the shape carries no
 * denied key and such a row is returned as is.
 */
type RowProjectionPlan = {
    Keys: string[];
    Keep: string[] | null;
};

/** The plans one projection pass has built: the last one used, and every one by its joined key list. */
type RowProjectionPlans = {
    Last: RowProjectionPlan | null;
    BySignature: Map<string, RowProjectionPlan>;
};

/**
 * A loaded saved view as the field-security pre-gate reads its sort. `OrderByClause` is computed
 * from the view's stored sort state rather than held in a column, so `Get('OrderByClause')`
 * returns nothing for a real view: it has to be read as the property.
 */
type SavedViewSortSource = BaseEntity & { OrderByClause?: string | null };

/** One MJ_Metadata dataset item as of the last load: what a staleness check maps timestamps back to. */
type MetadataDatasetItemRecord = {
    Code: string;
    EntityName: string;
    EntityID?: string;
    RowCount?: number;
    LatestUpdateDate?: Date;
};

/**
 * What a metadata refresh must reload, as {@link ProviderBase.MetadataRefreshScope} decides it from
 * the local and remote timestamps: nothing, the saved-query family (`Codes`), or everything (with
 * the `Reason`, for the log).
 */
export type MetadataRefreshScopeResult =
    /** Nothing to reload. `AnyItemMoved`: some item's timestamp did move, but none the build reads. */
    | { Kind: 'none'; AnyItemMoved: boolean }
    | { Kind: 'scoped'; Codes: ReadonlyArray<string> }
    | { Kind: 'full'; Reason: string };

/** A dataset retry must not continue in a different provider context. */
export class DatasetContextChangedError extends Error {
    constructor() {
        super('Dataset status check cancelled because the provider context changed');
        this.name = 'DatasetContextChangedError';
    }
}

/** One caller's RunViews waiting in the coalesce window, settled with only its own slice of results. */
type CoalesceQueueEntry = CoalescedCaller<RunViewResult[]> & {
    params: RunViewParams[];
    contextUser?: UserInfo;
};

/**
 * Base class for all metadata providers in MemberJunction.
 * Implements common functionality for metadata caching, refresh, and dataset management.
 * Subclasses must implement abstract methods for provider-specific operations.
 */
export abstract class ProviderBase implements IMetadataProvider, IRunViewProvider, IRunQueryProvider, IRemoteOperationProvider {
    /**
     * Whether this provider can execute a multi-record unit of work atomically, in-process.
     *
     * Defaults to `false` — the correct answer for every provider that is not talking directly to a
     * database, most importantly the client-side `GraphQLDataProvider`. `DatabaseProviderBase`
     * overrides this to `true` and supplies {@link DatabaseProviderBase.BeginEntityTransaction}.
     *
     * `BaseEntity` reads this to decide whether a multi-node save graph runs locally inside a
     * transaction or is routed to the server as a single unit of work. Defaulting to `false` is the
     * safe direction: a provider that has not opted in never has non-atomic work mistaken for
     * atomic work.
     */
    public get SupportsEntityTransactions(): boolean {
        return false;
    }

    // Two subclasses in other packages — GraphQLDataProvider and PostgreSQLDataProvider — each
    // declare their own private `_configData`. TypeScript rejects two separate declarations of
    // one private name across a hierarchy (TS2415), so the camelCase form is already taken here.
    // case-violation-ok-legacy-back-compat: camelCase name is claimed by subclasses' own privates
    private _ConfigData: ProviderConfigDataBase;
    private _latestLocalMetadataTimestamps: MetadataInfo[];
    private _latestRemoteMetadataTimestamps: MetadataInfo[];
    private _localMetadata: AllMetadata = new AllMetadata();
    /**
     * The stored timestamps value (raw string) that describes the snapshot this process last
     * loaded from or saved to local storage; null when that load found none. Undefined until a load
     * or save has happened. See {@link syncLocalMetadataFromStorage}.
     */
    private _storedTimestampsRaw: string | null | undefined = undefined;
    private _entityMapByName = new Map<string, EntityInfo>();
    private _entityMapByID = new Map<string, EntityInfo>();

    private _refresh = false;

    /** Single-flight guard for the full metadata reload in {@link Config} — see the comment there. */
    private _metadataReloadInFlight: Promise<void> | null = null;
    /** Set when a refresh request arrives while a reload is in flight; the reload loop reruns once. */
    private _metadataReloadQueued = false;
    /** Set when a caller joining an in-flight reload wants a full adoption to mark `_configLoadedFromServer`. */
    private _metadataMarkConfigLoaded = false;

    // ── Metadata Refresh Check Debounce ────────────────────────────────
    /**
     * Minimum interval (ms) between metadata refresh checks to prevent
     * redundant network calls when Config()/RefreshIfNeeded() fire in
     * quick succession (e.g., multiple engines during startup).
     * The throttle is armed only by a check whose status request succeeded — a check
     * that threw or got no timestamps proved nothing, so the next caller checks again.
     * A caller arriving while a check is in flight is told no refresh is needed, as the
     * in-flight owner acts on the answer (see {@link CheckToSeeIfRefreshNeeded}).
     * Does NOT affect forced Refresh() calls. Default: 30 000 ms.
     */
    public static MinRefreshCheckIntervalMs: number = 30000;

    /** @internal The server encoder supplies its per-process budget. Reconfiguration
     * drops all normalized snapshots. Without a budget, no copies are retained. */
    public static ConfigureColumnarNormalization(
        reserve?: (estimatedBytes: number, normalized: readonly object[], source: readonly object[]) => boolean,
        native?: NativeViewBudget
    ): void {
        FrozenViewNormalization.Configure(reserve, native);
        FrozenViewProjection.Configure(native);
    }

    /** When the last SUCCESSFUL refresh check's status request completed; 0 = never. */
    private _lastRefreshCheckAt: number = 0;
    /**
     * The check currently running in {@link CheckToSeeIfRefreshNeeded}; null when none is. While
     * set, a non-bypassing caller is answered `false` without a request — the owner of this check
     * acts on its answer. Held as the promise (not a flag) so only its owner clears it.
     */
    private _refreshCheckInFlight: Promise<boolean> | null = null;
    /**
     * The remote timestamps stored by the last refresh check whose status read succeeded; null after
     * a check whose read failed. {@link RefreshIfNeeded} reuses the stored remote timestamps for its
     * scoped reload only while they are this array, so a check whose read failed is followed by a
     * fresh read. This prefers fresher stamps; it is not needed for correctness, because any stored
     * stamps were read before the scoped dataset read starts.
     */
    private _checkedRemoteMetadataTimestamps: MetadataInfo[] | null = null;
    /**
     * Set when Config() adopts a snapshot it loaded from the server (which fetched the current user
     * with it); consumed by the next {@link preValidateAndRefresh}, which then has nothing to check.
     */
    private _configLoadedFromServer = false;
    private _lastMetadataLoadError: Error | null = null;

    /**
     * Why the most recent metadata download ({@link GetAllMetadata}) failed; null when it succeeded
     * or none has run. GetAllMetadata logs and returns undefined on failure so a background refresh
     * keeps the last good graph; a boot that ends with no metadata reads this to report the cause
     * (e.g. a user with no roles cannot read `MJ: User Roles`) instead of a generic "nothing loaded".
     */
    public get LastMetadataLoadError(): Error | null {
        return this._lastMetadataLoadError;
    }

    // ── Server-Side Auto-Cache ────────────────────────────────────────
    /**
     * Maximum row count for auto-caching on the server side. When
     * `TrustLocalCacheCompletely` is true and a RunView result has no
     * ExtraFilter, no OrderBy, and the result count is at or below this
     * threshold, the result is automatically stored in LocalCacheManager
     * even without an explicit `CacheLocal` flag.
     *
     * This captures small reference/lookup tables that are repeatedly
     * queried by multiple clients while avoiding caching large ad-hoc
     * result sets. Invalidation is handled by the standard BaseEntity
     * event-driven upsert (safe because unfiltered caches can be updated
     * in-place).
     *
     * Set to 0 to disable auto-caching. Default 250.
     */
    public static ServerAutoCacheMaxRows: number = 250;

    // ── Request Coalescing ─────────────────────────────────────────────
    /**
     * When enabled, concurrent RunViews calls arriving within the same
     * microtask (or within CoalesceWindowMs) are merged into a single
     * mega-batch before hitting the network. This dramatically reduces
     * the number of HTTP round-trips during startup when multiple engines
     * independently call RunViews in parallel.
     *
     * Set to 0 to disable coalescing. Default 10ms — enough to capture
     * all engines that fire in the same tick, without adding perceptible delay.
     */
    public static CoalesceWindowMs: number = 10;

    /**
     * Controls whether `RunViews` coalescing drains via microtasks (`queueMicrotask`) instead
     * of a wall-clock `setTimeout(..., CoalesceWindowMs)` timer when `CoalesceWindowMs > 0`.
     *
     * When `true` (default), concurrent calls in the same synchronous turn or immediate
     * `Promise` / `BaseEngine.Load` microtask hops coalesce into one mega-batch and flush as
     * soon as the microtask queue stabilizes (bounded at 8 hops), eliminating the 10–16ms timer
     * floor (and ~1,000ms background-tab timer throttling) on isolated queries. Set to `false`
     * to use the fixed `setTimeout(..., CoalesceWindowMs)` timer window.
     */
    public static CoalesceUseMicrotask: boolean = true;

    /**
     * Pending coalesced requests waiting to be flushed.
     * Each entry tracks the original params, contextUser, and a resolver
     * so the caller's promise resolves with only their slice of results.
     */
    private _coalesceQueue: CoalesceQueueEntry[] = [];

    /** Timer handle for the coalesce flush (when `CoalesceUseMicrotask === false`) */
    private _coalesceTimer: ReturnType<typeof setTimeout> | null = null;

    /** True while a microtask-drain coalesce flush is scheduled */
    private _coalesceMicrotaskScheduled: boolean = false;

    // ── Request Deduplication + Linger Window ──────────────────────────
    /**
     * How long (ms) a resolved RunViews result stays available for instant
     * replay.  Set to 0 to disable the linger window (in-flight dedup
     * still applies).  Default 5 000 ms.
     */
    public static DedupLingerMs: number = 5000;

    /**
     * Safety cap on the number of linger entries held simultaneously. The linger
     * window is a latency optimization — under extreme churn (more distinct query
     * keys than this resolving within one window) new resolutions skip lingering
     * instead of accumulating result arrays in memory.
     */
    public static MaxLingerEntries: number = 500;

    /**
     * In-flight + linger cache keyed by a deterministic fingerprint of
     * the RunViewParams batch.  While a request is in-flight, concurrent
     * identical calls share the same promise.  After resolution the entry
     * lingers so that near-sequential identical calls return immediately.
     *
     * Entries record the (lowercased) entity names their params touch so that
     * a BaseEntity save/delete/remote-invalidate can drop them — a lingered
     * result is a cache, and without write-invalidation a caller re-running
     * the identical view within the linger window after a save would receive
     * PRE-save rows (observed live: an engine's debounced post-save refreshes
     * for multiple sequential saves — only the first save's data ever arrived).
     */
    private _inflightViews = new Map<string, {
        promise: Promise<RunViewResult[]>;
        resolvedResults?: RunViewResult[];
        resolvedAt?: number;
        entityNames?: Set<string>;
    }>();

    private _lingerInvalidationWired = false;

    // ── Write-invalidation fan-out (process-wide, not per-instance) ────
    /**
     * Every live provider instance that has opted into write-invalidation, held via
     * `WeakRef` so registering here never keeps a provider (and everything it
     * references — connection pool, entity metadata, `_inflightViews`) reachable.
     * Short-lived providers (one per GraphQL request, one per durable task-graph
     * task execution — see `MJServer/context.ts` and `TaskGraphProviderFactory`)
     * become eligible for GC as soon as the request/task finishes; dead refs are
     * pruned lazily the next time an entity event fires.
     */
    private static _invalidationTargets = new Set<WeakRef<ProviderBase>>();

    /**
     * The exact event-bus Observable the fan-out is currently subscribed to — identity, not a
     * boolean "already wired" flag. `MJGlobal.GetEventListener(false)` returns `MJGlobal._events$`,
     * and BOTH `MJGlobal.Reset()` and `resetMJSingletons()` (which drops the singleton out of the
     * global object store entirely) replace that field with a fresh `Subject`. A boolean cannot
     * tell that the bus underneath it changed, so it would leave the fan-out attached to the
     * orphaned Subject for the rest of the process — no error, just linger entries that silently
     * stop being invalidated. Comparing the reference detects the swap exactly.
     */
    private static _wiredBus: Observable<MJEvent> | null = null;

    /**
     * The live fan-out subscription, retained so a bus swap can unsubscribe the stale one.
     * Without this, every swap strands a subscriber on the dead Subject — a small instance of
     * the very leak this fan-out exists to prevent.
     */
    private static _busSubscription: Subscription | null = null;

    /**
     * Subscribes exactly ONCE PER EVENT BUS (not once per provider instance) to BaseEntity
     * events and fans each one out to every still-live registered provider. This is what keeps
     * the number of `MJGlobal` event-bus subscribers constant regardless of how many short-lived
     * provider instances get created — subscribing per-instance (the original implementation)
     * permanently pinned one subscription per instance on the process-wide `Subject`, which never
     * releases subscribers on its own, so a fresh provider minted on every GraphQL request (or
     * every durable task-graph task) leaked its entire object graph forever.
     *
     * Keyed on the bus's identity rather than a one-shot boolean, because the bus is a
     * replaceable slot and not a process constant. See {@link _wiredBus}.
     */
    private static ensureStaticInvalidationSubscription(): void {
        const bus = MJGlobal.Instance.GetEventListener(false);
        if (ProviderBase._wiredBus === bus) {
            return;
        }
        // The bus was replaced (MJGlobal.Reset / singleton clear). Drop the subscriber stranded on
        // the dead Subject, then attach to the live one. Assign _wiredBus BEFORE subscribing so a
        // re-entrant call cannot double-wire.
        ProviderBase._busSubscription?.unsubscribe();
        ProviderBase._wiredBus = bus;
        ProviderBase._busSubscription = bus.subscribe((event) => {
            if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) {
                return;
            }
            const entityEvent = event.args as BaseEntityEvent;
            if (!entityEvent) {
                return;
            }
            if (entityEvent.type !== 'save' && entityEvent.type !== 'delete' && entityEvent.type !== 'remote-invalidate') {
                return;
            }
            const entityName = (entityEvent.baseEntity?.EntityInfo?.Name ?? entityEvent.entityName)?.trim().toLowerCase();
            if (!entityName) {
                return;
            }
            const cascadeRelatedEntities: string[] = [];
            const isaRelatedEntities: string[] = [];
            const entityInfo = entityEvent.baseEntity?.EntityInfo;
            if (entityEvent.type === 'delete' && entityInfo?.CascadeDeletes && Array.isArray(entityInfo.RelatedEntities)) {
                for (const rel of entityInfo.RelatedEntities) {
                    const relName = rel?.RelatedEntity?.trim().toLowerCase();
                    const relType = (rel?.Type ?? 'One To Many').trim().toUpperCase();
                    if (relName && relName !== entityName && relType === 'ONE TO MANY' && !cascadeRelatedEntities.includes(relName)) {
                        cascadeRelatedEntities.push(relName);
                    }
                }
            }
            if ((entityEvent.type === 'save' || entityEvent.type === 'delete') && entityInfo) {
                for (const isaLower of ProviderBase.collectISAHierarchyEntityNamesLower(entityInfo, entityName)) {
                    isaRelatedEntities.push(isaLower);
                }
            }
            for (const ref of ProviderBase._invalidationTargets) {
                const instance = ref.deref();
                if (!instance) {
                    // Provider was GC'd since it registered — prune the dead ref instead of
                    // letting the registry grow forever with entries that resolve to nothing.
                    ProviderBase._invalidationTargets.delete(ref);
                    continue;
                }
                instance.invalidateInflightViewsForEntity(entityName);
                instance.handleMetadataMemberEntityEvent(entityName, entityEvent);
                for (const relLower of cascadeRelatedEntities) {
                    instance.invalidateInflightViewsForEntity(relLower);
                    instance.handleMetadataMemberEntityEvent(relLower, entityEvent);
                }
                for (const isaLower of isaRelatedEntities) {
                    instance.invalidateInflightViewsForEntity(isaLower);
                    instance.handleMetadataMemberEntityEvent(isaLower, entityEvent);
                }
            }
        });
    }

    /**
     * Collects all lowercased entity names in the same IS-A hierarchy (`ParentEntityInfo` ancestors
     * and `ChildEntities` descendants) as `entityInfo`, excluding `excludeLower`.
     */
    private static collectISAHierarchyEntityNamesLower(entityInfo: EntityInfo, excludeLower: string): string[] {
        if (!entityInfo.IsChildType && !entityInfo.IsParentType) {
            return [];
        }
        let root: EntityInfo = entityInfo;
        const seenAncestors = new Set<EntityInfo>();
        while (root.ParentEntityInfo && !seenAncestors.has(root.ParentEntityInfo)) {
            seenAncestors.add(root);
            root = root.ParentEntityInfo;
        }
        const results: string[] = [];
        const visited = new Set<string>();
        const queue: EntityInfo[] = [root];
        while (queue.length > 0) {
            const current = queue.shift()!;
            const lower = current?.Name?.trim().toLowerCase();
            if (!lower || visited.has(lower)) {
                continue;
            }
            visited.add(lower);
            if (lower !== excludeLower) {
                results.push(lower);
            }
            if (Array.isArray(current.ChildEntities) && current.ChildEntities.length > 0) {
                queue.push(...current.ChildEntities);
            }
        }
        return results;
    }

    /**
     * Lazily registers this instance (once per provider instance) for write-invalidation
     * of in-flight/lingered RunView entries touching a written entity. Deleting an IN-FLIGHT
     * entry is deliberate: late joiners must not share a query that may have read pre-commit
     * data; the original caller still gets its own result, and the orphaned promise's stash
     * step no-ops safely.
     */
    private _invalidationTargetRef: WeakRef<ProviderBase> | null = null;

    /**
     * Number of live/uncollected `ProviderBase` instances currently registered for in-flight
     * view invalidation callbacks.
     */
    public static get ActiveInvalidationTargetCount(): number {
        return ProviderBase._invalidationTargets.size;
    }

    /**
     * Immediately removes this provider instance from the global in-flight invalidation target set
     * and clears per-instance mutation state. Call on short-lived per-request server providers
     * when the HTTP response closes so `_invalidationTargets` does not accumulate thousands of
     * `WeakRef`s between major garbage collections.
     */
    public DetachInvalidationListeners(): void {
        if (this._invalidationTargetRef) {
            ProviderBase._invalidationTargets.delete(this._invalidationTargetRef);
            this._invalidationTargetRef = null;
        }
        this._lingerInvalidationWired = false;
        this._entityMutationVersions?.clear();
    }

    protected ensureInflightViewInvalidation(): void {
        // Deliberately ABOVE the per-instance guard: the static wiring is re-checked on every call,
        // not just the first. A long-lived provider (Explorer's client provider, MJServer's system
        // provider) that registered before a bus swap would otherwise stay wired to the dead Subject
        // for the rest of the process — short-lived server providers self-heal via the next
        // request's fresh instance, long-lived ones never would.
        ProviderBase.ensureStaticInvalidationSubscription();

        if (this._lingerInvalidationWired) {
            return;
        }
        this._lingerInvalidationWired = true;
        const ref = new WeakRef(this);
        this._invalidationTargetRef = ref;
        ProviderBase._invalidationTargets.add(ref);
    }

    /**
     * Per-entity monotonic mutation counter incremented whenever an entity receives a
     * BaseEntity save/delete/remote-invalidate or an explicit {@link InvalidateRunViewDedupCache}
     * call. Used by dataset reads (`GetDatasetByName`) to detect that an entity was mutated while
     * SQL execution or post-processing was in flight and avoid writing stale pre-mutation rows
     * back into `LocalCacheManager`.
     */
    private _entityMutationVersions = new Map<string, number>();

    /**
     * Monotonic counter incremented whenever any metadata-member entity is mutated against this
     * provider's backend. Checked by `GetAllMetadata()` before caching `MJ_Metadata` into
     * `DatasetCache` so an in-flight background reload does not overwrite `DatasetCache` with a
     * pre-mutation snapshot after a save/delete has already landed.
     */
    private _metadataMemberMutationSeq = 0;

    /**
     * Returns the current monotonic mutation version for `entityName` (case-insensitive).
     */
    public GetEntityMutationVersion(entityName: string): number {
        this.ensureInflightViewInvalidation();
        const lower = entityName?.trim().toLowerCase();
        if (!lower) {
            return 0;
        }
        return this._entityMutationVersions.get(lower) ?? 0;
    }

    /**
     * Drops this provider's in-flight/lingered RunView dedup entries so the next identical
     * RunView goes to the server instead of replaying a result from the last
     * {@link DedupLingerMs}.
     *
     * Saves and deletes made through a `BaseEntity` in this process already invalidate the entries
     * for their entity automatically. Call this after anything that can write on the SERVER
     * without such an event reaching this process — a Remote Operation, an Action, an agent run,
     * any other mutation. {@link RouteOperation} and the GraphQL client's mutation transport call
     * it for you.
     *
     * Dropping an in-flight entry never affects the callers already waiting on it; it only stops
     * later callers from joining (and stops the result from lingering), since that query may have
     * read pre-write data.
     *
     * @param entityNames - entities known to have been written. Only entries touching them are
     *   dropped. Omit (or pass an empty list) when the writes are unknown: every entry is dropped.
     */
    public InvalidateRunViewDedupCache(entityNames?: readonly string[]): void {
        const names = (entityNames ?? []).map(n => n?.trim().toLowerCase()).filter((n): n is string => !!n);
        if (names.length === 0) {
            this._inflightViews.clear();
            for (const [k, v] of this._entityMutationVersions) {
                this._entityMutationVersions.set(k, v + 1);
            }
            return;
        }
        for (const n of names) {
            this.invalidateInflightViewsForEntity(n);
        }
    }

    /**
     * Drops every in-flight/lingered RunView entry whose params touch the given
     * entity (lowercased name). Called on BaseEntity save/delete/remote-invalidate.
     */
    protected invalidateInflightViewsForEntity(lowerEntityName: string): void {
        this._entityMutationVersions.set(
            lowerEntityName,
            (this._entityMutationVersions.get(lowerEntityName) ?? 0) + 1
        );
        for (const [key, entry] of this._inflightViews) {
            if (entry.entityNames?.has(lowerEntityName)) {
                this._inflightViews.delete(key);
            }
        }
    }

    /**
     * Collects the lowercased entity names a RunViewParams batch touches, for
     * write-invalidation of dedup/linger entries. Params addressed by ViewID /
     * ViewName only (no EntityName) are not tracked — they keep today's
     * linger behavior rather than pay a metadata resolution here.
     */
    private collectParamEntityNames(params: RunViewParams[]): Set<string> | undefined {
        let names: Set<string> | undefined;
        for (const p of params) {
            const n = p.EntityName?.trim().toLowerCase();
            if (n) {
                (names ??= new Set<string>()).add(n);
            }
        }
        return names;
    }

    // ── Metadata-Dataset Membership Refresh ────────────────────────────
    /**
     * Coalescing window, in milliseconds, for metadata refreshes triggered by writes to the
     * entities that compose this provider's metadata. A single administrative action produces a
     * burst (enabling field security writes one permission row per field/role pair, each raising
     * its own event) — one refresh per burst, not one per row. The window also gives an enclosing
     * entity transaction time to COMMIT before the re-read: every event in the burst re-arms the
     * timer, so the refresh runs no earlier than this long after the LAST write.
     */
    public static MetadataDatasetRefreshDebounceMs: number = 500;

    /**
     * Lowercased names of the entities whose rows COMPOSE this provider's metadata — the
     * MJ_Metadata dataset's item entities, recorded each time the dataset is loaded (and restored
     * from local storage on warm boot). Membership is DATA: adding a `DatasetItem` row to
     * MJ_Metadata extends refresh coverage with no code change, which is why no entity names are
     * hardcoded anywhere in this mechanism.
     */
    private _metadataDatasetEntityNames: ReadonlySet<string> | null = null;

    /**
     * True only while {@link RefreshWithinTransaction} is reloading. The metadata dataset is
     * normally read on the pool (#4514); this window joins those reads to the caller's transaction
     * so a push can see the metadata rows it has not committed yet (MJ#4836).
     */
    private _metadataReadsJoinTransaction = false;

    /**
     * The MJ_Metadata dataset items (code + entity name + row count) as of the last load, or as
     * stored beside the snapshot a warm boot restored. The remote timestamps
     * ({@link GetLatestMetadataUpdates}) are keyed by entity name while a dataset read is scoped by
     * item code, so this is the bridge that lets a staleness check be turned into a scoped reload
     * (see {@link MetadataRefreshScope}) and lets {@link adoptServerMetadata} verify that the
     * received dataset items' row counts match `_latestRemoteMetadataTimestamps`.
     */
    private _metadataDatasetItems: ReadonlyArray<MetadataDatasetItemRecord> | null = null;

    /**
     * MJ_Metadata item codes that may be reloaded on their own, without rebuilding the rest of
     * the metadata graph: the saved-query family. Those rows are written continuously by agents
     * (a query is persisted per analysis step), and every write moves the timestamps of these
     * items. Before this list existed, each such write cost a FULL reload — every EntityInfo and
     * EntityFieldInfo rebuilt (hundreds of MB on a large schema) to pick up a few QueryInfo rows;
     * on a busy server that was a fresh half-gigabyte graph per refresh window until the process
     * hit its memory guard.
     *
     * Membership rule: an item qualifies only when no OTHER metadata class embeds or memoizes its
     * rows at construction. The query classes reference each other lazily through the provider
     * (`QueryInfo.Fields` filters `QueryFields` on first use), so they can be swapped as a set;
     * entity metadata cannot (EntityInfo owns its fields, permissions and relationships).
     * The family is always reloaded together — see {@link PartialRefreshItemCodes}.
     * Intersected with {@link AllMetadataArrays} so the list is valid for whatever this build knows.
     */
    public static get PartialRefreshMetadataItemCodes(): ReadonlyArray<string> {
        const known = new Set(AllMetadataArrays.map(m => m.key.substring(3))); // 'AllQueries' → 'Queries'
        return ProviderBase._queryFamilyItemCodes.filter(code => known.has(code));
    }
    private static readonly _queryFamilyItemCodes: ReadonlyArray<string> = [
        'QueryCategories', 'Queries', 'QueryFields', 'QueryPermissions', 'QueryEntities', 'QueryParameters', 'QueryDependencies', 'QuerySQLs',
    ];

    /**
     * MJ_Metadata item codes that {@link GetAllMetadata} reads to build the metadata: every
     * {@link AllMetadataArrays} item, plus the items it folds into entities and applications. The
     * shipped dataset also carries items the build never reads (`Dashboards`,
     * `Dashboard_Categories`); a change to one of those cannot change the built metadata, so it
     * needs no reload (see {@link MetadataRefreshScope}).
     */
    public static get MetadataBuildItemCodes(): ReadonlySet<string> {
        return ProviderBase._metadataBuildItemCodes;
    }
    /** The items {@link GetAllMetadata} folds into entities (PostProcessEntityMetadata) and applications. */
    private static readonly _metadataFoldedItemCodes: ReadonlyArray<string> = [
        'EntityFields', 'EntityFieldValues', 'EntityPermissions', 'EntityRelationships', 'EntitySettings', 'EntityOrganicKeys',
        'EntityOrganicKeyRelatedEntities', 'EntityFieldPermissions', 'EntityAlternateBaseViews', 'EntityUniqueKeys',
        'ApplicationEntities', 'ApplicationSettings',
    ];
    private static readonly _metadataBuildItemCodes: ReadonlySet<string> =
        new Set([...AllMetadataArrays.map(m => m.key.substring(3)), ...ProviderBase._metadataFoldedItemCodes]);

    /**
     * Delays, in milliseconds, before each retry of a metadata refresh that failed; the last one
     * repeats. A failed timestamp read, a failed scoped reload and a failed full reload all keep
     * the metadata already loaded and try again later. None of them escalates to a full reload:
     * that is the most expensive read the provider makes, and these failures come when the server
     * is busiest (an exhausted connection pool, a timed-out status query).
     */
    public static MetadataRefreshRetryDelaysMs: ReadonlyArray<number> = [15000, 30000, 60000, 120000, 300000];

    /** Failed scoped reloads in a row before the full reload is used instead. */
    public static MetadataScopedReloadAttempts: number = 3;

    /** Failed refresh attempts in a row; picks the next delay from {@link MetadataRefreshRetryDelaysMs}. */
    private _metadataRefreshRetries = 0;

    /** Failed scoped reloads in a row; see {@link MetadataScopedReloadAttempts}. */
    private _metadataScopedReloadFailures = 0;

    /** The synthetic roll-up row {@link GetLatestMetadataUpdates} appends to the per-entity timestamps. */
    private static readonly _allMetadataTypeName = 'All Entity Metadata';

    /** Debounce timer for {@link scheduleMetadataMemberRefresh}, and for {@link scheduleMetadataRefreshRetry}. */
    private _metadataMemberRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    /** Set by {@link StopBackgroundMetadataRefreshes}: no timer-driven metadata refresh is armed or started after it. */
    private _backgroundMetadataRefreshesStopped = false;

    /** Timer-driven metadata refreshes that have started and not yet settled, so teardown can wait for them. */
    private readonly _backgroundMetadataRefreshes = new Set<Promise<void>>();

    /**
     * Records which entities compose this provider's metadata, from the loaded MJ_Metadata
     * dataset result, and registers this instance with the static event fan-out so writes to any
     * of them schedule a debounced metadata refresh. Called from {@link GetAllMetadata} on every
     * successful load, so the set tracks the dataset definition as it changes.
     */
    protected registerMetadataDatasetMembership(dataset: DatasetResultType): void {
        const names = new Set<string>();
        for (const item of dataset.Results ?? []) {
            const n = item.EntityName?.trim().toLowerCase();
            if (n) {
                names.add(n);
            }
        }
        for (const skipped of this.skippedMetadataEntityNames(dataset.Results ?? [])) {
            names.delete(skipped);
        }
        if (names.size === 0) {
            return; // a failed/empty load must not erase a previously recorded set
        }
        this._metadataDatasetEntityNames = names;
        this._metadataDatasetItems = (dataset.Results ?? [])
            .filter(item => item.Code && item.EntityName)
            .map(item => ({
                Code: item.Code,
                EntityName: item.EntityName,
                EntityID: item.EntityID,
                RowCount: Array.isArray(item.Results) ? item.Results.length : undefined,
                LatestUpdateDate: item.LatestUpdateDate
            }));
        this.ensureInflightViewInvalidation();
    }

    /**
     * The MJ_Metadata item codes that hold the saved-query metadata: the saved-query family (see
     * {@link PartialRefreshMetadataItemCodes}) and the SQL dialects. They are read only when the
     * provider is configured with {@link ProviderConfigDataBase.LoadQueryMetadata}.
     */
    public static get QueryMetadataItemCodes(): ReadonlyArray<string> {
        return [...ProviderBase._queryFamilyItemCodes, 'SQLDialects'];
    }

    /**
     * Whether this provider loads the saved-query metadata into its metadata object (see
     * {@link ProviderConfigDataBase.LoadQueryMetadata}). False unless the configuration says true.
     * A provider that adopted the global provider's metadata reports the global provider's
     * setting instead, since that is what decided whether the adopted metadata holds queries.
     */
    public get LoadsQueryMetadata(): boolean {
        return this._adoptedLoadsQueryMetadata ?? this._ConfigData?.LoadQueryMetadata === true;
    }

    /**
     * The global provider's {@link LoadsQueryMetadata}, recorded when this provider adopts its
     * metadata; undefined while this provider's metadata is its own.
     */
    private _adoptedLoadsQueryMetadata: boolean | undefined;

    /**
     * Cooldown (ms) before retrying a failed {@link EnsureEntityIndexesLoaded} attempt within the
     * same metadata generation, so callers do not trigger a retry storm on every request while
     * still recovering automatically from transient backend errors (Finding 285).
     */
    public static EntityIndexesFailureCooldownMs: number = 30000;

    private _entityIndexesMetadataGeneration = 0;
    private _entityIndexesLoadedGeneration = -1;
    private _entityIndexesLoadPromise: Promise<boolean> | null = null;
    private _entityIndexesLastFailedAt = 0;
    private _entityIndexesLastFailedGeneration = -1;
    private _entityIndexesSystemUserFallbackWarned = false;

    /**
     * True when `EntityInfo.Indexes` / `EntityInfo.ActiveIndexes` have been hydrated for the
     * current metadata generation via {@link EnsureEntityIndexesLoaded}.
     */
    public get EntityIndexesLoaded(): boolean {
        return this._entityIndexesLoadedGeneration === this._entityIndexesMetadataGeneration;
    }

    /**
     * Resolves the principal used to hydrate shared index metadata (Finding 285):
     * - On server (`ProviderType.Database`) providers, loads as the MJ system user via
     *   {@link WellKnownUserSource} so a restricted first caller can never cache a partial set
     *   process-wide (falling back to `this.CurrentUser ?? contextUser` only if no system user
     *   source is registered).
     * - On client (`ProviderType.Network`) providers, uses `contextUser ?? this.CurrentUser`.
     */
    private async resolveEntityIndexLoadUser(contextUser?: UserInfo): Promise<UserInfo | undefined> {
        if (this.ProviderType !== ProviderType.Database) {
            return contextUser ?? this.CurrentUser;
        }
        let systemUser: UserInfo | null = null;
        try {
            const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
            systemUser = (await source?.GetSystemUser(this)) ?? null;
        } catch (e) {
            LogError(`EnsureEntityIndexesLoaded: WellKnownUserSource.GetSystemUser threw: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (systemUser) {
            return systemUser;
        }
        if (!this._entityIndexesSystemUserFallbackWarned && contextUser && !this.CurrentUser) {
            this._entityIndexesSystemUserFallbackWarned = true;
            LogWarning(
                'EnsureEntityIndexesLoaded: could not resolve the MJ system user for server-side index metadata loading — ' +
                'falling back to the calling user. Index metadata is cached process-wide, so a restricted caller could leave incomplete data cached.',
                'Cache',
            );
        }
        return this.CurrentUser ?? contextUser;
    }

    /**
     * Lazily loads `MJ: Entity Indices` and `MJ: Entity Index Fields` once per metadata generation
     * and attaches them to each {@link EntityInfo} via {@link EntityInfo.SetIndexes} (Findings 267, 285).
     * Single-flight and zero-cost once hydrated; keeps `MJ_Metadata` boot payloads free of ~4,600–5,800
     * index rows (~8–10% overhead). Failed attempts back off for {@link EntityIndexesFailureCooldownMs}
     * within the current metadata generation so callers do not retry-storm on every request.
     */
    public async EnsureEntityIndexesLoaded(contextUser?: UserInfo): Promise<boolean> {
        if (this.EntityIndexesLoaded) {
            return true;
        }
        if (this._entityIndexesLoadPromise) {
            return this._entityIndexesLoadPromise;
        }
        const gen = this._entityIndexesMetadataGeneration;
        if (
            this._entityIndexesLastFailedGeneration === gen &&
            ProviderBase.EntityIndexesFailureCooldownMs > 0 &&
            (Date.now() - this._entityIndexesLastFailedAt) < ProviderBase.EntityIndexesFailureCooldownMs
        ) {
            return false;
        }
        const loadPromise = (async (): Promise<boolean> => {
            try {
                if (!this.EntityByName('MJ: Entity Indices') || !this.EntityByName('MJ: Entity Index Fields')) {
                    if (this._entityIndexesMetadataGeneration === gen) {
                        this._entityIndexesLoadedGeneration = gen;
                        this._entityIndexesLastFailedAt = 0;
                        this._entityIndexesLastFailedGeneration = -1;
                    }
                    return true;
                }
                const loadUser = await this.resolveEntityIndexLoadUser(contextUser);
                const results = await this.RunViews<Record<string, unknown>>(
                    [
                        {
                            EntityName: 'MJ: Entity Indices',
                            Fields: [
                                'ID', 'EntityID', 'Entity', 'Name', 'IndexType', 'NativeType',
                                'IsUnique', 'IsPrimaryKey', 'IsClustered',
                                'FilterDefinition', 'HasExpressions', 'Source', 'Status', 'Description',
                            ],
                            ExtraFilter: "Status <> 'Rejected'",
                            ResultType: 'simple',
                            IgnoreMaxRows: true,
                        },
                        {
                            EntityName: 'MJ: Entity Index Fields',
                            Fields: [
                                'ID', 'EntityIndexID', 'EntityFieldID', 'EntityField', 'Expression',
                                'Sequence', 'Role', 'SortDirection',
                            ],
                            ResultType: 'simple',
                            IgnoreMaxRows: true,
                        },
                    ],
                    loadUser,
                );
                if (!results || results.length < 2 || !results[0].Success || !results[1].Success) {
                    if (this._entityIndexesMetadataGeneration === gen) {
                        this._entityIndexesLastFailedGeneration = gen;
                        this._entityIndexesLastFailedAt = Date.now();
                    }
                    LogError(
                        `EnsureEntityIndexesLoaded failed: ` +
                        `indices=${results?.[0]?.ErrorMessage ?? 'no result'}, ` +
                        `fields=${results?.[1]?.ErrorMessage ?? 'no result'}`,
                    );
                    return false;
                }
                if (this._entityIndexesMetadataGeneration !== gen) {
                    return false;
                }
                const fieldsByIndexId = new Map<string, Record<string, unknown>[]>();
                for (const row of results[1].Results ?? []) {
                    const idxId = typeof row.EntityIndexID === 'string' ? NormalizeUUID(row.EntityIndexID) : '';
                    if (!idxId) {
                        continue;
                    }
                    let list = fieldsByIndexId.get(idxId);
                    if (!list) {
                        list = [];
                        fieldsByIndexId.set(idxId, list);
                    }
                    list.push(row);
                }
                const indexesByEntityId = new Map<string, EntityIndexInfo[]>();
                for (const row of results[0].Results ?? []) {
                    const entityId = typeof row.EntityID === 'string' ? NormalizeUUID(row.EntityID) : '';
                    const idxId = typeof row.ID === 'string' ? NormalizeUUID(row.ID) : '';
                    if (!entityId || !idxId) {
                        continue;
                    }
                    const idxInfo = new EntityIndexInfo({
                        ...row,
                        EntityIndexFields: fieldsByIndexId.get(idxId) ?? [],
                    });
                    let list = indexesByEntityId.get(entityId);
                    if (!list) {
                        list = [];
                        indexesByEntityId.set(entityId, list);
                    }
                    list.push(idxInfo);
                }
                for (const entity of this.Entities) {
                    entity.SetIndexes(indexesByEntityId.get(NormalizeUUID(entity.ID)) ?? []);
                }
                this._entityIndexesLastFailedAt = 0;
                this._entityIndexesLastFailedGeneration = -1;
                this._entityIndexesLoadedGeneration = gen;
                return true;
            } catch (e) {
                if (this._entityIndexesMetadataGeneration === gen) {
                    this._entityIndexesLastFailedGeneration = gen;
                    this._entityIndexesLastFailedAt = Date.now();
                }
                LogError(`EnsureEntityIndexesLoaded threw: ${e instanceof Error ? e.message : String(e)}`);
                return false;
            } finally {
                if (this._entityIndexesLoadPromise === loadPromise) {
                    this._entityIndexesLoadPromise = null;
                }
            }
        })();
        this._entityIndexesLoadPromise = loadPromise;
        return loadPromise;
    }

    /**
     * The item filters every read of the MJ_Metadata dataset uses — the data, its status, and the
     * local dataset cache — so all of them describe the same row set. Null when every item is read.
     * Otherwise each item this provider does not load gets a `1=0` filter: the server runs no SQL
     * for it, and its status is constant, so writes to it never make the metadata look stale.
     */
    protected get MetadataDatasetItemFilters(): DatasetItemFilterType[] | null {
        if (this.LoadsQueryMetadata) {
            return null;
        }
        return ProviderBase.QueryMetadataItemCodes.map(code => ({ ItemCode: code, Filter: '1=0' }));
    }

    /**
     * The MJ_Metadata item codes THIS provider builds its metadata from: {@link MetadataBuildItemCodes}
     * without the items it does not read (see {@link MetadataDatasetItemFilters}). A change only to
     * the others needs no reload, as for any item the build never reads.
     */
    protected get BuiltMetadataItemCodes(): ReadonlySet<string> {
        if (this.LoadsQueryMetadata) {
            return ProviderBase.MetadataBuildItemCodes;
        }
        const built = new Set(ProviderBase.MetadataBuildItemCodes);
        for (const code of ProviderBase.QueryMetadataItemCodes) {
            built.delete(code);
        }
        return built;
    }

    /**
     * Empties the query-metadata arrays of `metadata` when this provider does not load them. A stored
     * snapshot written by a process that did load them would otherwise hold those rows in memory for
     * the life of this process, behind getters that return nothing.
     */
    private dropUnloadedQueryMetadata(metadata: AllMetadata): void {
        if (this.LoadsQueryMetadata) {
            return;
        }
        metadata.AllQueryCategories = [];
        metadata.AllQueries = [];
        metadata.AllQueryFields = [];
        metadata.AllQueryPermissions = [];
        metadata.AllQueryEntities = [];
        metadata.AllQueryParameters = [];
        metadata.AllQueryDependencies = [];
        metadata.AllSQLDialects = [];
        metadata.AllQuerySQLs = [];
    }

    /** Whether `code` is an MJ_Metadata item this provider does not read (see {@link MetadataDatasetItemFilters}). */
    private isSkippedMetadataItem(code: string | undefined): boolean {
        return !!code && !this.LoadsQueryMetadata && ProviderBase.QueryMetadataItemCodes.includes(code);
    }

    /**
     * Lowercased names of the entities that back only items this provider does not read. A write to
     * one of them cannot change this provider's metadata, so they are left out of the membership set
     * — otherwise each such write would schedule a refresh that finds no timestamp moved and falls
     * back to a full reload.
     */
    private skippedMetadataEntityNames(items: ReadonlyArray<{ Code?: string; EntityName?: string }>): Set<string> {
        const skipped = new Set<string>();
        const read = new Set<string>();
        for (const item of items) {
            const name = item.EntityName?.trim().toLowerCase();
            if (name) {
                (this.isSkippedMetadataItem(item.Code) ? skipped : read).add(name);
            }
        }
        for (const name of read) {
            skipped.delete(name);
        }
        return skipped;
    }

    /**
     * Result of {@link SweepMetadataAgainstDatabase}.
     */
    public static readonly MetadataSweepSkipped: Readonly<MetadataSweepResult> = { Declared: [], Checked: false, Refreshed: false };

    /**
     * Compares this provider's metadata with the database — but only for metadata whose entities
     * have **declared** that their rows can change without firing an event.
     *
     * Metadata staleness is otherwise event-driven: a `BaseEntity` write to one of the entities the
     * metadata is built from schedules a refresh, another process saving its snapshot publishes a
     * notice, and a tool that changed the database clears the shared cache. None of those fire for a
     * change made with raw SQL, so metadata edited directly in the database is never noticed by a
     * running process. This is the backstop for that case.
     *
     * It is **not** an unconditional poll. `Entity.TrustServerCacheCompletely = true`
     * (the default) states that every mutation flows through `BaseEntity`, which the event paths
     * already hear; polling such an entity cannot discover anything, and a recurring query prevents a
     * serverless database from pausing. So the check reads the database only when at least one
     * metadata member entity declares `false` — typically because an operator writes that table
     * directly. On a stock installation no metadata entity declares it, and this costs one in-memory
     * pass over the membership set.
     *
     * @param providerToUse Provider to compare against, for multi-provider clients.
     * @returns Which entities declared drift, whether the database was consulted, and whether
     *          metadata was actually reloaded.
     */
    public async SweepMetadataAgainstDatabase(providerToUse?: IMetadataProvider): Promise<MetadataSweepResult> {
        const declared = this.MetadataMembersDeclaringDrift();
        if (declared.length === 0) {
            return { Declared: [], Checked: false, Refreshed: false };
        }
        // bypassMinCheckInterval: the sweep interval is the throttle, and this caller holds positive
        // evidence that an entity can change without telling anyone.
        const refreshed = await this.RefreshIfNeeded(providerToUse, true);
        return { Declared: declared, Checked: true, Refreshed: refreshed };
    }

    /**
     * The entities this provider's metadata is built from that declare they can change without
     * firing an event (`Entity.TrustServerCacheCompletely === false`).
     *
     * Empty — the usual case — means a metadata sweep has nothing to look for, so a caller can skip
     * the work (and any lease) without asking the database anything.
     */
    public MetadataMembersDeclaringDrift(): string[] {
        const names = this._metadataDatasetEntityNames;
        if (!names || names.size === 0) {
            return [];
        }
        const declared: string[] = [];
        for (const lowerName of names) {
            const entity = this.Entities.find(e => e.Name.trim().toLowerCase() === lowerName);
            if (entity && entity.TrustServerCacheCompletely === false) {
                declared.push(entity.Name);
            }
        }
        return declared;
    }

    /**
     * Whether `entityName` is one of the entities this provider's metadata is built from.
     * False when the membership set has not been loaded yet — a caller must not treat "unknown"
     * as "reload". Names are compared case-insensitively, matching the set recorded by
     * {@link registerMetadataDatasetMembership}.
     */
    public IsMetadataDatasetMember(entityName: string): boolean {
        const name = entityName?.trim().toLowerCase();
        if (!name || !this._metadataDatasetEntityNames) {
            return false;
        }
        return this._metadataDatasetEntityNames.has(name);
    }

    /**
     * True while {@link RefreshWithinTransaction} is running, so metadata-dataset reads join the
     * ambient transaction instead of the pool.
     */
    protected get MetadataReadsJoinTransaction(): boolean {
        return this._metadataReadsJoinTransaction;
    }

    /**
     * Static fan-out callback: a BaseEntity save/delete (or a remote-invalidate from another
     * server) touched `lowerEntityName`. If that entity is one of the entities this provider's
     * metadata is BUILT FROM, the metadata this provider is serving — and, on the server, the
     * metadata every per-request provider adopts from it — is now stale, so schedule a debounced
     * refresh. Permission metadata is the load-bearing case: field-level security is enforced
     * FROM metadata at every enforcement point, so a rule an administrator just tightened is
     * simply not enforced until this re-read happens.
     */
    protected handleMetadataMemberEntityEvent(lowerEntityName: string, entityEvent: BaseEntityEvent): void {
        if (!this._metadataDatasetEntityNames?.has(lowerEntityName)) {
            return; // the overwhelming majority of writes
        }
        if (!this.eventTargetsThisProviderBackend(entityEvent)) {
            return;
        }
        this._metadataMemberMutationSeq++;
        this.scheduleMetadataMemberRefresh();
    }

    /**
     * Whether the write described by `entityEvent` happened against the backend THIS provider's
     * metadata comes from. In a multi-provider process (a client connected to several MJ servers,
     * a server connected to several databases) a write on one backend must not refresh another's
     * metadata. Deliberately fails OPEN — when the event does not identify its provider, or a
     * connection string is unavailable, the answer is "yes": a spurious refresh is a bounded
     * cost, a suppressed one is a stale-permissions window.
     */
    protected eventTargetsThisProviderBackend(entityEvent: BaseEntityEvent): boolean {
        try {
            if (entityEvent.type === 'remote-invalidate') {
                // The transport that received the message attaches itself; other providers in the
                // same process are connected to other servers.
                return !entityEvent.provider || entityEvent.provider === this;
            }
            const self: ProviderBase = this;
            const saveProvider = entityEvent.baseEntity?.ProviderToUse;
            if (saveProvider instanceof ProviderBase && saveProvider !== self) {
                const theirs = saveProvider.BackendIdentifier;
                const mine = this.BackendIdentifier;
                if (theirs && mine && theirs !== mine) {
                    return false;
                }
            }
            return true;
        } catch {
            return true; // a connection-string getter with no live pool must not veto the refresh
        }
    }

    /**
     * How long a member-entity write waits before this provider's refresh runs. The base value
     * is the short debounce window — right for the server, where the writer is the refresher and
     * the delay only exists to coalesce a burst and let the enclosing transaction commit.
     * Transport providers override this with a much longer, RANDOMIZED window: every browser
     * receives every write broadcast, so the delay is what turns "N clients each re-pull the
     * metadata graph within the same half-second of any member write" into "each client pays at
     * most one staleness check per window, at a moment no other client shares".
     */
    protected get MetadataMemberRefreshDelayMs(): number {
        return ProviderBase.MetadataDatasetRefreshDebounceMs;
    }

    /**
     * Whether a member-entity write arriving while the refresh timer is already armed RESTARTS
     * the timer (debounce) or joins the pending window (coalesce/throttle).
     *
     * The base is a true debounce (`true`): the server's refresh must run AFTER the last write
     * of the unit of work, so every event pushes the timer out — a burst costs one refresh, run
     * once the burst ends. Transport providers return `false`: with a long window, re-arming
     * would let steady org-wide write activity postpone the refresh indefinitely (starvation);
     * joining the armed window guarantees at most one refresh per window regardless of write
     * rate, which is the whole point of the window.
     */
    protected get MetadataMemberRefreshRearmsOnNewEvents(): boolean {
        return true;
    }

    /**
     * Schedules this provider's metadata refresh after a write to a metadata member entity.
     * Delay and re-arm semantics come from {@link MetadataMemberRefreshDelayMs} and
     * {@link MetadataMemberRefreshRearmsOnNewEvents} — debounce on the server, long jittered
     * coalescing window on clients. The refresh targets THIS instance — the provider that loaded
     * the dataset owns the metadata built from it; short-lived per-request providers never load
     * the dataset (they adopt the global's metadata as a shared shell), so on the server only
     * the process-global provider ever gets here.
     */
    protected scheduleMetadataMemberRefresh(): void {
        if (this._metadataMemberRefreshTimer) {
            if (!this.MetadataMemberRefreshRearmsOnNewEvents) {
                return; // coalesce: this write joins the already-armed window
            }
            clearTimeout(this._metadataMemberRefreshTimer);
        }
        if (this._backgroundMetadataRefreshesStopped) {
            return;
        }
        this._metadataMemberRefreshTimer = setTimeout(() => {
            this._metadataMemberRefreshTimer = null;
            this.runBackgroundMetadataRefresh(
                () => this.RefreshAfterMetadataMemberChange(),
                'Metadata refresh after a member-entity change failed'
            );
        }, this.MetadataMemberRefreshDelayMs);
    }

    /**
     * Starts a timer-driven metadata refresh and tracks it until it settles, so
     * {@link StopBackgroundMetadataRefreshes} can wait for it. Does nothing once refreshes are
     * stopped: the provider is being torn down and its connection is about to close.
     */
    private runBackgroundMetadataRefresh(work: () => Promise<boolean>, failureMessage: string): void {
        if (this._backgroundMetadataRefreshesStopped) {
            return;
        }
        const refresh: Promise<void> = work()
            .then(() => undefined)
            .catch((e: unknown) => {
                LogError(`${failureMessage}: ${e instanceof Error ? e.message : String(e)}`);
            })
            .finally(() => {
                this._backgroundMetadataRefreshes.delete(refresh);
            });
        this._backgroundMetadataRefreshes.add(refresh);
    }

    /**
     * Stops every timer-driven metadata refresh before the provider's connection closes: cancels
     * the pending member-change, retry and peer-notice timers, refuses new ones, and waits for any
     * refresh already running to settle. Without this, a write made just before teardown (the
     * metadata rows `mj sync push` saves) arms a refresh that fires after the caller has closed
     * the pool, and every read it makes fails with "Connection pool is closed". Database providers
     * call it from `Dispose()`; the provider is not used for metadata refreshes afterwards.
     */
    protected async StopBackgroundMetadataRefreshes(): Promise<void> {
        this._backgroundMetadataRefreshesStopped = true;
        this.CancelPendingMetadataMemberRefresh();
        if (this._peerMetadataNoticeTimer) {
            clearTimeout(this._peerMetadataNoticeTimer);
            this._peerMetadataNoticeTimer = null;
        }
        await Promise.all([...this._backgroundMetadataRefreshes]);
    }

    // ── Metadata change notices from other servers ─────────────────────
    /** When the current run of undebounced peer notices began; caps how long the check is deferred. */
    private _peerMetadataNoticeFirstAt: number | null = null;

    /** Windows the pending peer-notice check has waited for an ambient transaction to settle. */
    private _peerMetadataNoticeRetries: number = 0;

    /** Debounce timer for {@link HandlePeerMetadataNotice}. */
    private _peerMetadataNoticeTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * Upper bound, in milliseconds, of the random delay added to {@link HandlePeerMetadataNotice}'s
     * debounce. A tool that changes the schema removes the shared snapshot, which reaches every
     * server at once; the spread lets the first server reload and republish, so the others adopt
     * its snapshot instead of all querying the database together.
     */
    public static PeerMetadataNoticeJitterMs: number = 2000;

    /**
     * How long a peer notice may be deferred by later notices before the check runs anyway. The
     * debounce timer is reset by each arrival, so a fleet publishing steadily — exactly what a bulk
     * import looks like — could postpone the check indefinitely.
     */
    public static PeerMetadataNoticeMaxDeferralMs: number = 15000;

    /**
     * True when a shared-cache event says the metadata snapshot changed: another process saved one
     * (`set`), or a tool that changed the database removed it (`removed`, e.g. `mj migrate`). Only
     * the timestamps key counts — it is written last (see {@link SaveLocalMetadataToStorage}) and
     * removed last — so each save or removal is one notice.
     */
    public IsMetadataChangeNotice(event: CacheChangedEvent): boolean {
        return (event.Action === 'set' || event.Action === 'removed')
            && (event.Category || CacheCategory.Default) === CacheCategory.Default
            && event.CacheKey === this.LocalStoragePrefix + ProviderBase.localStorageTimestampsKey;
    }

    /**
     * True while a peer metadata notice check must wait rather than run immediately.
     * Defaults to {@link MetadataMemberRefreshMustWait} for providers whose metadata reads
     * cannot bypass an open transaction. Database providers whose `MJ_Metadata` reads run on
     * the connection pool regardless of unrelated ambient transactions (#4514) override this
     * to `false` unless {@link MetadataReadsJoinTransaction} is set, so unrelated background
     * writes on the global provider (such as scheduled jobs) do not defer peer metadata sync.
     */
    protected get PeerMetadataNoticeMustWait(): boolean {
        return this.MetadataMemberRefreshMustWait;
    }

    /**
     * Reacts to another server saving its metadata snapshot: after a short debounce, runs the
     * normal staleness check ({@link RefreshIfNeeded}, bypassing the check throttle). The check
     * compares this process's timestamps with the database and adopts the shared snapshot, so a
     * metadata change made on one server reaches the others in seconds instead of at the next
     * poll. A server that is already current does no refresh and saves nothing, so notices do not
     * echo around the fleet.
     *
     * Random thundering-herd jitter ({@link PeerMetadataNoticeJitterMs}) applies only to `removed`
     * notices (e.g. `mj migrate` clearing the shared snapshot so every server would otherwise query
     * the database together). On a `set` notice the peer's updated snapshot is already in shared
     * storage, so only {@link MetadataDatasetRefreshDebounceMs} is waited.
     *
     * @returns true when the event was a metadata notice (and a check was scheduled)
     */
    public HandlePeerMetadataNotice(event: CacheChangedEvent): boolean {
        if (!this.IsMetadataChangeNotice(event)) {
            return false;
        }
        if (this._backgroundMetadataRefreshesStopped) {
            return true; // a notice, but this provider is being torn down and runs no more checks
        }
        const now = Date.now();
        this._peerMetadataNoticeFirstAt ??= now;
        if (now - this._peerMetadataNoticeFirstAt >= ProviderBase.PeerMetadataNoticeMaxDeferralMs) {
            // Notices have been arriving without a pause for longer than the deferral budget: stop
            // resetting the timer and let the pending check run now.
            return true;
        }
        if (this._peerMetadataNoticeTimer) {
            clearTimeout(this._peerMetadataNoticeTimer);
        }
        const jitterMs = event.Action === 'removed'
            ? Math.floor(Math.random() * ProviderBase.PeerMetadataNoticeJitterMs)
            : 0;
        const timer = setTimeout(() => {
            this._peerMetadataNoticeTimer = null;
            // A provider whose metadata reads would join an open transaction cannot run the check
            // now (its reads would see the transaction's own uncommitted world). Re-arm instead of
            // dropping the notice, which used to lose it entirely.
            // The deferral budget is deliberately NOT cleared here: it bounds how long one check
            // may be put off, and the check has not run yet. Clearing it as the timer fires ended
            // the budget exactly when deferral began, leaving the retry count as the only real
            // bound.
            if (this.PeerMetadataNoticeMustWait) {
                this.handlePeerMetadataNoticeRetry();
                return;
            }
            this.runPeerMetadataCheck();
        }, ProviderBase.MetadataDatasetRefreshDebounceMs + jitterMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref(): void }).unref();
        }
        this._peerMetadataNoticeTimer = timer;
        return true;
    }

    /**
     * Runs the deferred metadata check and closes out both budgets.
     *
     * Both are reset HERE rather than at any earlier point, because both measure deferral of a
     * check that has now happened. The retry count in particular used to be cleared only on the
     * re-armed path, so a check that ran on the direct path — which is what happens when a fresh
     * notice arrives after the transaction closed — left its count behind for the next deferral to
     * inherit.
     */
    private runPeerMetadataCheck(): void {
        this._peerMetadataNoticeRetries = 0;
        this._peerMetadataNoticeFirstAt = null;
        this.runBackgroundMetadataRefresh(
            () => this.RefreshIfNeeded(undefined, true),
            "Metadata check after another server's change failed"
        );
    }

    /**
     * Re-arms the peer-notice check when the provider was inside a transaction at the moment it
     * came due. Bounded by the same budget as the debounce, so a provider that never leaves its
     * transaction (a leaked handle) stops re-arming rather than holding a timer open forever; the
     * next notice, or the periodic poll, picks the change up.
     */
    private handlePeerMetadataNoticeRetry(): void {
        if (this._backgroundMetadataRefreshesStopped) {
            return;
        }
        this._peerMetadataNoticeRetries++;
        if (this._peerMetadataNoticeRetries > ProviderBase.MaxMetadataMemberRefreshWaits) {
            LogError(`Metadata check after another server's change was dropped: this provider has been inside a transaction for ${this._peerMetadataNoticeRetries} windows. The next notice or the periodic check will pick the change up.`);
            this._peerMetadataNoticeRetries = 0;
            this._peerMetadataNoticeFirstAt = null; // the next notice starts a fresh budget
            return;
        }
        const timer = setTimeout(() => {
            this._peerMetadataNoticeTimer = null;
            if (this.PeerMetadataNoticeMustWait) {
                this.handlePeerMetadataNoticeRetry();
                return;
            }
            this.runPeerMetadataCheck();
        }, this.MetadataMemberRefreshDelayMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref(): void }).unref();
        }
        this._peerMetadataNoticeTimer = timer;
    }

    /**
     * How this provider refreshes after a metadata member entity changed. The base behavior
     * re-reads the authoritative timestamps once (the status query is read from the database
     * every time, never from a cache layer) and reloads only what they show changed — see
     * {@link MetadataRefreshScope}: nothing, the saved-query family (through
     * {@link ReloadMetadata}, which reuses that read instead of reading the timestamps again), or
     * everything (a hard {@link Refresh}, which bypasses every cache layer).
     *
     * The caller holds positive evidence that a member entity was written, so "no item moved" is
     * NOT taken as "nothing changed" here: a write committed with a stamp older than the item's
     * current max — on PostgreSQL `NOW()` is the transaction start, so any in-place edit inside a
     * transaction that outlived a peer's later write; on SQL Server the statement-to-commit
     * window — leaves both the max stamp and the row count where they were. Only a change the
     * timestamps positively attribute to items the metadata build never reads (`Dashboards`) is
     * answered without a reload. The same rule governs the follow-up pass that a write arriving
     * mid-reload queues (see `_metadataWriteEventPending`).
     *
     * A timestamp read that fails while metadata is loaded is retried on
     * {@link MetadataRefreshRetryDelaysMs}; it is not a reason for a full reload. With nothing
     * loaded there is nothing to keep serving, so the full load runs. Transport providers
     * (GraphQL) override this with a staleness check so a browser doesn't re-pull the full
     * metadata graph for a change the server-side timestamp comparison can disconfirm.
     */
    protected async RefreshAfterMetadataMemberChange(): Promise<boolean> {
        if (this.MetadataMemberRefreshMustWait) {
            // Not now — re-arm the same window and try again once the provider is free. Bounded:
            // a provider that never leaves its transaction (a leaked or doomed handle) would
            // otherwise re-arm forever on a timer that holds the process open. The next
            // member-entity write schedules a fresh refresh, so dropping this one loses nothing
            // that a later write does not restore.
            this._metadataMemberRefreshWaits++;
            if (this._metadataMemberRefreshWaits > ProviderBase.MaxMetadataMemberRefreshWaits) {
                LogError(`Metadata refresh after a member-entity change is still waiting on an ambient transaction after ${this._metadataMemberRefreshWaits} windows of ${this.MetadataMemberRefreshDelayMs}ms; dropping it — the next member write re-arms it`);
                this._metadataMemberRefreshWaits = 0;
                return true;
            }
            this.scheduleMetadataMemberRefresh();
            return true;
        }
        this._metadataMemberRefreshWaits = 0;
        if (this._metadataReloadInFlight) {
            // A metadata reload is already in flight. Do not call RefreshRemoteMetadataTimestamps()
            // concurrently here, because that mutates _latestRemoteMetadataTimestamps out from under
            // the in-flight pass before it runs adoptServerMetadata(). Instead, delegate directly to
            // ReloadMetadata, which sets _metadataReloadQueued = true and re-reads authoritative
            // remote timestamps at the start of the queued follow-up pass. That pass must apply the
            // write-event rule (no item moved ⇒ full reload), so the evidence is handed to it.
            this._metadataWriteEventPending = true;
            return this.ReloadMetadata(true, undefined, true);
        }
        if (!this.AllowRefresh) {
            return this.Refresh();
        }
        // The writer holds positive evidence, so the timestamps are re-read from the authoritative
        // status query, and only what they show changed is reloaded (see MetadataRefreshScope). A
        // change only to items the build never reads needs no reload. But "no item moved at all"
        // is not trusted here: a committed write can leave the max stamp and the row count where
        // they were (see the method doc), and the writer must see its own write.
        let timestampsRead = false;
        try {
            timestampsRead = await this.RefreshRemoteMetadataTimestamps();
        }
        catch (e) {
            LogError(`[Metadata] A refresh after a metadata change could not read the timestamps: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (!timestampsRead) {
            if (this.holdsMetadata) {
                this.scheduleMetadataRefreshRetry('the metadata timestamps could not be read');
                return true;
            }
            return this.Refresh(); // nothing loaded to keep serving
        }
        const scope = ProviderBase.applyWriteEventRule(this.MetadataRefreshScope());
        if (scope.Kind === 'none') {
            this.markMetadataCurrent();
            return true;
        }
        if (scope.Kind === 'scoped') {
            return this.ReloadMetadata(true, undefined, true, true);
        }
        LogStatus(`[Metadata] Full reload needed: ${scope.Reason}`);
        // RefreshRemoteMetadataTimestamps() just succeeded above, so let the first ReloadMetadata
        // pass triggered by Refresh() reuse those timestamps instead of issuing a second full
        // metadata-status SQL batch back-to-back.
        this._metadataRefreshStampsFresh = true;
        try {
            return await this.Refresh();
        } finally {
            this._metadataRefreshStampsFresh = false;
        }
    }

    /**
     * One-shot handoff from {@link RefreshAfterMetadataMemberChange} to {@link ReloadMetadata}
     * (via {@link Refresh}) indicating that `_latestRemoteMetadataTimestamps` was just read from
     * the authoritative status query and need not be re-queried on the first pass.
     */
    private _metadataRefreshStampsFresh = false;

    /**
     * Set by a write-event refresh that found a reload in flight and queued a follow-up pass; that
     * pass consumes it and applies {@link applyWriteEventRule}. Without it the follow-up would take
     * "no item moved" as "nothing changed", and the writer could miss its own write.
     */
    private _metadataWriteEventPending = false;

    /**
     * Set by an explicit full reload (a `Refresh()`) that found a reload in flight and queued a
     * follow-up pass; that pass consumes it and runs in full, so the promise of a full reload holds.
     */
    private _metadataFullReloadRequested = false;

    /**
     * The write-event rule: a refresh prompted by a member-entity write knows something changed, so
     * a `none` scope in which no item moved at all becomes a full reload. A `none` in which only
     * items the build never reads moved stands — the timestamps positively attribute the change.
     */
    private static applyWriteEventRule(scope: MetadataRefreshScopeResult): MetadataRefreshScopeResult {
        if (scope.Kind === 'none' && !scope.AnyItemMoved) {
            return { Kind: 'full', Reason: 'a metadata member entity was written, but no item timestamp moved' };
        }
        return scope;
    }

    /** True when this provider holds metadata it can keep serving while a refresh is retried. */
    private get holdsMetadata(): boolean {
        return (this._localMetadata?.AllEntities?.length ?? 0) > 0;
    }

    /**
     * Runs {@link RefreshAfterMetadataMemberChange} again after the next delay in
     * {@link MetadataRefreshRetryDelaysMs}. The retry shares the member-change timer: a refresh
     * that is already pending covers it, a new write re-arms it with the short debounce, and
     * {@link CancelPendingMetadataMemberRefresh} cancels it. The timer does not keep a Node
     * process alive.
     */
    private scheduleMetadataRefreshRetry(reason: string): void {
        if (this._metadataMemberRefreshTimer || this._backgroundMetadataRefreshesStopped) {
            return;
        }
        const delays = ProviderBase.MetadataRefreshRetryDelaysMs;
        const delay = delays.length > 0 ? delays[Math.min(this._metadataRefreshRetries, delays.length - 1)] : 0;
        this._metadataRefreshRetries++;
        LogStatus(`[Metadata] Refresh postponed (${reason}); trying again in ${Math.round(delay / 1000)} s`);
        const timer = setTimeout(() => {
            this._metadataMemberRefreshTimer = null;
            this.runBackgroundMetadataRefresh(
                () => this.RefreshAfterMetadataMemberChange(),
                'Metadata refresh retry failed'
            );
        }, delay);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref(): void }).unref();
        }
        this._metadataMemberRefreshTimer = timer;
    }

    /**
     * The timestamps show nothing the metadata build reads has changed: stamp the held snapshot
     * with them, so the next check agrees. Only the in-memory stamp moves; re-saving the snapshot
     * would serialize the whole graph for a change it does not contain.
     */
    private markMetadataCurrent(): void {
        this._latestLocalMetadataTimestamps = this._latestRemoteMetadataTimestamps;
        this.resetMetadataRefreshFailures();
    }

    /** The metadata is current again: the next failure starts at the first retry delay. */
    private resetMetadataRefreshFailures(): void {
        this._metadataRefreshRetries = 0;
        this._metadataScopedReloadFailures = 0;
    }

    /**
     * How many consecutive windows a member-change refresh may wait on
     * {@link MetadataMemberRefreshMustWait} before it is dropped. At the default 500ms window
     * this is ten seconds — far longer than any transaction a Save or Delete holds.
     */
    public static MaxMetadataMemberRefreshWaits: number = 20;
    private _metadataMemberRefreshWaits = 0;

    /**
     * True while a member-change refresh must NOT run, e.g. the provider is inside an ambient
     * transaction. The base never waits; a database provider overrides this so a timer-driven
     * refresh cannot land inside a caller's transaction (see GenericDatabaseProvider, #4486).
     */
    protected get MetadataMemberRefreshMustWait(): boolean {
        return false;
    }

    /**
     * Cancels any pending debounced metadata refresh. Call during teardown (logout, provider
     * disposal) so a timer armed just before teardown doesn't fire a refresh against a
     * connection that no longer has a valid session.
     */
    protected CancelPendingMetadataMemberRefresh(): void {
        if (this._metadataMemberRefreshTimer) {
            clearTimeout(this._metadataMemberRefreshTimer);
            this._metadataMemberRefreshTimer = null;
        }
    }

    /******** ABSTRACT SECTION ****************************************************************** */

    /**
     * When true, cached RunView/RunQuery results are returned immediately on a
     * cache hit without any server-side validation round-trip.
     *
     * Server-side providers (DatabaseProviderBase and its subclasses) override
     * this to return `true` because the cache is kept in perfect sync via
     * BaseEntity save/delete events and cross-server Redis pub/sub — the DB
     * validation query is unnecessary overhead.
     *
     * Client-side providers (e.g. GraphQLDataProvider) keep the default `false`
     * so that the lightweight smart cache check (maxUpdatedAt + rowCount) is
     * still performed against the server before trusting the browser cache.
     */
    protected get TrustLocalCacheCompletely(): boolean {
        return false;
    }

    /**
     * Determines if a refresh is currently allowed or not.
     * Subclasses should return FALSE if they are performing operations that should prevent refreshes.
     * This helps avoid metadata refreshes during critical operations.
     */
    protected abstract get AllowRefresh(): boolean;

    /**
     * Whether {@link CheckToSeeIfRefreshNeeded} may inspect remote timestamps and adopt a newer
     * snapshot from shared storage. Defaults to {@link AllowRefresh}.
     *
     * Providers that transiently suspend {@link AllowRefresh} while a save is running SQL
     * (such as `SQLServerDataProvider`) can override this to `true`: metadata status queries run
     * on the connection pool (`ignoreAmbientTransaction`), and adopting a peer's snapshot from
     * shared storage atomically replaces `_localMetadata` without mutating any `EntityInfo` held
     * by an in-flight save. Suspending checks on in-flight saves caused peer metadata notices
     * arriving during background writes (e.g. scheduled jobs) to be silently dropped.
     */
    protected get AllowRefreshCheck(): boolean {
        return this.AllowRefresh;
    }

    /**
     * Returns the provider type for the instance.
     * Identifies whether this is a Database or Network provider.
     */
    public abstract get ProviderType(): ProviderType;

    /**
     * For providers that have ProviderType==='Database', this property will return an object that represents the underlying database connection.
     * For providers where ProviderType==='Network' this property will throw an exception.
     * The type of object returned is provider-specific (e.g., SQL connection pool).
     */
    public abstract get DatabaseConnection(): any;

    /**
     * Returns a record's name for synchronous display code, or `undefined` when it is not at hand.
     *
     * This provider keeps no record names, so without `loadIfNeeded` the answer is always
     * `undefined`. A provider that serves a single user (`GraphQLDataProvider`) overrides the
     * record-name methods with a cache; one shared by several users must not, since a name can be
     * withheld from some of them.
     *
     * @param entityName - The name of the entity
     * @param compositeKey - The primary key value(s) for the record
     * @param loadIfNeeded - Look the name up when it is not cached
     * @returns The display name, or undefined if not cached and not looked up
     */
    public async GetCachedRecordName(entityName: string, compositeKey: CompositeKey, loadIfNeeded?: boolean): Promise<string | undefined> {
        return loadIfNeeded ? this.GetEntityRecordName(entityName, compositeKey) : undefined;
    }

    /**
     * Whether a record's name is cached for synchronous retrieval. Always false here; see
     * {@link GetCachedRecordName}.
     */
    public HasCachedRecordName(entityName: string, compositeKey: CompositeKey): boolean {
        return false;
    }

    /**
     * A record's cached name, without ever starting a lookup. Always undefined here; see
     * {@link GetCachedRecordName}.
     */
    public GetCachedRecordNameOnlyIfCached(entityName: string, compositeKey: CompositeKey): string | undefined {
        return undefined;
    }

    /**
     * Offers a record's name for later synchronous retrieval. `BaseEntity` calls it after every
     * Load(), LoadFromData() and Save(). Ignored here; see {@link GetCachedRecordName}.
     */
    public SetCachedRecordName(entityName: string, compositeKey: CompositeKey, recordName: string): void {
        // Intentionally empty: this provider keeps no record names.
    }

    /**
     * Gets the display name for a single entity record.
     * Uses the entity's IsNameField or falls back to 'Name' field if available.
     * @param entityName - The name of the entity
     * @param compositeKey - The primary key value(s) for the record
     * @param contextUser - The acting user; field- and row-level security are applied for them
     * @param forceRefresh - Bypass any cache. This provider has none, so it always looks up.
     * @returns The display name of the record, or an empty string if not found or not readable
     * @throws When the lookup itself failed
     */
    public async GetEntityRecordName(entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo, forceRefresh: boolean = false): Promise<string> {
        return this.InternalGetEntityRecordName(entityName, compositeKey, contextUser);
    }

    /**
     * Gets display names for multiple entity records in a single operation.
     * @param info - Array of entity/key pairs to lookup
     * @param contextUser - The acting user; field- and row-level security are applied for them
     * @param forceRefresh - Bypass any cache. This provider has none, so it always looks up.
     * @returns Array of results with names and status for each requested record
     */
    public async GetEntityRecordNames(info: EntityRecordNameInput[], contextUser?: UserInfo, forceRefresh: boolean = false): Promise<EntityRecordNameResult[]> {
        return this.InternalGetEntityRecordNames(info, contextUser);
    }

    /**
     * Internal provider-specific implementation to get a single entity record name from database.
     * Subclasses must implement this to query the database.
     * @param entityName - The name of the entity
     * @param compositeKey - The primary key value(s) for the record
     * @param contextUser - Optional user context for permissions
     * @returns The display name of the record, or an empty value if not found or not readable
     * @throws When the lookup itself failed
     */
    protected abstract InternalGetEntityRecordName(entityName: string, compositeKey: CompositeKey, contextUser?: UserInfo): Promise<string>;

    /**
     * Internal provider-specific implementation to get multiple entity record names from database.
     * Subclasses must implement this to query the database in batch.
     * @param info - Array of entity/key pairs to lookup
     * @param contextUser - Optional user context for permissions
     * @returns Array of results with names and status for each requested record
     */
    protected abstract InternalGetEntityRecordNames(info: EntityRecordNameInput[], contextUser?: UserInfo): Promise<EntityRecordNameResult[]>;

    /**
     * Checks if a specific record is marked as a favorite by the user.
     * @param userId - The ID of the user to check
     * @param entityName - The name of the entity
     * @param CompositeKey - The primary key value(s) for the record
     * @param contextUser - Optional user context for permissions
     * @returns True if the record is a favorite, false otherwise
     */
    public abstract GetRecordFavoriteStatus(userId: string, entityName: string, CompositeKey: CompositeKey, contextUser?: UserInfo): Promise<boolean>;

    /**
     * Sets or removes a record's favorite status for a user.
     * @param userId - The ID of the user
     * @param entityName - The name of the entity
     * @param CompositeKey - The primary key value(s) for the record
     * @param isFavorite - True to mark as favorite, false to remove
     * @param contextUser - User context for permissions (required)
     */
    public abstract SetRecordFavoriteStatus(userId: string, entityName: string, CompositeKey: CompositeKey, isFavorite: boolean, contextUser: UserInfo): Promise<void>;
    /******** END - ABSTRACT SECTION ****************************************************************** */



    // ========================================================================
    // INTERNAL ABSTRACT METHODS - Subclasses must implement these
    // ========================================================================

    /**
     * Internal implementation of RunView that subclasses must provide.
     * This method should ONLY contain the data fetching logic - no pre/post processing.
     * The base class handles all orchestration (telemetry, caching, transformation).
     * @param params - The view parameters
     * @param contextUser - Optional user context for permissions
     */
    protected abstract InternalRunView<T = any>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>>;

    /**
     * Internal implementation of RunViews that subclasses must provide.
     * This method should ONLY contain the batch data fetching logic - no pre/post processing.
     * The base class handles all orchestration (telemetry, caching, transformation).
     * @param params - Array of view parameters
     * @param contextUser - Optional user context for permissions
     */
    protected abstract InternalRunViews<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]>;

    /**
     * Internal implementation of RunQuery that subclasses must provide.
     * This method should ONLY contain the query execution logic - no pre/post processing.
     * The base class handles all orchestration (telemetry, caching).
     * @param params - The query parameters
     * @param contextUser - Optional user context for permissions
     */
    protected abstract InternalRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult>;

    /**
     * Internal implementation of RunQueries that subclasses must provide.
     * This method should ONLY contain the batch query execution logic - no pre/post processing.
     * The base class handles all orchestration (telemetry, caching).
     * @param params - Array of query parameters
     * @param contextUser - Optional user context for permissions
     */
    protected abstract InternalRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]>;

    // ========================================================================
    // PUBLIC API METHODS - Orchestrate Pre → Cache → Internal → Post flow
    // ========================================================================

    /**
     * Routes a typed Remote Operation by key to its implementation (see {@link IRemoteOperationProvider}).
     *
     * This is the public **power-tool** transport seam. Prefer the typed
     * `BaseRemotableOperation.Execute()` entry point in application code — `RouteOperation` is the
     * stringly-typed escape hatch for dynamic dispatch / generic tooling, not for building
     * significant systems. Server providers override {@link InternalRouteOperation} to execute the
     * operation in-process; the client (GraphQL) provider overrides it to marshal over the wire.
     * Only registered, active (and, when AI-authored, approved) operations are routable, and every
     * call is authorized on the server side.
     *
     * @param operationKey - Stable registry key of the operation (e.g. `RecordProcess.RunNow`).
     * @param input - The operation's typed input payload.
     * @param options - Optional invocation options (mode, progress callback, user, provider, fingerprint).
     * @returns The operation result; never throws for logical failures — check `Success`/`ErrorMessage`.
     */
    public async RouteOperation<TInput = unknown, TOutput = unknown>(operationKey: string, input: TInput, options?: RemoteOpInvokeOptions): Promise<RemoteOpResult<TOutput>> {
        const key = operationKey?.trim();
        if (!key) {
            return { Success: false, ResultCode: 'INVALID_OPERATION_KEY', ErrorMessage: 'operationKey is required' };
        }
        try {
            return await this.InternalRouteOperation<TInput, TOutput>(key, input, options ?? {});
        }
        finally {
            // A Remote Operation executes server-side and can write any entity — none of which
            // raises a BaseEntity event in THIS process. Without this, an identical RunView answered
            // in the last DedupLingerMs would replay pre-operation rows. Runs on failure too: an
            // operation that failed part-way may still have written.
            this.InvalidateRunViewDedupCache();
        }
    }

    /**
     * Provider-specific transport for a Remote Operation. The default implementation reports that
     * the provider does not support remote operations; concrete providers override it — server
     * providers resolve and execute the operation in-process, the client provider marshals it over
     * GraphQL. Kept as an overridable (non-abstract) hook so existing providers remain source-
     * compatible until they opt in.
     * @param operationKey - Trimmed, non-empty operation key (validated by {@link RouteOperation}).
     * @param input - The operation's typed input payload.
     * @param options - Invocation options (never undefined here; defaulted by {@link RouteOperation}).
     */
    protected InternalRouteOperation<TInput = unknown, TOutput = unknown>(operationKey: string, _input: TInput, _options: RemoteOpInvokeOptions): Promise<RemoteOpResult<TOutput>> {
        return Promise.resolve({
            Success: false,
            ResultCode: 'NOT_SUPPORTED',
            ErrorMessage: `This provider does not support remote operations (operationKey='${operationKey}')`,
        });
    }

    /**
     * Runs a view based on the provided parameters.
     * This method orchestrates the full execution flow: pre-processing, cache check,
     * internal execution, post-processing, and cache storage.
     * @param params - The view parameters
     * @param contextUser - Optional user context for permissions (required server-side)
     * @returns The view results
     */
    public async RunView<T = any>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        // Shallow-clone so the pipeline's in-place modifications (PlatformSQL resolution,
        // Fields widening for cache-superset storage) never leak into the CALLER's params
        // object — reusing a params object across calls must be safe.
        params = { ...params };
        // Keyset (AfterKey) queries always bypass the server cache: each call uses a
        // different seek key, so a cached entry would never be reusable. Treat them like
        // explicit BypassCache=true requests.
        if (this.TrustLocalCacheCompletely && !params.BypassCache && !params.AfterKey) {
            // Server-side: use direct Pre → Internal → Post pipeline.
            // Cache is kept in sync via BaseEntity events + Redis pub/sub,
            // so PreRunView cache hits are returned immediately with no DB round-trip.
            // BypassCache skips this entirely — used by maintenance actions that need
            // to see the true DB state after direct SQL inserts.
            const preResult = await this.PreRunView(params, contextUser);
            const effectiveParams = preResult.effectiveParams ?? params;

            if (preResult.cachedResult) {
                // Cache hit — transform and return directly
                LogStatusEx({ message: `  ✅ [Cache HIT] RunView "${effectiveParams.EntityName || effectiveParams.ViewName || 'unknown'}" — ${preResult.cachedResult.Results?.length ?? 0} rows from cache, no DB query`, verboseOnly: true });
                await this.TransformSimpleObjectToEntityObject(effectiveParams, preResult.cachedResult, contextUser);
                await this.ApplyPostRunViewHooksToCacheHit(effectiveParams, preResult.cachedResult, contextUser);
                TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                    cacheHit: true,
                    cacheStatus: preResult.cacheStatus,
                    resultCount: preResult.cachedResult.Results?.length ?? 0
                });
                if (effectiveParams.OnDataChanged && preResult.fingerprint) {
                    preResult.cachedResult.Unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
                        preResult.fingerprint,
                        effectiveParams.OnDataChanged
                    );
                }
                ProviderBase.clearSkippedTotalRowCount(effectiveParams, preResult.cachedResult);
                return preResult.cachedResult;
            }

            // Cache miss — execute query, then post-process (stores in cache)
            LogStatusEx({ message: `  🔍 [Cache MISS] RunView "${effectiveParams.EntityName || effectiveParams.ViewName || 'unknown'}" — querying database`, verboseOnly: true });
            const result = await this.InternalRunView<T>(effectiveParams, contextUser);
            // PostRunView copies any hook-supplied replacement onto `result` in place, so this
            // reference reflects the hook chain's output.
            await this.PostRunView(result, effectiveParams, preResult, contextUser);
            ProviderBase.clearSkippedTotalRowCount(effectiveParams, result);
            return result;
        }

        // Delegate to RunViews, which uses the smart cache check (lightweight maxUpdatedAt +
        // rowCount validation against the server).
        //
        // NOT client-only: the guard above also sends SERVER reads down here whenever BypassCache
        // or AfterKey is set — so every page of a keyset sweep arrives as a size-1 batch. Any
        // "single vs batch RunView" reasoning must treat this branch as carrying single RunViews
        // too: in particular, batch telemetry fingerprints must include per-view pagination
        // cursors, or every page of a sweep collapses onto one fingerprint and falsely fires the
        // Duplicate analyzer.
        const results = await this.RunViews<T>([params], contextUser);
        return results[0];
    }

    /**
     * Runs multiple views based on the provided parameters.
     * Wraps the execution pipeline with request deduplication and a linger
     * window so that concurrent (and near-sequential) identical calls share
     * a single server round-trip.  Every caller receives a shallow-copied
     * Results array to protect against cross-caller mutations (push/sort/splice).
     *
     * @param params - Array of view parameters
     * @param contextUser - Optional user context for permissions (required server-side)
     * @returns Array of view results (shallow-copied Results per caller)
     */
    public async RunViews<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        // Shallow-clone every param so the pipeline's in-place modifications (PlatformSQL
        // resolution, Fields widening for cache-superset storage) never leak into the
        // CALLER's objects — reusing params across calls must be safe.
        params = params.map(p => ({ ...p }));
        // Bypass dedup for side-effect calls (SaveViewResults creates DB records)
        if (this.shouldBypassDedup(params)) {
            return this.executeRunViewsPipeline<T>(params, contextUser);
        }

        // ── Coalescing: merge concurrent RunViews into one mega-batch ──
        // A run carrying view properties is never merged: a merged batch with any CacheLocal member
        // goes through the cache-check transport, which carries dynamic runs only and would drop the
        // view and its properties.
        if (ProviderBase.CoalesceWindowMs > 0 && !this.TrustLocalCacheCompletely && !params.some(ProviderBase.carriesViewProperties)) {
            // Only coalesce on the client side where cache validation round-trips are expensive.
            // Server-side trusts its cache (no network calls), so coalescing adds no benefit.
            return this.enqueueCoalescedRunViews<T>(params, contextUser);
        }

        const key = this.generateDedupKey(params, contextUser);
        if (key === null) {
            return this.executeRunViewsPipeline<T>(params, contextUser);
        }
        const existing = this._inflightViews.get(key);

        // ── Linger hit: resolved result still within the linger window ──
        if (existing?.resolvedResults && existing.resolvedAt) {
            const age = Date.now() - existing.resolvedAt;
            if (age < ProviderBase.DedupLingerMs) {
                const entities = params.map(p => p.EntityName || p.ViewName || 'unknown').join(', ');
                LogStatusEx({
                    message: `[Dedup] Linger hit for [${entities}] — returning cached result (age ${age}ms, window ${ProviderBase.DedupLingerMs}ms)`,
                    verboseOnly: true
                });
                return existing.resolvedResults.map((r, i) => this.shallowCopyResult<T>(r, params[i].ReadOnlyColumnarResult));
            }
            // Linger expired — fall through to fresh execution
            this._inflightViews.delete(key);
        }

        // ── In-flight hit: another caller is already executing this exact request ──
        if (existing && !existing.resolvedResults) {
            const entities = params.map(p => p.EntityName || p.ViewName || 'unknown').join(', ');
            LogStatusEx({
                message: `[Dedup] In-flight hit for [${entities}] — sharing pending execution`,
                verboseOnly: true
            });
            const results = await existing.promise;
            return results.map((r, i) => this.shallowCopyResult<T>(r, params[i].ReadOnlyColumnarResult));
        }

        // ── Fresh execution ──
        const promise = this.executeRunViewsPipeline<T>(params, contextUser)
            .then(results => {
                this.stashInflightLingerResult(key, promise, results as RunViewResult[], true);
                return results as RunViewResult[];
            })
            .catch(err => {
                // Clean up so retries aren't stuck on a failed entry
                const entry = this._inflightViews.get(key);
                if (entry && entry.promise === promise) {
                    this._inflightViews.delete(key);
                }
                throw err;
            });

        this.ensureInflightViewInvalidation();
        this._inflightViews.set(key, { promise, entityNames: this.collectParamEntityNames(params) });

        const results = await promise;
        return results.map((r, i) => this.shallowCopyResult<T>(r, params[i].ReadOnlyColumnarResult));
    }

    // ── Dedup helpers ──────────────────────────────────────────────────

    /**
     * Stashes resolved RunViews results on `_inflightViews` for `DedupLingerMs` and schedules
     * cleanup via an isolated static `WeakRef` timer helper so the timer closure's V8 lexical
     * context never retains `this`, `promise`, or `results` on short-lived per-request providers.
     */
    private stashInflightLingerResult(
        key: string,
        promise: Promise<RunViewResult[]>,
        results: RunViewResult[],
        enforceMaxEntries: boolean,
    ): void {
        const entry = this._inflightViews.get(key);
        if (!entry || entry.promise !== promise) {
            return;
        }
        if (ProviderBase.DedupLingerMs > 0 && (!enforceMaxEntries || this._inflightViews.size <= ProviderBase.MaxLingerEntries)) {
            const resolvedAt = Date.now();
            entry.resolvedResults = results;
            entry.resolvedAt = resolvedAt;
            ProviderBase.scheduleInflightLingerExpiry(new WeakRef(this), key, resolvedAt);
        } else {
            this._inflightViews.delete(key);
        }
    }

    private static scheduleInflightLingerExpiry(
        selfRef: WeakRef<ProviderBase>,
        key: string,
        resolvedAt: number,
    ): void {
        const timer = setTimeout(() => {
            const self = selfRef.deref();
            const current = self?._inflightViews.get(key);
            if (current && current.resolvedAt === resolvedAt) {
                self?._inflightViews.delete(key);
            }
        }, ProviderBase.DedupLingerMs);
        timer?.unref?.();
    }

    /**
     * The original RunViews execution pipeline (pre-processing, cache,
     * internal execution, post-processing).
     */
    private async executeRunViewsPipeline<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        // Pre-processing for batch
        const preResult = await this.PreRunViews(params, contextUser);
        const refused = preResult.refusedResults;
        if (!refused) {
            return this.runAdmittedViews<T>(params, preResult, contextUser);
        }
        // Every later stage works on the admitted views only — the same subset, in the same
        // order, that PreRunViews built its cache maps and smart-cache-check params from.
        const admitted = params.filter((_, i) => !refused.has(i));
        const admittedResults = await this.runAdmittedViews<T>(admitted, preResult, contextUser);
        return ProviderBase.interleaveRefusedResults(admittedResults, refused, params.length);
    }

    /**
     * Puts each refused view's result back at its own index of the caller's batch, with the
     * admitted views' results filling the remaining indexes in order.
     */
    private static interleaveRefusedResults<T>(admittedResults: RunViewResult<T>[], refused: Map<number, RunViewResult>, batchSize: number): RunViewResult<T>[] {
        const merged: RunViewResult<T>[] = [];
        let next = 0;
        for (let i = 0; i < batchSize; i++) {
            const refusal = refused.get(i);
            merged.push(refusal ? refusal as RunViewResult<T> : admittedResults[next++]);
        }
        return merged;
    }

    /**
     * Keeps the `TotalRowCount` contract on every way out of the pipeline: a caller that passed
     * `SkipTotalRowCount` gets `undefined`, never a number. Cache hits, the smart-cache check and
     * the GraphQL wire each rebuild a result and each have a reason to fill in a row count, so the
     * contract is applied once here rather than at each of those sites.
     */
    private static clearSkippedTotalRowCount<T>(params: RunViewParams, result: RunViewResult<T>): void {
        if (result && params.SkipTotalRowCount === true && params.ResultType !== 'count_only') {
            result.TotalRowCount = undefined;
        }
    }

    /**
     * Runs a RunViews batch of the views the field-security predicate gate admitted, and applies
     * the `TotalRowCount` contract to whichever stage produced each result.
     */
    private async runAdmittedViews<T>(params: RunViewParams[], preResult: typeof this._preRunViewsResultType, contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        const results = await this.runAdmittedViewStages<T>(params, preResult, contextUser);
        params.forEach((param, i) => ProviderBase.clearSkippedTotalRowCount(param, results[i]));
        return results;
    }

    /**
     * The cache, database and post-processing stages of a RunViews batch, for the views the
     * field-security predicate gate admitted. `params` and every index map in `preResult`
     * describe the same admitted views.
     */
    private async runAdmittedViewStages<T>(params: RunViewParams[], preResult: typeof this._preRunViewsResultType, contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        // Check for smart cache check mode
        if (preResult.useSmartCacheCheck && preResult.smartCacheCheckParams) {
            return this.executeSmartCacheCheck<T>(params, preResult, contextUser);
        }

        // Check for cached results - if all are cached, end telemetry and return early
        if (preResult.allCached && preResult.cachedResults) {
            const entities = params.map(p => p.EntityName || p.ViewName || 'unknown').join(', ');
            const totalResults = preResult.cachedResults.reduce((sum, r) => sum + (r.Results?.length ?? 0), 0);
            LogStatusEx({ message: `  ✅ [Cache HIT] RunViews batch [${entities}] — all ${params.length} views served from cache (${totalResults} total rows), no DB queries`, verboseOnly: true });
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: true,
                allCached: true,
                batchSize: params.length,
                totalResultCount: totalResults
            });
            // allCached ⇒ every param produced a hit and was pushed in order (PreRunViews only
            // pushes a null placeholder on the path that clears allCached), so index i of
            // cachedResults corresponds to params[i].
            await this.TransformBatchRunViewResults(
                params,
                preResult.cachedResults as RunViewResult[],
                undefined,
                preResult.callerFieldsMap,
                contextUser
            );
            for (let i = 0; i < preResult.cachedResults.length; i++) {
                await this.ApplyPostRunViewHooksToCacheHit(params[i], preResult.cachedResults[i], contextUser);
            }
            return preResult.cachedResults as RunViewResult<T>[];
        }

        // Execute the internal implementation for non-cached items
        const uncachedEntities = (preResult.uncachedParams || params).map(p => p.EntityName || p.ViewName || 'unknown').join(', ');
        LogStatusEx({ message: `  🔍 [Cache MISS] RunViews batch [${uncachedEntities}] — querying database for ${(preResult.uncachedParams || params).length} view(s)`, verboseOnly: true });
        const results = await this.InternalRunViews<T>(preResult.uncachedParams || params, contextUser);

        // Merge cached and fresh results if needed
        const finalResults = preResult.cachedResults
            ? this.mergeCachedAndFreshResults(preResult, results)
            : results;

        // Post-processing for batch
        await this.PostRunViews(finalResults, params, preResult, contextUser);

        return finalResults as RunViewResult<T>[];
    }

    // ── Coalescing implementation ─────────────────────────────────────

    /**
     * Enqueues a RunViews call for coalescing. Multiple calls arriving within
     * CoalesceWindowMs are merged into a single mega-batch, executed once, and
     * each caller receives only their slice of the results.
     */
    private enqueueCoalescedRunViews<T>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        return new Promise<RunViewResult<T>[]>((resolve, reject) => {
            this._coalesceQueue.push({
                params,
                contextUser,
                resolve: resolve as (results: RunViewResult[]) => void,
                reject
            });

            if (ProviderBase.CoalesceUseMicrotask) {
                if (!this._coalesceMicrotaskScheduled && !this._coalesceTimer) {
                    this._coalesceMicrotaskScheduled = true;
                    this.scheduleMicrotaskCoalesceDrain(this._coalesceQueue.length, 0);
                }
            } else if (!this._coalesceTimer && !this._coalesceMicrotaskScheduled) {
                // Start the coalesce timer if not already running
                this._coalesceTimer = setTimeout(() => this.flushCoalesceQueue(), ProviderBase.CoalesceWindowMs);
            }
        });
    }

    /**
     * Drains the coalesce queue via `queueMicrotask`. Yields a minimum of 6 microtask hops
     * (~4µs) so sibling `StartupManager` engines finishing their initial `ResolveContextUser`
     * and `PreRunViews` awaits reach the queue, and continues yielding (bounded at 16 hops)
     * while queue length is still growing; flushes immediately once queue growth settles.
     */
    private scheduleMicrotaskCoalesceDrain(seenLength: number, hop: number): void {
        queueMicrotask(() => {
            const currentLength = this._coalesceQueue.length;
            if (currentLength === 0) {
                this._coalesceMicrotaskScheduled = false;
                return;
            }
            if (hop < 6 || (currentLength > seenLength && hop < 16)) {
                this.scheduleMicrotaskCoalesceDrain(currentLength, hop + 1);
                return;
            }
            this._coalesceMicrotaskScheduled = false;
            void this.flushCoalesceQueue();
        });
    }

    /**
     * Flushes the coalesce queue: merges all pending RunViews params into one
     * mega-batch, executes it, then splits results back to each original caller.
     * The callers do not know about each other, so a merged batch that fails is
     * re-run per caller and one caller's bad view never fails another (#6278).
     */
    private async flushCoalesceQueue(): Promise<void> {
        this._coalesceTimer = null;
        this._coalesceMicrotaskScheduled = false;

        // Grab and clear the queue atomically
        const queue = this._coalesceQueue.splice(0);
        await SettleCoalescedBatch(
            queue,
            entries => this.runMergedCoalesceBatch(entries),
            entry => this.runViewsUncoalesced(entry.params, entry.contextUser),
            'ProviderBase.flushCoalesceQueue'
        );
    }

    /**
     * Runs every queued caller's params as one deduplicated batch and returns each
     * caller's results, in queue order. Throws when the batch fails as a whole.
     */
    private async runMergedCoalesceBatch(queue: readonly CoalesceQueueEntry[]): Promise<RunViewResult[][]> {
        // Build a deduplicated unique-param list and per-caller index maps so a query
        // the same 5 engines ask for is executed once, not 5 times. Each caller's
        // params array maps to indices into the unique list, preserving order for
        // correct result routing.
        // Use the first caller's contextUser (all should be the same on client-side)
        const contextUser = queue[0].contextUser;
        const uniqueParams: RunViewParams[] = [];
        const uniqueKeys = new Map<string, number>();
        const callerIndexMaps: number[][] = [];

        // The pipeline edits params in place (platform SQL, PreRunView hooks, binary fields,
        // widened Fields). The merged batch gets copies, so when it fails each caller's own
        // re-run starts from the params that caller sent, not from a failed run's edits.
        for (const entry of queue) {
            const entryIndices: number[] = [];
            for (const param of entry.params) {
                const key = this.generateDedupKey([param], contextUser);
                if (key === null) {
                    entryIndices.push(uniqueParams.length);
                    uniqueParams.push({ ...param });
                    continue;
                }
                let idx = uniqueKeys.get(key);
                if (idx === undefined) {
                    idx = uniqueParams.length;
                    uniqueKeys.set(key, idx);
                    uniqueParams.push({ ...param });
                }
                entryIndices.push(idx);
            }
            callerIndexMaps.push(entryIndices);
        }

        const entityNames = uniqueParams.map(p => p.EntityName || p.ViewName || '?');
        // Boundaries are offsets in the callers' original (pre-dedup) request order;
        // each caller's `count` is the number of their original requests (not the
        // dedup'd count) so telemetry still reflects what each caller asked for.
        const boundaries: Array<{ start: number; count: number }> = [];
        let cursor = 0;
        for (const entry of queue) {
            boundaries.push({ start: cursor, count: entry.params.length });
            cursor += entry.params.length;
        }
        const eventId = TelemetryManager.Instance.StartEvent(
            'Coalesce',
            'ProviderBase.flushCoalesceQueue',
            {
                CallerCount: queue.length,
                TotalEntityCount: uniqueParams.length,
                Entities: entityNames,
                CallerBoundaries: boundaries
            }
        );

        try {
            // Execute the deduplicated mega-batch as a single pipeline call
            const uniqueResults = await this.runViewsUncoalesced(uniqueParams, contextUser);
            if (!uniqueResults || uniqueResults.length !== uniqueParams.length) {
                throw new Error(`merged RunViews returned ${uniqueResults?.length ?? 'no'} results for ${uniqueParams.length} views`);
            }
            // A batch that fails as a whole does not always throw: MJServer's RunViews resolver and
            // the cache-check transport answer it with every view failed. When every distinct view
            // failed we cannot tell whose view caused it, so treat it as a whole-batch failure and
            // let each caller re-run alone. A batch where only some views failed is per-view truth.
            if (uniqueResults.length > 1 && uniqueResults.every(r => !r.Success)) {
                throw new Error(`every view in the merged batch failed (${uniqueResults[0].ErrorMessage || 'no error message'})`);
            }

            // Route deduped results back to each original caller, preserving order.
            // ShallowCopyResult gives each caller an independent Results array (rows
            // are still shared refs; callers should not mutate rows in place).
            // Routing comes before EndEvent, so a batch that cannot be routed ends as a failure.
            const callerResults = callerIndexMaps.map(indices => indices.map(idx => this.shallowCopyResult(uniqueResults[idx])));
            TelemetryManager.Instance.EndEvent(eventId);
            return callerResults;
        } catch (err) {
            TelemetryManager.Instance.EndEvent(eventId, { success: false, error: String(err) });
            throw err;
        }
    }

    /**
     * Runs RunViews without coalescing (used internally after coalescing merge).
     * This goes through dedup + linger + the full pipeline.
     */
    /**
     * Performs a full-text search across all entities that have FullTextSearchEnabled=true.
     * Uses the existing RunView + UserSearchString infrastructure which routes through
     * the database-native FTS capabilities (SQL Server FREETEXT functions, PostgreSQL tsvector).
     *
     * This is the default implementation that works across all database providers. Each provider's
     * createViewUserSearchSQL() method handles the platform-specific SQL generation.
     *
     * @see /packages/MJCore/docs/FULL_TEXT_SEARCH_GUIDE.md for comprehensive documentation
     */
    public async FullTextSearch(params: FullTextSearchParams, contextUser?: UserInfo): Promise<FullTextSearchResult> {
        const startTime = Date.now();
        try {
            const maxRows = params.MaxRowsPerEntity ?? 10;

            // Use this provider's metadata directly — `this` implements IMetadataProvider, so
            // its Entities reflect the schema for the database this provider is connected to.
            // (The previous `new Metadata()` reached for the global default provider, which is
            // wrong in multi-provider client setups.)
            const ftsEntities = this.resolveFTSEntities(this, params.EntityNames);
            if (ftsEntities.length === 0) {
                return {
                    Success: true,
                    Results: [],
                    TotalCount: 0,
                    EntitiesSearched: 0,
                    ElapsedMs: Date.now() - startTime
                };
            }

            // Build RunView params for each FTS entity
            const viewParams: RunViewParams[] = ftsEntities.map(entity => ({
                EntityName: entity.Name,
                UserSearchString: params.SearchText,
                MaxRows: maxRows,
                ResultType: 'simple' as const
            }));

            // Execute all searches in parallel via RunViews
            const viewResults = await this.RunViews(viewParams, contextUser);

            // Convert results to FullTextSearchResultItems
            const allResults: FullTextSearchResultItem[] = [];
            for (let i = 0; i < viewResults.length; i++) {
                const result = viewResults[i];
                const entity = ftsEntities[i];
                if (!result.Success) continue;

                const titleField = this.findBestField(entity, ['Name', 'Title', 'Subject', 'Label']);
                const snippetField = this.findBestField(entity, ['Description', 'Summary', 'Body', 'Content', 'Text', 'Notes']);

                for (let j = 0; j < result.Results.length; j++) {
                    const record = result.Results[j] as Record<string, unknown>;
                    allResults.push({
                        EntityName: entity.Name,
                        // Compact CompositeKey segment: the bare value for a single-column key (any
                        // column name), "F1|v1||F2|v2" for a composite key — what
                        // CompositeKey.FromURLSegment(entity, RecordID) reads back.
                        RecordID: CompositeKey.FromEntityRecord(entity, record).ToCompactURLSegment(),
                        Title: String(record[titleField] ?? 'Untitled'),
                        Snippet: String(record[snippetField] ?? '').substring(0, 200),
                        Score: 1.0 / (j + 1) // Rank-based scoring for RRF compatibility
                    });
                }
            }

            // Sort by score descending
            allResults.sort((a, b) => b.Score - a.Score);

            return {
                Success: true,
                Results: allResults,
                TotalCount: allResults.length,
                EntitiesSearched: ftsEntities.length,
                ElapsedMs: Date.now() - startTime
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`FullTextSearch failed: ${msg}`);
            return {
                Success: false,
                ErrorMessage: msg,
                Results: [],
                TotalCount: 0,
                EntitiesSearched: 0,
                ElapsedMs: Date.now() - startTime
            };
        }
    }

    /**
     * Resolve which entities to search. Filters to only FTS-enabled entities.
     * If entityNames provided, intersects with the FTS-enabled set.
     */
    private resolveFTSEntities(md: IMetadataProvider, entityNames?: string[]): EntityInfo[] {
        const allEntities = md.Entities.filter(e => e.FullTextSearchEnabled);

        if (!entityNames || entityNames.length === 0) {
            return allEntities;
        }

        // Intersect requested names with FTS-enabled entities only
        const nameSet = new Set(entityNames.map(n => n.toLowerCase()));
        return allEntities.filter(e => nameSet.has(e.Name.toLowerCase()));
    }

    /**
     * Find the best display field from an entity by checking preferred field names.
     * Returns the first match or falls back to the first text field.
     */
    private findBestField(entity: EntityInfo, preferredNames: string[]): string {
        for (const name of preferredNames) {
            const field = entity.FieldByName(name);
            if (field) return field.Name;
        }
        // Fallback to first text field
        const textField = entity.Fields.find(f =>
            f.Type.toLowerCase().includes('varchar') || f.Type.toLowerCase().includes('text')
        );
        return textField?.Name ?? entity.FirstPrimaryKey.Name; // first-pk-ok: display-column fallback for FTS results, not a key construction
    }

    private async runViewsUncoalesced<T = any>(params: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> {
        const key = this.generateDedupKey(params, contextUser);
        if (key === null) {
            return this.executeRunViewsPipeline<T>(params, contextUser);
        }
        const existing = this._inflightViews.get(key);

        // ── Linger hit ──
        if (existing?.resolvedResults && existing.resolvedAt) {
            const age = Date.now() - existing.resolvedAt;
            if (age < ProviderBase.DedupLingerMs) {
                return existing.resolvedResults.map(r => this.shallowCopyResult<T>(r));
            }
            this._inflightViews.delete(key);
        }

        // ── In-flight hit ──
        if (existing && !existing.resolvedResults) {
            const results = await existing.promise;
            return results.map(r => this.shallowCopyResult<T>(r));
        }

        // ── Fresh execution ──
        const promise = this.executeRunViewsPipeline<T>(params, contextUser)
            .then(results => {
                this.stashInflightLingerResult(key, promise, results as RunViewResult[], false);
                return results as RunViewResult[];
            })
            .catch(err => {
                // Only our own entry: an invalidation may have dropped it and a newer request for the
                // same key taken the slot, which this rejection must not evict.
                const entry = this._inflightViews.get(key);
                if (entry && entry.promise === promise) {
                    this._inflightViews.delete(key);
                }
                throw err;
            });

        this.ensureInflightViewInvalidation();
        this._inflightViews.set(key, { promise, entityNames: this.collectParamEntityNames(params) });
        const results = await promise;
        return results.map(r => this.shallowCopyResult<T>(r));
    }

    /**
     * Generates a deterministic dedup key for a batch of RunViewParams.
     * Extends the local-cache fingerprint with additional fields that
     * affect result identity (Fields, ResultType, UserSearchString, ViewID,
     * ViewName, contextUser).
     *
     * Unlike the cache fingerprint — which deliberately excludes Fields and
     * ResultType because the cache stores the full-width superset and projects
     * / transforms per-read — the dedup layer shares the FINAL pipeline output:
     * results already projected to one caller's Fields and already transformed
     * per that caller's ResultType. A linger or in-flight hit hands those rows
     * to the next caller verbatim (shallow array copy only), so callers with
     * different Fields or ResultType must NOT share a dedup slot or the second
     * caller silently receives the first caller's shape.
     */
    /**
     * Single source of truth for whether a RunView call participates in the local
     * cache (both READ and WRITE). Pre/Post hooks for the singular and batch paths
     * must all use this predicate — historically each site recomputed it inline and
     * they drifted (PostRunViews wrote BypassCache results into the cache, poisoning
     * the Fields-agnostic superset slot with narrow rows).
     *
     * Ineligible:
     * - `BypassCache` — caller explicitly wants true DB state, no cache interaction
     * - `AfterKey` — keyset pages are single-use AND the fingerprint doesn't include
     *   the seek key, so caching a page would poison the entity+filter slot
     * - `ResultType 'count_only'` — returns no rows; caching its empty Results under
     *   a fingerprint that excludes ResultType would poison row queries
     * - `DataSource: 'Materialized'` — the snapshot is rebuilt OUT-OF-BAND by the scheduled refresh
     *   (direct SQL, no BaseEntity save), so the entity's normal event-driven cache invalidation never
     *   fires for it; a cached materialized result would be served indefinitely stale after a refresh.
     *   Bypass caching entirely for materialized reads. (The `ds:materialized` fingerprint segment still
     *   keeps the short-lived dedup/linger layer from cross-serving Live vs Materialized in-flight reads.)
     * - entities where server caching is disallowed
     */
    protected runViewCacheEligible(param: RunViewParams): boolean {
        // In the browser a run carrying view properties is never cached: the server works out values
        // the browser cannot see (token defaults, server-set values), so a browser slot could go stale
        // without any row changing. The server caches it, keyed on the resolved values.
        if (!this.TrustLocalCacheCompletely && ProviderBase.carriesViewProperties(param)) {
            return false;
        }
        // Finding 439: never cache or auto-cache RunViews carrying server-attached security predicates
        // (a cached slot could otherwise survive a revoked grant on a cacheable entity).
        if (GetServerSecurityPredicates(param).length > 0) {
            return false;
        }
        // Cross-entity related filters, list memberships, and rolling dates cannot reuse root-only
        // cache slots (mutating related rows / list details or crossing UTC midnight does not bump
        // the root entity's maxUpdatedAt).
        if (ProviderBase.requiresRuntimeFilterCompilationForParams(param)) {
            return false;
        }
        return !param.BypassCache &&
            param.CacheLocal !== false &&
            !param.AfterKey &&
            !IsMaterializedDataSource(param.DataSource) &&
            !this.isAlternateBaseViewCacheBypassed(param) &&
            param.ResultType !== 'count_only' &&
            (param.CacheLocal === true || this.TrustLocalCacheCompletely) &&
            this.IsServerCacheAllowedForEntity(param);
        // Deliberately not user-dependent: field security changes which slot a request uses
        // (the fls: segment), never whether it is cacheable.
    }

    /**
     * Returns true when `param.Filter` or an attached `param.ViewEntity`'s `FilterState` requires
     * runtime parameterized compilation (related hops, list memberships, or rolling dates).
     */
    protected static requiresRuntimeFilterCompilationForParams(param: RunViewParams): boolean {
        if (param.Filter && RequiresRuntimeFilterCompilation(param.Filter)) {
            return true;
        }
        return UserViewRequiresRuntimeFilterCompilation(
            param.ViewEntity as RuntimeFilterUserViewLike | null | undefined,
        );
    }

    /**
     * True when the caller explicitly requested a non-empty `Fields` projection on a plain-object
     * (`ResultType !== 'entity_object'`) read.
     */
    protected hasNarrowFieldsOverride(param: RunViewParams): boolean {
        return Boolean(param.Fields && param.Fields.length > 0 && param.ResultType !== 'entity_object');
    }

    /**
     * True when a cache-miss read should widen `Fields` to the full entity superset AND populate
     * `LocalCacheManager` with that superset.
     *
     * On the server (`TrustLocalCacheCompletely === true`), cache-allowed entities (`AllowCaching === true`)
     * widen on miss by default so the Fields-agnostic superset slot serves any future `Fields` subset
     * (`server-cache` S1 -> S2 -> S3), UNLESS the caller explicitly opts out via `CacheLocal: false` or
     * `BypassCache: true` (in which case narrow SQL `SELECT` pushdown is preserved end-to-end without
     * polluting the cache). On the client (`TrustLocalCacheCompletely === false`), only `CacheLocal: true`
     * widens and caches.
     */
    protected shouldWidenAndPopulateCache(param: RunViewParams): boolean {
        if (!this.runViewCacheEligible(param)) {
            return false;
        }
        // On the server, when the caller requested a narrow `Fields` projection without
        // explicitly asking for `CacheLocal: true`, do not widen to `SELECT *` when:
        // 1. `UserSearchString` is populated (ad-hoc search-as-you-type queries would otherwise
        //    pull every wide NVARCHAR(MAX) column and allocate per-keystroke cache slots), or
        // 2. `LocalCacheManager` is currently batching writes for this provider (`SetRunViewResult`
        //    drops cache writes while a write batch is open, so widening would be pure waste).
        if (this.TrustLocalCacheCompletely && param.CacheLocal !== true && this.hasNarrowFieldsOverride(param)) {
            if ((param.UserSearchString ?? '').trim().length > 0) {
                return false;
            }
            if (LocalCacheManager.Instance.IsInitialized && LocalCacheManager.Instance.IsBatchingEntityEvents(this)) {
                return false;
            }
        }
        return true;
    }

    /**
     * True when the request targets an `AlternateBaseView` (explicitly on `param.AlternateBaseView`
     * or pinned on `param.ViewEntity`) whose `CachePolicy` (or an ancestor's `CachePolicy` in its
     * `ParentID` chain) is `'Bypass'` (`IsBypassCache === true`), when the requested alternate
     * base view does not resolve to a usable view on the entity, or when a saved User View is
     * referenced only by `ViewID`/`ViewName` without a loaded `ViewEntity` (fail-closed: we cannot
     * synchronously inspect `DisplayState.alternateBaseView` until the view is loaded).
     */
    protected isAlternateBaseViewCacheBypassed(param: RunViewParams): boolean {
        if (IsExplicitBaseViewOverride(param)) {
            return false;
        }
        const effectiveAbv = GetEffectiveAlternateBaseViewName(param);
        if (!effectiveAbv) {
            if (!param.ViewEntity && Boolean(param.ViewID || param.ViewName)) {
                const knownEntity = this.ResolveRunViewEntitySync(param);
                if (knownEntity) {
                    return knownEntity.AlternateBaseViews.some(v => v.IsBypassCache || !v.IsUsable);
                }
                return this.Entities.some(e => e.AlternateBaseViews.some(v => v.IsBypassCache || !v.IsUsable));
            }
            return false;
        }
        const entity = this.ResolveRunViewEntitySync(param);
        if (!entity) {
            return true; // Fail closed when entity cannot be resolved synchronously
        }
        const abv = entity.GetAlternateBaseView(effectiveAbv);
        if (!abv || !abv.IsUsable) {
            return true;
        }
        return abv.IsBypassCache;
    }

    /** True when a run carries view properties (even an empty map): the browser sends it to the server as it is. */
    private static carriesViewProperties(param: RunViewParams): boolean {
        return param.Properties !== undefined || param.ServerProperties !== undefined;
    }

    /** True when the entity is a CodeGen materialized-query wrapper (materialized_vw*) whose snapshot is
     * refreshed out-of-band — the same one IsServerCacheAllowedForEntity excludes from the server cache. */
    protected isMaterializedWrapperEntity(param: RunViewParams): boolean {
        if (!param.EntityName) {
            return false;
        }
        const entity = this.EntityByName(param.EntityName);
        return !!(entity?.VirtualEntity && entity.BaseView && entity.BaseView.toLowerCase().startsWith('materialized_vw'));
    }

    /**
     * Write-side eligibility for the smart-cache-check (stamped) path. On the trusting SERVER this is
     * exactly runViewCacheEligible — the server cache is kept fresh by BaseEntity events, so a
     * server-cache-disallowed entity must never be slotted. On a CLIENT the slot is instead written with
     * a maxUpdatedAt stamp and DB-revalidated per request, so the server Trust/event gate does NOT apply:
     * a server-cache-disallowed entity (Trust=0 'MJ: Audit Logs', Record Changes, other caching-disabled)
     * is still safely client-cacheable when stamped — folding runViewCacheEligible's server gate onto this
     * path regressed that (integration check client-cache.C12). Materialized reads stay excluded on both
     * (the out-of-band snapshot swap the stamp can't observe).
     */
    protected runViewCacheEligibleForWrite(param: RunViewParams): boolean {
        if (this.TrustLocalCacheCompletely) {
            return this.runViewCacheEligible(param);
        }
        return !param.BypassCache &&
            !param.AfterKey &&
            !IsMaterializedDataSource(param.DataSource) &&
            !this.isAlternateBaseViewCacheBypassed(param) &&
            param.ResultType !== 'count_only' &&
            param.CacheLocal === true &&
            !this.isMaterializedWrapperEntity(param);
    }

    /**
     * SECURITY — decide whether the shared cache must be BYPASSED for a RunView that targets
     * a saved VIEW rather than a named entity (no `EntityName`), under a context user.
     *
     * The cache-hit path returns BEFORE the DB provider's read-permission gate
     * (`CheckUserReadPermissions`). The primary gate keys off the entity resolved from
     * `params.EntityName`, so a ViewID-/ViewName-only request (the Explorer-standard shape for a
     * saved view) yields no entity there and the gate is disarmed — a read-denied user could be
     * served rows a permitted user warmed for the same ViewID. The `vw:` fingerprint segment makes
     * the two users' requests collide on exactly one slot, so the leak is clean.
     *
     * Returns true when the cache must be skipped for this call (fail-closed):
     *  - `ViewEntity` supplied and its entity resolves → apply the normal `CanRead` gate on it
     *    (allow caching for a permitted user; deny for a read-denied one).
     *  - `ViewEntity` absent/unresolvable but `ViewID`/`ViewName` present → fail closed: the view's
     *    real entity (hence the user's permission) is only known after the async `MJ: User Views`
     *    lookup that the cache-hit path deliberately skips, so we cannot safely consult the cache.
     * Returns false when there is no context user, when `EntityName` is set (the normal gate owns
     * that path), or when no view identifier is present at all (nothing to gate).
     */
    protected cacheDeniedForViewOnlyRequest(params: RunViewParams, contextUser?: UserInfo): boolean {
        if (!contextUser || params.EntityName) {
            return false; // EntityName path is handled by the entity-resolved read-permission gate
        }
        if (params.ViewEntity) {
            const entityID = params.ViewEntity.Get('EntityID');
            const viewEntity = entityID ? this.EntityByID(entityID) : undefined;
            if (viewEntity) {
                return !(viewEntity.GetUserPermisions(contextUser)?.CanRead ?? false);
            }
            // ViewEntity present but its entity can't be resolved — fall through to fail-closed.
        }
        return !!(params.ViewID || params.ViewName || params.ViewEntity);
    }

    /**
     * Returns the caller's requested fields (lowercased) unioned with the entity's
     * primary key field names. Platform contract: when `Fields` is explicitly
     * specified, results ALWAYS include the primary key(s) — the direct SQL path has
     * always done this, differential smart-cache merges require it, and entity
     * linking in UIs depends on it. Applying the same union at every projection site
     * keeps result shapes identical across cached, non-cached, and smart-cache paths.
     */
    protected static UnionFieldsWithPrimaryKeys(fields: string[], entity: EntityInfo): string[] {
        const result = [...fields];
        const present = new Set(fields);
        // Defensive ?? [] — virtual entities can be PK-less, and test doubles may not model PrimaryKeys
        for (const pk of entity.PrimaryKeys ?? []) {
            const name = pk.Name.trim().toLowerCase();
            if (!present.has(name)) {
                present.add(name);
                result.push(name);
            }
        }
        return result;
    }

    private static readonly UUID_VALUE_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    private static normalizeDedupScalarString(value: string): string {
        const trimmed = value.trim();
        return ProviderBase.UUID_VALUE_REGEX.test(trimmed) ? NormalizeUUID(trimmed) : trimmed;
    }

    private generateDedupKey(params: RunViewParams[], contextUser?: UserInfo): string | null {
        const effectiveUser = contextUser ?? this.CurrentUser;
        const contextScope = this.ComputeRunViewDedupContextScope(effectiveUser);
        if (contextScope === null) {
            return null;
        }
        const userIdSegment = contextUser?.ID ? NormalizeUUID(contextUser.ID) : '';
        const parts = params.map(p => {
            const base = LocalCacheManager.Instance.GenerateRunViewFingerprint(p, this.InstanceConnectionString);
            const extras = [
                ProviderBase.normalizeFieldsKey(p.Fields),
                p.ResultType ?? 'simple',
                p.UserSearchString ?? '',
                p.ViewID ?? '',
                p.ViewName ?? '',
                IsExplicitBaseViewOverride(p) ? 'abv_override:base' : '',
                p.TimeZone ?? '',
                ...(p.ReadOnlyColumnarResult ? ['readonly-columnar'] : []),
                userIdSegment
            ].join('|');
            return `${base}|${extras}`;
        });
        const baseScope = this.RunViewDedupScope;
        const combinedScope = contextScope
            ? (baseScope ? `${baseScope}|${contextScope}` : contextScope)
            : baseScope;
        return `${parts.join('||')}|||${combinedScope}`;
    }

    /**
     * Per-call security and tenant scope appended to the RunView dedup key alongside
     * {@link RunViewDedupScope}. Because request deduplication and the linger window run
     * before `PreRunView` hooks (which inject tenant filters from `contextUser.TenantContext`)
     * and before RLS evaluation, two callers sharing the same `contextUser.ID` under different
     * tenant, magic-link, widget-guest, or API-key scopes must never share an in-flight or
     * lingering dedup slot.
     *
     * Returns `''` when the user carries no per-request isolation context, keeping unscoped
     * dedup keys unchanged. Returns `null` to bypass deduplication for the call when an
     * unknown / non-primitive `TenantContext` field shape (e.g. a nested object or array of
     * objects) is present so isolation is never silently weakened. Subclasses may override
     * this (calling `super`) to fold in additional per-call scope such as async-local tenant state.
     */
    protected ComputeRunViewDedupContextScope(contextUser?: UserInfo): string | null {
        const segments: string[] = [];

        const activeAgent = AgentExecutionContext.Instance.GetCurrent();
        if (activeAgent?.AgentID) {
            segments.push(`agent:${ProviderBase.normalizeDedupScalarString(activeAgent.AgentID)}`);
        }

        if (!contextUser) return segments.join('|');

        if (contextUser.TenantContext) {
            const scalarEntries: string[] = [];
            for (const [key, value] of Object.entries(contextUser.TenantContext)) {
                if (value === undefined || value === null) {
                    continue;
                }
                if (typeof value === 'string') {
                    // Only lower-case genuine UUIDs; non-UUID tenant IDs can be case-sensitive (e.g. PostgreSQL)
                    scalarEntries.push(`${key}=${ProviderBase.normalizeDedupScalarString(value)}`);
                } else if (typeof value === 'number' || typeof value === 'boolean') {
                    scalarEntries.push(`${key}=${String(value)}`);
                } else if (Array.isArray(value) && value.every(v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
                    const serialized = value
                        .map(v => (typeof v === 'string' ? ProviderBase.normalizeDedupScalarString(v) : String(v)))
                        .sort()
                        .join(',');
                    scalarEntries.push(`${key}=[${serialized}]`);
                } else {
                    // Fail closed: nested objects or arrays of objects cannot be safely folded
                    // into a flat scalar key, so bypass dedup for this call.
                    return null;
                }
            }
            scalarEntries.sort();
            segments.push(`tc:${scalarEntries.join(',')}`);
        }

        if (contextUser.MagicLinkScope) {
            const rt = (contextUser.MagicLinkScope.ResourceType ?? '').trim().toLowerCase();
            const rid = contextUser.MagicLinkScope.ResourceID ? NormalizeUUID(contextUser.MagicLinkScope.ResourceID) : '';
            segments.push(`ml:${rt}:${rid}`);
        }

        if (contextUser.APIKeyActingContext) {
            const ak = contextUser.APIKeyActingContext;
            const orgId = ak.ActingOrganizationID ? NormalizeUUID(ak.ActingOrganizationID) : '';
            const personId = ak.ActingPersonID ? NormalizeUUID(ak.ActingPersonID) : '';
            const scopeId = (ak.ActingScopeID ?? '').trim().toLowerCase();
            const companies = (ak.ActingCompanyIDs ?? []).map(id => NormalizeUUID(id)).sort().join(',');
            segments.push(`ak:${orgId}:${personId}:${scopeId}:${companies}`);
        }

        if (contextUser.SupportAccessScope) {
            const sas = contextUser.SupportAccessScope;
            const supportUid = sas.UserID ? NormalizeUUID(sas.UserID) : '';
            const supportCid = sas.ConversationID ? NormalizeUUID(sas.ConversationID) : '';
            segments.push(`sas:${supportUid}:${supportCid}`);
        }

        if (contextUser.APIKeyRowFilters && contextUser.APIKeyRowFilters.length > 0) {
            const filters = contextUser.APIKeyRowFilters
                .map(f => `${NormalizeUUID(f.EntityID)}:${f.PermissionType}:${NormalizeUUID(f.FilterID)}`)
                .sort()
                .join(',');
            segments.push(`akf:${filters}`);
        }

        if (contextUser.WidgetGuestContext) {
            const widgetId = contextUser.WidgetGuestContext.WidgetID
                ? NormalizeUUID(contextUser.WidgetGuestContext.WidgetID)
                : '';
            segments.push(`wg:${widgetId}`);
        }

        if (contextUser.AnonymousVisitorID) {
            segments.push(`av:${contextUser.AnonymousVisitorID.trim().toLowerCase()}`);
        }

        if (contextUser.IsMagicLinkAnonymous) {
            const roles = (contextUser.UserRoles ?? [])
                .map(r => (r.RoleID ? NormalizeUUID(r.RoleID) : ''))
                .filter(Boolean)
                .sort()
                .join(',');
            segments.push(`mla:1:${roles}`);
        }

        if (contextUser.ImpersonationContext) {
            const imp = contextUser.ImpersonationContext;
            const actorKey = imp.ActorUserID ? NormalizeUUID(imp.ActorUserID) : 'legacy';
            const scopeMode = imp.ScopeMode ?? 'target';
            segments.push(`imp:${actorKey}:${scopeMode}`);
        }

        return segments.join('|');
    }

    /**
     * What, besides the request itself and the user, decides whether two identical RunViews may
     * share one execution (in flight or lingering). Empty by default. A provider whose callers can
     * see different data for the same query — a database provider whose open transaction belongs
     * to one async scope only (#4786) — returns a value that differs between those callers, so a
     * transaction member never awaits an outsider's pool read (missing its own writes, or on
     * SQL Server waiting on its own row lock) and an outsider never receives uncommitted rows.
     * Read synchronously while the dedup key is built, in the caller's async context.
     */
    protected get RunViewDedupScope(): string {
        return '';
    }

    /**
     * Normalizes a Fields list into a stable key segment: trimmed, lowercased,
     * sorted, comma-joined — `'*'` when the caller wants all fields. Matches the
     * matching semantics of `ProjectRowsToFields` (trim + lowercase) so that
     * semantically identical requests collapse to the same key. Used by both the
     * request-dedup key and the client-side cache fingerprint.
     */
    private static normalizeFieldsKey(fields: string[] | undefined): string {
        return fields && fields.length > 0
            ? fields.map(f => f.trim().toLowerCase()).sort().join(',')
            : '*';
    }

    /**
     * Client-side cache fingerprint: the shared RunView fingerprint plus a
     * normalized Fields suffix (`|f:<fields>` or `|f:*`).
     *
     * Why the client fingerprint includes Fields when the server's deliberately
     * does NOT: the server cache widens every cacheable query to ALL entity
     * fields before the DB hit, stores one full-width superset per entity+filter,
     * and projects per-read — so a single Fields-agnostic slot can serve any
     * field subset. The client smart-cache flow does NOT widen (narrow wire
     * payloads are the point of `Fields` client-side) and does NOT project on
     * read: rows are stored exactly as the server returned them. Under a
     * Fields-agnostic fingerprint, a narrow entry would pass the staleness check
     * for a DIFFERENT field subset of the same entity+filter — `maxUpdatedAt`
     * and `rowCount` are column-independent — and silently serve rows missing
     * the newly requested columns. Per-Fields slots make client entries
     * exact-match only: each field subset stores, validates, and serves its own
     * shape. (Subset-serving from wider entries was considered and deliberately
     * rejected: it requires candidate enumeration, per-entry field metadata, and
     * careful staleness attribution for marginal hit-rate gains.)
     */
    private clientCacheFingerprint(param: RunViewParams): string {
        // Memoized per params object: RunViews shallow-clones params once at entry and
        // the SAME object references flow through prepare → execute → process, where this
        // fingerprint was previously recomputed up to 3× per param (string building +
        // Fields normalization each time). Safe because params are not mutated after the
        // first computation (entity_object Fields widening happens in
        // prepareSmartCacheCheckParams BEFORE the first fingerprint call).
        const memoized = this._clientFingerprintMemo.get(param);
        if (memoized) {
            return memoized;
        }
        // The signed-in user's row filter (rls:) and field-security key (fls:, see
        // ComputeRunViewFLSFingerprintKey) are part of client slot identity, as they are on the server.
        // The browser cache outlives a session — one IndexedDB store per server URL — and the
        // currency check compares only maxUpdatedAt and rowCount, which cannot tell one user's
        // rows from another's, nor notice a column. Without these segments, a different user on
        // the same browser could be served the previous user's rows, and a user whose field
        // access is tightened would keep seeing a column just taken away. Both are empty for an
        // unrestricted user, whose fingerprints are unchanged.
        const base = LocalCacheManager.Instance.GenerateRunViewFingerprint(
            param, this.InstanceConnectionString, this.ComputeRunViewRLSWhereClause(param), undefined, this.ComputeRunViewFLSFingerprintKey(param)
        );
        // Normalize a FULL-COVERAGE field list to '*' — in the FINGERPRINT only (B44).
        //
        // entity_object params get widened to an explicit list of every entity field
        // (prepareSmartCacheCheckParams), which is semantically identical to "no Fields" — but
        // it keyed the slot as f:<every field>, so the maintenance classifier read the client's
        // most common slot shape (the BaseEngine default) as a NARROW projection and stopped
        // maintaining it in place. Purely a hit-rate loss, but a pervasive one.
        //
        // This touches ONLY how the slot is keyed. param.Fields is left untouched, so what the
        // provider FETCHES is unchanged — an earlier attempt cleared param.Fields instead and was
        // reverted precisely because fetch behavior could not be verified.
        const fieldsKey = (param.ResultType === 'entity_object' || this.isFullCoverageFieldList(param))
            ? '*'
            : ProviderBase.normalizeFieldsKey(param.Fields);
        const fingerprint = `${base}|f:${fieldsKey}`;
        this._clientFingerprintMemo.set(param, fingerprint);
        return fingerprint;
    }
    private _clientFingerprintMemo = new WeakMap<RunViewParams, string>();

    /**
     * True when `param.Fields` names EVERY fetchable field of the entity — i.e. an explicit list
     * that is semantically "full width" (accounting for binary fields excluded when
     * `IncludeBinaryFields !== true`). Case-insensitive; order-independent. Returns false on any
     * uncertainty (unknown entity, missing fields) so the fingerprint falls back to the explicit
     * list — the safe direction, since misclassifying narrow-as-full would cross-serve shapes.
     */
    private isFullCoverageFieldList(param: RunViewParams): boolean {
        if (!param.Fields || param.Fields.length === 0) {
            return false;   // no Fields at all already normalizes to '*' downstream
        }
        const entity = param.EntityName ? this.EntityByName(param.EntityName) : undefined;
        if (!entity || entity.Fields.length === 0) {
            return false;
        }
        const includeBinary = param.IncludeBinaryFields === true;
        const expectedFields = includeBinary || !entity.HasBinaryFields
            ? entity.Fields
            : entity.Fields.filter(f => !f.IsBinaryFieldType);
        if (param.Fields.length < expectedFields.length) {
            return false;   // cheap reject: cannot cover every field with fewer names
        }
        const requested = new Set(param.Fields.map(f => f.trim().toLowerCase()));
        return expectedFields.every(f => requested.has(f.Name.trim().toLowerCase()));
    }

    /**
     * Ranked search over **one** entity's records. See {@link IMetadataProvider.SearchEntity}
     * for the contract and how this differs from {@link EntityByName} /
     * {@link FullTextSearch}.
     *
     * Implementation overview (concrete on `ProviderBase`, used as-is by every
     * server-side provider; `GraphQLDataProvider` overrides to proxy via GQL):
     *   1. Resolve the EntityDocument (by `params.options.entityDocumentId`
     *      override or by looking up the active Search-category doc for the entity).
     *   2. In parallel: run the lexical pass (RunView with LIKE filters on the
     *      name field + any `IncludeInUserSearchAPI` fields) and the semantic
     *      pass (`searchEntitiesSemanticPass`, the protected template method
     *      each concrete server provider implements).
     *   3. Fuse via canonical `ComputeRRF()` with optional per-list weights.
     *   4. Permission-filter via a second RunView constrained to the matched
     *      record IDs — that pipeline already enforces row-level read perms
     *      on this entity, so any rows the user can't read drop out.
     *   5. Slice to topK, apply minScore cutoff, return.
     */
    public async SearchEntity(params: SearchEntityParams): Promise<EntitySearchResult[]> {
        const { entityName, searchText } = params;
        const options: SearchEntitiesOptions = params.options ?? {};

        const entity = this.EntityByName(entityName);
        if (!entity) {
            LogError(`SearchEntity: unknown entity "${entityName}"`);
            return [];
        }
        if (!searchText || !searchText.trim()) {
            return [];
        }

        const mode = options.mode ?? 'hybrid';
        const topK = options.topK ?? 10;
        const minScore = options.minScore ?? 0;
        const overFetch = topK * 2;
        const contextUser = options.contextUser;

        // Resolve EntityDocument when semantic ranking is in play
        let entityDocumentId: string | null = null;
        let embeddingAIModelId: string | null = null;
        if (mode === 'semantic' || mode === 'hybrid') {
            const resolved = await this.resolveSearchEntityDocument(
                entity.ID,
                options.entityDocumentId,
                contextUser
            );
            if (resolved) {
                entityDocumentId = resolved.id;
                embeddingAIModelId = resolved.aiModelId;
            }
            if (!entityDocumentId && mode === 'semantic') {
                LogError(`SearchEntity: no active 'Search' EntityDocument for entity "${entityName}"; cannot run semantic-only mode`);
                return [];
            }
        }

        // Dispatch lexical and semantic in parallel. Wrapping the lexical pass
        // in Promise.resolve adds no real cost today and keeps the shape ready
        // if the lexical implementation ever goes async (FTS, external index).
        const [lexicalRanked, semanticRanked] = await Promise.all([
            mode === 'semantic'
                ? Promise.resolve<ScoredCandidate[]>([])
                : this.searchEntitiesLexicalPass(entity, searchText, overFetch, contextUser),
            mode === 'lexical' || !entityDocumentId
                ? Promise.resolve<ScoredCandidate[]>([])
                : this.searchEntitiesSemanticPass(
                    entityDocumentId,
                    searchText,
                    overFetch,
                    embeddingAIModelId,
                    contextUser
                ),
        ]);

        // Blend
        const blended = this.searchEntitiesBlend(mode, lexicalRanked, semanticRanked, options);

        // Build component-score lookup for the result-shape step
        const lexicalScoreById = new Map<string, number>();
        for (const c of lexicalRanked) lexicalScoreById.set(c.ID, c.Score);
        const semanticScoreById = new Map<string, number>();
        const semanticDocByRecord = new Map<string, string>();
        for (const c of semanticRanked) {
            semanticScoreById.set(c.ID, c.Score);
            const erdId = (c.Metadata?.['entityRecordDocumentId'] as string | undefined);
            if (erdId) semanticDocByRecord.set(c.ID, erdId);
        }

        // Permission-filter post hoc via RunView constrained to the matched
        // record IDs — the existing pipeline already enforces row-level read
        // permissions on this entity, so unauthorized rows simply drop out.
        const ids = blended.map(c => c.ID);
        const allowedIds = ids.length > 0
            ? await this.searchEntitiesFilterByPermission(entity, ids, contextUser)
            : new Set<string>();

        const results: EntitySearchResult[] = [];
        for (const cand of blended) {
            if (!allowedIds.has(cand.ID)) continue;
            if (cand.Score < minScore) continue;
            const lex = lexicalScoreById.get(cand.ID);
            const sem = semanticScoreById.get(cand.ID);
            const matchType: EntitySearchResult['matchType'] = (lex != null && sem != null)
                ? 'hybrid'
                : (lex != null ? 'lexical' : 'semantic');
            results.push({
                entityRecordDocumentId: semanticDocByRecord.get(cand.ID) ?? null,
                recordId: cand.ID,
                score: cand.Score,
                matchType,
                components: { lexical: lex, semantic: sem },
            });
            if (results.length >= topK) break;
        }

        return results;
    }

    /**
     * Batch form of {@link SearchEntity}. Fans the input list out to N
     * independent `SearchEntity` calls via `Promise.all`; result arrays come
     * back aligned by input order (`result[i]` holds the matches for `params[i]`).
     *
     * On the server side, the per-entity passes are independent — running them
     * concurrently is a real wall-clock win when the caller wants results from
     * multiple entities. On the client side, `GraphQLDataProvider` overrides
     * this method to pack the whole batch into a single GraphQL round-trip
     * instead of issuing N parallel HTTP requests.
     *
     * See {@link IMetadataProvider.SearchEntities} for the contract.
     */
    public async SearchEntities(params: SearchEntityParams[]): Promise<EntitySearchResult[][]> {
        if (!params || params.length === 0) return [];
        return Promise.all(params.map(p => this.SearchEntity(p)));
    }

    /**
     * Look up the EntityDocument that backs entity search for `entityID`.
     * Caller supplies an explicit ID override; otherwise we filter for an
     * Active EntityDocument joined to the 'Search' type via the denormalized
     * `Type` column on `vwEntityDocuments` (avoids a SQL subquery and keeps
     * this metadata-layer code provider-agnostic). An entity can have more than one;
     * {@link PickPreferredEntityDocument} decides, not the order the database returns rows in.
     *
     * Returns just the EntityDocument PK and its AIModelID; concrete semantic-pass
     * implementations look up the model from `AIEngine` to recover the driver
     * class and API name (the view does not project them). Threading AIModelID
     * through ensures the query embedding is generated with the *same* model
     * used to build the index — anything else produces garbage cosine scores.
     */
    private async resolveSearchEntityDocument(
        entityID: string,
        explicitId: string | undefined,
        contextUser: UserInfo | undefined
    ): Promise<{ id: string; aiModelId: string | null } | null> {
        const filter = explicitId
            ? `ID='${explicitId.replace(/'/g, "''")}'`
            : `EntityID='${entityID.replace(/'/g, "''")}' AND Status='Active' AND Type='Search'`;
        const r = await this.RunView<EntityDocumentCandidate & { AIModelID: string | null }>({
            EntityName: 'MJ: Entity Documents',
            ExtraFilter: filter,
            Fields: ['ID', 'AIModelID', 'VectorIndexID', '__mj_CreatedAt'],
            ResultType: 'simple',
            SkipTotalRowCount: true,
        }, contextUser);

        if (!r.Success) {
            LogError(`SearchEntity: could not load the Entity Document for entity ${entityID}: ${r.ErrorMessage}`);
            return null;
        }
        const row = PickPreferredEntityDocument(r.Results ?? []);
        if (!row) return null;
        return {
            id: row.ID,
            aiModelId: row.AIModelID ?? null,
        };
    }

    /**
     * Substring/prefix LIKE search against the entity's name field and any
     * string-typed fields flagged `IncludeInUserSearchAPI`. Returns lexical
     * scores in [0,1] blended by best match per row.
     *
     * **Wildcard handling.** SQL Server's `LIKE` treats `%`, `_`, and `[`
     * specially; a user searching for `50%_off` would otherwise match far more
     * than intended. We escape those three characters and declare an explicit
     * `ESCAPE '\\'` so user-supplied text is matched literally.
     *
     * **Field filtering.** Only string-typed fields are searched. Bit/numeric/
     * date fields can be flagged `IncludeInUserSearchAPI` via metadata edit;
     * applying `LIKE` to those would error or implicit-convert in subtle ways.
     */
    private async searchEntitiesLexicalPass(
        entity: EntityInfo,
        searchText: string,
        overFetch: number,
        contextUser: UserInfo | undefined
    ): Promise<ScoredCandidate[]> {
        const trimmed = searchText.trim();
        if (!trimmed) return [];

        // Escape quotes for SQL string literal, then escape LIKE wildcards
        // (%, _, [) with the explicit ESCAPE character we declare below.
        const sanitized = trimmed
            .replace(/'/g, "''")
            .replace(/\\/g, '\\\\')
            .replace(/%/g, '\\%')
            .replace(/_/g, '\\_')
            .replace(/\[/g, '\\[');

        const searchableFields = entity.Fields
            .filter(f => (f.IncludeInUserSearchAPI || f.IsNameField) && f.TSType === EntityFieldTSType.String);
        if (searchableFields.length === 0) return [];

        const likeClauses = searchableFields
            .map(f => `${f.Name} LIKE '%${sanitized}%' ESCAPE '\\'`)
            .join(' OR ');

        const r = await this.RunView<Record<string, unknown>>({
            EntityName: entity.Name,
            ExtraFilter: likeClauses,
            ResultType: 'simple',
            MaxRows: overFetch,
        }, contextUser);

        if (!r.Success) return [];

        const lower = trimmed.toLowerCase();
        const nameField = entity.NameField?.Name ?? entity.Fields.find(f => f.IsNameField)?.Name ?? null;
        const out: ScoredCandidate[] = [];
        for (const row of (r.Results ?? [])) {
            // The entity is arbitrary: read the key off its primary-key metadata, not a hardcoded
            // `ID` column. Compact segment so single-column keys stay the raw value.
            const id = CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment();
            if (!id) continue;
            const nameVal = nameField ? String(row[nameField] ?? '').toLowerCase() : '';
            let score = 0.5; // any match (in some searchable field)
            if (nameVal) {
                if (nameVal === lower) score = 1.0;
                else if (nameVal.startsWith(lower)) score = 0.85;
                else if (nameVal.includes(lower)) score = 0.7;
            }
            out.push({ ID: id, Score: score });
        }
        // ComputeRRF reads order, not magnitude — sort by score so rank 1 = best lexical match
        out.sort((a, b) => b.Score - a.Score);
        return out;
    }

    /**
     * Run the semantic ranking pass for {@link SearchEntity}. Each concrete
     * `ProviderBase` subclass supplies its own implementation: server-side
     * providers (`GenericDatabaseProvider`) embed the query text and query
     * an in-process vector pool directly; client-side providers
     * (`GraphQLDataProvider`) override `SearchEntity` / `SearchEntities`
     * outright to proxy via GraphQL and never reach this method.
     *
     * @returns Ranked array of `ScoredCandidate` whose `ID` is the parent
     *          entity's record ID and `Metadata.entityRecordDocumentId`
     *          carries the EntityRecordDocument PK.
     */
    protected abstract searchEntitiesSemanticPass(
        entityDocumentId: string,
        searchText: string,
        overFetch: number,
        embeddingAIModelId: string | null,
        contextUser: UserInfo | undefined
    ): Promise<ScoredCandidate[]>;

    /** Blend lexical + semantic via canonical weighted ComputeRRF. */
    private searchEntitiesBlend(
        mode: NonNullable<SearchEntitiesOptions['mode']>,
        lexicalRanked: ScoredCandidate[],
        semanticRanked: ScoredCandidate[],
        options: SearchEntitiesOptions
    ): ScoredCandidate[] {
        if (mode === 'lexical') return lexicalRanked;
        if (mode === 'semantic') return semanticRanked;
        const weights = [
            options.weights?.lexical ?? 1.0,
            options.weights?.semantic ?? 1.0,
        ];
        return ComputeRRF([lexicalRanked, semanticRanked], options.rrfK ?? 60, weights);
    }

    /**
     * Run a permission-aware RunView restricted to the matched IDs. Whatever
     * comes back is what the user is allowed to see. Used as a post-filter
     * over the fused result set.
     */
    private async searchEntitiesFilterByPermission(
        entity: EntityInfo,
        ids: string[],
        contextUser: UserInfo | undefined
    ): Promise<Set<string>> {
        if (ids.length === 0) return new Set();
        // `ids` are compact CompositeKey segments (see searchEntitiesLexicalPass): a single-column
        // key — whatever the column is called — uses one IN(); a composite key needs one
        // (F1=.. AND F2=..) term per record. Hardcoding `ID` here returned nothing for every entity
        // whose key isn't named ID, so SearchEntity silently produced zero results for them.
        const filter = entity.PrimaryKeys.length === 1
            ? `${entity.FirstPrimaryKey.Name} IN (${ids.map(id => `'${EscapeSQLString(id)}'`).join(',')})` // first-pk-ok: guarded by PrimaryKeys.length === 1
            : ids.map(id => `(${CompositeKey.FromURLSegment(entity, id).ToWhereClause()})`).join(' OR ');
        const r = await this.RunView<Record<string, unknown>>({
            EntityName: entity.Name,
            ExtraFilter: filter,
            Fields: entity.PrimaryKeys.map(pk => pk.Name),
            ResultType: 'simple',
            MaxRows: ids.length,
            SkipTotalRowCount: true,
        }, contextUser);
        if (!r.Success) return new Set();
        return new Set((r.Results ?? []).map(row => CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment()));
    }

    /**
     * Returns true if any param in the batch has SaveViewResults set,
     * which means the call has a side effect (creating UserViewRun records)
     * and must not be deduplicated.
     */
    private shouldBypassDedup(params: RunViewParams[]): boolean {
        // BypassCache:true MUST bypass the dedup-linger cache as well —
        // otherwise the "skip the cache to see DB truth" contract leaks: a
        // recent identical RunView (within DedupLingerMs) would return its
        // cached result even when the caller explicitly asked for a fresh
        // read. Permission resolvers and other security-critical paths rely
        // on BypassCache being a hard cache bypass; without this, freshly
        // revoked grants stay visible through the linger window.
        // SaveViewResults bypasses for the original reason: it creates DB
        // records and must not be deduplicated.
        // CacheLocal:false is the server-side opt-out from the RunView cache (read AND write). A
        // linger hit would hand back rows that were themselves served from that cache, so the
        // opt-out has to cover the dedup window as well.
        return params.some(p => p.SaveViewResults === true || p.BypassCache === true || p.CacheLocal === false);
    }

    /**
     * Returns a shallow copy of a RunViewResult: the Results array is a
     * new array instance (protecting against push/sort/splice by other
     * callers) but the individual row objects inside are shared references.
     */
    private shallowCopyResult<T>(result: RunViewResult, readOnlyColumnar = false): RunViewResult<T> {
        return {
            ...result,
            // The read-only encoder can keep a proven frozen batch by reference.
            Results: readOnlyColumnar && LocalCacheManager.IsFullyFrozenResultArray(result.Results)
                ? result.Results
                : [...result.Results]
        } as RunViewResult<T>;
    }

    /**
     * Runs a query based on the provided parameters.
     * This method orchestrates the full execution flow: pre-processing, cache check,
     * internal execution, post-processing, and cache storage.
     * @param params - The query parameters
     * @param contextUser - Optional user context for permissions (required server-side)
     * @returns The query results
     */
    /**
     * Whether a saved query is bound to an external data source. The base returns false;
     * providers that support external data sources override this (consulting query metadata)
     * so the outer RunQuery CacheLocal layer can defer to InternalRunQuery's own external
     * TTL caching. Synchronous + non-throwing: resolves from cached metadata only.
     */
    protected IsExternalQuery(_params: RunQueryParams): boolean {
        return false;
    }

    /**
     * The RunQuery cache-serve seam (B45/B46) — resolves a RunQuery request against this
     * provider's query metadata and answers, in ONE computation performed BEFORE fingerprinting:
     *
     *  - `categoryPath`: the RESOLVED query's canonical full category path. This becomes a
     *    distinguishing fingerprint segment (B46) so two same-named queries in different
     *    categories can never collide onto one cache slot. When the request is unresolvable the
     *    caller falls back to the CALLER-STATED `params.CategoryPath` (still distinguishing,
     *    just not canonicalized).
     *  - `resolvable`: whether metadata could resolve the request at all. Runtime-created
     *    queries are typically NOT resolvable from the base metadata cache (it does not refresh
     *    in-process) — the gate then applies the warmer tie-break instead.
     *  - `authorized`: whether `user` may run the resolved query. Meaningful only when
     *    `resolvable` is true.
     *
     * The BASE implementation resolves from the metadata `Queries` cache and enforces the
     * ROLES-ONLY `QueryInfo.UserCanRun` — the strongest check available at this layer. That cache
     * is loaded only when the provider is configured with `LoadQueryMetadata`; otherwise every
     * request is unresolvable here, so a provider that executes or caches saved queries overrides
     * this to resolve from `QueryEngine`.
     * Providers with richer query metadata MUST override this to enforce the SAME authorization
     * their miss path enforces (`GenericDatabaseProvider` overrides with
     * `MJQueryEntityExtended.UserCanRun`, which adds entity CanRead + recursive composition
     * checks — the exact check `ValidateQueryForExecution` applies on a cache miss). The
     * invariant this seam exists to hold: **a cache HIT must never be easier to read than a
     * cache MISS** (B45 was precisely that asymmetry — the TTL gate checked roles only while
     * the miss path also checked entity read permissions).
     */
    protected ResolveQueryCacheAuthorization(params: RunQueryParams, user?: UserInfo): QueryCacheAuthorization {
        if (!this.LoadsQueryMetadata) {
            return { resolvable: false, authorized: false };
        }
        const requestedPath = params.CategoryPath?.trim().toLowerCase();
        const qInfo = this.Queries.find(q =>
            (params.QueryID && UUIDsEqual(q.ID, params.QueryID))
            || (!params.QueryID && params.QueryName
                && q.Name?.trim().toLowerCase() === params.QueryName.trim().toLowerCase()
                // When the caller states a category, honor it as a disambiguator — same-named
                // queries in other categories must not resolve (mirrors resolveQuery()).
                && (!requestedPath || q.CategoryPath?.trim().toLowerCase() === requestedPath))
        );
        if (!qInfo) {
            return { resolvable: false, authorized: false };
        }
        return {
            resolvable: true,
            // No user (client-side / trusted single-user context) ⇒ nothing to authorize against;
            // the gate only consults `authorized` when a contextUser is present.
            authorized: !user || qInfo.UserCanRun(user),
            categoryPath: qInfo.CategoryPath,
            queryName: qInfo.Name,
            contextTokens: FindQueryContextTokens(
                qInfo.ID,
                id => [this.Queries.find(q => UUIDsEqual(q.ID, id))?.SQL, ...this.QuerySQLs.filter(s => UUIDsEqual(s.QueryID, id)).map(s => s.SQL)],
                id => this.QueryDependencies.filter(d => UUIDsEqual(d.QueryID, id)).map(d => d.DependsOnQueryID)
            ),
            queryId: qInfo.ID
        };
    }

    /**
     * The fingerprint segment for what the server sets on a run: `ServerParameters`, and the
     * `Context.*` values the query reads, worked out for this user, zone and day. Empty when the
     * run has neither, so the fingerprint is exactly what it was before either existed.
     * @returns null when the query reads `Context.Now`: such a result is never reused
     */
    private queryCacheServerSegment(params: RunQueryParams, contextUser: UserInfo | undefined, auth: QueryCacheAuthorization): Record<string, unknown> | null {
        const segment: Record<string, unknown> = {};
        if (params.ServerParameters && Object.keys(params.ServerParameters).length > 0) {
            segment.__serverParameters = params.ServerParameters;
        }
        // ponytail: an unresolvable query (not in metadata) adds no Context segment. The TTL gate then
        // serves only the slot's warmer, so users stay apart, but a date value can be stale for up to
        // the slot's TTL across midnight. Resolve the SQL here too if that ever matters.
        const tokens = auth.resolvable ? auth.contextTokens ?? [] : [];
        if (tokens.length > 0) {
            // A browser's server works out dates in the zone the browser sends; a server run uses its own TimeZone or UTC.
            const timeZone = params.TimeZone ?? (this.ProviderType === ProviderType.Network ? GetLocalTimeZone() : undefined);
            const effectiveUser =
                this.ProviderType === ProviderType.Network && !this.TrustLocalCacheCompletely
                    ? (contextUser ?? RLSSessionContext.Instance.GetAmbientUser() ?? this.CurrentUser)
                    : contextUser;
            const values = QueryContextCacheValues(tokens, { User: effectiveUser, TimeZone: timeZone });
            if (values === null) {
                return null;
            }
            segment.__context = values;
        }
        return segment;
    }

    private static readonly DEFAULT_SHARED_RUNQUERY_TTL_MS = 5 * 60 * 1000; // 5-minute fallback finite TTL for shared RunQuery cache slots when neither CacheLocalTTL nor Query.CacheTTLMinutes is set

    /** Returns true when `user` carries request-specific session-narrowing claims requiring isolated cache slots. */
    protected isCallerNarrowedForRLSCache(user: UserInfo | undefined): boolean {
        if (!user) {
            return false;
        }
        const acting = user.APIKeyActingContext;
        const hasActingContext = Boolean(
            acting &&
            (acting.ActingOrganizationID ||
                acting.ActingPersonID ||
                acting.ActingScopeID ||
                acting.ActingCompanyIDs?.length)
        );
        const scope = user.MagicLinkScope;
        const hasMagicLinkScope = Boolean(scope && (scope.ResourceID || scope.ResourceType));
        return Boolean(
            user.APIKeyRowFilters?.length ||
            user.IsMagicLinkAnonymous === true ||
            user.WidgetGuestContext ||
            user.TenantContext ||
            user.SupportAccessScope ||
            user.ImpersonationContext ||
            hasActingContext ||
            hasMagicLinkScope
        );
    }

    /**
     * Hook invoked when `RunQuery` serves a result from `LocalCacheManager` without calling
     * `InternalRunQuery`. Database providers override this to record query audit logs when
     * `AuditQueryRuns` or `ForceAuditLog` is enabled.
     */
    protected AuditCachedQueryHit(
        _params: RunQueryParams,
        _auth: QueryCacheAuthorization,
        _result: RunQueryResult,
        _contextUser?: UserInfo
    ): void {
        // No-op on base/network providers
    }

    /** Returns true when `entity` participates in row-level governance and therefore requires per-caller cache slots. */
    protected entityHasRowLevelSecurity(entity: EntityInfo | undefined): boolean {
        if (!entity) {
            return false;
        }
        if (
            IsPostRunViewProtectedEntity(entity.Name) ||
            entity.RecordAccessModel === 'RecordGrant' ||
            entity.RecordAccessModel === 'LegacyRowFilter'
        ) {
            return true;
        }
        return (entity.Permissions ?? []).some(
            (p) =>
                !p.IsDeny &&
                (Boolean(p.ReadRLSFilterID) ||
                    Boolean(p.CreateRLSFilterID) ||
                    Boolean(p.UpdateRLSFilterID) ||
                    Boolean(p.DeleteRLSFilterID))
        );
    }

    /**
     * Canonical predicate deciding whether a `RunQuery` cache fingerprint requires caller/RLS
     * scope partitioning. Browser clients (single-user sessions without an explicit `contextUser`)
     * keep unsuffixed fingerprints for local storage compatibility. On server-side providers, queries
     * against the MJ database always partition by caller identity because even an unprotected entity
     * base view (such as `vwAPIKeyScopes`) or stored view can join an RLS-protected table; shared
     * slots are kept only for external data sources (`IsExternalQuery`) when the caller carries no
     * session-narrowing claims. Subclasses (such as `GenericDatabaseProvider`) override to also
     * reflect whether native database RLS session stamping is enabled.
     */
    protected QueryRequiresCallerRLSCacheScope(
        params: RunQueryParams,
        _auth: QueryCacheAuthorization,
        callerUser: UserInfo | undefined,
        hasExplicitContextUser: boolean
    ): boolean {
        if (this.ProviderType === ProviderType.Network && !this.TrustLocalCacheCompletely && !hasExplicitContextUser) {
            return false;
        }
        if (this.isCallerNarrowedForRLSCache(callerUser)) {
            return true;
        }
        return !this.IsExternalQuery(params);
    }

    /**
     * Deep-clones cached RunQuery values so callers get mutable rows/metadata identical to a miss
     * while the underlying cache slot remains frozen and uncorrupted.
     */
    private static cloneForRunQueryCache<T>(value: T): T {
        if (value === null || value === undefined || typeof value !== 'object') {
            return value;
        }
        try {
            return structuredClone(value);
        } catch {
            return JSON.parse(JSON.stringify(value)) as T;
        }
    }

    /**
     * Render-free predicate indicating whether the saved query named by `params` has
     * `CacheEnabled === true` in metadata so server-side runs opt into `CacheLocal` automatically
     * unless the caller explicitly sets `CacheLocal: false`.
     */
    protected IsQueryCacheEnabledByMetadata(_params: RunQueryParams): boolean {
        return false;
    }

    /**
     * Async hook called before {@link ResolveQueryCacheAuthorization} when query caching is
     * engaged so providers can lazy-load catalog structures (e.g. the RLS view graph) on first
     * cached query use rather than on every startup / migration / metadata reload.
     */
    protected async PrepareQueryCache(_params: RunQueryParams, _user?: UserInfo): Promise<void> {
        // Default no-op; overridden by GenericDatabaseProvider.
    }

    /**
     * Async hook called before {@link ComputeRunViewCacheFingerprint} when RunView caching is
     * engaged so database providers can lazy-load the live RLS view dependency graph (F-25)
     * without falsely failing closed to per-user cache keys on unprotected catalog/metadata views.
     */
    protected async PrepareRunViewCache(_params: RunViewParams | RunViewParams[], _user?: UserInfo): Promise<void> {
        // Default no-op; overridden by GenericDatabaseProvider.
    }

    public async RunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<RunQueryResult> {
        // Shallow-clone for symmetry with RunView — pipeline must never mutate caller objects
        params = { ...params };

        const serverSideExecution = this.ProviderType !== ProviderType.Network || this.TrustLocalCacheCompletely;

        // ── CacheLocal: the RunQuery result cache (RunQueryCache category) ──
        // Engages on explicit opt-in (`CacheLocal: true`) or, on server-side runs, when the saved
        // query's metadata sets `CacheEnabled = true` (unless the caller explicitly passes
        // `CacheLocal: false`). Saved queries only (QueryID/QueryName) — ad-hoc SQL is never cached.
        const autoEngagedByMetadata = params.CacheLocal !== true
            && params.CacheLocal !== false
            && serverSideExecution
            && this.IsQueryCacheEnabledByMetadata(params);
        const queryCacheEngaged = (params.CacheLocal === true || autoEngagedByMetadata)
            && !params.SQL
            && (!!params.QueryID || !!params.QueryName)
            // External-data-source queries own their own TTL caching inside InternalRunQuery
            // (runExternalQueryWithCache, keyed to the source's DefaultCacheTTLSeconds). This
            // outer CacheLocal layer would otherwise write a SECOND, divergent slot with no/foreign
            // TTL (CacheLocalTTL) — a stale-forever hazard since external data can't be event-invalidated.
            && !this.IsExternalQuery(params)
            // Materialized query results are excluded for the SAME reason: the snapshot IS the cache
            // and its freshness is governed by the refresh cycle, not by BaseEntity events, so it can't
            // be event-invalidated. Layering the outer CacheLocal TTL slot on top would serve rows older
            // than the latest materialized refresh AND would risk a Live-vs-Materialized slot collision
            // (the fingerprint carries no DataSource segment). Keeping materialized out of this layer
            // means the only staleness is the refresh cadence the snapshot already advertises.
            && !IsMaterializedDataSource(params.DataSource)
            // A RequireApproved run must check the approval on every run; a cached slot would skip it.
            && !params.RequireApproved
            // Enrichment runs as the caller and mutates returned rows; enriched rows must not be cached.
            && !params.Enrichment?.EnricherKey
            && LocalCacheManager.Instance.IsInitialized;
        let queryFingerprint: string | undefined;
        let queryDefinition: QueryDefinitionSignature | undefined;
        let skipCacheForQuery = false;
        let effectiveCacheTTLMs: number | undefined = params.CacheLocalTTL;
        const executionUser = serverSideExecution
            ? (RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined)
            : (contextUser != null
                ? (RLSSessionContext.Instance.ResolveExecutionUser(contextUser, false)?.User ?? undefined)
                : undefined);
        const contextEvaluationUser = serverSideExecution ? executionUser : (executionUser ?? contextUser);
        if (queryCacheEngaged) {
            await this.PrepareQueryCache(params, executionUser);
            // Resolve + authorize ONCE, BEFORE fingerprinting (B45/B46 seam). The resolved
            // category feeds the fingerprint below, and the same result drives the permission
            // gate on a hit — so the slot key and the authorization decision can never disagree
            // about WHICH query they are talking about.
            const queryAuth = this.ResolveQueryCacheAuthorization(params, executionUser);
            skipCacheForQuery = queryAuth.skipCache === true;
            if (effectiveCacheTTLMs === undefined) {
                if (queryAuth.defaultCacheTTLMs !== undefined && queryAuth.defaultCacheTTLMs > 0) {
                    effectiveCacheTTLMs = queryAuth.defaultCacheTTLMs;
                } else if (queryAuth.rlsPostureKey || autoEngagedByMetadata) {
                    effectiveCacheTTLMs = ProviderBase.DEFAULT_SHARED_RUNQUERY_TTL_MS;
                }
            }
            // MaxRows/StartRow shape the result set — they MUST distinguish cache slots,
            // so fold them into the parameters portion of the fingerprint.
            // Server-set values (ServerParameters, the Context.* values the query reads) shape the
            // result too, so one user's slot never answers another user or another day.
            const serverSegment = skipCacheForQuery ? null : this.queryCacheServerSegment(params, contextEvaluationUser, queryAuth);
            const fingerprintParams: Record<string, unknown> = {
                ...(params.Parameters ?? {}),
                __maxRows: params.MaxRows ?? -1,
                ...(serverSideExecution && LimitsConfigResolver.Instance.ReadPolicy.MaxQueryRows !== CODE_FALLBACK_LIMITS.ResourceGuards.MaxQueryRows
                    ? { __queryCeiling: LimitsConfigResolver.Instance.ReadPolicy.MaxQueryRows } : {}),
                __startRow: params.StartRow ?? 0,
                ...serverSegment,
                ...(queryAuth.fieldSecurityKey ? { __fieldSecurity: queryAuth.fieldSecurityKey } : {})
            };
            if (serverSegment !== null) {
                const useCallerRLSScope = this.QueryRequiresCallerRLSCacheScope(
                    params,
                    queryAuth,
                    executionUser,
                    contextUser != null
                );
                const callerScope = useCallerRLSScope
                    ? (queryAuth.rlsPostureKey ?? ComputeRunQueryRLSScopeKey(executionUser))
                    : undefined;
                queryFingerprint = LocalCacheManager.Instance.GenerateRunQueryFingerprint(
                    // The RESOLVED identity when metadata resolves, so a request by ID, by name, or by
                    // both shares one slot (and a query's slots can be found by its ID). The caller's
                    // identity otherwise.
                    queryAuth.resolvable ? queryAuth.queryId : params.QueryID,
                    queryAuth.resolvable ? queryAuth.queryName : params.QueryName,
                    fingerprintParams, this.InstanceConnectionString,
                    // B46: the full category path is a DISTINGUISHING element. Canonical resolved
                    // path when metadata resolves; the caller-stated path otherwise (runtime-created
                    // queries) — either way, same-named queries in different categories get
                    // different slots.
                    queryAuth.resolvable ? queryAuth.categoryPath : params.CategoryPath,
                    callerScope
                );
            }
            queryDefinition = queryAuth.definition;
            // TTL-enforced, and a miss when the slot was written under another query definition.
            const cached = queryFingerprint ? await LocalCacheManager.Instance.GetRunQueryResult(queryFingerprint, queryDefinition) : null;
            if (queryFingerprint) {
                const serveFromSlot = cached
                    ? (): RunQueryResult => {
                        const hit: RunQueryResult = {
                            QueryID: cached.queryId ?? queryAuth.queryId ?? params.QueryID ?? '',
                            QueryName: cached.queryName || queryAuth.queryName || params.QueryName || '',
                            Success: true,
                            Results: ProviderBase.cloneForRunQueryCache(cached.results) as RunQueryResult['Results'],
                            RowCount: cached.results.length,
                            TotalRowCount: cached.rowCount ?? cached.results.length,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                            CacheHit: true,
                            CacheKey: queryFingerprint,
                        };
                        if (cached.pageNumber !== undefined) {
                            hit.PageNumber = cached.pageNumber;
                        }
                        if (cached.pageSize !== undefined) {
                            hit.PageSize = cached.pageSize;
                        }
                        if (cached.fields !== undefined) {
                            hit.Fields = ProviderBase.cloneForRunQueryCache(cached.fields);
                        }
                        if (cached.appliedParameters !== undefined) {
                            hit.AppliedParameters = ProviderBase.cloneForRunQueryCache(cached.appliedParameters);
                        }
                        if (cached.renderedSQL !== undefined) {
                            hit.RenderedSQL = cached.renderedSQL;
                        }
                        return hit;
                    }
                    : undefined;
                const checker = (this as IRunQueryProvider).RunQueriesWithCacheCheck?.bind(this);
                if (!checker || this.TrustLocalCacheCompletely) {
                    // TTL mode (server providers / no validation transport).
                    //
                    // PERMISSION GATE (B43): the RunQuery fingerprint carries no user segment, so
                    // user A's warmed slot is user B's cache hit — and this path previously served
                    // it with NO UserCanRun check (the gate lived only on the miss path, in
                    // ValidateQueryForExecution). Same shape as the RunView S31/S31b fix, which
                    // was never applied here. The client transport is unaffected (its validation
                    // round trip re-authorizes server-side); the exposure is server-side TTL mode
                    // with per-request users — agents/actions running as different principals.
                    //
                    // Deny ⇒ fall through to normal execution, which resolves the query and
                    // authorizes with the proper error message. Query metadata missing from the
                    // provider cache ⇒ ALSO fall through (never serve rows we cannot authorize);
                    // that costs one query run, not correctness.
                    if (
                        cached &&
                        serveFromSlot &&
                        executionUser &&
                        executionUser.ImpersonationContext?.ScopeMode !== 'targetWithinActor'
                    ) {
                        if (queryAuth.resolvable) {
                            // Metadata can answer — enforce it. `authorized` comes from the
                            // provider's STRONGEST available check (B45): the base enforces
                            // roles-only QueryInfo.UserCanRun; GenericDatabaseProvider's
                            // override enforces the full MJQueryEntityExtended.UserCanRun
                            // (roles + entity CanRead + recursive composition) — the identical
                            // check ValidateQueryForExecution applies on the miss path, so a
                            // hit is never easier to read than a miss.
                            if (queryAuth.authorized) {
                                const hit = serveFromSlot();
                                this.AuditCachedQueryHit(params, queryAuth, hit, executionUser);
                                return hit;
                            }
                            LogStatusEx({ message: `RunQuery cache: user '${executionUser.Email}' lacks run permission on '${queryAuth.queryName ?? params.QueryName ?? params.QueryID}' — falling through to authorized execution.`, verboseOnly: true });
                        } else if (cached.warmedForUserID && UUIDsEqual(cached.warmedForUserID, executionUser.ID)) {
                            // Metadata CANNOT answer — runtime-created queries never appear in the
                            // provider's Queries cache (it does not refresh in-process; verified:
                            // a saved Query stays invisible, 21 -> 21). But a slot only exists
                            // because its WARMER executed the fully-authorized miss path — so the
                            // warmer's own permission is already proven. Serve the warmer;
                            // anyone ELSE falls through and pays one authorized execution.
                            //
                            // The first version of this gate failed closed on unresolvable
                            // metadata, which silently disabled TTL caching for every
                            // runtime-created query — caught by Q2/Q5/Q10 going red.
                            const hit = serveFromSlot();
                            this.AuditCachedQueryHit(params, queryAuth, hit, executionUser);
                            return hit;
                        } else {
                            LogStatusEx({ message: `RunQuery cache: '${params.QueryID ?? params.QueryName}' not in cached metadata and requester is not the slot's warmer — falling through to authorized execution.`, verboseOnly: true });
                        }
                    }
                } else {
                    // Client smart validation round trip (both cold first-fetch and warm revalidation).
                    // Routing cold CacheLocal requests through RunQueriesWithCacheCheck with no cacheStatus
                    // engages the server's firstFetchWithValidation path so the initial client slot is
                    // stamped with maxUpdatedAt, rowCount, and definitionHash — allowing the very first
                    // subsequent refresh (F5) to validate as 'current' instead of missing.
                    const response = await checker([{
                        params,
                        ...(cached
                            ? {
                                // '' for a slot written without a hash: the server answers `stale` and returns
                                // its hash, so the rewrite below stamps the slot.
                                cacheStatus: {
                                    maxUpdatedAt: cached.maxUpdatedAt,
                                    rowCount: cached.rowCount,
                                    definitionHash: cached.definitionHash ?? ''
                                }
                            }
                            : {})
                    }], contextUser);
                    const check = response.results?.[0];
                    if (response.success && check) {
                        if (check.status === 'current' && serveFromSlot) {
                            return serveFromSlot();
                        }
                        if ((check.status === 'stale' || check.status === 'no_validation') && check.results) {
                            const freshRows = check.results as RunQueryResult['Results'];
                            // Fire-and-forget slot write/rewrite — same pattern as the RunView client path
                            LocalCacheManager.Instance.SetRunQueryResult(
                                queryFingerprint, params.QueryName ?? '', freshRows,
                                check.maxUpdatedAt ?? '', check.rowCount, check.queryId, params.CacheLocalTTL,
                                executionUser?.ID ?? contextUser?.ID,
                                check.definitionHash ? { QueryID: check.queryId, Hash: check.definitionHash } : undefined
                            ).catch(e => LogError(`RunQuery cache rewrite failed: ${e}`));
                            return {
                                QueryID: check.queryId ?? params.QueryID ?? '',
                                QueryName: params.QueryName ?? '',
                                Success: true,
                                Results: freshRows,
                                RowCount: freshRows.length,
                                TotalRowCount: check.rowCount ?? freshRows.length,
                                ExecutionTime: 0,
                                ErrorMessage: '',
                                CacheKey: queryFingerprint
                            };
                        }
                        if (check.status === 'error') {
                            const failure: RunQueryResult = {
                                QueryID: check.queryId ?? params.QueryID ?? '',
                                QueryName: params.QueryName ?? '',
                                Success: false,
                                Results: [],
                                RowCount: 0,
                                TotalRowCount: 0,
                                ExecutionTime: 0,
                                ErrorMessage: check.errorMessage ?? response.errorMessage ?? 'Query execution failed'
                            };
                            return IsClientSafeRefusal(check) ? MarkClientSafeRefusal(failure) : failure;
                        }
                    }
                    // validation transport failed — fall through to a normal execution
                }
            }
        }

        const effectiveRunUser = serverSideExecution ? executionUser : contextUser;

        // Pre-processing: telemetry, cache check
        const preResult = await this.PreRunQuery(params, effectiveRunUser);

        // Check for cached result - end telemetry with cache hit info
        if (preResult.cachedResult) {
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: true,
                cacheStatus: preResult.cacheStatus,
                resultCount: preResult.cachedResult.Results?.length ?? 0
            });
            return preResult.cachedResult;
        }

        // Execute the internal implementation
        const result = await this.InternalRunQuery(params, effectiveRunUser);

        // Post-processing: cache storage, telemetry end
        await this.PostRunQuery(result, params, preResult, effectiveRunUser);

        // Store in the RunQuery cache on success (fire-and-forget; TTL per CacheLocalTTL
        // or the LocalCacheManager default). maxUpdatedAt is unknown for a plain run —
        // the smart-validation path stamps it when the Query has CacheValidationSQL.
        if (queryCacheEngaged && !skipCacheForQuery && queryFingerprint && result.Success) {
            // Clone rows/metadata before handing to LocalCacheManager so its in-place deep-freeze
            // never freezes the caller's returned miss result.
            LocalCacheManager.Instance.SetRunQueryResult(
                queryFingerprint, result.QueryName, ProviderBase.cloneForRunQueryCache(result.Results),
                '', result.TotalRowCount, result.QueryID, effectiveCacheTTLMs,
                effectiveRunUser?.ID ?? contextUser?.ID, queryDefinition,
                {
                    appliedParameters: result.AppliedParameters !== undefined
                        ? ProviderBase.cloneForRunQueryCache(result.AppliedParameters)
                        : undefined,
                    fields: result.Fields !== undefined
                        ? ProviderBase.cloneForRunQueryCache(result.Fields)
                        : undefined,
                    pageNumber: result.PageNumber,
                    pageSize: result.PageSize,
                    renderedSQL: result.RenderedSQL,
                }
            ).catch(e => LogError(`RunQuery cache write failed: ${e}`));
        }

        return result;
    }

    /**
     * Executes a query from a `QueryExecutionSpec` — the lower-layer interface-based entry point.
     * Runs the full pipeline: composition resolution → Nunjucks template processing → SQL execution.
     * Subclasses (GenericDatabaseProvider) provide the concrete implementation via `InternalExecuteQueryFromSpec`.
     * @param spec - The execution spec describing the query, parameters, and inline dependencies
     * @param contextUser - Optional user context for permissions (required server-side)
     * @returns Query results including data rows and execution metadata
     */
    public async ExecuteQueryFromSpec(spec: QueryExecutionSpec, contextUser?: UserInfo): Promise<RunQueryResult> {
        const serverSideExecution = this.ProviderType !== ProviderType.Network || this.TrustLocalCacheCompletely;
        const effectiveRunUser = serverSideExecution
            ? (RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined)
            : contextUser;
        return this.InternalExecuteQueryFromSpec(spec, effectiveRunUser);
    }

    /**
     * Internal implementation for spec-based query execution.
     * Subclasses must provide the concrete pipeline (composition → templates → execute).
     */
    protected abstract InternalExecuteQueryFromSpec(spec: QueryExecutionSpec, contextUser?: UserInfo): Promise<RunQueryResult>;

    /**
     * Runs multiple queries based on the provided parameters.
     * This method orchestrates the full execution flow for batch query operations.
     * @param params - Array of query parameters
     * @param contextUser - Optional user context for permissions (required server-side)
     * @returns Array of query results
     */
    public async RunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<RunQueryResult[]> {
        const serverSideExecution = this.ProviderType !== ProviderType.Network || this.TrustLocalCacheCompletely;
        const effectiveRunUser = serverSideExecution
            ? (RLSSessionContext.Instance.ResolveExecutionUser(contextUser)?.User ?? undefined)
            : contextUser;

        // Pre-processing for batch
        const preResult = await this.PreRunQueries(params, effectiveRunUser);

        // Check for cached results - if all are cached, end telemetry and return early
        if (preResult.allCached && preResult.cachedResults) {
            const totalResults = preResult.cachedResults.reduce((sum, r) => sum + (r.Results?.length ?? 0), 0);
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: true,
                allCached: true,
                batchSize: params.length,
                totalResultCount: totalResults
            });
            return preResult.cachedResults;
        }

        // Execute the internal implementation for non-cached items
        const results = await this.InternalRunQueries(preResult.uncachedParams || params, effectiveRunUser);

        // Merge cached and fresh results if needed
        const finalResults = preResult.cachedResults
            ? this.mergeQueryCachedAndFreshResults(preResult, results)
            : results;

        // Post-processing for batch
        await this.PostRunQueries(finalResults, params, preResult, effectiveRunUser);

        return finalResults;
    }

    /**
     * Used to check to see if the entity in question is active or not
     * If it is not active, it will throw an exception or log a warning depending on the status of the entity being
     * either Deprecated or Disabled.
     * @param entityName 
     * @param callerName 
     */
    protected async EntityStatusCheck(params: RunViewParams, callerName: string, contextUser?: UserInfo) {
        // contextUser threads into the ViewID->entity lookup (B39): without it, server-side
        // ViewID-only reads failed for every caller because the inner User Views read was unscoped.
        const entityName = await RunView.GetEntityNameFromRunViewParams(params, this, contextUser);
        const entity = entityName ? this.EntityByName(entityName) : undefined;
        if (!entity) {
            throw new Error(`Entity ${entityName} not found in metadata`);
        }
        EntityInfo.AssertEntityActiveStatus(entity, callerName);
    }

    /**
     * Emits a `[Deprecated]` warning when a cache-hit RunView served rows for a deprecated
     * `AlternateBaseView` (or an alternate view whose ancestor in `ParentID` is deprecated).
     * Cache misses log deprecation once inside `ResolveAlternateBaseView` during execution.
     */
    protected logDeprecatedAlternateBaseViewIfAny(params: RunViewParams, callerName: string): void {
        const effectiveAbv = GetEffectiveAlternateBaseViewName(params);
        if (!effectiveAbv) {
            return;
        }
        const entity = this.ResolveRunViewEntitySync(params);
        const abv = entity?.GetAlternateBaseView(effectiveAbv);
        if (entity && abv?.IsDeprecated) {
            LogStatusEx({
                message: `[Deprecated] AlternateBaseView '${abv.Name}' on entity '${entity.Name}' is deprecated (called from ${callerName}).`,
                verboseOnly: false,
            });
        }
    }

    // ========================================================================
    // PRE/POST HOOK RESULT TYPES
    // ========================================================================

    /**
     * Result from PreRunView hook containing cache status and optional cached result
     */
    protected _preRunViewResultType: {
        telemetryEventId?: string;
        cacheStatus: 'hit' | 'miss' | 'disabled' | 'expired';
        cachedResult?: RunViewResult;
        fingerprint?: string;
        /**
         * The caller's original Fields list (lowercased), captured before PreRunView
         * widened params.Fields to all entity fields for cache-superset storage.
         * Non-null ONLY when that widening actually happened — PostRunView uses it
         * to project cache-miss DB results back down to the requested shape.
         */
        callerRequestedFields?: string[] | null;
        /**
         * True when PreRunView determined that a cache-miss result holds a full superset
         * projection eligible to populate the Fields-agnostic cache slot in PostRunView.
         */
        populateCache?: boolean;
        /**
         * The effective RunViewParams after PreRunView hooks (which may return a shallow-copied
         * replacement object) so RunView passes hook mutations to InternalRunView and PostRunView.
         */
        effectiveParams?: RunViewParams;
    };

    /**
     * Result from PreRunViews hook containing cache status for batch operations
     */
    protected _preRunViewsResultType: {
        telemetryEventId?: string;
        allCached: boolean;
        cachedResults?: RunViewResult[];
        uncachedParams?: RunViewParams[];
        cacheStatusMap?: Map<number, { status: 'hit' | 'miss' | 'disabled' | 'expired'; result?: RunViewResult }>;
        /** When CacheLocal is enabled, contains the cache check params to send to server */
        smartCacheCheckParams?: RunViewWithCacheCheckParams[];
        /** When CacheLocal is enabled, indicates we should use smart cache check */
        useSmartCacheCheck?: boolean;
        /**
         * Per-param-index caller Fields lists (lowercased), captured before PreRunViews
         * widened params.Fields to all entity fields for cache-superset storage.
         * An index is present ONLY when that widening actually happened — PostRunViews
         * uses it to project cache-miss DB results back down to the requested shape.
         */
        callerFieldsMap?: Map<number, string[]>;
        /**
         * Per-param-index cache fingerprints computed during PreRunViews — carried
         * forward so PostRunViews doesn't recompute the RLS where-clause and
         * fingerprint string for every batch item.
         */
        fingerprintMap?: Map<number, string>;
        /**
         * Param indexes whose cache-miss result holds a full superset projection eligible to
         * populate the Fields-agnostic cache slot in PostRunViews.
         */
        populateCacheSet?: Set<number>;
        /**
         * Pre-resolved local cache entries keyed by client cache fingerprint, populated
         * during prepareSmartCacheCheckParams so executeSmartCacheCheck can reuse the
         * already-parsed results for 'current' items without a second IndexedDB read.
         */
        preResolvedCache?: Map<string, CachedRunViewResult | null>;
        /**
         * Views the field-security predicate gate refused, keyed by their index in the caller's
         * batch, each with its `Success: false` result. Present only when at least one view was
         * refused. Every other field of this result — the index maps, `cachedResults`,
         * `uncachedParams`, `smartCacheCheckParams` — then describes the ADMITTED views only,
         * indexed by their position among them.
         */
        refusedResults?: Map<number, RunViewResult>;
    };

    /**
     * Result from PreRunQuery hook containing cache status and optional cached result
     */
    protected _preRunQueryResultType: {
        telemetryEventId?: string;
        cacheStatus: 'hit' | 'miss' | 'disabled' | 'expired';
        cachedResult?: RunQueryResult;
        fingerprint?: string;
    };

    /**
     * Result from PreRunQueries hook containing cache status for batch operations
     */
    protected _preRunQueriesResultType: {
        telemetryEventId?: string;
        allCached: boolean;
        cachedResults?: RunQueryResult[];
        uncachedParams?: RunQueryParams[];
        cacheStatusMap?: Map<number, { status: 'hit' | 'miss' | 'disabled' | 'expired'; result?: RunQueryResult }>;
    };

    // Type aliases for cleaner code
    protected get PreRunViewResult(): typeof this._preRunViewResultType { return this._preRunViewResultType; }
    protected get PreRunViewsResult(): typeof this._preRunViewsResultType { return this._preRunViewsResultType; }
    protected get PreRunQueryResult(): typeof this._preRunQueryResultType { return this._preRunQueryResultType; }
    protected get PreRunQueriesResult(): typeof this._preRunQueriesResultType { return this._preRunQueriesResultType; }

    // ========================================================================
    // PLATFORM SQL RESOLUTION
    // ========================================================================

    /**
     * Returns the database platform key for this provider.
     * Override in subclasses to return the appropriate platform.
     * Defaults to 'sqlserver' for backward compatibility.
     */
    get PlatformKey(): DatabasePlatform {
        return 'sqlserver';
    }

    /**
     * Resolves a PlatformSQL value to the appropriate SQL string for this provider's platform.
     * If the value is a plain string, it is returned as-is (backward compatible).
     * If the value is a PlatformSQL object, the platform-specific variant is used if available,
     * otherwise the default variant is used.
     */
    public ResolveSQL(value: string | PlatformSQL | undefined | null): string {
        if (value == null) return '';
        if (typeof value === 'string') return value;
        const platformVariant = value[this.PlatformKey];
        if (platformVariant != null && platformVariant.length > 0) return platformVariant;
        return value.default;
    }

    /**
     * Resolves any PlatformSQL values in RunViewParams to plain strings for the active platform.
     * Mutates the params object in place so downstream InternalRunView implementations
     * always receive plain string values for ExtraFilter and OrderBy.
     */
    protected ResolvePlatformSQLInParams(params: RunViewParams): void {
        if (IsPlatformSQL(params.ExtraFilter)) {
            params.ExtraFilter = this.ResolveSQL(params.ExtraFilter);
        }
        if (IsPlatformSQL(params.OrderBy)) {
            params.OrderBy = this.ResolveSQL(params.OrderBy);
        }
    }

    // ========================================================================
    // PRE-PROCESSING HOOKS
    // ========================================================================

    /**
     * Computes the per-user Row-Level-Security WHERE clause that {@link InternalRunView} will
     * append to this query's SQL for the given user, so it can be folded into the cache
     * fingerprint. RLS-scoped reads return a different result set than unscoped reads of the same
     * entity+filter; without including the RLS clause in the cache key, a scoped user could be
     * served a cached unscoped result set (a data leak).
     *
     * Returns '' when the user is exempt from RLS on this entity (the common case), which makes the
     * resulting fingerprint byte-identical to the pre-RLS format — preserving normal cache sharing.
     *
     * Uses `this` (the active provider) to resolve the entity, never the global Metadata, so the
     * correct per-provider/per-tenant metadata is consulted.
     */
    protected ComputeRunViewRLSWhereClause(params: RunViewParams, contextUser?: UserInfo): string {
        const user = contextUser ?? this.CurrentUser;
        if (!user) return '';
        const entity = this.ResolveRunViewEntitySync(params);
        if (!entity) return '';
        return entity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '');
    }

    /**
     * Computes any auxiliary cache-key RLS partition segment beyond the direct SQL WHERE clause
     * returned by {@link ComputeRunViewRLSWhereClause} (for example, session/volatile function
     * guards or transitively joined native-RLS view posture on database providers).
     *
     * Kept separate from {@link ComputeRunViewRLSWhereClause} so INV-2 holds (the direct SQL
     * predicate stays byte-identical to `EntityInfo.GetEffectiveRowFilterWhereClause`) while
     * {@link ComputeRunViewCacheFingerprint} folds both into the hashed `rls:` cache segment.
     */
    protected ComputeRunViewRLSCacheScopeSegment(
        _params: RunViewParams,
        _contextUser?: UserInfo,
        _directRLSClause?: string
    ): string {
        return '';
    }

    /**
     * The field-security cache key for one entity: a canonical list of the fields the user MAY read.
     *
     * Keyed on the ALLOWED set rather than the denied set for two reasons. Once metadata ships
     * to browsers filtered to what a user may see ([#3485](https://github.com/MemberJunction/MJ/issues/3485)),
     * a denied field will not appear in the client's field list at all — so a denied-set key
     * would be empty and would silently stop segmenting. The allowed list also resolves the
     * `f:*` ambiguity in the client's projection segment, where "full width" means different
     * columns for different users.
     *
     * Returns '' when the entity has field security off or the user is denied nothing, so
     * unrestricted users keep byte-identical fingerprints and shared slots.
     *
     * Reads the denied set through {@link ResolveRequestDeniedReadFields}, so the key and the
     * SELECT list a database provider builds for the same request describe the same columns.
     *
     * @param params - The request; also the memo the denied set is shared through
     * @param contextUser - The request's user; defaults to {@link CurrentUser}
     */
    protected ComputeClientFLSAllowedKey(params: RunViewParams, contextUser?: UserInfo): string {
        const user = contextUser ?? this.CurrentUser;
        if (!user) return '';
        const entity = this.ResolveRunViewEntitySync(params);
        if (!entity) return '';
        const denied = this.ResolveRequestDeniedReadFields(params, entity, user);
        if (denied.size === 0) return '';
        return entity.Fields
            .map(f => f.Name.trim().toLowerCase())
            .filter(n => !denied.has(n))
            .sort()
            .join(',');
    }

    /**
     * The field-security segment for a {@link LocalCacheManager} RunView fingerprint, on both
     * tiers: the slot a request reads and fills belongs to the user's permission class.
     *
     * - **The entity's allowed columns** ({@link ComputeClientFLSAllowedKey}). A database
     *   provider selects only the columns the reader may see, so a restricted reader's fill is
     *   narrower than an unrestricted one's, and the two must never share a slot. A browser
     *   stores rows exactly as the server returned them and never projects on read, so its
     *   slots need the same identity. It also keeps user searches apart: which rows match a
     *   search depends on which columns the reader may search.
     * - **For a saved view, the user's denials on every entity.** A view's stored clause can
     *   reach other entities (nested view filters), and those clauses are only screened when the
     *   database runs them, on a miss. Keying the slot on the whole denial profile means a hit
     *   is only ever served from a fill by a user whose clauses screen identically.
     *
     * Empty for a user denied nothing, so unrestricted users keep byte-identical fingerprints
     * and share slots. Read-time projection ({@link ApplyFieldSecurityProjection}) still runs on
     * every hit and miss, as a backstop.
     *
     * @param params - The request
     * @param contextUser - The request's user; defaults to {@link CurrentUser}. On a server
     *   this must be the request's user, never the process user.
     */
    protected ComputeRunViewFLSFingerprintKey(params: RunViewParams, contextUser?: UserInfo): string {
        const user = contextUser ?? this.CurrentUser;
        const allowed = this.ComputeClientFLSAllowedKey(params, user);
        const namesView = !!(params.ViewID || params.ViewName || params.ViewEntity);
        const profile = namesView && user ? this.ComputeFieldSecurityProfileKey(user) : '';
        return profile ? `${allowed}#view:${profile}` : allowed;
    }

    /**
     * Every field `user` may not read, across all entities: one `entityID:field,field` entry per
     * entity on which the user is denied something, sorted. '' for a user denied nothing.
     *
     * @param user - The user whose denials to describe
     */
    protected ComputeFieldSecurityProfileKey(user: UserInfo): string {
        // Memoized per (catalog, user) and recomputed whenever field-security configuration or the
        // user's roles change, so a saved-view RunView does not walk the catalog each time.
        return FieldSecuritySQLGate.CatalogDenialProfileKey(this.Entities, user);
    }

    /**
     * The fingerprint of the server-cache slot a RunView reads and fills for `contextUser`:
     * the request, this provider's connection, the user's row-level-security clause and the
     * user's field-security key. Every server path that reads or writes a RunView slot builds
     * its fingerprint here, so none of them can leave a segment out — a path that omitted the
     * user's segments would read or fill another permission class's slot.
     *
     * @param params - The request
     * @param contextUser - The request's user; defaults to {@link CurrentUser}
     */
    public ComputeRunViewCacheFingerprint(params: RunViewParams, contextUser?: UserInfo): string {
        const rlsWhereClause = this.ComputeRunViewRLSWhereClause(params, contextUser);
        const rlsScopeSegment = this.ComputeRunViewRLSCacheScopeSegment(params, contextUser, rlsWhereClause);
        const effectiveRlsKey = rlsScopeSegment
            ? (rlsWhereClause ? `${rlsWhereClause}|${rlsScopeSegment}` : rlsScopeSegment)
            : rlsWhereClause;
        const fingerprint = LocalCacheManager.Instance.GenerateRunViewFingerprint(
            params,
            this.InstanceConnectionString,
            effectiveRlsKey,
            undefined,
            this.ComputeRunViewFLSFingerprintKey(params, contextUser),
        );
        if (!this.TrustLocalCacheCompletely) return fingerprint;
        // Include non-default deployment row ceilings in the cache slot while retaining canonical default keys.
        const deploymentLimit = LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows;
        if (deploymentLimit === CODE_FALLBACK_LIMITS.ResourceGuards.MaxViewRows) return fingerprint;
        return `${fingerprint}|viewLimit:${deploymentLimit}`;
    }

    /**
     * The field-security key a browser sends with a cached slot's status, and the one a server
     * compares it with: a hash of {@link ComputeRunViewFLSFingerprintKey}, or '' for a user
     * denied nothing.
     *
     * The currency check otherwise compares only `maxUpdatedAt` and `rowCount`, and neither
     * changes when a user loses a column. A browser whose metadata has not refreshed yet keeps
     * its old slot (same fingerprint) and would be told "current" while still showing the
     * column; with this key the server sees the mismatch and answers "stale" with fresh rows.
     *
     * @param params - The request
     * @param contextUser - The request's user; defaults to {@link CurrentUser}
     */
    protected ComputeFieldSecurityCacheStatusKey(params: RunViewParams, contextUser?: UserInfo): string {
        const key = this.ComputeRunViewFLSFingerprintKey(params, contextUser);
        return key ? LocalCacheManager.Instance.HashSecuritySegment(key) : '';
    }

    /**
     * The fields `user` may not read on `entity` for this one request, resolved once and reused by
     * everything that asks again for the same request (`params` object), user object and entity.
     *
     * The cache key and the SELECT list are built at different moments of a request. Read
     * independently, a metadata refresh landing between the two would key a slot for one
     * permission class and fill it with another's columns. Sharing one answer per request rules
     * that out. Empty when neither field security nor a hidden declared column applies (see {@link EntityInfo.GetEffectiveDeniedReadFields}).
     *
     * @param params - The request; the memo is keyed on this object
     * @param entity - The entity being read
     * @param user - The request's user
     */
    protected ResolveRequestDeniedReadFields(params: RunViewParams, entity: EntityInfo, user: UserInfo | undefined): Set<string> {
        if (!user) {
            return new Set<string>();
        }
        const memo = this._requestDeniedReadFields.get(params);
        if (memo && memo.User === user && UUIDsEqual(memo.EntityID, entity.ID)) {
            return memo.Denied;
        }
        const denied = entity.EffectiveReadFieldSecurityApplies ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
        this._requestDeniedReadFields.set(params, { User: user, EntityID: entity.ID, Denied: denied });
        return denied;
    }
    private _requestDeniedReadFields = new WeakMap<RunViewParams, { User: UserInfo; EntityID: string; Denied: Set<string> }>();

    /**
     * The fetch-widening field list for a cache-eligible request: always every entity field.
     * One slot per (entity, filter, order, permission class) serves every caller regardless of
     * the field subset they asked for. Field security is not applied here: a database provider
     * leaves the user's denied columns out of the SELECT it builds from this list, and the slot
     * key carries the user's class ({@link ComputeRunViewFLSFingerprintKey}).
     */
    protected ComputeRunViewFetchFields(entity: EntityInfo, params?: RunViewParams): string[] {
        const includeBinary = params?.IncludeBinaryFields === true;
        return entity.Fields.filter(f => includeBinary || !f.IsBinaryFieldType).map(f => f.Name);
    }

    /**
     * True when `fieldNames` names at least one of the entity's binary fields (case-insensitive,
     * whitespace-trimmed).
     *
     * @param entity - The entity being queried.
     * @param fieldNames - Field names as a caller supplied them, e.g. `RunViewParams.Fields`.
     */
    protected static NamesAnyBinaryField(entity: EntityInfo, fieldNames: readonly string[] | null | undefined): boolean {
        if (!fieldNames || fieldNames.length === 0 || !entity.HasBinaryFields) return false;
        const binaryFields = entity.BinaryFields;
        return fieldNames.some(name => {
            if (typeof name !== 'string') return false;
            const lower = name.trim().toLowerCase();
            return binaryFields.some(bf => bf.Name.toLowerCase() === lower);
        });
    }

    /**
     * Decides whether a RunView returns the entity's binary fields, and records the decision on
     * `params.IncludeBinaryFields` so every later step (field widening, cache fingerprint,
     * transport) sees one answer.
     *
     * Binary fields are returned when the caller sets `IncludeBinaryFields`, or names a binary
     * field in `Fields` — asking for a column by name is asking for it. Otherwise they are left
     * out, which keeps result sets, engine caches and the RunView caches free of large values
     * nobody reads. Must run before `Fields` is widened, since widening replaces the caller's list.
     *
     * @param params - The view parameters; `IncludeBinaryFields` is set to true when applicable.
     * @param entity - The entity being queried.
     * @returns True when binary fields will be returned.
     */
    protected ResolveIncludeBinaryFields(params: RunViewParams, entity: EntityInfo): boolean {
        if (params.IncludeBinaryFields !== true && ProviderBase.NamesAnyBinaryField(entity, params.Fields)) {
            params.IncludeBinaryFields = true;
        }
        return params.IncludeBinaryFields === true;
    }

    /**
     * Pre-processing hook for RunView.
     * Handles telemetry, validation, entity status check, and cache lookup.
     * @param params - The view parameters
     * @param contextUser - Optional user context
     * @returns Pre-processing result with cache status and optional cached result
     */
    // ========================================================================
    // FIELD-LEVEL SECURITY
    // ========================================================================

    /**
     * Rejects a RunView whose caller-authored SQL reads a field the user cannot read: `ExtraFilter`,
     * `OrderBy`, `OverrideExcludeFilter`, every `Aggregates[].expression`, and — when the request
     * carries a loaded `ViewEntity` — that view's stored `WhereClause` and `OrderByClause`.
     *
     * Output projection alone is security theater. A user denied `Salary` can send
     * `ExtraFilter: "Salary > 200000"` or `OrderBy: "Salary DESC"` and reconstruct the values
     * from which rows come back and in what order — the column never appears in a result, so
     * every output-stripping point reports "secure." Aggregates are the same channel in a purer
     * form: `Aggregates: [{expression: 'MIN(Salary)'}]` under a narrow filter returns a denied
     * field's exact values directly. `UserSearchString` is handled by excluding denied fields from
     * the searched set, not by rejection.
     *
     * Lives at the provider layer because every RunView funnels through here — the batch path,
     * server-internal agents and actions running under a restricted `contextUser`, and the
     * resolver alike. A database provider checks the clauses it actually runs a second time, once
     * a saved view is resolved, so a request that names only a `ViewID` is covered too.
     *
     * The reading of each clause, and the error it raises, is {@link FieldSecuritySQLGate}'s.
     */
    protected AssertPredicatesRespectFieldSecurity(params: RunViewParams, contextUser?: UserInfo): void {
        if (!contextUser) {
            return;
        }
        const entity = this.ResolveRunViewEntitySync(params);
        if (!entity) {
            return;
        }
        if (params.Filter) {
            CompositeFilterSQLCompiler.AssertFieldsAllowed(params.Filter, entity, contextUser, false, this.Entities);
        }
        const view = params.ViewEntity as SavedViewSortSource | undefined;
        const parameterNames = ExtractRunViewParameterNames(params.Parameters);
        if (parameterNames.size > 0) {
            this.AssertClausesRespectFieldSecurityForEntity(entity, [params.ExtraFilter], contextUser, parameterNames);
        }
        this.AssertClausesRespectFieldSecurityForEntity(entity, [
            ...(parameterNames.size > 0 ? [] : [params.ExtraFilter]),
            params.OverrideExcludeFilter,
            ...(params.Aggregates ?? []).map(a => a?.expression),
            view ? view.Get('WhereClause') : undefined,
        ], contextUser);
        this.AssertSortRespectsFieldSecurityForEntity(entity, [
            params.OrderBy,
            view?.OrderByClause,
        ], contextUser);
    }

    /**
     * Throws a {@link FieldSecurityError} when any of `clauses` — SQL fragments that run against
     * `entity`'s view — reads a field `user` cannot read, reads whole rows of an entity the user is
     * denied fields on, or cannot be read well enough to tell. Non-string and blank entries are
     * skipped. A no-op, with nothing scanned, for a user denied nothing on any entity.
     *
     * The shared entry point for every clause slot a provider runs: RunView parameters, a saved
     * view's stored clauses, dataset item filters, user-search text spliced as SQL.
     */
    protected AssertClausesRespectFieldSecurityForEntity(
        entity: EntityInfo,
        clauses: Iterable<unknown>,
        user: UserInfo,
        parameterNames?: ReadonlySet<string>,
    ): void {
        this.assertFragmentsAllowed(entity, clauses, user, (sql, context) => FieldSecuritySQLGate.FindViolation(sql, context), parameterNames);
    }

    /**
     * {@link AssertClausesRespectFieldSecurityForEntity} for ORDER BY fragments, which also refuses
     * a sort by column position for a user denied a field on `entity`
     * ({@link FieldSecuritySQLGate.FindSortViolation}).
     */
    protected AssertSortRespectsFieldSecurityForEntity(entity: EntityInfo, orderBys: Iterable<unknown>, user: UserInfo): void {
        this.assertFragmentsAllowed(entity, orderBys, user, (sql, context) => FieldSecuritySQLGate.FindSortViolation(sql, context));
    }

    /** Throws the field-security error for the first of `fragments` that `find` refuses. */
    private assertFragmentsAllowed(
        entity: EntityInfo,
        fragments: Iterable<unknown>,
        user: UserInfo,
        find: (sql: string, context: FieldSecuritySQLContext) => FieldSecurityViolation | null,
        parameterNames?: ReadonlySet<string>,
    ): void {
        const context: FieldSecuritySQLContext = {
            User: user,
            Dialect: this.PlatformKey,
            Catalog: this.Entities,
            TargetEntity: entity,
            ParameterNames: parameterNames,
        };
        for (const clause of fragments) {
            if (typeof clause !== 'string' || clause.trim().length === 0) {
                continue;
            }
            const violation = find(clause, context);
            if (violation) {
                LogDebug(`[FieldSecurity] Rejected SQL on '${entity.Name}' for user ${user.Email}: ${violation.Kind} ${violation.Reference}`);
                throw FieldSecuritySQLGate.ErrorForViolation(violation, entity.Name);
            }
        }
    }

    /**
     * The single wording for "you cannot use this field," modeled on SQL Server's posture of
     * never disclosing whether an object is missing or merely inaccessible.
     *
     * Naming the field is safe — the caller supplied it, so it tells them nothing they did not
     * already know. Naming the REASON is not: confirming "this field exists and is restricted"
     * turns any predicate into an oracle for probing which columns a deployment considers
     * sensitive. The ambiguity also keeps this message correct after
     * [#3485](https://github.com/MemberJunction/MJ/issues/3485) tiers metadata and restricted
     * fields stop shipping to clients at all, at which point "does not exist" becomes literally
     * true from the client's vantage point.
     */
    public static FieldSecurityDenialMessage(fieldName: string, entityName: string): string {
        return FieldSecurityDenialMessage(fieldName, entityName);
    }

    /**
     * Strips fields the user cannot read from plain-object result rows.
     *
     * The backstop behind slot segmentation: cache slots are keyed by the reader's permission
     * class ({@link ComputeRunViewFLSFingerprintKey}) and filled with only that class's columns,
     * and this still runs on BOTH cache hits and cache misses, checking every row. A slot can hold
     * more than its class may read (an `entity_object` fill selects every column, and a slot keyed
     * just before a permission change keeps its old width), and this is what keeps such a slot
     * from reaching a reader. It reads live metadata, so a tightened permission applies here from
     * the next metadata refresh.
     *
     * NEVER applied to `entity_object` results. Those become `BaseEntity` instances whose
     * fields round-trip through `GenerateSaveSQL`, which iterates ALL `IsSPParameter` fields
     * reading `field.Value` — not just dirty ones. A stripped field would therefore be written
     * back as a real NULL on the user's next save: silent data loss. Entity objects keep their
     * values in server memory exactly as encrypted fields do; the trust boundary is the API
     * output, which the GraphQL layer enforces separately.
     */
    protected ApplyFieldSecurityProjection<T>(rows: T[], params: RunViewParams, contextUser?: UserInfo): T[] {
        if (!rows?.length || !contextUser || params.ResultType === 'entity_object') {
            return rows;
        }
        const entity = this.ResolveRunViewEntitySync(params);
        if (!entity?.EffectiveReadFieldSecurityApplies) {
            return rows;
        }
        const denied = entity.GetEffectiveDeniedReadFields(contextUser);
        if (denied.size === 0) {
            return rows;
        }
        return ProviderBase.omitFieldsFromRows(rows, denied);
    }

    /**
     * Row-loop half of {@link ApplyFieldSecurityProjection}, split out so the policy above reads
     * as policy. Mirrors {@link ProjectRowsToFields}' matching semantics (trim + lowercase).
     *
     * Every row is checked on its own: rows in one result need not share a shape (a slot can mix
     * rows written by different paths), so no row stands in for the others. A row carrying no
     * denied key is kept as is, and when none do the input array itself is returned.
     *
     * The per-key work (trim, lowercase, set lookup) is done once per key SHAPE rather than once
     * per row: rows with the same keys in the same order share one {@link RowProjectionPlan}. A
     * result is almost always a single shape, so a restricted user's 10k-row result pays for one
     * row's worth of key matching plus a copy per row.
     *
     * @param deniedLowercase field names to omit, already lowercased
     */
    private static omitFieldsFromRows<T>(rows: T[], deniedLowercase: Set<string>): T[] {
        const plans: RowProjectionPlans = { Last: null, BySignature: new Map() };
        let changed = false;
        const projected = rows.map((row) => {
            const narrowed = ProviderBase.omitFieldsFromRow(row, deniedLowercase, plans);
            changed = changed || narrowed !== row;
            return narrowed;
        });
        return changed ? projected : rows;
    }

    /** One row of {@link omitFieldsFromRows}: the row itself when it carries no denied key, else a copy without them. */
    private static omitFieldsFromRow<T>(row: T, deniedLowercase: Set<string>, plans: RowProjectionPlans): T {
        if (!row || typeof row !== 'object') {
            return row;
        }
        const source = row as Record<string, unknown>;
        const keys = Object.keys(source);
        const plan = ProviderBase.rowProjectionPlanFor(keys, deniedLowercase, plans);
        if (!plan.Keep) {
            return row;
        }
        const filtered: Record<string, unknown> = {};
        for (const key of plan.Keep) {
            filtered[key] = source[key];
        }
        return filtered as T;
    }

    /**
     * The plan for a row with exactly these keys, built on first sight of the shape. The last plan
     * used is tried first; otherwise plans are found by the joined key list. Either way the plan's
     * own key list is compared with the row's before it is used, so two different shapes can
     * never share a plan.
     */
    private static rowProjectionPlanFor(keys: string[], deniedLowercase: Set<string>, plans: RowProjectionPlans): RowProjectionPlan {
        if (plans.Last && ProviderBase.sameKeys(plans.Last.Keys, keys)) {
            return plans.Last; // consecutive rows nearly always share a shape: no signature to build
        }
        const signature = keys.join('\u0000');
        let plan = plans.BySignature.get(signature);
        if (!plan || !ProviderBase.sameKeys(plan.Keys, keys)) {
            const keep = keys.some(k => deniedLowercase.has(k.trim().toLowerCase()))
                ? keys.filter(k => !deniedLowercase.has(k.trim().toLowerCase()))
                : null;
            plan = { Keys: keys, Keep: keep };
            plans.BySignature.set(signature, plan);
        }
        plans.Last = plan;
        return plan;
    }

    private static sameKeys(a: string[], b: string[]): boolean {
        if (a.length !== b.length) {
            return false;
        }
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) {
                return false;
            }
        }
        return true;
    }

    /**
     * Strips or narrows the `MJ: Record Changes` payload columns a user may not read, using the
     * denied set of the entity each row is ABOUT rather than of Record Changes itself.
     *
     * A sibling of {@link ApplyFieldSecurityProjection} rather than part of it, because that
     * method short-circuits on `EnableFieldLevelSecurity` for the entity named in the RunView
     * params — which here is `MJ: Record Changes`, whose flag is off in every default deployment.
     * Everything about the per-row denied set, the payload treatment, and the fail-closed decision
     * lives in {@link RecordChangeFieldSecurityProjector}; this is only the RunView wiring.
     *
     * A request whose entity cannot be resolved without I/O (only a `ViewID` or `ViewName`) is
     * projected too, so a saved view over Record Changes is not a way around it.
     *
     * Runs at all four RunView projection points, matching the main projection: both cache-hit
     * paths and both cache-miss paths. The cache-hit path is not optional — it is the exact path
     * the original cross-user leak runs through, an unrestricted user warming a full-width slot
     * that a restricted user then hits.
     *
     * NEVER applied to `entity_object` results, for the reason the main projection is exempt plus
     * one specific to this one. The main reason transfers directly: an entity object's fields
     * round-trip through `GenerateSaveSQL`, which reads EVERY `IsSPParameter` field's value rather
     * than only dirty ones, so a withheld `ChangesDescription` would be written back as a real
     * NULL and a narrowed `ChangesJSON` as the narrowed payload — destroying audit history instead
     * of merely hiding it. Record Changes rows genuinely are saved through the entity layer
     * (replay writes `Status`/`ErrorLog`, users write `Comments`), so this is not hypothetical.
     * The additional reason is that the exemption cannot become a hole: the GraphQL RunView
     * resolver coerces `entity_object` to `simple` on the wire, so an `entity_object` Record
     * Changes result is by construction server-internal — and server-internal code holding full
     * values in memory is the documented trust boundary (FLS guide §3.4), exactly as for
     * encrypted fields.
     */
    protected ApplyRecordChangeFieldSecurityProjection<T>(rows: T[], params: RunViewParams, contextUser?: UserInfo): T[] {
        if (!rows?.length || !contextUser || params.ResultType === 'entity_object') {
            return rows;
        }
        const entity = this.ResolveRunViewEntitySync(params);
        if (entity && !RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entity)) {
            return rows;
        }
        // An entity that does not resolve here (a ViewID/ViewName-only request) may be Record
        // Changes. The projector decides per row from the row's own EntityID and fails closed on a
        // row without one; rows that carry no payload column come back untouched.
        return new RecordChangeFieldSecurityProjector(this, contextUser).ProjectRows(rows);
    }

    /**
     * Returns true when a narrow `Fields` list on `MJ: Record Changes` selects a payload column
     * (`ChangesJSON`, `FullRecordJSON`, `ChangesDescription`) without `EntityID`, so the query must
     * fetch `EntityID` for per-row payload projection and then strip it back out.
     */
    private static needsRecordChangeEntityIDForProjection(
        entity: EntityInfo | null | undefined,
        fields: string[] | null | undefined
    ): boolean {
        if (!fields || fields.length === 0 || !RecordChangeFieldSecurityProjector.IsRecordChangesEntity(entity)) {
            return false;
        }
        const lower = new Set(fields.map(f => f.trim().toLowerCase()));
        if (lower.has(RecordChangeEntityIDField.toLowerCase())) {
            return false;
        }
        return RecordChangePayloadFields.some(f => lower.has(f.toLowerCase()));
    }

    /**
     * The entity a RunView targets, resolved with NO I/O — for gates that run on the result path,
     * where an async `RunView.GetEntityNameFromRunViewParams` (which issues a User Views query for
     * a bare `ViewID`) would be a query per result set.
     *
     * Covers the two shapes every caller in this repository uses: an explicit `EntityName`, and a
     * loaded `ViewEntity`. A request carrying only `ViewID`/`ViewName` with neither is not
     * resolvable here and returns undefined — the same shape `RunView`'s own row normalization
     * already declines to handle for the same reason, and the same one
     * {@link cacheDeniedForViewOnlyRequest} exists to fail closed for on the cache path.
     */
    protected ResolveRunViewEntitySync(params: RunViewParams): EntityInfo | undefined {
        if (params.EntityName) {
            return this.EntityByName(params.EntityName);
        }
        // Weak typing on ViewEntity is deliberate and pre-existing: this is MJCore, so it cannot
        // import the UserView subclass from core-entities without a circular dependency. Same
        // idiom as cacheDeniedForViewOnlyRequest and RunView.GetEntityNameFromRunViewParams.
        const viewEntityID = params.ViewEntity?.Get('EntityID');
        return typeof viewEntityID === 'string' ? this.EntityByID(viewEntityID) : undefined;
    }

    protected async PreRunView(params: RunViewParams, contextUser?: UserInfo): Promise<typeof this._preRunViewResultType> {
        const preViewStart = performance.now();

        // Resolve any PlatformSQL values to plain strings for the active platform
        this.ResolvePlatformSQLInParams(params);

        // Run registered PreRunView hooks (e.g., tenant filter injection)
        // Hooks run after PlatformSQL resolution so they see plain-string filters,
        // and before cache fingerprinting so injected filters affect the cache key.
        params = await this.RunPreRunViewHooks(params, contextUser);

        // A stored view's property values are worked out before the cache lookup, so the
        // fingerprint keys on them. After hooks, so a hook can set ServerProperties.
        await this.PrepareRunViewProperties(params, contextUser);

        // Field-level security: reject predicates referencing unreadable fields. Runs AFTER
        // hooks so injected filters are scanned too, and BEFORE the cache lookup so a rejected
        // request never consults (or warms) a cache slot.
        this.AssertPredicatesRespectFieldSecurity(params, contextUser);

        // Start telemetry tracking
        const telemetryStart = performance.now();
        // After ResolvePlatformSQLInParams, ExtraFilter/OrderBy are guaranteed to be strings
        const telemetryEventId = TelemetryManager.Instance.StartEvent(
            'RunView',
            'ProviderBase.RunView',
            {
                EntityName: params.EntityName,
                ViewID: params.ViewID,
                ViewName: params.ViewName,
                AlternateBaseView: GetEffectiveAlternateBaseViewName(params),
                ExtraFilter: params.ExtraFilter as string,
                OrderBy: params.OrderBy as string,
                ResultType: params.ResultType,
                MaxRows: params.MaxRows,
                StartRow: params.StartRow,
                // Pagination cursor (keyset) — included so consecutive pages of a sweep are
                // distinct fingerprints and not falsely flagged as a Duplicate RunView.
                AfterKey: params.AfterKey?.ToConcatenatedString(),
                CacheLocal: params.CacheLocal,
                _fromEngine: params._fromEngine,
                Exempt: params.Telemetry?.Exempt,
                ExemptReason: params.Telemetry?.Reason
            },
            contextUser?.ID
        );
        const telemetryTime = performance.now() - telemetryStart;

        // Entity status check
        const entityCheckStart = performance.now();
        await this.EntityStatusCheck(params, 'PreRunView', contextUser);
        const entityCheckTime = performance.now() - entityCheckStart;

        // Save the caller's original Fields request for post-cache filtering.
        // When widening happens (full-row read, a cache-eligible read on the server, explicit
        // CacheLocal: true, or entity_object), we fetch every field this user's permission class
        // may read so the cache entry is a superset for that class, and project the result back to
        // the caller's Fields. A narrow Fields read first checks any already-warm superset slot
        // (0-SQL hit). Only CacheLocal: false or BypassCache: true keep the caller's narrow SQL
        // projection on a miss, and then nothing is written to the cache.
        const entityLookupStart = performance.now();
        const rawCallerRequestedFields = params.Fields && params.Fields.length > 0
            ? params.Fields.map(f => f.trim().toLowerCase())
            : null; // null = caller wants all fields

        const entity = this.ResolveRunViewEntitySync(params) ?? null;
        if (entity) this.ResolveIncludeBinaryFields(params, entity);
        const projectedCallerFields = (rawCallerRequestedFields && entity)
            ? ProviderBase.UnionFieldsWithPrimaryKeys(rawCallerRequestedFields, entity)
            : rawCallerRequestedFields;
        const canReadFromCache = this.runViewCacheEligible(params);
        const willPopulateCache = this.shouldWidenAndPopulateCache(params) && (!this.hasNarrowFieldsOverride(params) || Boolean(entity));
        // entity_object ALWAYS widens, cache-eligible or not: a BaseEntity must hydrate from
        // every column it is entitled to, or it round-trips partial state into a save.
        const widenForEntityObject = params.ResultType === 'entity_object';
        const entityLookupTime = performance.now() - entityLookupStart;

        // Check local cache FIRST if enabled (before any cache-miss Fields widening)
        const cacheCheckStart = performance.now();
        let cacheStatus: 'hit' | 'miss' | 'disabled' | 'expired' = 'disabled';
        let cachedResult: RunViewResult | undefined;
        let fingerprint: string | undefined;

        // SECURITY (S31): the cache-hit path returns BEFORE the DB provider's read-permission
        // gate (CheckUserReadPermissions), so a user lacking CanRead on the entity must not be
        // allowed to consult the shared cache — it would leak rows a permitted user warmed. When
        // we can affirmatively determine the user lacks read permission, skip the cache and fall
        // through to the normal path, which denies with the proper error. Unknown user/entity →
        // unchanged behavior (the DB path handles null-user semantics).
        // S31b closes the view-only variant: a ViewID/ViewName-only request never resolves an
        // entity above, so the entity-keyed gate is disarmed — cacheDeniedForViewOnlyRequest
        // fails closed (or resolves ViewEntity synchronously) to plug that hole.
        const cacheReadDenied =
            (!!entity && !!contextUser && !(entity.GetUserPermisions(contextUser)?.CanRead ?? false)) ||
            this.cacheDeniedForViewOnlyRequest(params, contextUser);

        if (canReadFromCache && !cacheReadDenied && LocalCacheManager.Instance.IsInitialized) {
            await this.PrepareRunViewCache(params, contextUser);
            fingerprint = this.ComputeRunViewCacheFingerprint(params, contextUser);
            const cached = await LocalCacheManager.Instance.GetRunViewResult(fingerprint);
            if (cached) {
                // These rows are the cache's shared, deep-frozen objects — the runtime freeze is
                // what stops a consumer from corrupting the cache. Anything that needs to
                // transform them must map onto copies.
                // Materialize any encrypted fields stored as ciphertext at rest before projection.
                let results = await this.MaterializeCachedRowsForCaller(
                    cached.results as Record<string, unknown>[],
                    entity,
                    contextUser,
                    Boolean(params.PreserveRestrictedApiCiphertext),
                );
                // Field-level security MUST be applied here, not only in PostRunView: this path
                // RETURNS (see RunView) without ever calling PostRunView, and it is the exact
                // path a cross-user leak would run through. Slots are keyed by permission class,
                // but a slot can still be wider than its class (an entity_object fill selects
                // every column), and the caller's Fields list is unrelated to security.
                results = this.ApplyFieldSecurityProjection(results, params, contextUser);

                // Record Changes payload security runs BEFORE ProjectRowsToFields so the projector
                // can inspect each row's EntityID even when the caller requested narrow Fields.
                results = this.ApplyRecordChangeFieldSecurityProjection(results, params, contextUser);

                if (projectedCallerFields && params.ResultType !== 'entity_object') {
                    const shared = params.ReadOnlyColumnarResult ? FrozenViewProjection.Find(results, projectedCallerFields) : undefined;
                    results = shared ?? ProjectRowsToFields(results, projectedCallerFields);
                }

                // Reconstruct RunViewResult from cached data
                cachedResult = {
                    Success: true,
                    Results: results,
                    RowCount: results.length,
                    TotalRowCount: cached.totalRowCount ?? results.length,
                    ExecutionTime: 0, // Cached, no execution time
                    ErrorMessage: '',
                    UserViewRunID: '',
                    // Order-insensitive aggHash means this slot may have been warmed with a
                    // different Aggregates[] order — remap to THIS caller's requested order.
                    AggregateResults: LocalCacheManager.Instance.ReorderAggregateResultsToRequest(cached.aggregateResults, params.Aggregates)
                };
                cacheStatus = 'hit';
                this.logDeprecatedAlternateBaseViewIfAny(params, 'PreRunView');
                if (!params.CacheLocal && this.TrustLocalCacheCompletely) {
                    LogStatusEx({ message: `  ✅ [Server Cache HIT] RunView "${params.EntityName || params.ViewName || 'unknown'}" — ${results.length} rows served from server cache (no DB query)`, verboseOnly: true });
                }
            } else {
                cacheStatus = 'miss';
            }
        }

        // On cache MISS (or uninitialized cache), widen Fields ONLY when populating a superset
        // cache slot or materializing full BaseEntity objects. For narrow Record Changes queries
        // that request payload columns without EntityID, include EntityID for per-row projection
        // and strip it back out in PostRunView.
        let callerRequestedFieldsForPost: string[] | null = null;
        if (cacheStatus !== 'hit' && entity && (willPopulateCache || widenForEntityObject)) {
            params.Fields = this.ComputeRunViewFetchFields(entity, params);
            if (willPopulateCache && projectedCallerFields) {
                callerRequestedFieldsForPost = projectedCallerFields;
            }
        } else if (
            cacheStatus !== 'hit'
            && params.ResultType !== 'entity_object'
            && ProviderBase.needsRecordChangeEntityIDForProjection(entity ?? this.ResolveRunViewEntitySync(params), params.Fields)
        ) {
            params.Fields = [...params.Fields!, RecordChangeEntityIDField];
            if (projectedCallerFields) {
                callerRequestedFieldsForPost = projectedCallerFields;
            }
        }
        const cacheCheckTime = performance.now() - cacheCheckStart;

        const totalPreTime = performance.now() - preViewStart;
        if (totalPreTime > 50) {
            LogStatusEx({ message: `[PERF-PRE] PreRunView ${params.EntityName}: ${totalPreTime.toFixed(1)}ms (telemetry=${telemetryTime.toFixed(1)}ms, entityCheck=${entityCheckTime.toFixed(1)}ms, entityLookup=${entityLookupTime.toFixed(1)}ms, cache=${cacheCheckTime.toFixed(1)}ms)`, verboseOnly: true });
        }

        return {
            telemetryEventId,
            cacheStatus,
            cachedResult,
            fingerprint,
            // Only non-null when params.Fields was actually widened for cache population — tells
            // PostRunView to project cache-miss DB results back to the caller's shape
            callerRequestedFields: callerRequestedFieldsForPost,
            populateCache: willPopulateCache,
            effectiveParams: params,
        };
    }

    /**
     * Pre-processing hook for RunViews (batch).
     * Handles telemetry, validation, and cache lookup for multiple views.
     * A view the field-security predicate gate refuses is left out of every later stage and
     * reported in `refusedResults`; the cache status describes the admitted views only.
     * @param params - Array of view parameters
     * @param contextUser - Optional user context
     * @returns Pre-processing result with cache status for each admitted view
     */
    protected async PreRunViews(params: RunViewParams[], contextUser?: UserInfo): Promise<typeof this._preRunViewsResultType> {
        // Resolve any PlatformSQL values to plain strings for the active platform
        for (const p of params) {
            this.ResolvePlatformSQLInParams(p);
        }

        // Run registered PreRunView hooks on each param in the batch, then the field-security
        // predicate gate (after the hooks, so injected filters are scanned too).
        const refusedResults = await this.runBatchHooksAndPredicateGate(params, contextUser);

        // Start telemetry tracking for batch operation
        const fromEngine = params.some(p => p._fromEngine);
        const telemetryEventId = TelemetryManager.Instance.StartEvent(
            'RunView',
            'ProviderBase.RunViews',
            {
                BatchSize: params.length,
                // '' placeholder (NOT .filter(Boolean)) for a view identified only by ViewEntity:
                // Entities must stay index-parallel to Filters/OrderBys/StartRows/AfterKeys or the
                // fingerprint attributes one view's filter/cursor to the next named entity.
                // generateRunViewFingerprint skips falsy entries without disturbing the indexes.
                Entities: params.map(p => p.EntityName || p.ViewName || p.ViewID || ''),
                // Per-view filter/orderBy parallel to Entities so the telemetry fingerprint can
                // tell apart two batches over the same entity set but with different filters.
                Filters: params.map(p => p.ExtraFilter as string | undefined),
                OrderBys: params.map(p => p.OrderBy as string | undefined),
                // Per-view pagination cursors, also parallel to Entities. Every page of a sweep
                // shares the same entity+filter+orderBy and differs only here, so without these
                // the pages collapse onto one fingerprint and the Duplicate analyzer fires from
                // page 2 on. This path carries single RunViews too: RunView() delegates to
                // RunViews([params]) whenever BypassCache or AfterKey is set (and always on the
                // client), which is exactly what a keyset sweep does on every page.
                StartRows: params.map(p => p.StartRow),
                AfterKeys: params.map(p => p.AfterKey?.ToConcatenatedString()),
                AlternateBaseViews: params.map(p => GetEffectiveAlternateBaseViewName(p)),
                // Exemption was threaded through the DEPRECATED batch twin but not this one, so
                // RunViewParams.Telemetry.Exempt was silently ineffective for every batch RunView —
                // and, because RunView() delegates here whenever BypassCache or AfterKey is set,
                // for those single reads too. A caller marking an intentional repeat got warned
                // anyway, with no indication their exemption had been dropped.
                //
                // Exempt only when EVERY view in the batch is exempt: a batch is one telemetry
                // event, so exempting it on the strength of one member would silently suppress
                // findings about the others.
                Exempt: params.length > 0 && params.every(p => p.Telemetry?.Exempt),
                ExemptReason: params.find(p => p.Telemetry?.Reason)?.Telemetry?.Reason,
                _fromEngine: fromEngine
            },
            contextUser?.ID
        );

        // A refused view never reaches a cache lookup, the smart cache check or the database.
        const admitted = refusedResults ? params.filter((_, i) => !refusedResults.has(i)) : params;
        const preResult = await this.lookUpAdmittedViews(admitted, telemetryEventId, contextUser);
        return refusedResults ? { ...preResult, refusedResults } : preResult;
    }

    /**
     * Runs each view's PreRunView hooks, replacing `params[i]` with the hooked params, then the
     * field-security predicate gate — the same contract as the single-view path, except that a
     * refusal fails only its own view: it becomes that view's `Success: false` result, carrying
     * the refusal's ambiguous message, so the views batched with it still run. A batch is often
     * several independent reads (a dashboard's panels), and one unreadable column in one of them
     * must not blank the rest; the refusal is still reported, at the refused view's index. Any
     * other error from the gate is thrown and fails the batch.
     * @returns The refused views' results keyed by batch index, or `undefined` when none was refused.
     */
    private async runBatchHooksAndPredicateGate(params: RunViewParams[], contextUser?: UserInfo): Promise<Map<number, RunViewResult> | undefined> {
        let refused: Map<number, RunViewResult> | undefined;
        if (LocalCacheManager.Instance.IsInitialized) {
            await this.PrepareRunViewCache(params, contextUser);
        }

        for (let i = 0; i < params.length; i++) {
            params[i] = await this.RunPreRunViewHooks(params[i], contextUser);
            await this.PrepareRunViewProperties(params[i], contextUser);
            try {
                this.AssertPredicatesRespectFieldSecurity(params[i], contextUser);
            } catch (error: unknown) {
                refused ??= new Map<number, RunViewResult>();
                refused.set(i, ProviderBase.fieldSecurityRefusalAsResult(error));
            }
        }
        return refused;
    }

    /** `error` as a failed view result when it is a field-security refusal; otherwise rethrows it. */
    protected static fieldSecurityRefusalAsResult<T = unknown>(error: unknown): RunViewResult<T> {
        if (!(error instanceof Error) || (!(error instanceof FieldSecurityError) && error.name !== FieldSecurityError.ErrorName)) {
            throw error;
        }
        return MarkClientSafeRefusal<RunViewResult<T>>({ Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: error.message });
    }

    /**
     * The cache stage of PreRunViews for the views the predicate gate admitted. An empty batch
     * (every view refused) is reported as fully cached, so the pipeline returns without a
     * database call and still ends the batch's telemetry event.
     */
    private async lookUpAdmittedViews(params: RunViewParams[], telemetryEventId: string, contextUser?: UserInfo): Promise<typeof this._preRunViewsResultType> {
        if (params.length === 0) {
            return { telemetryEventId, allCached: true, cachedResults: [] };
        }
        // Client-side providers route any CacheLocal params through smart-cache-check:
        // a single batched GraphQL call sends fingerprints (hashes + counts) per view,
        // the server confirms current vs stale, and only stale views return data.
        // Server-side providers trust the cache completely and fall through to the
        // traditional flow which returns cached data immediately on hit.
        if (!this.TrustLocalCacheCompletely) {
            // The cache-check transport carries dynamic runs only, so a batch holding a run with view
            // properties takes the ordinary path, where the view and its properties reach the server.
            const useSmartCacheCheck = params.some(p => p.CacheLocal) && !params.some(ProviderBase.carriesViewProperties);
            if (useSmartCacheCheck && LocalCacheManager.Instance.IsInitialized) {
                return this.prepareSmartCacheCheckParams(params, telemetryEventId, contextUser);
            }
        }
        return this.lookUpBatchCache(params, telemetryEventId, contextUser);
    }

    /** The server's trusted-cache lookup for a batch: serves hits, and lists the misses to run. */
    private async lookUpBatchCache(params: RunViewParams[], telemetryEventId: string, contextUser?: UserInfo): Promise<typeof this._preRunViewsResultType> {
        // Traditional caching flow
        const cacheStatusMap = new Map<number, { status: 'hit' | 'miss' | 'disabled' | 'expired'; result?: RunViewResult }>();
        const callerFieldsMap = new Map<number, string[]>();
        const fingerprintMap = new Map<number, string>();
        const populateCacheSet = new Set<number>();
        const uncachedParams: RunViewParams[] = [];
        const cachedResults: (RunViewResult | null)[] = [];
        let allCached = true;

        if (LocalCacheManager.Instance.IsInitialized) {
            await this.PrepareRunViewCache(params, contextUser);
        }

        for (let i = 0; i < params.length; i++) {
            const param = params[i];

            // Entity status check
            await this.EntityStatusCheck(param, 'PreRunViews', contextUser);

            // Save caller's original Fields. Consult warm superset cache slots first (0-SQL hit),
            // and on cache miss widen Fields ONLY when populating a superset cache slot or
            // materializing BaseEntity instances.
            const rawCallerFields = param.Fields && param.Fields.length > 0
                ? param.Fields.map(f => f.trim().toLowerCase())
                : null;

            const batchEntity = this.ResolveRunViewEntitySync(param) ?? null;
            if (batchEntity) this.ResolveIncludeBinaryFields(param, batchEntity);
            const projectedCallerFields = (rawCallerFields && batchEntity)
                ? ProviderBase.UnionFieldsWithPrimaryKeys(rawCallerFields, batchEntity)
                : rawCallerFields;
            const batchCanReadCache = this.runViewCacheEligible(param);
            const batchWillPopulateCache = this.shouldWidenAndPopulateCache(param) && (!this.hasNarrowFieldsOverride(param) || Boolean(batchEntity));
            // Same entity_object-always-widens rule as the single-view path above.
            const batchWidenForEntityObject = param.ResultType === 'entity_object';

            // Check local cache if enabled or if server trusts its cache completely
            // BypassCache skips cache entirely — used by maintenance actions querying for
            // records that were inserted via direct SQL (bypassing BaseEntity.Save())
            // SECURITY (S31): same read-permission gate as the single-RunView path — never serve
            // (or consult) the shared cache for a user who lacks CanRead on the entity; fall
            // through to the DB path, which denies with the proper error. S31b applies the same
            // view-only fail-closed gate for ViewID/ViewName-only requests (no resolvable entity).
            const batchCacheReadDenied =
                (!!batchEntity && !!contextUser && !(batchEntity.GetUserPermisions(contextUser)?.CanRead ?? false)) ||
                this.cacheDeniedForViewOnlyRequest(param, contextUser);

            if (batchCanReadCache && !batchCacheReadDenied && LocalCacheManager.Instance.IsInitialized) {
                const fingerprint = this.ComputeRunViewCacheFingerprint(param, contextUser);
                fingerprintMap.set(i, fingerprint);
                const cached = await LocalCacheManager.Instance.GetRunViewResult(fingerprint);
                if (cached) {
                    // Shared, deep-frozen cache rows — same contract as the single-view hit path.
                    let results = await this.MaterializeCachedRowsForCaller(
                        cached.results as Record<string, unknown>[],
                        batchEntity,
                        contextUser,
                        Boolean(param.PreserveRestrictedApiCiphertext),
                    );
                    // Field-level security on the batch cache-hit path — runs BEFORE
                    // ProjectRowsToFields so Record Changes payload projection sees each row's
                    // EntityID even when the caller requested narrow Fields.
                    results = this.ApplyFieldSecurityProjection(results, param, contextUser);
                    results = this.ApplyRecordChangeFieldSecurityProjection(results, param, contextUser);

                    if (projectedCallerFields && param.ResultType !== 'entity_object') {
                        const shared = param.ReadOnlyColumnarResult ? FrozenViewProjection.Find(results, projectedCallerFields) : undefined;
                        results = shared ?? ProjectRowsToFields(results, projectedCallerFields);
                        callerFieldsMap.set(i, projectedCallerFields);
                    }

                    const cachedViewResult: RunViewResult = {
                        Success: true,
                        Results: results,
                        RowCount: results.length,
                        TotalRowCount: cached.totalRowCount ?? results.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                        // Order-insensitive aggHash means this slot may have been warmed with a
                        // different Aggregates[] order — remap to THIS caller's requested order.
                        AggregateResults: LocalCacheManager.Instance.ReorderAggregateResultsToRequest(cached.aggregateResults, param.Aggregates)
                    };
                    // Entity transformation (`ResultType: 'entity_object'`) is deferred to
                    // TransformBatchRunViewResults in runAdmittedViewStages / PostRunViews so
                    // cache hits and DB misses participate together in two-phase sibling IS-A hydration.

                    this.logDeprecatedAlternateBaseViewIfAny(param, 'PreRunViews');
                    if (!param.CacheLocal && this.TrustLocalCacheCompletely) {
                        LogStatusEx({ message: `    ✅ [Server Cache HIT] RunViews "${param.EntityName || param.ViewName || 'unknown'}" — ${cached.results.length} rows served from server cache (no DB query)`, verboseOnly: true });
                    }
                    LogStatusEx({ message: `    ✅ [Cache HIT] "${param.EntityName || param.ViewName || 'unknown'}" — ${cached.results.length} rows from cache`, verboseOnly: true });
                    cacheStatusMap.set(i, { status: 'hit', result: cachedViewResult });
                    cachedResults.push(cachedViewResult);
                    continue;
                }
                LogStatusEx({ message: `    🔍 [Cache MISS] "${param.EntityName || param.ViewName || 'unknown'}" — will query database`, verboseOnly: true });
                cacheStatusMap.set(i, { status: 'miss' });
            } else {
                cacheStatusMap.set(i, { status: 'disabled' });
            }

            if (batchWillPopulateCache) {
                populateCacheSet.add(i);
            }
            if (batchEntity && (batchWillPopulateCache || batchWidenForEntityObject)) {
                param.Fields = this.ComputeRunViewFetchFields(batchEntity, param);
                if (batchWillPopulateCache && projectedCallerFields) {
                    callerFieldsMap.set(i, projectedCallerFields);
                }
            } else if (
                param.ResultType !== 'entity_object'
                && ProviderBase.needsRecordChangeEntityIDForProjection(batchEntity ?? this.ResolveRunViewEntitySync(param), param.Fields)
            ) {
                param.Fields = [...param.Fields!, RecordChangeEntityIDField];
                if (projectedCallerFields) {
                    callerFieldsMap.set(i, projectedCallerFields);
                }
            }

            allCached = false;
            uncachedParams.push(param);
            cachedResults.push(null); // Placeholder for uncached
        }

        const hasCacheHits = cacheStatusMap.size > 0 && [...cacheStatusMap.values()].some(v => v.status === 'hit');
        return {
            telemetryEventId,
            allCached,
            cachedResults: allCached
                ? cachedResults.filter(r => r !== null) as RunViewResult[]
                : (hasCacheHits ? cachedResults as RunViewResult[] : undefined),
            uncachedParams: allCached ? undefined : uncachedParams,
            cacheStatusMap,
            callerFieldsMap: callerFieldsMap.size > 0 ? callerFieldsMap : undefined,
            fingerprintMap: fingerprintMap.size > 0 ? fingerprintMap : undefined,
            populateCacheSet,
        };
    }

    /**
     * Prepares smart cache check parameters for RunViews when CacheLocal is enabled.
     * Instead of returning cached data immediately, this builds params to send to the server
     * which will validate if the cache is current or return fresh data.
     */
    private async prepareSmartCacheCheckParams(
        params: RunViewParams[],
        telemetryEventId: string,
        contextUser?: UserInfo
    ): Promise<typeof this._preRunViewsResultType> {
        // Phase 1 — sync setup: entity status checks, entity_object Fields population,
        // and fingerprint computation. None of this touches storage; do it serially
        // so we have the full fingerprint list ready to issue ONE batched IDB read.
        const cacheable: { paramIndex: number; fingerprint: string }[] = [];
        if (LocalCacheManager.Instance.IsInitialized) {
            await this.PrepareRunViewCache(params, contextUser);
        }

        for (let i = 0; i < params.length; i++) {
            const param = params[i];
            await this.EntityStatusCheck(param, 'PreRunViews', contextUser);

            let entity: EntityInfo | undefined;
            if (param.ResultType === 'entity_object') {
                entity = this.EntityByName(param.EntityName);
                if (!entity) {
                    throw new Error(`Entity ${param.EntityName} not found in metadata`);
                }
                this.ResolveIncludeBinaryFields(param, entity);
            }

            // Gate on runViewCacheEligible (NOT raw param.CacheLocal): the smart-cache-check path is a
            // second, independent cache transport, and gating it on CacheLocal alone re-admits the exact
            // params runViewCacheEligible excludes — DataSource:'Materialized' (out-of-band refreshed, no
            // BaseEntity event), count_only, AfterKey, BypassCache, cache-disallowed entities. On a client
            // (!TrustLocalCacheCompletely) runViewCacheEligible already implies CacheLocal===true, so this is
            // strictly a tightening — normal cacheable slots are unaffected.
            //
            // Compute clientCacheFingerprint BEFORE widening param.Fields for entity_object so the
            // fingerprint sees the caller's original Fields (normalizing to `|f:*` in O(1) without
            // building a full-entity field Set or misclassifying entities with excluded binary columns).
            if (this.runViewCacheEligibleForWrite(param) && LocalCacheManager.Instance.IsInitialized) {
                cacheable.push({ paramIndex: i, fingerprint: this.clientCacheFingerprint(param) });
            }

            if (param.ResultType === 'entity_object' && entity) {
                param.Fields = this.ComputeRunViewFetchFields(entity, param);
            }
        }

        // Phase 2 — batched read: one IDB transaction (or one Redis MGET) returns
        // every cached entry's status (maxUpdatedAt + rowCount). Was previously N
        // serialized GetItem calls — for the 8-engine warm-load case this drops
        // from ~85 transactions to 1.
        const cacheMap = cacheable.length > 0
            ? await LocalCacheManager.Instance.GetRunViewResults(cacheable.map(c => c.fingerprint))
            : new Map<string, CachedRunViewResult | null>();

        // Phase 3 — assemble per-param cache check entries from the resolved map.
        const smartCacheCheckParams: RunViewWithCacheCheckParams[] = params.map(p => ({ params: p }));
        for (const { paramIndex, fingerprint } of cacheable) {
            const cached = cacheMap.get(fingerprint);
            if (cached) {
                smartCacheCheckParams[paramIndex].cacheStatus = {
                    maxUpdatedAt: cached.maxUpdatedAt,
                    rowCount: cached.rowCount,
                    // Lets the server answer "stale" when this user's columns changed but no row did.
                    fieldSecurityKey: this.ComputeFieldSecurityCacheStatusKey(params[paramIndex], contextUser),
                };
            }
        }

        return {
            telemetryEventId,
            allCached: false, // Don't return cached directly - let server validate
            useSmartCacheCheck: true,
            smartCacheCheckParams,
            cacheStatusMap: new Map(),
            preResolvedCache: cacheMap,
        };
    }

    /**
     * Executes the smart cache check flow for RunViews.
     * Calls RunViewsWithCacheCheck on the provider (if available) and processes the results,
     * using cached data for 'current' items and fresh data for 'stale' items.
     *
     * Optimized to process all results in parallel using Promise.all for cache lookups,
     * cache updates, and entity transformations.
     */
    private async executeSmartCacheCheck<T>(
        params: RunViewParams[],
        preResult: typeof this._preRunViewsResultType,
        contextUser?: UserInfo
    ): Promise<RunViewResult<T>[]> {
        // Cast to access RunViewsWithCacheCheck method
        const provider = this as unknown as { RunViewsWithCacheCheck: <U>(params: RunViewWithCacheCheckParams[], contextUser?: UserInfo) => Promise<RunViewsWithCacheCheckResponse<U>> };

        // Execute the smart cache check
        const response = await provider.RunViewsWithCacheCheck<T>(preResult.smartCacheCheckParams!, contextUser);

        if (!response.success) {
            // If the smart cache check failed, log and return empty results
            LogError(`SmartCacheCheck failed: ${response.errorMessage}`);
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                smartCacheCheck: true,
                success: false,
                errorMessage: response.errorMessage
            });
            return params.map(() => ({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: response.errorMessage || 'SmartCacheCheck failed',
                UserViewRunID: ''
            }));
        }

        // ── Reuse pre-resolved cache map from prepareSmartCacheCheckParams ──
        // prepareSmartCacheCheckParams already read all cacheable fingerprints from
        // LocalCacheManager in a single batched IDB transaction. Reuse that map directly
        // so 'current' entries don't trigger a second IDB transaction + JSON.parse pass.
        // Only query LocalCacheManager for any 'current' fingerprint not already present
        // in preResult.preResolvedCache (e.g., direct test invocations).
        const preResolvedCache = preResult.preResolvedCache
            ? new Map<string, CachedRunViewResult | null>(preResult.preResolvedCache)
            : new Map<string, CachedRunViewResult | null>();
        const missingFingerprints: string[] = [];
        for (const sr of response.results) {
            if (sr.status === 'current' && params[sr.viewIndex]) {
                const fp = this.clientCacheFingerprint(params[sr.viewIndex]);
                if (!preResolvedCache.has(fp)) {
                    missingFingerprints.push(fp);
                }
            }
        }
        if (missingFingerprints.length > 0) {
            const fetched = await LocalCacheManager.Instance.GetRunViewResults(missingFingerprints);
            for (const [k, v] of fetched) {
                preResolvedCache.set(k, v);
            }
        }

        // Pre-build index Map for server results lookup — avoids O(N^2) .find() scans below.
        const serverResultsByViewIndex = new Map<number, RunViewWithCacheCheckResult<T>>();
        if (response.results) {
            for (const r of response.results) {
                serverResultsByViewIndex.set(r.viewIndex, r);
            }
        }

        // Process all results in parallel — 'current' entries now read from the
        // pre-resolved map instead of issuing their own GetRunViewResult calls.
        const processingPromises = params.map((param, i) =>
            this.processSingleSmartCacheResult<T>(param, i, serverResultsByViewIndex.get(i), preResolvedCache, contextUser)
        );

        const processedResults = await Promise.all(processingPromises);
        const batchResults = processedResults.map(r => r.result);
        const alreadyTransformedIndices = new Set<number>();
        for (let i = 0; i < processedResults.length; i++) {
            if (processedResults[i].alreadyTransformed) {
                alreadyTransformedIndices.add(i);
            }
        }
        await this.TransformBatchRunViewResults(
            params,
            batchResults as RunViewResult[],
            alreadyTransformedIndices,
            undefined,
            contextUser
        );

        // Aggregate telemetry stats
        let cacheHits = 0;
        let cacheMisses = 0;
        for (const result of processedResults) {
            if (result.cacheHit) cacheHits++;
            if (result.cacheMiss) cacheMisses++;
        }

        // End telemetry
        TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
            smartCacheCheck: true,
            success: true,
            cacheHits,
            cacheMisses,
            batchSize: params.length
        });

        return batchResults;
    }

    /**
     * Processes a single smart cache check result.
     * Handles cache lookup for 'current' items and cache update for 'stale' items.
     *
     * @param preResolvedCache - Pre-resolved cache map produced by the batched
     *   `GetRunViewResults` call in `executeSmartCacheCheck`. Lookups for
     *   'current' items hit this map instead of issuing per-param IDB reads,
     *   amortizing IndexedDB transaction overhead across the whole batch.
     */
    private async processSingleSmartCacheResult<T>(
        param: RunViewParams,
        index: number,
        checkResult: RunViewWithCacheCheckResult<T> | undefined,
        preResolvedCache: Map<string, CachedRunViewResult | null>,
        contextUser?: UserInfo
    ): Promise<{ result: RunViewResult<T>; cacheHit: boolean; cacheMiss: boolean; alreadyTransformed?: boolean }> {
        if (!checkResult) {
            return {
                result: {
                    Success: false,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: 'No result returned from server',
                    UserViewRunID: ''
                },
                cacheHit: false,
                cacheMiss: false
            };
        }

        if (checkResult.status === 'current') {
            // Cache is current - use the pre-resolved cache entry from the batched read
            // (executeSmartCacheCheck reads all 'current' fingerprints in one IDB
            // transaction up front, so we don't pay per-param transaction overhead here).
            const fingerprint = this.clientCacheFingerprint(param);
            const cached = preResolvedCache.get(fingerprint) ?? null;

            if (cached) {
                const cachedResult: RunViewResult<T> = {
                    Success: true,
                    Results: cached.results as T[],
                    RowCount: cached.rowCount,
                    TotalRowCount: cached.totalRowCount ?? cached.rowCount,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                    // Order-insensitive aggHash means this slot may have been warmed with a
                    // different Aggregates[] order — remap to THIS caller's requested order.
                    AggregateResults: LocalCacheManager.Instance.ReorderAggregateResultsToRequest(cached.aggregateResults, param.Aggregates)
                };
                return { result: cachedResult, cacheHit: true, cacheMiss: false };
            } else {
                // Cache miss - shouldn't happen but handle gracefully
                return {
                    result: {
                        Success: false,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 0,
                        ErrorMessage: 'Cache marked current but no cached data found',
                        UserViewRunID: ''
                    },
                    cacheHit: false,
                    cacheMiss: false
                };
            }
        } else if (checkResult.status === 'differential') {
            // Cache is stale but we have differential data - merge with cached data
            const fingerprint = this.clientCacheFingerprint(param);

            // Every primary key column, in order. The server's `deletedRecordIDs` are the full
            // RecordChanges.RecordID segments (`F1|v1||F2|v2` for a composite key), and the merge
            // keys cached and updated rows the same way — so keying on the first column alone made
            // composite-key deletes never match and collapsed rows sharing that column. An entity the
            // server described but this provider cannot resolve is not merged: fall through to the
            // full refetch below rather than inventing an `ID` key.
            const entity = this.EntityByName(param.EntityName);
            const primaryKeyFieldNames = entity?.PrimaryKeys.map(pk => pk.Name) ?? [];
            if (primaryKeyFieldNames.length === 0) {
                LogError(`ProviderBase: server returned differential data for '${param.EntityName}' but the entity is not in this provider's metadata — refetching in full.`);
            }

            // Apply differential update to cache (runViewCacheEligible, not raw CacheLocal — see the
            // cacheable-gate note in prepareSmartCacheCheckParams; keeps Materialized/count_only/etc. out).
            if (primaryKeyFieldNames.length > 0 && this.runViewCacheEligibleForWrite(param) && checkResult.differentialData && LocalCacheManager.Instance.IsInitialized) {
                const merged = await LocalCacheManager.Instance.ApplyDifferentialUpdate(
                    fingerprint,
                    param,
                    checkResult.differentialData.updatedRows,
                    checkResult.differentialData.deletedRecordIDs,
                    primaryKeyFieldNames,
                    checkResult.maxUpdatedAt || new Date().toISOString(),
                    checkResult.rowCount || 0,
                    checkResult.aggregateResults, // Pass fresh aggregate results (can't be differentially computed)
                    this
                );

                if (merged) {
                    const mergedResult: RunViewResult<T> = {
                        Success: true,
                        Results: merged.results as T[],
                        RowCount: merged.rowCount,
                        TotalRowCount: merged.totalRowCount ?? merged.rowCount,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                        // Include aggregate results - either fresh from server or from merged cache
                        AggregateResults: checkResult.aggregateResults || merged.aggregateResults
                    };
                    return { result: mergedResult, cacheHit: true, cacheMiss: false };
                }
            }

            // Differential merge declined → fall back to a FULL FETCH of this one param (B41).
            //
            // History, because this exact spot has burned us twice:
            //   - This used to THROW, inside a Promise.all over the batch, so ONE undecidable
            //     slot rejected the caller's entire RunViews call. "Decline" is a legitimate
            //     outcome (subset / aggregate / narrowing slots cannot be merged from a row
            //     delta), not corruption — so throwing was the wrong contract.
            //   - Returning null instead was attempted and REVERTED: the batch maps
            //     `r.result` straight to the caller, so null became the caller's RESULT.
            //
            // The only correct remedy is what a cache miss does anyway: fetch in full. The
            // declined slot was already invalidated by ApplyDifferentialUpdate, and because
            // fallbackParam sets CacheLocal:false + BypassCache:true (so the refetch takes the
            // plain path and cannot re-enter the smart-cache transport), PostRunViews does not
            // write to LocalCacheManager — so we repopulate the slot explicitly here.
            LogStatusEx({ message: `Differential merge declined for '${param.EntityName}' — refetching in full.`, verboseOnly: true });
            const fallbackParam: RunViewParams = { ...param, CacheLocal: false, BypassCache: true };
            const freshFetch = await (this as unknown as IRunViewProvider).RunView<T>(fallbackParam, contextUser);
            if (this.runViewCacheEligibleForWrite(param) && freshFetch.Success && LocalCacheManager.Instance.IsInitialized) {
                const plainRows = (freshFetch.Results || []).map(row =>
                    row && typeof (row as { GetAll?: unknown }).GetAll === 'function'
                        ? (row as unknown as { GetAll(): Record<string, unknown> }).GetAll()
                        : row
                );
                const maxUpdatedAt = checkResult.maxUpdatedAt || this.extractMaxUpdatedAt(plainRows) || '';
                if (maxUpdatedAt) {
                    LocalCacheManager.Instance.SetRunViewResult(
                        fingerprint,
                        param,
                        plainRows,
                        maxUpdatedAt,
                        freshFetch.AggregateResults ?? checkResult.aggregateResults,
                        freshFetch.TotalRowCount ?? checkResult.rowCount,
                        this
                    ).catch(e => LogError(`Failed to update cache after differential fallback: ${e}`));
                }
            }
            return { result: freshFetch, cacheHit: false, cacheMiss: true, alreadyTransformed: true };
        } else if (checkResult.status === 'stale') {
            // Cache is stale - use fresh data and update cache (entity doesn't support differential)
            const staleResults = checkResult.results || [];
            const freshResult: RunViewResult<T> = {
                Success: true,
                Results: staleResults,
                RowCount: staleResults.length,
                TotalRowCount: checkResult.rowCount || staleResults.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
                AggregateResults: checkResult.aggregateResults // Include fresh aggregate results
            };

            // Update the local cache with fresh data (don't await - fire and forget for performance).
            // runViewCacheEligible, not raw CacheLocal — see the cacheable-gate note; a first-time
            // Materialized read reaches this 'stale' branch with fresh data and would otherwise be cached.
            if (this.runViewCacheEligibleForWrite(param) && checkResult.maxUpdatedAt && LocalCacheManager.Instance.IsInitialized) {
                const fingerprint = this.clientCacheFingerprint(param);
                // Note: We don't await here to avoid blocking the response
                // Cache update happens in background
                LocalCacheManager.Instance.SetRunViewResult(
                    fingerprint,
                    param,
                    checkResult.results || [],
                    checkResult.maxUpdatedAt,
                    checkResult.aggregateResults, // Include aggregate results in cache
                    checkResult.rowCount,
                    this
                ).catch(e => LogError(`Failed to update cache: ${e}`));
            }

            return { result: freshResult, cacheHit: false, cacheMiss: true };
        } else {
            const failure: RunViewResult<T> = {
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: checkResult.errorMessage || 'Unknown error',
                UserViewRunID: ''
            };
            return {
                result: IsClientSafeRefusal(checkResult) ? MarkClientSafeRefusal(failure) : failure,
                cacheHit: false,
                cacheMiss: false
            };
        }
    }

    /**
     * Pre-processing hook for RunQuery.
     * Handles telemetry and cache lookup.
     * @param params - The query parameters
     * @param contextUser - Optional user context
     * @returns Pre-processing result with cache status and optional cached result
     */
    protected async PreRunQuery(params: RunQueryParams, contextUser?: UserInfo): Promise<typeof this._preRunQueryResultType> {
        // Start telemetry tracking
        const telemetryEventId = TelemetryManager.Instance.StartEvent(
            'RunQuery',
            'ProviderBase.RunQuery',
            {
                QueryID: params.QueryID,
                QueryName: params.QueryName,
                CategoryPath: params.CategoryPath,
                CategoryID: params.CategoryID,
                MaxRows: params.MaxRows,
                StartRow: params.StartRow,
                HasParameters: params.Parameters ? Object.keys(params.Parameters).length > 0 : false
            },
            contextUser?.ID
        );

        // Query caching is handled internally by the provider's query cache mechanism
        // We just return the telemetry info here - actual cache check happens in InternalRunQuery
        return {
            telemetryEventId,
            cacheStatus: 'disabled', // Query caching is handled differently
            cachedResult: undefined,
            fingerprint: undefined
        };
    }

    /**
     * Pre-processing hook for RunQueries (batch).
     * Handles telemetry for batch query operations.
     * @param params - Array of query parameters
     * @param contextUser - Optional user context
     * @returns Pre-processing result
     */
    protected async PreRunQueries(params: RunQueryParams[], contextUser?: UserInfo): Promise<typeof this._preRunQueriesResultType> {
        // Start telemetry tracking for batch operation
        const telemetryEventId = TelemetryManager.Instance.StartEvent(
            'RunQuery',
            'ProviderBase.RunQueries',
            {
                BatchSize: params.length,
                Queries: params.map(p => p.QueryName || p.QueryID).filter(Boolean)
            },
            contextUser?.ID
        );

        // Query caching is handled internally by each query execution
        return {
            telemetryEventId,
            allCached: false,
            cachedResults: undefined,
            uncachedParams: params,
            cacheStatusMap: undefined
        };
    }

    // ========================================================================
    // POST-PROCESSING HOOKS
    // ========================================================================

    /**
     * Post-processing hook for RunView.
     * Handles result transformation, cache storage, and telemetry end.
     * @param result - The view result
     * @param params - The view parameters
     * @param preResult - The pre-processing result
     * @param contextUser - Optional user context
     */
    /**
     * Hook allowing server database providers to substitute pre-decryption (ciphertext-preserving)
     * rows before storing view results in {@link LocalCacheManager} / Redis, ensuring decrypted
     * plaintext secrets are never persisted in local or shared caches.
     *
     * Client-side providers inherit this default identity implementation.
     */
    protected PrepareRowsForCacheStorage(rows: unknown[], _entityInfo?: EntityInfo): unknown[] {
        return rows;
    }

    /**
     * Hook allowing server database providers to decrypt ciphertext-at-rest rows retrieved from
     * {@link LocalCacheManager} for in-process callers (or selectively preserve restricted
     * ciphertext when `preserveRestrictedApiCiphertext` is `true`).
     *
     * Client-side providers inherit this default identity implementation.
     */
    protected async MaterializeCachedRowsForCaller(
        rows: Record<string, unknown>[],
        _entityInfo?: EntityInfo,
        _contextUser?: UserInfo,
        _preserveRestrictedApiCiphertext?: boolean,
    ): Promise<Record<string, unknown>[]> {
        return rows;
    }

    protected async PostRunView(
        result: RunViewResult,
        params: RunViewParams,
        preResult: typeof this._preRunViewResultType,
        contextUser?: UserInfo
    ): Promise<void> {
        // Store in local cache BEFORE entity transformation — the cache needs
        // plain JSON-serializable objects. BaseEntity objects contain RxJS Subjects
        // with circular subscriber references that break JSON.stringify.
        // On cache read, TransformSimpleObjectToEntityObject is called to restore
        // entity objects when ResultType === 'entity_object'.
        // preResult.populateCache records PreRunView's widening decision so narrow Fields
        // queries (without CacheLocal: true) never poison the Fields-agnostic superset slot.
        const resolvedEntity = this.resolveEntityForRunViewParams(params);
        const shouldPopulateSlot = preResult.populateCache ?? this.shouldWidenAndPopulateCache(params);
        if (shouldPopulateSlot && result.Success && preResult.fingerprint && LocalCacheManager.Instance.IsInitialized) {
            const maxUpdatedAt = this.extractMaxUpdatedAt(result.Results);
            await LocalCacheManager.Instance.SetRunViewResult(
                preResult.fingerprint,
                params,
                this.PrepareRowsForCacheStorage(result.Results, resolvedEntity),
                maxUpdatedAt,
                result.AggregateResults,
                result.TotalRowCount,
                this
            );
        } else if (this.shouldAutoCache(params, result, contextUser)) {
            // Server-side auto-cache: small, unfiltered, unsorted results are
            // automatically cached even without explicit CacheLocal. These are
            // safe for in-place upsert on entity changes (no filter to evaluate).
            if (!preResult.fingerprint) {
                await this.PrepareRunViewCache(params, contextUser);
            }
            const fingerprint = preResult.fingerprint || this.ComputeRunViewCacheFingerprint(params, contextUser);
            const maxUpdatedAt = this.extractMaxUpdatedAt(result.Results);
            await LocalCacheManager.Instance.SetRunViewResult(
                fingerprint,
                params,
                this.PrepareRowsForCacheStorage(result.Results, resolvedEntity),
                maxUpdatedAt,
                result.AggregateResults,
                result.TotalRowCount,
                this
            );
            LogStatusEx({ message: `  📦 [Auto-Cache] RunView "${params.EntityName || params.ViewName || 'unknown'}" — ${result.Results.length} rows auto-cached (small + unfiltered)`, verboseOnly: true });
        }

        // Field-level security on the cache-MISS path (the hit path is enforced in PreRunView,
        // which returns before this hook ever runs). Runs AFTER the cache write above and BEFORE
        // ProjectRowsToFields so Record Changes payload projection sees each row's EntityID even
        // when the caller requested narrow Fields.
        if (result.Success) {
            result.Results = this.ApplyFieldSecurityProjection(result.Results, params, contextUser);
            result.Results = this.ApplyRecordChangeFieldSecurityProjection(result.Results, params, contextUser);
        }

        // Project cache-miss DB results back down to the caller's originally requested
        // fields. Must run AFTER the cache writes (cache keeps the superset) and AFTER Record
        // Changes payload projection (which needs EntityID), and only for plain-object results.
        if (result.Success && preResult.callerRequestedFields && params.ResultType !== 'entity_object') {
            result.Results = ProjectRowsToFields(result.Results, preResult.callerRequestedFields);
        }

        // Transform the result set into BaseEntity-derived objects, if needed
        await this.TransformSimpleObjectToEntityObject(params, result, contextUser);

        // Run registered PostRunView hooks (e.g., data masking, audit logging).
        //
        // A hook may RETURN a replacement result rather than mutating the one it was handed —
        // that is what `PostRunViewHook`'s signature promises, and it is the only option left
        // now that cached rows are frozen. Reassigning the local `result` would drop it on the
        // floor, because RunView returns the reference IT holds. Copy the replacement's fields
        // onto that reference instead, so the caller observes the hook's changes without
        // PostRunView having to change its return type (which would break external
        // subclasses that override it).
        const hooked = await this.RunPostRunViewHooks(params, result, contextUser);
        if (hooked && hooked !== result) {
            Object.assign(result, hooked);
        }

        // Register OnDataChanged callback if provided and we have a fingerprint
        if (params.OnDataChanged && preResult.fingerprint) {
            result.Unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
                preResult.fingerprint,
                params.OnDataChanged
            );
        }

        // End telemetry tracking with cache miss info
        if (preResult.telemetryEventId) {
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: false,
                cacheStatus: preResult.cacheStatus,
                resultCount: result.Results?.length ?? 0,
                success: result.Success
            });
        }
    }

    /**
     * Post-processing hook for RunViews (batch).
     * Handles result transformation, cache storage, and telemetry end.
     * @param results - Array of view results
     * @param params - Array of view parameters
     * @param preResult - The pre-processing result
     * @param contextUser - Optional user context
     */
    protected async PostRunViews(
        results: RunViewResult[],
        params: RunViewParams[],
        preResult: typeof this._preRunViewsResultType,
        contextUser?: UserInfo
    ): Promise<void> {
        // Store in local cache BEFORE entity transformation — the cache needs
        // plain JSON-serializable objects. BaseEntity objects contain RxJS Subjects
        // with circular subscriber references that break JSON.stringify.
        const cachePromises: Promise<void>[] = [];
        for (let i = 0; i < results.length; i++) {
            // Skip results that came from cache hits — they're already cached and
            // already transformed to entity objects (would break JSON.stringify).
            const cacheInfo = preResult.cacheStatusMap?.get(i);
            if (cacheInfo?.status === 'hit') {
                continue;
            }

            // Only write widened rows into a Fields-agnostic slot. Match PreRunViews even
            // for providers that return no population map.
            const shouldPopulateBatchSlot = preResult.populateCacheSet
                ? preResult.populateCacheSet.has(i)
                : this.shouldWidenAndPopulateCache(params[i]);
            const writeSlot = shouldPopulateBatchSlot && results[i].Success && LocalCacheManager.Instance.IsInitialized;
            const autoCache = !writeSlot && this.shouldAutoCache(params[i], results[i], contextUser);
            if (!writeSlot && !autoCache && !params[i].OnDataChanged) {
                continue;
            }

            // The fingerprint includes the row filter. Reuse it when available and only
            // construct a missing key if a writer or a change subscriber needs it.
            if (!preResult.fingerprintMap?.has(i) && (writeSlot || autoCache)) {
                await this.PrepareRunViewCache(params[i], contextUser);
            }
            const fingerprint = preResult.fingerprintMap?.get(i)
                ?? this.ComputeRunViewCacheFingerprint(params[i], contextUser);
            if (writeSlot || autoCache) {
                const itemEntity = this.resolveEntityForRunViewParams(params[i]);
                const maxUpdatedAt = this.extractMaxUpdatedAt(results[i].Results);
                cachePromises.push(LocalCacheManager.Instance.SetRunViewResult(
                    fingerprint,
                    params[i],
                    this.PrepareRowsForCacheStorage(results[i].Results, itemEntity),
                    maxUpdatedAt,
                    results[i].AggregateResults,
                    results[i].TotalRowCount,
                    this
                ));
                if (autoCache) {
                    LogStatusEx({ message: `    📦 [Auto-Cache] RunViews "${params[i].EntityName || params[i].ViewName || 'unknown'}" — ${results[i].Results.length} rows auto-cached (small + unfiltered)`, verboseOnly: true });
                }
            }

            // Register OnDataChanged callback if provided
            if (params[i].OnDataChanged && fingerprint) {
                results[i].Unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
                    fingerprint,
                    params[i].OnDataChanged
                );
            }
        }
        await Promise.all(cachePromises);

        // Field-level security on the batch cache-MISS results. Runs BEFORE ProjectRowsToFields so
        // Record Changes payload projection sees each row's EntityID even when the caller requested
        // narrow Fields. Cache hits are skipped because PreRunViews already projected them.
        for (let i = 0; i < results.length; i++) {
            if (preResult.cacheStatusMap?.get(i)?.status === 'hit' || !results[i].Success) {
                continue;
            }
            results[i].Results = this.ApplyFieldSecurityProjection(results[i].Results, params[i], contextUser);
            results[i].Results = this.ApplyRecordChangeFieldSecurityProjection(results[i].Results, params[i], contextUser);
        }

        // Project cache-miss DB results back down to each caller's originally requested fields.
        // Skip hits (already projected) and entity_object results (need all fields).
        if (preResult.callerFieldsMap) {
            for (let i = 0; i < results.length; i++) {
                const cacheInfo = preResult.cacheStatusMap?.get(i);
                if (cacheInfo?.status === 'hit') {
                    continue;
                }
                const callerFields = preResult.callerFieldsMap.get(i);
                if (callerFields && results[i].Success && params[i].ResultType !== 'entity_object') {
                    results[i].Results = ProjectRowsToFields(results[i].Results, callerFields);
                }
            }
        }

        // Transform results (both cache hits and DB misses) to entity objects AFTER caching plain objects.
        await this.TransformBatchRunViewResults(
            params,
            results,
            undefined,
            preResult.callerFieldsMap,
            contextUser
        );

        // Run registered PostRunView hooks on each result in the batch
        for (let i = 0; i < results.length; i++) {
            results[i] = await this.RunPostRunViewHooks(params[i], results[i], contextUser);
        }

        // End telemetry tracking with batch info
        if (preResult.telemetryEventId) {
            const totalResults = results.reduce((sum, r) => sum + (r.Results?.length ?? 0), 0);
            const cachedCount = preResult.cacheStatusMap
                ? [...preResult.cacheStatusMap.values()].filter(s => s.status === 'hit').length
                : 0;
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: false,
                allCached: false,
                batchSize: params.length,
                cachedCount,
                fetchedCount: params.length - cachedCount,
                totalResultCount: totalResults
            });
        }
    }

    /**
     * Works out a stored view's property values ({@link RunViewParams.Properties},
     * {@link RunViewParams.ServerProperties}, and each property's default) before the run's cache
     * lookup, so the result-cache fingerprint keys on the values the run will actually use. Called
     * on the run's own params copy, after the PreRunView hooks. Must never throw: a run whose
     * properties would be refused is left for the provider's run path to refuse with its message.
     *
     * Does nothing here. A database provider, which resolves token defaults on the server, overrides it.
     */
    protected async PrepareRunViewProperties(_params: RunViewParams, _contextUser?: UserInfo): Promise<void> {
        // The client sends Properties as they are; the server resolves them.
    }

    /**
     * Runs all registered PreRunView hooks against a single RunViewParams,
     * returning the (possibly mutated) params.
     *
     * Protected (not private) on purpose: any subclass pipeline that executes
     * view queries WITHOUT passing through PreRunView/PreRunViews — e.g. the
     * RunViewsWithCacheCheck smart-cache path in GenericDatabaseProvider —
     * MUST apply these hooks itself. Hooks are an enforcement seam (tenant
     * scoping middleware injects filters here); a query path that skips them
     * silently returns rows the hooked paths would have filtered out.
     */
    protected async RunPreRunViewHooks(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewParams> {
        const hooks = GetDataHooks<PreRunViewHook>('PreRunView');
        for (const hook of hooks) {
            params = await hook(params, contextUser, this);
        }
        return params;
    }

    /**
     * Runs all registered PostRunView hooks against a single result,
     * returning the (possibly mutated) result.
     *
     * Protected (not private) for the same reason as RunPreRunViewHooks above:
     * a subclass pipeline that returns view rows WITHOUT passing through
     * PostRunView/PostRunViews — e.g. the RunViewsWithCacheCheck smart-cache
     * path — MUST apply these hooks to the rows it returns. PostRunView is the
     * OUTPUT half of the enforcement seam (data masking / audit); a path that
     * skips it returns rows the hooked paths would have masked.
     */
    protected async RunPostRunViewHooks(params: RunViewParams, result: RunViewResult, contextUser?: UserInfo): Promise<RunViewResult> {
        const hooks = GetDataHooks<PostRunViewHook>('PostRunView');
        for (const hook of hooks) {
            result = await hook(params, result, contextUser, this);
        }
        return result;
    }

    /**
     * Applies the PostRunView hook chain to a result that was served from cache, mutating
     * `result` in place so the caller's reference reflects the chain's output.
     *
     * ## Why cache hits must run the hooks
     * PostRunView is the OUTPUT half of the enforcement seam (data masking / audit). Hooks
     * receive `contextUser`, so masking is PER-USER, while the cache slot is shared across
     * users — there is no correct way to apply masking once at write time on behalf of a
     * reader who has not arrived yet. A hit that skips the chain therefore returns rows the
     * miss path would have masked.
     *
     * This previously appeared to work by accident: PostRunView writes the cache BEFORE
     * running the hooks, so a hook that masked rows in place was writing through into the
     * cached objects — which both made later hits look masked and baked one user's masking
     * decision into a shared slot. Freeze-on-write removes that write-through, which is what
     * makes running the chain here necessary rather than merely tidier.
     *
     * ## Why mutating `result` in place is safe
     * Cache-hit results are FRESH wrapper objects built per hit by PreRunView/PreRunViews —
     * only `.Results` points at shared cache state. A hook that returns a replacement (the
     * required pattern now that rows are frozen) is copied onto that per-hit wrapper, so it
     * can never write back into the cache.
     *
     * ## Why the guard
     * `GetDataHooks` is a memoized store read (~30ns), but `await`-ing the async chain costs
     * a microtask (~750ns) — comparable to the entire cache lookup this rides on. The
     * overwhelmingly common case is zero registered hooks, so check first and skip the await.
     */
    protected async ApplyPostRunViewHooksToCacheHit(params: RunViewParams, result: RunViewResult, contextUser?: UserInfo): Promise<void> {
        if (GetDataHooks<PostRunViewHook>('PostRunView').length === 0) {
            return;
        }
        const hooked = await this.RunPostRunViewHooks(params, result, contextUser);
        if (hooked && hooked !== result) {
            Object.assign(result, hooked);
        }
    }

    /**
     * Post-processing hook for RunQuery.
     * Handles cache storage and telemetry end.
     * @param result - The query result
     * @param params - The query parameters
     * @param preResult - The pre-processing result
     * @param contextUser - Optional user context
     */
    protected async PostRunQuery(
        result: RunQueryResult,
        params: RunQueryParams,
        preResult: typeof this._preRunQueryResultType,
        contextUser?: UserInfo
    ): Promise<void> {
        // Query caching is handled internally by the provider

        // End telemetry tracking with cache miss info
        if (preResult.telemetryEventId) {
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: false,
                cacheStatus: preResult.cacheStatus,
                resultCount: result.Results?.length ?? 0,
                success: result.Success
            });
        }
    }

    /**
     * Post-processing hook for RunQueries (batch).
     * Handles telemetry end.
     * @param results - Array of query results
     * @param params - Array of query parameters
     * @param preResult - The pre-processing result
     * @param contextUser - Optional user context
     */
    protected async PostRunQueries(
        results: RunQueryResult[],
        params: RunQueryParams[],
        preResult: typeof this._preRunQueriesResultType,
        contextUser?: UserInfo
    ): Promise<void> {
        // Query caching is handled internally by each query execution

        // End telemetry tracking with batch info
        if (preResult.telemetryEventId) {
            const totalResults = results.reduce((sum, r) => sum + (r.Results?.length ?? 0), 0);
            const cachedCount = preResult.cacheStatusMap
                ? [...preResult.cacheStatusMap.values()].filter(s => s.status === 'hit').length
                : 0;
            TelemetryManager.Instance.EndEvent(preResult.telemetryEventId, {
                cacheHit: false,
                allCached: false,
                batchSize: params.length,
                cachedCount,
                fetchedCount: params.length - cachedCount,
                totalResultCount: totalResults
            });
        }
    }

    // ========================================================================
    // CACHE HELPERS
    // ========================================================================

    /**
     * Extracts the maximum __mj_UpdatedAt timestamp from a set of results.
     * This is used for cache freshness checking.
     * @param results - Array of result objects that may contain __mj_UpdatedAt
     * @returns ISO string of the max timestamp, or current time if none found
     */
    /**
     * Determines if a RunView result should be automatically cached on the
     * server side. Auto-caching is limited to small, unfiltered, unsorted
     * result sets that are safe for in-place upsert on entity changes.
     *
     * Criteria (all must be true):
     * - `TrustLocalCacheCompletely` is true (server-side only)
     * - `CacheLocal` is NOT already set (already handled by explicit path)
     * - `LocalCacheManager` is initialized
     * - Result was successful
     * - Result row count is at or below `ServerAutoCacheMaxRows`
     * - No `ExtraFilter` (empty or undefined)
     * - No `OrderBy` (empty or undefined)
     */
    /**
     * Checks whether server-side caching is allowed for the entity in the given RunViewParams.
     * Returns false for entities that have TrustServerCacheCompletely = false, or for
     * Record Changes which is always exempt (rows are created via raw SQL side-effects,
     * not BaseEntity.Save(), so cache invalidation events never fire).
     */
    protected IsServerCacheAllowedForEntity(params: RunViewParams): boolean {
        const entity = this.ResolveRunViewEntitySync(params);
        // Fail closed on server/database providers (shared/Redis cache) whenever the target
        // entity cannot be deterministically resolved (e.g., a ViewID/ViewName-only call or
        // unknown entity): without EntityInfo we cannot enforce AllowCaching, PostRunView hooks,
        // Record Changes exemption, or RLS segmentation. Browser clients (Network, non-trusting)
        // may still check server-validated ViewID cache slots when EntityName is omitted.
        if (!entity) {
            if (params.ViewEntity || params.ViewID || params.ViewName) {
                return !this.TrustLocalCacheCompletely;
            }
            return this.Entities.length === 0;
        }

        // If caching is disabled for this entity (neither the per-entity flag nor the
        // schema-level config enables it), skip all cache operations.
        if (!LocalCacheManager.Instance.IsCachingEnabledForEntity(entity)) return false;

        // Always exempt Record Changes — rows are created via spCreateRecordChange_Internal
        // inside save SQL batches, never through BaseEntity.Save(), so the cache is never
        // invalidated by entity events. Even if TrustServerCacheCompletely is accidentally
        // set to true, we still skip caching for this entity.
        if (entity.Name === 'MJ: Record Changes') return false;

        // Same rationale for MATERIALIZED QUERY entities: their wrapper view (materialized_vw<CodeName>) is
        // rebuilt OUT-OF-BAND by the scheduled materialization refresh (a direct-SQL atomic table swap),
        // which fires no BaseEntity.Save event for this entity — so a cached read would be served the
        // pre-refresh snapshot indefinitely. Identify them by BOTH the CodeGen wrapper-view naming convention
        // AND the VirtualEntity flag (CodeGen mints these as virtual entities) — the conjunction avoids
        // over-matching a real, event-invalidated entity that merely happens to be named materialized_vw*.
        // (Base-view materializations reuse the SOURCE entity and are handled by the DataSource:'Materialized'
        // bypass in runViewCacheEligible; this covers the query-materialization Live-read path.)
        if (entity.VirtualEntity && entity.BaseView && entity.BaseView.toLowerCase().startsWith('materialized_vw')) return false;

        // External data-source entities (federated REST/SQL connectors) are never event-invalidated
        // and `LocalCacheManager.SetRunViewResult` skips them unless an explicit `ttlMs` is passed
        // (`PostRunView` never passes `ttlMs`), so treating them as server-cacheable only forces
        // wasted `Fields` widening and futile cache lookups.
        if (entity.ExternalDataSourceID) return false;

        // PostRunView-protected entities enforce per-caller ACL filtering inside PostRunView hooks
        // from sibling permission tables whose mutations never change this entity's table timestamps.
        if (IsPostRunViewProtectedEntity(entity.Name)) return false;

        return entity.TrustServerCacheCompletely !== false;
    }

    protected shouldAutoCache(params: RunViewParams, result: RunViewResult, contextUser?: UserInfo): boolean {
        if (!this.TrustLocalCacheCompletely) return false;
        if (params.CacheLocal) return false; // already handled
        // Same eligibility predicate as the main cache path — covers BypassCache,
        // AfterKey (keyset pages), count_only, cache-disallowed entities, and the
        // field-security entity_object exemption. An auto-cached keyset page or
        // count_only result would poison the entity+filter slot just like the
        // main-path variants of those bugs.
        if (!this.runViewCacheEligible(params)) return false;
        if (GetServerSecurityPredicates(params).length > 0) return false;
        if (this.hasNarrowFieldsOverride(params)) return false;
        if (!LocalCacheManager.Instance.IsInitialized) return false;
        if (!result.Success) return false;
        if (ProviderBase.ServerAutoCacheMaxRows <= 0) return false;
        if ((result.Results?.length ?? 0) > ProviderBase.ServerAutoCacheMaxRows) return false;

        // Only auto-cache unfiltered, unsorted queries — these are safe for
        // in-place upsert because LocalCacheManager doesn't need to evaluate
        // SQL predicates or sort expressions. AlternateBaseView queries apply
        // a canonical SQL WHERE/JOIN and must not be auto-cached as unfiltered.
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter.trim() : '';
        const orderBy = typeof params.OrderBy === 'string' ? params.OrderBy.trim() : '';
        if (filter.length > 0 || orderBy.length > 0) return false;
        if (GetEffectiveAlternateBaseViewName(params)) return false;
        if (Boolean(params.ViewID || params.ViewName || params.ViewEntity)) return false;

        return true;
    }

    protected extractMaxUpdatedAt(results: unknown[]): string {
        // Delegates so the RunView write path and the engine/slot path cannot drift apart: they
        // used to be two implementations with different fallback columns and different answers for
        // timestamp-less rows, which stamped the same rows differently depending on which funnel
        // wrote the slot.
        //
        // Empty string, never the current time, for empty or timestamp-less results: a clock value
        // would make such a slot perpetually "stale", since every check would see a new timestamp.
        return LocalCacheManager.MaxUpdatedAtOfRows(results) ?? '';
    }

    /**
     * Merges cached and fresh results for RunViews, maintaining original order.
     * @param preResult - The pre-processing result with cache info
     * @param freshResults - The fresh results from InternalRunViews
     * @returns Combined results in original order
     */
    protected mergeCachedAndFreshResults(
        preResult: typeof this._preRunViewsResultType,
        freshResults: RunViewResult[]
    ): RunViewResult[] {
        if (!preResult.cacheStatusMap) {
            return freshResults;
        }

        const merged: RunViewResult[] = [];
        let freshIndex = 0;

        for (let i = 0; i < preResult.cacheStatusMap.size; i++) {
            const cacheInfo = preResult.cacheStatusMap.get(i);
            if (cacheInfo?.status === 'hit' && cacheInfo.result) {
                merged.push(cacheInfo.result);
            } else {
                merged.push(freshResults[freshIndex++]);
            }
        }

        return merged;
    }

    /**
     * Merges cached and fresh results for RunQueries, maintaining original order.
     * @param preResult - The pre-processing result with cache info
     * @param freshResults - The fresh results from InternalRunQueries
     * @returns Combined results in original order
     */
    protected mergeQueryCachedAndFreshResults(
        preResult: typeof this._preRunQueriesResultType,
        freshResults: RunQueryResult[]
    ): RunQueryResult[] {
        if (!preResult.cacheStatusMap) {
            return freshResults;
        }

        const merged: RunQueryResult[] = [];
        let freshIndex = 0;

        for (let i = 0; i < preResult.cacheStatusMap.size; i++) {
            const cacheInfo = preResult.cacheStatusMap.get(i);
            if (cacheInfo?.status === 'hit' && cacheInfo.result) {
                merged.push(cacheInfo.result);
            } else {
                merged.push(freshResults[freshIndex++]);
            }
        }

        return merged;
    }

    // ========================================================================
    // LEGACY METHODS (kept for backward compatibility, will be removed)
    // ========================================================================

    /**
     * @deprecated Use PreRunView instead. This method is kept for backward compatibility.
     */
    protected async PreProcessRunView<T = any>(params: RunViewParams, contextUser?: UserInfo): Promise<void> {
        // Start telemetry tracking
        // Resolve PlatformSQL values before telemetry
        this.ResolvePlatformSQLInParams(params);
        const eventId = TelemetryManager.Instance.StartEvent(
            'RunView',
            'ProviderBase.RunView',
            {
                EntityName: params.EntityName,
                ViewID: params.ViewID,
                ViewName: params.ViewName,
                ExtraFilter: params.ExtraFilter as string,
                OrderBy: params.OrderBy as string,
                ResultType: params.ResultType,
                MaxRows: params.MaxRows,
                StartRow: params.StartRow,
                // Pagination cursor (keyset) — see PreRunView note: distinguishes sweep pages.
                AfterKey: params.AfterKey?.ToConcatenatedString(),
                _fromEngine: params._fromEngine,
                Exempt: params.Telemetry?.Exempt,
                ExemptReason: params.Telemetry?.Reason
            },
            contextUser?.ID
        );
        // Store on params object for retrieval in PostProcessRunView
        (params as Record<string, unknown>)._telemetryEventId = eventId;

        await this.EntityStatusCheck(params, 'PreProcessRunView', contextUser);

        // FIRST, if the resultType is entity_object, we need to run the view with ALL fields in the entity
        // so that we can get the data to populate the entity object with.
        if (params.ResultType === 'entity_object') {
            // we need to get the entity definition and then get all the fields for it
            const entity = this.EntityByName(params.EntityName);
            if (!entity)
                throw new Error(`Entity ${params.EntityName} not found in metadata`);
            // Override whatever was passed in with every field the entity object hydrates from.
            // Binary fields are included only when requested (ResolveIncludeBinaryFields); a
            // missing binary field hydrates as not-loaded and is never written back on Save.
            this.ResolveIncludeBinaryFields(params, entity);
            params.Fields = this.ComputeRunViewFetchFields(entity, params);
        }
    }

    /**
     * Base class post-processor that all sub-classes should call after they finish their RunView process
     * @param params
     * @param contextUser
     * @returns
     */
    protected async PostProcessRunView(result: RunViewResult, params: RunViewParams, contextUser?: UserInfo): Promise<void> {
        // Transform the result set into BaseEntity-derived objects, if needed
        await this.TransformSimpleObjectToEntityObject(params, result, contextUser);

        // End telemetry tracking
        const eventId = (params as Record<string, unknown>)._telemetryEventId as string | undefined;
        if (eventId) {
            TelemetryManager.Instance.EndEvent(eventId);
            delete (params as Record<string, unknown>)._telemetryEventId;
        }
    }

    /**
     * Base class implementation for handling pre-processing of RunViews() each sub-class should call this
     * within their RunViews() method implementation
     * @param params
     * @param contextUser
     * @returns
     */
    protected async PreProcessRunViews(params: RunViewParams[], contextUser?: UserInfo): Promise<void> {
        // Start telemetry tracking for batch operation
        const fromEngine = params.some(p => p._fromEngine);
        // A batch is exempt only when EVERY constituent view opts out — a mixed batch should still
        // be analyzed. Reason is taken from the first view that supplied one.
        const batchExempt = params.length > 0 && params.every(p => p.Telemetry?.Exempt);
        const eventId = TelemetryManager.Instance.StartEvent(
            'RunView',
            'ProviderBase.RunViews',
            {
                BatchSize: params.length,
                // '' placeholder (NOT .filter(Boolean)) — see PreRunViews: Entities must stay
                // index-parallel to Filters/OrderBys/StartRows/AfterKeys.
                Entities: params.map(p => p.EntityName || p.ViewName || p.ViewID || ''),
                // Per-view filter/orderBy parallel to Entities so the telemetry fingerprint can
                // tell apart two batches over the same entity set but with different filters.
                Filters: params.map(p => p.ExtraFilter as string | undefined),
                OrderBys: params.map(p => p.OrderBy as string | undefined),
                // Per-view pagination cursors — see PreRunViews: keeps each page of a sweep a
                // distinct fingerprint instead of a false Duplicate RunView from page 2 onward.
                StartRows: params.map(p => p.StartRow),
                AfterKeys: params.map(p => p.AfterKey?.ToConcatenatedString()),
                _fromEngine: fromEngine,
                Exempt: batchExempt,
                ExemptReason: params.find(p => p.Telemetry?.Reason)?.Telemetry?.Reason
            },
            contextUser?.ID
        );
        // Store on first param for retrieval in PostProcessRunViews (using a special key to avoid collision)
        if (params.length > 0) {
            (params[0] as Record<string, unknown>)._telemetryBatchEventId = eventId;
        }

        if (params && params.length > 0) {
            for (const param of params) {
                this.EntityStatusCheck(param, 'PreProcessRunViews');

                // FIRST, if the resultType is entity_object, we need to run the view with ALL fields in the entity
                // so that we can get the data to populate the entity object with.
                if (param.ResultType === 'entity_object') {
                    // we need to get the entity definition and then get all the fields for it
                    const entity = this.EntityByName(param.EntityName);
                    if (!entity) {
                        throw new Error(`Entity ${param.EntityName} not found in metadata`);
                    }
                    // Same rule as PreProcessRunView: every field, binary fields only on request.
                    this.ResolveIncludeBinaryFields(param, entity);
                    param.Fields = this.ComputeRunViewFetchFields(entity, param);
                }
            }
        }
    }

    /**
     * Base class utilty method that should be called after each sub-class handles its internal RunViews() process before returning results
     * This handles the optional conversion of simple objects to entity objects for each requested view depending on if the params requests
     * a result_type === 'entity_object'
     * @param results
     * @param params
     * @param contextUser
     */
    protected async PostProcessRunViews(results: RunViewResult[], params: RunViewParams[], contextUser?: UserInfo): Promise<void> {
        if (params && params.length > 0) {
            await this.TransformBatchRunViewResults(params, results, undefined, undefined, contextUser);

            // End telemetry tracking for batch operation
            const eventId = (params[0] as Record<string, unknown>)._telemetryBatchEventId as string | undefined;
            if (eventId) {
                TelemetryManager.Instance.EndEvent(eventId);
                delete (params[0] as Record<string, unknown>)._telemetryBatchEventId;
            }
        }
    }

    /**
     * Two-phase batch entity transformation for `RunViews`:
     * 1. Transforms all non-IS-A-parent views in parallel first so lookup tables (`SubtypeSelector`)
     *    and IS-A child tables in the same batch are hydrated before parent views run.
     * 2. Registers all unfiltered full-entity views from this batch on `BaseEntity` for the duration
     *    of Phase 2, then transforms IS-A parent views so they can resolve child records and
     *    `SubtypeSelector` targets directly from memory with 0 extra queries.
     */
    protected async TransformBatchRunViewResults(
        params: RunViewParams[],
        results: RunViewResult[],
        skipTransformIndices?: ReadonlySet<number>,
        callerFieldsMap?: Map<number, string[]>,
        contextUser?: UserInfo
    ): Promise<void> {
        if (!params || params.length === 0) {
            return;
        }

        const nonParentIndices: number[] = [];
        const isaParentIndices: number[] = [];

        for (let i = 0; i < results.length; i++) {
            if (skipTransformIndices?.has(i)) {
                continue;
            }
            const firstRow = results[i]?.Results?.[0];
            if (firstRow instanceof BaseEntity) {
                continue;
            }
            const param = params[i];
            if (!param) {
                continue;
            }
            const entity = param.EntityName ? this.EntityByName(param.EntityName) : undefined;
            if (param.ResultType === 'entity_object' && entity?.IsParentType && entity.ChildEntities.length > 0) {
                isaParentIndices.push(i);
            } else {
                nonParentIndices.push(i);
            }
        }

        if (nonParentIndices.length > 0) {
            await Promise.all(
                nonParentIndices.map(i => this.TransformSimpleObjectToEntityObject(params[i], results[i], contextUser))
            );
        }

        if (isaParentIndices.length === 0) {
            return;
        }

        const batchUnfilteredCache = new Map<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>();
        for (let i = 0; i < results.length; i++) {
            const param = params[i];
            if (param && this.isUnfilteredFullEntityBatchView(param, results[i], callerFieldsMap, i)) {
                const key = param.EntityName!.trim().toLowerCase();
                if (!batchUnfilteredCache.has(key)) {
                    batchUnfilteredCache.set(
                        key,
                        results[i].Results as ReadonlyArray<BaseEntity | Record<string, unknown>>
                    );
                }
            }
        }

        const batchCache = batchUnfilteredCache.size > 0 ? batchUnfilteredCache : undefined;
        await Promise.all(
            isaParentIndices.map(i => this.TransformSimpleObjectToEntityObject(params[i], results[i], contextUser, batchCache))
        );
    }

    private isUnfilteredFullEntityBatchView(
        param: RunViewParams,
        result: RunViewResult | undefined,
        callerFieldsMap?: Map<number, string[]>,
        viewIndex?: number
    ): boolean {
        if (!param.EntityName || !result?.Success || !Array.isArray(result.Results)) {
            return false;
        }
        if (param.ResultType === 'count_only') {
            return false;
        }
        const filter = typeof param.ExtraFilter === 'string' ? param.ExtraFilter.trim() : '';
        const search = typeof param.UserSearchString === 'string' ? param.UserSearchString.trim() : '';
        if (filter.length > 0 || search.length > 0) {
            return false;
        }
        if (param.ViewID || param.ViewName || param.ViewEntity) {
            return false;
        }
        const alternateBaseView = (param as { AlternateBaseView?: string }).AlternateBaseView;
        if (alternateBaseView && alternateBaseView.trim().length > 0) {
            return false;
        }
        if (param.MaxRows || param.StartRow || param.AfterKey) {
            return false;
        }
        if (
            typeof result.TotalRowCount === 'number' &&
            result.TotalRowCount > result.Results.length
        ) {
            return false;
        }
        if (param.IgnoreMaxRows !== true) {
            const entity = this.EntityByName(param.EntityName);
            const maxRowsCap = entity?.UserViewMaxRows ?? 0;
            if (maxRowsCap > 0 && result.Results.length >= maxRowsCap) {
                return false;
            }
        }
        if (viewIndex !== undefined && callerFieldsMap?.has(viewIndex)) {
            return false;
        }
        if (param.Fields && param.Fields.length > 0 && !this.isFullCoverageFieldList(param)) {
            return false;
        }
        return true;
    }


    /**
     * Transforms the result set from simple objects to entity objects if needed.
     * @param param - The RunViewParams used for the request
     * @param result - The RunViewResult returned from the request
     * @param contextUser - The user context for permissions
     * @param batchUnfilteredCache - Optional map of unfiltered full-entity sibling views from the same RunViews call
     */
    protected async TransformSimpleObjectToEntityObject(
        param: RunViewParams,
        result: RunViewResult,
        contextUser?: UserInfo,
        batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
    ) {
        // Mutually exclusive with the entity branch below: entity objects get real types from
        // BaseEntity's Get/Set conversion, so normalization applies only to non-entity results.
        this.NormalizeSimpleRowTypes(param, result);

        if (param.ResultType === 'entity_object' && result && result.Success && result.Results?.length > 0) {
            result.Results = await TransformSimpleObjectToEntityObject(
                this,
                param.EntityName,
                result.Results,
                contextUser,
                batchUnfilteredCache
            );

            // Opt-in batched child loading: ONE query per named collection across the whole result
            // set, not one per row. Companion eager loading is deliberately kept out of
            // LoadFromData() (which is the per-row path above) precisely so that populating children
            // for a view cannot degrade into N+1 — see relatedRecordBatchLoader.ts.
            if (param.IncludeRelatedRecords?.length) {
                await LoadRelatedRecordsBatched(
                    result.Results as BaseEntity[],
                    param.IncludeRelatedRecords,
                    this,
                    contextUser,
                );
            }
        }
    }

    /**
     * Normalizes non-entity (`'simple'`) result rows so `Date` and numeric columns hold real
     * `Date`s and `number`s on EVERY tier, matching what the generated entity types declare.
     *
     * ## Why this is unconditional
     *
     * Before this existed, the value a simple read returned for a `DATETIME` column depended on
     * where the code happened to run: a fresh server-side query yields real `Date` objects (the
     * driver parses them and `AdjustDatetimeFields` timezone-adjusts them), a server-side Redis
     * cache hit yields ISO strings (`JSON.parse` with no reviver), and a browser client over
     * GraphQL yields ISO strings (rows are `JSON.stringify`'d on the wire). Same call, three
     * shapes. MJ's contract is a unified programming interface on both sides of the wire, so the
     * one representation the platform's own generated types declare — `Date` — is enforced here,
     * at the one choke point every provider's RunView pipeline flows through.
     *
     * ## What it does NOT do
     *
     * It makes date and number VALUES match the generated types; it does not make a caller's `T`
     * honest in general. A `Status` column typed as a closed union still holds whatever string the
     * database held, and plain rows never have entity methods. If you need the type to be fully
     * true, use `ResultType: 'entity_object'`.
     *
     * ## Cost and cache safety
     *
     * The field-key lists are computed once per view from `EntityInfo`, not per cell. Rows already
     * in the right shape — the common server-side case, where the driver returned `Date`s — are
     * detected and the ORIGINAL array is kept untouched: same array identity, same row objects,
     * zero copying. A row is shallow-copied only when a cell actually converts, and that copy is
     * load-bearing: on a cache hit the rows handed back can be the cache's OWN objects (the
     * in-memory server store holds them by reference), so converting in place would write `Date`s
     * into the cache entry itself and corrupt it for serialization and for later readers.
     *
     * Per-cell rules:
     * - `Date` instances pass through untouched, so the pass is idempotent on every path.
     * - `NULL`/`undefined` cells are left alone rather than becoming epoch-1970 dates.
     * - An unparseable value is left as-is rather than written as `Invalid Date`, which renders
     *   as that literal string and destroys the evidence of what the database actually held.
     * - An integer string outside `Number.MAX_SAFE_INTEGER` stays a string: the PostgreSQL
     *   provider deliberately returns unsafe-range BIGINTs as strings to avoid precision loss,
     *   and `Number('9007199254740993')` "succeeds" while silently corrupting the value.
     *
     * View-based runs (`ViewID`/`ViewName` with neither `EntityName` nor a loaded `ViewEntity`)
     * skip normalization: resolving the entity would take an async User Views read this late in
     * the pipeline. Pass `EntityName` alongside the view identifier to get normalized rows.
     */
    protected NormalizeSimpleRowTypes(param: RunViewParams, result: RunViewResult): void {
        if (param.ResultType === 'entity_object' || param.ResultType === 'count_only') {
            return;
        }
        if (!result?.Success || !result.Results?.length) {
            return;
        }

        const entity = this.resolveEntityForNormalization(param);
        if (!entity) {
            // An unresolvable entity name is already a failed query elsewhere; normalization is
            // not the place to raise it, and guessing field types would be worse than raw rows.
            return;
        }

        // Once per view, not once per cell. Each entry lists the row keys one field can appear
        // under: the batch transport keys rows by Name, the singular transport adds CodeName.
        const rows: Array<Record<string, unknown>> = result.Results;
        const canReuse = param.ReadOnlyColumnarResult && LocalCacheManager.IsFullyFrozenResultArray(rows);
        // A subset built by the projector has identical immutable columns on
        // every row. Arbitrary frozen arrays can still have later-only fields.
        const subset = canReuse && FrozenViewProjection.IsUniformSubset(rows) ? rows[0] : undefined;
        const { dateKeys, numberKeys } = this.normalizationKeys(entity, subset);
        if (!dateKeys.length && !numberKeys.length) {
            return;
        }

        if (canReuse) {
            const cached = FrozenViewNormalization.Find(rows, dateKeys, numberKeys);
            if (cached) {
                result.Results = cached;
                return;
            }
        }

        // Most server reads already have native types. Allocate the output array
        // only on the first changed cell, leaving the cache's own rows untouched.
        let normalized: typeof rows | undefined;
        for (let i = 0; i < rows.length; i++) {
            const converted = this.normalizeSimpleRow(rows[i], dateKeys, numberKeys);
            if (converted) {
                normalized ??= rows.slice();
                normalized[i] = converted;
            }
        }
        if (normalized) {
            if (canReuse) FrozenViewNormalization.Remember(rows, normalized, dateKeys, numberKeys);
            result.Results = normalized;
        }
    }

    /**
     * Resolves the {@link EntityInfo} normalization should read field types from, using only
     * synchronously available information on the params.
     */
    protected resolveEntityForRunViewParams(param: RunViewParams): EntityInfo | undefined {
        return this.resolveEntityForNormalization(param);
    }

    private resolveEntityForNormalization(param: RunViewParams): EntityInfo | undefined {
        if (param.EntityName) {
            return this.EntityByName(param.EntityName);
        }
        if (param.ViewEntity) {
            // Weak typing mirrors RunView.GetEntityNameFromRunViewParams: MJCore cannot import
            // the core-entities UserView subclass without creating a circular dependency.
            const entityID: string | null = param.ViewEntity.Get('EntityID');
            return entityID ? this.EntityByID(entityID) : undefined;
        }
        return undefined;
    }

    /**
     * The row keys each field of the given TSType can appear under, one entry per field.
     */
    private normalizationKeys(entity: EntityInfo, subset?: Record<string, unknown>): { dateKeys: string[][]; numberKeys: string[][] } {
        const dateKeys: string[][] = [];
        const numberKeys: string[][] = [];
        for (const field of entity.Fields) {
            const type = field.TSType;
            if (type !== EntityFieldTSType.Date && type !== EntityFieldTSType.Number) continue;

            const { Name, CodeName } = field;
            const includeName = !subset || Name in subset;
            const includeCode = CodeName && CodeName !== Name && (!subset || CodeName in subset);
            if (!includeName && !includeCode) continue;
            const keys = type === EntityFieldTSType.Date ? dateKeys : numberKeys;
            if (includeName) keys.push(includeCode ? [Name, CodeName] : [Name]);
            else keys.push([CodeName]);
        }
        return { dateKeys, numberKeys };
    }

    /**
     * Returns a converted shallow copy of the row, or null when no cell needed converting —
     * so untouched rows keep their identity and cached rows are never written to.
     */
    private normalizeSimpleRow(
        row: Record<string, unknown>,
        dateKeys: string[][],
        numberKeys: string[][],
    ): Record<string, unknown> | null {
        if (!row || typeof row !== 'object') {
            return null;
        }
        let copy: Record<string, unknown> | null = null;
        for (const keys of dateKeys) {
            for (const key of keys) {
                const date = this.parseDateCell((copy ?? row)[key]);
                if (date) {
                    copy = copy ?? { ...row };
                    copy[key] = date;
                }
            }
        }
        for (const keys of numberKeys) {
            for (const key of keys) {
                const num = this.parseNumericCell((copy ?? row)[key]);
                if (num !== null) {
                    copy = copy ?? { ...row };
                    copy[key] = num;
                }
            }
        }
        return copy;
    }

    /**
     * A real Date for a convertible cell, or null to leave the cell untouched. Existing Date
     * instances, NULLs, and unparseable values all return null — see the per-cell rules on
     * {@link NormalizeSimpleRowTypes}.
     */
    private parseDateCell(value: unknown): Date | null {
        if (typeof value !== 'string' && typeof value !== 'number') {
            return null;
        }
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    /**
     * A number for a convertible string cell, or null to leave the cell untouched.
     */
    private parseNumericCell(value: unknown): number | null {
        if (typeof value !== 'string' || value.trim() === '') {
            return null;
        }
        const num = Number(value);
        if (!Number.isFinite(num)) {
            return null;
        }
        // An integer string beyond the safe range is a deliberate driver choice (PostgreSQL
        // returns unsafe BIGINTs as strings): converting would silently corrupt the value.
        if (Number.isInteger(num) && !Number.isSafeInteger(num)) {
            return null;
        }
        return num;
    }

    /**
     * Returns the currently loaded local metadata from within the instance
     */
    public get AllMetadata(): AllMetadata {
        return this._localMetadata;
    }

    /**
     * Configures the provider with the specified configuration data.
     * Handles metadata refresh if needed and initializes the provider.
     * @param data - Configuration including schema filters and connection info
     * @returns True if configuration was successful
     */
    /**
     * Synchronously configures this provider from an already-initialized global `Metadata.Provider`
     * without allocating promises or awaiting async cache initialization. Returns `false` if global
     * metadata or `LocalCacheManager` has not finished initializing yet.
     */
    protected ConfigureFromGlobalMetadataSync(data: ProviderConfigDataBase): boolean {
        if (!Metadata.Provider || data.IgnoreExistingMetadata || this._refresh || !LocalCacheManager.Instance.IsInitialized) { // global-provider-ok: bootstrap checks for an existing global registration
            return false;
        }
        this._ConfigData = data;
        this._adoptedLoadsQueryMetadata = undefined;
        this._configLoadedFromServer = false;
        return this.CopyMetadataFromGlobalProvider();
    }

    public async Config(data: ProviderConfigDataBase, providerToUse?: IMetadataProvider): Promise<boolean> {
        this._ConfigData = data;
        this._adoptedLoadsQueryMetadata = undefined;
        // Describes THIS Config only: a flag left by an earlier Refresh() must not make the
        // pre-validation that follows a Config which loaded nothing skip its check.
        this._configLoadedFromServer = false;

        // Initialize LocalCacheManager early so dataset loading can use the cache. This call has no
        // settings to give it, so a LATER caller that does (StartupManager, passing the host's
        // cacheSettings) is not a no-op: Initialize applies that configuration to the already
        // initialized manager rather than discarding it, which is what made cacheSettings inert
        // before. Kick off initialization without awaiting immediately so on warm boots it runs
        // concurrently with LoadLocalMetadataFromStorage() instead of adding a serial IDB round-trip.
        const localCacheInitPromise = !LocalCacheManager.Instance.IsInitialized
            ? LocalCacheManager.Instance.Initialize(this.LocalStorageProvider)
            : Promise.resolve();

        // first, let's check to see if we have an existing Metadata.Provider registered, if so
        // unless our data.IgnoreExistingMetadata is set to true, we will not refresh the metadata.
        //
        // ALSO bypass this fast-path when `this._refresh` is set — that flag means the caller
        // explicitly invoked Refresh() to force a re-fetch (e.g. CodeGen runs Refresh after
        // manageMetadata mutates the EntityField rows in the DB). Without this guard, Refresh()
        // calls on the *same instance that's also Metadata.Provider* (the common case after
        // SetProvider has been called) would short-circuit here and never re-read from the
        // server, leaving in-memory metadata permanently stale relative to subsequent DB writes.
        // This was Bug 1 of the 3-bug chain that caused first-run CodeGen on PG to silently
        // drop CRUD for newly-created entities like SystemEvent — its EntityField rows existed
        // in the DB but the in-memory snapshot used by the entity-loop never picked them up.
        if (Metadata.Provider && !data.IgnoreExistingMetadata && !this._refresh) { // global-provider-ok: bootstrap checks for an existing global registration
            // we have an existing globally registered provider AND we are not
            // requested to ignore the existing metadata, so we will not refresh it
            if (this.CopyMetadataFromGlobalProvider()) {
                await localCacheInitPromise;
                return true; // we're done, if we fail here, we keep going and do normal logic
            }
        }

            // Capture the hard-refresh flag before resetting it — when true, we must bypass all
        // caching (including LocalCacheManager) so GetDatasetByName hits the actual database.
        const hardRefresh = this._refresh;

        // ── Fast-start from cached metadata ──────────────────────────────────
        // On warm loads (page refresh), try loading metadata from IndexedDB/localStorage
        // BEFORE checking with the server. If cached metadata exists, use it immediately
        // so the app can start initializing (engines, UI) while we validate in the background.
        // This is a stale-while-revalidate pattern: serve cached data instantly, then
        // refresh if the server says it's outdated.
        if (!this.TrustLocalCacheCompletely && !hardRefresh && !this._localMetadata?.AllEntities?.length) {
            await Promise.all([localCacheInitPromise, this.LoadLocalMetadataFromStorage()]);
            if (this._localMetadata?.AllEntities?.length) {
                LogStatus(`⚡ [Metadata Cache] Loaded ${this._localMetadata.AllEntities.length} entities from local cache — pre-validating before engine startup`);

                // Do NOT kick off background validation here — it writes to IndexedDB
                // which contends with engine RunView cache reads during StartupManager.
                // Instead, the caller (setupGraphQLClient) should call
                // BackgroundValidateAndRefresh() after StartupManager completes.

                return true; // App can proceed immediately with cached metadata
            }
        } else {
            await localCacheInitPromise;
        }

        // An empty graph has nothing to throttle: the throttle exists to stop redundant checks of a
        // snapshot we already hold. After a status check succeeded but the download that followed
        // failed, the throttle is armed and a non-bypassing retry would read "current" and load
        // nothing for the whole window (#4887).
        const graphIsEmpty = !this._localMetadata?.AllEntities?.length;
        if (hardRefresh || await this.CheckToSeeIfRefreshNeeded(providerToUse, graphIsEmpty)) {
            // either a hard refresh flag was set within Refresh(), or LocalMetadata is Obsolete
            return this.ReloadMetadata(hardRefresh, providerToUse);
        }

        return true;
    }

    /**
     * Reloads this provider's metadata. Single-flight: at most one reload runs at a time, and a
     * request arriving mid-reload queues exactly one follow-up pass.
     * @param hardRefresh - re-read the remote timestamps first (unless `stampsFresh`) and bypass
     * every cache layer
     * @param scopedFirst - reload only what the timestamps show changed (see
     * {@link MetadataRefreshScope}): nothing, the saved-query family (see
     * {@link PartialRefreshMetadataItemCodes}), or everything. Defaults to true unless
     * hardRefresh: an explicit Refresh() is always a full reload, and so is one that joins a
     * reload already in flight — the follow-up pass it queues runs in full. A pass that may be
     * scoped but cannot read the timestamps keeps the metadata loaded and is retried later.
     * @param stampsFresh - the caller read the remote timestamps just before this call. The first
     * hard pass then uses them instead of reading them again; a queued follow-up pass still reads.
     */
    protected async ReloadMetadata(
        hardRefresh: boolean,
        providerToUse?: IMetadataProvider,
        scopedFirst: boolean = !hardRefresh,
        stampsFresh: boolean = false,
        markConfigLoadedFromServer: boolean = true
    ): Promise<boolean> {
        // first, make sure we reset the flag to false so that if another call to this function happens
        // while we are waiting for the async call to finish, we dont do it again
        this._refresh = false;

        // SINGLE-FLIGHT: at most one full metadata reload runs at a time. Without this, a
        // second refresh request arriving while a reload is still awaiting its queries starts
        // a CONCURRENT reload, and whichever finishes LAST wins the atomic swap — an older
        // snapshot can overwrite a newer one. A joiner must not simply await and return,
        // either: the in-flight reload's queries may predate the write that prompted the
        // joiner, so it flags ONE follow-up; the loop below reruns after the current pass,
        // guaranteeing the final swap comes from a read that started after the last request.
        if (this._metadataReloadInFlight) {
            this._metadataReloadQueued = true;
            if (!scopedFirst) {
                // An explicit Refresh() promises a full reload; the follow-up pass keeps that promise.
                this._metadataFullReloadRequested = true;
            }
            if (markConfigLoadedFromServer) {
                this._metadataMarkConfigLoaded = true;
            }
            if (this._metadataReadsJoinTransaction) {
                // Caller owns an open database transaction (RefreshWithinTransaction) and is
                // waiting for this reload before it can COMMIT or ROLLBACK. An in-flight pool
                // reload may be blocked in the database on the caller's own uncommitted locks
                // (LCK_M_S), so awaiting _metadataReloadInFlight here would self-deadlock.
                // Run the transactional reload directly on the ambient transaction; setting
                // _metadataReloadQueued = true above ensures the pool reload re-reads clean
                // committed state once the transaction finishes and releases its locks.
                await this.RefreshRemoteMetadataTimestamps(providerToUse);
                const res = await this.GetAllMetadata(providerToUse, true);
                if (res) {
                    await this.adoptServerMetadata(res);
                    if (markConfigLoadedFromServer) {
                        this._configLoadedFromServer = true;
                    }
                }
                return true;
            }
            await this._metadataReloadInFlight;
            return true;
        }
        const initialStampsFresh = stampsFresh || this._metadataRefreshStampsFresh;
        this._metadataRefreshStampsFresh = false;
        this._metadataReloadInFlight = (async () => {
            let effectiveHardRefresh = hardRefresh;
            let tryScoped = scopedFirst;
            let timestampsFresh = initialStampsFresh;
            let markConfigLoaded = markConfigLoadedFromServer;
            do {
                this._metadataReloadQueued = false;

                // The local timestamps must describe the snapshot about to be loaded. On the
                // hard-refresh path the staleness check was SKIPPED, so the cached remote
                // timestamps predate this pass — copying them as-is would make the next
                // periodic check see a mismatch and reload once more for nothing. Re-read
                // them (one cheap status query, authoritative) BEFORE the load, not after:
                // a write landing DURING the load then leaves the stamped timestamps looking
                // stale and the next tick reloads — the safe direction. Reading after could
                // stamp the snapshot as containing a write it does not. When the caller has just
                // read them (stampsFresh), the first pass uses that read.
                let timestampsRead = true;
                if (effectiveHardRefresh && !timestampsFresh) {
                    timestampsRead = await this.RefreshRemoteMetadataTimestamps(providerToUse);
                }

                // SCOPED FIRST: reload only what the timestamps show changed (see
                // MetadataRefreshScope) — nothing, the saved-query family with every other array kept
                // as is, or everything. A pass that may be scoped but could not read the timestamps
                // has no basis for choosing, so it keeps what is loaded and is retried later. A pass
                // that stands in for a write-event refresh applies the write-event rule (see
                // RefreshAfterMetadataMemberChange); one that stands in for an explicit Refresh()
                // runs in full.
                const fullRequested = this._metadataFullReloadRequested;
                this._metadataFullReloadRequested = false;
                const writeEvent = this._metadataWriteEventPending;
                this._metadataWriteEventPending = false;
                const shouldMarkConfigLoaded = markConfigLoaded || this._metadataMarkConfigLoaded;
                this._metadataMarkConfigLoaded = false;
                let scope: MetadataRefreshScopeResult | null = (!tryScoped || fullRequested)
                    ? { Kind: 'full', Reason: 'a full reload was requested' }
                    : (timestampsRead || !this.holdsMetadata) ? this.MetadataRefreshScope() : null;
                if (scope && writeEvent) {
                    scope = ProviderBase.applyWriteEventRule(scope);
                }
                if (!scope) {
                    this.scheduleMetadataRefreshRetry('the metadata timestamps could not be read');
                }
                else if (await this.applyMetadataRefreshScope(scope, providerToUse, effectiveHardRefresh) && shouldMarkConfigLoaded) {
                    this._configLoadedFromServer = true;
                }
                // A queued follow-up exists only because another refresh request arrived
                // mid-reload; rerun hard so the re-read cannot be served by any cache layer.
                effectiveHardRefresh = true;
                // The follow-up re-reads the timestamps first, so it may still be attributed to the
                // saved-query family — and a scoped read never trusts a cache layer either.
                tryScoped = true;
                timestampsFresh = false;
                markConfigLoaded = false;
            } while (this._metadataReloadQueued);
        })();
        try {
            await this._metadataReloadInFlight;
        }
        finally {
            this._metadataReloadInFlight = null;
        }

        return true;
    }

    /**
     * Carries out one reload pass for `scope`. A failed scoped reload is retried later; only the
     * {@link MetadataScopedReloadAttempts}-th failure in a row runs the full reload instead.
     * @returns true when a full snapshot was loaded from the server and adopted
     */
    private async applyMetadataRefreshScope(scope: MetadataRefreshScopeResult, providerToUse: IMetadataProvider | undefined, forceRefresh: boolean): Promise<boolean> {
        if (scope.Kind === 'none') {
            this.markMetadataCurrent();
            return false;
        }
        if (scope.Kind === 'full') {
            return this.reloadAllMetadata(providerToUse, forceRefresh, scope.Reason);
        }
        if (await this.TryPartialMetadataReload(providerToUse)) {
            this.resetMetadataRefreshFailures();
            return false;
        }
        const failures = ++this._metadataScopedReloadFailures;
        const limit = ProviderBase.MetadataScopedReloadAttempts;
        if (failures < limit) {
            this.scheduleMetadataRefreshRetry(`the scoped reload failed, ${failures} of ${limit}`);
            return false;
        }
        this._metadataScopedReloadFailures = 0;
        // A scoped read never trusts a cache layer, so neither does the reload that replaces it.
        return this.reloadAllMetadata(providerToUse, true, `the scoped reload failed ${limit} times in a row`);
    }

    /**
     * The full reload: fetches all metadata and adopts it. Readers keep the current metadata until
     * the new snapshot is ready, and keep it if the fetch fails; a failure while metadata is loaded
     * is retried later. Every full reload is logged with its reason and duration.
     * @returns true when the snapshot was loaded and adopted
     */
    private async reloadAllMetadata(providerToUse: IMetadataProvider | undefined, forceRefresh: boolean, reason: string): Promise<boolean> {
        const start = Date.now();
        const res = await this.GetAllMetadata(providerToUse, forceRefresh);
        if (!res) {
            // GetAllMetadata failed - log error but keep existing metadata
            LogError('GetAllMetadata() returned undefined - metadata not updated');
            if (this.holdsMetadata) {
                this.scheduleMetadataRefreshRetry('the full reload failed');
            }
            return false;
        }
        await this.adoptServerMetadata(res);
        this.resetMetadataRefreshFailures();
        LogStatus(`[Metadata] Full reload (${reason}) took ${Date.now() - start} ms`);
        return true;
    }

    /**
     * Adopts a metadata snapshot just loaded from the server: swaps it in, records that the
     * local copy now matches the server's timestamps (verified per item against the received
     * dataset row counts), and persists it to local storage.
     *
     * The swap goes through UpdateLocalMetadata — a single property assignment, atomic in
     * JavaScript, so readers see the old snapshot until the new one is complete — which keeps
     * it consistent with LoadLocalMetadataFromStorage() and lets subclasses override it.
     */
    private async adoptServerMetadata(res: AllMetadata): Promise<void> {
        this.UpdateLocalMetadata(res);
        this._latestLocalMetadataTimestamps = this.reconcileAdoptedMetadataTimestamps(res);
        await this.SaveLocalMetadataToStorage();
    }

    /**
     * Checks the available dates and verifies the row count for each remote metadata item against rows actually
     * received in the loaded `MJ_Metadata` dataset (or `AllMetadata` collections) before advancing
     * `_latestLocalMetadataTimestamps`. If any item has a mismatched row count (e.g., because a
     * server cache slot returned stale rows while the SQL status probe reported newer counts),
     * logs a warning and preserves the unadvanced local timestamp for that item so the next
     * staleness check (`LocalMetadataObsolete`) detects the discrepancy and self-heals.
     */
    private reconcileAdoptedMetadataTimestamps(res: AllMetadata): MetadataInfo[] {
        const remote = this._latestRemoteMetadataTimestamps;
        if (!remote || remote.length === 0) {
            return remote;
        }
        const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
        const rollup = norm(ProviderBase._allMetadataTypeName);
        const prevLocal = this._latestLocalMetadataTimestamps ?? [];
        const datasetItems = this._metadataDatasetItems;
        const built = this.BuiltMetadataItemCodes;
        const resRecord = res as unknown as Record<string, unknown> | undefined;

        let hasMismatch = false;
        const reconciled: MetadataInfo[] = [];

        const datasetItemsByEntityID = datasetItems && datasetItems.length > 0
            ? IndexByUUID(datasetItems.filter(item => Boolean(item.EntityID)), item => item.EntityID)
            : null;
        const datasetItemsByNameOrCode = new Map<string, NonNullable<typeof datasetItems>[number]>();
        if (datasetItems && datasetItems.length > 0) {
            for (const item of datasetItems) {
                if (item.EntityName) datasetItemsByNameOrCode.set(norm(item.EntityName), item);
                if (item.Code) datasetItemsByNameOrCode.set(norm(item.Code), item);
            }
        }

        for (const remoteEntry of remote) {
            if (norm(remoteEntry.Type) === rollup) {
                continue;
            }

            let receivedRowCount: number | undefined;
            let receivedUpdateDate: Date | undefined;

            if (datasetItems && datasetItems.length > 0) {
                const match = (remoteEntry.ID ? datasetItemsByEntityID?.Get(remoteEntry.ID) : undefined)
                    ?? datasetItemsByNameOrCode.get(norm(remoteEntry.Type));
                // Only items the build reads have a received count to check. The others (Dashboards)
                // are never read, so their recorded count is whatever the last full load saw; after a
                // scoped reload it would be stale and would report a mismatch that is not one.
                if (match && match.RowCount !== undefined && built.has(match.Code)) {
                    receivedRowCount = match.RowCount;
                    receivedUpdateDate = match.LatestUpdateDate;
                }
            } else if (resRecord) {
                // Fallback when adoptServerMetadata is invoked without a preceding dataset load
                const arrayMatch = AllMetadataArrays.find(m => {
                    const code = m.key.substring(3);
                    return norm(code) === norm(remoteEntry.Type) ||
                        norm(m.key) === norm(remoteEntry.Type) ||
                        norm(`MJ: ${code}`) === norm(remoteEntry.Type);
                });
                if (arrayMatch) {
                    const arr = resRecord[arrayMatch.key];
                    if (Array.isArray(arr)) {
                        receivedRowCount = arr.length;
                    }
                }
            }

            const countMismatch = receivedRowCount !== undefined && remoteEntry.RowCount !== undefined &&
                receivedRowCount !== remoteEntry.RowCount;
            const older = this.datasetItemIsOlder(receivedUpdateDate, remoteEntry.UpdatedAt);
            if (countMismatch || older) {
                hasMismatch = true;
                const reason = countMismatch
                    ? `Row count mismatch when adopting server metadata for "${remoteEntry.Type}": received ${receivedRowCount} rows but remote status reported ${remoteEntry.RowCount} rows. `
                    : `Received older rows for "${remoteEntry.Type}" than reported by metadata status. `;
                LogWarning(
                    '[Metadata Cache] ' + reason +
                    `Not advancing local timestamp for "${remoteEntry.Type}" so the next check self-heals.`,
                    'Metadata'
                );
                if (LocalCacheManager.Instance.IsInitialized && remoteEntry.Type) {
                    LocalCacheManager.Instance.InvalidateEntityCaches(remoteEntry.Type).catch(() => {});
                }
                const priorEntry = prevLocal.find(m => norm(m.Type) === norm(remoteEntry.Type));
                if (priorEntry && !older) {
                    reconciled.push({
                        ...priorEntry,
                        RowCount: receivedRowCount
                    });
                } else {
                    const fallbackDate =
                        receivedUpdateDate &&
                        remoteEntry.UpdatedAt &&
                        new Date(receivedUpdateDate).getTime() !== new Date(remoteEntry.UpdatedAt).getTime()
                            ? receivedUpdateDate
                            : new Date(0);
                    reconciled.push({
                        ...remoteEntry,
                        UpdatedAt: fallbackDate,
                        RowCount: receivedRowCount
                    });
                }
            } else {
                reconciled.push(remoteEntry);
            }
        }

        if (!hasMismatch) {
            return remote;
        }

        this.ClearDatasetCache(ProviderBase._mjMetadataDatasetName, this.MetadataDatasetItemFilters).catch(() => {});

        const remoteRollup = remote.find(r => norm(r.Type) === rollup);
        if (remoteRollup) {
            const priorRollup = prevLocal.find(m => norm(m.Type) === rollup);
            const totalReconciledRows = reconciled.reduce((sum, item) => sum + (item.RowCount ?? 0), 0);
            reconciled.push({
                ...remoteRollup,
                UpdatedAt: priorRollup?.UpdatedAt ?? new Date(0),
                RowCount: totalReconciledRows
            });
        }

        return reconciled;
    }

    /**
     * What a metadata refresh must reload, from the local and remote timestamps. Compares them
     * item by item (the same test as {@link LocalMetadataObsolete}) and maps each stale entity
     * back to its MJ_Metadata item code:
     *
     * - `none` — nothing {@link MetadataBuildItemCodes} names has changed. Either nothing moved,
     *   or only items the metadata build never reads did (`Dashboards`).
     * - `scoped` — every change the build reads is in the saved-query family (see
     *   {@link PartialRefreshMetadataItemCodes}); `Codes` is the whole family, since the query
     *   classes are swapped as a set.
     * - `full` — anything else changed, or the change cannot be attributed (an unknown item, an
     *   item that left the dataset, the roll-up moving with no item, or the inputs to compare are
     *   missing). `Reason` says which, for the log.
     */
    protected MetadataRefreshScope(): MetadataRefreshScopeResult {
        const items = this._metadataDatasetItems;
        const local = this.LatestLocalMetadata;
        const remote = this.LatestRemoteMetadata;
        if (!this.holdsMetadata) {
            return { Kind: 'full', Reason: 'no metadata is loaded yet' };
        }
        if (!items?.length) {
            return { Kind: 'full', Reason: 'the metadata dataset items are not known' };
        }
        if (!local?.length || !remote?.length) {
            return { Kind: 'full', Reason: 'the metadata timestamps are not known' };
        }
        const family = new Set(ProviderBase.PartialRefreshMetadataItemCodes);
        const built = this.BuiltMetadataItemCodes;
        const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
        const rollup = norm(ProviderBase._allMetadataTypeName);
        let anyItemChanged = false;
        let familyChanged = false;
        for (const r of remote) {
            if (norm(r.Type) === rollup) {
                continue; // the roll-up moves with any item; the per-item rows decide
            }
            const l = local.find(m => norm(m.Type) === norm(r.Type));
            if (l && !ProviderBase.metadataStampChanged(l, r)) {
                continue;
            }
            anyItemChanged = true;
            const owners = items.filter(i => norm(i.EntityName) === norm(r.Type));
            if (owners.length === 0) {
                return { Kind: 'full', Reason: `${r.Type} changed and is not a known metadata dataset item` };
            }
            const read = owners.filter(o => built.has(o.Code));
            if (read.length === 0) {
                continue; // an item the metadata build never reads
            }
            if (read.some(o => !family.has(o.Code))) {
                return { Kind: 'full', Reason: `${r.Type} changed` };
            }
            familyChanged = true;
        }
        const removed = local.find(l => norm(l.Type) !== rollup && !remote.some(r => norm(r.Type) === norm(l.Type)));
        if (removed) {
            return { Kind: 'full', Reason: `${removed.Type} is no longer in the metadata dataset` };
        }
        if (familyChanged) {
            const codes = [...new Set(items.map(i => i.Code).filter(c => family.has(c)))];
            return { Kind: 'scoped', Codes: codes };
        }
        if (!anyItemChanged) {
            const localRollup = local.find(m => norm(m.Type) === rollup);
            const remoteRollup = remote.find(m => norm(m.Type) === rollup);
            if (remoteRollup && (!localRollup || ProviderBase.metadataStampChanged(localRollup, remoteRollup))) {
                return { Kind: 'full', Reason: 'the metadata timestamp moved, but no item did' };
            }
        }
        return { Kind: 'none', AnyItemMoved: anyItemChanged };
    }

    /**
     * The saved-query family's item codes when the current staleness can be served by a scoped
     * reload; null otherwise.
     * @deprecated Use {@link MetadataRefreshScope}, which also says when nothing needs reloading.
     */
    protected PartialRefreshItemCodes(): string[] | null {
        const scope = this.MetadataRefreshScope();
        return scope.Kind === 'scoped' ? [...scope.Codes] : null;
    }

    private static metadataStampChanged(local: MetadataInfo, remote: MetadataInfo): boolean {
        if (!local.UpdatedAt && !remote.UpdatedAt) {
            return false;
        }
        if (!local.UpdatedAt || !remote.UpdatedAt) {
            return true;
        }
        return new Date(local.UpdatedAt).getTime() !== new Date(remote.UpdatedAt).getTime() || local.RowCount !== remote.RowCount;
    }

    /**
     * Reloads only the saved-query family of MJ_Metadata and swaps it into the current metadata,
     * keeping every other array — and every object in them — as is. The dataset definition is
     * reused verbatim (same columns, where clauses and post-processing): every other item is
     * requested with a `1=0` filter, so it reads nothing. Always bypasses cache layers — the read
     * is small, and a cached answer is exactly what a staleness check cannot trust.
     * @returns true when the scoped reload was applied; false when it does not apply or any part
     * of it failed — the caller then retries it later, and after
     * {@link MetadataScopedReloadAttempts} failures in a row runs the full reload, so a failure
     * never leaves stale queries for good.
     */
    protected async TryPartialMetadataReload(providerToUse?: IMetadataProvider): Promise<boolean> {
        const scope = this.MetadataRefreshScope();
        const codes = scope.Kind === 'scoped' ? scope.Codes : null;
        const current = this._localMetadata;
        const items = this._metadataDatasetItems;
        if (!codes || !current || !items) {
            return false;
        }
        try {
            const keep = new Set(codes);
            // Items this provider does not load stay unread even when they are in the family.
            const skipOthers: DatasetItemFilterType[] = items
                .filter(item => !keep.has(item.Code) || this.isSkippedMetadataItem(item.Code))
                .map(item => ({ ItemCode: item.Code, Filter: '1=0' }));
            const start = Date.now();
            const metadataLoadUser = await this.resolveMetadataSystemUser(providerToUse);
            const d = await RLSSessionContext.Instance.RunWithUser(metadataLoadUser ?? null, () =>
                this.GetDatasetByName(ProviderBase._mjMetadataDatasetName, skipOthers, metadataLoadUser, providerToUse, true)
            );
            if (!d?.Success) {
                LogStatus(`[Metadata] Scoped reload of ${codes.join(', ')} failed (${d?.Status ?? 'no result'})`);
                return false;
            }
            // Scope excludes the items deliberately returned empty by the filter.
            // An older response must not overwrite a newer graph on a different peer.
            if (this.metadataItemMismatch(d, keep) === 'older') return false;
            const simple: Record<string, unknown[]> = {};
            for (const code of codes) {
                const item = d.Results?.find(r => r.Code === code);
                if (!item || item.Success === false || !Array.isArray(item.Results)) {
                    LogStatus(`[Metadata] Scoped reload: item ${code} ${item ? `failed (${item.Status ?? 'no rows'})` : 'missing'}`);
                    return false;
                }
                simple[code] = item.Results;
            }
            const reloaded = MetadataFromSimpleObjectWithoutUser(simple, this);
            if (!reloaded) {
                return false;
            }
            const next = new AllMetadata();
            next.CurrentUser = current.CurrentUser;
            const target = next as unknown as Record<string, unknown>;
            const kept = current as unknown as Record<string, unknown>;
            const fresh = reloaded as unknown as Record<string, unknown>;
            for (const m of AllMetadataArrays) {
                target[m.key] = keep.has(m.key.substring(3)) ? fresh[m.key] : kept[m.key];
            }
            this._metadataDatasetItems = items.map(existing => {
                if (!keep.has(existing.Code)) {
                    return existing;
                }
                const updated = d.Results?.find(r => r.Code === existing.Code);
                return updated && Array.isArray(updated.Results)
                    ? {
                        ...existing,
                        RowCount: updated.Results.length,
                        LatestUpdateDate: updated.LatestUpdateDate ?? existing.LatestUpdateDate
                    }
                    : existing;
            });
            // Adopted like every other server snapshot. _configLoadedFromServer is NOT set: this read
            // fetched no current user (the existing one is carried over), so the next pre-validation
            // must still run its check.
            await this.adoptServerMetadata(next);
            LogStatusEx({ message: `[Metadata] Reloaded ${codes.join(', ')} only in ${Date.now() - start} ms; the rest of the metadata is unchanged`, verboseOnly: true });
            return true;
        }
        catch (e) {
            LogError(`[Metadata] Scoped reload failed: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Background validation for the stale-while-revalidate fast-start pattern.
     * Checks if local metadata is still current; if stale, reloads only what changed (see
     * {@link MetadataRefreshScope}) and atomically swaps it in. The app continues operating on
     * cached data during this process — no blocking.
     */
    public async backgroundValidateAndRefresh(providerToUse?: IMetadataProvider): Promise<void> {
        try {
            const needsRefresh = await this.CheckToSeeIfRefreshNeeded(providerToUse);
            if (needsRefresh) {
                LogStatusEx({ message: `⚡ [Metadata Cache] Background check: metadata is stale — refreshing...`, verboseOnly: true });
                const start = Date.now();
                await this.reloadStaleCachedMetadata(providerToUse, true);
                LogStatusEx({ message: `⚡ [Metadata Cache] Background refresh complete (${Date.now() - start}ms) — metadata updated in place`, verboseOnly: true });
            } else {
                LogStatusEx({ message: `⚡ [Metadata Cache] Background check: metadata is current — no refresh needed`, verboseOnly: true });
                await this.RefreshCurrentUser();
            }
        } catch (e) {
            LogError(`[Metadata Cache] Background validation failed: ${e}`);
            // Not critical — app continues with cached metadata
        }
    }

    /**
     * Synchronous pre-validation of cached metadata before engine startup.
     *
     * On a warm load we serve the metadata graph from IndexedDB so the app can boot
     * without pulling MBs of metadata from the server. Before engines run, this method
     * makes one batched timestamp round-trip to confirm the snapshot is still current:
     *
     *   - **Cached metadata is current** → engines proceed against the cached snapshot.
     *     Their RunViews calls go through the normal smart-cache-check path which
     *     batches per-view fingerprints to the server — efficient and authoritative.
     *   - **Cached metadata is stale** → refresh framework metadata in place before
     *     engines start, then proceed normally.
     *
     * Cost on the warm-current path is one batched timestamp fetch (~50–200 ms depending
     * on RTT). On the warm-stale path we additionally reload what changed — the saved-query
     * family alone when only saved queries moved, everything otherwise — but avoid serving
     * stale data to the UI in the first place.
     *
     * On a cold boot, where Config() just loaded the graph (and the current user) from the
     * server, the first call after that load returns immediately — no check, no current-user
     * re-fetch. Later calls, and calls after a background refresh, check as usual.
     *
     * Caller contract: invoke this before `StartupManager.Startup()`.
     */
    public async preValidateAndRefresh(providerToUse?: IMetadataProvider): Promise<void> {
        // The snapshot Config just loaded from the server (a cold boot) is current by construction,
        // and GetAllMetadata fetched CurrentUser with it. Checking again would hit the refresh
        // throttle, read "current", and re-fetch the same user serially (#4887). One-shot: only the
        // first pre-validation after that load skips.
        if (this._configLoadedFromServer) {
            this._configLoadedFromServer = false;
            LogStatusEx({ message: `⚡ [Metadata Cache] Pre-validation: metadata was just loaded from the server — skipping`, verboseOnly: true });
            return;
        }
        try {
            // Run the staleness check and CurrentUser refresh concurrently on warm boot so
            // when metadata is current (99%+ of warm loads) we eliminate a sequential round-trip.
            const [needsRefresh] = await Promise.all([
                this.CheckToSeeIfRefreshNeeded(providerToUse),
                this.RefreshCurrentUser(),
            ]);
            if (needsRefresh) {
                LogStatus(`⚡ [Metadata Cache] Pre-validation: metadata is stale — refreshing before engine startup`);
                const start = Date.now();
                // The current user was refreshed beside the check above.
                await this.reloadStaleCachedMetadata(providerToUse, false);
                LogStatus(`⚡ [Metadata Cache] Pre-validation refresh complete (${Date.now() - start}ms)`);
            } else {
                LogStatus(`⚡ [Metadata Cache] Pre-validation: metadata is current`);
            }
        } catch (e) {
            LogError(`[Metadata Cache] Pre-validation failed: ${e instanceof Error ? e.message : String(e)} — engines will smart-cache-check`);
        }
    }

    /**
     * Reloads cached metadata that a staleness check found stale, running through
     * {@link ReloadMetadata}'s single-flight coordinator without claiming the cold-boot
     * pre-validation skip. Refreshes the current user separately when requested and the reload
     * scope is not full.
     */
    private async reloadStaleCachedMetadata(providerToUse: IMetadataProvider | undefined, refreshCurrentUser: boolean): Promise<void> {
        const isFullReload = this.MetadataRefreshScope().Kind === 'full';
        await this.ReloadMetadata(false, providerToUse, true, false, false);
        if (refreshCurrentUser && !isFullReload) {
            await this.RefreshCurrentUser();
        }
    }

    /**
     * @deprecated The reuse-global fast path now builds a shared shell instead — see
     * {@link CreateSharedMetadataShell}. The metadata graph is immutable after Config,
     * so re-instantiating every Info object (~1s of synchronous constructor work for a
     * ~600-entity install) bought no isolation the shell doesn't already provide.
     * Subclass OVERRIDES of this method are still honored on the fast path (see
     * {@link CopyMetadataFromGlobalProvider}) for backward compatibility; new
     * customizations should override {@link CreateSharedMetadataShell} instead.
     */
    protected CloneAllMetadata(toClone: AllMetadata): AllMetadata {
        // we need to create a copy but can't do it the standard way becuase we need object instances
        // for various things like EntityInfo
        const newmd = MetadataFromSimpleObjectWithoutUser(toClone, this);
        newmd.CurrentUser = this.CurrentUser;
        return newmd;
    }

    /**
     * Builds this instance's AllMetadata as a thin shell over another provider's
     * already-loaded metadata: every metadata array is a PER-INSTANCE shallow copy
     * whose elements are the SHARED Info object instances, and CurrentUser remains
     * this instance's own.
     *
     * Why sharing the instances is safe — and why this replaced the former deep
     * clone (CloneAllMetadata) on the reuse-global fast path: the metadata graph is
     * immutable after Config. Refreshes swap the WHOLE AllMetadata object
     * (UpdateLocalMetadata), never mutate the Info objects in place, so the only
     * per-instance datum inside the graph is CurrentUser — which this shell keeps
     * independent. The deep clone cost ~1s of event-loop-blocking constructor work
     * per provider on every server request (MemberJunction/MJ#3083); the shell is
     * ~20 array-of-pointer copies (microseconds).
     *
     * Why the array containers are copied rather than aliased: an in-place
     * `.sort()`/`.push()`/`.splice()` by request-scoped code then stays local to
     * that provider — matching the clone era's isolation for the common accidental
     * mutation class — instead of reordering the global graph for every other
     * in-flight request. Only the top-level AllMetadata collections get this
     * per-instance protection: everything below them is shared, including the
     * nested arrays owned by Info objects (`entity.Fields`,
     * `entity.RelatedEntities`, `application.ApplicationEntities`, ...) — an
     * in-place mutation of those is process-wide. Property writes on the shared
     * Info objects themselves are likewise visible process-wide (as they always
     * were on the client's global provider): treat Info objects and everything
     * they own as read-only; copy before sorting.
     *
     * Owning provider: the shared Info objects deliberately keep the
     * {@link BaseInfo.OwningProvider} of the provider that built them (the source
     * global provider); the shell does NOT re-stamp them. Re-stamping a shared
     * instance would re-point it for every other provider holding it. The sibling
     * lookups it drives (IS-A children, RLS filters, query fields, ...) therefore
     * read the source provider's graph — the same immutable graph this shell
     * points into, so the answers are identical. A provider that needs its own
     * graph (a different database) must load its own metadata, not adopt a shell.
     *
     * Override precedence: if a subclass overrides BOTH this method and the
     * deprecated {@link CloneAllMetadata}, the CloneAllMetadata override wins on
     * the fast path (see {@link CopyMetadataFromGlobalProvider}) — the
     * conservative back-compat choice, since pre-#3083 subclasses could only have
     * customized adoption through CloneAllMetadata. Remove the CloneAllMetadata
     * override to activate a CreateSharedMetadataShell override.
     */
    /**
     * Builds this instance's AllMetadata as a zero-copy prototype-delegated shell over
     * another provider's already-loaded metadata (`Object.create(shared)`), keeping
     * `CurrentUser` as an own property on the shell instance.
     *
     * Why zero-copy prototype delegation is safe: the metadata graph (`AllMetadata` and its
     * arrays) is treated as immutable after `Config`. Refreshes swap the entire `AllMetadata`
     * reference via `UpdateLocalMetadata` rather than mutating the previous `AllMetadata`
     * instance in place, so in-flight shells continue reading a consistent snapshot while
     * avoiding 19 array shallow-copies on every per-request provider creation.
     */
    protected CreateSharedMetadataShell(shared: AllMetadata): AllMetadata {
        const shell = Object.create(shared) as AllMetadata;
        shell.CurrentUser = this.CurrentUser; // same semantics the deep clone had — per-instance, not shared
        return shell;
    }

    /**
     * Adopts the global provider's metadata for this instance without reloading it
     * from the server: shares the (immutable post-Config) metadata arrays by
     * reference via {@link CreateSharedMetadataShell} and shares or builds this instance's
     * entity lookup maps.
     */
    protected CopyMetadataFromGlobalProvider(): boolean {
        try {
            // Require the global provider to actually HAVE metadata (entities loaded) — a
            // registered-but-not-yet-configured global would otherwise donate an empty graph
            // and this Config would "succeed" with zero entities. Falling through to the
            // normal load path is the correct behavior in that case.
            const globalProvider = Metadata.Provider !== this ? Metadata.Provider : undefined; // global-provider-ok: this method adopts metadata FROM the global provider on bootstrap
            const globalMetadata = globalProvider?.AllMetadata;
            if ((globalMetadata?.AllEntities?.length ?? 0) > 0) {
                // Back-compat: before #3083 this path called the overridable CloneAllMetadata,
                // so external subclasses could customize adoption (e.g. tenant-filtered deep
                // clones). Honor such overrides; the base behavior is the cheap shared shell.
                // If a subclass overrides both, the CloneAllMetadata override deliberately wins.
                const subclassOverridesClone = this.CloneAllMetadata !== ProviderBase.prototype.CloneAllMetadata;
                const adopted = subclassOverridesClone
                    ? this.CloneAllMetadata(globalMetadata)
                    : this.CreateSharedMetadataShell(globalMetadata);
                if (
                    !subclassOverridesClone &&
                    globalProvider instanceof ProviderBase &&
                    adopted.AllEntities === globalMetadata.AllEntities &&
                    globalProvider._entityMapByName.size > 0
                ) {
                    this._localMetadata = adopted;
                    this._entityMapByName = globalProvider._entityMapByName;
                    this._entityMapByID = globalProvider._entityMapByID;
                } else {
                    this.UpdateLocalMetadata(adopted);
                }
                if (globalProvider instanceof ProviderBase) {
                    this._adoptedLoadsQueryMetadata = globalProvider.LoadsQueryMetadata;
                }
                return true;
            }
            return false;
        }
        catch (e) {
            LogError(`Failed to copy metadata from global provider: ${e.message}`);
            return false; // if we fail to copy the metadata, we will return false
        }
    }

    /**
     * Re-adopts the immutable read-only metadata catalog shell and lookup maps from
     * `Metadata.Provider` after the global provider completes a metadata refresh.
     */
    public SyncMetadataFromGlobalProvider(): boolean {
        return this.CopyMetadataFromGlobalProvider();
    }

    /**
     * Builds dataset filters based on the provider configuration.
     * Ensures MJ Core schema is always included and never excluded.
     * @returns Array of filters to apply when loading metadata
     */
    protected BuildDatasetFilterFromConfig(): DatasetItemFilterType[] {
        // setup the schema filters as needed
        const f: DatasetItemFilterType[] = [];

        // make sure that the MJ Core schema is always included if includeSchemas are provided because if the user doesn't include them stuff will break
        const includeSchemaList = this.ConfigData.IncludeSchemas  
        const excludeSchemaList = this.ConfigData.ExcludeSchemas  
        const mjcSchema = this.ConfigData.MJCoreSchemaName;

        // check to see if the MJ Core schema is already in the list, if not add it
        // TODO: The logic here doesn't match the comment above
        if (includeSchemaList && includeSchemaList.length > 0 && includeSchemaList.indexOf(mjcSchema) === -1) 
            includeSchemaList.push(mjcSchema)

        // check to make sure that if exclude schemas are provided, the list DOES NOT include the MJ Core schema, if it does, remove it
        if (excludeSchemaList && excludeSchemaList.length > 0 && excludeSchemaList.indexOf(mjcSchema) !== -1) {
            const index = excludeSchemaList.indexOf(mjcSchema);
            excludeSchemaList.splice(index, 1);
            LogStatus(`Removed MJ Core schema (${mjcSchema}) from ExcludeSchemas list because it is required for the API to function correctly`);
        }

        let schemaFilter: string = '';
        if (includeSchemaList && includeSchemaList.length > 0) {
            schemaFilter = 'SchemaName IN (' + includeSchemaList.map(s => `'${s}'`).join(',') + ')';
        }
        if (excludeSchemaList && excludeSchemaList.length > 0) {
            schemaFilter = (schemaFilter.length > 0  ? ' AND ' : '' ) + 'SchemaName NOT IN (' + excludeSchemaList.map(s => `'${s}'`).join(',') + ')';
        }
        if (schemaFilter.length > 0) {
            f.push({ ItemCode: 'Entities', Filter: schemaFilter });
            f.push({ ItemCode: 'EntityFields', Filter: schemaFilter });
        }
        return f;        
    }

    protected static _mjMetadataDatasetName: string = 'MJ_Metadata';
    
    /** Older rows and changed counts both invalidate a newly fetched metadata snapshot. */
    private metadataItemMismatch(dataset: DatasetResultType, scope = this.BuiltMetadataItemCodes): 'older' | 'count' | undefined {
        const remote = this._latestRemoteMetadataTimestamps;
        if (!remote || remote.length === 0 || !Array.isArray(dataset?.Results)) {
            return undefined;
        }
        const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
        const rollup = norm(ProviderBase._allMetadataTypeName);
        const nonRollupRemote = remote.filter(r => norm(r.Type) !== rollup);
        const remoteByID = IndexByUUID(nonRollupRemote.filter(r => Boolean(r.ID)), r => r.ID);
        const remoteByType = new Map<string, MetadataInfo>();
        for (const r of nonRollupRemote) {
            if (r.Type) {
                remoteByType.set(norm(r.Type), r);
            }
        }
        let mismatch: 'count' | undefined;
        for (const item of dataset.Results) {
            if (!Array.isArray(item.Results)) {
                continue;
            }
            const remoteEntry = (item.EntityID ? remoteByID.Get(item.EntityID) : undefined)
                ?? remoteByType.get(norm(item.EntityName))
                ?? remoteByType.get(norm(item.Code));
            if (!remoteEntry) continue;
            if (remoteEntry.RowCount !== undefined && item.Results.length !== remoteEntry.RowCount) {
                // A legitimate deletion can move the maximum backwards. Keep
                // count reconciliation separate from equal-count older reads.
                mismatch = 'count';
            } else if (scope.has(item.Code) && this.datasetItemIsOlder(item.LatestUpdateDate, remoteEntry.UpdatedAt)) {
                return 'older';
            }
        }
        return mismatch;
    }

    /**
     * Retrieves all metadata from the server and constructs typed instances.
     * Uses the MJ_Metadata dataset for efficient bulk loading.
     * @returns Complete metadata collection with all relationships
     */
    protected async GetAllMetadata(providerToUse?: IMetadataProvider, forceRefresh?: boolean): Promise<AllMetadata> {
        try {
            // we are now using datasets instead of the custom metadata to GraphQL to simplify GraphQL's work as it was very slow preivously
            // NOTE: Schema filters (IncludeSchemas/ExcludeSchemas) are for CodeGen only, not for runtime
            // metadata loading. We always load all schemas — there are no sys/staging entities in metadata anyway.

            const mutationSeqAtStart = this._metadataMemberMutationSeq;
            const itemFilters = this.MetadataDatasetItemFilters;

            // Process-global metadata loads MUST run under the explicit System user on a database
            // provider — NEVER the ambient request user — so a lazy refresh triggered during a
            // restricted user's request cannot poison the shared metadata cache.
            const metadataLoadUser = await this.resolveMetadataSystemUser(providerToUse);

            // Get the dataset and cache it for anyone else who wants to use it
            // When forceRefresh is true (from a hard Refresh() call), bypass LocalCacheManager
            const read = (bypass?: boolean) => RLSSessionContext.Instance.RunWithUser(metadataLoadUser ?? null, () =>
                this.GetDatasetByName(ProviderBase._mjMetadataDatasetName, itemFilters, metadataLoadUser, providerToUse, bypass)
            );
            let d = await read(forceRefresh);
            let mismatch = d?.Success ? this.metadataItemMismatch(d) : undefined;
            if (mismatch === 'older' && !forceRefresh) {
                d = await read(true);
                mismatch = d?.Success ? this.metadataItemMismatch(d) : undefined;
            }
            if (mismatch === 'older') {
                await this.ClearDatasetCache(ProviderBase._mjMetadataDatasetName, itemFilters);
                this.recordMetadataLoadFailure(new Error('GetAllMetadata() - received older rows than live status, keeping the metadata already loaded'));
                return;
            }
            // A dataset with no entities is a failed read, whatever its Success flag says: there
            // is no deployment in which MJ_Metadata legitimately holds zero entities. Returning
            // undefined here keeps the metadata already loaded (Config() treats undefined as
            // "not updated") instead of replacing it with an empty set that fails every
            // EntityByName until the process restarts (#4486).
            const entitiesItem = d?.Success ? d.Results?.find(r => r.Code === 'Entities') : undefined;
            const hasEntities = Array.isArray(entitiesItem?.Results) && entitiesItem.Results.length > 0;
            if (d && d.Success && !hasEntities) {
                this.recordMetadataLoadFailure(new Error(`GetAllMetadata() - the ${ProviderBase._mjMetadataDatasetName} dataset returned no entities; keeping the metadata already loaded`));
            }
            else if (d && d.Success) {
                // Empty child groups are valid. A missing child table on a
                // partial peer response must not replace the last good graph.
                const applicationsItem = d.Results.find(item => item.Code === 'Applications');
                if (applicationsItem?.Results?.length) {
                    for (const code of ['ApplicationEntities', 'ApplicationSettings']) {
                        const child = d.Results.find(item => item.Code === code);
                        if (!Array.isArray(child?.Results) || child.Success === false) {
                            this.recordMetadataLoadFailure(new Error(`GetAllMetadata() - missing or failed ${code} item`));
                            return;
                        }
                    }
                }
                // Record which entities this metadata is built from, so a write to any of them
                // schedules a debounced refresh of this provider's metadata (see
                // registerMetadataDatasetMembership — membership is the dataset definition, not a list).
                this.registerMetadataDatasetMembership(d);

                // Only cache the dataset in DatasetCache when no metadata-member mutation occurred
                // while GetDatasetByName was in flight, no follow-up reload is already queued, and
                // item row counts match _latestRemoteMetadataTimestamps. Otherwise a slow background
                // GetAllMetadata() that started before a delete can overwrite DatasetCache with
                // pre-delete rows right after the delete has already completed.
                const mutatedDuringLoad =
                    this._metadataReloadQueued ||
                    this._metadataMemberMutationSeq !== mutationSeqAtStart ||
                    mismatch === 'count';
                if (!mutatedDuringLoad) {
                    await this.CacheDataset(ProviderBase._mjMetadataDatasetName, itemFilters, d);
                } else {
                    await this.ClearDatasetCache(ProviderBase._mjMetadataDatasetName, itemFilters);
                }

                // got the results, let's build our response in the format we need. The assembly
                // below attaches child collections to rows, so it works on copies of those rows:
                // the dataset's own rows stay exactly as read (see metadataAssemblyInput).
                const simpleMetadata: any = ProviderBase.metadataAssemblyInput(d);

                // Post Process Entities because there's some special handling of the sub-objects
                const entities = this.PostProcessEntityMetadata(
                    simpleMetadata.Entities,
                    simpleMetadata.EntityFields,
                    simpleMetadata.EntityFieldValues,
                    simpleMetadata.EntityPermissions,
                    simpleMetadata.EntityRelationships,
                    simpleMetadata.EntitySettings,
                    simpleMetadata.EntityOrganicKeys,
                    simpleMetadata.EntityOrganicKeyRelatedEntities,
                    simpleMetadata.EntityFieldPermissions,
                    simpleMetadata.EntityAlternateBaseViews,
                    simpleMetadata.EntityUniqueKeys,
                );

                // Group once in source order. Each ApplicationInfo constructs its
                // own typed children for this provider, including duplicate IDs.
                type ApplicationChild = BaseMetadataRow & { ApplicationID: string };
                const entitiesByApp = GroupByUUID<ApplicationChild>(simpleMetadata.ApplicationEntities ?? [], row => row.ApplicationID);
                const settingsByApp = GroupByUUID<ApplicationChild>(simpleMetadata.ApplicationSettings ?? [], row => row.ApplicationID);
                const applications: ApplicationInfo[] = simpleMetadata.Applications.map((a: BaseMetadataRow & { ID: string }) => {
                    a.ApplicationEntities = entitiesByApp.Get(a.ID) ?? [];
                    a.ApplicationSettings = settingsByApp.Get(a.ID) ?? [];
                    return new ApplicationInfo(a, this);
                });

                // Both graphs were just constructed for this provider from private row copies.
                // Rewrapping an EntityInfo reads its Fields getter and hydrates the entire
                // catalog before any consumer needs a field. Leave these two slots empty
                // during generic hydration, then attach the typed arrays directly. Preserve
                // defensive reconstruction when a custom hook may return shared instances.
                const localEntities = this.PostProcessEntityMetadata === ProviderBase.prototype.PostProcessEntityMetadata;
                simpleMetadata.AllEntities = localEntities ? [] : entities;
                simpleMetadata.AllApplications = [];
                const returnMetadata = MetadataFromSimpleObjectWithoutUser(simpleMetadata, this);
                if (localEntities) returnMetadata.AllEntities = entities;
                returnMetadata.AllApplications = applications;
                returnMetadata.CurrentUser = await this.GetCurrentUser();

                this._lastMetadataLoadError = null;
                return returnMetadata;
            }
            else {
                this.recordMetadataLoadFailure(new Error('GetAllMetadata() - Error getting metadata from server' + (d ? ': ' + d.Status : '')));
            }
        }
        catch (e) {
            LogError(e);
            this._lastMetadataLoadError = e instanceof Error ? e : new Error(String(e));
        }
    }

    /**
     * MJ_Metadata items whose rows the assembly changes or keeps for deferred hydration.
     * Field values and permission rules must survive later edits to a shared dataset.
     * Entity rows get their
     * fields, permissions, relationships, settings, organic keys, alternate views and unique keys;
     * field rows their values and field permissions; organic keys their related entities;
     * applications their entities and settings. The entity array is also sorted.
     */
    private static readonly _assemblyPrivateItemCodes: ReadonlySet<string> =
        new Set(['Entities', 'EntityFields', 'EntityFieldValues', 'EntityFieldPermissions',
                 'EntityOrganicKeys', 'EntityIndexes', 'Applications']);

    /**
     * The MJ_Metadata rows keyed by item code, as {@link GetAllMetadata} assembles them: the items
     * that require isolation are shallow copies (a new array of new row objects), the rest are the
     * dataset's own arrays. The dataset's rows are the ones the dataset cache holds and serves to
     * every later reader — on a server, every client's metadata request — so writing child
     * collections onto them would send each entity's fields, permissions and relationships a second
     * time, nested inside the entity rows, with every response.
     */
    private static metadataAssemblyInput(dataset: DatasetResultType): Record<string, unknown[]> {
        const input: Record<string, unknown[]> = {};
        for (const item of dataset.Results ?? []) {
            const rows: unknown[] = Array.isArray(item.Results) ? item.Results : [];
            input[item.Code] = ProviderBase._assemblyPrivateItemCodes.has(item.Code)
                ? rows.map(row => ({ ...(row as Record<string, unknown>) }))
                : rows;
        }
        return input;
    }

    /** Logs a failed metadata download and keeps it for {@link LastMetadataLoadError}. */
    private recordMetadataLoadFailure(error: Error): void {
        LogError(error.message);
        this._lastMetadataLoadError = error;
    }
    

    /**
     * Subscribes to authentication and current-user change notifications (`LoggedIn`, `LoggedOut`,
     * and `RefreshCurrentUser` `CurrentUserChanged` events) and returns an unsubscribe function.
     * Allows `OnPush` UI components to immediately invalidate principal-scoped state without
     * polling or importing `@memberjunction/global` / `rxjs` directly (R12-H5).
     */
    public static OnCurrentUserChanged(callback: () => void): () => void {
        const sub = MJGlobal.Instance.GetEventListener(false).subscribe((event: MJEvent) => {
            if (
                event.event === MJEventType.LoggedIn ||
                event.event === MJEventType.LoggedOut ||
                (event.event === MJEventType.ComponentEvent && event.eventCode === 'CurrentUserChanged')
            ) {
                callback();
            }
        });
        return () => sub.unsubscribe();
    }

    /**
     * Refreshes the CurrentUser from the server and updates local metadata in place.
     * Useful on warm boot or when user roles/permissions change dynamically without
     * entity schema changes.
     */
    public async RefreshCurrentUser(): Promise<UserInfo | null> {
        try {
            const user = await this.GetCurrentUser();
            if (user && this._localMetadata) {
                const previousUserJson = this._localMetadata.CurrentUser
                    ? JSON.stringify(this._localMetadata.CurrentUser)
                    : null;
                this._localMetadata.CurrentUser = user;
                // Only re-persist the full metadata snapshot when the user record or roles
                // actually changed; on warm boots where CurrentUser is unchanged, skipping
                // SaveLocalMetadataToStorage avoids a multi-MB JSON.stringify + gzip + IDB
                // write pass on the main thread during startup.
                if (previousUserJson !== JSON.stringify(user)) {
                    MJGlobal.Instance.RaiseEvent({
                        component: this,
                        event: MJEventType.ComponentEvent,
                        eventCode: 'CurrentUserChanged',
                        args: user,
                    });
                    if (Object.prototype.hasOwnProperty.call(this, 'SaveLocalMetadataToStorage')) {
                        void this.SaveLocalMetadataToStorage();
                    } else {
                        this.ScheduleSaveLocalMetadataToStorage();
                    }
                }
                return user;
            }
        } catch (e) {
            LogError(`[Metadata Cache] RefreshCurrentUser failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        return null;
    }

    /**
     * Gets the current user information from the provider.
     * Must be implemented by subclasses to return user-specific data.
     * @returns Current user information including roles and permissions
     */
    protected abstract GetCurrentUser(): Promise<UserInfo> 

    /**
     * Post-processes entity metadata to establish relationships between entities and their child objects.
     * Links fields, permissions, relationships, and settings to their parent entities.
     * @param entities - Array of entity metadata
     * @param fields - Array of entity field metadata
     * @param fieldValues - Array of entity field value metadata
     * @param permissions - Array of entity permission metadata
     * @param relationships - Array of entity relationship metadata
     * @param settings - Array of entity settings metadata
     * @returns Processed array of EntityInfo instances with all relationships established
     */
    /**
     * Groups items into a Map keyed by a NormalizeUUID-transformed value.
     * Single-pass O(N) helper used to build pre-indexed lookup maps for
     * metadata post-processing, replacing repeated O(N*M) filter scans.
     */
    private groupByNormalizedUUID<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
        const map = new Map<string, T[]>();
        for (const item of items) {
            const key = NormalizeUUID(keyFn(item));
            let list = map.get(key);
            if (!list) {
                list = [];
                map.set(key, list);
            }
            list.push(item);
        }
        return map;
    }

    protected PostProcessEntityMetadata(
        entities: EntityMetadataRow[],
        fields: EntityFieldMetadataRow[],
        fieldValues: EntityFieldValueMetadataRow[],
        permissions: EntityChildMetadataRow[],
        relationships: EntityChildMetadataRow[],
        settings: EntityChildMetadataRow[],
        organicKeys?: OrganicKeyMetadataRow[],
        organicKeyRelatedEntities?: OrganicKeyRelatedEntityMetadataRow[],
        fieldPermissions?: EntityFieldPermissionMetadataRow[],
        alternateBaseViews?: EntityChildMetadataRow[],
        uniqueKeys?: EntityChildMetadataRow[],
    ): EntityInfo[] {
        const result: EntityInfo[] = [];

        // Sort entities alphabetically by name to ensure deterministic ordering
        // This prevents non-deterministic output in CodeGen and other metadata consumers
        const sortedEntities = entities.sort((a, b) => ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));

        if (fieldValues && fieldValues.length > 0) {
            const fieldValuesByFieldId = this.groupByNormalizedUUID(fieldValues, fv => fv.EntityFieldID);
            for (const f of fields) {
                f.EntityFieldValues = fieldValuesByFieldId.get(NormalizeUUID(f.ID)) || [];
            }
        }

        // Link field-level security records to their fields. Optional and typically absent:
        // the dataset item is only present on databases that have it, and the array is empty
        // in every deployment that has not configured field security — so the whole pass is
        // skipped rather than assigning an empty array to thousands of field rows.
        if (fieldPermissions && fieldPermissions.length > 0) {
            const fieldPermissionsByFieldId = this.groupByNormalizedUUID(fieldPermissions, fp => fp.EntityFieldID);
            for (const f of fields) {
                const fieldPerms = fieldPermissionsByFieldId.get(NormalizeUUID(f.ID));
                if (fieldPerms) {
                    f.EntityFieldPermissions = fieldPerms;
                }
            }
        }

        // Link organic key related entities to their parent organic keys
        if (organicKeys && organicKeyRelatedEntities && organicKeyRelatedEntities.length > 0) {
            const okreByOrganicKeyId = this.groupByNormalizedUUID(organicKeyRelatedEntities, okre => okre.EntityOrganicKeyID);
            for (const ok of organicKeys) {
                ok.EntityOrganicKeyRelatedEntities = okreByOrganicKeyId.get(NormalizeUUID(ok.ID)) || [];
            }
        }

        const fieldsByEntityId = this.groupByNormalizedUUID(fields, f => f.EntityID);
        const permissionsByEntityId = this.groupByNormalizedUUID(permissions, p => p.EntityID);
        const relationshipsByEntityId = this.groupByNormalizedUUID(relationships, r => r.EntityID);
        const settingsByEntityId = this.groupByNormalizedUUID(settings, s => s.EntityID);
        const activeOrganicKeysByEntityId = organicKeys
            ? this.groupByNormalizedUUID(organicKeys.filter(ok => ok.Status === 'Active'), ok => ok.EntityID)
            : new Map<string, OrganicKeyMetadataRow[]>();
        const alternateBaseViewsByEntityId = alternateBaseViews && alternateBaseViews.length > 0
            ? this.groupByNormalizedUUID(alternateBaseViews, abv => abv.EntityID)
            : new Map<string, EntityChildMetadataRow[]>();
        const uniqueKeysByEntityId = uniqueKeys && uniqueKeys.length > 0
            ? this.groupByNormalizedUUID(uniqueKeys, uk => uk.EntityID)
            : new Map<string, EntityChildMetadataRow[]>();

        for (const e of sortedEntities) {
            const entityIdKey = NormalizeUUID(e.ID);

            const entityFields = fieldsByEntityId.get(entityIdKey) || [];
            e.EntityFields = entityFields.sort((a, b) => (a.Sequence - b.Sequence) || ordinalCompare(a.Name, b.Name) || ordinalCompare(a.ID, b.ID));
            e.EntityPermissions = permissionsByEntityId.get(entityIdKey) || [];
            e.EntityRelationships = relationshipsByEntityId.get(entityIdKey) || [];
            e.EntitySettings = settingsByEntityId.get(entityIdKey) || [];

            // Link active organic keys to the entity
            if (organicKeys) {
                e.EntityOrganicKeys = activeOrganicKeysByEntityId.get(entityIdKey) || [];
            }
            if (alternateBaseViews) {
                e.EntityAlternateBaseViews = alternateBaseViewsByEntityId.get(entityIdKey) || [];
            }
            if (uniqueKeys) {
                e.EntityUniqueKeys = uniqueKeysByEntityId.get(entityIdKey) || [];
            }
            result.push(new EntityInfo(e, this));
        }

        // Check for schema name collision: if both 'MJ' and 'MJCustom' schemas exist,
        // the class name prefix for 'MJ' is 'MJCustom' which would collide with the
        // 'MJCustom' schema's natural prefix. This is an extremely unlikely scenario but
        // would cause silent class name collisions that are very hard to debug.
        const distinctSchemas = new Set(result.map(e => e.SchemaName?.toLowerCase()));
        if (distinctSchemas.has('mj') && distinctSchemas.has('mjcustom')) {
            LogError(`SCHEMA COLLISION DETECTED: Your database contains both 'MJ' and 'MJCustom' schemas. ` +
                `The 'MJ' schema uses 'MJCustom' as its class name prefix (to avoid colliding with the core '__mj' schema's 'MJ' prefix), ` +
                `which collides with the 'MJCustom' schema's natural prefix. ` +
                `Please rename one of these schemas to avoid class name collisions in generated TypeScript code, GraphQL types, and resolvers.`);
        }

        return result;
    }

    /**
     * Gets the configuration data that was provided to the provider.
     * @returns The provider configuration including schema filters
     */
    get ConfigData(): ProviderConfigDataBase {
        return this._ConfigData;
    }

    /**
     * Gets all entity metadata in the system.
     * @returns Array of EntityInfo objects representing all entities
     */
    public get Entities(): EntityInfo[] {
        return this._localMetadata.AllEntities;
    }

    public EntityByName(entityName: string): EntityInfo | undefined {
        if (!entityName) return undefined;
        const key = entityName.trim().toLowerCase();
        if (this._entityMapByName.size > 0) {
            return this._entityMapByName.get(key);
        }
        // Fallback to linear search if maps haven't been built yet
        return this.Entities.find(e => e.Name.trim().toLowerCase() === key);
    }

    public EntityByID(entityID: string): EntityInfo | undefined {
        if (!entityID) return undefined;
        const key = NormalizeUUID(entityID);
        if (this._entityMapByID.size > 0) {
            return this._entityMapByID.get(key);
        }
        // Fallback to linear search if maps haven't been built yet
        return this.Entities.find(e => UUIDsEqual(e.ID, entityID));
    }

    /**
     * Gets all application metadata in the system.
     * @returns Array of ApplicationInfo objects representing all applications
     */
    public get Applications(): ApplicationInfo[] {
        return this._localMetadata.AllApplications;
    }
    /**
     * Gets the current user's information including roles and permissions.
     * @returns UserInfo object for the authenticated user
     */
    public get CurrentUser(): UserInfo {
        return this._localMetadata.CurrentUser;
    }
    /**
     * Gets all security roles defined in the system.
     * @returns Array of RoleInfo objects representing all roles
     */
    public get Roles(): RoleInfo[] {
        return this._localMetadata.AllRoles;
    }
    /**
     * Gets all row-level security filters defined in the system.
     * @returns Array of RowLevelSecurityFilterInfo objects for data access control
     */
    public get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._localMetadata.AllRowLevelSecurityFilters;
    }
    /**
     * Gets all audit log types defined for tracking system activities.
     * @returns Array of AuditLogTypeInfo objects
     */
    public get AuditLogTypes(): AuditLogTypeInfo[] {
        return this._localMetadata.AllAuditLogTypes;
    }
    /**
     * Gets all authorization definitions in the system.
     * @returns Array of AuthorizationInfo objects defining permissions
     */
    public get Authorizations(): AuthorizationInfo[] {
        return this._localMetadata.AllAuthorizations;
    }
    /**
     * Gets the flat collection of authorization-role assignments.
     * Consumed lazily by {@link AuthorizationInfo.Roles} — consumers should
     * prefer accessing roles through `AuthorizationInfo.Roles` rather than
     * filtering this array directly.
     * @returns Array of AuthorizationRoleInfo join-table objects
     */
    public get AuthorizationRoles(): AuthorizationRoleInfo[] {
        return this._localMetadata.AllAuthorizationRoles;
    }
    /** Whether {@link deprecatedQueryMetadata} has logged its warning in this process. */
    private static _queryMetadataWarningLogged = false;

    /**
     * What a deprecated query-metadata getter returns: the loaded array when the provider loads query
     * metadata, otherwise an empty array and a warning, logged once per process, naming the
     * replacement.
     */
    private deprecatedQueryMetadata<T>(items: T[], getterName: string): T[] {
        if (this.LoadsQueryMetadata) {
            return items;
        }
        if (!ProviderBase._queryMetadataWarningLogged) {
            ProviderBase._queryMetadataWarningLogged = true;
            LogWarning(
                `Metadata.${getterName} and the other query-metadata getters are empty: query metadata is not loaded into the ` +
                `metadata object. Use QueryEngine from @memberjunction/core-entities, or set LoadQueryMetadata ` +
                `(databaseSettings.loadQueryMetadata on MJAPI) until the code is migrated.`,
                'Metadata'
            );
        }
        return [];
    }

    /**
     * @deprecated Use `QueryEngine.Instance.Queries` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get Queries(): QueryInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueries, 'Queries');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.Categories` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryCategories(): QueryCategoryInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryCategories, 'QueryCategories');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.Fields` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryFields(): QueryFieldInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryFields, 'QueryFields');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.Permissions` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryPermissions(): QueryPermissionInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryPermissions, 'QueryPermissions');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.QueryEntities` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryEntities(): QueryEntityInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryEntities, 'QueryEntities');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.Parameters` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryParameters(): QueryParameterInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryParameters, 'QueryParameters');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.Dependencies` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QueryDependencies(): QueryDependencyInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQueryDependencies, 'QueryDependencies');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.SQLDialects` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get SQLDialects(): SQLDialectInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllSQLDialects, 'SQLDialects');
    }
    /**
     * @deprecated Use `QueryEngine.Instance.QuerySQLs` from `@memberjunction/core-entities`. Empty unless the
     * provider is configured with `LoadQueryMetadata`; removed in 7.0.
     */
    public get QuerySQLs(): QuerySQLInfo[] {
        return this.deprecatedQueryMetadata(this._localMetadata.AllQuerySQLs, 'QuerySQLs');
    }
    /**
     * Gets all library definitions in the system.
     * @returns Array of LibraryInfo objects representing code libraries
     */
    public get Libraries(): LibraryInfo[] {
        return this._localMetadata.AllLibraries;
    }
    /**
     * Gets all explorer navigation items including inactive ones.
     * @returns Array of all ExplorerNavigationItem objects
     */
    public get AllExplorerNavigationItems(): ExplorerNavigationItem[] {
        return this._localMetadata.AllExplorerNavigationItems;
    }
    private _cachedVisibleExplorerNavigationItems: ExplorerNavigationItem[] = null;
    /**
     * Gets only active explorer navigation items sorted by sequence.
     * Results are cached for performance.
     * @returns Array of active ExplorerNavigationItem objects
     */
    public get VisibleExplorerNavigationItems(): ExplorerNavigationItem[] {
        // filter and sort once and cache
        if (!this._cachedVisibleExplorerNavigationItems)
            this._cachedVisibleExplorerNavigationItems = this._localMetadata.AllExplorerNavigationItems.filter(e => e.IsActive).sort((a, b) => a.Sequence - b.Sequence);
        return this._cachedVisibleExplorerNavigationItems;
    }

    /**
     * Refreshes all metadata from the server.
     * Respects the AllowRefresh flag from subclasses.
     * @returns True if refresh was initiated or allowed
     */
    public async Refresh(providerToUse?: IMetadataProvider): Promise<boolean> {
        // do nothing here, but set a _refresh flag for next time things are requested
        if (this.AllowRefresh) {
            this._refresh = true;
            return this.Config(this._ConfigData, providerToUse);
        }
        else
            return true; // subclass is telling us not to do any refresh ops right now
    }

    /**
     * The same hard reload as {@link Refresh}, but the metadata dataset's reads join the ambient
     * transaction for the duration of the call (MJ#4836).
     *
     * A timer-driven refresh must stay on the pool so it cannot land beside COMMIT (#4514).
     * The caller that owns the transaction — `mj sync push`, between its own writes — is the
     * one case that has to see its uncommitted metadata rows, and it waits for this call, so
     * the read cannot race the commit.
     */
    public async RefreshWithinTransaction(providerToUse?: IMetadataProvider): Promise<boolean> {
        this._metadataReadsJoinTransaction = true;
        try {
            return await this.Refresh(providerToUse);
        } finally {
            this._metadataReadsJoinTransaction = false;
        }
    }

    /**
     * Checks if local metadata is out of date and needs refreshing.
     * Compares local timestamps with server timestamps.
     * @param bypassMinCheckInterval - When true, skips the {@link MinRefreshCheckIntervalMs}
     * throttle. Event-driven callers pass true: they hold positive evidence that a metadata
     * member entity was just written, and the throttle otherwise answers "fresh" for any check
     * arriving within the window of the previous one — which would silently drop the second of
     * two permission changes made less than the window apart. For the same reason a bypassing
     * caller always runs its own check, even while another is in flight: that check may have
     * started before the write.
     *
     * The throttle is armed only when the status request succeeded (returned timestamps). A
     * check that throws or returns no timestamps leaves it unarmed, so a retried boot inside
     * the window really checks instead of reading "current" and loading nothing (#4887).
     * A non-bypassing caller arriving while a check is in flight is told no refresh is needed,
     * as the in-flight owner acts on the answer; that keeps N engines starting together down to
     * one request. It must not share the owner's answer: a shared `true` would send every caller
     * into its own full metadata reload (preValidateAndRefresh / backgroundValidateAndRefresh /
     * RefreshIfNeeded load outside Config's reload single-flight). For the same reason it gets
     * `false`, not the owner's rejection, when the owner's check throws.
     * @returns True if refresh is needed, false otherwise
     *
     * @remarks
     * This is a **freshness question, not a load**, so it never throws on an unreachable
     * server. {@link ReadRemoteMetadataTimestamps} reports whether the server was reached at
     * all, and when it was NOT the honest answer here depends on whether we hold anything to
     * serve:
     *
     * - **We hold local metadata** → answer `false` ("do not tear this down"). The cached
     *   snapshot may be a few seconds stale; a rejected status query is no reason to throw
     *   it away, and every caller of this method treats `false` as "carry on with what you
     *   have".
     * - **We hold nothing** → answer `true`, so the caller attempts a real load against the
     *   actual metadata fetch. That load logs its own failure and leaves the graph empty;
     *   `SetupGraphQLClient` turns an empty graph into an error carrying it, while a caller
     *   that only checks {@link Config}'s return value sees `true`.
     *
     * Before this, an unreachable status query propagated an exception out of
     * {@link Config} and the Explorer's single boot catch turned it into a non-retryable
     * "System Error" — the whole app dead over a freshness check it did not need an answer
     * to. The two warm callers ({@link backgroundValidateAndRefresh},
     * {@link preValidateAndRefresh}) already caught it; {@link Config} did not.
     */
    public async CheckToSeeIfRefreshNeeded(providerToUse?: IMetadataProvider, bypassMinCheckInterval?: boolean): Promise<boolean> {
        if (!this.AllowRefreshCheck) return false;

        if (!bypassMinCheckInterval && this._refreshCheckInFlight) {
            LogStatusEx({ message: `[RefreshCheck] Skipped — a check is already in flight; its caller acts on the answer`, verboseOnly: true });
            return false;
        }

        const now = Date.now();
        if (!bypassMinCheckInterval && (now - this._lastRefreshCheckAt) < ProviderBase.MinRefreshCheckIntervalMs) {
            LogStatusEx({
                message: `[RefreshCheck] Skipped — last check was ${now - this._lastRefreshCheckAt}ms ago (min interval ${ProviderBase.MinRefreshCheckIntervalMs}ms)`,
                verboseOnly: true
            });
            return false;
        }

        const check = this.runRefreshCheck(providerToUse);
        this._refreshCheckInFlight = check;
        try {
            return await check;
        }
        finally {
            // A bypassing caller may have replaced the slot with its own newer check while this
            // one ran; only the check that still owns the slot clears it.
            if (this._refreshCheckInFlight === check) {
                this._refreshCheckInFlight = null;
            }
        }
    }

    /**
     * One refresh check: fetch the remote timestamps, arm the throttle only on success, bring the
     * in-memory snapshot up to the stored one, then compare. The third step is what makes the
     * answer correct in a fleet — a peer may have written a newer snapshot to the shared store
     * since this process last loaded — and {@link syncLocalMetadataFromStorage} keeps it cheap by
     * reading the whole snapshot only when the stored timestamps say it could have changed.
     */
    private async runRefreshCheck(providerToUse?: IMetadataProvider): Promise<boolean> {
        const gotTimestamps = await this.RefreshRemoteMetadataTimestamps(providerToUse);
        // Read the reachability flag in the SAME synchronous turn the await above resumed in —
        // before the next await can let a concurrent check overwrite it.
        const serverReached = this._lastRemoteTimestampReadReached;
        this._checkedRemoteMetadataTimestamps = gotTimestamps ? this._latestRemoteMetadataTimestamps : null;
        if (gotTimestamps) {
            this._lastRefreshCheckAt = Date.now();
        }
        await this.syncLocalMetadataFromStorage();

        if (!gotTimestamps && !serverReached) {
            // Could not ask the server. `LocalMetadataObsolete()` would answer `true` here
            // purely because the remote timestamp list is empty — a "yes, reload everything"
            // derived from the absence of an answer rather than from any comparison.
            const haveLocal = (this._localMetadata?.AllEntities?.length ?? 0) > 0;
            if (haveLocal) {
                LogError(
                    `[RefreshCheck] Could not read metadata timestamps from the server — serving the ` +
                    `cached metadata snapshot (${this._localMetadata.AllEntities.length} entities) and ` +
                    `deferring the staleness check to the next call.`
                );
                return false;
            }
            LogError(
                `[RefreshCheck] Could not read metadata timestamps from the server and there is no ` +
                `cached snapshot to fall back on — reporting a refresh as needed so the caller loads ` +
                `metadata; that load reports its own failure.`
            );
            return true;
        }

        return this.LocalMetadataObsolete();
    }

    /**
     * Brings the in-memory metadata up to the stored snapshot before a staleness check.
     *
     * The full snapshot (several MB compressed) is read only when it may differ from what this
     * process holds: nothing is held yet, or the stored timestamps are not the ones this process
     * last loaded or saved — another process sharing the store wrote a newer snapshot, or the
     * store was cleared. Otherwise only the small timestamps key is read. Reading and parsing the
     * whole snapshot on every periodic check cost each server ~230 ms per poll on a shared cache
     *.
     */
    private async syncLocalMetadataFromStorage(): Promise<void> {
        const ls = this.LocalStorageProvider;
        if (ls && this._storedTimestampsRaw !== undefined && this._localMetadata?.AllEntities?.length) {
            try {
                const tsKey = this.LocalStoragePrefix + ProviderBase.localStorageTimestampsKey;
                const stored = (await ls.GetItems<string>([tsKey])).get(tsKey) ?? null;
                if (stored === this._storedTimestampsRaw) {
                    return;
                }
            } catch (e) {
                LogError(`[Metadata Cache] Reading stored metadata timestamps failed, loading the full snapshot: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        await this.LoadLocalMetadataFromStorage();
    }

    /**
     * Refreshes metadata only if needed based on timestamp comparison.
     * Combines check and refresh into a single operation.
     * @param bypassMinCheckInterval - Passed through to {@link CheckToSeeIfRefreshNeeded};
     * event-driven callers set true so the throttle cannot eat a check they have positive
     * evidence for.
     * @returns True if refresh was successful or not needed
     */
    public async RefreshIfNeeded(providerToUse?: IMetadataProvider, bypassMinCheckInterval?: boolean): Promise<boolean> {
        if (await this.CheckToSeeIfRefreshNeeded(providerToUse, bypassMinCheckInterval)) {
            // Reload only what changed (see MetadataRefreshScope): nothing, the saved-query family
            // (fresh timestamps, no cache layer; a failed read is retried), or everything (a hard
            // Refresh()).
            const scope = this.MetadataRefreshScope();
            if (scope.Kind === 'none') {
                this.markMetadataCurrent();
                return true;
            }
            if (scope.Kind === 'scoped') {
                // Reuse the stored stamps while they come from the latest successful check; after a
                // failed check read, or a read stored by another caller, the pass reads them again.
                const stampsFresh = this._checkedRemoteMetadataTimestamps != null
                    && this._checkedRemoteMetadataTimestamps === this._latestRemoteMetadataTimestamps;
                return this.ReloadMetadata(true, providerToUse, true, stampsFresh);
            }
            LogStatus(`[Metadata] Full reload needed: ${scope.Reason}`);
            return this.Refresh(providerToUse);
        }
        else
            return true;
    }


    private static isGetEntityObjectOptions(
        value: CompositeKey | GetEntityObjectOptions | UserInfo | undefined
    ): value is GetEntityObjectOptions {
        return (
            typeof value === 'object' &&
            value !== null &&
            !(value instanceof CompositeKey) &&
            !(value instanceof UserInfo) &&
            'SkipNewRecord' in value
        );
    }

    /**
     * Creates a new instance of a BaseEntity subclass for the specified entity and automatically calls NewRecord() to initialize it.
     * This method serves as the core implementation for entity instantiation in the MemberJunction framework.
     * 
     * @param entityName - The name of the entity to create (must exist in metadata)
     * @param contextUser - Optional user context for permissions and audit tracking
     * @returns Promise resolving to the newly created entity instance with NewRecord() called
     * @throws Error if entity name is not found in metadata or if instantiation fails
     */
    public async GetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;
    
    /**
     * Creates a new instance of a BaseEntity subclass and loads an existing record using the provided key.
     * This overload provides a convenient way to instantiate and load in a single operation.
     * 
     * @param entityName - The name of the entity to create (must exist in metadata)
     * @param loadKey - CompositeKey containing the primary key value(s) for the record to load
     * @param contextUser - Optional user context for permissions and audit tracking
     * @returns Promise resolving to the entity instance with the specified record loaded
     * @throws Error if entity name is not found, instantiation fails, or record cannot be loaded
     */
    public async GetEntityObject<T extends BaseEntity>(entityName: string, options: GetEntityObjectOptions, contextUser?: UserInfo): Promise<T>;
    public async GetEntityObject<T extends BaseEntity>(entityName: string, loadKey: CompositeKey, contextUser?: UserInfo): Promise<T>;
    
    public async GetEntityObject<T extends BaseEntity>(
        entityName: string, 
        loadKeyOrOptionsOrContextUser?: CompositeKey | GetEntityObjectOptions | UserInfo,
        contextUser?: UserInfo
    ): Promise<T> {
        try {
            // Determine which overload was called
            let actualLoadKey: CompositeKey | undefined;
            let actualOptions: GetEntityObjectOptions | undefined;
            let actualContextUser: UserInfo | undefined;
            
            if (loadKeyOrOptionsOrContextUser instanceof CompositeKey) {
                // Overload: entityName, loadKey, contextUser
                actualLoadKey = loadKeyOrOptionsOrContextUser;
                actualContextUser = contextUser;
            } else if (ProviderBase.isGetEntityObjectOptions(loadKeyOrOptionsOrContextUser)) {
                // Overload: entityName, options, contextUser
                actualOptions = loadKeyOrOptionsOrContextUser;
                actualContextUser = contextUser;
            } else if (contextUser !== undefined) {
                // Overload with null/undefined loadKey: entityName, null/undefined, contextUser
                actualLoadKey = undefined;
                actualContextUser = contextUser;
            } else {
                // First overload: entityName, contextUser
                actualContextUser = loadKeyOrOptionsOrContextUser;
            }

            const entity: EntityInfo = this.EntityByName(entityName);
            if (entity) {
                // Use the MJGlobal Class Factory to do our object instantiation - we do NOT use metadata for this anymore, doesn't work well to have file paths with node dynamically at runtime
                // type reference registration by any module via MJ Global is the way to go as it is reliable across all platforms.
                try {
                    let newObject: T | null;
                    try {
                        newObject = MJGlobal.Instance.ClassFactory.CreateInstance<T>(BaseEntity, entityName, entity, this);
                    } catch (instErr) {
                        // The highest-priority registered class for this entity failed to
                        // construct in the current runtime context — most commonly a
                        // server-only entity subclass (e.g. *EntityServer) instantiated
                        // inside a client/GraphQL process, where its constructor intentionally
                        // throws. Fall back to the generic BaseEntity (key=null skips the
                        // subclass lookup and uses the base class), which is exactly what a
                        // context WITHOUT that subclass registered — a real browser client —
                        // resolves. Reads/materialization still work over the wire; only
                        // server-only behaviors are unavailable, which is correct on the client.
                        LogError(`GetEntityObject: the registered class for '${entityName}' failed to construct (${instErr instanceof Error ? instErr.message : String(instErr)}); falling back to BaseEntity.`);
                        newObject = MJGlobal.Instance.ClassFactory.CreateInstance<T>(BaseEntity, null, entity, this);
                    }
                    if (!newObject) {
                        // ClassFactory returned null (missing base class / null registration) —
                        // surface a clear, actionable error rather than letting a null propagate
                        // to a downstream `.constructor`/`.LoadFromData` crash.
                        throw new Error(`Entity '${entityName}' could not be instantiated — MJGlobal ClassFactory returned null. Ensure LoadGeneratedEntities()/LoadCoreEntities() has run so the entity's class is registered.`);
                    }
                    // Always rebind. ClassFactory passes `(Entity, this)` into the constructor,
                    // but a 1-arg subclass (`constructor(Entity) { super(Entity); }`) silently
                    // drops the provider. Without this, ProviderToUse falls back to the global
                    // host and a nested save on an independent instance deadlocks on FKs.
                    newObject.BindProvider(this as unknown as IEntityDataProvider);
                    await newObject.Config(actualContextUser);

                    // Initialize IS-A parent entity composition chain before any data operations
                    await newObject.InitializeParentEntity();
                    // Construct declared embedded peers (no NewRecord/Load yet) so NewRecord()
                    // can provision required FKs synchronously and Load() can fill them.
                    await newObject.InitializeEmbeddedRecords();

                    if (actualLoadKey) {
                        // Load existing record
                        const loadResult = await newObject.InnerLoad(actualLoadKey);
                        if (!loadResult) {
                            throw new Error(`Failed to load ${entityName} with key: ${actualLoadKey.ToString()}`);
                        }
                    } else if (!actualOptions?.SkipNewRecord) {
                        // whenever we create a new object we want it to start
                        // out as a new record, so we call NewRecord() on it
                        newObject.NewRecord();
                    }

                    return newObject;
                }
                catch (e) {
                    LogError(e)
                    throw new Error(`Entity ${entityName} could not be instantiated via MJGlobal Class Factory.  Make sure you have registered the class reference with MJGlobal.Instance.ClassFactory.Register(). ALSO, make sure you call LoadGeneratedEntities() from the GeneratedEntities project within your project as tree-shaking sometimes removes subclasses and could be causing this error!`);
                }
            }
            else
                throw new Error(`Entity ${entityName} not found in metadata`);
          } catch (ex) {
            LogError(ex);
            return null;
          }
    }

    /**
     * Instantiates a `BaseEntity` subclass using explicit {@link GetEntityObjectOptions}
     * (for example `{ SkipNewRecord: true }` prior to `LoadFromData`).
     */
    public GetEntityObjectWithOptions<T extends BaseEntity>(
        entityName: string,
        options: GetEntityObjectOptions,
        contextUser?: UserInfo
    ): Promise<T> {
        return this.GetEntityObject<T>(entityName, options, contextUser);
    }

    /**
     * Returns a list of dependencies - records that are linked to the specified Entity/RecordID combination. A dependency is as defined by the relationships in the database. The MemberJunction metadata that is used
     * for this simply reflects the foreign key relationships that exist in the database. The CodeGen tool is what detects all of the relationships and generates the metadata that is used by MemberJunction. The metadata in question
     * is within the EntityField table and specifically the RelatedEntity and RelatedEntityField columns. In turn, this method uses that metadata and queries the database to determine the dependencies. To get the list of entity dependencies
     * you can use the utility method GetEntityDependencies(), which doesn't check for dependencies on a specific record, but rather gets the metadata in one shot that can be used for dependency checking.
     * @param entityName the name of the entity to check
     * @param CompositeKey the values of the primary key of the record to check
     * @param contextUser optional user context (or options when called with 3 arguments)
     * @param options optional filtering options for dependency discovery
     */
    public abstract GetRecordDependencies(entityName: string, CompositeKey: CompositeKey, contextUser?: UserInfo | GetRecordDependenciesOptions, options?: GetRecordDependenciesOptions): Promise<RecordDependency[]> 

    /**
     * Returns a list of record IDs that are possible duplicates of the specified record. 
     * 
     * @param params object containing many properties used in fetching records and determining which ones to return
     */
    public abstract GetRecordDuplicates(params: PotentialDuplicateRequest, contextUser?: UserInfo): Promise<PotentialDuplicateResponse>

    /**
     * Returns a list of entity dependencies, basically metadata that tells you the links to this entity from all other entities.
     * @param entityName 
     * @returns 
     */
    public async GetEntityDependencies(entityName: string): Promise<EntityDependency[]> {
        // using our metadata, find all of the foreign keys that point to this entity
        // go through each entity and find all the fields that have a RelatedEntity = entityName
        try {
            const eName = entityName.trim().toLowerCase();
            const result: EntityDependency[] = [];
            for (let re of this.Entities) {
                const relatedFields = re.Fields.filter(f => f.RelatedEntity?.trim().toLowerCase() === eName);
                // we now have all the fields, so let's create the EntityDependency objects
                relatedFields.map(f => {
                    result.push({
                        EntityName: entityName,
                        RelatedEntityName: re.Name,
                        FieldName: f.Name
                    });
                });
            }

            return result;
        }
        catch (e) {
            LogError(e);
            throw e;
        }
    }


    /**
     * This method will merge two or more records based on the request provided. The RecordMergeRequest type you pass in specifies the record that will survive the merge, the records to merge into the surviving record, and an optional field map that can update values in the surviving record, if desired. The process followed is:
     * 1. A transaction is started
     * 2. The surviving record is loaded and fields are updated from the field map, if provided, and the record is saved. If a FieldMap not provided within the request object, this step is skipped.
     * 3. For each of the records that will be merged INTO the surviving record, we call the GetEntityDependencies() method and get a list of all other records in the database are linked to the record to be deleted. We then go through each of those dependencies and update the link to point to the SurvivingRecordID and save the record.
     * 4. The record to be deleted is then deleted.
     * 5. The transaction is committed if all of the above steps are succesful, otherwise it is rolled back.
     * 
     * The return value from this method contains detailed information about the execution of the process. In addition, all attempted merges are logged in the RecordMergeLog and RecordMergeDeletionLog tables.
     * 
     * @param request 
     * @returns 
     */
    public abstract MergeRecords(request: RecordMergeRequest, contextUser?: UserInfo, options?: EntityMergeOptions): Promise<RecordMergeResult>  


    /**
     * Retrieves a dataset by name. When `forceRefresh` is true, bypasses any in-memory or local cache
     * and fetches directly from the database. When false (default), server-side providers may serve
     * from LocalCacheManager if `TrustLocalCacheCompletely` is true.
     * @param datasetName
     * @param itemFilters
     * @param contextUser
     * @param providerToUse
     * @param forceRefresh When true, bypasses all caching and fetches fresh data from the database
     */
    public abstract GetDatasetByName(datasetName: string, itemFilters?: DatasetItemFilterType[], contextUser?: UserInfo, providerToUse?: IMetadataProvider, forceRefresh?: boolean): Promise<DatasetResultType>;

    /**
     * Fetches only the specified `itemCodes` of a dataset. Subclasses (`GenericDatabaseProvider`,
     * `GraphQLDataProvider`) override this to query/transfer only the requested items; the default
     * implementation falls back to `GetDatasetByName` and filters the returned items.
     */
    public async GetDatasetItemsByCode(
        datasetName: string,
        itemCodes: string[],
        itemFilters?: DatasetItemFilterType[],
        contextUser?: UserInfo,
        providerToUse?: IMetadataProvider,
    ): Promise<DatasetResultType> {
        const full = await this.GetDatasetByName(datasetName, itemFilters, contextUser, providerToUse);
        if (!full?.Success || !Array.isArray(full.Results) || !itemCodes || itemCodes.length === 0) {
            return full;
        }
        const wanted = new Set(itemCodes.map((c) => c.trim().toLowerCase()));
        return {
            ...full,
            Results: full.Results.filter((item) => wanted.has((item.Code ?? '').trim().toLowerCase())),
        };
    }
    /**
     * Retrieves the date status information for a dataset and all its items from the server. This method will match the datasetName and itemFilters to the server's dataset and item filters to determine a match
     * @param datasetName 
     * @param itemFilters 
     */
    public abstract GetDatasetStatusByName(datasetName: string, itemFilters?: DatasetItemFilterType[], contextUser?: UserInfo, providerToUse?: IMetadataProvider): Promise<DatasetStatusResultType>;

    /**
     * Gets a database by name, if required, and caches it in a format available to the client (e.g. IndexedDB, LocalStorage, File, etc). The cache method is Provider specific
     * If itemFilters are provided, the combination of datasetName and the filters are used to determine a match in the cache
     * @param datasetName 
     * @param itemFilters 
     */
    public async GetAndCacheDatasetByName(datasetName: string, itemFilters?: DatasetItemFilterType[], contextUser?: UserInfo, providerToUse?: IMetadataProvider): Promise<DatasetResultType> {
        // The key, request (including schema retries) and write must agree even if
        // the caller edits a filter while local storage or the server is responding.
        if (itemFilters) itemFilters = itemFilters.map(filter => ({ ItemCode: filter.ItemCode, Filter: filter.Filter }));
        const ls = this.LocalStorageProvider;
        const key = ls ? this.GetDatasetCacheKey(datasetName, itemFilters) : null;
        const dateKey = key ? key + '_date' : null;

        // ── Single batched read: data + date in one IDB transaction ────────────
        // Previously this path issued 3 sequential reads of the data key (existence
        // check, staleness check, materialize) plus 1 read of the date key. Now we
        // pull both keys in one transaction up front and reuse the in-memory data
        // for staleness checking and the return value.
        let cachedDataset: DatasetResultType | null = null;
        let cachedDateStr: string | null = null;
        if (ls && key && dateKey) {
            const both = await ls.GetItems<DatasetResultType | string>([key, dateKey], ProviderBase.DatasetCacheCategory);
            const rawData = both.get(key);
            const rawDate = both.get(dateKey);
            // Type guards — entries can be either depending on which key matched.
            // (The cache writes data under `key` and the ISO date string under `dateKey`,
            // so this is safe so long as the cache hasn't been corrupted.)
            cachedDataset = (rawData && typeof rawData !== 'string') ? rawData as DatasetResultType : null;
            cachedDateStr = (typeof rawDate === 'string') ? rawDate : null;
        }

        let status: DatasetStatusResultType | undefined;
        let ambiguous: UUIDSet | undefined;
        if (cachedDataset && cachedDateStr) {
            // We have a candidate cache entry — confirm freshness with the server.
            const localDate = new Date(cachedDateStr);
            try {
                status = await this.GetDatasetStatusByName(datasetName, itemFilters, contextUser, providerToUse);
            }
            catch (e) {
                // Only the TRANSPORT failing earns the fallback. A server that answered "no"
                // (an identity without the scope, a validation rejection) gave a definite
                // answer that waiting will not change, and the cache would hand the caller
                // exactly what the server just declined to — so that propagates as it always did.
                if (!IsTransportError(e)) {
                    throw e;
                }
                // We are HOLDING a complete cached dataset and only asked whether it is still
                // current. A failed freshness question is not grounds for throwing the answer
                // away and propagating: the line below re-fetches the whole dataset from the
                // same unreachable server, so the alternative to serving this cache is an
                // exception, not fresher data. Serve it and say so.
                LogError(
                    `GetAndCacheDatasetByName('${datasetName}'): the freshness check failed — ` +
                    `${e instanceof Error ? e.message : String(e)}. Serving the cached dataset ` +
                    `(cached ${cachedDateStr}), which may be stale.`
                );
                return cachedDataset;
            }
            if (status?.Success && status.EntityUpdateDates?.length) {
                ambiguous = ProviderBase.RepeatedDatasetEntities(status.EntityUpdateDates, entry => entry.EntityID);
            }
            const serverDate = this.validDatasetDate(status?.LatestUpdateDate);
            if (!ambiguous?.Size && status?.Success && serverDate && localDate.getTime() >= serverDate.getTime()) {
                // Timestamps suggest cache is fresh; verify per-entity row counts to
                // catch deleted rows (timestamp comparison alone misses pure deletes).
                // Shared with IsDatasetCacheUpToDate so the two cannot drift again.
                if (this.DatasetRowCountsMatch(cachedDataset, status)) {
                    return cachedDataset;
                }
            }

            // Warm-stale delta sync: when only a subset of dataset items changed since our cached
            // copy, fetch ONLY those stale item codes via GetDatasetItemsByCode and merge them into
            // the cached dataset instead of downloading the entire dataset wholesale.
            if (
                status?.Success &&
                Array.isArray(status.EntityUpdateDates) &&
                status.EntityUpdateDates.length > 1 &&
                status.EntityUpdateDates.length === cachedDataset.Results?.length &&
                !ambiguous?.Size &&
                Array.isArray(cachedDataset.Results) &&
                cachedDataset.Results.length > 0 &&
                this.supportsNativeDatasetItemDelta()
            ) {
                const staleCodes = this.findStaleDatasetItemCodes(cachedDataset, status, localDate);
                if (staleCodes.length > 0 && staleCodes.length < status.EntityUpdateDates.length) {
                    try {
                        const delta = await this.GetDatasetItemsByCode(datasetName, staleCodes, itemFilters, contextUser, providerToUse);
                        if (this.hasCompleteDatasetDelta(delta, staleCodes)) {
                            const merged = this.mergeDatasetItemDelta(cachedDataset, delta, status);
                            // A different replica can answer the delta. Never certify older
                            // or missing rows with the fresher status read from its peer.
                            if (this.DatasetRowCountsMatch(merged, status) &&
                                this.findStaleDatasetItemCodes(merged, status, localDate).length === 0) {
                                await this.CacheDataset(datasetName, itemFilters, merged);
                                return merged;
                            }
                        }
                    } catch (error) {
                        if (error instanceof DatasetContextChangedError) throw error;
                        // Fall through to full GetDatasetByName (e.g. older server without GetDatasetItemsByCode)
                    }
                }
            }
        }

        // Cold path or stale: fetch from server and cache only when the load succeeded.
        let dataset = await this.GetDatasetByName(datasetName, itemFilters, contextUser, providerToUse, !!ambiguous?.Size);
        if (dataset?.Success && status?.Success && this.datasetResponseBehindStatus(dataset, status, ambiguous)) {
            // A full read can land on the same stale peer as a rejected delta.
            // Retry once, bypassing local slots where the provider supports it.
            dataset = await this.GetDatasetByName(datasetName, itemFilters, contextUser, providerToUse, true);
            if (dataset?.Success && this.datasetResponseBehindStatus(dataset, status, ambiguous)) {
                await this.ClearDatasetCache(datasetName, itemFilters);
                return { ...dataset, Success: false, Status: 'Dataset items are incomplete or older than the live status', Results: [] };
            }
        }
        if (dataset?.Success) {
            await this.CacheDataset(datasetName, itemFilters, dataset);
        }
        return dataset;
    }

    /**
     * Subclasses that implement true item-filtered transport (such as `GraphQLDataProvider` and
     * `GenericDatabaseProvider`) return `true` so `GetAndCacheDatasetByName` uses delta sync
     * when warm-stale instead of falling back to a full `GetDatasetByName` download.
     */
    protected supportsNativeDatasetItemDelta(): boolean {
        return false;
    }

    private findStaleDatasetItemCodes(
        cachedDataset: DatasetResultType,
        status: DatasetStatusResultType,
        localDate: Date,
    ): string[] {
        const cachedByCode = new Map<string, DatasetItemResultType>();
        const cachedByEntityId = IndexByUUID(
            cachedDataset.Results.filter((r) => Boolean(r?.EntityID)),
            (r) => r.EntityID,
        );
        const cachedByEntityName = new Map<string, DatasetItemResultType>();
        for (const item of cachedDataset.Results) {
            if (item?.Code) {
                cachedByCode.set(item.Code.trim().toLowerCase(), item);
            }
            if (item?.EntityName) {
                cachedByEntityName.set(item.EntityName.trim().toLowerCase(), item);
            }
        }

        const staleCodes: string[] = [];
        for (const statusEntry of status.EntityUpdateDates ?? []) {
            const matchedCached =
                statusEntry.EntityID ? cachedByEntityId.Get(statusEntry.EntityID) :
                    (statusEntry.EntityName ? cachedByEntityName.get(statusEntry.EntityName.trim().toLowerCase()) : undefined);
            const code = matchedCached?.Code;
            if (!code) {
                // Status entry is not yet in cached results — cannot delta-fetch without its item code; trigger full fetch.
                return (status.EntityUpdateDates ?? []).map((_, idx) => `__unknown_${idx}`);
            }
            const cachedItem = cachedByCode.get(code.trim().toLowerCase());
            if (!cachedItem) {
                staleCodes.push(code);
                continue;
            }
            const cachedCount = Array.isArray(cachedItem.Results) ? cachedItem.Results.length : -1;
            if (typeof statusEntry.RowCount === 'number' && cachedCount !== statusEntry.RowCount) {
                staleCodes.push(code);
                continue;
            }
            const serverItemDate = this.validDatasetDate(statusEntry.UpdateDate);
            const cachedItemDate = this.validDatasetDate(cachedItem.LatestUpdateDate) ?? localDate;
            if (serverItemDate && serverItemDate.getTime() > cachedItemDate.getTime()) {
                staleCodes.push(code);
            }
        }
        return staleCodes;
    }

    /** Status carries an entity ID but no item code. Two filters on the same
     * entity cannot safely be matched by the unspecified order of SQL rows. */
    protected static RepeatedDatasetEntities<T>(items: T[], idOf: (item: T) => string): UUIDSet {
        const seen = new UUIDSet();
        const repeated = new UUIDSet();
        for (const item of items) {
            const id = idOf(item);
            if (seen.Has(id)) repeated.Add(id);
            else seen.Add(id);
        }
        return repeated;
    }

    /** Require the complete set of reported items. A row deletion can lower a
     * maximum, so only compare dates on equal-count, unambiguous items. */
    private datasetResponseBehindStatus(data: DatasetResultType, status: DatasetStatusResultType, ambiguous?: UUIDSet): boolean {
        const entries = status.EntityUpdateDates;
        if (!entries?.length) return false;
        if (data.Results?.length !== entries.length) return true;
        const rows = GroupByUUID(data.Results, item => item.EntityID);
        for (const entry of entries) {
            const group = rows.Get(entry.EntityID);
            const row = group?.pop();
            if (!row || row.Success === false || !Array.isArray(row.Results)) return true;
            if (!ambiguous?.Has(entry.EntityID) && row.Results.length === entry.RowCount &&
                this.datasetItemIsOlder(row.LatestUpdateDate, entry.UpdateDate)) return true;
        }
        return false;
    }

    /** Missing or failed items must never inherit a newer dataset timestamp.
     * Without a per-item date a peer cannot prove that it caught up. */
    private hasCompleteDatasetDelta(delta: DatasetResultType, requested: string[]): boolean {
        if (!delta?.Success || !Array.isArray(delta.Results)) return false;
        const returned = new Set<string>();
        for (const item of delta.Results) {
            if (!item?.Code || item.Success === false || !Array.isArray(item.Results) ||
                !this.validDatasetDate(item.LatestUpdateDate)) return false;
            const code = item.Code.trim().toLowerCase();
            if (returned.has(code)) return false;
            returned.add(code);
        }
        return requested.every(code => returned.has(code.trim().toLowerCase()));
    }

    private mergeDatasetItemDelta(
        cachedDataset: DatasetResultType,
        delta: DatasetResultType,
        status: DatasetStatusResultType,
    ): DatasetResultType {
        const deltaByCode = new Map<string, DatasetItemResultType>();
        for (const item of delta.Results) {
            if (item?.Code) {
                deltaByCode.set(item.Code.trim().toLowerCase(), item);
            }
        }
        const mergedResults: DatasetItemResultType[] = [];
        const seen = new Set<string>();
        for (const existing of cachedDataset.Results) {
            const key = (existing.Code ?? '').trim().toLowerCase();
            if (!key) {
                continue;
            }
            seen.add(key);
            mergedResults.push(deltaByCode.get(key) ?? existing);
        }
        for (const item of delta.Results) {
            const key = (item.Code ?? '').trim().toLowerCase();
            if (key && !seen.has(key)) {
                seen.add(key);
                mergedResults.push(item);
            }
        }
        return {
            DatasetID: delta.DatasetID || cachedDataset.DatasetID,
            DatasetName: delta.DatasetName || cachedDataset.DatasetName,
            Success: true,
            Status: 'Success',
            LatestUpdateDate: this.validDatasetDate(status.LatestUpdateDate) ?? delta.LatestUpdateDate ?? cachedDataset.LatestUpdateDate,
            Results: mergedResults,
        };
    }


    /**
     * Returns the timestamp of the local cached version of a given datasetName or null if there is no local cache for the 
     * specified dataset
     * @param datasetName the name of the dataset to check
     * @param itemFilters optional filters to apply to the dataset
     */
    public async GetLocalDatasetTimestamp(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<Date> {
        const ls = this.LocalStorageProvider;
        if (ls) {
            const key = this.GetDatasetCacheKey(datasetName, itemFilters);
            const dateKey = key + '_date';
            const val = await ls.GetItem<string>(dateKey, ProviderBase.DatasetCacheCategory);
            if (val) {
                return new Date(val);
            }
        }
    }

    /**
     * This routine checks to see if the local cache version of a given datasetName/itemFilters combination is up to date with the server or not
     * @param datasetName 
     * @param itemFilters 
     * @returns 
     */
    public async IsDatasetCacheUpToDate(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<boolean> {
        const localDate = await this.GetLocalDatasetTimestamp(datasetName, itemFilters);
        if (localDate) {
            // we have a local cached timestamp, so compare it to the server timestamp
            const status = await this.GetDatasetStatusByName(datasetName, itemFilters);
            const serverDate = this.validDatasetDate(status?.LatestUpdateDate);
            if (status?.Success && serverDate) {
                const serverTimestamp = serverDate.getTime();
                if (localDate.getTime() >= serverTimestamp) {
                    // this situation means our local cache timestamp is >= the server timestamp, so we're most likely up to date
                    // in this situation, the last thing we check is for each entity, if the rowcount is the same as the server, if it is, we're good
                    // iterate through all of the entities and check the row counts
                    const localDataset = await this.GetCachedDataset(datasetName, itemFilters);
                    return this.DatasetRowCountsMatch(localDataset, status);
                }
                else {
                    // our local cache timestamp is < the server timestamp, so we're out of date
                    return false;                
                }
            }
            else {
                // we couldn't get the server status, so we're out of date
                return false;
            }
        }
        else {
            // we don't have a local cache timestamp, so we're out of date
            return false;
        }
    }

    /**
     * Normalizes a dataset `LatestUpdateDate` to a valid `Date`, or `null` when absent or invalid
     * (for example, when a dataset or dataset-status call fails and returns `LatestUpdateDate: null`).
     */
    private validDatasetDate(value: Date | string | number | null | undefined): Date | null {
        if (value == null) {
            return null;
        }
        const date = value instanceof Date ? value : new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    /** A dataset-wide maximum can be held by a different table. Missing item
     * stamps on older responses retain the existing count-based fallback. */
    private datasetItemIsOlder(received?: Date, expected?: Date): boolean {
        const actual = this.validDatasetDate(received);
        const remote = this.validDatasetDate(expected);
        return !!actual && !!remote && actual.getTime() < remote.getTime();
    }

    /**
     * Compares the per-entity row counts and available timestamps against the server's status.
     *
     * The dataset-wide timestamp alone can miss an update to an older item. It also cannot catch a
     * pure DELETE, which leaves `LatestUpdateDate` untouched while the count drops. This is the
     * check that catches those, and it is shared by `GetAndCacheDatasetByName` (which already holds
     * the blob) and `IsDatasetCacheUpToDate` (which reads it) so the two cannot drift apart again —
     * they had, and the differences were only ever masked by the warm path not running.
     *
     * Two cases decide the shape of this, both load-bearing:
     *
     * - **No counts to compare.** A status reporting no `EntityUpdateDates` never touches the blob
     *   and is judged on its timestamp alone, so it answers `true`. Returning `false` here instead
     *   looks strictly safer and is not: it makes such a dataset permanently stale, reloading on
     *   every check (plan — the `dataset-cache.DS2` regression).
     * - **A count to compare but no blob.** The blob and its `_date` proxy expire independently and
     *   a clear removes them in order, so the date can outlive the blob. Counts then cannot be
     *   compared, which is `false` — refetch. A blob present but missing `Results`
     *   answers `false` for the same reason rather than throwing, which is what the pre-unification
     *   copy in the warm path would have done the moment that path started running.
     *
     * @param cachedDataset the cached dataset, which may be absent or incomplete
     * @param status the server's status for the same dataset/filters combination
     * @returns true when the counts agree and no dated item is behind the server
     */
    protected DatasetRowCountsMatch(cachedDataset: DatasetResultType | null | undefined, status: DatasetStatusResultType): boolean {
        if (!status.EntityUpdateDates?.length) return true;
        const items = cachedDataset?.Results ?? [];
        if (items.length !== status.EntityUpdateDates.length) return false;
        const rows = IndexByUUID(items, item => item.EntityID);
        if (rows.Size !== items.length) return false;
        const checked = new UUIDSet();
        for (const eu of status.EntityUpdateDates) {
            if (checked.Has(eu.EntityID)) return false;
            checked.Add(eu.EntityID);
            const localEntity = rows.Get(eu.EntityID);
            if (!localEntity || localEntity.Success === false || !Array.isArray(localEntity.Results) ||
                localEntity.Results.length !== eu.RowCount ||
                this.datasetItemIsOlder(localEntity.LatestUpdateDate, eu.UpdateDate)) {
                return false;
            }
        }
        return true;
    }

    /**
     * This routine gets the local cached version of a given datasetName/itemFilters combination, it does NOT check the server status first and does not fall back on the server if there isn't a local cache version of this dataset/itemFilters combination
     * @param datasetName 
     * @param itemFilters 
     * @returns 
     */
    public async GetCachedDataset(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<DatasetResultType> {
        const ls = this.LocalStorageProvider;
        if (ls) {
            const key = this.GetDatasetCacheKey(datasetName, itemFilters);
            // Native object read — IDB structured-clones, localStorage / Redis JSON-decode internally.
            const dataset = await ls.GetItem<DatasetResultType>(key, ProviderBase.DatasetCacheCategory);
            if (dataset) {
                return dataset;
            }
        }
    }

    /**
     * Stores a dataset in the local cache. If itemFilters are provided, the combination of datasetName and the filters are used to build a key and determine a match in the cache
     * @param datasetName 
     * @param itemFilters 
     * @param dataset 
     */
    public async CacheDataset(datasetName: string, itemFilters: DatasetItemFilterType[] | undefined, dataset: DatasetResultType): Promise<void> {
        const latestUpdateDate = this.validDatasetDate(dataset?.LatestUpdateDate);
        if (!dataset?.Success || !latestUpdateDate) {
            LogError(
                `CacheDataset("${datasetName}"): refusing to cache failed or undated dataset result ` +
                `(Success=${dataset?.Success}, Status=${dataset?.Status ?? 'unknown'})`
            );
            return;
        }
        const ls = this.LocalStorageProvider;
        if (ls) {
            const key = this.GetDatasetCacheKey(datasetName, itemFilters);
            // Native object storage — no JSON.stringify on the hot path.
            await ls.SetItem<DatasetResultType>(key, dataset, ProviderBase.DatasetCacheCategory,
                { TTLSeconds: ProviderBase.DatasetCacheTTLSeconds });
            // Date is stored as ISO string for forward-compatibility across providers
            // (Redis can't natively round-trip Date; localStorage requires string).
            await ls.SetItem<string>(key + '_date', latestUpdateDate.toISOString(),
                ProviderBase.DatasetCacheCategory, { TTLSeconds: ProviderBase.DatasetDateCacheTTLSeconds });
        }
    }

    /**
     * Determines if a given datasetName/itemFilters combination is cached locally or not
     * @param datasetName 
     * @param itemFilters 
     * @returns 
     */
    public async IsDatasetCached(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<boolean> {
        const ls = this.LocalStorageProvider;
        if (ls) {
            // Probe via the tiny `_date` ISO-string key instead of pulling the
            // full multi-MB dataset blob. The two are written together by
            // CacheDataset, so the date's presence is a faithful proxy for the
            // data's presence.
            const key = this.GetDatasetCacheKey(datasetName, itemFilters);
            const val = await ls.GetItem<string>(key + '_date', ProviderBase.DatasetCacheCategory);
            return val !== null && val !== undefined;
        }
    }

    /**
     * The cache category every dataset read and write uses.
     *
     * Every storage provider isolates by category — Redis keys are `{prefix}:{category}:{key}`,
     * browser localStorage `[mj]:[category]:[key]`, IndexedDB a dedicated object store, the
     * in-memory providers a nested map — so a read and a write that disagree about the category can
     * never meet. When the batched warm read in `GetAndCacheDatasetByName` named `'DatasetCache'`
     * while every write and every other reader landed in `default`, the warm-serve path missed on
     * every transport and silently refetched from the server. Naming the category once is what keeps
     * all six call sites in agreement.
     */
    public static readonly DatasetCacheCategory = 'DatasetCache';

    /**
     * How long a cached dataset lives.
     *
     * Datasets have a category to themselves and it carries no category-wide expiry, so without a
     * per-write TTL every distinct filter set (`GetDatasetCacheKey` includes the filters) would
     * leave behind a blob nothing removes. An explicit TTL bounds that growth, and the store
     * prefers a per-write value over any category or global setting — which is also why giving
     * datasets their own category did not change how long one lives. Providers that do not
     * implement expiry ignore it.
     */
    public static readonly DatasetCacheTTLSeconds = 3600;

    /**
     * How long the `_date` key lives — deliberately SHORTER than the blob it vouches for.
     *
     * It is written second, so with equal lifetimes it would usually be the one to survive, leaving
     * a freshness claim with nothing behind it: `IsDatasetCached` answers true and the blob is gone.
     * Expiring the claim first makes the pair fail in the safe direction — the cache reads as
     * absent and is refetched.
     */
    public static readonly DatasetDateCacheTTLSeconds = ProviderBase.DatasetCacheTTLSeconds - 300;

    /**
     * Creates a unique key for the given datasetName and itemFilters combination coupled with the instance connection string to ensure uniqueness when 2+ connections exist
     * @param datasetName 
     * @param itemFilters 
     * @returns 
     */
    public GetDatasetCacheKey(datasetName: string, itemFilters?: DatasetItemFilterType[]): string {
        return this.LocalStoragePrefix + ProviderBase.localStorageRootKey + this.InstanceConnectionString + '__DATASET__' + datasetName + this.ConvertItemFiltersToUniqueKey(itemFilters);
    }

    /**
     * This property is implemented by each sub-class of ProviderBase and is intended to return a unique string that identifies the instance of the provider for the connection it is making.
     * For example: for network connections, the URL including a TCP port would be a good connection string, whereas on database connections the database host url/instance/port would be a good connection string.
     * This is used as part of cache keys to ensure different connections don't share cached data.
     */
    public abstract get InstanceConnectionString(): string;

    /**
     * Names the server or database this provider reads and writes, for asking "did this write happen
     * on my backend?". Two providers on one backend return the same value even when they sign in
     * differently, which `InstanceConnectionString` does not promise: PostgreSQL's includes the login.
     * Empty when the backend is not known yet. Not a cache key: rows cached for one login must not be
     * served to another.
     */
    public get BackendIdentifier(): string {
        return this.InstanceConnectionString ?? '';
    }

    /**
     * Converts dataset item filters into a unique string key for caching.
     * @param itemFilters - Array of filters to convert
     * @returns JSON-formatted string representing the filters
     */
    protected ConvertItemFiltersToUniqueKey(itemFilters: DatasetItemFilterType[]): string {
        if (itemFilters) {
            const key = '{' + itemFilters.map(f => `"${f.ItemCode}":"${f.Filter}"`).join(',') + '}'; // this is a unique key for the item filters
            return key
        }
        else
            return '';
    }
 
    /**
     * If the specified datasetName is cached, this method will clear the cache. If itemFilters are provided, the combination of datasetName and the filters are used to determine a match in the cache
     * @param datasetName 
     * @param itemFilters 
     */
    public async ClearDatasetCache(datasetName: string, itemFilters?: DatasetItemFilterType[]): Promise<void> {
        const ls = this.LocalStorageProvider;
        if (ls) {
            const key = this.GetDatasetCacheKey(datasetName, itemFilters);
            await ls.Remove(key, ProviderBase.DatasetCacheCategory);
            const dateKey = key + '_date';
            await ls.Remove(dateKey, ProviderBase.DatasetCacheCategory);
        }
    }

    /**
     * Creates a new transaction group for managing database transactions.
     * Must be implemented by subclasses to provide transaction support.
     * @returns A new transaction group instance
     */
    public abstract CreateTransactionGroup(): Promise<TransactionGroupBase>;

    /**
     * Gets the latest metadata timestamps from the remote server.
     * Used to determine if local cache is out of date.
     * @returns Array of metadata timestamp information
     */
    get LatestRemoteMetadata(): MetadataInfo[] {
        return this._latestRemoteMetadataTimestamps
    }

    /**
     * Gets the latest metadata timestamps from local cache.
     * Used for comparison with remote timestamps.
     * @returns Array of locally cached metadata timestamps
     */
    get LatestLocalMetadata(): MetadataInfo[] {
        return this._latestLocalMetadataTimestamps
    }

    /**
     * Retrieves the latest metadata update timestamps from the server.
     * @returns Array of metadata update information, or `undefined` when the server could not
     * be asked (transport failure, timeout, gateway error) or answered unsuccessfully.
     *
     * @remarks
     * This is the ONE network call behind every staleness check, and it is a question about
     * freshness — never the metadata itself. A rejected status query therefore returns
     * `undefined` (an absent answer) rather than propagating: its callers already treat a
     * falsy result as "could not tell", while an exception out of here travelled unguarded
     * through {@link RefreshRemoteMetadataTimestamps} → {@link CheckToSeeIfRefreshNeeded} →
     * {@link Config} and killed the caller's whole bootstrap.
     *
     * The failure is logged at error level, not swallowed quietly: "we are running on a
     * cached snapshot because the server did not answer" is something an operator needs to
     * see in the console.
     */
    protected async GetLatestMetadataUpdates(providerToUse?: IMetadataProvider): Promise<MetadataInfo[]> {
        return (await this.ReadRemoteMetadataTimestamps(providerToUse)).Timestamps;
    }

    /**
     * The metadata-status read, with **why** it failed preserved.
     *
     * Two failures look the same to {@link GetLatestMetadataUpdates} — both give `undefined` —
     * but they call for opposite responses, so callers that can act on the difference read it
     * here instead:
     *
     * - `Reached: false` — the request never got an answer (transport failure, timeout, 504).
     *   Transient. Nothing can be concluded about freshness, and a full metadata load would hit
     *   the same wall, so the right move is to keep serving what we have.
     * - `Reached: true` with no `Timestamps` — the server answered `Success: false`. A
     *   *permanent* condition (the dataset is missing or misconfigured), not a network blip.
     *   Degrading here would serve a stale cache forever; the historical behaviour of treating
     *   it as "obsolete" and attempting the real load is correct, because `GetDatasetByName`
     *   may well still work.
     * - A rejection that is NOT a transport failure — an authorization denial ("this API key
     *   requires the dataset:read scope"), a validation rejection, a programming error — is
     *   the server (or our own code) answering, not the wire failing. It propagates exactly
     *   as it did before this method existed. {@link IsTransportError} draws the line. The
     *   integration tier's FLS fixture depends on this: it builds a reader whose scope rule
     *   has not propagated yet and retries `Config()` until the denial stops — a denial
     *   swallowed into `Reached: false` left that reader with an empty snapshot for good.
     *
     * Conflating these is how a broken status endpoint — or a refused identity — would become
     * permanently invisible.
     */
    private async resolveMetadataSystemUser(providerToUse?: IMetadataProvider): Promise<UserInfo | undefined> {
        if (this.ProviderType === ProviderType.Database) {
            return (await WellKnownUserSource.Instance.GetSystemUser(providerToUse ?? this)) ?? this.CurrentUser;
        }
        return this.CurrentUser;
    }

    protected async ReadRemoteMetadataTimestamps(
        providerToUse?: IMetadataProvider
    ): Promise<{ Reached: boolean; Timestamps: MetadataInfo[] | undefined }> {
        let d: DatasetStatusResultType;
        try {
            // No schema filters for metadata — see comment in GetAllMetadata.
            // Run under the explicit System user on database providers so cold boot and lazy
            // staleness checks never execute unstamped or inherit a restricted request user's identity.
            const metadataLoadUser = await this.resolveMetadataSystemUser(providerToUse);
            d = await RLSSessionContext.Instance.RunWithUser(metadataLoadUser ?? null, () =>
                this.GetDatasetStatusByName(ProviderBase._mjMetadataDatasetName, this.MetadataDatasetItemFilters, metadataLoadUser, providerToUse)
            );
        }
        catch (e) {
            if (!IsTransportError(e)) {
                // The server answered — with a refusal. Not ours to soften.
                throw e;
            }
            LogError(
                `ReadRemoteMetadataTimestamps: the metadata status query failed — ` +
                `${e instanceof Error ? e.message : String(e)}. Reporting the server as unreachable; ` +
                `callers fall back to the cached metadata snapshot.`
            );
            return { Reached: false, Timestamps: undefined };
        }
        return { Reached: true, Timestamps: this.mapDatasetStatusToTimestamps(d) };
    }

    /** @internal Preserve compatibility with older database workers sharing snapshots. */
    protected static MarkNativeStatusDate(date: Date): void {
        MetadataSnapshotTimes.MarkNative(date);
    }

    /** Shape a dataset-status answer into the timestamp list, or `undefined` if it failed. */
    private mapDatasetStatusToTimestamps(d: DatasetStatusResultType): MetadataInfo[] | undefined {
        if (d && d.Success) {
            const ret = d.EntityUpdateDates.map(e => {
                return {
                    ID: e.EntityID,
                    Type: e.EntityName,
                    UpdatedAt: e.UpdateDate,
                    RowCount: e.RowCount
                }
            });

            // combine the entityupdate dates with a single top level entry for the dataset itself
            ret.push({
                ID: "",
                Type: 'All Entity Metadata',
                UpdatedAt: d.LatestUpdateDate,
                RowCount: d.EntityUpdateDates.reduce((a, b) => a + b.RowCount, 0)
            })
            return ret;
        }
        return undefined;
    }

    /**
     * Refreshes the remote metadata timestamps from the server.
     * Updates the internal cache of remote timestamps.
     * @returns True if timestamps were successfully refreshed
     */
    public async RefreshRemoteMetadataTimestamps(providerToUse?: IMetadataProvider): Promise<boolean> {
        const read = await this.ReadRemoteMetadataTimestamps(providerToUse);
        // Recorded rather than returned: this method's `boolean` contract is "did the timestamps
        // refresh", and widening it would change a public signature that callers outside this
        // class already consume. {@link CheckToSeeIfRefreshNeeded} reads the flag in the same
        // synchronous turn this call resolves in, so no interleaving call can overwrite it first.
        this._lastRemoteTimestampReadReached = read.Reached;
        if (read.Timestamps) {
            this._latestRemoteMetadataTimestamps = read.Timestamps;
            return true;
        }
        else
            return false;
    }

    /**
     * Whether the most recent {@link RefreshRemoteMetadataTimestamps} actually REACHED the
     * server, regardless of whether it came back with usable timestamps.
     *
     * Starts `true` so that nothing reads "unreachable" before a read has been attempted.
     * See {@link ReadRemoteMetadataTimestamps} for why the distinction exists.
     */
    private _lastRemoteTimestampReadReached: boolean = true;

    /**
     * Checks if local metadata is obsolete compared to remote metadata.
     * Compares timestamps and row counts to detect changes.
     * @param type - Optional specific metadata type to check
     * @returns True if local metadata is out of date
     */
    public LocalMetadataObsolete(type?: string): boolean {
        const mdLocal = this.LatestLocalMetadata
        const mdRemote = this.LatestRemoteMetadata

        if (!mdLocal || !mdRemote || !mdLocal.length || !mdRemote.length || mdLocal.length === 0 || mdRemote.length === 0)
            return true;
    
        for (let i = 0; i < mdRemote.length; ++i) {
            let bProcess: boolean = true;
            if (type && type.length > 0)
                bProcess = mdRemote[i].Type.toLowerCase().trim() === type.trim().toLowerCase()

            if (bProcess) {
                const l = mdLocal.find(md => md.Type.trim().toLowerCase() === mdRemote[i].Type.trim().toLowerCase())
                if (!l)
                    return true; // no match, obsolete in this case 
                else {
                    // we have a match, now test various things
                    if (!l.UpdatedAt && !mdRemote[i].UpdatedAt) { 
                        // both are null, so we're good
                        // do nothing, keep on truckin'
                        // console.log('TEST: both are null, so we\'re good')
                    }
                    else if ( l.UpdatedAt && mdRemote[i].UpdatedAt) {
                        // both are not null, so we need to compare them
                        const localTime = new Date(l.UpdatedAt);
                        const remoteTime = new Date(mdRemote[i].UpdatedAt);
                        if (localTime.getTime() !== remoteTime.getTime()) {
                            return true; // we can short circuit the entire rest of the function 
                                         // as one obsolete is good enough to obsolete the entire local metadata
                        }
                        else {
                            // here we have a match for the local and remote timestamps, so we need to check the row counts
                            // if the row counts are different, we're obsolete
                            if (l.RowCount !== mdRemote[i].RowCount) {
                                return true;
                            }
                        }
                    }
                    else 
                        return true; // one is null and the other is not, so we're obsolete without even comparing
                }
            }
        }

        // if we get here, we're not obsolete!!
        return false;
    }

    /**
     * Updates the local metadata cache with new data.
     * @param res - The new metadata to store locally
     */
    protected UpdateLocalMetadata(res: AllMetadata) {
        this._localMetadata = res;
        this._entityIndexesMetadataGeneration++;
        this._entityIndexesLoadPromise = null;
        this._entityIndexesLastFailedAt = 0;
        this._entityIndexesLastFailedGeneration = -1;
        this.RebuildEntityMaps();
    }

    /**
     * Rebuilds the O(1) entity lookup Maps from the current AllEntities array.
     * Allocates fresh Map instances so any per-request provider sharing a previous
     * snapshot's maps is unaffected by a subsequent refresh.
     * Called automatically from UpdateLocalMetadata().
     */
    protected RebuildEntityMaps(): void {
        const entities = this._localMetadata?.AllEntities;
        const byName = new Map<string, EntityInfo>();
        const byID = new Map<string, EntityInfo>();
        if (entities) {
            for (const e of entities) {
                byName.set(e.Name.trim().toLowerCase(), e);
                byID.set(NormalizeUUID(e.ID), e);
            }
        }
        this._entityMapByName = byName;
        this._entityMapByID = byID;
    }

    /**
     * Gets the local storage provider implementation.
     * Must be implemented by subclasses to provide environment-specific storage.
     * @returns Local storage provider instance
     */
    abstract get LocalStorageProvider(): ILocalStorageProvider;

    /**
     * Returns the filesystem provider for the current environment.
     * Default implementation returns null (no filesystem access).
     * Server-side providers should override this to return a NodeFileSystemProvider.
     */
    get FileSystemProvider(): IFileSystemProvider | null {
        return null;
    }

    /**
     * Loads metadata from local storage if available.
     * Deserializes and reconstructs typed metadata objects.
     */
    protected async LoadLocalMetadataFromStorage() {
        try {
            const ls = this.LocalStorageProvider;
            if (!ls) return;

            // Symmetrical with the save: an in-process store can only hand back a copy of the
            // metadata this heap already holds, at the cost of rebuilding every metadata object.
            if (!this.MetadataSnapshotPersistenceEnabled) {
                this.logMetadataSnapshotDisabledOnce();
                return;
            }

            const overallStart = Date.now();

            // The metadata snapshot uses three keys (timestamps, format, AllMetadata).
            // Pull them in a single batched read — saves two IDB transaction round-trips
            // on warm boot. The values are still strings (string storage is intentional
            // here so the gzip+base64 compression path round-trips cleanly).
            const tsKey   = this.LocalStoragePrefix + ProviderBase.localStorageTimestampsKey;
            const fmtKey  = this.LocalStoragePrefix + ProviderBase.localStorageFormatKey;
            const dataKey = this.LocalStoragePrefix + ProviderBase.localStorageAllMetadataKey;
            const membershipKey = this.LocalStoragePrefix + ProviderBase.localStorageDatasetMembershipKey;
            const itemsKey = this.LocalStoragePrefix + ProviderBase.localStorageDatasetItemsKey;

            const readStart = Date.now();
            let raw: unknown = null;
            let tsRaw: string | null = null;
            let format: string | null = null;
            let membershipRaw: string | null = null;
            let itemsRaw: string | null = null;

            if (typeof ls.GetObject === 'function') {
                const otherKeys = [tsKey, fmtKey, membershipKey, itemsKey];
                const [metadataObj, otherItems] = await Promise.all([
                    ls.GetObject(dataKey),
                    typeof ls.GetItems === 'function' ? ls.GetItems<string>(otherKeys) : null
                ]);
                raw = metadataObj !== null && metadataObj !== undefined
                    ? metadataObj
                    : await ls.GetItem<string>(dataKey);
                if (otherItems) {
                    tsRaw = otherItems.get(tsKey) ?? null;
                    format = otherItems.get(fmtKey) ?? null;
                    membershipRaw = otherItems.get(membershipKey) ?? null;
                    itemsRaw = otherItems.get(itemsKey) ?? null;
                } else {
                    tsRaw = await ls.GetItem<string>(tsKey);
                    format = await ls.GetItem<string>(fmtKey);
                    membershipRaw = await ls.GetItem<string>(membershipKey);
                    itemsRaw = await ls.GetItem<string>(itemsKey);
                }
            } else {
                const all = typeof ls.GetItems === 'function'
                    ? await ls.GetItems<string>([tsKey, fmtKey, dataKey, membershipKey, itemsKey])
                    : null;
                if (all) {
                    tsRaw = all.get(tsKey) ?? null;
                    format = all.get(fmtKey) ?? null;
                    raw = all.get(dataKey) ?? null;
                    membershipRaw = all.get(membershipKey) ?? null;
                    itemsRaw = all.get(itemsKey) ?? null;
                } else {
                    tsRaw = await ls.GetItem<string>(tsKey);
                    format = await ls.GetItem<string>(fmtKey);
                    raw = await ls.GetItem<string>(dataKey);
                    membershipRaw = await ls.GetItem<string>(membershipKey);
                    itemsRaw = await ls.GetItem<string>(itemsKey);
                }
            }
            const readMs = Date.now() - readStart;

            // The timestamps are a freshness claim FOR THE PAYLOAD, so they are only adopted when the
            // payload is there to adopt with them. Timestamps without a payload happen whenever the
            // two keys do not disappear together: the timestamps key is written last (and removed
            // last by a cache clear), so it outlives the payload under any per-key expiry. Adopting
            // them alone left this process claiming to be current while holding no metadata at all
            // — the staleness check then confirms "current" and nothing ever reloads.
            const claimUsable = !!tsRaw && !!raw;
            if (claimUsable) {
                this._latestLocalMetadataTimestamps = MetadataSnapshotTimes.Parse(tsRaw!);
            } else if (!this._localMetadata?.AllEntities?.length) {
                // Nothing usable stored and nothing held: fall back to asking the database.
                this._latestLocalMetadataTimestamps = null;
            }
            // A store without timestamps says nothing about the metadata this process already holds
            // (another process may have just cleared it), so held timestamps survive: the staleness
            // check then compares what is held with the database instead of assuming it is stale.
            this._storedTimestampsRaw = claimUsable ? tsRaw : null;
            if (tsRaw && !raw) {
                LogStatusEx({ message: '[Metadata Cache] stored timestamps have no payload behind them (the payload expired or was cleared first) — ignoring the claim and checking the database', verboseOnly: true });
            }

            // Restore the metadata-member entity set so the event-driven refresh works on a warm
            // boot that never calls GetAllMetadata (the stale-while-revalidate fast start). The
            // set is only stored after a successful dataset load, so restoring it is exactly as
            // trustworthy as restoring the metadata itself.
            // Restore the dataset item list the same way, so a warm boot can attribute a change to
            // its item and reload only what changed (see MetadataRefreshScope). Without it, every
            // change seen by a process that started from the snapshot was a full reload. Restored
            // first: the membership below is narrowed by it.
            if (itemsRaw) {
                this.restoreMetadataDatasetItems(itemsRaw);
            }
            if (membershipRaw) {
                this.restoreMetadataDatasetMembership(membershipRaw);
            }

            if (!raw) return;

            // Decompress if stored in compressed format, otherwise parse directly or adopt object directly
            const parseStart = Date.now();
            let temp: any;
            if (format === 'gzip' && typeof raw === 'string') {
                // Compressed path: base64 → binary → gzip decompress → JSON parse
                const binary = ProviderBase.base64ToArrayBuffer(raw);
                const blob = new Blob([binary]);
                const ds = new DecompressionStream('gzip');
                const decompressedStream = blob.stream().pipeThrough(ds);
                const jsonString = await new Response(decompressedStream).text();
                temp = JSON.parse(jsonString);
            } else if (typeof raw === 'string') {
                // Legacy uncompressed string path
                temp = JSON.parse(raw);
            } else if (typeof raw === 'object' && raw !== null) {
                // Structured clone object path: directly adopt the cloned object
                temp = raw;
            }
            const parseMs = Date.now() - parseStart;

            if (!temp) return;

            // Reconstruct typed metadata objects from the parsed JSON
            const deserializeStart = Date.now();
            const metadata = MetadataFromSimpleObject(temp, this);
            const deserializeMs = Date.now() - deserializeStart;

            if (metadata) {
                this.dropUnloadedQueryMetadata(metadata);
                this.UpdateLocalMetadata(metadata);
                const totalMs = Date.now() - overallStart;
                LogStatusEx({
                    message: `[Metadata Cache] Load complete: read=${readMs}ms, parse=${parseMs}ms, deserialize=${deserializeMs}ms, total=${totalMs}ms, entities=${metadata.AllEntities?.length ?? 0}`,
                    verboseOnly: true
                });
            } else {
                LogError('[Metadata Cache] MetadataFromSimpleObject returned undefined — cache deserialization failed. Check console for per-item errors above.');
            }
        }
        catch (e) {
            LogError(`[Metadata Cache] LoadLocalMetadataFromStorage failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private static localStorageRootKey ='___MJCore_Metadata'
    private static localStorageTimestampsKey = this.localStorageRootKey + '_Timestamps'
    private static localStorageAllMetadataKey = this.localStorageRootKey + '_AllMetadata'
    private static localStorageFormatKey = this.localStorageRootKey + '_Format'
    private static localStorageDatasetMembershipKey = this.localStorageRootKey + '_DatasetMembership'
    /** The MJ_Metadata dataset items (see `_metadataDatasetItems`) of the stored snapshot. */
    private static localStorageDatasetItemsKey = this.localStorageRootKey + '_DatasetItems'

    private static localStorageKeys = [
        ProviderBase.localStorageTimestampsKey,
        ProviderBase.localStorageAllMetadataKey,
        ProviderBase.localStorageFormatKey,
        ProviderBase.localStorageDatasetMembershipKey,
        ProviderBase.localStorageDatasetItemsKey,
    ];

    /**
     * Adopts a stored metadata-member entity set. The entities that back only items this provider
     * does not read are removed, so a snapshot saved by a process configured to read them cannot
     * make writes to them schedule refreshes here.
     */
    private restoreMetadataDatasetMembership(membershipRaw: string): void {
        try {
            const names: unknown = JSON.parse(membershipRaw);
            if (!Array.isArray(names) || names.length === 0) {
                return;
            }
            const restored = new Set(names.filter((n): n is string => typeof n === 'string'));
            for (const skipped of this.skippedMetadataEntityNames(this._metadataDatasetItems ?? [])) {
                restored.delete(skipped);
            }
            if (restored.size > 0) {
                this._metadataDatasetEntityNames = restored;
                this.ensureInflightViewInvalidation();
            }
        } catch (membershipErr) {
            LogError(`[Metadata Cache] Failed to restore dataset membership: ${membershipErr instanceof Error ? membershipErr.message : String(membershipErr)}`);
        }
    }

    /**
     * Adopts a stored dataset item list. Only a well-formed list replaces the one held: a damaged or
     * empty value must not erase the list a load already recorded.
     */
    private restoreMetadataDatasetItems(itemsRaw: string): void {
        try {
            const parsed: unknown = JSON.parse(itemsRaw);
            if (!Array.isArray(parsed) || parsed.length === 0) {
                return;
            }
            const restored: MetadataDatasetItemRecord[] = [];
            for (const entry of parsed as Array<Record<string, unknown> | null>) {
                if (typeof entry?.Code !== 'string' || typeof entry.EntityName !== 'string' || !entry.Code || !entry.EntityName) {
                    return;
                }
                const latest = typeof entry.LatestUpdateDate === 'string' ? new Date(entry.LatestUpdateDate) : undefined;
                restored.push({
                    Code: entry.Code,
                    EntityName: entry.EntityName,
                    EntityID: typeof entry.EntityID === 'string' ? entry.EntityID : undefined,
                    RowCount: typeof entry.RowCount === 'number' ? entry.RowCount : undefined,
                    LatestUpdateDate: latest && !isNaN(latest.getTime()) ? latest : undefined,
                });
            }
            this._metadataDatasetItems = restored;
        } catch (itemsErr) {
            LogError(`[Metadata Cache] Failed to restore the dataset item list: ${itemsErr instanceof Error ? itemsErr.message : String(itemsErr)}`);
        }
    }

    /**
     * Converts a base64-encoded string to an ArrayBuffer.
     * Used for compressed metadata storage/retrieval.
     */
    protected static base64ToArrayBuffer(base64: string): ArrayBuffer {
        // Node decodes natively; the atob path below allocates an intermediate string and fills the
        // array a byte at a time.
        if (typeof Buffer !== 'undefined') {
            const buf = Buffer.from(base64, 'base64');
            // Copy into an exact-size buffer: `buf.buffer` is a view into a shared pool, usually
            // larger than the payload, so returning it directly would carry unrelated bytes and a
            // wrong byteLength. It is also typed ArrayBufferLike and will not assign to the
            // declared return type.
            const exact = new ArrayBuffer(buf.byteLength);
            new Uint8Array(exact).set(buf);
            return exact;
        }
        const binaryString = atob(base64);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }
        return bytes.buffer;
    }

    /**
     * Converts an ArrayBuffer to a base64-encoded string.
     * Used for compressed metadata storage/retrieval.
     */
    protected static arrayBufferToBase64(buffer: ArrayBuffer): string {
        // Node encodes natively. In browsers, process in 32KB chunks with spread to avoid
        // building a character-by-character rope across multi-MB payloads.
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(buffer).toString('base64');
        }
        const bytes = new Uint8Array(buffer);
        const chunkSize = 0x8000;
        const chunks: string[] = [];
        for (let i = 0; i < bytes.byteLength; i += chunkSize) {
            chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
        }
        return btoa(chunks.join(''));
    }

    /**
     * This property will return the prefix to use for local storage keys. This is useful if you have multiple instances of a provider running in the same environment
     * and you want to keep their local storage keys separate. The default implementation returns an empty string, but subclasses can override this to return a unique string
     * based on the connection or other distinct identifier.
     */
    protected get LocalStoragePrefix(): string {
        return "";
    }

    /**
     * Whether anything could read the metadata snapshot back, and therefore whether saving it is
     * worth the cost.
     *
     * The snapshot lets a cold process start from a cached copy of the metadata instead of querying
     * for it, which only works if the store outlives the writer. Where it does not, both halves of
     * the round trip are pure cost: the save serializes, gzips and base64-encodes the entire
     * metadata graph, and the load parses it and rebuilds every `EntityInfo` and `EntityFieldInfo`
     * from a copy of objects the heap already holds. On a large tenant that is expensive enough to
     * exhaust the heap.
     *
     * A provider that does not declare {@link ILocalStorageProvider.SupportsCrossProcessPersistence}
     * is treated as persistent, which fails in the safer direction.
     */
    public get MetadataSnapshotPersistenceEnabled(): boolean {
        const ls = this.LocalStorageProvider;
        if (!ls) {
            return false;
        }
        return ls.SupportsCrossProcessPersistence !== false;
    }

    /**
     * Explains the skip once per process. The refresh path runs every 30 seconds on a busy server,
     * so logging per call would bury the one line that matters.
     */
    private logMetadataSnapshotDisabledOnce(): void {
        if (this._metadataSnapshotSkipLogged) {
            return;
        }
        this._metadataSnapshotSkipLogged = true;
        const name = this.LocalStorageProvider?.constructor?.name ?? 'the local storage provider';
        LogStatusEx({
            message: `[Metadata Cache] Snapshot persistence disabled: ${name} is in-process only, so a saved snapshot could never be read back. Skipping the metadata snapshot save and load.`,
            verboseOnly: false
        });
    }

    /** Guard for {@link logMetadataSnapshotDisabledOnce}. */
    private _metadataSnapshotSkipLogged = false;

    /** Default debounce duration in milliseconds for coalesced metadata snapshot writes to local storage. */
    public static MetadataSnapshotSaveDebounceMs: number = 250;
    private _metadataSaveTimer: ReturnType<typeof setTimeout> | null = null;
    private _inFlightMetadataSave: Promise<void> | null = null;
    private _hasPendingMetadataSaveWhileInFlight: boolean = false;

    /**
     * Schedules a trailing-edge coalesced background call to `SaveLocalMetadataToStorage()`,
     * deduplicating rapid back-to-back calls within the window and serializing execution if an
     * in-flight save is already running.
     *
     * @param delayMs - Debounce window duration in milliseconds (defaults to `ProviderBase.MetadataSnapshotSaveDebounceMs`)
     */
    public ScheduleSaveLocalMetadataToStorage(delayMs: number = ProviderBase.MetadataSnapshotSaveDebounceMs): void {
        if (!this.LocalStorageProvider) return;

        if (!this.MetadataSnapshotPersistenceEnabled) {
            this.logMetadataSnapshotDisabledOnce();
            return;
        }

        if (this._inFlightMetadataSave) {
            this._hasPendingMetadataSaveWhileInFlight = true;
            return;
        }

        if (this._metadataSaveTimer) {
            clearTimeout(this._metadataSaveTimer);
        }

        this._metadataSaveTimer = setTimeout(() => {
            this._metadataSaveTimer = null;
            void this.triggerSerializedMetadataSave();
        }, delayMs);

        if (typeof this._metadataSaveTimer?.unref === 'function') {
            this._metadataSaveTimer.unref();
        }
    }

    /**
     * Cancels any pending debounce timer and awaits `SaveLocalMetadataToStorage()` immediately
     * (or awaits any in-flight save plus trailing save), so tests and shutdown hooks can
     * deterministically flush pending writes.
     */
    public async FlushPendingMetadataStorageSave(): Promise<void> {
        if (this._metadataSaveTimer) {
            clearTimeout(this._metadataSaveTimer);
            this._metadataSaveTimer = null;
            this._hasPendingMetadataSaveWhileInFlight = true;
        }

        if (this._inFlightMetadataSave) {
            await this._inFlightMetadataSave;
            return;
        }

        if (this._hasPendingMetadataSaveWhileInFlight) {
            await this.triggerSerializedMetadataSave();
        }
    }

    /**
     * Clears any pending metadata snapshot save timer without saving.
     */
    public CancelPendingMetadataStorageSave(): void {
        if (this._metadataSaveTimer) {
            clearTimeout(this._metadataSaveTimer);
            this._metadataSaveTimer = null;
        }
        this._hasPendingMetadataSaveWhileInFlight = false;
    }

    private triggerSerializedMetadataSave(): Promise<void> {
        if (!this._inFlightMetadataSave) {
            this._inFlightMetadataSave = this.executeSerializedMetadataSave().finally(() => {
                this._inFlightMetadataSave = null;
            });
        }
        return this._inFlightMetadataSave;
    }

    private async executeSerializedMetadataSave(): Promise<void> {
        do {
            this._hasPendingMetadataSaveWhileInFlight = false;
            try {
                await this.SaveLocalMetadataToStorage();
            } catch {
                // SaveLocalMetadataToStorage catches its own errors; guard here as well
            }
        } while (this._hasPendingMetadataSaveWhileInFlight);
    }

    /**
     * Converts BaseInfo instances and nested objects into plain structured-cloneable
     * objects without JSON.stringify/JSON.parse, stripping functions and WeakRefs.
     */
    private static toCloneableValue(val: unknown, fieldRow = false): unknown {
        if (val == null || typeof val !== 'object') {
            return val;
        }
        if (val instanceof Date || val instanceof RegExp || val instanceof ArrayBuffer || ArrayBuffer.isView(val)) {
            return val;
        }
        if (Array.isArray(val)) {
            const out = new Array(val.length);
            for (let i = 0; i < val.length; i++) {
                out[i] = ProviderBase.toCloneableValue(val[i], fieldRow);
            }
            return out;
        }
        const maybeToJson = val as { toJSON?: () => unknown };
        if (typeof maybeToJson.toJSON === 'function') {
            return ProviderBase.toCloneableValue(maybeToJson.toJSON(), fieldRow);
        }
        // Entity snapshots contain many wide field records, mostly scalar.
        // A spread preserves key order and creates an independent row even
        // when a custom toJSON returned a frozen or shared object. Only
        // nested or non-cloneable values need a second write. Use the
        // ordinary path for keys whose spread/assignment semantics differ.
        if (fieldRow && Object.getPrototypeOf(val) === Object.prototype &&
            !Object.hasOwn(val, '__proto__') && Object.getOwnPropertySymbols(val).length === 0) {
            const row: Record<string, unknown> = { ...val };
            for (const [key, value] of Object.entries(row)) {
                if (typeof value === 'function' || (typeof WeakRef !== 'undefined' && value instanceof WeakRef)) {
                    delete row[key];
                } else if (value !== null && typeof value === 'object') {
                    row[key] = ProviderBase.toCloneableValue(value);
                }
            }
            return row;
        }
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(val)) {
            if (typeof v !== 'function' && !(typeof WeakRef !== 'undefined' && v instanceof WeakRef)) {
                out[k] = ProviderBase.toCloneableValue(v, k === 'Fields' && Array.isArray(v));
            }
        }
        return out;
    }

    /**
     * Saves current metadata to local storage for caching.
     * Serializes both timestamps and full metadata collections.
     */
    public async SaveLocalMetadataToStorage() {
        try {
            const ls = this.LocalStorageProvider;
            if (!ls) return;

            // Nothing could ever read this snapshot back, so the entire serialize/compress/encode
            // pass buys nothing. See MetadataSnapshotPersistenceEnabled.
            if (!this.MetadataSnapshotPersistenceEnabled) {
                this.logMetadataSnapshotDisabledOnce();
                return;
            }

            const start = Date.now();
            const dataKey = this.LocalStoragePrefix + ProviderBase.localStorageAllMetadataKey;
            const formatKey = this.LocalStoragePrefix + ProviderBase.localStorageFormatKey;

            let snapshot: { compressed: boolean; storedLength: number };
            if (typeof ls.SetObject === 'function') {
                // Structured-clone path: convert BaseInfo instances to plain cloneable objects (stripping
                // WeakRef/provider back-references without JSON.stringify/gzip/JSON.parse or lazy field hydration)
                const cloneableMetadata = ProviderBase.toCloneableValue(this._localMetadata) as AllMetadata;
                await ls.SetObject<AllMetadata>(dataKey, cloneableMetadata);
                await ls.SetItem<string>(formatKey, 'structured-clone');
                snapshot = { compressed: false, storedLength: 0 };
            } else {
                // Serialized string path (JSON.stringify + gzip/base64 when CompressionStream is available)
                const jsonString = JSON.stringify(this._localMetadata);
                snapshot = await this.writeMetadataSnapshot(ls, jsonString);
            }

            // Persist the metadata-member entity set beside the snapshot it belongs to, so the
            // event-driven refresh survives a warm boot (see LoadLocalMetadataFromStorage).
            if (this._metadataDatasetEntityNames?.size) {
                await ls.SetItem<string>(this.LocalStoragePrefix + ProviderBase.localStorageDatasetMembershipKey, JSON.stringify([...this._metadataDatasetEntityNames]));
            }
            // And the dataset item list, so a warm boot can reload only what changed.
            if (this._metadataDatasetItems?.length) {
                await ls.SetItem<string>(this.LocalStoragePrefix + ProviderBase.localStorageDatasetItemsKey, JSON.stringify(this._metadataDatasetItems));
            }

            // Timestamps LAST: they are the freshness claim for everything written above, so they
            // must be the final thing to land.
            const timestampsRaw = MetadataSnapshotTimes.Serialize(this._latestLocalMetadataTimestamps);
            await ls.SetItem<string>(this.LocalStoragePrefix + ProviderBase.localStorageTimestampsKey, timestampsRaw);
            this._storedTimestampsRaw = timestampsRaw;

            this.logMetadataSaveComplete(Date.now() - start, snapshot.storedLength, snapshot);
        }
        catch (e) {
            LogError(`[Metadata Cache] SaveLocalMetadataToStorage failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * Writes the serialized metadata payload and its format marker. Compressed (gzip+base64) when
     * CompressionStream is available, otherwise plain JSON. The snapshot path intentionally uses
     * string storage so the compressed form round-trips cleanly through providers that don't
     * support binary natively. A compression failure falls back to the uncompressed write; a
     * failure of the write itself propagates to the caller so nothing after it is stored.
     */
    private async writeMetadataSnapshot(ls: ILocalStorageProvider, jsonString: string): Promise<{ compressed: boolean; storedLength: number }> {
        const dataKey = this.LocalStoragePrefix + ProviderBase.localStorageAllMetadataKey;
        const formatKey = this.LocalStoragePrefix + ProviderBase.localStorageFormatKey;

        // Attempt compressed storage using native CompressionStream (available in modern browsers and Node 18+)
        if (typeof CompressionStream !== 'undefined') {
            try {
                const blob = new Blob([jsonString]);
                const cs = new CompressionStream('gzip');
                const compressedStream = blob.stream().pipeThrough(cs);
                const compressedBuffer = await new Response(compressedStream).arrayBuffer();
                const base64 = ProviderBase.arrayBufferToBase64(compressedBuffer);

                await ls.SetItem<string>(dataKey, base64);
                await ls.SetItem<string>(formatKey, 'gzip');
                return { compressed: true, storedLength: base64.length };
            }
            catch (compressErr) {
                // Compression failed — fall through to uncompressed save
                LogError(`[Metadata Cache] Compression failed, falling back to uncompressed: ${compressErr instanceof Error ? compressErr.message : String(compressErr)}`);
            }
        }

        // Fallback: uncompressed save (older environments without CompressionStream)
        await ls.SetItem<string>(dataKey, jsonString);
        await ls.SetItem<string>(formatKey, 'json');
        return { compressed: false, storedLength: jsonString.length };
    }

    private logMetadataSaveComplete(elapsedMs: number, rawLength: number, snapshot: { compressed: boolean; storedLength: number }): void {
        const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
        if (snapshot.compressed) {
            const ratio = rawLength > 0 ? (snapshot.storedLength / rawLength * 100).toFixed(1) : '?';
            LogStatusEx({
                message: `[Metadata Cache] Save complete: ${elapsedMs}ms, raw=${mb(rawLength)}MB, compressed=${mb(snapshot.storedLength)}MB (${ratio}%)`,
                verboseOnly: true
            });
        }
        else if (snapshot.storedLength === 0) {
            LogStatusEx({
                message: `[Metadata Cache] Save complete (structured-clone): ${elapsedMs}ms`,
                verboseOnly: true
            });
        }
        else {
            LogStatusEx({
                message: `[Metadata Cache] Save complete (uncompressed): ${elapsedMs}ms, size=${mb(rawLength)}MB`,
                verboseOnly: true
            });
        }
    }

    /**
     * Removes all cached metadata from local storage.
     * Clears both timestamps and metadata collections.
     */
    public async RemoveLocalMetadataFromStorage() {
        try {
            const ls = this.LocalStorageProvider;
            for (let i = 0; i < ProviderBase.localStorageKeys.length; i++) {
                await ls.Remove(this.LocalStoragePrefix + ProviderBase.localStorageKeys[i])
            }
        }
        catch (e) {
            // some enviroments don't support local storage
            LogError(e)
        }
    }

    /**
     * Gets the metadata provider instance.
     * Must be implemented by subclasses to provide access to metadata.
     * @returns The metadata provider instance
     */
    protected abstract get Metadata(): IMetadataProvider;
}