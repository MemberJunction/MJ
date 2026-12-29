/**
 * @fileoverview AgentDataPreloader handles preloading of data sources for AI agents.
 *
 * This module provides a singleton service that loads data from RunView or RunQuery
 * sources as configured in AIAgentDataSource metadata. The preloaded data is injected
 * into the agent's data parameter for use in Nunjucks templates without requiring
 * custom application code or action calls.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 2.109.0
 */

import { AIEngine } from '@memberjunction/aiengine';
import { CODE_FALLBACK_LIMITS, EntityInfo, EntityPermissionType, IMetadataProvider, IRunQueryProvider, IRunViewProvider, IsVerboseLoggingEnabled, LimitsConfigResolver, LogError, LogStatusEx, Metadata, ProjectEntityValueRowsForUser, RunQuery, RunQueryParams, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { UUIDsEqual, BaseSingleton, UserScopedCacheKey, MJLruCache } from '@memberjunction/global';
import { MJAIAgentDataSourceEntity, QueryEngine } from '@memberjunction/core-entities'; 
import _ from 'lodash';

/**
 * Details about a data source that failed to load
 */
export interface FailedDataSource {
    /** Name of the data source that failed */
    name: string;
    /** Entity name if applicable (for RunView sources) */
    entityName?: string;
    /** Error message describing the failure */
    errorMessage: string;
}

/**
 * Result structure for preloaded data organized by destination
 */
export interface PreloadedDataResult {
    data: Record<string, unknown>;
    context: Record<string, unknown>;
    payload: Record<string, unknown>;
    /** Names of sources that loaded successfully */
    loadedSources: string[];
    /** Sources that failed to load, with error details */
    failedSources: FailedDataSource[];
}

/**
 * Cache entry for preloaded data
 */
interface CacheEntry {
    data: unknown;
    timestamp: Date;
    timeoutSeconds: number;
}

/**
 * Singleton service for preloading agent data sources.
 *
 * This class handles loading data from RunView or RunQuery sources as configured
 * in AIAgentDataSource metadata. Supports three cache policies:
 * - None: No caching, data is loaded fresh every time
 * - PerRun: Data is cached for the duration of a single agent run
 * - PerAgent: Data is cached with a TTL across runs of the agent, separately for each user,
 *   because the rows were loaded under that user's permissions
 *
 * @class AgentDataPreloader
 * @example
 * ```typescript
 * const preloader = AgentDataPreloader.Instance;
 * const data = await preloader.PreloadAgentData(agentId, contextUser);
 * // data = { ALL_ENTITIES: [...], MODEL_LIST: [...] }
 * ```
 */
/**
 * Maximum number of data sources to resolve concurrently for a single agent.
 * Prevents a runaway agent with many data sources from saturating the DB pool.
 */
const PRELOAD_CONCURRENCY_LIMIT = 10;

function asRunViewProvider(provider?: IMetadataProvider): IRunViewProvider | null {
    if (provider && 'RunView' in provider && typeof (provider as IMetadataProvider & IRunViewProvider).RunView === 'function') {
        return provider as IMetadataProvider & IRunViewProvider;
    }
    return null;
}

function asRunQueryProvider(provider?: IMetadataProvider): IRunQueryProvider | null {
    if (provider && 'RunQuery' in provider && typeof (provider as IMetadataProvider & IRunQueryProvider).RunQuery === 'function') {
        return provider as IMetadataProvider & IRunQueryProvider;
    }
    return null;
}

export class AgentDataPreloader extends BaseSingleton<AgentDataPreloader> {
    /**
     * Per-agent cache, keyed by agent, data source and user. Each entry carries its own
     * data-source-specific TTL (checked on read); the LRU cap bounds total entries so
     * expired-but-never-re-read keys cannot accumulate (one entry per user x agent x source).
     */
    private _perAgentCache: MJLruCache<string, CacheEntry> = new MJLruCache<string, CacheEntry>({
        maxSize: LimitsConfigResolver.Resolve().Limits.Tuning.MaxPerAgentCacheEntries
    });

    /** Upper bound on cached per-agent datasets before least-recently-used eviction. */
    public static readonly MAX_PER_AGENT_CACHE_ENTRIES = CODE_FALLBACK_LIMITS.Tuning.MaxPerAgentCacheEntries;

    /**
     * Per-run cache (scoped to a single run ID)
     */
    private _perRunCache: Map<string, Map<string, unknown>> = new Map();

    public constructor() {
        super();
    }

    /**
     * Gets the singleton instance of AgentDataPreloader
     */
    public static get Instance(): AgentDataPreloader {
        return AgentDataPreloader.getInstance<AgentDataPreloader>();
    }

    /**
     * Preloads all active data sources for an agent.
     *
     * This method loads all active AIAgentDataSource records for the specified agent,
     * executes them in order, and returns preloaded data organized by destination type.
     *
     * @param {string} agentId - The ID of the agent to preload data for
     * @param {UserInfo} contextUser - The user context for data access permissions
     * @param {string} [runId] - Optional run ID for PerRun cache scoping
     *
     * @returns {Promise<PreloadedDataResult>} Object with preloaded data separated by destination
     *
     * @example
     * ```typescript
     * const result = await AgentDataPreloader.Instance.PreloadAgentData(
     *   'agent-id-123',
     *   contextUser,
     *   'run-id-456'
     * );
     * // Returns: {
     * //   data: { ALL_ENTITIES: [...] },
     * //   context: { API_CONFIG: {...} },
     * //   payload: { customer: {...} }
     * // }
     * ```
     */
    public async PreloadAgentData(
        agentId: string,
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<PreloadedDataResult> {
        try {
            LogStatusEx({
                message: `AgentDataPreloader: Loading data sources for agent ${agentId}`,
                verboseOnly: true,
                isVerboseEnabled: IsVerboseLoggingEnabled
            });

            // Load data source definitions
            const dataSources = await this.loadDataSourcesForAgent(agentId, contextUser, provider);

            if (dataSources.length === 0) {
                LogStatusEx({
                    message: `AgentDataPreloader: No data sources found for agent ${agentId}`,
                    verboseOnly: true,
                    isVerboseEnabled: IsVerboseLoggingEnabled
                });
                return { data: {}, context: {}, payload: {}, loadedSources: [], failedSources: [] };
            }

            const result: PreloadedDataResult = {
                data: {},
                context: {},
                payload: {},
                loadedSources: [],
                failedSources: []
            };

            // Execute data sources in parallel with a bounded concurrency cap so a
            // long list of sources can't saturate the DB connection pool.
            const preloadedResults = await this.resolveDataSources(dataSources, contextUser, runId, provider);

            for (const item of preloadedResults) {
                if (item.success) {
                    const { source, sourceData, path } = item;
                    // Set data in the appropriate destination
                    switch (source.DestinationType) {
                        case 'Data':
                            _.set(result.data, path, sourceData);
                            break;
                        case 'Context':
                            _.set(result.context, path, sourceData);
                            break;
                        case 'Payload':
                            _.set(result.payload, path, sourceData);
                            break;
                        default:
                            result.failedSources.push({
                                name: source.Name,
                                entityName: source.EntityName || undefined,
                                errorMessage: `Unknown destination type '${source.DestinationType}'`
                            });
                            LogError(`Unknown destination type '${source.DestinationType}' for data source '${source.Name}'`);
                            continue;
                    }

                    result.loadedSources.push(source.Name);
                    LogStatusEx({
                        message: `AgentDataPreloader: Loaded '${source.Name}' → ${source.DestinationType}${path !== source.Name ? `.${path}` : ''} for agent ${agentId}`,
                        verboseOnly: true,
                        isVerboseEnabled: IsVerboseLoggingEnabled
                    });
                } else if (item.success === false) {
                    const source = item.source;
                    const error = item.error;
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                    result.failedSources.push({
                        name: source.Name,
                        entityName: source.EntityName || undefined,
                        errorMessage
                    });
                    LogError(`Failed to preload data source '${source.Name}' for agent ${agentId}: ${errorMessage}`, undefined, error);
                }
            }

            return result;

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            LogError(`Failed to preload agent data for ${agentId}: ${errorMessage}`, undefined, error);
            // Return empty objects instead of throwing - agent can still run without preloaded data
            return { data: {}, context: {}, payload: {}, loadedSources: [], failedSources: [{ name: '*', errorMessage }] };
        }
    }

    /**
     * Clears per-run cache for a specific run ID.
     * Should be called when an agent run completes.
     *
     * @param {string} runId - The run ID to clear cache for
     */
    public ClearRunCache(runId: string): void {
        this._perRunCache.delete(runId);
        LogStatusEx({
            message: `AgentDataPreloader: Cleared per-run cache for run ${runId}`,
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled
        });
    }

    /** @deprecated Use {@link ClearRunCache}. */
    public clearRunCache(runId: string): void {
        return this.ClearRunCache(runId);
    }

    /**
     * Clears all per-agent cached data.
     * Can be called to force refresh of global cached data.
     */
    public ClearAgentCache(): void {
        this._perAgentCache.Clear();
        LogStatusEx({
            message: `AgentDataPreloader: Cleared all per-agent cache`,
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled
        });
    }

    /** @deprecated Use {@link ClearAgentCache}. */
    public clearAgentCache(): void {
        return this.ClearAgentCache();
    }

    /**
     * Resolves all data sources with bounded concurrency, preserving input order
     * in the returned result array. Each item is wrapped so the caller can
     * distinguish success from failure without try/catch noise.
     *
     * @private
     */
    private async resolveDataSources(
        dataSources: MJAIAgentDataSourceEntity[],
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<Array<
        | { success: true; source: MJAIAgentDataSourceEntity; sourceData: unknown; path: string }
        | { success: false; source: MJAIAgentDataSourceEntity; error: unknown }
    >> {
        if (dataSources.length === 0) return [];
        const limit = Math.max(1, Math.min(PRELOAD_CONCURRENCY_LIMIT, dataSources.length));
        const results: Array<
            | { success: true; source: MJAIAgentDataSourceEntity; sourceData: unknown; path: string }
            | { success: false; source: MJAIAgentDataSourceEntity; error: unknown }
        > = new Array(dataSources.length);
        let cursor = 0;
        const runners: Promise<void>[] = [];
        for (let i = 0; i < limit; i++) {
            runners.push((async () => {
                while (true) {
                    const idx = cursor++;
                    if (idx >= dataSources.length) return;
                    const source = dataSources[idx];
                    try {
                        const sourceData = await this.executeDataSource(source, contextUser, runId, provider);
                        results[idx] = {
                            success: true as const,
                            source,
                            sourceData,
                            path: source.DestinationPath || source.Name
                        };
                    } catch (error) {
                        results[idx] = { success: false as const, source, error };
                    }
                }
            })());
        }
        await Promise.all(runners);
        return results;
    }

    /**
     * Loads AIAgentDataSource entities for a specific agent.
     *
     * @private
     */
    private async loadDataSourcesForAgent(
        agentId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJAIAgentDataSourceEntity[]> {
        // Ensure AIEngine is configured
        await AIEngine.Instance.Config(false, contextUser, provider);
        const data = AIEngine.Instance.AgentDataSources.filter(ads => UUIDsEqual(ads.AgentID, agentId) && ads.Status === 'Active');
        const sortedData = data.sort((a, b) => {
            if (a.ExecutionOrder === b.ExecutionOrder) {
                return a.Name.localeCompare(b.Name);
            }
            return (a.ExecutionOrder || 0) - (b.ExecutionOrder || 0);
        });

        return sortedData;
    }

    /**
     * Executes a single data source and returns the data.
     * Handles caching based on the source's CachePolicy.
     *
     * @private
     */
    private async executeDataSource(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<unknown> {
        // Check cache first
        const cachedData = this.getCachedData(source, contextUser, runId);
        if (cachedData !== null) {
            LogStatusEx({
                message: `AgentDataPreloader: Using cached data for '${source.Name}'`,
                verboseOnly: true,
                isVerboseEnabled: IsVerboseLoggingEnabled
            });
            return cachedData;
        }

        // Load data based on source type
        let data: unknown;

        if (source.SourceType === 'RunView') {
            data = await this.executeRunView(source, contextUser, provider);
        } else if (source.SourceType === 'RunQuery') {
            data = await this.executeRunQuery(source, contextUser, provider);
        } else {
            throw new Error(`Unknown source type: ${source.SourceType}`);
        }

        // Cache the data if policy dictates
        this.cacheData(source, data, contextUser, runId);

        return data;
    }

    /**
     * Executes a RunView data source.
     *
     * @private
     */
    private async executeRunView(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<unknown> {
        if (!source.EntityName) {
            throw new Error(`RunView data source '${source.Name}' missing EntityName`);
        }

        const md = provider ?? new Metadata();
        const entityInfo = md.EntityByName(source.EntityName);
        // Entity objects hold decrypted values, so an entity with a field the API may not decrypt is read as plain rows
        const returnsObjects = source.ResultType === 'entity_object' && !this.hidesEncryptedField(entityInfo);

        const params: RunViewParams = {
            EntityName: source.EntityName,
            ExtraFilter: source.ExtraFilter || undefined,
            OrderBy: source.OrderBy || undefined,
            MaxRows: source.MaxRows || undefined,
            ResultType: returnsObjects ? 'entity_object' : 'simple'
        };

        // Parse FieldsToRetrieve if provided
        let fieldsParseFailed = false;
        if (source.FieldsToRetrieve) {
            try {
                params.Fields = JSON.parse(source.FieldsToRetrieve);
            } catch (error) {
                fieldsParseFailed = true;
                LogError(`Failed to parse FieldsToRetrieve JSON for data source '${source.Name}': ${error.message}`);
            }
        }

        if (!fieldsParseFailed) {
            const cachedRows = this.tryExecuteCachedMetadataView(source, params.Fields, contextUser, provider);
            if (cachedRows !== null) {
                return cachedRows;
            }
        }

        const rv = new RunView(asRunViewProvider(provider));
        const result = await rv.RunView(params, contextUser);

        if (!result.Success) {
            throw new Error(`RunView failed: ${result.ErrorMessage}`);
        }

        if (returnsObjects) {
            return result.Results || [];
        }

        // Rows as the agent's user may receive them: encrypted fields follow the same API rule as the GraphQL resolvers
        const rows: Record<string, unknown>[] = result.Results || [];
        return ProjectEntityValueRowsForUser(md, entityInfo, rows, contextUser) ?? rows;
    }

    /** True when the entity, or one it extends, has an encrypted field the API may not decrypt. */
    private hidesEncryptedField(entityInfo: EntityInfo | undefined): boolean {
        if (!entityInfo) {
            return false;
        }
        return [entityInfo, ...(entityInfo.ParentChain ?? [])].some((e) => (e.EncryptedFields ?? []).some((f) => !f.AllowDecryptInAPI));
    }

    /**
     * Serves unfiltered, field-scoped `MJ: Entities` and `MJ: Query Categories` simple views
     * directly from in-memory metadata (`Metadata.Provider.Entities` or `QueryEngine.Instance.Categories`)
     * when the user has read permission and no RLS filter applies, avoiding SQL round-trips for
     * metadata already resident in memory. Returns `null` to fall back to standard `RunView`.
     */
    private tryExecuteCachedMetadataView(
        source: MJAIAgentDataSourceEntity,
        requestedFields: string[] | undefined,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Record<string, string | number | boolean | Date | null | undefined>[] | null {
        const entityKey = source.EntityName?.trim().toLowerCase();
        const isEntities = entityKey === 'mj: entities';
        const isQueryCategories = entityKey === 'mj: query categories';
        if (!isEntities && !isQueryCategories) {
            return null;
        }
        if ((source.ResultType && source.ResultType !== 'simple') || source.ExtraFilter || source.MaxRows) {
            return null;
        }
        if (!Array.isArray(requestedFields) || requestedFields.length === 0) {
            return null;
        }
        const orderBy = source.OrderBy?.trim() ?? '';
        if (orderBy.length > 0 && !/^\[?Name\]?(?:\s+(ASC|DESC))?$/i.test(orderBy)) {
            return null;
        }
        if (!contextUser || !Array.isArray(contextUser.UserRoles)) {
            return null;
        }

        const resolvedProvider = provider ?? Metadata.Provider;
        if (!resolvedProvider) {
            return null;
        }

        let targetMeta: EntityInfo | undefined;
        let records: ReadonlyArray<object> | undefined;
        if (isEntities) {
            targetMeta = resolvedProvider.EntityByName('MJ: Entities');
            records = resolvedProvider.Entities;
            if (!records || records.length === 0) {
                return null;
            }
        } else {
            if (!QueryEngine?.Instance?.Loaded || QueryEngine.Instance.ProviderToUse !== resolvedProvider) {
                return null;
            }
            targetMeta = resolvedProvider.EntityByName('MJ: Query Categories');
            records = QueryEngine.Instance.Categories;
        }

        if (!targetMeta || !records) {
            return null;
        }
        if (!targetMeta.GetUserPermisions(contextUser).CanRead) {
            return null;
        }
        if (
            !targetMeta.UserExemptFromRowLevelSecurity(contextUser, EntityPermissionType.Read) &&
            targetMeta.GetUserRowLevelSecurityInfo(contextUser, EntityPermissionType.Read).length > 0
        ) {
            return null;
        }

        if (isQueryCategories && Array.isArray(targetMeta.Fields) && targetMeta.Fields.length > 0) {
            const validFields = new Set(targetMeta.Fields.map((f) => f.Name));
            if (requestedFields.some((field) => typeof field !== 'string' || !validFields.has(field))) {
                return null;
            }
        }

        if (records.length === 0) {
            return [];
        }

        const sampleRecord = records[0];
        for (const field of requestedFields) {
            if (typeof field !== 'string' || !Reflect.has(sampleRecord, field)) {
                return null;
            }
            const sampleValue = Reflect.get(sampleRecord, field);
            if (
                sampleValue !== null &&
                sampleValue !== undefined &&
                typeof sampleValue !== 'string' &&
                typeof sampleValue !== 'number' &&
                typeof sampleValue !== 'boolean' &&
                !(sampleValue instanceof Date)
            ) {
                return null;
            }
        }

        const sortedRecords = orderBy.length > 0
            ? [...records].sort((a, b) => {
                const aName = String(Reflect.get(a, 'Name') ?? '');
                const bName = String(Reflect.get(b, 'Name') ?? '');
                const cmp = aName.localeCompare(bName);
                return /desc$/i.test(orderBy) ? -cmp : cmp;
            })
            : records;

        const rows: Record<string, string | number | boolean | Date | null | undefined>[] = sortedRecords.map((record) => {
            const row: Record<string, string | number | boolean | Date | null | undefined> = {};
            for (const field of requestedFields) {
                const value = Reflect.get(record, field);
                row[field] = value as string | number | boolean | Date | null | undefined;
            }
            return row;
        });

        return ProjectEntityValueRowsForUser(resolvedProvider, targetMeta, rows, contextUser) ?? rows;
    }

    /**
     * Executes a RunQuery data source.
     *
     * @private
     */
    private async executeRunQuery(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<unknown> {
        if (!source.QueryName) {
            throw new Error(`RunQuery data source '${source.Name}' missing QueryName`);
        }

        const params: RunQueryParams = {
            QueryName: source.QueryName,
            CategoryPath: source.CategoryPath || undefined,
            MaxRows: source.MaxRows || undefined
        };

        // Parse Parameters if provided
        if (source.Parameters) {
            try {
                params.Parameters = JSON.parse(source.Parameters);
            } catch (error) {
                LogError(`Failed to parse Parameters JSON for data source '${source.Name}': ${error.message}`);
            }
        }

        const rq = new RunQuery(asRunQueryProvider(provider));
        const result = await rq.RunQuery(params, contextUser);

        if (!result.Success) {
            throw new Error(`RunQuery failed: ${result.ErrorMessage}`);
        }

        return result.Results || [];
    }

    /**
     * Gets cached data if available and not expired.
     *
     * @private
     * @returns Cached data or null if not cached/expired
     */
    private getCachedData(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        runId?: string
    ): unknown | null {
        if (source.CachePolicy === 'None') {
            return null;
        }

        if (source.CachePolicy === 'PerRun' && runId) {
            const runCache = this._perRunCache.get(runId);
            if (runCache && runCache.has(source.Name)) {
                return runCache.get(source.Name);
            }
            return null;
        }

        if (source.CachePolicy === 'PerAgent') {
            const cacheKey = this.getPerAgentCacheKey(source, contextUser);
            if (cacheKey === null) {
                return null;
            }
            const entry = this._perAgentCache.Get(cacheKey);

            if (entry) {
                // Check if expired
                const now = new Date();
                const ageSeconds = (now.getTime() - entry.timestamp.getTime()) / 1000;

                if (ageSeconds < entry.timeoutSeconds) {
                    return entry.data;
                } else {
                    // Expired, remove from cache
                    this._perAgentCache.Delete(cacheKey);
                }
            }
            return null;
        }

        return null;
    }

    /**
     * Caches data based on the source's cache policy.
     *
     * @private
     */
    private cacheData(
        source: MJAIAgentDataSourceEntity,
        data: unknown,
        contextUser: UserInfo,
        runId?: string
    ): void {
        if (source.CachePolicy === 'None') {
            return;
        }

        if (source.CachePolicy === 'PerRun' && runId) {
            let runCache = this._perRunCache.get(runId);
            if (!runCache) {
                runCache = new Map();
                this._perRunCache.set(runId, runCache);
            }
            runCache.set(source.Name, data);
            return;
        }

        if (source.CachePolicy === 'PerAgent') {
            if (!source.CacheTimeoutSeconds || source.CacheTimeoutSeconds <= 0) {
                LogError(`PerAgent cache policy requires CacheTimeoutSeconds > 0 for data source '${source.Name}'`);
                return;
            }

            const cacheKey = this.getPerAgentCacheKey(source, contextUser);
            if (cacheKey === null) {
                return;
            }
            const entry: CacheEntry = {
                data,
                timestamp: new Date(),
                timeoutSeconds: source.CacheTimeoutSeconds
            };
            this._perAgentCache.Set(cacheKey, entry);
        }
    }

    /**
     * Generates a cache key for per-agent caching. The key includes the user, because the rows were
     * loaded under that user's row- and field-level permissions and must never be served to another
     * user. Returns null when there is no user, in which case the data is not cached.
     *
     * @private
     */
    private getPerAgentCacheKey(source: MJAIAgentDataSourceEntity, contextUser: UserInfo): string | null {
        return UserScopedCacheKey(contextUser?.ID, source.AgentID, source.Name);
    }
}

