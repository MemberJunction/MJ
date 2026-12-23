import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDSet } from '@memberjunction/global';
import { BaseDashboardAction } from './base-dashboard.action';
import {
    ArtifactTypeFitsDashboard,
    DASHBOARD_SOURCE_KINDS,
    RankDashboardSources,
    type DashboardSourceKind,
    type DashboardSourceSearchItem,
} from './dashboard-action-validation';

interface ArtifactRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Type?: string | null;
}

interface ViewRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Entity?: string | null;
    EntityID?: string | null;
}

interface QueryRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Category?: string | null;
}

interface ComponentRow {
    ID: string;
    Name: string;
    Namespace?: string | null;
    Version?: string | null;
    Description?: string | null;
}

/** Default per-category match count when Limit is omitted, keeping LLM tool responses concise. */
const DEFAULT_LIMIT = 10;
/** Upper bound per source category to avoid oversized RunView queries and prompt token bloat. */
const MAX_LIMIT = 25;
/** Newest artifacts read when there is no search text. */
const RECENT_ARTIFACT_ROWS = 100;

/**
 * Searches artifacts, saved views, approved queries, readable entities, and published components
 * that `ContextUser` can add to a Config dashboard, returning ranked matches with `suggestedConfig`.
 */
@RegisterClass(BaseAction, 'Search Dashboard Sources')
export class SearchDashboardSourcesAction extends BaseDashboardAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);
        const rv = this.ResolveRunView(params);

        const query = (this.GetStringParam(params, 'Query') ?? '').trim();
        const rawLimit = this.GetNumberParam(params, 'Limit');
        const limit = rawLimit ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(rawLimit))) : DEFAULT_LIMIT;

        const kindsJson = this.GetJsonParam<unknown>(params, 'Kinds');
        if ('error' in kindsJson) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMETER',
                Message: kindsJson.error,
                Params: params.Params,
            };
        }
        const kindsRes = parseKinds(kindsJson.value);
        if ('error' in kindsRes) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMETER',
                Message: kindsRes.error,
                Params: params.Params,
            };
        }

        const results: DashboardSourceSearchItem[] = [];
        for (const kind of DASHBOARD_SOURCE_KINDS) {
            if (!kindsRes.kinds.includes(kind)) continue;
            const items = await this.fetchKind(kind, query, rv, provider, contextUser);
            results.push(...RankDashboardSources(items, query, limit));
        }

        this.SetOutputParam(params, 'Results', results);
        this.SetOutputParam(params, 'TotalCount', results.length);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Found ${results.length} matching dashboard source${results.length === 1 ? '' : 's'}.`,
            Params: params.Params,
        };
    }

    private async fetchKind(
        kind: DashboardSourceKind,
        query: string,
        rv: RunView,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<DashboardSourceSearchItem[]> {
        switch (kind) {
            case 'artifact':
                return this.fetchArtifacts(query, rv, contextUser);
            case 'view':
                return this.fetchViews(query, rv, provider, contextUser);
            case 'query':
                return this.fetchQueries(query, rv, provider, contextUser);
            case 'entity':
                return this.fetchEntities(provider, contextUser);
            case 'component':
                return this.fetchComponents(query, rv, contextUser);
        }
    }

    private async fetchArtifacts(query: string, rv: RunView, contextUser: UserInfo): Promise<DashboardSourceSearchItem[]> {
        const res = await rv.RunView<ArtifactRow>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: withTextFilter(`UserID = '${EscapeSQLString(contextUser.ID)}'`, query),
                Fields: ['ID', 'Name', 'Description', 'Type'],
                OrderBy: '__mj_UpdatedAt DESC',
                ...(query ? { IgnoreMaxRows: true } : { MaxRows: RECENT_ARTIFACT_ROWS }),
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) return [];
        return (res.Results ?? []).map((a) => ({
            kind: 'artifact',
            id: a.ID,
            name: a.Name,
            description: a.Description ?? null,
            type: a.Type ?? null,
            fitsDashboard: ArtifactTypeFitsDashboard(a.Type),
            suggestedConfig: { type: 'Artifact', artifactId: a.ID },
        }));
    }

    private async fetchViews(
        query: string,
        rv: RunView,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<DashboardSourceSearchItem[]> {
        const res = await rv.RunView<ViewRow>(
            {
                EntityName: 'MJ: User Views',
                ExtraFilter: withTextFilter(`(UserID = '${EscapeSQLString(contextUser.ID)}' OR IsShared = 1)`, query),
                Fields: ['ID', 'Name', 'Description', 'Entity', 'EntityID'],
                OrderBy: 'Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) return [];
        const items: DashboardSourceSearchItem[] = [];
        for (const v of res.Results ?? []) {
            const entityName = v.Entity ?? '';
            if (entityName) {
                const entityInfo = provider.EntityByName(entityName);
                if (entityInfo && !entityInfo.GetUserPermisions(contextUser)?.CanRead) {
                    continue;
                }
            }
            items.push({
                kind: 'view',
                id: v.ID,
                name: v.Name,
                description: v.Description ?? null,
                type: entityName || null,
                fitsDashboard: true,
                suggestedConfig: {
                    type: 'View',
                    viewId: v.ID,
                    ...(entityName ? { entityName } : {}),
                },
            });
        }
        return items;
    }

    /** Approved queries that the user may run. */
    private async fetchQueries(
        query: string,
        rv: RunView,
        provider: IMetadataProvider,
        contextUser: UserInfo
    ): Promise<DashboardSourceSearchItem[]> {
        const res = await rv.RunView<QueryRow>(
            {
                EntityName: 'MJ: Queries',
                ExtraFilter: withTextFilter(`Status = 'Approved'`, query),
                Fields: ['ID', 'Name', 'Description', 'Category'],
                OrderBy: 'Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) return [];
        const runnable = await this.loadRunnableQueryIDs(provider, contextUser);
        return (res.Results ?? []).filter((q) => runnable.Has(q.ID)).map((q) => ({
            kind: 'query',
            id: q.ID,
            name: q.Name,
            description: q.Description ?? null,
            type: q.Category ?? null,
            fitsDashboard: true,
            suggestedConfig: { type: 'Query', queryId: q.ID },
        }));
    }

    /** The IDs of the queries that the user may run; empty when the query metadata cannot be loaded. */
    private async loadRunnableQueryIDs(provider: IMetadataProvider, contextUser: UserInfo): Promise<UUIDSet> {
        const engine = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
        try {
            await engine.Config(false, contextUser, provider);
            return new UUIDSet(engine.Queries.filter((q) => q.UserCanRun(contextUser).canRun).map((q) => q.ID));
        } catch (err) {
            LogError(`Search Dashboard Sources: query permissions could not be checked: ${err instanceof Error ? err.message : String(err)}`);
            return new UUIDSet();
        }
    }

    private fetchEntities(provider: IMetadataProvider, contextUser: UserInfo): DashboardSourceSearchItem[] {
        const entities = provider.Entities ?? [];
        const items: DashboardSourceSearchItem[] = [];
        for (const entity of entities) {
            if (!entity.GetUserPermisions(contextUser)?.CanRead) continue;
            items.push({
                kind: 'entity',
                id: entity.ID,
                name: entity.DisplayName || entity.Name,
                description: entity.Description ?? null,
                type: 'entity',
                fitsDashboard: true,
                suggestedConfig: { type: 'View', entityName: entity.Name },
            });
        }
        return items;
    }

    private async fetchComponents(query: string, rv: RunView, contextUser: UserInfo): Promise<DashboardSourceSearchItem[]> {
        const res = await rv.RunView<ComponentRow>(
            {
                EntityName: 'MJ: Components',
                ExtraFilter: withTextFilter(`Status = 'Published'`, query),
                Fields: ['ID', 'Name', 'Namespace', 'Version', 'Description'],
                OrderBy: 'Name ASC',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) return [];
        return (res.Results ?? []).map((c) => ({
            kind: 'component',
            id: c.ID,
            name: c.Name,
            description: c.Description ?? null,
            type: c.Namespace ?? 'Component',
            fitsDashboard: true,
            suggestedConfig: {
                type: 'Component',
                componentName: c.Name,
                ...(c.Namespace ? { componentNamespace: c.Namespace } : {}),
                ...(c.Version ? { componentVersion: c.Version } : {}),
            },
        }));
    }
}

/** Adds to `baseFilter` that the name or description contains `text`, ignoring case. */
function withTextFilter(baseFilter: string, text: string): string {
    if (!text) return baseFilter;
    const pattern = EscapeSQLString(text.toLowerCase().replace(/[!%_[]/g, '!$&'));
    const contains = (column: string) => `LOWER(${column}) LIKE '%${pattern}%' ESCAPE '!'`;
    return `${baseFilter} AND (${contains('Name')} OR ${contains('Description')})`;
}

function parseKinds(raw: unknown): { ok: true; kinds: DashboardSourceKind[] } | { ok: false; error: string } {
    if (raw === undefined || raw === null) {
        return { ok: true, kinds: [...DASHBOARD_SOURCE_KINDS] };
    }
    const rawList = typeof raw === 'string' ? raw.split(',').map((s) => s.trim()) : Array.isArray(raw) ? raw : null;
    if (!rawList) {
        return { ok: false, error: `Kinds must be an array of: ${DASHBOARD_SOURCE_KINDS.join(', ')}.` };
    }
    const matched = DASHBOARD_SOURCE_KINDS.filter((kind) =>
        rawList.some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === kind)
    );
    if (matched.length === 0) {
        return { ok: false, error: `Kinds must include at least one of: ${DASHBOARD_SOURCE_KINDS.join(', ')}.` };
    }
    return { ok: true, kinds: matched };
}
