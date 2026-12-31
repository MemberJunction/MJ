import { BaseSingleton, IsValueEncrypted, MJEvent, MJEventType, MJGlobal, UUIDsEqual } from "@memberjunction/global";
import { TelemetryManager } from "./telemetryManager";
import { BehaviorSubject, Observable, Subject, Subscription } from "rxjs";
import { buffer, debounceTime, filter } from "rxjs/operators";

import { UserInfo } from "./securityInfo";
import { RunView, RunViewParams } from "../views/runView";
import { LogError, LogStatus, LogStatusEx, LogWarning } from "./logging";
import { EntityFieldInfo, EntityInfo } from "./entityInfo";
import { Metadata } from "./metadata";
import { DatasetItemFilterType, DatasetResultType, IMetadataProvider, IRunViewProvider, ProviderType, RunViewDatabaseStatus, RunViewResult } from "./interfaces";
import { BaseInfo } from "./baseInfo";
import { BaseEntity, BaseEntityEvent } from "./baseEntity";
import { CompositeKey, KeyValuePair } from "./compositeKey";
import { BaseEngineRegistry } from "./baseEngineRegistry";
import { IStartupSink } from "./RegisterForStartup";
import { CacheChangedEvent, CachePrimaryKeyValue, CacheRowDeltaPayload, CacheRowValue, LocalCacheManager } from "./localCacheManager";
import { ProviderBase } from "./providerBase";
import { DatabaseProviderBase } from "./databaseProviderBase";
import { TransformSimpleObjectToEntityObject, CanonicalPrimaryKeyValue } from "./util";
import { WellKnownUserSource } from "./wellKnownUserSource";
import { RLSSessionContext } from "./rlsSessionIdentity";
import { ServerOperationScopeManager } from "./entityLifecyclePolicy";
import { CompositeFilter } from "./filters/compositeFilter";
import { RequiresRuntimeFilterCompilation, type CompositeFilterDescriptor, type FilterDescriptor } from "./filters/filter.types";

/** The primary-key columns a key index is built for. */
type PrimaryKeyColumn = Pick<EntityFieldInfo, 'Name' | 'IsUniqueIdentifier'>;

/**
 * Primary-key index of one cached array. `map` holds each key's first position, or is null when a
 * row has a key value that cannot be turned into a string with the same equality as the scan.
 * `length` and `last` are the array's length and last row when the index was last brought up to date.
 */
interface PrimaryKeyIndex {
    map: Map<string, number> | null;
    /** Weak membership set of element references currently in the array for O(1) negative `indexOf` checks. */
    refs: WeakSet<BaseEntity>;
    pks: PrimaryKeyColumn[];
    /** The key columns the index was built for, from {@link primaryKeySignature}. */
    signature: string;
    /** True when two rows share a key; `map` then holds only the first position. */
    duplicates: boolean;
    length: number;
    last: BaseEntity | undefined;
}

/** Key indexes by cached array. The index of a replaced array is collected with it. */
const primaryKeyIndexes = new WeakMap<BaseEntity[], PrimaryKeyIndex>();

/**
 * Cached canonical primary-key index for external `row_delta` merges so consecutive deltas update
 * in `O(Δ)` without re-scanning all `N` held rows on every event.
 */
interface DeltaRowKeyIndex {
    signature: string;
    length: number;
    first: BaseEntity | Record<string, CacheRowValue> | undefined;
    last: BaseEntity | Record<string, CacheRowValue> | undefined;
    map: Map<string, number>;
    keys: string[];
}

const deltaHeldRowIndexes = new WeakMap<
    ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>,
    DeltaRowKeyIndex
>();

/**
 * Reads a field value from an entity, falling back to `entity.Get(fieldName)` when no generated
 * property getter exists on the instance (e.g. generic `BaseEntity` fallback instances).
 */
function readEntityFieldValue(entity: BaseEntity, fieldName: string): unknown {
    const direct: unknown = Reflect.get(entity, fieldName);
    if (direct !== undefined) {
        return direct;
    }
    return typeof entity.Get === 'function' ? entity.Get(fieldName) : undefined;
}

/**
 * One key column as a string with the same equality as {@link BaseEngine.findEntityIndexByPrimaryKeys}:
 * `UUIDsEqual` for UUID columns, `===` otherwise. Returns undefined for a value it cannot represent.
 */
function primaryKeyPart(value: unknown, isUuid: boolean): string | undefined {
    if (isUuid) {
        if (value == null) return 'n';
        return typeof value === 'string' ? 'u' + value.trim().toLowerCase() : undefined;
    }
    switch (typeof value) {
        case 'string': return 's' + value;
        case 'number': return Number.isNaN(value) ? undefined : 'd' + value;
        case 'boolean': return 'b' + value;
        case 'bigint': return 'g' + value;
        case 'undefined': return 'U';
        default: return value === null ? 'N' : undefined;
    }
}

/** The index key of a row: its key columns in order, or undefined when a column cannot be represented. */
function primaryKeyOfRow(row: BaseEntity | undefined, pks: PrimaryKeyColumn[]): string | undefined {
    if (row == null) return undefined;
    if (pks.length === 1) return primaryKeyPart(readEntityFieldValue(row, pks[0].Name), pks[0].IsUniqueIdentifier);
    let key = '';
    for (const pk of pks) {
        const part = primaryKeyPart(readEntityFieldValue(row, pk.Name), pk.IsUniqueIdentifier);
        if (part === undefined) return undefined;
        key += part.length + ':' + part;
    }
    return key;
}

/** The index key of a plain field snapshot (such as `OldValues` on a delete event). */
function primaryKeyOfRecord(record: Record<string, unknown>, pks: PrimaryKeyColumn[]): string | undefined {
    if (pks.length === 1) return primaryKeyPart(record[pks[0].Name], pks[0].IsUniqueIdentifier);
    let key = '';
    for (const pk of pks) {
        const part = primaryKeyPart(record[pk.Name], pk.IsUniqueIdentifier);
        if (part === undefined) return undefined;
        key += part.length + ':' + part;
    }
    return key;
}

/** A string naming the key columns and their comparison, so an index is reused only for the same key. */
function primaryKeySignature(pks: PrimaryKeyColumn[]): string {
    return pks.map(pk => (pk.IsUniqueIdentifier ? 'u:' : 's:') + pk.Name).join('|');
}

/** Builds and stores the key index of an array. Returns null when the rows cannot be read. */
function buildPrimaryKeyIndex(dataArray: BaseEntity[], pks: PrimaryKeyColumn[], signature: string): PrimaryKeyIndex | null {
    try {
        let map: Map<string, number> | null = new Map();
        const refs = new WeakSet<BaseEntity>();
        let duplicates = false;
        for (let i = 0; i < dataArray.length; i++) {
            const row = dataArray[i];
            if (row != null && typeof row === 'object') {
                refs.add(row);
            }
            if (map) {
                const key = primaryKeyOfRow(row, pks);
                if (key === undefined) {
                    map = null;
                } else if (map.has(key)) {
                    duplicates = true;
                } else {
                    map.set(key, i);
                }
            }
        }
        const index: PrimaryKeyIndex = { map, refs, pks, signature, duplicates, length: dataArray.length, last: dataArray[dataArray.length - 1] };
        primaryKeyIndexes.set(dataArray, index);
        return index;
    }
    catch {
        primaryKeyIndexes.delete(dataArray);
        return null;
    }
}

/** True when the row at `pos` has the index key `key`. */
function rowHasPrimaryKey(dataArray: BaseEntity[], pos: number, pks: PrimaryKeyColumn[], key: string): boolean {
    try {
        return pos < dataArray.length && primaryKeyOfRow(dataArray[pos], pks) === key;
    }
    catch {
        return false;
    }
}

/** Adds a row just appended to `dataArray` to its key index, when the index was current before the append; drops the index otherwise. */
function primaryKeyIndexAppended(dataArray: BaseEntity[], row: BaseEntity): void {
    const index = primaryKeyIndexes.get(dataArray);
    if (!index) return;
    try {
        const n = dataArray.length;
        if (index.length !== n - 1 || index.last !== dataArray[n - 2] || dataArray[n - 1] !== row) {
            primaryKeyIndexes.delete(dataArray);
            return;
        }
        if (index.map) {
            const key = primaryKeyOfRow(row, index.pks);
            if (key === undefined) {
                primaryKeyIndexes.delete(dataArray);
                return;
            }
            if (index.map.has(key)) index.duplicates = true;
            else index.map.set(key, n - 1);
        }
        if (row != null && typeof row === 'object') {
            index.refs.add(row);
        }
        index.length = n;
        index.last = row;
    }
    catch {
        primaryKeyIndexes.delete(dataArray);
    }
}

/** Keeps the key index of `dataArray` after a row was written in place at `pos`; drops it when the row's key is not indexed at `pos`. */
function primaryKeyIndexReplaced(dataArray: BaseEntity[], pos: number, row: BaseEntity, previousRow?: BaseEntity): void {
    const index = primaryKeyIndexes.get(dataArray);
    if (!index) return;
    try {
        const n = dataArray.length;
        const current = index.length === n && (pos === n - 1 || index.last === dataArray[n - 1]);
        if (!current || (index.map && index.map.get(primaryKeyOfRow(row, index.pks) ?? '') !== pos)) {
            primaryKeyIndexes.delete(dataArray);
            return;
        }
        if (previousRow && previousRow !== row && !index.duplicates) {
            index.refs.delete(previousRow);
        }
        if (row != null && typeof row === 'object') {
            index.refs.add(row);
        }
        if (pos === n - 1) index.last = row;
    }
    catch {
        primaryKeyIndexes.delete(dataArray);
    }
}

/**
 * Updates the key index of `dataArray` after `removed` was spliced out at `pos`: removes its key and
 * moves later positions down by one. Drops the index when it was not current before the splice,
 * holds duplicate keys, or does not have `removed` at `pos`.
 */
function primaryKeyIndexRemoved(dataArray: BaseEntity[], pos: number, removed: BaseEntity): void {
    const index = primaryKeyIndexes.get(dataArray);
    if (!index) return;
    try {
        const n = dataArray.length;
        const lastBefore = pos === n ? removed : dataArray[n - 1];
        if (!index.map || index.duplicates || index.length !== n + 1 || index.last !== lastBefore) {
            primaryKeyIndexes.delete(dataArray);
            return;
        }
        const key = primaryKeyOfRow(removed, index.pks);
        if (key === undefined || index.map.get(key) !== pos) {
            primaryKeyIndexes.delete(dataArray);
            return;
        }
        index.map.delete(key);
        index.refs.delete(removed);
        for (const [k, p] of index.map) {
            if (p > pos) index.map.set(k, p - 1);
        }
        index.length = n;
        index.last = dataArray[n - 1];
    }
    catch {
        primaryKeyIndexes.delete(dataArray);
    }
}

/** Drops the key index of an array; the next lookup rebuilds it. */
function primaryKeyIndexDropped(dataArray: BaseEntity[]): void {
    primaryKeyIndexes.delete(dataArray);
}

/**
 * Property configuration for the BaseEngine class to automatically load/set properties on the class.
 */
export class BaseEnginePropertyConfig extends BaseInfo {
    /**
     * The type of item to load, either 'entity' or 'dataset', defaults to 'entity'
     */
    Type: 'entity' | 'dataset' = 'entity';
    /**
     * The name of the property in the class instance
     */
    PropertyName: string;
    /**
     * The entity name to load from the database, required if Type is 'entity'
     */
    EntityName?: string;
    /**
     * The dataset name to load from the database, required if Type is 'dataset'
     */
    DatasetName?: string;
    /**
     * Optional list of constituent entity names for a `Type: 'dataset'` config (for example,
     * the entities returned by `Template_Metadata` or `ResourceTypes`).
     *
     * When supplied, `BaseEngine.CheckPermissionsOrSkipAll` pre-checks `CanRead` on each
     * constituent entity before firing the dataset request, and `LoadSingleDatasetConfig`
     * can classify a failed dataset load as a permanent permission denial rather than a
     * transient error.
     */
    Entities?: string[];
    /**
     * Optional, filters to apply to the data load, applies only when type is 'entity'. Use DatasetItemFilters for dataset filters.
     * Accepts either a SQL WHERE string (passed as `RunViewParams.ExtraFilter`) or a structured
     * {@link CompositeFilterDescriptor} / {@link CompositeFilter} (passed as `RunViewParams.Filter`
     * and evaluated in memory on save events for immediate cache mutation).
     */
    Filter?: string | CompositeFilterDescriptor | CompositeFilter;
    /**
     * Optional semantic `Name` of a registered `EntityAlternateBaseView` on the target entity
     * (for example, `'Active'`). Applies only when `Type` is `'entity'`.
     *
     * When set, `BaseEngine` passes `AlternateBaseView` to `RunViewParams` and disables
     * immediate in-memory array mutation on save events (forcing a full database refresh
     * so updated records that fall out of the alternate view's SQL predicate are removed).
     */
    AlternateBaseView?: string;
    /**
     * Optional, filters to apply to each item in a dataset, only applies when type is 'dataset' and is optional in those cases.
     */
    DatasetItemFilters?: DatasetItemFilterType[];
    /**
     * Optional, only used if Type is 'dataset', specifies how to handle the results of the dataset load. Defaults to 'single_property' if not specified. When set to 'single_property', the entire dataset is set to the property specified by PropertyName.
     * When set to 'individual_properties', each item in the dataset is set to a property on the object with the name of the item's key plus the item's Code name.
     * For example, if the item's key is 'Demo' and the item's Code name is 'FirstItem', the property set on the object would be 'Demo_FirstItem'.
     */
    DatasetResultHandling?: 'single_property' | 'individual_properties' = 'single_property';
    /**
     * Optional, order by clause to apply to the data load, only applies when type is 'entity'
     */
    OrderBy?: string;
    /**
     * Optional, expiration time in milliseconds
     */
    Expiration?: number;
    /**
     * Optional, whether to add the result to the object, defaults to true if not specified
     */
    AddToObject?: boolean;
    /**
     * Optional, defaults to true. If set to false, AutoRefresh for this item will be disabled. By default, whenever a BaseEntity event is emitted for a save/delete, if the entity name
     * for this config matches the BaseEntity's entity name, the config will be refreshed. If this is set to false, that will not happen. NOTE: This is not a network notification mechanism,
     * it only works within the local tier, so for example within a browser application, that brower's engine sub-classes will be updated when changes are made to entities in that application
     * environment, and the same is true for MJAPI/Server based environments. If you need network based notification, additional infrastructure will be needed to implement that.
     */
    AutoRefresh?: boolean = true;
    /**
     * Optional debounce time in milliseconds for this specific config.
     * If not specified, uses the engine's default EntityEventDebounceTime (5000ms).
     * This allows different entities to have different debounce delays.
     */
    DebounceTime?: number;

    /**
     * When set to true, the engine will use the LocalCacheManager to cache results locally.
     * On subsequent loads (unless forceRefresh is true), cached results will be validated
     * via smart cache check and returned from local storage if still current.
     *
     * @default false
     */
    CacheLocal?: boolean = false;

    /**
     * Optional TTL (time-to-live) in milliseconds for locally cached results when CacheLocal is true.
     * After this time, cached results will be considered stale and fresh data will be fetched.
     * If not specified, the LocalCacheManager's default TTL will be used (typically 5 minutes).
     */
    CacheLocalTTL?: number;

    /**
     * Whether the engine loads the entity's binary fields (`varbinary` / `bytea` columns, held as
     * base64 strings) along with the rest. Engines leave them out by default, like every RunView,
     * so a cached entity never carries large embeddings or file content it does not use.
     *
     * - `true` — always load them.
     * - `'DatabaseProviderOnly'` — load them only when the engine runs on a database provider
     *   (the server), never over a network provider (the browser). Use this for an engine shared
     *   by both tiers where only server code reads the binary values — e.g. persisted embeddings
     *   that only the server indexes — so the browser never downloads them.
     * - `false` / omitted — never load them.
     *
     * @default false
     */
    IncludeBinaryFields?: boolean | 'DatabaseProviderOnly';

    /**
     * Controls whether loaded rows are returned as full BaseEntity subclass instances
     * ('entity_object') or plain JavaScript objects ('simple').
     *
     * - 'entity_object': Full BaseEntity subclass instances with ORM capabilities
     *   (.Save(), .Delete(), validation, dirty-tracking). Required for engines whose
     *   data participates in immediate-mutation cache updates on entity save/delete events.
     * - 'simple': Skips BaseEntity construction and class-factory lookup. Rows are plain
     *   objects with typed field values. Much faster for read-only configuration data
     *   that engines never mutate. NOTE: configs using 'simple' should be considered
     *   read-only — the immediate-mutation path operates on BaseEntity arrays and is
     *   not type-compatible with plain-object arrays.
     *
     * Resolution order when this property is left undefined:
     *   1. The engine subclass's EngineDefaultResultType getter (override per engine)
     *   2. The base getter, which returns 'entity_object'
     *
     * In other words, the effective default is 'entity_object' — leaving this undefined
     * preserves the historical behavior. Do NOT initialize this field to a literal value
     * here; it must remain undefined so the engine-level default can take effect.
     */
    ResultType?: 'simple' | 'entity_object';

    constructor(init?: Partial<BaseEnginePropertyConfig>) {
        super();
        // now copy the values from init to this object
        if (init)
            Object.assign(this, init);
    }
}

/**
 * Options for the ConfigEx method - provides a more flexible way to configure engines
 */
export interface ConfigExOptions {
    /**
     * Force refresh from server, bypassing all caches. Default: false
     */
    forceRefresh?: boolean;
    /**
     * The user context for permission checks (required for server-side)
     */
    contextUser?: UserInfo;
    /**
     * Custom provider to use instead of the default
     */
    provider?: IMetadataProvider;
}

/**
 * Event emitted when engine data changes (e.g., after a refresh triggered by entity save/delete).
 * Subscribe to an engine's DataChange$ observable to react to data updates.
 */
export interface EngineDataChangeEvent {
    /**
     * The configuration that was refreshed. Contains PropertyName, EntityName, DatasetName, etc.
     */
    config: BaseEnginePropertyConfig;
    /**
     * The type of change that triggered this event.
     * - 'refresh': Full data reload from database (via RunView)
     * - 'add': Single entity was added to the array (immediate mutation)
     * - 'update': Single entity was updated in the array (immediate mutation)
     * - 'delete': Single entity was removed from the array (immediate mutation)
     */
    changeType: 'refresh' | 'add' | 'update' | 'delete';
    /**
     * The current data array. This is the same data now available on the engine property.
     */
    data: unknown[];
    /**
     * For 'add', 'update', or 'delete' events, this is the entity that was affected.
     * For 'refresh' events, this is undefined.
     */
    affectedEntity?: BaseEntity;
}

/**
 * How a single entity event relates to a single config's backing array — the result of
 * {@link BaseEngine.classifyEventForConfig}:
 * - 'refresh': the array does not yet reflect the event; a refresh/immediate mutation is required
 * - 'notify': the array already reflects the event; observers still need a notification
 * - 'silent': a delete of a row absent from the array; no refresh and no notification
 */
export type EntityEventDisposition =
    | { action: 'refresh' }
    | { action: 'notify'; changeType: 'add' | 'update' | 'delete' }
    | { action: 'silent' };

/**
 * Abstract base class for any engine-style class which executes work on behalf of a caller typically using a provider-style architecture with plug-ins. This base class
 * provides a mechanism for loading metadata from the database and caching it for use by the engine. Subclasses must implement the Config abstract method and within that
 * generally it is recommended to call the Load method to load the metadata. Subclasses can also override the AdditionalLoading method to perform additional loading tasks.
 */
/**
 * Typed payload for remote-invalidate events received via cache invalidation subscription.
 */
export interface RemoteInvalidatePayload {
    primaryKeyValues: string | null;
    action: 'save' | 'delete';
    sourceServerId: string;
    timestamp: string;
    recordData?: string;
}

/**
 * Tracks the load state and data for a single engine property (entity or dataset config).
 */
export interface EngineDataMapEntry {
    entityName?: string;
    datasetName?: string;
    data: unknown[];
    loadedSuccessfully: boolean;
    errorMessage?: string;
    /**
     * True when this config was skipped because the current user lacks read
     * permission on its entity. The data array will be empty `[]`.
     */
    permissionDenied?: boolean;
    /**
     * True when a load of this config failed and the permission classifier said the user cannot
     * read the entity, or when the config was skipped because an entity the engine caches is not
     * installed in metadata, so the config was loaded empty. Cache events never fill it;
     * `Config(true)` re-evaluates it.
     */
    readDenied?: boolean;
    /**
     * Snapshot of the config that produced `data` when committed by `HandleSingleViewResult`.
     */
    loadedConfig?: Readonly<BaseEnginePropertyConfig>;
    /**
     * True when this config was skipped only because of another config of the engine: its own
     * entities are installed and readable, so {@link BaseEngine.RefreshItem} can still load it.
     */
    skippedForOtherConfig?: boolean;
}

/**
 * What one engine property holds right now. See {@link BaseEngine.GetStateCensus}.
 */
export interface EnginePropertyCensus {
    PropertyName: string;
    EntityName?: string;
    DatasetName?: string;
    RowCount: number;
    /** Newest `__mj_UpdatedAt` among the rows (ISO), or null when the rows carry none. */
    MaxUpdatedAt: string | null;
    /**
     * Hash of the sorted (primary key, `__mj_UpdatedAt`) pairs, or null when it cannot be computed
     * (dataset configs, entities without the column). Equal hashes on two processes mean they hold
     * the same row versions.
     */
    IdentityHash: string | null;
    LoadedSuccessfully: boolean;
    PermissionDenied: boolean;
}

/**
 * A read-only snapshot of an engine's state — the rows it holds and the state it derived from
 * them. Row counts alone cannot show a broken engine (the incident behind  had every
 * count correct and every derived collection empty), so the census carries both.
 */
export interface EngineStateCensus {
    EngineClass: string;
    Loaded: boolean;
    PermissionConstrained: boolean;
    Properties: EnginePropertyCensus[];
    /** Engine-specific derived-state counts from {@link BaseEngine.GetDerivedStateCensus}. */
    Derived: Record<string, number>;
}

/** What {@link BaseEngine.SweepAgainstDatabase} found and did. */
export interface EngineSweepResult {
    EngineClass: string;
    /** Configs compared with the database. */
    Checked: number;
    /** Properties whose rows differed from the database and were reloaded. */
    Reloaded: string[];
    /** Problems that kept a config from being checked or reloaded. */
    Errors: string[];
}

/**
 * Maximum millisecond tolerance when comparing database and JavaScript datetime rounding.
 */
const SWEEP_TIMESTAMP_TOLERANCE_MS = 10;

/** Resolves on a later macrotask, after I/O callbacks already queued have run. Works in browsers too. */
function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * 64-bit FNV-1a over a list of strings, as hex. Synchronous and dependency-free so it runs in the
 * browser too; for comparing snapshots, not for security.
 * @internal
 */
function hashStrings(values: ReadonlyArray<string>): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193 ^ 0x5bd1e995;
    for (const value of values) {
        for (let i = 0; i < value.length; i++) {
            const c = value.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193);
            h2 = Math.imul(h2 ^ c, 0x01000193);
        }
        h1 = Math.imul(h1 ^ 0x0a, 0x01000193);   // separator, so ['ab','c'] != ['a','bc']
        h2 = Math.imul(h2 ^ 0x0b, 0x01000193);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}


/**
 * Thrown when engine data is accessed but was never loaded because the
 * current user lacks read permissions on the underlying entities.
 *
 * Consumers that want graceful degradation should check
 * `engine.IsPermissionConstrained` BEFORE accessing properties.
 * This exception is the safety net for code paths that forget to check.
 */
export class PermissionConstrainedError extends Error {
    /** The engine class name (e.g., 'AIEngineBase', 'QueryEngine') */
    public readonly EngineName: string;
    /** The entity names that were denied */
    public readonly DeniedEntities: string[];

    constructor(engineName: string, deniedEntities: string[]) {
        super(
            `${engineName} data is not available — user lacks read permission ` +
            `on: ${deniedEntities.join(', ')}. Check engine.IsPermissionConstrained ` +
            `before accessing properties to handle this gracefully.`
        );
        this.name = 'PermissionConstrainedError';
        this.EngineName = engineName;
        this.DeniedEntities = deniedEntities;
    }
}

/**
 * The reload of one engine property that a change made elsewhere asked for: a peer's cache change,
 * or a remote-invalidate event that carried no row to apply.
 */
interface ExternalChangeReload {
    /** Another event arrived while this reload was running, so it must run once more. */
    Again: boolean;
    /** True when the next reload must read past the cache, because an event that asked for it did. */
    BypassCache: boolean;
    /**
     * The rows the next reload has to re-read, by canonical primary-key text, when every request
     * folded into it named its row. Null when any request did not, so the next reload is a full one.
     */
    Keys: Map<string, CompositeKey> | null;
    /** Settles when the last requested reload has finished; rejects only when that one threw. */
    Done: Promise<void>;
}

/** One row change received while a full read of its config was in flight. */
interface RowChangeDuringRead {
    /** Position in the order the changes were received. */
    Sequence: number;
    /** The saved row, or null when the row was deleted or no longer matches the config's filter. */
    Row: BaseEntity | null;
}

/**
 * The full reads of one config that are in flight, and the latest change to each row received since
 * the first of them began. A read cannot be trusted to contain changes made after it started, so
 * they are applied to its rows when it commits. Dropped when the last read ends.
 */
interface ConfigReadJournal {
    ActiveReads: number;
    LastSequence: number;
    /** By canonical primary key. */
    Changes: Map<string, RowChangeDuringRead>;
}

export abstract class BaseEngine<T> extends BaseSingleton<T> implements IStartupSink {
    private _loaded: boolean = false;
    private _loadingSubject: BehaviorSubject<boolean> = new BehaviorSubject<boolean>(false);
    /**
     * The forced reload queued behind the load that is running, shared by every `Load(…, true)`
     * call that arrives before it starts. Null when none is queued. See {@link Load}.
     */
    private _forcedReloadAfterCurrent: Promise<void> | null = null;
    private _contextUser: UserInfo;
    /**
     * True once {@link ResolveContextUser} has put this engine on the MJ system user. Makes the
     * server-side identity sticky (a later caller cannot displace it) and memoizes the lookup so
     * repeated `Config(forceRefresh, …)` on hot paths does not re-query. A plain flag rather than
     * an ID comparison, so BaseEngine never needs to know WHICH account is the system user —
     * that knowledge stays entirely inside the registered {@link WellKnownUserSource}.
     */
    private _systemUserApplied: boolean = false;
    private _metadataConfigs: BaseEnginePropertyConfig[] = [];
    private _dynamicConfigs: Map<string, BaseEnginePropertyConfig> = new Map();
    private _dataMap: Map<string, EngineDataMapEntry> = new Map();
    private _expirationTimers: Map<string, number> = new Map();
    private _expirationDurations: Map<string, number> = new Map();
    private _entityEventSubjects: Map<string, Subject<BaseEntityEvent>> = new Map();
    private _provider: IMetadataProvider;
    private _dataChange$ = new Subject<EngineDataChangeEvent>();
    private _cacheChangeUnsubscribers: Map<string, Array<() => void>> = new Map();
    private _removedDynamicConfigs: Set<string> = new Set();
    private _lastLoadSingleOutcome: Map<string, 'committed' | 'superseded' | 'failed'> = new Map();
    private _sweepCountByProperty: Map<string, number> = new Map();

    /**
     * Tail of the derived-state rebuild queue for this engine. See {@link RebuildDerivedState}.
     */
    private _derivedStateRebuild: Promise<void> = Promise.resolve();

    /**
     * Serializes `AdditionalLoading` invocations onto `_derivedStateRebuild`.
     */
    protected async serializeDerivedStateRebuild(contextUser?: UserInfo, propagateError: boolean = false): Promise<void> {
        let caughtError: unknown = null;
        const run = this._derivedStateRebuild
            .catch(() => undefined)
            .then(async () => {
                try {
                    await this.runAdditionalLoading(contextUser);
                } catch (e) {
                    if (propagateError) {
                        caughtError = e;
                    } else {
                        LogError(
                            `${this.constructor.name}: derived-state rebuild after a cache change failed — ` +
                            `${e instanceof Error ? e.message : String(e)}`
                        );
                    }
                }
            });
        this._derivedStateRebuild = run;
        await run;
        if (propagateError && caughtError !== null) {
            throw caughtError;
        }
    }

    /**
     * Rebuilds derived state sequentially without letting failures escape to event callbacks.
     */
    protected RebuildDerivedState(contextUser?: UserInfo): Promise<void> {
        return this.serializeDerivedStateRebuild(contextUser, false);
    }

    /** Number of {@link AdditionalLoading} calls in progress. */
    private _additionalLoadingDepth: number = 0;

    /**
     * Runs the subclass's {@link AdditionalLoading}. While it runs, {@link GetConfigData} returns a
     * denied property's empty array instead of throwing, so an override that reads its own guarded
     * getters still finishes and clears its derived state.
     */
    private async runAdditionalLoading(contextUser?: UserInfo): Promise<void> {
        this._additionalLoadingDepth++;
        try {
            await this.AdditionalLoading(contextUser);
        } finally {
            this._additionalLoadingDepth--;
        }
    }

    private _propertySubjects: Map<string, BehaviorSubject<BaseEntity[]>> = new Map();
    private _isPermissionConstrained: boolean = false;
    private _deniedEntityNames: string[] = [];
    /**
     * Per-property monotonic full-refresh counter. Keyed by config PropertyName.
     */
    private _configRefreshGeneration: Map<string, number> = new Map();

    /**
     * Per-property generation of the newest full refresh that has committed rows.
     */
    private _configCommittedGeneration: Map<string, number> = new Map();

    /**
     * Per-property generation of the newest full refresh that failed transiently.
     */
    private _configFailedGeneration: Map<string, number> = new Map();

    /**
     * Per-property monotonic mutation counter bumped on in-place array mutations, remote mutations,
     * row deltas, keyed refetches, and dynamic config removals. Keyed refetches, row deltas and cache
     * slot writes give way when it moves while they run.
     */
    private _configMutationGeneration: Map<string, number> = new Map();

    /**
     * Per-property promise chain serializing immediate local and remote row mutations.
     */
    private _immediateMutationQueues: Map<string, Promise<void>> = new Map();

    /**
     * Number of clean sweeps after which a sweepable config forces a full reconciliation reload.
     * Set to 0 to disable periodic forced reconciliation.
     */
    public static SweepFullReconcileEveryN: number = 12;

    /**
     * Reloads started by {@link OnExternalCacheChange} and by the no-row fallback of
     * {@link HandleRemoteInvalidateEvent}, keyed by config PropertyName. While one is running,
     * further events for that property set `Again` instead of starting another, so a burst of
     * events costs at most two reloads per property. See {@link reloadAfterExternalChange}.
     */
    private _externalChangeReloads: Map<string, ExternalChangeReload> = new Map();

    /**
     * Per-property journal of the full reads in flight (a config load, or the materialization of a
     * full `'set'` cache payload). Saves and deletes apply to the held rows at once and are journaled
     * for the read to pick up; `row_delta` events defer to a coalesced full reload.
     */
    private _readJournals: Map<string, ConfigReadJournal> = new Map();

    /**
     * Per-property promise chain serializing `row_delta` applications so back-to-back row deltas
     * for distinct rows apply in arrival order without dropping earlier mutations.
     */
    private _rowDeltaQueues: Map<string, Promise<void>> = new Map();

    /**
     * The least time, in milliseconds, between the end of one reload from
     * {@link reloadAfterExternalChange} and the start of the next for the same property. A change
     * that arrives after this long since the last reload reloads at once; one that arrives sooner
     * (including while a reload is running) waits out the rest of it, and every change that arrives
     * meanwhile shares that one reload.
     *
     * Without it, a steady stream of changes (a server writing rows of one entity a few times a
     * second) keeps a property reloading back to back. Each full reload costs time proportional to
     * the table, so the process spends most of its time reloading and the cost of the stream grows
     * with the square of its length. With it, a property reloads at most once per this delay plus
     * one reload's duration, and its data is never more than that far behind the last change.
     * 0 restores back-to-back reloads.
     */
    public static ExternalChangeFollowUpDelayMs: number = 1000;

    /**
     * Most rows one keyed re-fetch reads. A no-row-data invalidation round that names more rows
     * than this reloads the whole config instead. One `IN` list of this size stays well under the
     * parameter and statement limits of every supported database.
     */
    public static KeyedRefetchMaxKeys: number = 200;

    /** When the last reload from {@link reloadAfterExternalChange} ended, per config PropertyName (epoch ms). */
    private _externalChangeReloadEndedAt: Map<string, number> = new Map();

    /**
     * Returns an Observable for a specific engine array property. Subscribers receive the
     * current array immediately (BehaviorSubject semantics), then re-receive the same array
     * reference whenever the engine mutates it (save, delete, remote-invalidate, refresh).
     *
     * The BehaviorSubject for a property is lazy-created on first call — engines where no
     * one observes a property pay zero runtime cost.
     *
     * @param propertyName - The name of the backing array property on the engine (e.g. `_UserNotifications`).
     */
    public ObserveProperty<E extends BaseEntity>(propertyName: string): Observable<E[]> {
        let subject = this._propertySubjects.get(propertyName);
        if (!subject) {
            const current = ((this as Record<string, unknown>)[propertyName] as BaseEntity[] | undefined) ?? [];
            subject = new BehaviorSubject<BaseEntity[]>(current);
            this._propertySubjects.set(propertyName, subject);
        }
        return subject.asObservable() as Observable<E[]>;
    }

    /**
     * Notifies subscribers of `ObserveProperty(propertyName)` that the array has changed.
     * No-op if no one has ever observed this property (BehaviorSubject not created).
     * Called from the array mutation sites in BaseEngine.
     */
    protected emitPropertyChange(propertyName: string): void {
        const subject = this._propertySubjects.get(propertyName);
        if (!subject) return;
        const current = ((this as Record<string, unknown>)[propertyName] as BaseEntity[] | undefined) ?? [];
        subject.next(current);
    }

    /**
     * While the BaseEngine class is a singleton, normally, it is possible to have multiple instances of the class in an application if the class is used in multiple contexts that have different providers.
     */
    public constructor() {
        super();
    }

    /**
     * Observable that emits when any data property changes due to a refresh.
     * Subscribe to this to react to engine data updates (e.g., sync Angular observables).
     *
     * Events are emitted after data is refreshed in response to BaseEntity save/delete events.
     * The event includes the full config and the new data array.
     *
     * @example
     * ```typescript
     * UserInfoEngine.Instance.DataChange$.subscribe(event => {
     *   if (event.config.PropertyName === 'UserApplications') {
     *     // Sync local state with engine's updated data
     *     this.refreshLocalAppList();
     *   }
     * });
     * ```
     */
    public get DataChange$(): Observable<EngineDataChangeEvent> {
        return this._dataChange$.asObservable();
    }

    /**
     * Notify listeners that a data property has changed.
     * Called automatically by HandleSingleViewResult after data refresh and by applyImmediateMutation for array operations.
     * Subclasses can also call this manually when modifying data arrays directly.
     *
     * @param config - The configuration for the property that changed
     * @param data - The current data array
     * @param changeType - The type of change: 'refresh', 'add', 'update', or 'delete'
     * @param affectedEntity - For add/update/delete, the entity that was affected
     */
    protected NotifyDataChange(
        config: BaseEnginePropertyConfig,
        data: unknown[],
        changeType: 'refresh' | 'add' | 'update' | 'delete' = 'refresh',
        affectedEntity?: BaseEntity
    ): void {
        const event: EngineDataChangeEvent = {
            config,
            changeType,
            data,
            affectedEntity
        };
        this._dataChange$.next(event);
    }

    /**
     * True when the engine loaded successfully but all entity configs were
     * skipped because the current user lacks read permissions. Accessor
     * properties will throw {@link PermissionConstrainedError} if accessed
     * in this state. Check this flag first to degrade gracefully.
     */
    public get IsPermissionConstrained(): boolean {
        return this._isPermissionConstrained;
    }

    /**
     * Retrieves engine-loaded data for a config property by name. This is the
     * canonical accessor for engine getter properties — it checks the data map
     * for permission denial and throws {@link PermissionConstrainedError} with
     * the specific denied entity name(s) if the config was skipped.
     *
     * Subclasses should use this in every getter that exposes engine-loaded data:
     * ```typescript
     * public get Models(): MJAIModelEntityExtended[] {
     *     return this.GetConfigData<MJAIModelEntityExtended>('_models');
     * }
     * ```
     *
     * @param propertyName - The config property name (e.g., '_models', '_agents'),
     *   matching the PropertyName used in the engine's Config() params array.
     * @returns The data array for the property, or an empty array if not yet loaded.
     * @throws {PermissionConstrainedError} if the property was skipped due to permission denial,
     *   except while {@link AdditionalLoading} runs, when it returns the empty array.
     */
    protected GetConfigData<E>(propertyName: string): E[] {
        const entry = this._dataMap.get(propertyName);
        if (entry?.permissionDenied && this._additionalLoadingDepth === 0) {
            throw new PermissionConstrainedError(
                this.constructor.name,
                entry.entityName ? [entry.entityName] : this._deniedEntityNames
            );
        }
        return ((this as Record<string, unknown>)[propertyName] as E[]) ?? [];
    }

    /**
     * Check if a specific property was skipped due to permission denial.
     * Forward-compatible with a future partial-loading approach.
     */
    public IsPropertyPermissionConstrained(propertyName: string): boolean {
        const entry = this._dataMap.get(propertyName);
        return entry?.permissionDenied === true;
    }

    /**
     * True when the named config property has finished loading with valid data (not failed and
     * not skipped due to permission denial), even if other configs on the same engine are still
     * loading.
     */
    public IsPropertyLoaded(propertyName: string): boolean {
        const entry = this._dataMap.get(propertyName);
        return entry?.loadedSuccessfully === true && !entry.readDenied && !entry.permissionDenied;
    }

    /**
     * List of entity names that were skipped due to permission denial.
     * Empty if not permission-constrained. Useful for logging/diagnostics.
     */
    public get PermissionConstrainedEntities(): string[] {
        return [...this._deniedEntityNames];
    }

    /**
     * Controls the default RunView ResultType for all entity configs loaded by this engine.
     * Override in subclasses to change the default for the entire engine without modifying
     * each individual config entry.
     *
     * - 'entity_object': Full BaseEntity subclass instances (slower, required for .Save()/.Delete())
     * - 'simple': Plain JavaScript objects (much faster, suitable for read-only engines)
     *
     * Individual configs can still override this via their own ResultType property.
     * @default 'entity_object'
     */
    protected get EngineDefaultResultType(): 'simple' | 'entity_object' {
        return 'entity_object';
    }

    /**
     * All BaseEngine sub-classes get an implementation of IStartupSink so they can be set the auto start in their
     * app container, if desired, simply by adding the @see @RegisterForStartup decorator. The BaseEngine implementation
     * of IStartupSink.HandleStartup is to simply call @see Config
     */
    public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Config(false, contextUser, provider);
    }

    /**
     * Returns the metadata provider to use for the engine. If a provider is set via the Config method, that provider will be used, otherwise the default provider will be used.
     */
    public get ProviderToUse(): IMetadataProvider {
        return this._provider || Metadata.Provider; // global-provider-ok: explicit fallback in BaseEngine accessor
    }


    /**
     * Returns the RunView provider to use for the engine. This is the same underlying object as the @property ProviderTouse, but cast to IRunViewProvider. 
     * If a provider is set via the Config method, that provider will be used, otherwise the default provider will be used.
     */
    public get RunViewProviderToUse(): IRunViewProvider {
        return <IRunViewProvider><any>this.ProviderToUse;
    }

    /**
     * Returns a COPY of the metadata configs array for the engine. This is a copy so you can't modify the original configs by modifying this array.
     */
    public get Configs(): BaseEnginePropertyConfig[] {
        // do a full deep copy of the array to ensure no tampering
        return JSON.parse(JSON.stringify(this._metadataConfigs));
    }

    /**
     * The engine's metadata configs themselves, not a copy: read them, never change them.
     *
     * {@link Configs} deep-copies on every read. `BaseEngineRegistry.FindCachedEntity()` reads the
     * configs of every loaded engine on each call, and runs for every record an IsA parent with an
     * opted-in `SubtypeSelector` loads, so it reads this instead.
     */
    public get ReadonlyConfigs(): ReadonlyArray<Readonly<BaseEnginePropertyConfig>> {
        return this._metadataConfigs;
    }

    /**
     * Configures the engine by loading metadata from the database.
     * Subclasses must implement this method to define their configuration behavior.
     *
     * Note: This method is called by ConfigEx() - prefer using ConfigEx() directly for new code
     * as it provides more flexible configuration options.
     */
    public abstract Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<unknown>;

    /**
     * Extended configuration method with object-based options.
     * This provides a more flexible API compared to Config() with positional parameters.
     *
     * Internally calls Config() after setting up options that Load() can access.
     *
     * @param options - Configuration options object
     * @returns Promise that resolves when configuration is complete
     *
     * @example
     * ```typescript
     * await MyEngine.Instance.ConfigEx({
     *   forceRefresh: true,
     *   contextUser: currentUser
     * });
     * ```
     */
    public async ConfigEx(options: ConfigExOptions = {}): Promise<unknown> {
        // Call the abstract Config method which subclasses implement
        return await this.Config(
            options.forceRefresh ?? false,
            options.contextUser,
            options.provider
        );
    }

    /**
     * Ensures the engine is loaded before the caller reads engine state. This is
     * the right call to make at every consumption point — especially for engines
     * registered with `@RegisterForStartup({ deferred: true })` whose initial load
     * runs in the background after app boot.
     *
     * Idempotent: if the engine is already loaded, returns immediately. If a load
     * is in flight (e.g. the deferred startup or another consumer triggered it),
     * returns the same in-progress promise rather than starting a second load —
     * BaseEngine.Load handles this internally via `_loadingSubject`.
     *
     * Equivalent to `this.Config(false)` but reads more clearly at call sites:
     *
     * ```ts
     * await AIEngineBase.Instance.EnsureLoaded();
     * const models = AIEngineBase.Instance.Models;
     * ```
     *
     * @param contextUser - Optional context user (server-side only)
     * @param provider - Optional metadata provider override
     */
    public async EnsureLoaded(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (this._loaded) return;
        await this.Config(false, contextUser, provider);
    }

    /**
     * This method should be called by sub-classes to load up their specific metadata requirements. For more complex metadata
     * loading or for post-processing of metadata loading done here, overide the AdditionalLoading method to add your logic.
     *
     * When a load is already running, a call without `forceRefresh` waits for it and returns. A call
     * with `forceRefresh` waits for it and then reads again, because the running load may have read
     * before the caller's own writes. Forced calls that arrive while that reload is still queued share
     * it, so a burst of `Config(true)` calls costs at most one extra read.
     * @param configs
     * @param contextUser
     * @returns
     */
    protected async Load(configs: Partial<BaseEnginePropertyConfig>[], provider: IMetadataProvider, forceRefresh: boolean = false, contextUser?: UserInfo): Promise<void> {
        if (this.ProviderToUse?.ProviderType === ProviderType.Database && !contextUser)
            throw new Error('For server-side use of all engine classes, you must provide the contextUser parameter')
        if (this._loadingSubject.value) {
            if (!forceRefresh) {
                return this.waitForCurrentLoad();
            }
            this._forcedReloadAfterCurrent ??= this.waitForCurrentLoad().then(() => {
                this._forcedReloadAfterCurrent = null;
                return this.Load(configs, provider, true, contextUser);
            });
            return this._forcedReloadAfterCurrent;
        }

        if (!this._loaded || forceRefresh) {
            // Start telemetry tracking for engine load
            const entityNames = configs
                .filter(c => c.Type !== 'dataset' && c.EntityName)
                .map(c => c.EntityName);
            const datasetNames = configs
                .filter(c => c.Type === 'dataset' && c.DatasetName)
                .map(c => c.DatasetName);

            const eventId = TelemetryManager.Instance.StartEvent(
                'Engine',
                'Engine.Load',
                {
                    engineClass: this.constructor.name,
                    operation: forceRefresh ? 'refresh' : 'initial',
                    configCount: configs.length,
                    entityNames,
                    datasetNames
                },
                contextUser?.ID
            );

            this._loadingSubject.next(true);
            try {
                this.SetProvider(provider);

                // Decide which identity this engine acts as — the system user on a server, the
                // caller on a client. Sets _contextUser. Must run AFTER SetProvider (so it asks
                // the provider this engine is bound to) and BEFORE any load.
                await this.ResolveContextUser(contextUser);

                // Register with the engine registry
                BaseEngineRegistry.Instance.RegisterEngine(this);

                // Run shared-cache loads inside this engine's resolved identity (the System user on
                // servers) so any internal SQL/helper call that omits contextUser NEVER inherits an
                // end-user's ambient AsyncLocalStorage identity and poisons the process-global cache.
                await RLSSessionContext.Instance.RunWithUser(this._contextUser ?? null, async () => {
                    await this.LoadConfigs(configs, this._contextUser, forceRefresh);
                    // Runs for a constrained engine too: its properties are empty by now, and this is
                    // where a subclass drops lookups derived from the rows it held before.
                    await this.serializeDerivedStateRebuild(this._contextUser, true);
                });
                await this.SetupGlobalEventListener();

                // Evaluate load success only over static configs managed by Load().
                const staticPropertyNames = new Set(this._metadataConfigs.map(c => c.PropertyName));
                const failedStaticEntries = Array.from(this._dataMap.entries())
                    .filter(([key, entry]) => staticPropertyNames.has(key) && !entry.loadedSuccessfully);
                const hasFailures = failedStaticEntries.length > 0;
                if (hasFailures) {
                    this._loaded = false;
                    const failedNames = failedStaticEntries
                        .map(([key, entry]) => entry.entityName || entry.datasetName || key);
                    LogError(`${this.constructor.name}: Not marking as loaded — ${failedNames.length} config(s) failed to load: ${failedNames.join(', ')}. Will retry on next Config()/EnsureLoaded() call.`);
                } else {
                    this._loaded = true;
                    BaseEngineRegistry.Instance.NotifyEngineLoaded(this);
                }
            } catch (e) {
                if (forceRefresh || !this._loaded) {
                    this._loaded = false;
                }
                LogError(e);
            } finally {
                this._loadingSubject.next(false);
                TelemetryManager.Instance.EndEvent(eventId);
            }
        }
    }

    /** Resolves when the load that is running finishes. */
    private waitForCurrentLoad(): Promise<void> {
        return new Promise<void>((resolve) => {
            const subscription = this._loadingSubject.subscribe((loading) => {
                if (!loading) {
                    subscription.unsubscribe();
                    resolve();
                }
            });
        });
    }

    /**
     * Engine classes that have already warned that the system user could not be resolved, so a
     * misconfigured deployment says so once per class instead of on every load.
     */
    private static _systemUserFallbackWarned: Set<string> = new Set();

    /**
     * Decides which identity this engine acts as and stores it in {@link _contextUser}.
     *
     * Server-side (`ProviderType.Database`), an engine acts as the MJ system user — full stop.
     * Engine data is infrastructure: the cache is process-wide and shared by every user of the
     * process, so its contents must not depend on whichever caller reached `Config()` first. A
     * caller carrying entity-permission denials, RLS row scoping, or field-level denials would
     * otherwise seal a partial, empty, or permission-constrained cache that then serves everyone
     * until the process restarts. Restricting what any given user may SEE stays where it
     * belongs — at the point data is served to them, not at the point it is cached.
     *
     * There is deliberately only ONE identity here rather than a separate load-user: every load,
     * refresh, hydration and attribution path reads `_contextUser`, so a single field makes the
     * rule structurally impossible to violate — a refresh path added later cannot forget to use
     * the right one. The cost is that {@link ContextUser} reports the system user on a server;
     * see its docs.
     *
     * Client-side (`ProviderType.Network`) this is a plain assignment: a browser hosts one
     * signed-in principal, and the server already strips whatever that user may not see.
     *
     * Degrades, never fails. When no system user can be resolved — no server-side
     * {@link WellKnownUserSource} registered, no such row in this database, a failed lookup —
     * the engine simply acts as the caller, exactly as it did before this existed.
     */
    protected async ResolveContextUser(contextUser: UserInfo | undefined): Promise<void> {
        const provider = this.ProviderToUse;
        if (provider?.ProviderType !== ProviderType.Database) {
            this._contextUser = contextUser; // client — the caller is the only identity there is
            return;
        }

        // Once a server-side engine is acting as the system user it STAYS that way. A later
        // caller — including `Config(forceRefresh, someUser)` — must not pull the shared cache
        // back under their own permissions. This doubles as the lookup memo: hot paths that
        // force-refresh per request (RunTemplateResolver renders, for one) would otherwise put a
        // database round trip on every call to re-derive an identity that never changes.
        if (this._systemUserApplied) {
            return;
        }

        this._contextUser = contextUser;

        let systemUser: UserInfo | null = null;
        try {
            const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
            systemUser = (await source?.GetSystemUser(provider)) ?? null;
        } catch (e) {
            // The contract says implementations never throw; don't take their word for it.
            LogError(e);
        }

        if (systemUser) {
            this._contextUser = systemUser;
            this._systemUserApplied = true;
        } else if (!BaseEngine._systemUserFallbackWarned.has(this.constructor.name)) {
            BaseEngine._systemUserFallbackWarned.add(this.constructor.name);
            LogWarning(
                `${this.constructor.name}: could not resolve the MJ system user for server-side loading — ` +
                `falling back to the calling user. This engine's data will reflect that user's permissions ` +
                `and is cached process-wide, so a restricted caller can leave incomplete data cached for everyone.`,
                'Cache'
            );
        }
    }

    /**********************************************************************
     * This section is for handling caching of multiple instances when needed.
     * We cache engine instances keyed by the **connection** they target — not by
     * the provider object reference. Multiple per-request providers pointing at
     * the same database share one cached engine instance.
     *
     * Keying by IMetadataProvider.InstanceConnectionString (a stable
     * credential-free identifier like `mssql://host:port/db`) means:
     *   - Multi-server clients still get separate engine instances per server
     *     (different connection strings → different cache entries)
     *   - Per-request providers on the server hit the cache (same connection
     *     string as the persistent startup provider) instead of allocating a
     *     fresh engine and running a full DB load every request
     *   - Transient provider objects never get pinned by the cache, so they're
     *     GC-eligible at end of request as designed
     *********************************************************************/
    private static _providerInstances: Map<string, Map<Function, BaseEngine<unknown>>> = new Map();

    /** The backend a provider writes to, or `''` when it cannot say. */
    private static backendIdentifierOf(provider: object | null | undefined): string {
        if (provider instanceof ProviderBase) {
            return provider.BackendIdentifier.trim();
        }
        const connection = (provider as { InstanceConnectionString?: string | null } | null | undefined)?.InstanceConnectionString;
        return typeof connection === 'string' ? connection.trim() : '';
    }

    /**
     * Returns the cached engine instance for this engine subclass on the connection the given
     * provider points to, creating one if none exists yet. Lookup is keyed by the provider's
     * `InstanceConnectionString` so multiple provider objects targeting the same connection
     * share a single cached engine.
     */
    public static GetProviderInstance<T>(provider: IMetadataProvider, subclassConstructor: new () => BaseEngine<T>): BaseEngine<T> {
        const connectionKey = provider?.InstanceConnectionString;
        if (connectionKey) {
            const perConnectionMap = BaseEngine._providerInstances.get(connectionKey);
            if (perConnectionMap) {
                const existing = perConnectionMap.get(subclassConstructor);
                if (existing) {
                    return existing as BaseEngine<T>;
                }
            }
        }

        // Reuse the existing BaseSingleton instance rather than calling `new subclassConstructor()`.
        // Calling `new` on an already-created BaseSingleton returns the same object from `super()`,
        // and then class field initializers on BaseEngine and its subclass re-run on that existing
        // instance — silently wiping `_propertySubjects`, `_dataChange$`, `_dataMap`, and `_loaded`
        // (orphaning `ObserveProperty` streams such as `UserInfoEngine.UserNotifications$`).
        const singletonCtor = subclassConstructor as unknown as {
            Instance?: BaseEngine<T>;
            getInstance?: () => BaseEngine<T>;
        };
        const engineInstance =
            singletonCtor.Instance
            ?? (typeof singletonCtor.getInstance === 'function' ? singletonCtor.getInstance() : new subclassConstructor());
        engineInstance.SetProvider(provider); // SetProvider -> CheckAddToProviderInstances handles registration
        return engineInstance;
    }

    /**
     * Removes all cached engine instances for the given connection and disposes any engine
     * no longer referenced by another active connection.
     */
    public static RemoveConnectionInstances(connectionKey: string): void {
        const removedMap = BaseEngine._providerInstances.get(connectionKey);
        BaseEngine._providerInstances.delete(connectionKey);
        if (!removedMap) {
            return;
        }
        for (const engine of removedMap.values()) {
            let referencedElsewhere = false;
            for (const otherMap of BaseEngine._providerInstances.values()) {
                for (const otherEngine of otherMap.values()) {
                    if (otherEngine === engine) {
                        referencedElsewhere = true;
                        break;
                    }
                }
                if (referencedElsewhere) {
                    break;
                }
            }
            if (!referencedElsewhere) {
                engine.Dispose();
                BaseEngineRegistry.Instance.UnregisterEngine(engine);
            }
        }
    }

    /**
     * Releases event subscriptions, cache-change callbacks, debounce subjects, and active timers.
     */
    public Dispose(): void {
        for (const unsubs of this._cacheChangeUnsubscribers.values()) {
            for (const unsub of unsubs) {
                unsub();
            }
        }
        this._cacheChangeUnsubscribers.clear();
        this._deferredCacheCallbackConfigs = null;

        for (const timer of this._expirationTimers.values()) {
            clearTimeout(timer);
        }
        this._expirationTimers.clear();
        this._expirationDurations.clear();

        for (const timer of this._eventRefreshRetryTimers.values()) {
            clearTimeout(timer);
        }
        this._eventRefreshRetryTimers.clear();

        if (this._eventListenerSubscription) {
            this._eventListenerSubscription.unsubscribe();
            this._eventListenerSubscription = null;
        }
        this._eventListener = undefined;

        for (const subject of this._entityEventSubjects.values()) {
            subject.complete();
        }
        this._entityEventSubjects.clear();
    }

    /**
     * Internal method to set the provider when an engine is loaded. Once this engine instance has
     * a provider bound, subsequent calls are no-ops — preventing transient per-request providers
     * from displacing the persistent provider that first bound to this connection. The cache key
     * is the connection (not the object), so the first persistent provider to load an engine for
     * a connection "owns" the engine for that connection's lifetime.
     */
    protected SetProvider(provider: IMetadataProvider) {
        // First-wins on the persistent _provider binding so transient per-request providers
        // can't displace the persistent provider that first owned this engine.
        if (!this._provider && provider) {
            this._provider = provider;
        }
        // Always register under the incoming provider's connection key (or ProviderToUse if
        // none was passed) so future GetProviderInstance lookups for that connection can find
        // this engine. Multiple registrations for the same key are idempotent.
        this.CheckAddToProviderInstances(provider || this.ProviderToUse);
    }

    protected CheckAddToProviderInstances(provider: IMetadataProvider) {
        if (!provider) return; // no provider available (e.g. global default not yet initialized)
        const connectionKey = provider.InstanceConnectionString;
        if (!connectionKey) return; // provider not fully configured yet — skip registration
        let perConnectionMap = BaseEngine._providerInstances.get(connectionKey);
        if (!perConnectionMap) {
            perConnectionMap = new Map();
            BaseEngine._providerInstances.set(connectionKey, perConnectionMap);
        }
        if (!perConnectionMap.has(this.constructor)) {
            perConnectionMap.set(this.constructor, this);
        }
    }




    private _eventListener: Observable<MJEvent>;
    private _eventListenerSubscription: Subscription | null = null;
    /**
     * Registers for MJGlobal events and listens for BaseEntity events related to this engine's configs.
     */
    protected async SetupGlobalEventListener(): Promise<boolean> {
        try {
            if (!this._eventListener) {
                this._eventListener = MJGlobal.Instance.GetEventListener(false);
                this._eventListenerSubscription = this._eventListener.subscribe(async (event) => {
                    await this.HandleIndividualEvent(event);
                });
            }
        }
        catch (e) {
            LogError(e);
            return false;
        }
    }

    /**
     * Subclasses of BaseEngine can override this method to handle individual MJGlobal events. This is typically done to optimize
     * the way refreshes are done when a BaseEntity is updated. If you are interested in only BaseEntity events, override
     * the HandleIndividualBaseEntityEvent method instead as this method primarily serves to filter all the events we get from MJGlobal
     * and only pass on BaseEntity events to HandleIndividualBaseEntityEvent.
     * @param event 
     */
    protected async HandleIndividualEvent(event: MJEvent): Promise<boolean> {
        // base class algo is simple - we just check to see if the event's entity name matches any of our entity names
        // and if so, we refresh the data by calling 
        if (event.event === MJEventType.ComponentEvent && event.eventCode === BaseEntity.BaseEventCode) {
            // we have an entity event
            const baseEntityEvent: BaseEntityEvent = event.args;
            return await this.HandleIndividualBaseEntityEvent(baseEntityEvent);
        }
    }

    /**
     * This method handles the individual base entity event. For events that can use immediate array mutations
     * (no Filter, OrderBy, or AdditionalLoading override), processing happens synchronously without debounce.
     * For events that require full view refresh, debouncing is applied to batch rapid successive changes.
     *
     * Override this method if you want to have a different handling for the filtering of events that are debounced
     * or if you don't want to debounce at all you can do that in an override of this method.
     * @param event
     */
    protected async HandleIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
        try {
            // If the engine is permission-constrained, don't attempt to reload
            // configs in response to entity events — the user can't read them
            // anyway. Use Config(true) to re-check if permissions change.
            if (this._isPermissionConstrained) {
                return true;
            }

            if (event.type === 'remote-invalidate') {
                return await this.HandleRemoteInvalidateEvent(event);
            }

            if (event.type === 'delete' || event.type === 'save') {
                // Opus R15-H6: Ignore save/delete events emitted on a different database connection so
                // secondary-database mutations never leak rows into this engine singleton's primary cache.
                // Another login on the SAME database is not a different database (see BackendIdentifier).
                const eventBackend = BaseEngine.backendIdentifierOf(event.baseEntity?.ProviderToUse);
                const engineBackend = BaseEngine.backendIdentifierOf(this.ProviderToUse);
                if (eventBackend && engineBackend && eventBackend !== engineBackend) {
                    return true;
                }

                const eName = event.baseEntity.EntityInfo.Name.toLowerCase().trim();
                const matchingConfigs = this._metadataConfigs.filter((config: BaseEnginePropertyConfig) => {
                    return config.AutoRefresh && config.EntityName && config.EntityName.trim().toLowerCase() === eName;
                });
                const matchingDatasetItems = (this._datasetItemMappings.get(eName) ?? []).filter(
                    m => m.config.AutoRefresh !== false
                );

                if (matchingConfigs.length === 0 && matchingDatasetItems.length === 0) {
                    return true;
                }

                // Check if ALL matching entity configs can use immediate mutation. A saved object
                // that lacks columns (its saver could not read them) would put a narrowed row into
                // an engine every user reads, so that save takes the full-refresh path instead,
                // which reloads the row as this engine's own user.
                const configsCanUseImmediate = matchingConfigs.every(config => this.canUseImmediateMutation(config));
                const rowIsComplete = (configsCanUseImmediate || matchingDatasetItems.length > 0)
                    ? this.savedRowIsComplete(event)
                    : false;
                const allCanUseImmediate = configsCanUseImmediate && rowIsComplete;

                if (allCanUseImmediate) {
                    const applyAll = async (): Promise<void> => {
                        // mutation requires await because the entity must be cloned (with its
                        // provider rebound) before being cached
                        for (const config of matchingConfigs) {
                            await this.applyImmediateMutation(config, event);
                        }
                        if (matchingDatasetItems.length > 0) {
                            await this.applyDatasetItemMutations(matchingDatasetItems, event);
                        }
                    };
                    // The entity raises save/delete as soon as its own write returns, while an
                    // enclosing transaction may still be open. Mutating the cache now would keep a
                    // rolled-back row cached for the life of the process, so follow the transaction:
                    // apply on commit, drop on rollback. The token must be captured before the first
                    // await — this runs synchronously inside the save that raised the event.
                    const provider = event.baseEntity.ProviderToUse;
                    if (provider instanceof DatabaseProviderBase && provider.TransactionDepth > 0) {
                        const token = provider.CapturePostCommitToken();
                        // By commit, the same object may have been deleted and reset by NewRecord()
                        // (new key, blank fields). Cloning it then would cache a blank row, so a save
                        // whose object no longer carries the saved key is superseded — the later
                        // event on that object (queued behind this one) is the one that counts.
                        const savedKey = event.type === 'save' ? event.baseEntity.PrimaryKey.ToString() : null;
                        const applyIfCurrent = async (): Promise<void> => {
                            if (savedKey !== null && event.baseEntity.PrimaryKey.ToString() !== savedKey) return;
                            await applyAll();
                        };
                        provider.RunAfterCommit(applyIfCurrent, `BaseEngine cache mutation for ${eName}`, token);
                        return true;
                    }
                    await applyAll();
                    return true;
                } else {
                    if (matchingDatasetItems.length > 0) {
                        const applyDatasetUpdate = rowIsComplete
                            ? async (): Promise<void> => {
                                await this.applyDatasetItemMutations(matchingDatasetItems, event);
                            }
                            : async (): Promise<void> => {
                                await this.reloadDatasetConfigsForEvent(matchingDatasetItems);
                            };
                        const provider = event.baseEntity.ProviderToUse;
                        if (provider instanceof DatabaseProviderBase && provider.TransactionDepth > 0) {
                            const token = provider.CapturePostCommitToken();
                            const savedKey = event.type === 'save' ? event.baseEntity.PrimaryKey.ToString() : null;
                            provider.RunAfterCommit(async () => {
                                if (rowIsComplete && savedKey !== null && event.baseEntity.PrimaryKey.ToString() !== savedKey) return;
                                await applyDatasetUpdate();
                            }, `BaseEngine dataset cache update for ${eName}`, token);
                        } else {
                            await applyDatasetUpdate();
                        }
                    }
                    if (matchingConfigs.length > 0) {
                        return this.DebounceIndividualBaseEntityEvent(event);
                    }
                    return true;
                }
            }

            return true;
        }
        catch (e) {
            LogError(e);
            return false;
        }
    }

    /**
     * Handles remote-invalidate events from cross-server cache invalidation.
     * These events are fired by GraphQLDataProvider when it receives a cache invalidation
     * notification via GraphQL subscription (originating from Redis pub/sub on another server).
     *
     * When the event payload includes recordData (the saved entity as JSON), the engine
     * applies the change directly to its in-memory array — no server round-trip needed.
     * For delete events or events without recordData, falls back to LoadSingleConfig.
     */
    protected async HandleRemoteInvalidateEvent(event: BaseEntityEvent): Promise<boolean> {
        try {
            const entityName = event.entityName?.toLowerCase().trim();
            if (!entityName) {
                return true; // No entity name, nothing to do
            }

            const matchingConfigs = this.AutoRefreshConfigsForEntity(entityName)
                .filter(config => !this.isConfigReadConstrained(config.PropertyName));

            if (matchingConfigs.length === 0) {
                return true;
            }

            const payload = event.payload as RemoteInvalidatePayload | undefined;
            const action = payload?.action;

            // Save with record data: apply directly without a server call
            if (action === 'save' && payload?.recordData) {
                const applied = await this.applyRemoteRecordData(matchingConfigs, entityName, payload.recordData);
                if (applied) {
                    return true;
                }
                // Fall through to server fetch if direct apply failed
            }

            // Delete with primary key values: remove from arrays directly
            if (action === 'delete' && payload?.primaryKeyValues) {
                const pendingNotifications: Array<{ config: BaseEnginePropertyConfig; data: BaseEntity[]; changeType: 'delete'; entity: BaseEntity }> = [];
                const mutatedProperties: string[] = [];
                const removed = await this.enqueuePropertyMutations(matchingConfigs, async () => {
                    return this.applyRemoteDelete(matchingConfigs, payload.primaryKeyValues!, true, mutatedProperties, pendingNotifications);
                });
                if (removed) {
                    if (mutatedProperties.length > 0) {
                        await this.RebuildDerivedState(this._contextUser);
                        for (const n of pendingNotifications) {
                            this.NotifyDataChange(n.config, n.data, n.changeType, n.entity);
                        }
                        for (const propName of mutatedProperties) {
                            this.emitPropertyChange(propName);
                        }
                    }
                    return true;
                }
                // Fall through to server fetch if direct delete failed
            }

            // Fallback: re-fetch from the server (no row, or it could not be applied). When the event
            // names its row, only that row is re-read (see runOneExternalChangeReload).
            const key = this.parseRemoteInvalidateKey(payload?.primaryKeyValues);
            for (const config of matchingConfigs) {
                await this.reloadAfterRemoteInvalidate(config, key);
            }

            return true;
        }
        catch (e) {
            LogError(e);
            return false;
        }
    }

    /**
     * Reloads one config because a remote-invalidate event said it changed but carried no row to
     * apply. A burst of such events shares reloads (see {@link reloadAfterExternalChange}), so a
     * server that saves many rows of one entity costs this engine at most two reloads per burst
     * instead of one per row, and the reload that runs last began after the last event arrived.
     *
     * The reload reads past the cache: it runs because a write elsewhere made the cached copy
     * stale, and reading back through the cache would restore the pre-write snapshot. A transient
     * failure gets the bounded retry, since the event that asked for this reload is consumed.
     */
    private async reloadAfterRemoteInvalidate(config: BaseEnginePropertyConfig, key: CompositeKey | null = null): Promise<void> {
        let succeeded: boolean;
        try {
            await this.reloadAfterExternalChange(config, /*bypassCache*/ true, key);
            succeeded = this.configLoadedSuccessfully(config.PropertyName);
        } catch (e: unknown) {
            LogError(e);
            succeeded = false;
        }
        if (!succeeded) {
            this.scheduleEventRefreshRetry(config, 1);
        }
    }

    /**
     * The primary key a remote-invalidate event names, or null when it names none (or it cannot be
     * read). The payload carries it as a JSON array of `{ FieldName, Value }`.
     */
    private parseRemoteInvalidateKey(primaryKeyValuesJSON: string | null | undefined): CompositeKey | null {
        if (!primaryKeyValuesJSON) {
            return null;
        }
        try {
            const pairs = JSON.parse(primaryKeyValuesJSON) as Array<{ FieldName: string; Value: string }> | null;
            if (!Array.isArray(pairs) || pairs.length === 0) {
                return null;
            }
            if (pairs.some(kv => !kv || typeof kv.FieldName !== 'string' || kv.Value === null || kv.Value === undefined)) {
                return null;
            }
            return CompositeKey.FromKeyValuePairs(pairs.map(kv => new KeyValuePair(kv.FieldName, kv.Value)));
        } catch {
            return null;
        }
    }

    /**
     * The entity configs that refresh automatically when a record of `entityName` changes.
     * Matching ignores case and surrounding whitespace.
     */
    protected AutoRefreshConfigsForEntity(entityName: string): BaseEnginePropertyConfig[] {
        const name = entityName.trim().toLowerCase();
        return this._metadataConfigs.filter((config: BaseEnginePropertyConfig) =>
            config.AutoRefresh && config.EntityName && config.EntityName.trim().toLowerCase() === name
        );
    }

    /**
     * Serializes an async mutation function onto the per-property mutation queue.
     */
    private enqueuePropertyMutation<R>(propertyName: string, fn: () => Promise<R>): Promise<R> {
        const prior = this._immediateMutationQueues.get(propertyName) ?? Promise.resolve();
        const run = prior.catch(() => undefined).then(fn);
        const settled = run.then(() => undefined, () => undefined);
        this._immediateMutationQueues.set(propertyName, settled);
        void settled.then(() => {
            if (this._immediateMutationQueues.get(propertyName) === settled) {
                this._immediateMutationQueues.delete(propertyName);
            }
        });
        return run;
    }

    /**
     * Serializes an async mutation across multiple configs in deterministic property-name order.
     */
    private enqueuePropertyMutations<R>(configs: BaseEnginePropertyConfig[], fn: () => Promise<R>): Promise<R> {
        const propNames = Array.from(new Set(configs.map(c => c.PropertyName))).sort();
        if (propNames.length === 0) {
            return fn();
        }
        const priorAll = Promise.all(
            propNames.map(p => (this._immediateMutationQueues.get(p) ?? Promise.resolve()).catch(() => undefined))
        );
        const run = priorAll.then(fn);
        const settled = run.then(() => undefined, () => undefined);
        for (const p of propNames) {
            this._immediateMutationQueues.set(p, settled);
            void settled.then(() => {
                if (this._immediateMutationQueues.get(p) === settled) {
                    this._immediateMutationQueues.delete(p);
                }
            });
        }
        return run;
    }

    /**
     * Returns true when `existing` carries a strictly newer `__mj_UpdatedAt` timestamp than `incoming`.
     */
    private isExistingRowStrictlyNewer(existing: BaseEntity, incoming: BaseEntity): boolean {
        const existingRaw = typeof existing?.Get === 'function' ? existing.Get(EntityInfo.UpdatedAtFieldName) : undefined;
        const incomingRaw = typeof incoming?.Get === 'function' ? incoming.Get(EntityInfo.UpdatedAtFieldName) : undefined;
        if (existingRaw == null || incomingRaw == null) {
            return false;
        }
        const existingMs = existingRaw instanceof Date ? existingRaw.getTime() : new Date(String(existingRaw)).getTime();
        const incomingMs = incomingRaw instanceof Date ? incomingRaw.getTime() : new Date(String(incomingRaw)).getTime();
        return !Number.isNaN(existingMs) && !Number.isNaN(incomingMs) && existingMs > incomingMs;
    }

    /**
     * Applies record data from a remote-invalidate event directly to the engine's in-memory arrays.
     * Rebuilds derived state before emitting `DataChange$` and `ObserveProperty` notifications.
     *
     * @returns true if successfully applied to all matching configs, false if fallback is needed
     */
    protected async applyRemoteRecordData(
        matchingConfigs: BaseEnginePropertyConfig[],
        entityName: string,
        recordDataJSON: string
    ): Promise<boolean> {
        try {
            // Pre-check all matching configs before mutating any in-memory array so we never
            // leave earlier configs half-mutated when a later config requires a full refresh.
            if (!matchingConfigs.every(config => !this.isConfigReadConstrained(config.PropertyName) && this.canUseImmediateMutation(config, /*skipAdditionalLoadingCheck*/ true))) {
                return false;
            }

            const recordData = JSON.parse(recordDataJSON);
            const md = this.ProviderToUse;
            const originalEntityName = matchingConfigs[0].EntityName!;

            const mutatedProperties: string[] = [];
            const pendingNotifications: Array<{ config: BaseEnginePropertyConfig; data: BaseEntity[]; changeType: 'add' | 'update' | 'delete'; entity: BaseEntity }> = [];

            await this.enqueuePropertyMutations(matchingConfigs, async () => {
                const entity = await this.instantiateEntityForHydration(md, originalEntityName, this._contextUser);
                await entity.LoadFromData(recordData);

                for (const config of matchingConfigs) {
                    if (this._removedDynamicConfigs.has(config.PropertyName) || this.isConfigReadConstrained(config.PropertyName)) {
                        continue;
                    }
                    const matchesFilter = !this.isStructuredFilter(config.Filter) || this.evaluateStructuredConfigFilter(config.Filter, entity);
                    this.journalRowChange(config, this.journalKeyOfRow(entity), matchesFilter ? entity : null);
                    let currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
                    if (!currentData) continue;

                    if (Object.isFrozen(currentData)) {
                        currentData = [...currentData];
                        if (config.AddToObject !== false) {
                            (this as Record<string, unknown>)[config.PropertyName] = currentData;
                        }
                    }

                    // Even when no row changes here, a keyed read in flight can hold an older copy of it.
                    this.bumpConfigMutationGeneration(config.PropertyName);
                    const existingEntry = this._dataMap.get(config.PropertyName);
                    const index = this.findEntityIndexByPrimaryKeys(currentData, entity);
                    if (!matchesFilter) {
                        if (index >= 0) {
                            const removed = currentData[index];
                            currentData.splice(index, 1);
                            primaryKeyIndexRemoved(currentData, index, removed);
                            this.bumpConfigMutationGeneration(config.PropertyName);
                            this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                            pendingNotifications.push({ config, data: currentData, changeType: 'delete', entity });
                            mutatedProperties.push(config.PropertyName);
                        }
                        continue;
                    }
                    if (index >= 0) {
                        const prev = currentData[index];
                        if (this.isExistingRowStrictlyNewer(prev, entity)) {
                            continue;
                        }
                        currentData[index] = entity;
                        primaryKeyIndexReplaced(currentData, index, entity, prev);
                        this.bumpConfigMutationGeneration(config.PropertyName);
                        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                        pendingNotifications.push({ config, data: currentData, changeType: 'update', entity });
                        mutatedProperties.push(config.PropertyName);
                    } else {
                        currentData.push(entity);
                        primaryKeyIndexAppended(currentData, entity);
                        this.bumpConfigMutationGeneration(config.PropertyName);
                        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                        pendingNotifications.push({ config, data: currentData, changeType: 'add', entity });
                        mutatedProperties.push(config.PropertyName);
                    }
                }
            });

            if (mutatedProperties.length > 0) {
                await this.RebuildDerivedState(this._contextUser);
                for (const n of pendingNotifications) {
                    this.NotifyDataChange(n.config, n.data, n.changeType, n.entity);
                }
                for (const propName of mutatedProperties) {
                    this.emitPropertyChange(propName);
                }
            }
            return true;
        }
        catch (e) {
            LogError(e);
            return false; // Fall back to server fetch
        }
    }

    /**
     * Removes a deleted record from the engine's in-memory arrays using the primary key values
     * from the remote-invalidate event payload.
     *
     * @returns true if successfully applied to all matching configs, false if fallback is needed
     */
    protected applyRemoteDelete(
        matchingConfigs: BaseEnginePropertyConfig[],
        primaryKeyValuesJSON: string,
        deferEmit: boolean = false,
        mutatedProperties?: string[],
        pendingNotifications?: Array<{ config: BaseEnginePropertyConfig; data: BaseEntity[]; changeType: 'delete'; entity: BaseEntity }>
    ): boolean {
        try {
            const rawPairs = JSON.parse(primaryKeyValuesJSON) as Array<{ FieldName: string; Value: string }>;
            if (!rawPairs || rawPairs.length === 0) return false;

            const targetKey = CompositeKey.FromKeyValuePairs(
                rawPairs.map(kv => new KeyValuePair(kv.FieldName, kv.Value))
            );

            for (const config of matchingConfigs) {
                if (this._removedDynamicConfigs.has(config.PropertyName) || this.isConfigReadConstrained(config.PropertyName)) {
                    continue;
                }
                if (this.isConfigReadInFlight(config.PropertyName)) {
                    const entityInfo = this.ProviderToUse?.EntityByName?.(config.EntityName);
                    this.journalRowChange(config, this.journalKey(entityInfo, fieldName => targetKey.GetValueByFieldName(fieldName)), null);
                }
                let currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
                if (!currentData) continue;

                // Even when the row is not held: a keyed read in flight can still return it.
                this.bumpConfigMutationGeneration(config.PropertyName);
                const index = currentData.findIndex(e => e.PrimaryKey.Equals(targetKey));

                if (index >= 0) {
                    if (Object.isFrozen(currentData)) {
                        currentData = [...currentData];
                        if (config.AddToObject !== false) {
                            (this as Record<string, unknown>)[config.PropertyName] = currentData;
                        }
                    }
                    const existingEntry = this._dataMap.get(config.PropertyName);
                    const removed = currentData[index];
                    currentData.splice(index, 1);
                    primaryKeyIndexRemoved(currentData, index, removed);
                    this.bumpConfigMutationGeneration(config.PropertyName);
                    this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                    if (deferEmit) {
                        pendingNotifications?.push({ config, data: currentData, changeType: 'delete', entity: removed });
                        mutatedProperties?.push(config.PropertyName);
                    } else {
                        this.NotifyDataChange(config, currentData, 'delete', removed);
                        this.emitPropertyChange(config.PropertyName);
                    }
                }
            }

            return true;
        }
        catch (e) {
            LogError(e);
            return false;
        }
    }

    /**
     * This method handles the debouncing process, by default using the EntityEventDebounceTime property to set the debounce time. Debouncing is
     * done on a per-entity basis, meaning that if the debounce time passes for a specific entity name, the events will be processed. This is done to
     * prevent multiple events from being processed in quick succession for a single entity which would cause a lot of wasted processing.
     *
     * ALL events raised during the debounce window are buffered and delivered as one batch to
     * {@link ProcessEntityEvents} — not just the last one. The refresh-vs-skip decision must be
     * an OR over every coalesced event: judging only the last event would let an
     * already-applied write (e.g., an engine method's in-place save of a cached instance)
     * mask an earlier fresh-instance save the array has never seen.
     *
     * Override this method if you want to change how debouncing works, such as having variable debounce times per-entity, etc.
     * @param event
     * @returns
     */
    protected async DebounceIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
        try {
            const entityName = event.baseEntity.EntityInfo.Name.toLowerCase().trim();

            if (!this._entityEventSubjects.has(entityName)) {
                // Find matching config to get custom debounce time
                const matchingConfig = this._metadataConfigs.find(c =>
                    c.EntityName?.trim().toLowerCase() === entityName
                );

                // Use config-specific debounce time or fall back to default
                const debounceTimeValue = matchingConfig?.DebounceTime ?? this.EntityEventDebounceTime;

                const subject = new Subject<BaseEntityEvent>();
                subject.pipe(
                    // Collect every event in the window; the debounced stream closes the buffer,
                    // so the batch is emitted once the entity has been quiet for the full window.
                    buffer(subject.pipe(debounceTime(debounceTimeValue))),
                    filter(batch => batch.length > 0)
                ).subscribe(async (batch) => {
                    await this.ProcessEntityEvents(batch);
                });
                this._entityEventSubjects.set(entityName, subject);
            }

            this._entityEventSubjects.get(entityName).next(event);

            return true;
        } catch (e) {
            LogError(e);
            return false;
        }
    }
    
    private _entityEventDebounceTime: number = 1500; // Default debounce time in milliseconds (1.5 seconds)
    /**
     * Overridable property to set the debounce time for entity events. Default is 1500 milliseconds (1.5 seconds).
     * This debounce time is used when immediate array mutations cannot be applied (e.g., when Filter, OrderBy,
     * or AdditionalLoading overrides are present) and a full view refresh is required.
     *
     * Note: When immediate mutations ARE possible (no Filter, OrderBy, or AdditionalLoading override),
     * updates happen synchronously without any debounce delay.
     */
    protected get EntityEventDebounceTime(): number {
        return this._entityEventDebounceTime;
    }
    
    /**
     * Back-compat single-event wrapper around {@link ProcessEntityEvents}. The debounced
     * pipeline delivers full batches to ProcessEntityEvents — override THAT method to change
     * event-processing behavior; this wrapper exists for subclasses/tests that process one
     * event at a time.
     */
    protected async ProcessEntityEvent(event: BaseEntityEvent): Promise<void> {
        return this.ProcessEntityEvents([event]);
    }

    /**
     * Does the actual work of processing all entity events coalesced into one debounce window.
     * Not called directly from the event handler because we first debounce the events, which also
     * introduces a delay that is usually desirable so processing happens outside the scope of any
     * transaction processing that originated the events.
     *
     * Per matching config, the decision is an OR over the whole batch:
     * - If ANY event's changes are not yet reflected in the config's array, run the refresh
     *   (or apply each such event via immediate mutation when the config allows it). A single
     *   full refresh covers every event in the window.
     * - Else, if any event's changes were already applied (in-place save of a cached instance,
     *   manual push after create), notify observers once — the refresh is redundant but the
     *   notification is not.
     * - Deletes of rows absent from the array stay silent: "already spliced by engine code"
     *   (that code owns the notification, see {@link notifyAlreadyAppliedMutation}) is
     *   indistinguishable from "never matched this config's Filter", and notifying would
     *   assert phantom deletes to filtered configs' observers.
     *
     * A transiently-failed refresh schedules a bounded retry via
     * {@link scheduleEventRefreshRetry} — without it, the consumed debounce event would leave
     * observers permanently stale until an unrelated event arrived.
     *
     * This is the best method to override if you want to change the actual processing of entity
     * events but do NOT want to modify the debouncing behavior.
     */
    protected async ProcessEntityEvents(events: BaseEntityEvent[]): Promise<void> {
        if (!events || events.length === 0) {
            return;
        }
        try {
            const entityName = events[0].baseEntity.EntityInfo.Name.toLowerCase().trim();
            let refreshCount = 0;

            for (const config of this._metadataConfigs) {
                if (config.AutoRefresh && config.Type === 'entity' && config.EntityName?.trim().toLowerCase() === entityName) {
                    const classified = events.map(e => ({ event: e, disposition: this.classifyEventForConfig(config, e) }));
                    const needingWork = classified.filter(c => c.disposition.action === 'refresh');

                    if (needingWork.length > 0) {
                        if (this.canUseImmediateMutation(config) && events.every(e => this.savedRowIsComplete(e))) {
                            // Re-classify each event sequentially against the live array so a
                            // Create followed by a Delete in the same debounce window applies both.
                            for (const e of events) {
                                const liveDisposition = this.classifyEventForConfig(config, e);
                                if (liveDisposition.action === 'refresh') {
                                    await this.applyImmediateMutation(config, e);
                                } else if (liveDisposition.action === 'notify') {
                                    this.notifyAlreadyAppliedMutation(config, liveDisposition.changeType, e.baseEntity);
                                }
                            }
                        } else {
                            try {
                                await this.LoadSingleConfig(config, this._contextUser, /*bypassCache*/ true);
                                if (!this.configLoadedSuccessfully(config.PropertyName)) {
                                    this.scheduleEventRefreshRetry(config, 1);
                                }
                                refreshCount++;
                            } catch (configErr) {
                                LogError(configErr);
                                this.scheduleEventRefreshRetry(config, 1);
                            }
                        }
                    } else {
                        const lastNotify = [...classified].reverse().find(c => c.disposition.action === 'notify');
                        if (lastNotify && lastNotify.disposition.action === 'notify') {
                            this.notifyAlreadyAppliedMutation(config, lastNotify.disposition.changeType, lastNotify.event.baseEntity);
                        }
                    }
                }
            }

            if (refreshCount > 0) {
                await this.RebuildDerivedState(this._contextUser);
            }
        }
        catch (e) {
            LogError(e);
        }
    }

    /**
     * Classifies a single entity event against a single config's backing array:
     * - 'refresh' — the array does not yet reflect this event's changes; a refresh
     *   (or immediate mutation) is required.
     * - 'notify' — the array already reflects the change (in-place save of the array's own
     *   cached instance, or a manually-pushed create); observers still need a notification.
     * - 'silent' — a delete of a row absent from the array; "already spliced" is
     *   indistinguishable from "never matched the Filter", so no notification is emitted
     *   (manual-splice engine code owns that notification).
     *
     * For deletes, the by-key membership check uses the event payload's pre-delete OldValues
     * snapshot — BaseEntity.Delete() calls NewRecord() right after raising the event, which
     * wipes field values and REGENERATES the primary key, so the live entity's key can never
     * match the deleted row by the time the debounced handler runs.
     */
    /**
     * Checks whether a SQL filter expression references the given field name as an identifier.
     */
    private sqlFilterReferencesField(sqlFilter: string, fieldName: string): boolean {
        const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escaped}\\b`, 'i').test(sqlFilter);
    }

    protected classifyEventForConfig(config: BaseEnginePropertyConfig, event: BaseEntityEvent): EntityEventDisposition {
        if (event.type === 'save') {
            if (event.saveSubType === 'update' || event.saveSubType === 'create') {
                if (
                    !config.AlternateBaseView &&
                    !(config.OrderBy && config.OrderBy.trim().length > 0) &&
                    this.isEntityAlreadyInArray(config, event.baseEntity)
                ) {
                    if (this.isStructuredFilter(config.Filter)) {
                        if (
                            RequiresRuntimeFilterCompilation(config.Filter) ||
                            !this.evaluateStructuredConfigFilter(config.Filter, event.baseEntity)
                        ) {
                            return { action: 'refresh' };
                        }
                    } else if (typeof config.Filter === 'string' && config.Filter.trim().length > 0) {
                        if (Array.isArray(event.ChangedFieldNames) && event.ChangedFieldNames.length > 0) {
                            if (
                                /\bSELECT\b/i.test(config.Filter) ||
                                event.ChangedFieldNames.some(f => this.sqlFilterReferencesField(config.Filter as string, f))
                            ) {
                                return { action: 'refresh' };
                            }
                        }
                    }
                    return { action: 'notify', changeType: event.saveSubType === 'create' ? 'add' : 'update' };
                }
            }
            return { action: 'refresh' };
        }
        if (event.type === 'delete') {
            const oldValues = (event.payload as { OldValues?: Record<string, unknown> } | undefined)?.OldValues;
            return this.isEntityInArrayByRefOrKey(config, event.baseEntity, oldValues)
                ? { action: 'refresh' }
                : { action: 'silent' };
        }
        return { action: 'silent' };
    }

    /**
     * Checks if the exact entity object reference is already in the config's data array.
     * Used to skip unnecessary refreshes for UPDATE events where the object was mutated in place.
     *
     * @param config - The configuration to check
     * @param entity - The entity to look for
     * @returns true if the exact object reference is already in the array
     */
    protected isEntityAlreadyInArray(config: BaseEnginePropertyConfig, entity: BaseEntity): boolean {
        const currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
        if (!currentData) {
            return false;
        }
        return currentData.indexOf(entity) >= 0;
    }

    /**
     * Checks if an entity is in the config's data array by object reference OR by primary key match.
     * Used for DELETE events where we need to know if the entity still exists in the array.
     *
     * For deletes, pass `preDeleteValues` (the event payload's OldValues snapshot): by the time
     * the debounced handler runs, BaseEntity.Delete() has already called NewRecord(), which wipes
     * the entity's fields and regenerates its primary key — so a by-key check against the live
     * entity can never match the deleted row. Same hazard (and same OldValues workaround) as
     * LocalCacheManager.HandleBaseEntityEvent.
     *
     * @param config - The configuration to check
     * @param entity - The entity to look for
     * @param preDeleteValues - Pre-delete field snapshot (delete event payload's OldValues)
     * @returns true if the entity is in the array (by reference or by primary key)
     */
    protected isEntityInArrayByRefOrKey(config: BaseEnginePropertyConfig, entity: BaseEntity, preDeleteValues?: Record<string, unknown>): boolean {
        const currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
        if (!currentData) {
            return false;
        }
        return this.indexOfEntityByRefOrKey(currentData, entity, preDeleteValues) >= 0;
    }

    /**
     * Fast `O(1)` reference membership check backed by {@link PrimaryKeyIndex.refs}, falling back
     * to `Array.prototype.indexOf` only when `entity` is recorded in `refs` or the array cannot
     * be indexed.
     */
    private indexOfEntityByRefFast(currentData: BaseEntity[], entity: BaseEntity): number {
        const pks: PrimaryKeyColumn[] | undefined = entity?.EntityInfo?.PrimaryKeys;
        if (!pks || pks.length === 0 || !Array.isArray(currentData)) {
            return currentData.indexOf(entity);
        }
        const signature = primaryKeySignature(pks);
        let index: PrimaryKeyIndex | null | undefined = primaryKeyIndexes.get(currentData);
        if (!index || index.signature !== signature || index.length !== currentData.length || index.last !== currentData[currentData.length - 1]) {
            index = buildPrimaryKeyIndex(currentData, pks, signature);
        }
        if (index && !index.refs.has(entity)) {
            return -1;
        }
        if (index?.map) {
            const key = primaryKeyOfRow(entity, pks);
            if (key !== undefined) {
                const pos = index.map.get(key);
                if (pos !== undefined && currentData[pos] === entity) {
                    return pos;
                }
            }
        }
        return currentData.indexOf(entity);
    }

    /**
     * Index of `entity` in `currentData` by reference, else by primary key. When `preDeleteValues`
     * carries a complete key it is the ONLY key used: after a delete the live entity's key has
     * been regenerated by NewRecord(), so it can never match the deleted row (see
     * {@link isEntityInArrayByRefOrKey}).
     */
    private indexOfEntityByRefOrKey(currentData: BaseEntity[], entity: BaseEntity, preDeleteValues?: Record<string, unknown>): number {
        const byRef = this.indexOfEntityByRefFast(currentData, entity);
        if (byRef >= 0) {
            return byRef;
        }

        if (preDeleteValues) {
            const bySnapshot = this.findEntityIndexByRecordPrimaryKeys(currentData, entity?.EntityInfo, preDeleteValues);
            if (bySnapshot !== undefined) {
                return bySnapshot;
            }
        }

        // Fallback: the entity's current primary key
        return this.findEntityIndexByPrimaryKeys(currentData, entity);
    }

    /**
     * Looks up a plain pre-delete field snapshot (`OldValues`) in `currentData` via `PrimaryKeyIndex`
     * in `O(1)` when all primary key fields are present; returns `undefined` when the snapshot does
     * not carry a complete key so the caller can fall back to `entity`'s current key.
     */
    private findEntityIndexByRecordPrimaryKeys(
        dataArray: BaseEntity[],
        entityInfo: EntityInfo | undefined,
        record: Record<string, unknown>
    ): number | undefined {
        const pks: PrimaryKeyColumn[] | undefined = entityInfo?.PrimaryKeys;
        if (pks && pks.length > 0 && Array.isArray(dataArray)) {
            const hasCompleteKey = !pks.some(pk => record[pk.Name] == null);
            if (!hasCompleteKey) {
                return undefined;
            }
            const key = primaryKeyOfRecord(record, pks);
            if (key !== undefined) {
                const signature = primaryKeySignature(pks);
                let index: PrimaryKeyIndex | null | undefined = primaryKeyIndexes.get(dataArray);
                if (!index || index.signature !== signature || index.length !== dataArray.length || index.last !== dataArray[dataArray.length - 1]) {
                    index = buildPrimaryKeyIndex(dataArray, pks, signature);
                }
                for (let attempt = 0; attempt < 2; attempt++) {
                    if (!index || !index.map) {
                        break;
                    }
                    const pos = index.map.get(key);
                    if (pos === undefined) {
                        return -1;
                    }
                    if (rowHasPrimaryKey(dataArray, pos, pks, key)) {
                        return pos;
                    }
                    index = attempt === 0 ? buildPrimaryKeyIndex(dataArray, pks, signature) : null;
                }
            }
        }

        if (!entityInfo) {
            return undefined;
        }
        const compositeKey = new CompositeKey();
        compositeKey.LoadFromEntityInfoAndRecord(entityInfo, record);
        if (compositeKey.KeyValuePairs.length > 0 && !compositeKey.KeyValuePairs.some(kv => kv.Value == null)) {
            return dataArray.findIndex(e => e.PrimaryKey.Equals(compositeKey));
        }
        return undefined;
    }

    /**
     * Emits change notifications for a config whose backing array ALREADY reflects the
     * entity event — e.g., engine code saved the array's own cached instance in place,
     * or manually pushed a newly created entity after Save. In those cases
     * {@link ProcessEntityEvent} safely skips the redundant refresh, but the notification
     * must NOT be skipped: without it, `DataChange$` and `ObserveProperty` subscribers
     * (and anything derived from them downstream) never learn the array changed and are
     * stranded on stale state.
     *
     * Engine subclasses that manually SPLICE a deleted row out of a config's array must
     * call this themselves ('delete') right after splicing — the debounced event handler
     * cannot distinguish "already spliced" from "never matched this config's Filter", so
     * it stays silent for absent rows.
     *
     * Deliberately does not run AdditionalLoading — the skip paths never did, and
     * engines that maintain their arrays manually own any derived-data updates themselves.
     */
    protected notifyAlreadyAppliedMutation(
        config: BaseEnginePropertyConfig,
        changeType: 'add' | 'update' | 'delete',
        entity: BaseEntity
    ): void {
        // Don't emit for configs that were skipped due to permission denial or never
        // loaded — an emission with fabricated empty data would invite consumers to
        // read engine getters that throw PermissionConstrainedError.
        const mapEntry = this._dataMap.get(config.PropertyName);
        if (mapEntry?.permissionDenied) {
            return;
        }
        const currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
        if (!currentData) {
            return;
        }
        if (changeType !== 'update') {
            primaryKeyIndexDropped(currentData);
        }
        this.NotifyDataChange(config, currentData, changeType, entity);
        this.emitPropertyChange(config.PropertyName);
    }

    /**
     * True when the config's last load attempt left it in a successfully-loaded state.
     * Reads the same map entry {@link HandleSingleViewResult} writes — a transient failure
     * (network, server restart) records loadedSuccessfully=false; a permission denial is
     * recorded as loaded-empty (true) and is deliberately NOT retryable.
     */
    protected configLoadedSuccessfully(propertyName: string): boolean {
        return this._dataMap.get(propertyName)?.loadedSuccessfully === true;
    }

    private _eventRefreshRetryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

    /**
     * Maximum number of retries for an event-triggered config refresh that failed transiently.
     * Overridable by subclasses that want more or less persistence.
     */
    protected get MaxEventRefreshRetries(): number {
        return 2;
    }

    /**
     * Schedules a bounded, backed-off retry of a config refresh that failed transiently during
     * entity-event processing. Without this, one failed RunView after a save would permanently
     * strand every observer on stale data — the debounced event is already consumed, so nothing
     * else re-runs the refresh until an unrelated event for the same entity arrives.
     *
     * At most one retry is pending per property at a time; a retry that succeeds notifies
     * observers through the normal HandleSingleViewResult → NotifyDataChange path. Permission
     * denials never reach here (HandleSingleViewResult marks them loaded-empty).
     *
     * @param config - The config whose refresh failed
     * @param attempt - 1-based attempt number; delays back off linearly (2s, 4s, ...)
     */
    /**
     * Cancels any pending event-refresh retry timer for `propertyName`.
     */
    protected cancelEventRefreshRetry(propertyName: string): void {
        const timer = this._eventRefreshRetryTimers.get(propertyName);
        if (timer !== undefined) {
            clearTimeout(timer);
            this._eventRefreshRetryTimers.delete(propertyName);
        }
    }

    protected scheduleEventRefreshRetry(config: BaseEnginePropertyConfig, attempt: number): void {
        const key = config.PropertyName;
        if (this._removedDynamicConfigs.has(key) || this._eventRefreshRetryTimers.has(key)) {
            return;
        }
        if (attempt > this.MaxEventRefreshRetries) {
            LogError(`BaseEngine: giving up on event-triggered refresh of ${config.EntityName} → ${key} after ${this.MaxEventRefreshRetries} retries`);
            return;
        }
        const delayMs = 2000 * attempt;
        const timer = setTimeout(async () => {
            // The entry stays until the reload ends, so a failure inside it cannot restart the count.
            const finishAttempt = (): void => {
                if (this._eventRefreshRetryTimers.get(key) === timer) {
                    this._eventRefreshRetryTimers.delete(key);
                }
            };
            if (this._removedDynamicConfigs.has(key)) {
                finishAttempt();
                return;
            }
            try {
                await this.LoadSingleConfig(config, this._contextUser, /*bypassCache*/ true);
                finishAttempt();
                if (this.configLoadedSuccessfully(key)) {
                    await this.RebuildDerivedState(this._contextUser);
                } else {
                    this.scheduleEventRefreshRetry(config, attempt + 1);
                }
            }
            catch (e) {
                finishAttempt();
                LogError(e);
                this.scheduleEventRefreshRetry(config, attempt + 1);
            }
        }, delayMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
            timer.unref();
        }
        this._eventRefreshRetryTimers.set(key, timer);
    }

    /**
     * Determines if an immediate array mutation can be used instead of running a full view refresh.
     * Immediate mutations are only safe when:
     * 1. The config has no Filter (no server-side filtering that might exclude the entity)
     * 2. The config has no OrderBy (no server-side ordering that would need to be maintained)
     * 3. The config does not use ResultType='simple' (immediate-mutation pushes BaseEntity
     *    instances; arrays loaded as plain objects would become type-mixed)
     * 4. The subclass has not overridden AdditionalLoading (no post-processing that depends on full data)
     *
     * @param config - The configuration to check
     * @param skipAdditionalLoadingCheck - When true, skips the AdditionalLoading override check.
     *   Use this when the caller will invoke AdditionalLoading() itself after applying mutations
     *   (e.g., applyRemoteRecordData applies all config mutations then calls AdditionalLoading).
     * @returns true if immediate mutation is safe, false if a full view refresh is needed
     */
    protected isStructuredFilter(
        filter: BaseEnginePropertyConfig['Filter'],
    ): filter is CompositeFilterDescriptor | CompositeFilter {
        return filter != null && typeof filter === 'object';
    }

    protected evaluateStructuredConfigFilter(
        filter: CompositeFilterDescriptor | CompositeFilter,
        entity: BaseEntity,
    ): boolean {
        const compiled = filter instanceof CompositeFilter ? filter : CompositeFilter.FromDescriptor(filter);
        return compiled.Evaluate({ '': entity.GetAll() });
    }

    /**
     * Filters the in-memory array stored at `propertyName` using a structured
     * {@link CompositeFilterDescriptor}, {@link CompositeFilter}, or single {@link FilterDescriptor}.
     *
     * Works with both `BaseEntity` instances (reading fields via `GetAll()`) and plain `'simple'`
     * record objects.
     */
    protected Where<E = BaseEntity>(
        propertyName: string,
        filter: CompositeFilterDescriptor | CompositeFilter | FilterDescriptor,
    ): E[] {
        const items = (this as Record<string, unknown>)[propertyName];
        if (!Array.isArray(items) || items.length === 0) {
            return [];
        }
        const compiled = filter instanceof CompositeFilter ? filter : CompositeFilter.FromDescriptor(filter);
        return (items as E[]).filter((item) => {
            if (item == null || typeof item !== 'object') return false;
            const maybeEntity = item as unknown as BaseEntity;
            const row =
                typeof maybeEntity.GetAll === 'function'
                    ? maybeEntity.GetAll()
                    : (item as unknown as Record<string, unknown>);
            return compiled.Evaluate({ '': row });
        });
    }

    protected canUseImmediateMutation(config: BaseEnginePropertyConfig, skipAdditionalLoadingCheck: boolean = false): boolean {
        // If there's a string SQL filter, we can't safely do immediate mutations in memory because
        // SQL predicates cannot be evaluated client-side. Structured CompositeFilter configs CAN be
        // evaluated in memory via CompositeFilter.Evaluate().
        if (typeof config.Filter === 'string' && config.Filter.trim().length > 0) {
            return false;
        }
        // Structured filters containing related-entity hops, list memberships, or rolling dates
        // cannot be evaluated against a single saved row in memory.
        if (this.isStructuredFilter(config.Filter) && RequiresRuntimeFilterCompilation(config.Filter)) {
            return false;
        }

        // An AlternateBaseView applies a canonical SQL WHERE/JOIN in the database view;
        // immediate in-memory mutations cannot evaluate that SQL predicate.
        if (config.AlternateBaseView) {
            return false;
        }

        // If there's an OrderBy, we can't safely do immediate mutations because:
        // - For creates: we'd need to insert at the correct position
        // - For updates: the entity might need to move to a different position
        if (config.OrderBy) {
            return false;
        }

        // applyImmediateMutation pushes/replaces with the BaseEntity instance from the
        // event payload. If the config loaded as 'simple', the property holds plain JS
        // objects — mixing in a BaseEntity would create a heterogeneous array. Check the
        // effective ResultType (config override OR engine-wide default) and force a full
        // refresh in the simple case so the array stays homogeneous and respects the
        // configured ResultType.
        const effectiveResultType = config.ResultType || this.EngineDefaultResultType;
        if (effectiveResultType === 'simple') {
            return false;
        }

        // Check if AdditionalLoading is overridden in the subclass
        // If it is, we need to run full refresh to ensure post-processing happens.
        // Callers that invoke AdditionalLoading() themselves can skip this check.
        if (!skipAdditionalLoadingCheck && this.hasAdditionalLoadingOverride()) {
            return false;
        }

        return true;
    }

    /**
     * Checks if the current instance has overridden the AdditionalLoading method.
     * We do this by comparing the method to the base class's method.
     *
     * @returns true if AdditionalLoading is overridden, false if using the base implementation
     */
    protected hasAdditionalLoadingOverride(): boolean {
        // Get the prototype chain to find the base class method
        const baseProto = BaseEngine.prototype;
        const instanceProto = Object.getPrototypeOf(this);

        // If the instance's AdditionalLoading is different from the base class's,
        // it means the subclass has overridden it
        return instanceProto.AdditionalLoading !== baseProto.AdditionalLoading;
    }

    /**
     * Whether a save event's entity carries every column, so it can replace an engine row in
     * place. Deletes and non-save events always qualify.
     */
    protected savedRowIsComplete(event: BaseEntityEvent): boolean {
        if (event.type !== 'save' || !event.baseEntity) {
            return true;
        }
        const entity = event.baseEntity;
        // Asked of the object directly, so no throwaway GetAll() row is built per event. An object
        // that is not a BaseEntity (a test double) is judged on its row, as before.
        return typeof entity.HoldsEveryField === 'function'
            ? entity.HoldsEveryField()
            : LocalCacheManager.RowHasEveryField(entity.EntityInfo, entity.GetAll());
    }

    /**
     * Applies an immediate array mutation based on the entity event type.
     * This is faster than running a full view refresh for simple add/update/delete operations.
     *
     * On save, the cached entry is a clone owned by this engine's provider — not the saver's
     * entity instance. Storing the saver's instance would pin the saver's provider (often a
     * per-request provider) inside the engine's cache for the engine's full lifetime, which
     * leaks the provider and all its associated state.
     *
     * @param config - The configuration for the property being mutated
     * @param event - The entity event containing the affected entity and event type
     */
    protected async applyImmediateMutation(config: BaseEnginePropertyConfig, event: BaseEntityEvent): Promise<void> {
        const entity = event.baseEntity;
        // Capture synchronous snapshots before queueing or awaiting so post-Save/Delete caller
        // mutations (e.g. NewRecord()) cannot corrupt the cached clone or LocalCacheManager sync.
        const savedSnapshot =
            event.type === 'save' && typeof entity?.GetAll === 'function'
                ? entity.GetAll()
                : undefined;
        const filterMatchesSnapshot =
            event.type === 'save' && this.isStructuredFilter(config.Filter)
                ? this.evaluateStructuredConfigFilter(config.Filter, entity)
                : true;
        const oldValues =
            event.type === 'delete'
                ? (event.payload as { OldValues?: Record<string, unknown> } | undefined)?.OldValues
                : undefined;

        await this.enqueuePropertyMutation(config.PropertyName, async () => {
            if (this._removedDynamicConfigs.has(config.PropertyName)) {
                return;
            }
            let currentData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
            if (!currentData) {
                return;
            }

            let cachedForSync: BaseEntity | undefined;

            if (event.type === 'save') {
                if (this.isStructuredFilter(config.Filter) && !filterMatchesSnapshot) {
                    this.journalRowChange(config, this.journalKey(entity.EntityInfo, fieldName => savedSnapshot?.[fieldName]), null);
                    const existingIndex = this.indexOfEntityByRefOrKey(currentData, entity, savedSnapshot);
                    if (existingIndex >= 0) {
                        if (Object.isFrozen(currentData)) {
                            currentData = [...currentData];
                            if (config.AddToObject !== false) {
                                (this as Record<string, unknown>)[config.PropertyName] = currentData;
                            }
                        }
                        const existingEntry = this._dataMap.get(config.PropertyName);
                        const removed = currentData[existingIndex];
                        currentData.splice(existingIndex, 1);
                        primaryKeyIndexRemoved(currentData, existingIndex, removed);
                        this.bumpConfigMutationGeneration(config.PropertyName);
                        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                        this.NotifyDataChange(config, currentData, 'delete', entity);
                        this.emitPropertyChange(config.PropertyName);
                        if (config.CacheLocal) {
                            this.syncLocalCacheForConfig(config, event, undefined, savedSnapshot).catch(e => {
                                LogWarning(`BaseEngine: Failed to sync local cache for ${config.EntityName}: ${e}`, 'Cache');
                            });
                        }
                    }
                    return;
                }

                // The journal needs a copy even of the engine's own row object: a later delete resets
                // that object to a blank record with a new key.
                const existsByRef = this.indexOfEntityByRefFast(currentData, entity) >= 0;
                if (!existsByRef || this.isConfigReadInFlight(config.PropertyName)) {
                    cachedForSync = await this.cloneEntityForCache(entity, config, savedSnapshot) ?? undefined;
                    if (this._removedDynamicConfigs.has(config.PropertyName)) {
                        return;
                    }
                    this.journalRowChange(config, cachedForSync ? this.journalKeyOfRow(cachedForSync) : null, cachedForSync ?? null);
                }

                // A refresh can commit a new array while the row is being cloned.
                let latestData = (this as Record<string, unknown>)[config.PropertyName] as BaseEntity[] | undefined;
                if (!latestData) {
                    return;
                }
                if (existsByRef && this.indexOfEntityByRefFast(latestData, entity) >= 0) {
                    this.bumpConfigMutationGeneration(config.PropertyName);
                    if (event.saveSubType === 'create') {
                        primaryKeyIndexDropped(latestData);
                        this.NotifyDataChange(config, latestData, 'add', entity);
                    } else {
                        this.NotifyDataChange(config, latestData, 'update', entity);
                    }
                } else {
                    const cached = cachedForSync;
                    if (!cached) {
                        LogError(`BaseEngine.applyImmediateMutation: failed to clone entity for ${config.EntityName}; skipping immediate mutation`);
                        return;
                    }
                    const refreshedWhileCloning = latestData !== currentData;
                    if (Object.isFrozen(latestData)) {
                        latestData = [...latestData];
                        if (config.AddToObject !== false) {
                            (this as Record<string, unknown>)[config.PropertyName] = latestData;
                        }
                    }

                    const existingEntry = this._dataMap.get(config.PropertyName);
                    const indexByKey = this.findEntityIndexByPrimaryKeys(latestData, cached);
                    if (indexByKey >= 0) {
                        const prev = latestData[indexByKey];
                        if (refreshedWhileCloning && this.isExistingRowStrictlyNewer(prev, cached)) {
                            return;
                        }
                        latestData[indexByKey] = cached;
                        primaryKeyIndexReplaced(latestData, indexByKey, cached, prev);
                        this.bumpConfigMutationGeneration(config.PropertyName);
                        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: latestData, loadedSuccessfully: true });
                        this.NotifyDataChange(config, latestData, 'update', cached);
                    } else {
                        latestData.push(cached);
                        primaryKeyIndexAppended(latestData, cached);
                        this.bumpConfigMutationGeneration(config.PropertyName);
                        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: latestData, loadedSuccessfully: true });
                        this.NotifyDataChange(config, latestData, 'add', cached);
                    }
                }
            } else if (event.type === 'delete') {
                const deletedKey = this.journalKey(entity?.EntityInfo, fieldName => oldValues?.[fieldName]);
                this.journalRowChange(config, deletedKey ?? this.journalKeyOfRow(entity), null);
                const index = this.indexOfEntityByRefOrKey(currentData, entity, oldValues);

                if (index >= 0) {
                    if (Object.isFrozen(currentData)) {
                        currentData = [...currentData];
                        if (config.AddToObject !== false) {
                            (this as Record<string, unknown>)[config.PropertyName] = currentData;
                        }
                    }
                    const existingEntry = this._dataMap.get(config.PropertyName);
                    const removed = currentData[index];
                    currentData.splice(index, 1);
                    primaryKeyIndexRemoved(currentData, index, removed);
                    this.bumpConfigMutationGeneration(config.PropertyName);
                    this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: currentData, loadedSuccessfully: true });
                    this.NotifyDataChange(config, currentData, 'delete', entity);
                }
            }

            this.emitPropertyChange(config.PropertyName);

            if (config.CacheLocal) {
                this.syncLocalCacheForConfig(config, event, cachedForSync, savedSnapshot).catch(e => {
                    LogWarning(`BaseEngine: Failed to sync local cache for ${config.EntityName}: ${e}`, 'Cache');
                });
            }
        });
    }

    private instantiateEntityForHydration(
        provider: IMetadataProvider,
        entityName: string,
        contextUser?: UserInfo
    ): Promise<BaseEntity> {
        if (provider.GetEntityObjectWithOptions) {
            return provider.GetEntityObjectWithOptions<BaseEntity>(entityName, { SkipNewRecord: true }, contextUser);
        }
        return provider.GetEntityObject<BaseEntity>(entityName, contextUser);
    }

    /**
     * Creates a fresh BaseEntity owned by this engine's provider and populates it from `source`
     * (using `snapshot` when provided so later mutations to `source` do not leak into the clone).
     */
    protected async cloneEntityForCache(
        source: BaseEntity,
        config: BaseEnginePropertyConfig,
        snapshot?: Record<string, unknown>
    ): Promise<BaseEntity | null> {
        try {
            const provider = this.ProviderToUse;
            if (!provider) {
                return null;
            }
            const dataToLoad = snapshot ?? source.GetAll();
            const fresh = await this.instantiateEntityForHydration(provider, config.EntityName, this._contextUser);
            if (!fresh) {
                return null;
            }
            if (source.EntityInfo?.IsParentType) {
                await BaseEntity.CloneEntityWithISAChain(source, fresh, provider, this._contextUser);
            } else {
                await fresh.LoadFromData(dataToLoad);
            }
            return fresh;
        }
        catch (e) {
            LogError(e);
            return null;
        }
    }

    /**
     * Builds a CompositeKey from a plain record snapshot when all primary key fields are present.
     */
    private buildCompositeKeyFromRecord(
        entityInfo: EntityInfo | undefined,
        record: Record<string, unknown> | undefined
    ): CompositeKey | null {
        if (!entityInfo || !record) {
            return null;
        }
        const compositeKey = new CompositeKey();
        compositeKey.LoadFromEntityInfoAndRecord(entityInfo, record);
        if (compositeKey.KeyValuePairs.length > 0 && !compositeKey.KeyValuePairs.some(kv => kv.Value == null)) {
            return compositeKey;
        }
        return null;
    }

    /**
     * Syncs an entity change to LocalCacheManager for a config with CacheLocal enabled.
     */
    protected async syncLocalCacheForConfig(
        config: BaseEnginePropertyConfig,
        event: BaseEntityEvent,
        cachedEntity?: BaseEntity,
        snapshotData?: Record<string, unknown>
    ): Promise<void> {
        if (!LocalCacheManager.Instance.IsInitialized) {
            return;
        }

        const entity = event.baseEntity;
        const effectiveEntity = cachedEntity ?? entity;
        const cache = LocalCacheManager.Instance;
        if (cache.IsBatchingEntityEvents(entity?.ProviderToUse) || cache.WasTakenByEntityEventBatch(event)) {
            return;
        }

        const fingerprint = this.configFingerprint(config);

        const oldValues =
            event.type === 'delete'
                ? (event.payload as { OldValues?: Record<string, unknown> } | undefined)?.OldValues
                : undefined;

        let key: CompositeKey | null = null;
        if (event.type === 'delete') {
            key = this.buildCompositeKeyFromRecord(entity?.EntityInfo, oldValues) ?? effectiveEntity.PrimaryKey;
        } else if (cachedEntity) {
            key = cachedEntity.PrimaryKey;
        } else {
            key = this.buildCompositeKeyFromRecord(entity?.EntityInfo, snapshotData) ?? effectiveEntity.PrimaryKey;
        }

        if (!key || key.KeyValuePairs.length === 0 || key.KeyValuePairs.some(kv => kv.Value == null)) {
            LogStatus(`BaseEngine.syncLocalCacheForConfig: Cannot sync - primary key is incomplete for ${config.EntityName}`);
            return;
        }

        const rawUpdatedAt = (
            event.type === 'delete'
                ? (oldValues?.['__mj_UpdatedAt'] ?? effectiveEntity.Get('__mj_UpdatedAt'))
                : (cachedEntity ? cachedEntity.Get('__mj_UpdatedAt') : (snapshotData?.['__mj_UpdatedAt'] ?? effectiveEntity.Get('__mj_UpdatedAt')))
        ) as Date | string | number | null;
        const updatedAt = rawUpdatedAt
            ? new Date(rawUpdatedAt).toISOString()
            : new Date().toISOString();

        const excludedByStructuredFilter =
            event.type !== 'delete' &&
            this.isStructuredFilter(config.Filter) &&
            !this.evaluateStructuredConfigFilter(config.Filter, effectiveEntity);

        if (event.type === 'delete' || excludedByStructuredFilter) {
            await LocalCacheManager.Instance.RemoveSingleEntity(
                fingerprint,
                key,
                updatedAt
            );
        } else {
            const entityData = cachedEntity ? cachedEntity.GetAll() : (snapshotData ?? effectiveEntity.GetAll());
            if (!LocalCacheManager.Instance.CanUpsertRowIntoSlot(fingerprint, effectiveEntity.EntityInfo, entityData)) {
                await LocalCacheManager.Instance.InvalidateRunViewResult(fingerprint);
                return;
            }
            await LocalCacheManager.Instance.UpsertSingleEntity(
                fingerprint,
                entityData,
                key,
                updatedAt
            );
        }
    }

    /**
     * Finds an entity in the array by matching all primary key columns.
     * Supports composite primary keys by comparing all PrimaryKey fields from EntityInfo.
     *
     * Uses a key index per array, built on first use. A hit is checked against the row at the
     * indexed position, and the index is rebuilt when that check fails or when the array's length
     * or last row differ from what the index was built for. A miss on a current index reads no row.
     *
     * @param dataArray - The array of entities to search
     * @param targetEntity - The entity to find (using its primary key values)
     * @returns The index of the matching entity, or -1 if not found
     */
    protected findEntityIndexByPrimaryKeys(dataArray: BaseEntity[], targetEntity: BaseEntity): number {
        const pks: PrimaryKeyColumn[] | undefined = targetEntity?.EntityInfo?.PrimaryKeys;
        if (!pks || pks.length === 0 || !Array.isArray(dataArray)) {
            return this.scanForPrimaryKeys(dataArray, targetEntity);
        }
        const key = primaryKeyOfRow(targetEntity, pks);
        if (key === undefined) {
            return this.scanForPrimaryKeys(dataArray, targetEntity);
        }

        const signature = primaryKeySignature(pks);
        let index: PrimaryKeyIndex | null | undefined = primaryKeyIndexes.get(dataArray);
        if (!index || index.signature !== signature || index.length !== dataArray.length || index.last !== dataArray[dataArray.length - 1]) {
            index = buildPrimaryKeyIndex(dataArray, pks, signature);
        }
        for (let attempt = 0; attempt < 2; attempt++) {
            if (!index || !index.map) {
                return this.scanForPrimaryKeys(dataArray, targetEntity);
            }
            const pos = index.map.get(key);
            if (pos === undefined) {
                return -1;
            }
            if (rowHasPrimaryKey(dataArray, pos, pks, key)) {
                return pos;
            }
            index = attempt === 0 ? buildPrimaryKeyIndex(dataArray, pks, signature) : null;
        }
        return this.scanForPrimaryKeys(dataArray, targetEntity);
    }

    /**
     * Finds an entity by comparing primary key values row by row. Used for entities without
     * PrimaryKeys metadata, when the key index cannot represent a key value, and when a hit fails
     * its check again after a rebuild.
     */
    private scanForPrimaryKeys(dataArray: BaseEntity[], targetEntity: BaseEntity): number {
        const primaryKeys = targetEntity.EntityInfo.PrimaryKeys;
        if (!primaryKeys || primaryKeys.length === 0) {
            // Fallback to single PrimaryKey property if no PrimaryKeys defined
            const pkValue = targetEntity.PrimaryKey.ToString();
            return dataArray.findIndex(e => e.PrimaryKey.ToString() === pkValue);
        }

        // Get target entity's primary key values
        const targetKeyValues = primaryKeys.map(pk => readEntityFieldValue(targetEntity, pk.Name));

        return dataArray.findIndex(e => {
            // Compare all primary key values
            return primaryKeys.every((pk, idx) => {
                const entityValue = readEntityFieldValue(e, pk.Name);
                const targetValue = targetKeyValues[idx];
                // UUID columns must compare case-insensitively: the SAME id can arrive with
                // different casing depending on its source (a client-minted lowercase UUID from
                // BaseEntity.NewRecord vs. an uppercase value loaded from SQL Server). A raw `===`
                // then misses the match, and the caller's "not found → add it" branch appends a
                // DUPLICATE copy of the row into the engine cache. Drive this off metadata
                // (EntityFieldInfo.IsUniqueIdentifier, which is PG-aware) — never a string-shape
                // heuristic. See guides/UUID_COMPARISON_GUIDE.md.
                if (pk.IsUniqueIdentifier) {
                    return UUIDsEqual(entityValue as string | null | undefined, targetValue as string | null | undefined);
                }
                return entityValue === targetValue;
            });
        });
    }


    /**
     * Utility method to upgrade an object to a BaseEnginePropertyConfig object.
     * @param obj 
     * @returns 
     */
    protected UpgradeObjectToConfig(obj: any): BaseEnginePropertyConfig {
        // if obj is not already an instance of BaseEnginePropertyConfig, create one
        if (obj instanceof BaseEnginePropertyConfig)
            return obj;
        else
            return new BaseEnginePropertyConfig(obj);
    }

    /**
     * Serializes a config's query-scope identity (`EntityName`, `Filter`, `AlternateBaseView`)
     * so `LoadConfigs` can detect when an existing cached property's query definition changed.
     */
    private configQuerySignature(config: Readonly<BaseEnginePropertyConfig>): string {
        const entity = (config.EntityName ?? '').trim().toLowerCase();
        const altView = (config.AlternateBaseView ?? '').trim().toLowerCase();
        const filterStr =
            typeof config.Filter === 'string'
                ? config.Filter.trim()
                : config.Filter != null
                  ? JSON.stringify(config.Filter)
                  : '';
        return `${entity}|${altView}|${filterStr}`;
    }

    /**
     * Loads the specified metadata configurations.
     * @param configs - The metadata configurations to load
     * @param contextUser - The context user information
     * @param bypassCache - When true, bypasses all server-side caching (RunView and dataset) to fetch fresh data
     *   directly from the database. Passed through from {@link Load} when `forceRefresh` is true (i.e., `Config(true)`).
     */
    protected async LoadConfigs(configs: Partial<BaseEnginePropertyConfig>[], contextUser: UserInfo, bypassCache: boolean = false): Promise<void> {
        const upgraded = configs.map(c => this.UpgradeObjectToConfig(c));

        // Cancel pending event-refresh retry timers for configs being reloaded or replaced,
        // and invalidate any _dataMap entry whose query scope (EntityName/Filter/AlternateBaseView)
        // changed before exposing the updated _metadataConfigs.
        for (const c of upgraded) {
            this._removedDynamicConfigs.delete(c.PropertyName);
            this.cancelEventRefreshRetry(c.PropertyName);
            const prevEntry = this._dataMap.get(c.PropertyName);
            if (prevEntry?.loadedConfig && this.configQuerySignature(prevEntry.loadedConfig) !== this.configQuerySignature(c)) {
                this._dataMap.set(c.PropertyName, {
                    ...prevEntry,
                    loadedSuccessfully: false,
                });
            }
        }
        const nextPropNames = new Set(upgraded.map(c => c.PropertyName));
        for (const prev of this._metadataConfigs) {
            if (!nextPropNames.has(prev.PropertyName)) {
                this.cancelEventRefreshRetry(prev.PropertyName);
            }
        }

        this._metadataConfigs = upgraded;

        const entityConfigs = this._metadataConfigs.filter(c => c.Type === 'entity');
        this.WarnAboutFieldSecuredEntities(entityConfigs);

        const configsToLoad = this.CheckPermissionsOrSkipAll(this._metadataConfigs, contextUser);
        const entityConfigsToLoad = configsToLoad.filter(c => c.Type === 'entity');
        const datasetConfigsToLoad = configsToLoad.filter(c => c.Type === 'dataset');

        try {
            await Promise.all([...datasetConfigsToLoad.map(c => this.LoadSingleDatasetConfig(c, contextUser, bypassCache)),
                               this.LoadMultipleEntityConfigs(entityConfigsToLoad, contextUser, bypassCache)]);
        } finally {
            this.reconcileExpirationTimers();
        }

        this.RegisterCacheChangeCallbacks(entityConfigs);
    }

    /** Engine-class and entity pairs already warned about by {@link WarnAboutFieldSecuredEntities}. */
    private static _fieldSecurityWarned: Set<string> = new Set();

    /**
     * On a server, says once per engine class and entity when an entity this engine caches has
     * field-level security (its own, or an IS-A ancestor's). Changes nothing about the load.
     *
     * A server-side engine loads as the system user (see {@link ResolveContextUser}), so its
     * cache holds every column, including ones some users are denied. That is correct for a
     * process-wide cache, and it makes every path that hands engine data to a person responsible
     * for projecting it to that person first.
     */
    protected WarnAboutFieldSecuredEntities(entityConfigs: BaseEnginePropertyConfig[]): void {
        const provider = this.ProviderToUse;
        if (provider?.ProviderType !== ProviderType.Database) {
            return;
        }
        for (const config of entityConfigs) {
            const entityInfo = config.EntityName ? provider.EntityByName(config.EntityName) : undefined;
            if (!entityInfo?.EffectiveReadFieldSecurityApplies) {
                continue;
            }
            const key = `${this.constructor.name}|${entityInfo.Name}`.toLowerCase();
            if (BaseEngine._fieldSecurityWarned.has(key)) {
                continue;
            }
            BaseEngine._fieldSecurityWarned.add(key);
            LogStatus(`${this.constructor.name}: '${entityInfo.Name}' has field-level security or a hidden-capable declared column. Engine data is loaded as the system user and holds every column; project it for the acting user before it reaches a person.`);
        }
    }

    /**
     * All-or-nothing permission gate: checks `CanRead` on every entity config. If ANY
     * entity is denied, ALL configs are skipped — the engine is marked permission-constrained
     * and its data arrays are set to empty `[]`. This prevents noisy permission-denied errors
     * and endless retry loops for users with limited permissions (e.g., org-scoped SaaS roles).
     *
     * On the server side with a system user (who has all permissions), this method returns
     * the original configs unchanged — no behavior change for privileged users.
     *
     * @returns The original configs array (all permissions pass) or an empty array (any denied)
     */
    protected CheckPermissionsOrSkipAll(configs: BaseEnginePropertyConfig[], contextUser: UserInfo): BaseEnginePropertyConfig[] {
        if (configs.length === 0) {
            this._isPermissionConstrained = false;
            this._deniedEntityNames = [];
            return configs;
        }

        const missingEntities = this.findMissingEntities(configs);

        // Determine the user to check permissions for — on the client side contextUser
        // may be undefined, so fall back to the current logged-in user from Metadata.
        const user = contextUser || this.ProviderToUse?.CurrentUser;

        if (missingEntities.length > 0) {
            LogStatusEx({
                message: `${this.constructor.name}: Skipping ${configs.length} config(s) — entity metadata not installed for: ${missingEntities.join(', ')}`,
                verboseOnly: true,
                category: 'Cache',
            });

            this._isPermissionConstrained = false;
            this._deniedEntityNames = [];

            // Loaded (so EnsureLoaded doesn't retry-loop) but readDenied: the installed entities'
            // configs were skipped too, and their [] is not their table. IsPropertyLoaded (and so
            // BaseEngineRegistry.FindCachedEntity) must not serve it as one.
            for (const config of configs) {
                const gen = this.beginConfigRefresh(config.PropertyName);
                this.markConfigRefreshCommitted(config.PropertyName, gen);
                this.clearExpirationTimer(config.PropertyName);
                this.initializeSkippedConfigProperty(config);
                this._dataMap.set(config.PropertyName, {
                    ...(config.Type === 'dataset' ? { datasetName: config.DatasetName } : { entityName: config.EntityName }),
                    data: [],
                    loadedSuccessfully: true,
                    readDenied: true,
                    skippedForOtherConfig: this.isConfigReadable(config, user),
                });
            }

            return [];
        }

        if (!user) {
            this.clearPermissionConstrainedState(configs);
            return configs; // Can't check without a user — proceed with normal loading
        }

        const deniedEntities = this.findUnreadableEntities(configs, user);

        if (deniedEntities.length > 0) {
            LogWarning(`${this.constructor.name}: Skipping ${configs.length} config(s) — user ${user.Email} lacks read permission on: ${deniedEntities.join(', ')}`, 'Cache');

            for (const config of configs) {
                const gen = this.beginConfigRefresh(config.PropertyName);
                this.markConfigRefreshCommitted(config.PropertyName, gen);
                this.clearExpirationTimer(config.PropertyName);
                this.initializeSkippedConfigProperty(config);
                this._dataMap.set(config.PropertyName, {
                    ...(config.Type === 'dataset' ? { datasetName: config.DatasetName } : { entityName: config.EntityName }),
                    data: [],
                    loadedSuccessfully: true,
                    permissionDenied: true,
                    skippedForOtherConfig: this.isConfigReadable(config, user),
                });
            }

            this._isPermissionConstrained = true;
            this._deniedEntityNames = deniedEntities;

            return [];
        }

        this.clearPermissionConstrainedState(configs);
        return configs;
    }

    /**
     * Clears engine-level and per-config permission-constrained markers once permission checks
     * succeed so `_isPermissionConstrained` and `_dataMap` stay aligned.
     */
    private clearPermissionConstrainedState(configs: BaseEnginePropertyConfig[]): void {
        this._isPermissionConstrained = false;
        this._deniedEntityNames = [];
        for (const config of configs) {
            const entry = this._dataMap.get(config.PropertyName);
            if (entry?.permissionDenied || entry?.readDenied) {
                this._dataMap.set(config.PropertyName, {
                    ...(config.Type === 'dataset' ? { datasetName: config.DatasetName } : { entityName: config.EntityName }),
                    data: [],
                    loadedSuccessfully: false,
                });
            }
        }
    }

    /**
     * Resets the target property on `this` when a config is skipped or marked read-denied.
     * Clears any previously loaded dataset arrays and purges dataset item mappings for the property.
     */
    private initializeSkippedConfigProperty(config: BaseEnginePropertyConfig): void {
        if (config.Type === 'dataset') {
            this.clearDatasetItemMappingsForProperty(config.PropertyName);
        }
        if (config.AddToObject === false) {
            return;
        }
        if (config.PropertyName === '__proto__' || config.PropertyName === 'constructor' || config.PropertyName === 'prototype') {
            return;
        }
        if (config.Type === 'dataset') {
            const loadedCodes = this._loadedDatasetItemCodes.get(config.PropertyName);
            if (config.DatasetResultHandling === 'single_property') {
                const existing = (this as Record<string, unknown>)[config.PropertyName];
                if (existing == null || typeof existing !== 'object' || Array.isArray(existing)) {
                    (this as Record<string, unknown>)[config.PropertyName] = {};
                } else if (loadedCodes && loadedCodes.size > 0) {
                    (this as Record<string, unknown>)[config.PropertyName] = {};
                } else {
                    const record = existing as Record<string, unknown>;
                    for (const key of Object.keys(record)) {
                        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
                            continue;
                        }
                        if (Array.isArray(record[key])) {
                            record[key] = [];
                        }
                    }
                }
            } else if (loadedCodes) {
                for (const code of loadedCodes) {
                    const propKey = `${config.PropertyName}_${code}`;
                    if (propKey === '__proto__' || propKey === 'constructor' || propKey === 'prototype') {
                        continue;
                    }
                    (this as Record<string, unknown>)[propKey] = [];
                }
            }
            this._loadedDatasetItemCodes.delete(config.PropertyName);
        } else {
            (this as Record<string, unknown>)[config.PropertyName] = [];
        }
    }

    /**
     * Returns the entity name(s) governed by `config`: `Entities` (or `EntityName`) for
     * dataset configs, and `EntityName` for entity configs.
     */
    private configEntityNames(config: BaseEnginePropertyConfig): string[] {
        if (config.Type === 'dataset') {
            if (config.Entities && config.Entities.length > 0) {
                return config.Entities;
            }
            return config.EntityName ? [config.EntityName] : [];
        }
        return config.EntityName ? [config.EntityName] : [];
    }

    /**
     * Returns entity names among `configs` that do not exist in the loaded metadata provider.
     * Only checks when the metadata provider actually has entities loaded (`md.Entities.length > 0`)
     * so unit tests with empty mock providers are unaffected.
     */
    private findMissingEntities(configs: BaseEnginePropertyConfig[]): string[] {
        const md = this.ProviderToUse;
        if (!md?.Entities || md.Entities.length === 0) {
            return [];
        }
        const missing: string[] = [];
        for (const config of configs) {
            for (const entityName of this.configEntityNames(config)) {
                if (!md.EntityByName(entityName) && !missing.includes(entityName)) {
                    missing.push(entityName);
                }
            }
        }
        return missing;
    }

    /** True when every entity of `config` is installed and, for a known `user`, readable by them. */
    private isConfigReadable(config: BaseEnginePropertyConfig, user: UserInfo | undefined): boolean {
        return this.findMissingEntities([config]).length === 0
            && (!user || this.findUnreadableEntities([config], user).length === 0);
    }

    /** The entity names among `configs` that `user` cannot read, per current metadata. */
    private findUnreadableEntities(configs: BaseEnginePropertyConfig[], user: UserInfo): string[] {
        const md = this.ProviderToUse;
        const denied: string[] = [];
        for (const config of configs) {
            for (const entityName of this.configEntityNames(config)) {
                const entityInfo = md.EntityByName(entityName);
                if (!entityInfo) continue; // Entity not in metadata — let RunView/dataset handle it
                const perms = entityInfo.GetUserPermisions(user);
                if ((!perms || !perms.CanRead) && !denied.includes(entityName)) {
                    denied.push(entityName);
                }
            }
        }
        return denied;
    }

    /**
     * Loads a single metadata configuration.
     * @param config - The metadata configuration to load
     * @param contextUser - The context user information
     * @param bypassCache - When true, bypasses server-side cache to get fresh data from the database
     */
    protected async LoadSingleConfig(config: BaseEnginePropertyConfig, contextUser: UserInfo, bypassCache: boolean = false, suppressEmit: boolean = false): Promise<void> {
        const effectiveUser = this._systemUserApplied ? (this._contextUser ?? contextUser) : (contextUser ?? this._contextUser);
        return RLSSessionContext.Instance.RunWithUser(effectiveUser ?? null, async () => {
            if (config.Type === 'dataset')
                return await this.LoadSingleDatasetConfig(config, effectiveUser, bypassCache);
            else
                return await this.LoadSingleEntityConfig(config, effectiveUser, bypassCache, suppressEmit);
        });
    }

    /**
     * Opens a new full-refresh "generation" for a property and returns its token. Each call
     * bumps the property's monotonic counter, so a token is the latest iff no later refresh
     * for that property has begun since. See {@link _configRefreshGeneration}.
     */
    protected beginConfigRefresh(propertyName: string): number {
        const next = (this._configRefreshGeneration.get(propertyName) ?? 0) + 1;
        this._configRefreshGeneration.set(propertyName, next);
        return next;
    }

    /**
     * True when `generation` is still the most recent token handed out by
     * {@link beginConfigRefresh} for `propertyName` — i.e. no newer full refresh for this
     * property has started since. A refresh whose token is stale must NOT commit its results:
     * a newer refresh was initiated afterward and read a more-recent state.
     */
    protected isLatestConfigRefresh(propertyName: string, generation: number): boolean {
        return this._configRefreshGeneration.get(propertyName) === generation;
    }

    /**
     * True when a refresh holding `generation` may apply its result: it is the latest started, or
     * its read succeeded and nothing newer has committed rows yet. A superseded refresh that
     * commits first is overwritten when the newer one lands, so the property never goes
     * backwards, and the superseded refresh's caller (a forced `Load`, `RefreshItem`) still
     * returns with rows at least as new as its read. Dropping them instead would leave the
     * property on its previous rows until the newer refresh landed, which can be after that
     * caller has returned, or never when that refresh fails. A superseded refresh whose read
     * failed applies nothing: the newer one owns the property's load state.
     */
    protected mayCommitConfigRefresh(propertyName: string, generation: number, succeeded: boolean): boolean {
        return this.isLatestConfigRefresh(propertyName, generation)
            || (succeeded && (this._configCommittedGeneration.get(propertyName) ?? 0) < generation);
    }

    /**
     * Records that the refresh holding `generation` committed `propertyName`'s rows. Call it only
     * for a successful read: a failed one leaves the held rows as they were.
     */
    protected markConfigRefreshCommitted(propertyName: string, generation: number): void {
        if ((this._configCommittedGeneration.get(propertyName) ?? 0) < generation) {
            this._configCommittedGeneration.set(propertyName, generation);
        }
    }

    /**
     * Increments the per-property mutation counter and returns the new generation.
     */
    protected bumpConfigMutationGeneration(propertyName: string): number {
        const next = (this._configMutationGeneration.get(propertyName) ?? 0) + 1;
        this._configMutationGeneration.set(propertyName, next);
        return next;
    }

    /**
     * Resolves {@link BaseEnginePropertyConfig.IncludeBinaryFields} for this engine's provider:
     * `'DatabaseProviderOnly'` becomes true on a database provider and false on any other.
     */
    protected ResolveConfigIncludeBinaryFields(config: BaseEnginePropertyConfig): boolean {
        if (config.IncludeBinaryFields === 'DatabaseProviderOnly') {
            return this.ProviderToUse?.ProviderType === ProviderType.Database;
        }
        return config.IncludeBinaryFields === true;
    }

    /**
     * Builds the RunViewParams for an engine config. Used by LoadSingleEntityConfig,
     * LoadMultipleEntityConfigs, RegisterCacheChangeCallbacks, and syncLocalCacheForConfig
     * to ensure the fingerprint-affecting params (EntityName, ExtraFilter, OrderBy,
     * IgnoreMaxRows, IncludeBinaryFields) are always consistent — preventing cache key mismatches that break
     * cross-server invalidation via Redis pub/sub and local cache upsert/remove operations.
     *
     * The slot fingerprint for these params also carries the engine user's row-level-security
     * and field-security segments; see {@link configFingerprint}.
     */
    protected BuildRunViewParamsForConfig(config: BaseEnginePropertyConfig, bypassCache: boolean = false): RunViewParams {
        const isStructured = this.isStructuredFilter(config.Filter);
        return {
            EntityName: config.EntityName,
            ResultType: config.ResultType || this.EngineDefaultResultType,
            ExtraFilter: typeof config.Filter === 'string' ? config.Filter : undefined,
            ...(isStructured ? { Filter: config.Filter } : {}),
            OrderBy: config.OrderBy,
            ...(config.AlternateBaseView ? { AlternateBaseView: config.AlternateBaseView } : {}),
            IgnoreMaxRows: true, // Engines always need ALL data — bypass entity-level UserViewMaxRows caps
            _fromEngine: true,   // Mark as engine-initiated to avoid false positive telemetry warnings
            CacheLocal: config.CacheLocal,
            CacheLocalTTL: config.CacheLocalTTL,
            // Present only when true. RunViewParams.Equals treats undefined and false alike, so
            // fingerprints are unaffected, and an engine that never asked for binary fields sends
            // the same request shape it always did (a network provider forwards any key that is set).
            ...(this.ResolveConfigIncludeBinaryFields(config) ? { IncludeBinaryFields: true } : {}),
            BypassCache: bypassCache
        } as RunViewParams;
    }

    /**
     * Handles the process of loading a single config of type 'entity'.
     * @param config
     * @param contextUser
     * @param bypassCache - When true, bypasses server-side cache to get fresh data from the database
     */
    protected async LoadSingleEntityConfig(config: BaseEnginePropertyConfig, contextUser: UserInfo, bypassCache: boolean = false, suppressEmit: boolean = false): Promise<void> {
        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
            return;
        }
        const generation = this.beginConfigRefresh(config.PropertyName);
        const readStartedAt = this.beginConfigRead(config.PropertyName);
        let result: RunViewResult | undefined;
        let changesDuringRead: Map<string, BaseEntity | null>;
        try {
            const p = this.RunViewProviderToUse;
            const rv = new RunView(p);
            result = await ServerOperationScopeManager.Instance.RunWithUnboundedRead(
                () => rv.RunView(this.BuildRunViewParamsForConfig(config, bypassCache), contextUser)
            );
        } finally {
            changesDuringRead = this.endDatabaseRead(config, readStartedAt, generation, result?.Success === true);
        }

        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
            return;
        }

        // A newer full refresh superseded us while we awaited. When it has already committed rows,
        // or our read failed, drop this result rather than clobber the newer one: the newer
        // refresh owns the assignment, the observer notification, and (on failure) the retry, so
        // bailing here leaves no observer un-notified. When our read succeeded and the newer one
        // hasn't committed yet, ours commits and the newer one overwrites it when it lands (see
        // mayCommitConfigRefresh).
        const readDeniedFailure = !result.Success && !this.ContextUserCanReadConfigEntity(config.EntityName, contextUser);
        const committedState = result.Success || readDeniedFailure;
        if (!this.mayCommitConfigRefresh(config.PropertyName, generation, committedState)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, committedState ? 'superseded' : 'failed');
            return;
        }

        if (committedState) {
            this.markConfigRefreshCommitted(config.PropertyName, generation);
            const failedGen = this._configFailedGeneration.get(config.PropertyName) ?? 0;
            const preserveFailureState = result.Success && failedGen > generation;
            if (!preserveFailureState) {
                this._configFailedGeneration.delete(config.PropertyName);
            }
            const finalResult = result.Success ? this.applyChangesDuringRead(result, changesDuringRead) : result;
            this.HandleSingleViewResult(config, finalResult, contextUser, suppressEmit, preserveFailureState);
            this._lastLoadSingleOutcome.set(config.PropertyName, 'committed');
        } else {
            if (this.ContextUserCanReadConfigEntity(config.EntityName, contextUser)) {
                this._configFailedGeneration.set(
                    config.PropertyName,
                    Math.max(this._configFailedGeneration.get(config.PropertyName) ?? 0, generation)
                );
            }
            this.HandleSingleViewResult(config, result, contextUser, suppressEmit);
            this._lastLoadSingleOutcome.set(config.PropertyName, 'failed');
        }

        if (!suppressEmit) {
            this.emitPropertyChange(config.PropertyName);
        }
    }

    /**
     * Handles the result of a single view load.
     * @param config
     * @param result
     * @param contextUser
     * @param suppressEmit - When true, defers `NotifyDataChange` to the caller (e.g., until after `RebuildDerivedState`).
     * @param preserveFailureState - When true, commits rows while keeping `loadedSuccessfully: false` so a newer transient failure is preserved.
     */
    protected HandleSingleViewResult(
        config: BaseEnginePropertyConfig,
        result: RunViewResult,
        contextUser?: UserInfo,
        suppressEmit: boolean = false,
        preserveFailureState: boolean = false
    ) {
        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            return;
        }
        if (result.Success) {
            if (config.AddToObject !== false) {
                (this as any)[config.PropertyName] = result.Results;
            }
            const existing = this._dataMap.get(config.PropertyName);
            this._dataMap.set(config.PropertyName, {
                entityName: config.EntityName,
                data: result.Results,
                loadedSuccessfully: preserveFailureState ? false : true,
                ...(preserveFailureState && existing?.errorMessage ? { errorMessage: existing.errorMessage } : {}),
                loadedConfig: config,
            });
            if (!preserveFailureState) {
                this.cancelEventRefreshRetry(config.PropertyName);
            }

            if (!suppressEmit) {
                this.NotifyDataChange(config, result.Results);
            }

            if (config.Expiration) {
                this.setExpirationTimer(config.PropertyName, config.Expiration);
            }
        } else if (!this.ContextUserCanReadConfigEntity(config.EntityName, contextUser)) {
            this.MarkConfigEmptyLoaded(config);
            this.cancelEventRefreshRetry(config.PropertyName);
            LogWarning(`BaseEngine: ${config.EntityName} not readable by current role — loaded empty (restricted-role degradation).`, 'Cache');
        } else {
            this._dataMap.set(config.PropertyName, {
                entityName: config.EntityName,
                data: [],
                loadedSuccessfully: false,
                errorMessage: result.ErrorMessage
            });
            LogError(`BaseEngine: Failed to load ${config.EntityName} into ${config.PropertyName}: ${result.ErrorMessage}`);
        }
    }

    /**
     * Returns false ONLY when we can positively determine that the effective user
     * lacks Read permission on `entityName`. Unknown cases (no entity name, no
     * resolvable user, entity not in metadata) return true — so the default is to
     * treat a failure as transient/retryable and server-side system-user loads
     * (full access) are unaffected.
     *
     * Used by {@link HandleSingleViewResult} to classify a FAILED config load:
     * a load that failed because the user can't read the entity is a PERMANENT
     * condition (a retry will never succeed for this role), so the engine should
     * load that property empty rather than loop on "not marking as loaded" — which
     * is what hangs the Explorer shell for a restricted / app-scoped user (e.g. a
     * magic-link guest). Security is unaffected: the user still receives no data.
     *
     * This is a classifier consulted AFTER a failure, never a predictive pre-skip —
     * so a readable entity is always actually queried, and stale/late client
     * permission metadata can never cause a readable entity to be silently skipped.
     */
    protected ContextUserCanReadConfigEntity(entityName: string | undefined, contextUser: UserInfo | undefined): boolean {
        if (!entityName) {
            return true;
        }
        // Engines on the client commonly load with a null contextUser (the server
        // resolves the user from the token), so fall back to the provider's
        // CurrentUser — otherwise the gate can't see a restricted role and would let
        // the query through to a server-side permission denial.
        const user = contextUser ?? this.ProviderToUse?.CurrentUser;
        if (!user) {
            return true;
        }
        const entityInfo = this.ProviderToUse?.EntityByName?.(entityName);
        if (!entityInfo) {
            return true; // unknown entity — let the normal not-found handling apply
        }
        return entityInfo.GetUserPermisions(user).CanRead;
    }

    /**
     * Records a config as successfully loaded with an EMPTY result set. Used when a
     * load failed permanently because the context user lacks Read on the entity:
     * the engine exposes an empty array (not a hang) and is marked loaded so shell
     * boot can complete for a restricted role.
     */
    protected MarkConfigEmptyLoaded(config: BaseEnginePropertyConfig): void {
        this.clearExpirationTimer(config.PropertyName);
        if (config.AddToObject !== false) {
            (this as any)[config.PropertyName] = [];
        }
        this._dataMap.set(config.PropertyName, { entityName: config.EntityName, data: [], loadedSuccessfully: true, readDenied: true });
        this.NotifyDataChange(config, []);
    }

    /**
     * Returns true when a failed dataset load was caused by the current user lacking Read
     * permission on one of the dataset's constituent entities — either per local metadata
     * (`config.Entities` / `config.EntityName`) or per the server's dataset status message
     * (`does not have read permissions on ...`).
     */
    protected IsDatasetReadDenied(
        config: BaseEnginePropertyConfig,
        result: DatasetResultType,
        contextUser: UserInfo | undefined
    ): boolean {
        for (const entityName of this.configEntityNames(config)) {
            if (!this.ContextUserCanReadConfigEntity(entityName, contextUser)) {
                return true;
            }
        }
        return typeof result.Status === 'string' && /does not have read permissions? on/i.test(result.Status);
    }

    /**
     * Records a dataset config as successfully loaded in an empty state after a permanent
     * permission denial, so `BaseEngine.Load` marks the engine loaded and does not loop on
     * `EnsureLoaded()` / `Config()`.
     */
    protected MarkDatasetConfigEmptyLoaded(config: BaseEnginePropertyConfig): void {
        this.clearExpirationTimer(config.PropertyName);
        this.initializeSkippedConfigProperty(config);
        this._dataMap.set(config.PropertyName, {
            datasetName: config.DatasetName,
            data: [],
            loadedSuccessfully: true,
            readDenied: true,
        });
        this.NotifyDataChange(config, []);
    }

    /**
     * Handles the process of loading multiple entity configs in a single network call via RunViews()
     * @param configs
     * @param contextUser
     * @param bypassCache - When true, bypasses server-side cache to get fresh data from the database
     */
    protected async LoadMultipleEntityConfigs(configs: BaseEnginePropertyConfig[], contextUser: UserInfo, bypassCache: boolean = false): Promise<void> {
        if (configs && configs.length > 0) {
            // Same protocol as LoadSingleEntityConfig, per property: claim a refresh generation and
            // mark a full refresh in flight BEFORE the awaited RunViews. Without it a `row_delta`
            // that arrives mid-flight is applied to the held array and then overwritten by this
            // (pre-delta) snapshot when the batch lands; with it the delta path defers to a
            // coalesced reload instead, saves and deletes are journaled and applied to our rows, and
            // a newer per-property refresh supersedes our slot.
            const generations = configs.map(c => this.beginConfigRefresh(c.PropertyName));
            const readsStartedAt = configs.map(c => this.beginConfigRead(c.PropertyName));
            let results: RunViewResult[] | undefined;
            let changesDuringRead: Array<Map<string, BaseEntity | null>>;
            try {
                const p = this.RunViewProviderToUse;
                const rv = new RunView(p);
                const viewConfigs = configs.map(c => this.BuildRunViewParamsForConfig(c, bypassCache));
                results = await ServerOperationScopeManager.Instance.RunWithUnboundedRead(
                    () => rv.RunViews(viewConfigs, contextUser)
                );
            } finally {
                changesDuringRead = configs.map((c, i) =>
                    this.endDatabaseRead(c, readsStartedAt[i], generations[i], results?.[i]?.Success === true));
            }

            const entityNames: string[] = [];
            for (let i = 0; i < configs.length; i++) {
                const cfg = configs[i];
                const res = results[i];
                const succeeded = res?.Success === true;
                if (this._removedDynamicConfigs.has(cfg.PropertyName)) {
                    continue;
                }
                const readDeniedFailure = !succeeded && !this.ContextUserCanReadConfigEntity(cfg.EntityName, contextUser);
                const committedState = succeeded || readDeniedFailure;
                if (!this.mayCommitConfigRefresh(cfg.PropertyName, generations[i], committedState)) {
                    continue; // a newer refresh of this property owns it
                }
                if (committedState) {
                    this.markConfigRefreshCommitted(cfg.PropertyName, generations[i]);
                    const failedGen = this._configFailedGeneration.get(cfg.PropertyName) ?? 0;
                    const preserveFailureState = succeeded && failedGen > generations[i];
                    if (!preserveFailureState) {
                        this._configFailedGeneration.delete(cfg.PropertyName);
                    }
                    const finalRes = succeeded ? this.applyChangesDuringRead(res, changesDuringRead[i]) : res;
                    this.HandleSingleViewResult(cfg, finalRes, contextUser, false, preserveFailureState);
                } else {
                    if (this.ContextUserCanReadConfigEntity(cfg.EntityName, contextUser)) {
                        this._configFailedGeneration.set(
                            cfg.PropertyName,
                            Math.max(this._configFailedGeneration.get(cfg.PropertyName) ?? 0, generations[i])
                        );
                    }
                    this.HandleSingleViewResult(cfg, res, contextUser);
                }
                this.emitPropertyChange(cfg.PropertyName);
                if (cfg.EntityName) {
                    entityNames.push(cfg.EntityName);
                }
            }

            // Record which entities this engine loaded (for redundancy warnings)
            // Pass 'this' so the registry can use instance identity to prevent false positives
            // when a subclass and base class share the same singleton
            if (entityNames.length > 0) {
                BaseEngineRegistry.Instance.RecordEntityLoads(this, entityNames);
            }
        }
    }

    /**
     * Maps normalized entity names (`entityName.trim().toLowerCase()`) to dataset item properties
     * loaded via `DatasetResultHandling === 'single_property'`, allowing in-place auto-refresh of
     * dataset-backed engines (such as `TemplateEngineBase`) on entity save/delete events.
     */
    private _datasetItemMappings: Map<string, Array<{ config: BaseEnginePropertyConfig; itemCode: string; entityName: string }>> = new Map();

    /** Tracks dataset item codes populated on this engine for each dataset property. */
    private _loadedDatasetItemCodes: Map<string, Set<string>> = new Map();

    /** Per-property FIFO serialization queue for dataset item mutations. */
    private _datasetMutationQueues: Map<string, Promise<void>> = new Map();

    /** Removes all dataset item mapping entries belonging to `propertyName`. */
    private clearDatasetItemMappingsForProperty(propertyName: string): void {
        for (const [key, list] of this._datasetItemMappings.entries()) {
            const filtered = list.filter(m => m.config.PropertyName !== propertyName);
            if (filtered.length === 0) {
                this._datasetItemMappings.delete(key);
            } else if (filtered.length !== list.length) {
                this._datasetItemMappings.set(key, filtered);
            }
        }
    }

    /** Enqueues an async dataset mutation task so updates to one property run sequentially. */
    private enqueueDatasetPropertyMutation(propertyName: string, task: () => Promise<void>): Promise<void> {
        const prev = this._datasetMutationQueues.get(propertyName) ?? Promise.resolve();
        const next = prev.then(task, task);
        const settled = next.then(
            () => undefined,
            () => undefined
        );
        this._datasetMutationQueues.set(propertyName, settled);
        return next;
    }

    /** Reloads unique dataset configs affected by an event whose saved row is incomplete. */
    private async reloadDatasetConfigsForEvent(
        mappings: Array<{ config: BaseEnginePropertyConfig; itemCode: string; entityName: string }>
    ): Promise<void> {
        const seen = new Set<string>();
        const reloadedProperties: string[] = [];
        for (const mapping of mappings) {
            const propName = mapping.config.PropertyName;
            if (seen.has(propName) || this._removedDynamicConfigs.has(propName) || this.isConfigReadConstrained(propName)) {
                continue;
            }
            seen.add(propName);
            await this.LoadSingleDatasetConfig(mapping.config, this._contextUser, true);
            if (!this._removedDynamicConfigs.has(propName)) {
                reloadedProperties.push(propName);
            }
        }
        if (reloadedProperties.length > 0 && !this._isPermissionConstrained) {
            await this.RebuildDerivedState(this._contextUser);
            for (const propName of reloadedProperties) {
                if (!this._removedDynamicConfigs.has(propName)) {
                    this.emitPropertyChange(propName);
                }
            }
        }
    }

    /**
     * Applies an immediate in-place mutation to dataset item arrays when a constituent entity is saved or deleted,
     * then invokes {@link AdditionalLoading} so derived associations (e.g. Template Content / Params) stay current.
     */
    protected async applyDatasetItemMutations(
        mappings: Array<{ config: BaseEnginePropertyConfig; itemCode: string; entityName: string }>,
        event: BaseEntityEvent,
    ): Promise<void> {
        const entity = event.baseEntity;
        const saveSnapshot =
            event.type === 'save' && typeof entity?.GetAll === 'function'
                ? entity.GetAll()
                : null;
        const deleteOldValues = event.type === 'delete'
            ? (event.payload as { OldValues?: Record<string, unknown> } | undefined)?.OldValues
            : undefined;

        const byProperty = new Map<string, Array<{ config: BaseEnginePropertyConfig; itemCode: string; entityName: string }>>();
        for (const mapping of mappings) {
            const list = byProperty.get(mapping.config.PropertyName) ?? [];
            list.push(mapping);
            byProperty.set(mapping.config.PropertyName, list);
        }

        const tasks: Array<Promise<void>> = [];
        for (const [propName, propMappings] of byProperty.entries()) {
            tasks.push(this.enqueueDatasetPropertyMutation(propName, async () => {
                if (this._removedDynamicConfigs.has(propName) || this.isConfigReadConstrained(propName)) {
                    return;
                }
                let mutated = false;
                for (const mapping of propMappings) {
                    const initialContainer = (this as Record<string, unknown>)[propName] as Record<string, BaseEntity[]> | undefined;
                    const initialData = initialContainer?.[mapping.itemCode];
                    if (!Array.isArray(initialData)) {
                        continue;
                    }

                    if (event.type === 'save') {
                        const provider = this.ProviderToUse;
                        if (!provider) continue;
                        const existsByRef = this.indexOfEntityByRefFast(initialData, entity) >= 0;
                        if (existsByRef) {
                            if (event.saveSubType === 'create') {
                                primaryKeyIndexDropped(initialData);
                            }
                        } else {
                            const cached = await this.instantiateEntityForHydration(provider, mapping.entityName, this._contextUser);
                            if (!cached) continue;
                            await cached.LoadFromData(saveSnapshot ?? entity.GetAll());

                            if (this._removedDynamicConfigs.has(propName) || this.isConfigReadConstrained(propName)) {
                                return;
                            }
                            const liveContainer = (this as Record<string, unknown>)[propName] as Record<string, BaseEntity[]> | undefined;
                            const liveData = liveContainer?.[mapping.itemCode];
                            if (!Array.isArray(liveData)) {
                                continue;
                            }
                            const index = this.findEntityIndexByPrimaryKeys(liveData, cached);
                            if (index >= 0) {
                                const prev = liveData[index];
                                liveData[index] = cached;
                                primaryKeyIndexReplaced(liveData, index, cached, prev);
                            } else {
                                liveData.push(cached);
                                primaryKeyIndexAppended(liveData, cached);
                            }
                        }
                        mutated = true;
                    } else if (event.type === 'delete') {
                        const liveContainer = (this as Record<string, unknown>)[propName] as Record<string, BaseEntity[]> | undefined;
                        const liveData = liveContainer?.[mapping.itemCode];
                        if (!Array.isArray(liveData)) {
                            continue;
                        }
                        const index = this.indexOfEntityByRefOrKey(liveData, entity, deleteOldValues);
                        if (index >= 0) {
                            const removed = liveData[index];
                            liveData.splice(index, 1);
                            primaryKeyIndexRemoved(liveData, index, removed);
                            mutated = true;
                        }
                    }
                }

                if (mutated && !this._removedDynamicConfigs.has(propName) && !this.isConfigReadConstrained(propName)) {
                    await this.RebuildDerivedState(this._contextUser);
                    this.emitPropertyChange(propName);
                }
            }));
        }
        await Promise.all(tasks);
    }

    /**
     * Handles the process of loading a single config of type 'dataset'.
     * @param config
     * @param contextUser
     * @param forceDirect - When true, fetches fresh data from the provider and refreshes the dataset cache.
     */
    protected async LoadSingleDatasetConfig(config: BaseEnginePropertyConfig, contextUser: UserInfo, forceDirect: boolean = false): Promise<void> {
        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
            return;
        }
        const generation = this.beginConfigRefresh(config.PropertyName);
        const p = this.ProviderToUse;
        let result: DatasetResultType;
        if (forceDirect) {
            result = await p.GetDatasetByName(config.DatasetName, config.DatasetItemFilters, contextUser, undefined, true);
            if (result?.Success) {
                await p.CacheDataset(config.DatasetName, config.DatasetItemFilters, result);
            }
        } else {
            result = await p.GetAndCacheDatasetByName(config.DatasetName, config.DatasetItemFilters, contextUser);
        }

        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
            return;
        }

        if (!result) {
            if (!this.mayCommitConfigRefresh(config.PropertyName, generation, false)) {
                this._lastLoadSingleOutcome.set(config.PropertyName, 'failed');
                return;
            }
            const errorMsg = `GetAndCacheDatasetByName("${config.DatasetName}") returned undefined/null — provider: ${p?.constructor?.name}`;
            LogError(`LoadSingleDatasetConfig: ${errorMsg}`);
            this._dataMap.set(config.PropertyName, {
                datasetName: config.DatasetName,
                data: [],
                loadedSuccessfully: false,
                errorMessage: errorMsg
            });
            this._lastLoadSingleOutcome.set(config.PropertyName, 'failed');
            return;
        }

        if (!result.Success) {
            const readDenied = this.IsDatasetReadDenied(config, result, contextUser);
            if (!this.mayCommitConfigRefresh(config.PropertyName, generation, readDenied)) {
                this._lastLoadSingleOutcome.set(config.PropertyName, readDenied ? 'superseded' : 'failed');
                return;
            }
            if (readDenied) {
                this.markConfigRefreshCommitted(config.PropertyName, generation);
                this.MarkDatasetConfigEmptyLoaded(config);
                this._lastLoadSingleOutcome.set(config.PropertyName, 'committed');
                LogWarning(
                    `BaseEngine: Dataset ${config.DatasetName} not readable by current role — loaded empty (restricted-role degradation).`,
                    'Cache'
                );
                return;
            }
            const errorMsg = result.Status || `Dataset "${config.DatasetName}" load returned Success=false`;
            LogError(`BaseEngine: Failed to load dataset ${config.DatasetName} into ${config.PropertyName}: ${errorMsg}`);
            this._dataMap.set(config.PropertyName, {
                datasetName: config.DatasetName,
                data: [],
                loadedSuccessfully: false,
                errorMessage: errorMsg
            });
            this._lastLoadSingleOutcome.set(config.PropertyName, 'failed');
            return;
        }

        if (!this.mayCommitConfigRefresh(config.PropertyName, generation, true)) {
            this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
            return;
        }

        if (config.AddToObject !== false) {
            if (config.DatasetResultHandling === 'single_property') {
                const singleObject: Record<string, BaseEntity[]> = {};
                const newMappings: Array<{ normName: string; entry: { config: BaseEnginePropertyConfig; itemCode: string; entityName: string } }> = [];
                const seenMappingKeys = new Set<string>();
                const loadedCodes = new Set<string>();

                await Promise.all(result.Results.map(async (item) => {
                    const entities = await Promise.all(item.Results.map(async (entityData) => {
                        const entity: BaseEntity = await this.instantiateEntityForHydration(p, item.EntityName, contextUser);
                        await entity.LoadFromData(entityData);
                        return entity;
                    }));
                    singleObject[item.Code] = entities;
                    if (item.Code) {
                        loadedCodes.add(item.Code);
                    }

                    if (item.EntityName && item.Code) {
                        const normName = item.EntityName.trim().toLowerCase();
                        const dedupeKey = `${normName}|${config.PropertyName}|${item.Code}`;
                        if (!seenMappingKeys.has(dedupeKey)) {
                            seenMappingKeys.add(dedupeKey);
                            newMappings.push({ normName, entry: { config, itemCode: item.Code, entityName: item.EntityName } });
                        }
                    }
                }));

                if (
                    this._removedDynamicConfigs.has(config.PropertyName) ||
                    !this.mayCommitConfigRefresh(config.PropertyName, generation, true)
                ) {
                    this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
                    return;
                }

                // Atomically swap mappings and property container once hydration completes.
                this.markConfigRefreshCommitted(config.PropertyName, generation);
                this.clearDatasetItemMappingsForProperty(config.PropertyName);
                for (const { normName, entry } of newMappings) {
                    const existing = this._datasetItemMappings.get(normName) ?? [];
                    existing.push(entry);
                    this._datasetItemMappings.set(normName, existing);
                }
                this._loadedDatasetItemCodes.set(config.PropertyName, loadedCodes);
                (this as Record<string, unknown>)[config.PropertyName] = singleObject;
            } else {
                if (
                    this._removedDynamicConfigs.has(config.PropertyName) ||
                    !this.mayCommitConfigRefresh(config.PropertyName, generation, true)
                ) {
                    this._lastLoadSingleOutcome.set(config.PropertyName, 'superseded');
                    return;
                }
                this.markConfigRefreshCommitted(config.PropertyName, generation);
                const loadedCodes = new Set<string>();
                for (const item of result.Results) {
                    if (item.Code) {
                        loadedCodes.add(item.Code);
                    }
                    (this as Record<string, unknown>)[`${config.PropertyName}_${item.Code}`] = item.Results;
                }
                this._loadedDatasetItemCodes.set(config.PropertyName, loadedCodes);
            }
        } else {
            this.markConfigRefreshCommitted(config.PropertyName, generation);
        }

        this._dataMap.set(config.PropertyName, { datasetName: config.DatasetName, data: result.Results, loadedSuccessfully: true });
        this._lastLoadSingleOutcome.set(config.PropertyName, 'committed');

        if (config.Expiration && !this.isConfigReadConstrained(config.PropertyName)) {
            this.setExpirationTimer(config.PropertyName, config.Expiration);
        }
    }

    /**
     * Registers a cross-server cache change callback for a single entity config, replacing
     * any previous registration for the same property.
     */
    protected registerCacheChangeCallbackForConfig(config: BaseEnginePropertyConfig): void {
        if (config.Type !== 'entity') {
            return;
        }
        this.unregisterCacheChangeCallback(config.PropertyName);
        if (!LocalCacheManager.Instance.IsInitialized) {
            const pending = this._deferredCacheCallbackConfigs
                ? this._deferredCacheCallbackConfigs.filter(c => c.PropertyName !== config.PropertyName)
                : [];
            pending.push(config);
            this.deferCacheChangeRegistration(pending);
            return;
        }
        const fingerprint = this.configFingerprint(config);
        const unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
            fingerprint,
            (event: CacheChangedEvent) => {
                void this.OnExternalCacheChange(config, event).catch(e => LogError(e));
            }
        );
        this._cacheChangeUnsubscribers.set(config.PropertyName, [unsubscribe]);
    }

    /**
     * Unsubscribes any active or deferred cache change callback for `propertyName`.
     */
    protected unregisterCacheChangeCallback(propertyName: string): void {
        const unsubs = this._cacheChangeUnsubscribers.get(propertyName);
        if (unsubs) {
            for (const unsub of unsubs) {
                unsub();
            }
            this._cacheChangeUnsubscribers.delete(propertyName);
        }
        if (this._deferredCacheCallbackConfigs) {
            this._deferredCacheCallbackConfigs = this._deferredCacheCallbackConfigs.filter(
                c => c.PropertyName !== propertyName
            );
        }
    }

    /**
     * Registers cross-server cache change callbacks for entity configs (static plus active dynamic).
     */
    protected RegisterCacheChangeCallbacks(entityConfigs: BaseEnginePropertyConfig[]): void {
        for (const unsubs of this._cacheChangeUnsubscribers.values()) {
            for (const unsub of unsubs) {
                unsub();
            }
        }
        this._cacheChangeUnsubscribers.clear();

        const staticPropNames = new Set(entityConfigs.map(c => c.PropertyName));
        const allEntityConfigs: BaseEnginePropertyConfig[] = [...entityConfigs];
        for (const dynConfig of this._dynamicConfigs.values()) {
            if (dynConfig.Type === 'entity' && !staticPropNames.has(dynConfig.PropertyName)) {
                allEntityConfigs.push(dynConfig);
            }
        }

        if (!LocalCacheManager.Instance.IsInitialized) {
            this.deferCacheChangeRegistration(allEntityConfigs);
            return;
        }

        for (const config of allEntityConfigs) {
            const fingerprint = this.configFingerprint(config);
            const unsubscribe = LocalCacheManager.Instance.RegisterChangeCallback(
                fingerprint,
                (event: CacheChangedEvent) => {
                    void this.OnExternalCacheChange(config, event).catch(e => LogError(e));
                }
            );
            const list = this._cacheChangeUnsubscribers.get(config.PropertyName) ?? [];
            list.push(unsubscribe);
            this._cacheChangeUnsubscribers.set(config.PropertyName, list);
        }
    }

    /** Configs waiting for the cache manager to initialize before their callbacks can register. */
    private _deferredCacheCallbackConfigs: BaseEnginePropertyConfig[] | null = null;

    /**
     * An engine that loads before `LocalCacheManager` is initialized (a custom host, a script that
     * touches an engine before `StartupManager` runs) would otherwise never hear another server's
     * cache changes: nothing registers its callbacks later except a forced reload. Registration is
     * deferred to initialization instead; only the latest config list is kept.
     */
    private deferCacheChangeRegistration(entityConfigs: BaseEnginePropertyConfig[]): void {
        const alreadyWaiting = this._deferredCacheCallbackConfigs !== null;
        this._deferredCacheCallbackConfigs = entityConfigs;
        if (alreadyWaiting) {
            return;
        }
        LocalCacheManager.Instance.WhenInitialized(() => {
            const configs = this._deferredCacheCallbackConfigs;
            this._deferredCacheCallbackConfigs = null;
            if (configs) {
                this.RegisterCacheChangeCallbacks(configs);
            }
        });
    }

    /**
     * Called when another server instance updates cached data that this engine
     * is tracking. Default behavior: reload the affected config from the database.
     *
     * Engines can override this for custom behavior (e.g., incremental update
     * using the event's {@link CacheChangedEvent.Data} payload).
     *
     * @param config - The engine property config whose data changed
     * @param event - The cache change event from the other server
     */
    /**
     * Runs `reloadAfterExternalChange` without allowing rejections to escape fire-and-forget
     * cache callbacks, scheduling a bounded retry when the reload throws or marks the config failed.
     */
    private async safeReloadAfterExternalChange(config: BaseEnginePropertyConfig): Promise<void> {
        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            return;
        }
        let threw = false;
        try {
            await this.reloadAfterExternalChange(config);
        } catch (e: unknown) {
            LogError(e);
            threw = true;
        }
        if (
            !this._removedDynamicConfigs.has(config.PropertyName) &&
            (threw || (this._dataMap.has(config.PropertyName) && !this.configLoadedSuccessfully(config.PropertyName)))
        ) {
            this.scheduleEventRefreshRetry(config, 1);
        }
    }

    protected async OnExternalCacheChange(
        config: BaseEnginePropertyConfig,
        event: CacheChangedEvent
    ): Promise<void> {
        if (
            this._isPermissionConstrained ||
            this._dataMap.get(config.PropertyName)?.readDenied ||
            this._removedDynamicConfigs.has(config.PropertyName)
        ) {
            return;
        }
        if (event.Data && event.Action === 'set') {
            try {
                const parsed = JSON.parse(event.Data);
                if (parsed?.results && Array.isArray(parsed.results)) {
                    if (this.payloadMatchesHeldRows(config, parsed.results)) {
                        LogStatusEx({ message: `BaseEngine.OnExternalCacheChange: '${config.PropertyName}' already holds the payload's rows — skipped`, verboseOnly: true });
                        return;
                    }
                    if (this.payloadSchemaDiffers(config, parsed.schemaHash)) {
                        LogStatusEx({ message: `BaseEngine.OnExternalCacheChange: payload for '${config.PropertyName}' was written under a different schema — reloading instead`, verboseOnly: true });
                        await this.safeReloadAfterExternalChange(config);
                        return;
                    }
                    const generation = this.beginConfigRefresh(config.PropertyName);
                    const readStartedAt = this.beginConfigRead(config.PropertyName);
                    let changesDuringRead: Map<string, BaseEntity | null>;
                    let rows: Array<BaseEntity> | Array<Record<string, unknown>> | null = null;
                    try {
                        await yieldToEventLoop();
                        if (this._removedDynamicConfigs.has(config.PropertyName)) {
                            return;
                        }
                        if (
                            !this.isLatestConfigRefresh(config.PropertyName, generation) &&
                            ((this._readJournals.get(config.PropertyName)?.ActiveReads ?? 0) > 1 ||
                                !this.mayCommitConfigRefresh(config.PropertyName, generation, true))
                        ) {
                            return;
                        }
                        rows = await this.materializeCacheEventRows(config, parsed.results);
                    } finally {
                        changesDuringRead = this.endConfigRead(config.PropertyName, readStartedAt);
                    }
                    if (
                        this._removedDynamicConfigs.has(config.PropertyName) ||
                        !this.mayCommitConfigRefresh(config.PropertyName, generation, true)
                    ) {
                        return;
                    }
                    if (rows) {
                        this.markConfigRefreshCommitted(config.PropertyName, generation);
                        const failedGen = this._configFailedGeneration.get(config.PropertyName) ?? 0;
                        const preserveFailureState = failedGen > generation;
                        if (!preserveFailureState) {
                            this._configFailedGeneration.delete(config.PropertyName);
                        }
                        const committed = this.applyChangesDuringRead(
                            {
                                Success: true,
                                Results: rows,
                                RowCount: rows.length,
                                TotalRowCount: parsed.totalRowCount ?? rows.length,
                                ExecutionTime: 0,
                                ErrorMessage: '',
                                UserViewRunID: '',
                            },
                            changesDuringRead
                        );
                        this.HandleSingleViewResult(config, committed, this._contextUser, /*suppressEmit*/ true, preserveFailureState);
                        await this.RebuildDerivedState(this._contextUser);
                        this.NotifyDataChange(config, committed.Results);
                        this.emitPropertyChange(config.PropertyName);
                        return;
                    }
                }
            } catch (e) {
                LogWarning(`BaseEngine.OnExternalCacheChange: payload for '${config.PropertyName}' could not be applied (${e instanceof Error ? e.message : String(e)}) — falling back to full reload`, 'Cache');
            }
        } else if (event.Data && event.Action === 'row_delta') {
            const outcome = await this.applyExternalRowDelta(config, event.Data);
            if (outcome === 'applied' || outcome === 'superseded') {
                return;
            }
        }
        await this.safeReloadAfterExternalChange(config);
    }

    /** Marks a full read of the property as started. Returns the token {@link endConfigRead} needs. */
    private beginConfigRead(propertyName: string): number {
        const journal = this._readJournals.get(propertyName) ?? { ActiveReads: 0, LastSequence: 0, Changes: new Map() };
        journal.ActiveReads++;
        this._readJournals.set(propertyName, journal);
        return journal.LastSequence;
    }

    /**
     * Marks a full read as ended and returns the row changes received since it started, by canonical
     * primary key. The caller commits before its next await, so no change falls in between.
     */
    private endConfigRead(propertyName: string, startedAt: number): Map<string, BaseEntity | null> {
        const changes = new Map<string, BaseEntity | null>();
        const journal = this._readJournals.get(propertyName);
        if (!journal) {
            return changes;
        }
        for (const [key, change] of journal.Changes) {
            if (change.Sequence > startedAt) {
                changes.set(key, change.Row);
            }
        }
        journal.ActiveReads--;
        if (journal.ActiveReads <= 0) {
            this._readJournals.delete(propertyName);
        }
        return changes;
    }

    /**
     * {@link endConfigRead} for a read of the database. A read that failed while rows were changing
     * gets the bounded retry, unless a newer read has already committed.
     */
    private endDatabaseRead(config: BaseEnginePropertyConfig, startedAt: number, generation: number, succeeded: boolean): Map<string, BaseEntity | null> {
        const changes = this.endConfigRead(config.PropertyName, startedAt);
        if (!succeeded && changes.size > 0 && (this._configCommittedGeneration.get(config.PropertyName) ?? 0) < generation) {
            this.scheduleEventRefreshRetry(config, 1);
        }
        return changes;
    }

    private isConfigReadInFlight(propertyName: string): boolean {
        return this._readJournals.has(propertyName);
    }

    /**
     * Journals a row change for the reads of `config` in flight; does nothing when there are none.
     * A change that cannot be journaled (no key, or no copy of the row) asks for a reload that
     * follows the current read.
     *
     * @param row - The engine's copy of the saved row, or null when the row must not be held.
     */
    private journalRowChange(config: BaseEnginePropertyConfig, key: string | null, row: BaseEntity | null): void {
        const journal = this._readJournals.get(config.PropertyName);
        if (!journal) {
            return;
        }
        if (key === null) {
            void this.reloadAfterExternalChange(config, /*bypassCache*/ true).catch(e => LogError(e));
            return;
        }
        const journaled = journal.Changes.get(key)?.Row;
        if (row && journaled && this.isExistingRowStrictlyNewer(journaled, row)) {
            return;
        }
        journal.LastSequence++;
        journal.Changes.set(key, { Sequence: journal.LastSequence, Row: row });
    }

    /** Canonical primary key text for the read journal, or null when a key column has no value. */
    private journalKey(entityInfo: EntityInfo | undefined, readField: (fieldName: string) => unknown): string | null {
        const pks: PrimaryKeyColumn[] = entityInfo?.PrimaryKeys ?? [];
        const parts: string[] = [];
        for (const pk of pks) {
            const value = readField(pk.Name);
            if (value === null || value === undefined) {
                return null;
            }
            parts.push(CanonicalPrimaryKeyValue(String(value), pk.IsUniqueIdentifier));
        }
        return parts.length > 0 ? parts.join('\u001f') : null;
    }

    private journalKeyOfRow(row: BaseEntity): string | null {
        return this.journalKey(row.EntityInfo, fieldName => readEntityFieldValue(row, fieldName));
    }

    /**
     * The result of a read with the row changes received during it applied: a saved row replaces the
     * one that was read unless that one is newer, or is added; a removed row is taken out.
     */
    private applyChangesDuringRead(result: RunViewResult, changes: Map<string, BaseEntity | null>): RunViewResult {
        if (changes.size === 0) {
            return result;
        }
        const rows: BaseEntity[] = [...(result.Results ?? [])];
        const positions = new Map<string, number>();
        rows.forEach((row, position) => {
            const key = this.journalKeyOfRow(row);
            if (key !== null) {
                positions.set(key, position);
            }
        });
        const removed = new Set<number>();
        for (const [key, changedRow] of changes) {
            const position = positions.get(key);
            if (changedRow === null) {
                if (position !== undefined) {
                    removed.add(position);
                }
            } else if (position === undefined) {
                rows.push(changedRow);
            } else if (!this.isExistingRowStrictlyNewer(rows[position], changedRow)) {
                rows[position] = changedRow;
            }
        }
        const merged = rows.filter((_, position) => !removed.has(position));
        return { ...result, Results: merged, RowCount: merged.length, TotalRowCount: merged.length };
    }

    /**
     * Applies a compact `row_delta` pub/sub event in $O(\Delta)$ without re-materializing
     * untouched sibling rows. Falls back to `'reload'` whenever schema hash, ordering, or
     * row-count invariants indicate the engine cannot prove local delta equivalence.
     */
    private async applyExternalRowDelta(
        config: BaseEnginePropertyConfig,
        rawDeltaJson: string
    ): Promise<'applied' | 'superseded' | 'reload'> {
        let delta: CacheRowDeltaPayload;
        try {
            delta = JSON.parse(rawDeltaJson) as CacheRowDeltaPayload;
        } catch (e) {
            LogWarning(`BaseEngine.OnExternalCacheChange: row_delta payload for '${config.PropertyName}' could not be parsed (${e instanceof Error ? e.message : String(e)}) — falling back to reload`, 'Cache');
            return 'reload';
        }

        if (
            !delta ||
            !Array.isArray(delta.upsertedRows) ||
            !Array.isArray(delta.deletedPrimaryKeys) ||
            !Array.isArray(delta.primaryKeyFields) ||
            delta.primaryKeyFields.length === 0 ||
            typeof delta.rowCount !== 'number'
        ) {
            return 'reload';
        }

        if (this.payloadSchemaDiffers(config, delta.schemaHash)) {
            LogStatusEx({ message: `BaseEngine.OnExternalCacheChange: row_delta for '${config.PropertyName}' was written under a different schema — reloading instead`, verboseOnly: true });
            return 'reload';
        }

        // Ordered configs rely on database collation ordering; reload from the warm Redis slot (0 SQL).
        if (config.OrderBy && delta.upsertedRows.length > 0) {
            return 'reload';
        }

        let stepOutcome: 'applied' | 'superseded' | 'reload' = 'reload';
        const priorQueue = this._rowDeltaQueues.get(config.PropertyName) ?? Promise.resolve();
        const currentStep = priorQueue.then(async () => {
            try {
                stepOutcome = await this.applyExternalRowDeltaSerialized(config, delta);
            } catch (e) {
                LogWarning(`BaseEngine.OnExternalCacheChange: row_delta application for '${config.PropertyName}' failed (${e instanceof Error ? e.message : String(e)}) — falling back to reload`, 'Cache');
                stepOutcome = 'reload';
            }
        });
        const settled = currentStep.catch(() => undefined);
        this._rowDeltaQueues.set(config.PropertyName, settled);
        await currentStep;
        if (this._rowDeltaQueues.get(config.PropertyName) === settled) {
            this._rowDeltaQueues.delete(config.PropertyName);
        }
        return stepOutcome;
    }

    private async applyExternalRowDeltaSerialized(
        config: BaseEnginePropertyConfig,
        delta: CacheRowDeltaPayload
    ): Promise<'applied' | 'superseded' | 'reload'> {
        if (this.isConfigReadInFlight(config.PropertyName)) {
            return 'reload';
        }

        const heldRows = this.getHeldRowsForDelta(config);
        if (!heldRows) {
            return 'reload';
        }

        const entityInfo = config.EntityName ? this.ProviderToUse?.EntityByName?.(config.EntityName) : undefined;
        const pkFields = delta.primaryKeyFields;
        const isUuidPk = pkFields.map(fieldName =>
            Boolean(entityInfo?.FieldByName(fieldName)?.IsUniqueIdentifier)
        );
        const deltaSignature = pkFields
            .map((fieldName, idx) => `${isUuidPk[idx] ? 'u:' : 's:'}${fieldName}`)
            .join('\u001f');

        let heldDeltaIndex = this.getOrBuildHeldRowsDeltaIndex(heldRows, pkFields, isUuidPk, deltaSignature);
        if (!heldDeltaIndex) {
            return 'reload';
        }

        let keyPlan = this.planRowDeltaKeys(delta, heldRows, heldDeltaIndex.map, pkFields, isUuidPk);
        if (keyPlan === 'stale_index') {
            deltaHeldRowIndexes.delete(heldRows);
            heldDeltaIndex = this.getOrBuildHeldRowsDeltaIndex(heldRows, pkFields, isUuidPk, deltaSignature);
            if (!heldDeltaIndex) {
                return 'reload';
            }
            keyPlan = this.planRowDeltaKeys(delta, heldRows, heldDeltaIndex.map, pkFields, isUuidPk);
        }
        if (!keyPlan || keyPlan === 'stale_index') {
            return 'reload';
        }

        // Echo / duplicate delta suppression: when no rows are added or removed and every
        // upserted row's __mj_UpdatedAt matches the held row, skip materialization & emit churn.
        if (
            keyPlan.matchedDeleteKeys.size === 0 &&
            keyPlan.netNewInserts === 0 &&
            this.upsertsMatchHeldTimestamps(heldRows, heldDeltaIndex.map, delta.upsertedRows, keyPlan.upsertKeys, entityInfo)
        ) {
            LogStatusEx({ message: `BaseEngine.OnExternalCacheChange: '${config.PropertyName}' already holds row_delta versions — skipped`, verboseOnly: true });
            return 'applied';
        }

        const generationBefore = this._configRefreshGeneration.get(config.PropertyName) ?? 0;
        const mutationGenBefore = this._configMutationGeneration.get(config.PropertyName) ?? 0;
        const materializedUpserts =
            delta.upsertedRows.length > 0
                ? await this.materializeCacheEventRows(config, delta.upsertedRows)
                : [];
        if (this._removedDynamicConfigs.has(config.PropertyName)) {
            return 'superseded';
        }
        if (materializedUpserts === null) {
            return 'reload';
        }
        if (
            (this._configRefreshGeneration.get(config.PropertyName) ?? 0) !== generationBefore ||
            (this._configMutationGeneration.get(config.PropertyName) ?? 0) !== mutationGenBefore ||
            this.isConfigReadInFlight(config.PropertyName)
        ) {
            return 'reload';
        }

        const currentHeldRows = this.getHeldRowsForDelta(config);
        if (
            (this._configMutationGeneration.get(config.PropertyName) ?? 0) !== mutationGenBefore ||
            currentHeldRows !== heldRows ||
            heldDeltaIndex.length !== heldRows.length ||
            heldDeltaIndex.first !== heldRows[0] ||
            heldDeltaIndex.last !== heldRows[heldRows.length - 1]
        ) {
            return 'reload';
        }

        const nextRows = this.mergeMaterializedDeltaRows(
            heldRows,
            heldDeltaIndex,
            deltaSignature,
            keyPlan.matchedDeleteKeys,
            keyPlan.upsertKeys,
            materializedUpserts as Array<BaseEntity | Record<string, CacheRowValue>>
        );

        this.bumpConfigMutationGeneration(config.PropertyName);
        this.HandleSingleViewResult(
            config,
            {
                Success: true,
                Results: nextRows,
                RowCount: nextRows.length,
                TotalRowCount: delta.totalRowCount ?? nextRows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            this._contextUser,
            /*suppressEmit*/ true
        );
        await this.RebuildDerivedState(this._contextUser);
        this.NotifyDataChange(config, nextRows);
        this.emitPropertyChange(config.PropertyName);
        return 'applied';
    }

    private getOrBuildHeldRowsDeltaIndex(
        heldRows: ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>,
        pkFields: string[],
        isUuidPk: boolean[],
        signature: string
    ): DeltaRowKeyIndex | null {
        const cached = deltaHeldRowIndexes.get(heldRows);
        if (
            cached &&
            cached.signature === signature &&
            cached.length === heldRows.length &&
            cached.first === heldRows[0] &&
            cached.last === heldRows[heldRows.length - 1]
        ) {
            return cached;
        }
        const map = new Map<string, number>();
        const keys: string[] = new Array<string>(heldRows.length);
        for (let i = 0; i < heldRows.length; i++) {
            const key = this.canonicalHeldRowPkKey(heldRows[i], pkFields, isUuidPk);
            if (key === null || map.has(key)) {
                return null;
            }
            map.set(key, i);
            keys[i] = key;
        }
        const built: DeltaRowKeyIndex = {
            signature,
            length: heldRows.length,
            first: heldRows[0],
            last: heldRows[heldRows.length - 1],
            map,
            keys,
        };
        deltaHeldRowIndexes.set(heldRows, built);
        return built;
    }

    private planRowDeltaKeys(
        delta: CacheRowDeltaPayload,
        heldRows: ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>,
        heldIndexByKey: Map<string, number>,
        pkFields: string[],
        isUuidPk: boolean[]
    ): { matchedDeleteKeys: Set<string>; upsertKeys: string[]; netNewInserts: number } | 'stale_index' | null {
        const matchedDeleteKeys = new Set<string>();
        for (const delPk of delta.deletedPrimaryKeys) {
            const key = this.canonicalPlainRecordPkKey(delPk, pkFields, isUuidPk);
            if (key === null) {
                return null;
            }
            const pos = heldIndexByKey.get(key);
            if (pos !== undefined) {
                if (pos >= heldRows.length || this.canonicalHeldRowPkKey(heldRows[pos], pkFields, isUuidPk) !== key) {
                    return 'stale_index';
                }
                matchedDeleteKeys.add(key);
            }
        }

        const upsertKeys: string[] = [];
        const seenUpsertKeys = new Set<string>();
        let netNewInserts = 0;
        for (const upRow of delta.upsertedRows) {
            const key = this.canonicalPlainRecordPkKey(upRow, pkFields, isUuidPk);
            if (key === null || seenUpsertKeys.has(key)) {
                return null;
            }
            seenUpsertKeys.add(key);
            upsertKeys.push(key);
            const pos = heldIndexByKey.get(key);
            if (pos !== undefined) {
                if (pos >= heldRows.length || this.canonicalHeldRowPkKey(heldRows[pos], pkFields, isUuidPk) !== key) {
                    return 'stale_index';
                }
            }
            if (pos === undefined || matchedDeleteKeys.has(key)) {
                netNewInserts++;
            }
        }

        // Strict cardinality verification: detects uninitialized state, missed pub/sub messages,
        // or filtered-slot membership divergence and falls back to reading the warm cache slot.
        const expectedNextLength = heldRows.length - matchedDeleteKeys.size + netNewInserts;
        if (expectedNextLength !== delta.rowCount) {
            return null;
        }
        return { matchedDeleteKeys, upsertKeys, netNewInserts };
    }

    private mergeMaterializedDeltaRows(
        heldRows: ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>,
        heldDeltaIndex: DeltaRowKeyIndex,
        signature: string,
        matchedDeleteKeys: ReadonlySet<string>,
        upsertKeys: ReadonlyArray<string>,
        materializedUpserts: ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>
    ): Array<BaseEntity | Record<string, CacheRowValue>> {
        // Fast O(Δ) path when no rows are deleted (updates and/or net-new appends):
        // native `slice()` shallow-copies the backing array in C++ without reading any fields on
        // untouched rows, updates changed slots in place, appends net-new rows, and carries the
        // updated key index forward to `nextRows`.
        if (matchedDeleteKeys.size === 0) {
            const nextRows = heldRows.slice();
            deltaHeldRowIndexes.delete(heldRows);
            const nextMap = heldDeltaIndex.map;
            const nextKeys = heldDeltaIndex.keys;
            for (let i = 0; i < upsertKeys.length; i++) {
                const key = upsertKeys[i];
                const existingIdx = nextMap.get(key);
                if (existingIdx !== undefined) {
                    nextRows[existingIdx] = materializedUpserts[i];
                } else {
                    const appendedIdx = nextRows.length;
                    nextRows.push(materializedUpserts[i]);
                    nextKeys.push(key);
                    nextMap.set(key, appendedIdx);
                }
            }
            deltaHeldRowIndexes.set(nextRows, {
                signature,
                length: nextRows.length,
                first: nextRows[0],
                last: nextRows[nextRows.length - 1],
                map: nextMap,
                keys: nextKeys,
            });
            return nextRows;
        }

        // Delete + optional upsert path: update surviving upserts via O(1) index lookup,
        // compact out deleted indices using `heldDeltaIndex.keys` without re-extracting PKs
        // from untouched rows, and carry the compacted index forward to `nextRows`.
        deltaHeldRowIndexes.delete(heldRows);
        const workingRows = heldRows.slice();
        const workingKeys = heldDeltaIndex.keys;
        const nextMap = heldDeltaIndex.map;

        const netNewRows: Array<BaseEntity | Record<string, CacheRowValue>> = [];
        const netNewKeys: string[] = [];
        for (let i = 0; i < upsertKeys.length; i++) {
            const key = upsertKeys[i];
            const existingIdx = nextMap.get(key);
            if (existingIdx !== undefined && !matchedDeleteKeys.has(key)) {
                workingRows[existingIdx] = materializedUpserts[i];
            } else {
                netNewRows.push(materializedUpserts[i]);
                netNewKeys.push(key);
            }
        }

        const deletedIndices: number[] = [];
        for (const delKey of matchedDeleteKeys) {
            const idx = nextMap.get(delKey);
            if (idx !== undefined) {
                deletedIndices.push(idx);
                nextMap.delete(delKey);
            }
        }
        deletedIndices.sort((a, b) => a - b);

        const nextLen = workingRows.length - deletedIndices.length + netNewRows.length;
        const nextRows = new Array<BaseEntity | Record<string, CacheRowValue>>(nextLen);
        const nextKeys = new Array<string>(nextLen);
        let writePos = 0;
        let delCursor = 0;
        const minChangedPos = deletedIndices[0] ?? workingRows.length;

        for (let readPos = 0; readPos < workingRows.length; readPos++) {
            if (delCursor < deletedIndices.length && readPos === deletedIndices[delCursor]) {
                delCursor++;
                continue;
            }
            nextRows[writePos] = workingRows[readPos];
            const rowKey = workingKeys[readPos];
            nextKeys[writePos] = rowKey;
            if (writePos >= minChangedPos) {
                nextMap.set(rowKey, writePos);
            }
            writePos++;
        }

        for (let i = 0; i < netNewRows.length; i++) {
            nextRows[writePos] = netNewRows[i];
            nextKeys[writePos] = netNewKeys[i];
            nextMap.set(netNewKeys[i], writePos);
            writePos++;
        }

        deltaHeldRowIndexes.set(nextRows, {
            signature,
            length: nextRows.length,
            first: nextRows[0],
            last: nextRows[nextRows.length - 1],
            map: nextMap,
            keys: nextKeys,
        });
        return nextRows;
    }

    private getHeldRowsForDelta(
        config: BaseEnginePropertyConfig
    ): Array<BaseEntity | Record<string, CacheRowValue>> | null {
        if (this._isPermissionConstrained) {
            return null;
        }
        const entry = this._dataMap.get(config.PropertyName);
        if (entry && (entry.loadedSuccessfully === false || entry.readDenied || entry.permissionDenied)) {
            return null;
        }
        if (entry?.loadedSuccessfully && Array.isArray(entry.data)) {
            return entry.data as Array<BaseEntity | Record<string, CacheRowValue>>;
        }
        const propVal = Reflect.get(this, config.PropertyName) as CacheRowValue;
        if (Array.isArray(propVal) && (propVal.length > 0 || Boolean(entry))) {
            return propVal as Array<BaseEntity | Record<string, CacheRowValue>>;
        }
        return null;
    }

    private readHeldRowField(row: BaseEntity | Record<string, CacheRowValue>, fieldName: string): CacheRowValue {
        if (row instanceof BaseEntity) {
            return row.Get(fieldName) as CacheRowValue;
        }
        if (fieldName in row) {
            return row[fieldName];
        }
        const nestedData = row['data'];
        if (typeof nestedData === 'object' && nestedData !== null && fieldName in nestedData) {
            return (nestedData as Record<string, CacheRowValue>)[fieldName];
        }
        return undefined;
    }

    private canonicalHeldRowPkKey(
        row: BaseEntity | Record<string, CacheRowValue>,
        pkFields: string[],
        isUuidPk: boolean[]
    ): string | null {
        const parts: string[] = [];
        for (let i = 0; i < pkFields.length; i++) {
            const val = this.readHeldRowField(row, pkFields[i]);
            if (val === null || val === undefined) {
                return null;
            }
            const str = String(val);
            parts.push(CanonicalPrimaryKeyValue(str, isUuidPk[i]));
        }
        return parts.join('\u001f');
    }

    private canonicalPlainRecordPkKey(
        record: Record<string, CacheRowValue | CachePrimaryKeyValue>,
        pkFields: string[],
        isUuidPk: boolean[]
    ): string | null {
        const parts: string[] = [];
        for (let i = 0; i < pkFields.length; i++) {
            const val = record[pkFields[i]];
            if (val === null || val === undefined) {
                return null;
            }
            const str = String(val);
            parts.push(CanonicalPrimaryKeyValue(str, isUuidPk[i]));
        }
        return parts.join('\u001f');
    }

    private upsertsMatchHeldTimestamps(
        heldRows: ReadonlyArray<BaseEntity | Record<string, CacheRowValue>>,
        heldIndexByKey: Map<string, number>,
        upsertedRows: ReadonlyArray<Record<string, CacheRowValue>>,
        upsertKeys: ReadonlyArray<string>,
        entityInfo: EntityInfo | undefined
    ): boolean {
        if (!entityInfo || !entityInfo.Fields.some(f => f.IsUpdatedAtField)) {
            return false;
        }
        for (let i = 0; i < upsertedRows.length; i++) {
            const heldIdx = heldIndexByKey.get(upsertKeys[i]);
            if (heldIdx === undefined) {
                return false;
            }
            const heldRaw = this.readHeldRowField(heldRows[heldIdx], EntityInfo.UpdatedAtFieldName);
            const incomingRaw = upsertedRows[i][EntityInfo.UpdatedAtFieldName];
            if (heldRaw == null || incomingRaw == null) {
                return false;
            }
            const heldMs = heldRaw instanceof Date ? heldRaw.getTime() : new Date(String(heldRaw)).getTime();
            const incomingMs = incomingRaw instanceof Date ? incomingRaw.getTime() : new Date(String(incomingRaw)).getTime();
            if (Number.isNaN(heldMs) || Number.isNaN(incomingMs) || heldMs !== incomingMs) {
                return false;
            }
        }
        return true;
    }

    /**
     * True when a cache-change payload carries a schema hash and it differs from this engine's
     * hash for the config's entity. A payload without a hash, or an entity this process cannot
     * resolve, does not count as differing.
     */
    private payloadSchemaDiffers(config: BaseEnginePropertyConfig, payloadSchemaHash: unknown): boolean {
        if (typeof payloadSchemaHash !== 'string' || !payloadSchemaHash || !config.EntityName) {
            return false;
        }
        const ownHash = LocalCacheManager.Instance.ComputeSchemaHash(this.ProviderToUse, config.EntityName);
        return ownHash !== undefined && ownHash !== payloadSchemaHash;
    }

    /**
     * Reloads a config after a change made elsewhere, coalescing overlapping requests: an event
     * that arrives while a reload for the same property is running asks for one more reload after
     * it instead of starting its own. Every caller's promise settles only after a reload that began
     * after its event, so no change is missed, but N events in a burst cost at most two reloads.
     * Successive reloads of one property are at least {@link ExternalChangeFollowUpDelayMs} apart.
     * Requests for different properties never share a reload.
     *
     * @param bypassCache - Read past the cache. When any request folded into a reload asks for
     *   it, that reload bypasses the cache.
     * @param key - The one row this request is about, when it knows. A reload whose requests all
     *   named their rows re-reads only those rows; one request without a key makes it a full reload.
     */
    private reloadAfterExternalChange(config: BaseEnginePropertyConfig, bypassCache: boolean = false, key: CompositeKey | null = null): Promise<void> {
        const running = this._externalChangeReloads.get(config.PropertyName);
        if (running) {
            running.Again = true;
            running.BypassCache = running.BypassCache || bypassCache;
            running.Keys = this.addReloadKey(running.Keys, key);
            return running.Done;
        }
        const reload: ExternalChangeReload = {
            Again: false,
            BypassCache: bypassCache,
            Keys: this.addReloadKey(new Map(), key),
            Done: Promise.resolve()
        };
        this._externalChangeReloads.set(config.PropertyName, reload);
        reload.Done = this.runExternalChangeReloads(config, reload);
        return reload.Done;
    }

    /**
     * Runs reloads for {@link reloadAfterExternalChange} until no further event asked for one.
     * A reload that throws does not end the loop while another is pending, so an event that
     * arrived during a failed reload is still served; the error surfaces only when the last
     * reload is the one that threw.
     */
    private async runExternalChangeReloads(config: BaseEnginePropertyConfig, reload: ExternalChangeReload): Promise<void> {
        try {
            let lastError: Error | null = null;
            do {
                const wait = this.reloadSpacingRemainingMs(config.PropertyName);
                if (wait > 0) {
                    // Requests that arrive during the wait join the reload that follows it.
                    await new Promise<void>(resolve => setTimeout(resolve, wait));
                }
                const bypassCache = reload.BypassCache;
                const keys = reload.Keys;
                reload.Again = false;
                reload.BypassCache = false;
                reload.Keys = new Map();
                lastError = await this.runOneExternalChangeReload(config, bypassCache, keys);
                this._externalChangeReloadEndedAt.set(config.PropertyName, Date.now());
                if (lastError && reload.Again) {
                    LogError(lastError);
                    reload.BypassCache = reload.BypassCache || bypassCache;
                    if (keys === null) {
                        reload.Keys = null;
                    } else if (reload.Keys !== null) {
                        for (const k of keys.values()) {
                            reload.Keys = this.addReloadKey(reload.Keys, k);
                        }
                    }
                }
            } while (reload.Again);
            if (lastError) {
                throw lastError;
            }
        } finally {
            this._externalChangeReloads.delete(config.PropertyName);
        }
    }

    /** How long the next reload of the property must still wait for {@link ExternalChangeFollowUpDelayMs}; 0 when it may start now. */
    private reloadSpacingRemainingMs(propertyName: string): number {
        const endedAt = this._externalChangeReloadEndedAt.get(propertyName);
        return endedAt === undefined ? 0 : Math.max(0, endedAt + BaseEngine.ExternalChangeFollowUpDelayMs - Date.now());
    }

    /**
     * Folds one request's key into a round's key set. Null (a full reload) absorbs everything: a
     * request without a key, or a round that already needs a full reload, stays a full reload.
     */
    private addReloadKey(keys: Map<string, CompositeKey> | null, key: CompositeKey | null): Map<string, CompositeKey> | null {
        if (keys === null || key === null) {
            return null;
        }
        keys.set(key.ToConcatenatedString(), key);
        return keys;
    }

    /**
     * One reload for {@link runExternalChangeReloads}. Returns the error it threw, or null.
     * When the round named its rows and the config qualifies (see {@link canRefetchRowsByKey}), only
     * those rows are re-read; otherwise, or when that read fails, the whole config is reloaded.
     */
    private async runOneExternalChangeReload(
        config: BaseEnginePropertyConfig,
        bypassCache: boolean,
        keys: Map<string, CompositeKey> | null = null
    ): Promise<Error | null> {
        try {
            if (this._removedDynamicConfigs.has(config.PropertyName) || this.isConfigReadConstrained(config.PropertyName)) {
                return null;
            }
            // Either path changes the property, so the derived state has to be rebuilt too —
            // and neither may emit on its own, or a subscriber wakes between the new
            // rows and the rebuild and reads derived state still pointing at the instances
            // this reload discarded.
            const refetched = keys !== null && keys.size > 0 && this.canRefetchRowsByKey(config, keys)
                ? await this.RefetchConfigRowsByKey(config, Array.from(keys.values()))
                : false;
            if (this._removedDynamicConfigs.has(config.PropertyName)) {
                return null;
            }
            if (!refetched) {
                await this.LoadSingleConfig(config, this._contextUser, bypassCache, /*suppressEmit*/ true);
            }
            if (this._removedDynamicConfigs.has(config.PropertyName)) {
                return null;
            }
            await this.RebuildDerivedState(this._contextUser);
            if (!refetched) {
                const currentData = this._dataMap.get(config.PropertyName)?.data;
                if (Array.isArray(currentData)) {
                    this.NotifyDataChange(config, currentData);
                }
            }
            this.emitPropertyChange(config.PropertyName);
            return null;
        } catch (e: unknown) {
            return e instanceof Error ? e : new Error(String(e));
        }
    }

    /**
     * Whether a no-row-data invalidation round for `config` can re-read just the named rows instead
     * of the whole table. It cannot when: the config is a dataset; it has an `OrderBy` (the database's
     * collation decides order, and re-sorting in JS could differ); the entity does not resolve or has
     * a composite primary key; a key names another field; there are more keys than
     * {@link KeyedRefetchMaxKeys}; the config is not loaded; or a full refresh of it is in flight.
     */
    private canRefetchRowsByKey(config: BaseEnginePropertyConfig, keys: Map<string, CompositeKey>): boolean {
        if (config.Type === 'dataset' || !config.EntityName || (config.OrderBy && config.OrderBy.trim().length > 0)) {
            return false;
        }
        if (keys.size > BaseEngine.KeyedRefetchMaxKeys) {
            return false;
        }
        if (this.isConfigReadInFlight(config.PropertyName)) {
            return false;
        }
        if (this._isPermissionConstrained) {
            return false;
        }
        const entry = this._dataMap.get(config.PropertyName);
        if (!entry?.loadedSuccessfully || entry.readDenied || entry.permissionDenied || !Array.isArray(entry.data)) {
            return false;
        }
        const entityInfo = this.ProviderToUse?.EntityByName?.(config.EntityName);
        if (!entityInfo || entityInfo.PrimaryKeys.length !== 1) {
            return false;
        }
        const pkName = entityInfo.FirstPrimaryKey.Name.trim().toLowerCase(); // first-pk-ok: guarded by PrimaryKeys.length === 1 just above
        for (const key of keys.values()) {
            if (key.KeyValuePairs.length !== 1 || key.KeyValuePairs[0].FieldName.trim().toLowerCase() !== pkName) {
                return false;
            }
        }
        return true;
    }

    /**
     * Re-reads the given rows of `config` and applies them in place: a returned row replaces the held
     * one with its key or is appended; a requested key that is not returned is removed (deleted,
     * filtered out, or no longer visible to the engine's user). One RunView, the config's own filter
     * AND the key list, past the cache, as the engine's user on the engine's provider.
     *
     * Does not emit or rebuild derived state; the caller does both once.
     *
     * @returns true when applied; false when the caller must reload the whole config instead (the
     *   read failed, or a key could not be written as a SQL literal).
     */
    protected async RefetchConfigRowsByKey(config: BaseEnginePropertyConfig, keys: CompositeKey[]): Promise<boolean> {
        const entityInfo = this.ProviderToUse.EntityByName(config.EntityName!);
        const pkField = entityInfo.FirstPrimaryKey; // first-pk-ok: only reached after canRefetchRowsByKey confirmed a single-column key
        const literals: string[] = [];
        for (const key of keys) {
            const literal = this.keyLiteral(key.KeyValuePairs[0].Value, pkField.NeedsQuotes);
            if (literal === null) {
                return false;
            }
            literals.push(literal);
        }
        const keyFilter = `${pkField.Name} IN (${literals.join(', ')})`;
        const stringFilter = typeof config.Filter === 'string' ? config.Filter.trim() : '';
        const params: RunViewParams = {
            ...this.BuildRunViewParamsForConfig(config, /*bypassCache*/ true),
            ExtraFilter: stringFilter.length > 0 ? `(${stringFilter}) AND ${keyFilter}` : keyFilter,
            // A one-off read of a few rows: never worth a cache slot of its own.
            CacheLocal: false,
        };

        const generationBefore = this._configRefreshGeneration.get(config.PropertyName) ?? 0;
        const mutationGenBefore = this._configMutationGeneration.get(config.PropertyName) ?? 0;
        let result: RunViewResult;
        try {
            result = await new RunView(this.RunViewProviderToUse).RunView(params, this._contextUser);
        } catch (e) {
            LogWarning(`BaseEngine: keyed re-fetch of '${config.PropertyName}' threw (${e instanceof Error ? e.message : String(e)}) — reloading the config instead`, 'Cache');
            return false;
        }
        if (!result.Success) {
            LogWarning(`BaseEngine: keyed re-fetch of '${config.PropertyName}' failed (${result.ErrorMessage}) — reloading the config instead`, 'Cache');
            return false;
        }

        // The config may have been reloaded or mutated while the read ran.
        if (
            this._removedDynamicConfigs.has(config.PropertyName) ||
            (this._configRefreshGeneration.get(config.PropertyName) ?? 0) !== generationBefore ||
            (this._configMutationGeneration.get(config.PropertyName) ?? 0) !== mutationGenBefore ||
            this.isConfigReadInFlight(config.PropertyName)
        ) {
            return false;
        }
        const heldNow = this.getHeldRowsForDelta(config);
        if (!heldNow) {
            return false;
        }
        const held = [...heldNow];
        const pkFields = [pkField.Name];
        const isUuidPk = [Boolean(pkField.IsUniqueIdentifier)];
        const requested = new Set<string>();
        for (const key of keys) {
            requested.add(CanonicalPrimaryKeyValue(String(key.KeyValuePairs[0].Value), isUuidPk[0]));
        }

        const indexByKey = new Map<string, number>();
        held.forEach((h, i) => {
            const k = this.canonicalHeldRowPkKey(h, pkFields, isUuidPk);
            if (k !== null && !indexByKey.has(k)) indexByKey.set(k, i);
        });

        const pendingNotifications: Array<{ changeType: 'update' | 'add' | 'delete'; entity?: BaseEntity }> = [];
        const returned = new Set<string>();
        for (const row of (result.Results ?? []) as Array<BaseEntity | Record<string, CacheRowValue>>) {
            const rowKey = this.canonicalHeldRowPkKey(row, pkFields, isUuidPk);
            if (rowKey === null) continue;
            returned.add(rowKey);
            const index = indexByKey.get(rowKey);
            if (index !== undefined) {
                held[index] = row;
                pendingNotifications.push({ changeType: 'update', entity: row instanceof BaseEntity ? row : undefined });
            } else {
                indexByKey.set(rowKey, held.length);
                held.push(row);
                pendingNotifications.push({ changeType: 'add', entity: row instanceof BaseEntity ? row : undefined });
            }
        }

        const removals = Array.from(requested)
            .filter(k => !returned.has(k))
            .map(k => indexByKey.get(k))
            .filter((i): i is number => i !== undefined)
            .sort((a, b) => b - a);
        for (const index of removals) {
            const [removed] = held.splice(index, 1);
            pendingNotifications.push({ changeType: 'delete', entity: removed instanceof BaseEntity ? removed : undefined });
        }

        const existingEntry = this._dataMap.get(config.PropertyName);
        this.bumpConfigMutationGeneration(config.PropertyName);
        if (config.AddToObject !== false) {
            Reflect.set(this, config.PropertyName, held);
        }
        this._dataMap.set(config.PropertyName, { ...existingEntry, entityName: config.EntityName, data: held, loadedSuccessfully: true });

        for (const n of pendingNotifications) {
            this.NotifyDataChange(config, held, n.changeType, n.entity);
        }
        return true;
    }

    /** A key value as a SQL literal, or null when it cannot be written safely as one. */
    private keyLiteral(value: unknown, needsQuotes: boolean): string | null {
        if (value === null || value === undefined) {
            return null;
        }
        const text = value instanceof Date ? value.toISOString() : String(value);
        if (!needsQuotes) {
            return /^-?\d+(\.\d+)?$/.test(text.trim()) ? text.trim() : null;
        }
        return `'${text.split("'").join("''")}'`;
    }

    /**
     * True when `payloadRows` are the same row versions this config currently holds: the same
     * number of rows, and the same multiset of (primary key, `__mj_UpdatedAt`) pairs.
     *
     * Identity is derived from what the engine holds right now, never remembered, so no other
     * assignment path has to keep anything in step with it. (An earlier version remembered the last
     * payload applied and went stale whenever another path replaced the property.) Comparing rows,
     * not the writer's `maxUpdatedAt`, keeps it independent of how the writer stamped the slot, and
     * catches a delete paired with an insert.
     *
     * Returns false — apply the payload — whenever identity cannot be established: the config is not
     * loaded, the entity has no `__mj_UpdatedAt` column, or a timestamp cannot be read.
     * Known limit: a change that does not bump `__mj_UpdatedAt` (direct SQL) is invisible here, as it
     * is to the client smart-cache check.
     */
    protected payloadMatchesHeldRows(config: BaseEnginePropertyConfig, payloadRows: Array<Record<string, unknown>>): boolean {
        try {
            return this.compareHeldRows(config, payloadRows);
        } catch (e) {
            // The skip is an optimization; failing to decide must never stop the payload applying.
            LogStatusEx({ message: `BaseEngine.payloadMatchesHeldRows: could not compare '${config.PropertyName}' (${e instanceof Error ? e.message : String(e)}) — applying the payload`, verboseOnly: true });
            return false;
        }
    }

    private compareHeldRows(config: BaseEnginePropertyConfig, payloadRows: Array<Record<string, unknown>>): boolean {
        const entry = this._dataMap.get(config.PropertyName);
        if (!entry?.loadedSuccessfully || !config.EntityName || !Array.isArray(entry.data)) {
            return false;
        }
        if (entry.data.length !== payloadRows.length) {
            return false;
        }
        const entityInfo = this.ProviderToUse?.EntityByName(config.EntityName);
        if (!entityInfo || !entityInfo.Fields.some(f => f.IsUpdatedAtField)) {
            return false;
        }
        const keyFields = entityInfo.PrimaryKeys.map(pk => pk.Name);
        const held = this.rowVersionKeys(entry.data, keyFields, (row, field) =>
            row instanceof BaseEntity ? row.Get(field) : (row as Record<string, unknown>)[field]);
        const incoming = this.rowVersionKeys(payloadRows, keyFields, (row, field) => row[field]);
        if (!held || !incoming) {
            return false;
        }
        return held.every((key, i) => key === incoming[i]);
    }

    /**
     * Sorted `pk|epochMs` strings for a row set, or null when any row lacks a readable timestamp.
     * Key values are lower-cased so GUID casing differences between sources do not matter.
     */
    private rowVersionKeys<R>(rows: ReadonlyArray<R>, keyFields: string[], read: (row: R, field: string) => unknown): string[] | null {
        const keys: string[] = [];
        for (const row of rows) {
            const raw = read(row, EntityInfo.UpdatedAtFieldName);
            const stamp = raw instanceof Date ? raw.getTime() : new Date(String(raw)).getTime();
            if (raw == null || Number.isNaN(stamp)) {
                return null;
            }
            const pk = keyFields.map(f => String(read(row, f) ?? '').toLowerCase()).join('');
            keys.push(`${pk}${stamp}`);
        }
        return keys.sort();
    }

    // ========================================================================
    // RECONCILIATION WITH THE DATABASE (plan Phase 3.1)
    // ========================================================================

    /**
     * Compares each loaded entity config with the database — row count and newest
     * `__mj_UpdatedAt` — and reloads the ones that differ. Finds changes that never raised an MJ
     * event: direct SQL, other applications, restores. Everything else reaches engines through
     * events and does not need this.
     *
     * One batched status query for the whole engine. A reloaded config is written to the cache
     * once, so on a shared cache every other server adopts the fresh rows from that one write.
     * Derived state is rebuilt once, after all reloads.
     *
     * Limits: an UPDATE that does not change `__mj_UpdatedAt` or the row count is invisible, as it
     * is to the smart-cache check. Entities without `__mj_UpdatedAt` are compared by row count
     * only; dataset configs are not checked.
     *
     * @returns What was checked and reloaded. Never throws.
     */
    public async SweepAgainstDatabase(): Promise<EngineSweepResult> {
        const result: EngineSweepResult = { EngineClass: this.constructor.name, Checked: 0, Reloaded: [], Errors: [] };
        const provider = this.RunViewProviderToUse;
        const configs = this.sweepableConfigs();
        if (!this.Loaded || this._isPermissionConstrained || !provider?.GetRunViewsDatabaseStatus || configs.length === 0) {
            return result;
        }
        try {
            const statuses = await provider.GetRunViewsDatabaseStatus(configs.map(c => this.BuildRunViewParamsForConfig(c)), this._contextUser);
            if (this._isPermissionConstrained) {
                return result;
            }
            const stale = this.staleConfigs(configs, statuses, result);
            await this.reloadStaleConfigs(stale, result);
        } catch (e) {
            result.Errors.push(e instanceof Error ? e.message : String(e));
        }
        if (result.Errors.length > 0) {
            LogWarning(`BaseEngine.SweepAgainstDatabase(${result.EngineClass}): ${result.Errors.join('; ')}`, 'Cache');
        }
        return result;
    }

    /**
     * Whether this engine holds any config a sweep could act on — an entity config, loaded and
     * readable, whose entity declares `TrustServerCacheCompletely = false`.
     *
     * Exposed so a caller can decide whether the engine is worth the cost of asking. The fleet
     * sweeper takes a cross-process lease per engine per interval; on an installation where nothing
     * declares out-of-band writes, every one of those leases would be claimed only to discover there
     * is nothing to compare. Reading this first is an in-memory check.
     */
    public HasSweepableConfigs(): boolean {
        return this.sweepableConfigs().length > 0;
    }

    /** Entity configs holding a successful, readable load whose entity can drift outside MJ. */
    private sweepableConfigs(): BaseEnginePropertyConfig[] {
        return this._metadataConfigs.filter(config => {
            const entry = this._dataMap.get(config.PropertyName);
            if (config.Type !== 'entity' || !entry?.loadedSuccessfully || entry.readDenied || entry.permissionDenied) {
                return false;
            }
            return this.entityMayChangeWithoutAnEvent(config.EntityName);
        });
    }

    /**
     * Whether this entity has **declared** that its rows can change without firing an event — the
     * only situation the sweep exists for.
     *
     * `Entity.TrustServerCacheCompletely` is that declaration, in its own words: when true (the
     * default) the cache trusts "that all mutations flow through BaseEntity.Save() which fires cache
     * invalidation events", and it is set false "for entities whose rows are created as side-effects
     * of other operations via raw SQL … since those inserts bypass BaseEntity and never trigger
     * cache invalidation". An entity that still trusts its cache has nothing for a sweep to find, so
     * querying it every interval buys nothing.
     *
     * It also subsumes the `AllowDirectSQLInsert`/`Update`/`Delete` flags: a database CHECK requires
     * `TrustServerCacheCompletely = false` whenever any of those is set, so this one flag already
     * covers every entity that sanctions writes outside `BaseEntity`.
     *
     * **Why gate at all.** The sweep is a periodic database query, and a periodic query is not free:
     * on Azure SQL serverless it prevents auto-pause outright, which several installs pay for, and
     * the interval does not help — auto-pause needs sustained inactivity, so a long interval is no
     * better than a short one. Gating here makes the cost proportional to the declared risk: an
     * engine whose entities are all trusted is never swept and issues no queries. Operators who do
     * write out of band mark those entities — which they must do anyway for the cache to be correct
     * at all — and get the backstop exactly there.
     *
     * An entity absent from metadata answers false: the sweep cannot establish that it drifts, and
     * guessing in favour of a recurring query is the expensive guess.
     */
    private entityMayChangeWithoutAnEvent(entityName: string | undefined): boolean {
        if (!entityName) {
            return false;
        }
        return this.ProviderToUse?.EntityByName(entityName)?.TrustServerCacheCompletely === false;
    }

    /** The configs whose held rows disagree with what the database reports. */
    private staleConfigs(configs: BaseEnginePropertyConfig[], statuses: RunViewDatabaseStatus[], result: EngineSweepResult): BaseEnginePropertyConfig[] {
        const stale: BaseEnginePropertyConfig[] = [];
        configs.forEach((config, i) => {
            if (this.isConfigReadConstrained(config.PropertyName)) {
                return;
            }
            const status = statuses[i];
            if (!status?.Success) {
                result.Errors.push(`${config.PropertyName}: ${status?.ErrorMessage ?? 'no status returned'}`);
                return;
            }
            result.Checked++;
            if (!this.heldRowsMatchDatabase(config, status)) {
                this._sweepCountByProperty.set(config.PropertyName, 0);
                stale.push(config);
            } else if (BaseEngine.SweepFullReconcileEveryN > 0) {
                const nextCount = (this._sweepCountByProperty.get(config.PropertyName) ?? 0) + 1;
                if (nextCount >= BaseEngine.SweepFullReconcileEveryN) {
                    this._sweepCountByProperty.set(config.PropertyName, 0);
                    stale.push(config);
                } else {
                    this._sweepCountByProperty.set(config.PropertyName, nextCount);
                }
            }
        });
        return stale;
    }

    /**
     * Row count and newest `__mj_UpdatedAt` of the held rows against the database's.
     *
     * The held stamp is computed the way SQL's `MAX` computes the database's — **ignoring rows
     * whose timestamp is null** — rather than taken from the census, whose stamp is null unless
     * EVERY row carries one (it also backs an identity hash, which needs them all). Comparing a
     * census stamp with a SQL `MAX` made one un-stamped row in a config mean "stale" on every
     * sweep, forever: a reload every interval, each one rewriting the shared slot and making every
     * peer reload too. Two sides that both have no stamp at all agree; one with
     * and one without is a real difference.
     */
    private heldRowsMatchDatabase(config: BaseEnginePropertyConfig, status: RunViewDatabaseStatus): boolean {
        if (this._isPermissionConstrained) {
            return true;
        }
        const entry = this._dataMap.get(config.PropertyName);
        if (!entry || entry.readDenied || entry.permissionDenied) {
            return true;
        }
        const rows = Array.isArray(entry.data) ? entry.data : [];
        if (rows.length !== status.RowCount) {
            return false;
        }
        const entityInfo = this.ProviderToUse?.EntityByName(config.EntityName);
        if (!entityInfo?.Fields.some(f => f.IsUpdatedAtField) || rows.length === 0) {
            return true; // nothing to compare beyond the count
        }
        const heldMax = LocalCacheManager.MaxUpdatedAtOfRows(rows.map(row => row instanceof BaseEntity ? row.GetAll() : row));
        if (!heldMax && !status.MaxUpdatedAt) {
            return true; // neither side has a usable stamp; the counts already agreed
        }
        if (!heldMax || !status.MaxUpdatedAt) {
            return false;
        }
        return Math.abs(Date.parse(heldMax) - Date.parse(status.MaxUpdatedAt)) < SWEEP_TIMESTAMP_TOLERANCE_MS;
    }

    /** Reloads each stale config from the database, stores it once, then rebuilds derived state. */
    private async reloadStaleConfigs(stale: BaseEnginePropertyConfig[], result: EngineSweepResult): Promise<void> {
        const reloadedConfigs: BaseEnginePropertyConfig[] = [];
        let emptiedByDenial = false;
        for (const config of stale) {
            if (this.isConfigReadConstrained(config.PropertyName)) {
                continue;
            }
            this._lastLoadSingleOutcome.delete(config.PropertyName);
            await this.LoadSingleConfig(config, this._contextUser, true, /*suppressEmit*/ true);
            const entry = this._dataMap.get(config.PropertyName);
            if (this._isPermissionConstrained || entry?.readDenied || entry?.permissionDenied) {
                emptiedByDenial = true;
                continue;
            }
            const outcome = this._lastLoadSingleOutcome.get(config.PropertyName);
            const committed = outcome !== undefined
                ? outcome === 'committed'
                : entry?.loadedSuccessfully === true;
            if (!committed) {
                if (outcome !== 'superseded') {
                    result.Errors.push(`${config.PropertyName}: reload failed`);
                }
                continue;
            }
            await this.storeConfigRows(config);
            result.Reloaded.push(config.PropertyName);
            reloadedConfigs.push(config);
        }
        if (result.Reloaded.length === 0 && !emptiedByDenial) {
            return;
        }
        await this.RebuildDerivedState(this._contextUser);
        if (this._isPermissionConstrained) {
            return;
        }
        for (const config of reloadedConfigs) {
            const currentData = this._dataMap.get(config.PropertyName)?.data;
            if (Array.isArray(currentData)) {
                this.NotifyDataChange(config, currentData);
            }
            this.emitPropertyChange(config.PropertyName);
        }
        LogStatusEx({ message: `BaseEngine.SweepAgainstDatabase(${result.EngineClass}): reloaded ${result.Reloaded.join(', ')}`, verboseOnly: false });
    }

    /**
     * Writes a config's rows to the cache slot the engine reads and listens on, guarding against
     * overwriting a slot that already holds a strictly newer `maxUpdatedAt` or superseding mutations.
     */
    private async storeConfigRows(config: BaseEnginePropertyConfig): Promise<void> {
        const cache = LocalCacheManager.Instance;
        const entry = this._dataMap.get(config.PropertyName);
        const rows = entry?.data;
        if (!cache.IsInitialized || this._isPermissionConstrained || !entry || entry.readDenied || entry.permissionDenied || !Array.isArray(rows)) {
            return;
        }
        const refreshGen = this._configRefreshGeneration.get(config.PropertyName) ?? 0;
        const mutationGen = this._configMutationGeneration.get(config.PropertyName) ?? 0;
        const plainRows = rows.map(row => row instanceof BaseEntity ? row.GetAll() : row);
        const params = this.BuildRunViewParamsForConfig(config);
        const maxUpdatedAt = LocalCacheManager.MaxUpdatedAtOfRows(plainRows) ?? '';
        const fingerprint = this.configFingerprint(config);

        if (maxUpdatedAt) {
            const existing = await cache.GetRunViewResult(fingerprint);
            if (existing?.maxUpdatedAt) {
                const existingMs = Date.parse(existing.maxUpdatedAt);
                const incomingMs = Date.parse(maxUpdatedAt);
                if (!Number.isNaN(existingMs) && !Number.isNaN(incomingMs) && existingMs > incomingMs + SWEEP_TIMESTAMP_TOLERANCE_MS) {
                    return;
                }
            }
        }
        if (
            (this._configRefreshGeneration.get(config.PropertyName) ?? 0) !== refreshGen ||
            (this._configMutationGeneration.get(config.PropertyName) ?? 0) !== mutationGen
        ) {
            return;
        }
        await cache.ReplaceRunViewResultLocked(fingerprint, params, plainRows, maxUpdatedAt, plainRows.length, this.ProviderToUse);
    }

    /**
     * The cache fingerprint of a config's slot: the one {@link RegisterCacheChangeCallbacks} listens
     * on, {@link syncLocalCacheForConfig} maintains and {@link storeConfigRows} writes.
     *
     * Built by the provider for this engine's user, with that user's row-level-security and
     * field-security segments, so it names the same slot the provider's own RunView read used. An
     * engine running as a restricted user holds only what that user may see; without the segments
     * its rows would be written into, and its callbacks registered on, the slot unrestricted
     * readers share.
     */
    protected configFingerprint(config: BaseEnginePropertyConfig): string {
        const params = this.BuildRunViewParamsForConfig(config);
        const provider = this.RunViewProviderToUse;
        if (provider instanceof ProviderBase) {
            return provider.ComputeRunViewCacheFingerprint(params, this._contextUser);
        }
        const connection = provider && 'InstanceConnectionString' in provider
            ? (provider as { InstanceConnectionString?: string }).InstanceConnectionString
            : undefined;
        return LocalCacheManager.Instance.GenerateRunViewFingerprint(params, connection);
    }

    /**
     * Snapshot of what this engine holds: per property, the row count, newest `__mj_UpdatedAt`,
     * and a hash of the row versions; plus the engine's own derived-state counts. Read-only and
     * cheap enough for diagnostics and startup checks (O(rows)).
     */
    public GetStateCensus(): EngineStateCensus {
        const properties: EnginePropertyCensus[] = [];
        for (const [propertyName, entry] of this._dataMap) {
            properties.push(this.censusForProperty(propertyName, entry));
        }
        properties.sort((a, b) => a.PropertyName.localeCompare(b.PropertyName));
        return {
            EngineClass: this.constructor.name,
            Loaded: this.Loaded,
            PermissionConstrained: this._isPermissionConstrained,
            Properties: properties,
            Derived: this.GetDerivedStateCensus(),
        };
    }

    /**
     * Counts that describe the state a subclass derives in {@link AdditionalLoading} — grouped
     * child collections, lookup maps. Override to expose them; the default reports nothing.
     * Must be read-only and must not throw.
     */
    protected GetDerivedStateCensus(): Record<string, number> {
        return {};
    }

    private censusForProperty(propertyName: string, entry: EngineDataMapEntry): EnginePropertyCensus {
        const rows = Array.isArray(entry.data) ? entry.data : [];
        const census: EnginePropertyCensus = {
            PropertyName: propertyName,
            EntityName: entry.entityName,
            DatasetName: entry.datasetName,
            RowCount: rows.length,
            MaxUpdatedAt: null,
            IdentityHash: null,
            LoadedSuccessfully: entry.loadedSuccessfully,
            PermissionDenied: entry.permissionDenied === true || entry.readDenied === true,
        };
        const entityInfo = entry.entityName ? this.ProviderToUse?.EntityByName(entry.entityName) : undefined;
        if (!entityInfo) {
            return census;
        }
        const read = (row: unknown, field: string): unknown =>
            row instanceof BaseEntity ? row.Get(field) : (row as Record<string, unknown>)?.[field];
        const keys = this.rowVersionKeys(rows, entityInfo.PrimaryKeys.map(pk => pk.Name), read);
        if (keys) {
            census.IdentityHash = hashStrings(keys);
            const newest = keys.reduce((max, k) => Math.max(max, Number(k.slice(k.lastIndexOf('\u0002') + 1))), Number.NEGATIVE_INFINITY);
            census.MaxUpdatedAt = Number.isFinite(newest) ? new Date(newest).toISOString() : null;
        }
        return census;
    }

    /**
     * Converts rows from a cache-change payload into the shape this config's property expects.    /**
     * Converts rows from a cache-change payload into the shape this config's property expects.
     *
     * Cache payloads are JSON, so their rows are plain objects with string dates. A config loaded
     * as `entity_object` must not receive them directly — the property's declared element type
     * would be violated and BaseEntity's coercing accessors bypassed, which is what turns a typed
     * `__mj_CreatedAt` into a raw string at runtime. Mirrors the conversion the RunView cache-hit
     * path performs, and enforces in this direction the same type-homogeneity invariant
     * {@link canUseImmediateMutation} enforces for the sibling mutation path.
     *
     * Server caches hold encrypted fields as ciphertext at rest, and only the provider's cache-read
     * path decrypts them. A payload carrying ciphertext is therefore never assigned: the reload it
     * falls back to reads the same slot through that path and gets the decrypted values.
     *
     * @returns the rows to assign, or null when they cannot be safely materialized (caller should
     *          fall back to a full reload).
     */
    private async materializeCacheEventRows(
        config: BaseEnginePropertyConfig,
        rows: Array<Record<string, unknown>>
    ): Promise<Array<BaseEntity> | Array<Record<string, unknown>> | null> {
        if (this.cacheEventRowsCarryCiphertext(config, rows)) {
            return null;
        }
        const effectiveResultType = config.ResultType || this.EngineDefaultResultType;
        if (effectiveResultType === 'simple') {
            return rows; // property holds plain objects by design
        }
        if (!config.EntityName) {
            return null; // entity_object needs an entity to build against — reload instead
        }
        return TransformSimpleObjectToEntityObject(
            this.ProviderToUse, config.EntityName, rows, this._contextUser
        );
    }

    /**
     * True when any payload row holds ciphertext (`$ENC$…`) on one of the entity's encrypted
     * fields. Applying such a row would hand consumers the stored ciphertext as the field's value.
     */
    private cacheEventRowsCarryCiphertext(config: BaseEnginePropertyConfig, rows: Array<Record<string, unknown>>): boolean {
        const entityInfo = config.EntityName ? this.ProviderToUse?.EntityByName?.(config.EntityName) : undefined;
        const encryptedFields = entityInfo?.EncryptedFields ?? [];
        if (encryptedFields.length === 0) {
            return false;
        }
        return rows.some(row => encryptedFields.some(field => {
            const value = row[field.Name];
            return typeof value === 'string' && IsValueEncrypted(value);
        }));
    }

    /**
     * Sets an expiration timer for a metadata property.
     * @param propertyName - The name of the property
     * @param expiration - The expiration time in milliseconds
     */
    private setExpirationTimer(propertyName: string, expiration: number): void {
        if (this._expirationTimers.has(propertyName)) {
            clearTimeout(this._expirationTimers.get(propertyName));
        }
        const timer = setTimeout(() => this.runExpirationRefresh(propertyName, expiration, timer as unknown as number), expiration);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
            timer.unref();
        }
        this._expirationTimers.set(propertyName, timer as unknown as number);
        this._expirationDurations.set(propertyName, expiration);
    }

    /**
     * Synchronizes running expiration timers with active metadata and dynamic configs, pruning
     * orphaned timers and re-arming any whose expiration interval changed.
     */
    /** True when the config property is marked read-denied or was skipped by the permission check. */
    private isConfigReadConstrained(propertyName: string): boolean {
        const entry = this._dataMap.get(propertyName);
        return Boolean(entry?.permissionDenied || entry?.readDenied);
    }

    /** Clears and removes any active expiration timer for `propertyName`. */
    private clearExpirationTimer(propertyName: string): void {
        if (this._expirationTimers.has(propertyName)) {
            clearTimeout(this._expirationTimers.get(propertyName));
            this._expirationTimers.delete(propertyName);
        }
    }

    private reconcileExpirationTimers(): void {
        const activeExpirations = new Map<string, number>();
        for (const c of this._metadataConfigs) {
            if (c.Expiration && c.Expiration > 0 && !this.isConfigReadConstrained(c.PropertyName)) {
                activeExpirations.set(c.PropertyName, c.Expiration);
            }
        }
        for (const c of this._dynamicConfigs.values()) {
            if (c.Expiration && c.Expiration > 0 && !this.isConfigReadConstrained(c.PropertyName) && !activeExpirations.has(c.PropertyName)) {
                activeExpirations.set(c.PropertyName, c.Expiration);
            }
        }

        for (const [propName] of Array.from(this._expirationTimers.entries())) {
            if (!activeExpirations.has(propName)) {
                this.clearExpirationTimer(propName);
                this._expirationDurations.delete(propName);
            }
        }

        for (const [propName, expiration] of activeExpirations) {
            if (!this._expirationTimers.has(propName) || this._expirationDurations.get(propName) !== expiration) {
                this.setExpirationTimer(propName, expiration);
            }
        }
    }

    /**
     * Runs one timed refresh and keeps the timer alive. A successful load re-arms the timer from
     * {@link HandleSingleViewResult}; a failed one (an unsuccessful result, or a thrown connection
     * error) does not, so without this the refresh would stop for good after a single failed read
     * and the property would keep its last rows indefinitely.
     * The re-arm uses the config as it is now, so a reload that dropped the Expiration while this
     * tick was running stops the timer instead of keeping it at the old interval.
     * @param timer - The handle that fired; if the map no longer holds it, a successful load, a
     *                {@link reconcileExpirationTimers} or a {@link RemoveDynamicConfig} already
     *                decided what happens next.
     */
    private async runExpirationRefresh(propertyName: string, expiration: number, timer: number): Promise<void> {
        if (this.isConfigReadConstrained(propertyName)) {
            if (this._expirationTimers.get(propertyName) === timer) {
                this._expirationTimers.delete(propertyName);
            }
            return;
        }
        try {
            await this.RefreshItem(propertyName);
        } catch (e) {
            LogError(`${this.constructor.name}: timed refresh of ${propertyName} failed — ${(e as Error).message}. Retrying in ${expiration} ms.`);
        }
        if (this._expirationTimers.get(propertyName) !== timer) {
            return;
        }
        const config = this._metadataConfigs.find(c => c.PropertyName === propertyName) || this._dynamicConfigs.get(propertyName);
        if (config?.Expiration && !this.isConfigReadConstrained(propertyName)) {
            this.setExpirationTimer(propertyName, config.Expiration);
        } else {
            this._expirationTimers.delete(propertyName);
        }
    }

    /**
     * Adds a dynamic metadata configuration at runtime.
     * @param config - The metadata configuration to add
     * @param contextUser - The context user information
     */
    public async AddDynamicConfig(config: BaseEnginePropertyConfig, contextUser?: UserInfo): Promise<void> {
        const c = this.UpgradeObjectToConfig(config);
        this._removedDynamicConfigs.delete(c.PropertyName);
        this._dynamicConfigs.set(c.PropertyName, c);
        if (c.Type === 'entity') {
            this.registerCacheChangeCallbackForConfig(c);
        }
        try {
            await this.LoadSingleConfig(c, contextUser || this._contextUser);
        } finally {
            if (c.Expiration && c.Expiration > 0 && this._dynamicConfigs.has(c.PropertyName) && !this._expirationTimers.has(c.PropertyName)) {
                this.setExpirationTimer(c.PropertyName, c.Expiration);
            }
        }
    }

    /**
     * Removes a dynamic metadata configuration at runtime and cancels any in-flight work or timers for it.
     * @param propertyName - The name of the property to remove
     */
    public RemoveDynamicConfig(propertyName: string): void {
        this._removedDynamicConfigs.add(propertyName);
        this._dynamicConfigs.delete(propertyName);
        this._dataMap.delete(propertyName);
        this.bumpConfigMutationGeneration(propertyName);
        const fenceGen = this.beginConfigRefresh(propertyName);
        this.markConfigRefreshCommitted(propertyName, fenceGen);

        if (!this._metadataConfigs.some(c => c.PropertyName === propertyName)) {
            delete (this as Record<string, unknown>)[propertyName];
        }
        for (const [key, list] of this._datasetItemMappings.entries()) {
            const filtered = list.filter(m => m.config.PropertyName !== propertyName);
            if (filtered.length === 0) {
                this._datasetItemMappings.delete(key);
            } else if (filtered.length !== list.length) {
                this._datasetItemMappings.set(key, filtered);
            }
        }
        if (this._expirationTimers.has(propertyName)) {
            clearTimeout(this._expirationTimers.get(propertyName));
            this._expirationTimers.delete(propertyName);
        }
        this._expirationDurations.delete(propertyName);
        this.cancelEventRefreshRetry(propertyName);
        this.unregisterCacheChangeCallback(propertyName);
    }

    /**
     * Refreshes a specific item, rebuilding derived state before notifying subscribers.
     *
     * A property whose own entity the user cannot read is left empty without a read. One that was
     * skipped only because of another property is loaded.
     *
     * @param propertyName - The name of the property to refresh
     * @param bypassCache - When `true`, forces a server/database read instead of consulting `LocalCacheManager`
     */
    public async RefreshItem(propertyName: string, forceDirect?: boolean): Promise<void> {
        if (this.isConfigReadConstrained(propertyName) && !this._dataMap.get(propertyName)?.skippedForOtherConfig) {
            return;
        }
        const config = this._metadataConfigs.find(c => c.PropertyName === propertyName) || this._dynamicConfigs.get(propertyName);
        if (config) {
            // A config with an Expiration exists to pick up changes made outside this process, which
            // the local cache never hears about — so its timed refresh must read the database.
            await this.LoadSingleConfig(config, this._contextUser, forceDirect ?? !!config.Expiration, /*suppressEmit*/ true);
            if (this._removedDynamicConfigs.has(config.PropertyName)) {
                return;
            }
            await this.RebuildDerivedState(this._contextUser);
            const currentData = this._dataMap.get(config.PropertyName)?.data;
            if (Array.isArray(currentData)) {
                this.NotifyDataChange(config, currentData);
            }
            this.emitPropertyChange(config.PropertyName);
        }
    }

    /**
     * Refreshes all static and dynamic configs without promoting dynamic configs into `_metadataConfigs`,
     * then rebuilds derived state from them.
     */
    public async RefreshAllItems(): Promise<void> {
        await RLSSessionContext.Instance.RunWithUser(this._contextUser ?? null, async () => {
            await this.LoadConfigs([...this._metadataConfigs], this._contextUser);
            if (!this._isPermissionConstrained && this._dynamicConfigs.size > 0) {
                const staticNames = new Set(this._metadataConfigs.map(c => c.PropertyName));
                const dynamicToLoad = Array.from(this._dynamicConfigs.values())
                    .filter(c => !staticNames.has(c.PropertyName));
                try {
                    await Promise.all(dynamicToLoad.map(c => this.LoadSingleConfig(c, this._contextUser)));
                } finally {
                    this.reconcileExpirationTimers();
                }
            }
            await this.RebuildDerivedState(this._contextUser);
        });
    }

    /**
     * Subclasses can override this method to perform additional loading tasks
     * @param contextUser 
     */
    protected async AdditionalLoading(contextUser?: UserInfo) {
        // Subclasses can override this method to perform additional loading tasks
    }

    /**
     * Returns true if the data has been loaded, false otherwise.
     */
    public get Loaded(): boolean {
        return this._loaded;
    }

    /**
     * Returns true if the specified property loaded successfully during engine startup.
     * Returns false if the property failed to load (e.g., RunView error) or was never loaded.
     * Consumers can use this to detect partial load failures and trigger recovery.
     */
    public PropertyLoadedSuccessfully(propertyName: string): boolean {
        const entry = this._dataMap.get(propertyName);
        return entry?.loadedSuccessfully ?? false;
    }

    /**
     * Returns true if ALL configured properties loaded successfully.
     * Useful as a quick health check after engine startup.
     */
    public get AllPropertiesLoadedSuccessfully(): boolean {
        if (this._dataMap.size === 0) return false;
        for (const entry of this._dataMap.values()) {
            if (!entry.loadedSuccessfully) return false;
        }
        return true;
    }

    /**
     * Returns a read-only snapshot of all engine property load states.
     * Each entry maps a property name to its load status, including entity/dataset name,
     * row count, success/failure flag, and error message if applicable.
     * Used by dev tools for diagnostics and health monitoring.
     */
    public get DataMapEntries(): ReadonlyMap<string, EngineDataMapEntry> {
        return this._dataMap;
    }

    /**
     * Returns the loading subject. You can call await Config() and after Config() comes back as true that means you're loaded. However you can also directly subscribe to this subject to get updates on the loading status.
     */
    public get LoadingSubject(): BehaviorSubject<boolean> {
        return this._loadingSubject;
    }

    /**
     * The identity this engine acts as — set during `Config()` by {@link ResolveContextUser}.
     *
     * **On a server (`ProviderType.Database`) this is the MJ system user, NOT the caller.**
     * Engine caches are process-wide and shared by every user of the process, so an engine acts
     * as the platform rather than as whoever happened to configure it first. Once resolved it
     * does not change for the life of the engine, even across `Config(forceRefresh, someUser)`.
     *
     * On a client it is the caller, which is the same thing — a browser hosts one principal.
     *
     * Consequences worth knowing when reading this for attribution (`UserID` stamps on rows an
     * engine writes, run and log ownership): server-side those record the system user. That was
     * already true wherever engines are pre-warmed at startup; it is now true consistently
     * rather than depending on which caller arrived first. Code that needs the *acting* user for
     * a specific operation should take it as a parameter, not read it from the engine.
     */
    public get ContextUser(): UserInfo {
        return this._contextUser;
    }

    /**
     * Helper method for sub-classes to have a single line of code that will make sure the data is loaded before proceeding and will throw an error if not loaded.
     */
    protected TryThrowIfNotLoaded() {
        if (!this.Loaded)
            throw new Error("Data not loaded, call Config() first.");
    }
}