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
import {
    BaseEntity,
    CODE_FALLBACK_LIMITS,
    IMetadataProvider,
    IRunQueryProvider,
    IRunViewProvider,
    IsVerboseLoggingEnabled,
    LimitsConfigResolver,
    LogError,
    LogStatusEx,
    Metadata,
    ProjectEntityValueRowsForUser,
    RunQuery,
    RunQueryParams,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { BaseSingleton, IsValidUUID, MJLruCache, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentDataSourceEntity } from '@memberjunction/core-entities';
import _ from 'lodash';

function isRunViewProvider(provider: IMetadataProvider | undefined): provider is IMetadataProvider & IRunViewProvider {
    return provider !== undefined && 'RunView' in provider && typeof provider.RunView === 'function';
}

function asRunViewProvider(provider?: IMetadataProvider): IRunViewProvider | null {
    return isRunViewProvider(provider) ? provider : null;
}

function isRunQueryProvider(provider: IMetadataProvider | undefined): provider is IMetadataProvider & IRunQueryProvider {
    return provider !== undefined && 'RunQuery' in provider && typeof provider.RunQuery === 'function';
}

function asRunQueryProvider(provider?: IMetadataProvider): IRunQueryProvider | null {
    return isRunQueryProvider(provider) ? provider : null;
}

function userScopedCacheKey(userId: string | null | undefined, ...parts: string[]): string | null {
    const trimmed = userId?.trim();
    if (!trimmed) return null;
    const normalizedUser = IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : trimmed;
    return [normalizedUser, ...parts].join('|');
}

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
    data: object[];
    timestamp: Date;
    timeoutSeconds: number;
}

/**
 * Maximum number of data sources to resolve concurrently for a single agent.
 * Prevents a runaway agent with many data sources from saturating the DB pool.
 */
const PRELOAD_CONCURRENCY_LIMIT = 10;

export class AgentDataPreloader extends BaseSingleton<AgentDataPreloader> {
    /** Per-agent cache scoped per metadata provider and acting user. */
    private agentCaches = new WeakMap<IMetadataProvider, MJLruCache<string, CacheEntry>>();

    /** Upper bound on cached per-agent datasets before least-recently-used eviction. */
    public static readonly MAX_PER_AGENT_CACHE_ENTRIES = CODE_FALLBACK_LIMITS.Tuning.MaxPerAgentCacheEntries;

    /** Per-run cache scoped to run ID, metadata provider, and acting user. */
    private _perRunCache = new Map<string, WeakMap<IMetadataProvider, Map<string, object[]>>>();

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
     */
    public async PreloadAgentData(
        agentId: string,
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<PreloadedDataResult> {
        try {
            this.requireUser(contextUser);
            const executionProvider = provider ?? Metadata.Provider;
            if (!executionProvider) throw new Error('Missing execution provider');

            LogStatusEx({
                message: `AgentDataPreloader: Loading data sources for agent ${agentId}`,
                verboseOnly: true,
                isVerboseEnabled: IsVerboseLoggingEnabled
            });

            const dataSources = await this.loadDataSourcesForAgent(agentId, contextUser, executionProvider);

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

            const preloadedResults = await this.resolveDataSources(dataSources, contextUser, runId, executionProvider);

            for (const item of preloadedResults) {
                if (item.success) {
                    const { source, sourceData, path: destPath } = item;
                    switch (source.DestinationType) {
                        case 'Data':
                            _.set(result.data, destPath, sourceData);
                            break;
                        case 'Context':
                            _.set(result.context, destPath, sourceData);
                            break;
                        case 'Payload':
                            _.set(result.payload, destPath, sourceData);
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
                        message: `AgentDataPreloader: Loaded '${source.Name}' → ${source.DestinationType}${destPath !== source.Name ? `.${destPath}` : ''} for agent ${agentId}`,
                        verboseOnly: true,
                        isVerboseEnabled: IsVerboseLoggingEnabled
                    });
                } else if (item.success === false) {
                    const { source, error } = item;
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
            return { data: {}, context: {}, payload: {}, loadedSources: [], failedSources: [{ name: '*', errorMessage }] };
        }
    }

    public ClearRunCache(runId: string): void {
        this._perRunCache.delete(this.runKey(runId));
        LogStatusEx({
            message: `AgentDataPreloader: Cleared per-run cache for run ${runId}`,
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled
        });
    }

    public clearRunCache(runId: string): void {
        this.ClearRunCache(runId);
    }

    public ClearAgentCache(): void {
        this.agentCaches = new WeakMap();
        LogStatusEx({
            message: 'AgentDataPreloader: Cleared all per-agent cache',
            verboseOnly: true,
            isVerboseEnabled: IsVerboseLoggingEnabled
        });
    }

    public clearAgentCache(): void {
        this.ClearAgentCache();
    }

    private async resolveDataSources(
        dataSources: MJAIAgentDataSourceEntity[],
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<Array<
        | { success: true; source: MJAIAgentDataSourceEntity; sourceData: object[]; path: string }
        | { success: false; source: MJAIAgentDataSourceEntity; error: unknown }
    >> {
        if (dataSources.length === 0) return [];
        const limit = Math.max(1, Math.min(PRELOAD_CONCURRENCY_LIMIT, dataSources.length));
        const results: Array<
            | { success: true; source: MJAIAgentDataSourceEntity; sourceData: object[]; path: string }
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

    private async loadDataSourcesForAgent(
        agentId: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<MJAIAgentDataSourceEntity[]> {
        await AIEngine.Instance.Config(false, contextUser, provider);
        const data = AIEngine.Instance.AgentDataSources.filter(ads => UUIDsEqual(ads.AgentID, agentId) && ads.Status === 'Active');
        return data.sort((a, b) => {
            if (a.ExecutionOrder === b.ExecutionOrder) {
                return a.Name.localeCompare(b.Name);
            }
            return (a.ExecutionOrder || 0) - (b.ExecutionOrder || 0);
        });
    }

    private async executeDataSource(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        runId?: string,
        provider?: IMetadataProvider
    ): Promise<object[]> {
        this.requireUser(contextUser);
        const executionProvider = provider ?? Metadata.Provider;
        const cache = executionProvider ? this.cacheFor(source, contextUser, executionProvider, runId) : undefined;
        const cachedData = cache?.read() ?? null;
        if (cachedData !== null) {
            LogStatusEx({
                message: `AgentDataPreloader: Using cached data for '${source.Name}'`,
                verboseOnly: true,
                isVerboseEnabled: IsVerboseLoggingEnabled
            });
            return structuredClone(cachedData);
        }

        let data: object[];
        if (source.SourceType === 'RunView') {
            data = await this.executeRunView(source, contextUser, executionProvider);
        } else if (source.SourceType === 'RunQuery') {
            data = await this.executeRunQuery(source, contextUser, executionProvider);
        } else {
            throw new Error(`Unknown source type: ${source.SourceType}`);
        }

        cache?.write(structuredClone(data));
        return data;
    }

    private async executeRunView(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<object[]> {
        this.requireUser(contextUser);
        if (!source.EntityName) {
            throw new Error(`RunView data source '${source.Name}' missing EntityName`);
        }

        const md = provider ?? new Metadata();
        const entityInfo = md.EntityByName(source.EntityName);
        if (!entityInfo) throw new Error('Missing entity metadata for view projection');

        const params: RunViewParams = {
            EntityName: source.EntityName,
            ExtraFilter: source.ExtraFilter || undefined,
            OrderBy: source.OrderBy || undefined,
            MaxRows: source.MaxRows || undefined,
            ResultType: 'simple'
        };

        if (source.FieldsToRetrieve) {
            try {
                const fields = JSON.parse(source.FieldsToRetrieve);
                if (Array.isArray(fields) && fields.length > 0) {
                    params.Fields = fields;
                }
            } catch (error) {
                LogError(`Invalid FieldsToRetrieve JSON for data source '${source.Name}': ${source.FieldsToRetrieve}`, undefined, error);
            }
        }

        const rv = new RunView(asRunViewProvider(provider));
        const result = await rv.RunView<object>(params, contextUser);

        if (!result.Success) {
            throw new Error(`RunView failed: ${result.ErrorMessage}`);
        }

        const rows = (result.Results ?? []).map(row => this.materialize(row));
        return ProjectEntityValueRowsForUser(md, entityInfo, rows as Record<string, unknown>[], contextUser) ?? [];
    }

    private materialize(row: object): object {
        return row instanceof BaseEntity ? { ...row.GetAll() } : { ...row };
    }

    private requireUser(user: UserInfo): void {
        if (!user?.ID?.trim()) throw new Error('Agent preloading requires an acting user');
    }

    private async executeRunQuery(
        source: MJAIAgentDataSourceEntity,
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<object[]> {
        this.requireUser(contextUser);
        if (!source.QueryName) {
            throw new Error(`RunQuery data source '${source.Name}' missing QueryName`);
        }

        const params: RunQueryParams = {
            QueryName: source.QueryName,
            CategoryPath: source.CategoryPath || undefined,
            MaxRows: source.MaxRows || undefined
        };

        if (source.Parameters) {
            try {
                params.Parameters = JSON.parse(source.Parameters);
            } catch (error) {
                LogError(`Invalid Parameters JSON for data source '${source.Name}': ${source.Parameters}`, undefined, error);
            }
        }

        const rq = new RunQuery(asRunQueryProvider(provider));
        const result = await rq.RunQuery(params, contextUser);

        if (!result.Success) {
            throw new Error(`RunQuery failed: ${result.ErrorMessage}`);
        }

        return (result.Results ?? []).map((row: object) => {
            if (!(row instanceof BaseEntity)) return this.materialize(row);
            const md = provider ?? Metadata.Provider;
            const entity = md.EntityByName(row.EntityInfo.Name);
            if (!entity) throw new Error('Missing metadata for query entity');
            return ProjectEntityValueRowsForUser(md, entity, [this.materialize(row) as Record<string, unknown>], contextUser)![0];
        });
    }

    private runKey(id: string): string {
        return IsValidUUID(id) ? NormalizeUUID(id) : id;
    }

    private cacheFor(source: MJAIAgentDataSourceEntity, user: UserInfo, provider: IMetadataProvider, runId?: string) {
        if (source.CachePolicy === 'None') return;
        const key = userScopedCacheKey(user.ID, JSON.stringify([
            NormalizeUUID(source.AgentID), NormalizeUUID(source.ID), source.Name, source.SourceType,
            source.EntityName, source.ExtraFilter, source.OrderBy, source.FieldsToRetrieve,
            source.MaxRows, source.QueryName, source.CategoryPath, source.Parameters, source.CacheTimeoutSeconds,
        ]));
        if (!key) return;
        if (source.CachePolicy === 'PerRun' && runId?.trim()) {
            const id = this.runKey(runId);
            const providers = this._perRunCache.get(id) ?? new WeakMap<IMetadataProvider, Map<string, object[]>>();
            this._perRunCache.set(id, providers);
            const rows = providers.get(provider) ?? new Map<string, object[]>();
            providers.set(provider, rows);
            return {
                read: () => rows.get(key),
                write: (data: object[]) => rows.set(key, data),
            };
        }
        const timeoutSeconds = source.CacheTimeoutSeconds;
        if (source.CachePolicy !== 'PerAgent' || !timeoutSeconds || timeoutSeconds <= 0) return;
        const cache = this.agentCaches.get(provider) ?? new MJLruCache<string, CacheEntry>({
            maxSize: LimitsConfigResolver.Resolve().Limits.Tuning.MaxPerAgentCacheEntries
        });
        this.agentCaches.set(provider, cache);
        return {
            read: () => {
                const entry = cache.Get(key);
                if (!entry) return;
                if (Date.now() - entry.timestamp.getTime() < entry.timeoutSeconds * 1000) return entry.data;
                cache.Delete(key);
            },
            write: (data: object[]) => cache.Set(key, { data, timestamp: new Date(), timeoutSeconds }),
        };
    }
}
