import { BaseSingleton, GetClassName, GetGlobalObjectStore, WarningManager } from '@memberjunction/global';
import { LogError } from './logging';
import { BaseEntity } from './baseEntity';
import { CompositeFilter } from './filters/compositeFilter';
// Type-only import — avoids a runtime circular dependency with baseEngine.ts
// (which imports BaseEngineRegistry). Erased at compile time.
import type { BaseEnginePropertyConfig } from './baseEngine';

/**
 * Information about a registered engine instance
 */
export interface EngineRegistrationInfo {
    /**
     * The constructor/class name of the engine
     */
    className: string;
    /**
     * Reference to the engine instance
     */
    instance: unknown;
    /**
     * When the engine was registered
     */
    registeredAt: Date;
    /**
     * When the engine was last loaded/configured
     */
    lastLoadedAt: Date | null;
    /**
     * Whether the engine is currently loaded
     */
    isLoaded: boolean;
    /**
     * Estimated memory usage in bytes (if calculable)
     */
    estimatedMemoryBytes: number;
    /**
     * Number of data items loaded in the engine
     */
    itemCount: number;
}

/**
 * Memory statistics for all registered engines
 */
export interface EngineMemoryStats {
    /**
     * Total number of registered engines
     */
    totalEngines: number;
    /**
     * Number of engines that are currently loaded
     */
    loadedEngines: number;
    /**
     * Total estimated memory across all engines
     */
    totalEstimatedMemoryBytes: number;
    /**
     * Per-engine breakdown
     */
    engineStats: EngineRegistrationInfo[];
}

/**
 * One loaded engine's in-memory cache of a given entity, returned by
 * {@link BaseEngineRegistry.FindCachedEntity}. Carries enough context to both
 * *use* the cache (a live pointer to the array) and *vet* it (the config that
 * produced it, and whether it's the full unfiltered entity set).
 */
export interface CachedEntityMatch<T extends BaseEntity = BaseEntity> {
    /** Class name of the engine that holds this cache (e.g. `'UserInfoEngine'`). */
    engineClassName: string;
    /** The live engine instance (a BaseEngine singleton). */
    engine: unknown;
    /**
     * The engine's full property config for this entity — `EntityName`,
     * `PropertyName`, `Filter`, `OrderBy`, `ResultType`, etc. Inspect this to
     * decide whether the cache fits your needs (e.g. check `Filter`/`ResultType`).
     * For a `BaseEngine` it's the engine's own config object, not a copy: read it,
     * don't change it.
     */
    config: Readonly<BaseEnginePropertyConfig>;
    /**
     * **Live reference** to the engine's cached array for this entity — NOT a
     * copy. Reading is cheap; do not mutate it. When the config's `ResultType`
     * is `'simple'` these are plain objects rather than `BaseEntity` instances.
     */
    records: T[];
    /**
     * True when the config has no `Filter` — i.e. the cache holds the **entire**
     * entity set and can be treated as authoritative (safe for "show all" /
     * in-memory search). False when a `Filter` means it's only a subset.
     */
    unfiltered: boolean;
}

/**
 * BaseEngineRegistry is a central registry for tracking all BaseEngine instances.
 *
 * It provides:
 * - Registration and tracking of engine singletons
 * - Memory usage estimation across all engines
 * - Cross-engine data sharing coordination
 * - Bulk operations (refresh all, invalidate all)
 *
 * @example
 * ```typescript
 * // Register an engine (typically done automatically by BaseEngine)
 * BaseEngineRegistry.Instance.RegisterEngine(MyEngine.Instance);
 *
 * // Get memory stats
 * const stats = BaseEngineRegistry.Instance.GetMemoryStats();
 * console.log(`Total engines: ${stats.totalEngines}`);
 * console.log(`Total memory: ${(stats.totalEstimatedMemoryBytes / 1024 / 1024).toFixed(2)} MB`);
 * ```
 */
export class BaseEngineRegistry extends BaseSingleton<BaseEngineRegistry> {
    private static readonly MAX_NAME_COLLISIONS = 1000;
    private _engines: Map<string, EngineRegistrationInfo> = new Map();

    /**
     * Cache of estimated bytes per row for each entity type.
     * This avoids re-sampling the same entity type multiple times during a session.
     */
    private _entitySizeCache: Map<string, number> = new Map();

    /**
     * Tracks which engines have loaded which entities.
     * Key: entity name, Value: Set of engine class names
     */
    private _entityLoadTracking: Map<string, Set<string>> = new Map();

    /**
     * Tracks which engine instances have already recorded their entity loads.
     * Uses WeakSet so engine instances can be garbage collected when no longer in use.
     * This prevents false positive warnings when a subclass and base class share the same singleton.
     */
    private _recordedEngineInstances: WeakSet<object> = new WeakSet();

    /**
     * Returns the singleton instance of BaseEngineRegistry
     */
    public static get Instance(): BaseEngineRegistry {
        return super.getInstance<BaseEngineRegistry>();
    }

    protected constructor() {
        super();
        // Register this instance in the global store for TelemetryManager access
        // This allows TelemetryAnalyzers to query loaded entities without circular dependencies
        const g = GetGlobalObjectStore();
        if (g) {
            g.__MJ_ENGINE_REGISTRY__ = {
                GetEntityLoadTracking: () => this.GetEntityLoadTrackingMap(),
                GetEnginesLoadingEntity: (entityName: string) => this.GetEnginesLoadingEntity(entityName)
            };
        }
    }

    /**
     * Returns the entity load tracking data as a Map suitable for TelemetryAnalyzerContext.
     * Key: entity name, Value: array of engine class names that have loaded this entity.
     */
    public GetEntityLoadTrackingMap(): Map<string, string[]> {
        const result = new Map<string, string[]>();
        for (const [entityName, engines] of this._entityLoadTracking) {
            result.set(entityName, Array.from(engines));
        }
        return result;
    }

    /**
     * Register an engine instance with the registry.
     * This is typically called automatically by BaseEngine during Config().
     *
     * @param engine - The engine instance to register
     * @param className - Optional class name override (uses constructor name by default)
     */
    public RegisterEngine(engine: unknown, className?: string): void {
        const name = className || this.registrationKeyFor(engine as object);

        const existingInfo = this._engines.get(name);
        if (existingInfo) {
            // Update existing registration
            existingInfo.instance = engine;
            existingInfo.lastLoadedAt = new Date();
            existingInfo.isLoaded = this.checkEngineLoaded(engine);
            // NOTE: Memory/item counts are computed lazily in GetMemoryStats() to avoid
            // blocking during registration. Don't compute them here.
        } else {
            // New registration - use placeholder values, computed lazily in GetMemoryStats()
            this._engines.set(name, {
                className: name,
                instance: engine,
                registeredAt: new Date(),
                lastLoadedAt: this.checkEngineLoaded(engine) ? new Date() : null,
                isLoaded: this.checkEngineLoaded(engine),
                estimatedMemoryBytes: 0, // Computed lazily
                itemCount: 0 // Computed lazily
            });
        }
    }

    /**
     * Resolves the registry key for an engine instance. Returns the engine's existing key if
     * already registered, otherwise allocates the first unused `Name` or `Name#N` slot.
     */
    private registrationKeyFor(engine: object): string {
        for (const [key, info] of this._engines) {
            if (info.instance === engine) {
                return key;
            }
        }
        const name = GetClassName(engine.constructor);
        for (let n = 1; n <= BaseEngineRegistry.MAX_NAME_COLLISIONS; n++) {
            const key = n === 1 ? name : `${name}#${n}`;
            if (!this._engines.has(key)) {
                return key;
            }
        }
        throw new Error(`BaseEngineRegistry: more than ${BaseEngineRegistry.MAX_NAME_COLLISIONS} engine classes share the name '${name}'`);
    }

    /**
     * Returns the registry key currently assigned to the exact engine instance, or null if not registered.
     */
    public GetRegistrationKey(engine: unknown): string | null {
        for (const [key, info] of this._engines) {
            if (info.instance === engine) {
                return key;
            }
        }
        return null;
    }

    /**
     * Unregister an engine instance from the registry.
     *
     * @param engine - The engine instance to unregister
     */
    public UnregisterEngine(engine: unknown): void {
        for (const [k, v] of this._engines) {
            if (v.instance === engine) {
                this._engines.delete(k);
            }
        }
    }

    /**
     * Get a registered engine by class name
     *
     * @param className - The class name of the engine
     * @returns The engine instance or null if not found
     */
    public GetEngine<T>(className: string): T | null {
        const info = this._engines.get(className);
        return info ? (info.instance as T) : null;
    }

    /**
     * Get all registered engines
     *
     * @returns Array of all registered engine instances
     */
    public GetAllEngines(): unknown[] {
        return Array.from(this._engines.values()).map(info => info.instance);
    }

    /**
     * Get registration info for a specific engine
     *
     * @param className - The class name of the engine
     * @returns The registration info or null if not found
     */
    public GetEngineInfo(className: string): EngineRegistrationInfo | null {
        return this._engines.get(className) || null;
    }

    /**
     * Get memory statistics for all registered engines
     *
     * @returns Memory statistics object
     */
    public GetMemoryStats(): EngineMemoryStats {
        // Update all engine stats first
        for (const info of this._engines.values()) {
            info.isLoaded = this.checkEngineLoaded(info.instance);
            info.estimatedMemoryBytes = this.estimateEngineMemory(info.instance);
            info.itemCount = this.countEngineItems(info.instance);
        }

        const engineStats = Array.from(this._engines.values());

        return {
            totalEngines: engineStats.length,
            loadedEngines: engineStats.filter(e => e.isLoaded).length,
            totalEstimatedMemoryBytes: engineStats.reduce((sum, e) => sum + e.estimatedMemoryBytes, 0),
            engineStats: engineStats.map(e => ({ ...e })) // Return copies
        };
    }

    /**
     * Refresh all loaded engines
     *
     * @returns Number of engines refreshed
     */
    public async RefreshAllEngines(): Promise<number> {
        const snapshot = Array.from(this._engines.entries());
        let refreshed = 0;

        for (const [name, info] of snapshot) {
            if (this.checkEngineLoaded(info.instance) && this.hasRefreshMethod(info.instance)) {
                try {
                    await (info.instance as { RefreshAllItems: () => Promise<void> }).RefreshAllItems();
                    const currentInfo = this._engines.get(name);
                    if (currentInfo && currentInfo.instance === info.instance) {
                        currentInfo.lastLoadedAt = new Date();
                        currentInfo.isLoaded = this.checkEngineLoaded(info.instance);
                        currentInfo.estimatedMemoryBytes = this.estimateEngineMemory(info.instance);
                        currentInfo.itemCount = this.countEngineItems(info.instance);
                    }
                    refreshed++;
                } catch (error) {
                    LogError(`Failed to refresh engine ${name}: ${error}`);
                }
            }
        }

        return refreshed;
    }

    /**
     * Notify the registry that an engine has been loaded/configured
     *
     * @param engine - The engine that was loaded
     */
    public NotifyEngineLoaded(engine: unknown): void {
        const name = this.registrationKeyFor(engine as object);
        const info = this._engines.get(name);
        if (info) {
            info.lastLoadedAt = new Date();
            info.isLoaded = true;
            // NOTE: Memory/item counts are computed lazily in GetMemoryStats() to avoid
            // blocking during engine load. Don't compute them here.
        } else {
            // Auto-register if not already registered
            this.RegisterEngine(engine);
        }
    }

    /**
     * Get a list of all engine class names
     */
    public GetEngineNames(): string[] {
        return Array.from(this._engines.keys());
    }

    /**
     * Check if an engine is registered
     */
    public IsRegistered(className: string): boolean {
        return this._engines.has(className);
    }

    /**
     * Clear all registrations (use with caution, primarily for testing)
     */
    public Reset(): void {
        this._engines.clear();
        this._entitySizeCache.clear();
        this._entityLoadTracking.clear();
        this._recordedEngineInstances = new WeakSet();
    }

    /**
     * Check if an engine is loaded by looking for a 'Loaded' property
     */
    private checkEngineLoaded(engine: unknown): boolean {
        if (engine && typeof engine === 'object' && 'Loaded' in engine) {
            return Boolean((engine as { Loaded: boolean }).Loaded);
        }
        return false;
    }

    /**
     * True when a specific property on a `BaseEngine` has already finished `HandleSingleViewResult`
     * with `loadedSuccessfully === true` (and was not permission-denied), even if other properties
     * on the same engine are still loading.
     */
    private checkEnginePropertyLoaded(engineObj: Record<string, unknown>, propertyName: string | undefined): boolean {
        if (!propertyName) return false;
        const isPropertyLoaded = engineObj['IsPropertyLoaded'];
        if (typeof isPropertyLoaded === 'function') {
            return Boolean(isPropertyLoaded.call(engineObj, propertyName));
        }
        return false;
    }

    /**
     * An engine's property configs, without copying them where the engine allows it. A
     * `BaseEngine` exposes its own array as `ReadonlyConfigs`; its `Configs` getter deep-copies on
     * every read. An engine that doesn't extend `BaseEngine` is read through `Configs`.
     *
     * @returns The configs, or null when the engine declares none.
     */
    private readEngineConfigs(engineObj: Record<string, unknown>): ReadonlyArray<Readonly<BaseEnginePropertyConfig>> | null {
        const own = engineObj['ReadonlyConfigs'];
        if (Array.isArray(own)) {
            return own;
        }
        const copy = engineObj['Configs'];
        return Array.isArray(copy) ? copy : null;
    }

    /**
     * Check if an engine has a RefreshAllItems method
     */
    private hasRefreshMethod(engine: unknown): boolean {
        return engine &&
               typeof engine === 'object' &&
               'RefreshAllItems' in engine &&
               typeof (engine as { RefreshAllItems: unknown }).RefreshAllItems === 'function';
    }

    /**
     * Estimate memory usage of an engine by examining its data properties
     */
    private estimateEngineMemory(engine: unknown): number {
        if (!engine || typeof engine !== 'object') return 0;

        let totalBytes = 0;

        // Check for _dataMap (BaseEngine pattern)
        const engineObj = engine as Record<string, unknown>;
        if ('_dataMap' in engineObj) {
            const dataMap = engineObj._dataMap as Map<string, { data: unknown[] }>;
            if (dataMap && dataMap instanceof Map) {
                for (const value of dataMap.values()) {
                    if (value && Array.isArray(value.data)) {
                        totalBytes += this.estimateArraySize(value.data);
                    }
                }
            }
        }

        // Check for Configs (BaseEngine pattern)
        if ('Configs' in engineObj && Array.isArray(engineObj.Configs)) {
            const configs = engineObj.Configs as Array<{ PropertyName: string }>;
            for (const config of configs) {
                const propName = config.PropertyName;
                if (propName && propName in engineObj) {
                    const propValue = engineObj[propName];
                    if (Array.isArray(propValue)) {
                        totalBytes += this.estimateArraySize(propValue);
                    }
                }
            }
        }

        return totalBytes;
    }

    /**
     * Count the number of data items in an engine
     */
    private countEngineItems(engine: unknown): number {
        if (!engine || typeof engine !== 'object') return 0;

        let totalItems = 0;
        const engineObj = engine as Record<string, unknown>;

        // Check for _dataMap (BaseEngine pattern)
        if ('_dataMap' in engineObj) {
            const dataMap = engineObj._dataMap as Map<string, { data: unknown[] }>;
            if (dataMap && dataMap instanceof Map) {
                for (const value of dataMap.values()) {
                    if (value && Array.isArray(value.data)) {
                        totalItems += value.data.length;
                    }
                }
            }
        }

        return totalItems;
    }

    /**
     * Default bytes per row when we can't sample (fallback)
     */
    private static readonly DEFAULT_BYTES_PER_ROW = 500;

    /**
     * Estimate the size of an array in bytes by sampling the first row.
     * Uses a cache to avoid re-sampling the same entity type multiple times.
     */
    private estimateArraySize(arr: unknown[]): number {
        if (arr.length === 0) return 0;

        const firstItem = arr[0];
        const bytesPerRow = this.getBytesPerRow(firstItem);
        return arr.length * bytesPerRow;
    }

    /**
     * Get the estimated bytes per row for an item, using cache when possible.
     */
    private getBytesPerRow(item: unknown): number {
        if (!item || typeof item !== 'object') {
            return BaseEngineRegistry.DEFAULT_BYTES_PER_ROW;
        }

        // Try to get entity name for caching
        let entityName: string | null = null;
        if (item instanceof BaseEntity) {
            entityName = item.EntityInfo?.Name || null;
        }

        // Check cache first
        if (entityName && this._entitySizeCache.has(entityName)) {
            return this._entitySizeCache.get(entityName)!;
        }

        // Sample this item to estimate size
        const estimatedSize = this.sampleItemSize(item);

        // Cache the result if we have an entity name
        if (entityName) {
            this._entitySizeCache.set(entityName, estimatedSize);
        }

        return estimatedSize;
    }

    /**
     * Sample a single item to estimate its size in bytes.
     * For BaseEntity objects, uses GetAll() to get plain field values.
     */
    private sampleItemSize(item: unknown): number {
        if (!item || typeof item !== 'object') {
            return BaseEngineRegistry.DEFAULT_BYTES_PER_ROW;
        }

        try {
            // Get plain object representation
            let obj: Record<string, unknown>;
            if (item instanceof BaseEntity) {
                obj = item.GetAll();
            } else {
                obj = item as Record<string, unknown>;
            }

            // Sum up the size of all values
            let totalBytes = 0;
            for (const key of Object.keys(obj)) {
                // Key name size (UTF-16)
                totalBytes += key.length * 2;
                // Value size
                totalBytes += this.estimateValueSize(obj[key]);
            }

            // Minimum of 100 bytes per object for overhead
            return Math.max(totalBytes, 100);
        } catch {
            return BaseEngineRegistry.DEFAULT_BYTES_PER_ROW;
        }
    }

    /**
     * Estimate the size of a single value in bytes.
     */
    private estimateValueSize(value: unknown): number {
        if (value === null || value === undefined) {
            return 8;
        }

        switch (typeof value) {
            case 'string':
                return (value as string).length * 2; // UTF-16
            case 'number':
                return 8;
            case 'boolean':
                return 4;
            case 'object':
                if (value instanceof Date) {
                    return 8;
                }
                // For nested objects/arrays, use a rough estimate
                return 50;
            default:
                return 8;
        }
    }

    /**
     * Clear the entity size cache (useful if schema changes)
     */
    public ClearSizeCache(): void {
        this._entitySizeCache.clear();
    }

    // ========================================================================
    // ENTITY LOAD TRACKING - Detects redundant loading across engines
    // ========================================================================

    /**
     * Records that an engine has loaded a specific entity.
     * If another engine has already loaded this entity, a warning is queued.
     *
     * @param engineClassName - The class name of the engine loading the entity
     * @param entityName - The name of the entity being loaded
     */
    public RecordEntityLoad(engineClassName: string, entityName: string): void {
        if (!this._entityLoadTracking.has(entityName)) {
            this._entityLoadTracking.set(entityName, new Set());
        }

        const engines = this._entityLoadTracking.get(entityName)!;
        engines.add(engineClassName);

        // If 2+ engines have loaded this entity, emit a warning
        if (engines.size >= 2) {
            WarningManager.Instance.RecordRedundantLoadWarning(
                entityName,
                Array.from(engines)
            );
        }
    }

    /**
     * Records that an engine has loaded multiple entities.
     * Convenience method for batch recording.
     * Uses instance identity to prevent false positives when a subclass and base class
     * share the same singleton (e.g., AIEngine extends AIEngineBase).
     *
     * @param engine - The engine instance that loaded the entities
     * @param entityNames - Array of entity names being loaded
     */
    public RecordEntityLoads(engine: object, entityNames: string[]): void {
        // Skip if this exact instance has already recorded its entity loads
        // This prevents false positive warnings for inheritance hierarchies
        // where AIEngine.Instance === AIEngineBase.Instance (same singleton)
        if (this._recordedEngineInstances.has(engine)) {
            return;
        }
        this._recordedEngineInstances.add(engine);

        const engineClassName = this.registrationKeyFor(engine);
        for (const entityName of entityNames) {
            this.RecordEntityLoad(engineClassName, entityName);
        }
    }

    /**
     * Gets a list of engines that have loaded a specific entity.
     *
     * @param entityName - The name of the entity
     * @returns Array of engine class names that have loaded this entity
     */
    public GetEnginesLoadingEntity(entityName: string): string[] {
        const engines = this._entityLoadTracking.get(entityName);
        return engines ? Array.from(engines) : [];
    }

    /**
     * Gets all entities that have been loaded by multiple engines.
     *
     * @returns Map of entity name to array of engine class names
     */
    public GetRedundantlyLoadedEntities(): Map<string, string[]> {
        const result = new Map<string, string[]>();
        for (const [entityName, engines] of this._entityLoadTracking) {
            if (engines.size >= 2) {
                result.set(entityName, Array.from(engines));
            }
        }
        return result;
    }

    /**
     * Clears entity load tracking data.
     * Useful for testing or when engines are being reconfigured.
     */
    public ClearEntityLoadTracking(): void {
        this._entityLoadTracking.clear();
        this._recordedEngineInstances = new WeakSet();
    }

    // ========================================================================
    // CACHED-ENTITY REVERSE LOOKUP — "is this entity already in a loaded engine?"
    // ========================================================================

    /**
     * Find every **loaded** engine that caches the given entity, returning each
     * match's engine + the full property config that produced it + a **live
     * pointer to the cached array** — so a single call tells you whether you can
     * serve a lookup from memory (instead of hitting the database) and gives you
     * the data without a second call.
     *
     * Matches are ordered **unfiltered-first**: a config with no `Filter` holds
     * the complete entity set and is the authoritative cache to prefer (e.g. for
     * "show all rows on focus" or in-memory search); filtered caches (a subset)
     * come after. When more than one engine caches the entity you get them all,
     * so callers can pick the right one (e.g. by `engineClassName` or by
     * inspecting `config`).
     *
     * Typical use (1-liner intent):
     * ```typescript
     * const hit = BaseEngineRegistry.Instance.FindCachedEntity<UserInfo>('Users', { unfilteredOnly: true })[0];
     * if (hit) {
     *   // Small/static entity already fully in memory — search/sort it locally, no DB call.
     *   const matches = hit.records.filter(u => u.Name.toLowerCase().includes(q));
     * } else {
     *   // Not cached unfiltered → fall back to a normal RunView against the DB.
     * }
     * ```
     *
     * Notes:
     * - Only **loaded** data is considered (a registered-but-not-yet-loaded
     *   engine has no data to offer). A `BaseEngine` is asked per property via
     *   `IsPropertyLoaded`, so a property that failed or was skipped for lack of
     *   Read permission is never returned, even when the engine is `Loaded`.
     * - The returned `records` is the engine's *live* array — read it, don't
     *   mutate it. For `'simple'` configs the rows are plain objects, not
     *   `BaseEntity` instances (check `config.ResultType` if you need ORM rows).
     * - A `BaseEngine`'s configs are read through `ReadonlyConfigs`, without the
     *   copy `Configs` makes, so `config` is the engine's own object. This runs for
     *   every record an IsA parent with an opted-in `SubtypeSelector` loads.
     *
     * @param entityName     Entity to look up (case-insensitive, whitespace-trimmed).
     * @param options.unfilteredOnly  When true, omit any cache that has a `Filter`
     *                                 (i.e. only return full-set caches). Default false.
     * @returns Matches (unfiltered first); empty array when no loaded engine caches it.
     */
    public FindCachedEntity<T extends BaseEntity = BaseEntity>(
        entityName: string,
        options?: { unfilteredOnly?: boolean }
    ): CachedEntityMatch<T>[] {
        const target = (entityName ?? '').trim().toLowerCase();
        if (!target) return [];

        const matches: CachedEntityMatch<T>[] = [];

        for (const [className, info] of this._engines) {
            const engine = info.instance;
            if (!engine || typeof engine !== 'object') continue;
            const engineLoaded = this.checkEngineLoaded(engine);

            const engineObj = engine as Record<string, unknown>;
            const configs = this.readEngineConfigs(engineObj);
            if (!configs) continue;
            // An engine that tracks per-property load state is the authority on each property, even
            // once the engine as a whole is Loaded: a config skipped for lack of Read permission (or
            // one whose load failed) holds `[]`, which must never be served as the full table.
            const tracksPropertyState = typeof engineObj['IsPropertyLoaded'] === 'function';

            const dataMap = engineObj['_dataMap'] instanceof Map
                ? (engineObj['_dataMap'] as Map<string, { loadedConfig?: Readonly<BaseEnginePropertyConfig> }>)
                : null;

            for (const cfg of configs) {
                const hasData = tracksPropertyState
                    ? this.checkEnginePropertyLoaded(engineObj, cfg.PropertyName)
                    : engineLoaded;
                if (!hasData) continue;

                const effectiveCfg = (cfg.PropertyName ? dataMap?.get(cfg.PropertyName)?.loadedConfig : undefined) ?? cfg;

                // Only entity configs (Type defaults to 'entity') with a matching EntityName.
                if ((effectiveCfg.Type ?? 'entity') !== 'entity') continue;
                if (!effectiveCfg.EntityName || effectiveCfg.EntityName.trim().toLowerCase() !== target) continue;

                const records = cfg.PropertyName ? engineObj[cfg.PropertyName] : undefined;
                if (!Array.isArray(records)) continue;

                const hasFilter =
                    typeof effectiveCfg.Filter === 'string'
                        ? effectiveCfg.Filter.trim().length > 0
                        : effectiveCfg.Filter != null &&
                          !(effectiveCfg.Filter instanceof CompositeFilter
                              ? effectiveCfg.Filter
                              : CompositeFilter.FromDescriptor(effectiveCfg.Filter)
                          ).IsEmpty;
                const unfiltered = !hasFilter
                    && (!effectiveCfg.AlternateBaseView || effectiveCfg.AlternateBaseView.trim().length === 0);
                if (options?.unfilteredOnly && !unfiltered) continue;

                matches.push({
                    engineClassName: className,
                    engine,
                    config: effectiveCfg,
                    records: records as T[],
                    unfiltered,
                });
            }
        }

        // Unfiltered caches first (authoritative full sets), then filtered subsets.
        matches.sort((a, b) => (a.unfiltered === b.unfiltered ? 0 : a.unfiltered ? -1 : 1));
        return matches;
    }

    /**
     * Convenience wrapper over {@link FindCachedEntity} that returns just the
     * **best** cached array for an entity (unfiltered preferred), or `null` when
     * no loaded engine caches it. Use this for the common "if it's already in
     * memory, use it; otherwise go to the DB" check.
     *
     * ```typescript
     * const rows = BaseEngineRegistry.Instance.TryGetCachedRecords<UserInfo>('Users', { unfilteredOnly: true });
     * if (rows) { /* serve from memory *\/ } else { /* RunView fallback *\/ }
     * ```
     *
     * @param entityName     Entity to look up (case-insensitive, trimmed).
     * @param options.unfilteredOnly  Require a full-set (no-`Filter`) cache. Default false.
     * @returns The live cached array, or null if not cached (per the options).
     */
    /**
     * Names the engines that **declare** a cache for an entity, whether or not they are loaded yet.
     *
     * {@link FindCachedEntity} deliberately only returns loaded engines, because only those have
     * data. That makes two very different situations indistinguishable to a caller: no engine
     * anywhere caches this entity (a design error), versus the engine that does exists but has not
     * been configured yet (an ordering problem). This method separates them, so a failure can say
     * which one it is and what to do about it.
     *
     * @param entityName - The entity to look for.
     * @returns Class names of every registered engine declaring an entity config for it, loaded or
     *          not. Empty when nothing anywhere caches the entity.
     */
    public FindEnginesDeclaringEntity(entityName: string): string[] {
        const target = (entityName ?? '').trim().toLowerCase();
        if (!target) return [];

        const names: string[] = [];
        for (const [className, info] of this._engines) {
            const engine = info.instance;
            if (!engine || typeof engine !== 'object') continue;
            const configs = (engine as Record<string, unknown>)['Configs'];
            if (!Array.isArray(configs)) continue;
            const declares = (configs as BaseEnginePropertyConfig[]).some(
                cfg => (cfg.Type ?? 'entity') === 'entity' && cfg.EntityName?.trim().toLowerCase() === target,
            );
            if (declares) {
                names.push(className);
            }
        }
        return names;
    }

    public TryGetCachedRecords<T extends BaseEntity = BaseEntity>(
        entityName: string,
        options?: { unfilteredOnly?: boolean }
    ): T[] | null {
        const found = this.FindCachedEntity<T>(entityName, options);
        return found.length > 0 ? found[0].records : null;
    }
}
