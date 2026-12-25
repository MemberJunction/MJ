import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IFilterState,
    MJUserViewEntity_IGridState,
    MJUserViewEntity_ISortStateItem,
    MJViewTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { NormalizeBuiltInViewTypeName } from '@memberjunction/viewing-core';
import { RunSemanticEntitySearch } from '../ai/semantic-entity-search.helper';
import { BaseUserViewAction, type UserViewListItemDTO } from './base-user-view.action';
import {
    BuildViewNavigationOutputs,
    CollectDeniedFieldsInFilterState,
    DisplayStateReferencesDeniedField,
    IsFieldReadDenied,
    ScrubDeniedColumnSettings,
    type UserViewJsonValue,
} from './user-view-validation';

/** Search scope controlling ownership/sharing filtering in `Search User Views`. */
export type UserViewSearchScope = 'all' | 'mine' | 'shared';

/** Ranked User View result DTO emitted by `Search User Views`. */
export interface UserViewSearchResultDTO extends UserViewListItemDTO {
    Similarity: number;
    MatchSource: 'hybrid' | 'lexical-fallback';
    DisplayState?: MJUserViewEntity_IDisplayState;
}

interface SearchFilters {
    SearchText: string;
    TopK: number;
    MinSimilarity: number;
    Scope: UserViewSearchScope;
    IncludeShared: boolean;
    CategoryID?: string;
    FilterEntity?: EntityInfo;
    FilterEntityDeniedPatterns: string[];
    ViewTypeName?: string;
    ViewTypeID?: string;
}

/**
 * Permission-aware hybrid semantic + keyword search over `MJ: User Views`.
 *
 * Uses the unified `Provider.SearchEntity('MJ: User Views', ..., mode: 'hybrid')` pipeline
 * backed by the `"User Views Search"` EntityDocument, with automatic lexical fallback when
 * vector search is unavailable or yields no hits.
 *
 * Strict access enforcement:
 * - Requires authenticated `ContextUser.ID` and `MJ: User Views` `CanRead` + agent read policy.
 * - Owners see their own views; non-owners ONLY see views where `IsShared === true` AND
 *   `view.UserCanView === true` (Resource Permissions for `ResourceType = 'User Views'`).
 *   Any error evaluating `UserCanView` fails closed (`false`).
 * - Target entity `CanRead` and agent read policy are checked for every candidate.
 * - Returned `Columns`, `SortState`, `FilterState`, and `DisplayState` are scrubbed/omitted
 *   whenever they reference FLS- or policy-denied fields.
 */
@RegisterClass(BaseAction, 'Search User Views')
export class SearchUserViewsAction extends BaseUserViewAction {
    public static readonly AuthorizesCaller = true;

    private static readonly DEFAULT_TOP_K = 10; // Compact default result list for agent turns and pickers
    private static readonly MAX_TOP_K = 100; // Safety ceiling preventing unbounded metadata payloads
    private static readonly DEFAULT_MIN_SIMILARITY = 0.3; // Matches Search Query Catalog cosine floor
    private static readonly OVERFETCH_MULTIPLIER = 3; // Over-fetch before permission/entity filtering
    private static readonly MIN_OVERFETCH = 30; // Minimum candidate pool when TopK is small

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const readPermError = this.CheckUserViewsEntityPermission(provider, contextUser, 'Read', params);
        if (readPermError) {
            return readPermError;
        }
        const uvPolicy = await this.EvaluateAgentReadPolicy('MJ: User Views', contextUser, provider, params);
        if ('error' in uvPolicy) {
            return uvPolicy.error;
        }

        const filtersRes = await this.parseFilters(params, provider, contextUser);
        if ('error' in filtersRes) {
            return filtersRes.error;
        }
        const filters = filtersRes.filters;

        const viewTypeMap = await this.loadViewTypeNameMap(params, contextUser);
        const candidates = await this.loadCandidateViews(params, contextUser, filters);
        if ('error' in candidates) {
            return candidates.error;
        }

        const ranked = await this.rankViews(params, candidates.views, filters);
        const results = await this.filterAndProject(
            params,
            provider,
            contextUser,
            ranked.entries,
            ranked.matchSource,
            filters,
            viewTypeMap
        );

        this.SetOutputParam(params, 'Results', results);
        this.SetOutputParam(params, 'ResultCount', results.length);
        this.SetOutputParam(params, 'SearchMethod', ranked.matchSource);

        return {
            Success: true,
            ResultCode: results.length > 0 ? 'SUCCESS' : 'NO_MATCHES',
            Message:
                results.length > 0
                    ? `Found ${results.length} accessible User View(s) matching "${filters.SearchText}" (${ranked.matchSource}).`
                    : `No accessible User Views matched "${filters.SearchText}".`,
            Params: params.Params,
        };
    }

    private async parseFilters(
        params: RunActionParams,
        provider: ReturnType<BaseUserViewAction['ResolveProvider']>,
        contextUser: UserInfo
    ): Promise<{ filters: SearchFilters } | { error: ActionResultSimple }> {
        const searchText = this.GetStringParam(params, 'SearchText');
        if (!searchText) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Parameter "SearchText" is required and cannot be empty.',
                    Params: params.Params,
                },
            };
        }

        const entityName = this.GetStringParam(params, 'EntityName');
        const entityId = this.GetStringParam(params, 'EntityID');
        let filterEntity: EntityInfo | undefined;
        let filterEntityDeniedPatterns: string[] = [];
        if (entityName || entityId) {
            const entityRes = this.ResolveTargetEntity(provider, entityName, entityId, contextUser, params);
            if ('error' in entityRes) {
                return entityRes;
            }
            filterEntity = entityRes.entityInfo;
            const entPolicy = await this.EvaluateAgentReadPolicy(filterEntity.Name, contextUser, provider, params);
            if ('error' in entPolicy) {
                return entPolicy;
            }
            filterEntityDeniedPatterns = entPolicy.deniedPatterns;
        }

        const scopeRaw = this.GetStringParam(params, 'Scope')?.toLowerCase();
        const scope: UserViewSearchScope =
            scopeRaw === 'mine' || scopeRaw === 'shared' ? scopeRaw : 'all';
        const includeShared = scope === 'mine' ? false : (this.GetBooleanParam(params, 'IncludeShared') ?? true);

        const rawTopK = Number(this.GetParamValue(params, 'TopK') ?? SearchUserViewsAction.DEFAULT_TOP_K);
        const topK = Number.isFinite(rawTopK) && rawTopK >= 1
            ? Math.min(Math.trunc(rawTopK), SearchUserViewsAction.MAX_TOP_K)
            : SearchUserViewsAction.DEFAULT_TOP_K;

        const rawMinSim = Number(this.GetParamValue(params, 'MinSimilarity') ?? SearchUserViewsAction.DEFAULT_MIN_SIMILARITY);
        const minSimilarity = Number.isFinite(rawMinSim)
            ? Math.max(0, Math.min(1, rawMinSim))
            : SearchUserViewsAction.DEFAULT_MIN_SIMILARITY;

        return {
            filters: {
                SearchText: searchText,
                TopK: topK,
                MinSimilarity: minSimilarity,
                Scope: scope,
                IncludeShared: includeShared,
                CategoryID: this.GetStringParam(params, 'CategoryID'),
                FilterEntity: filterEntity,
                FilterEntityDeniedPatterns: filterEntityDeniedPatterns,
                ViewTypeName: this.GetStringParam(params, 'ViewTypeName'),
                ViewTypeID: this.GetStringParam(params, 'ViewTypeID'),
            },
        };
    }

    private async loadCandidateViews(
        params: RunActionParams,
        contextUser: UserInfo,
        filters: SearchFilters
    ): Promise<{ views: MJUserViewEntityExtended[] } | { error: ActionResultSimple }> {
        const rv = this.ResolveRunView(params);
        const clauses: string[] = [];
        if (filters.FilterEntity) {
            clauses.push(`EntityID = '${EscapeSQLString(filters.FilterEntity.ID)}'`);
        }
        if (filters.CategoryID) {
            clauses.push(`CategoryID = '${EscapeSQLString(filters.CategoryID)}'`);
        }
        if (filters.ViewTypeID) {
            clauses.push(`ViewTypeID = '${EscapeSQLString(filters.ViewTypeID)}'`);
        }
        if (filters.Scope === 'mine' || !filters.IncludeShared) {
            clauses.push(`UserID = '${EscapeSQLString(contextUser.ID)}'`);
        } else if (filters.Scope === 'shared') {
            clauses.push(`IsShared = 1 AND UserID <> '${EscapeSQLString(contextUser.ID)}'`);
        }

        const res = await rv.RunView<MJUserViewEntityExtended>(
            {
                EntityName: 'MJ: User Views',
                ...(clauses.length > 0 ? { ExtraFilter: clauses.join(' AND ') } : {}),
                OrderBy: 'Name ASC',
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!res.Success) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'SEARCH_FAILED',
                    Message: `Failed to load User Views: ${res.ErrorMessage || 'unknown error'}`,
                    Params: params.Params,
                },
            };
        }
        return { views: Array.isArray(res.Results) ? res.Results : [] };
    }

    private async rankViews(
        params: RunActionParams,
        candidates: readonly MJUserViewEntityExtended[],
        filters: SearchFilters
    ): Promise<{
        entries: Array<{ view: MJUserViewEntityExtended; score: number }>;
        matchSource: 'hybrid' | 'lexical-fallback';
    }> {
        const byId = IndexByUUID(candidates);
        const overFetch = Math.max(
            filters.TopK * SearchUserViewsAction.OVERFETCH_MULTIPLIER,
            SearchUserViewsAction.MIN_OVERFETCH
        );

        try {
            const outcome = await RunSemanticEntitySearch(
                params,
                'MJ: User Views',
                filters.SearchText,
                overFetch,
                filters.MinSimilarity,
                'hybrid'
            );
            if (outcome.ok && Array.isArray(outcome.results) && outcome.results.length > 0) {
                const hits: Array<{ view: MJUserViewEntityExtended; score: number }> = [];
                for (const hit of outcome.results) {
                    const view = byId.Get(hit.recordId);
                    if (!view) {
                        continue;
                    }
                    const components = hit.components;
                    const hasLexical = (components?.lexical ?? 0) > 0;
                    const semantic = components?.semantic ?? hit.score;
                    if (!hasLexical && semantic < filters.MinSimilarity) {
                        continue;
                    }
                    hits.push({ view, score: hit.score });
                }
                if (hits.length > 0) {
                    return { entries: hits, matchSource: 'hybrid' };
                }
            }
        } catch {
            // Vector index or SearchEntity unavailable — fall through to lexical scoring
        }

        return {
            entries: this.scoreLexically(candidates, filters.SearchText),
            matchSource: 'lexical-fallback',
        };
    }

    private scoreLexically(
        candidates: readonly MJUserViewEntityExtended[],
        searchText: string
    ): Array<{ view: MJUserViewEntityExtended; score: number }> {
        const tokens = searchText
            .toLowerCase()
            .split(/\s+/)
            .map((t) => t.trim())
            .filter((t) => t.length > 0);
        if (tokens.length === 0) {
            return [];
        }

        const scored: Array<{ view: MJUserViewEntityExtended; score: number }> = [];
        for (const view of candidates) {
            const haystack = [view.Name, view.Description, view.Entity, view.SmartFilterPrompt]
                .filter((s): s is string => typeof s === 'string' && s.length > 0)
                .join(' ')
                .toLowerCase();
            if (!haystack) {
                continue;
            }
            const nameLower = (view.Name ?? '').toLowerCase();
            const hits = tokens.filter((t) => haystack.includes(t)).length;
            if (hits === 0) {
                continue;
            }
            const exactBoost = nameLower.includes(searchText.toLowerCase()) ? 0.25 : 0;
            const score = Math.min(1, hits / tokens.length + exactBoost);
            scored.push({ view, score });
        }
        return scored.sort((a, b) => b.score - a.score || (a.view.Name ?? '').localeCompare(b.view.Name ?? ''));
    }

    private async filterAndProject(
        params: RunActionParams,
        provider: ReturnType<BaseUserViewAction['ResolveProvider']>,
        contextUser: UserInfo,
        ranked: ReadonlyArray<{ view: MJUserViewEntityExtended; score: number }>,
        matchSource: 'hybrid' | 'lexical-fallback',
        filters: SearchFilters,
        viewTypeMap: ReturnType<typeof IndexByUUID<MJViewTypeEntity>>
    ): Promise<UserViewSearchResultDTO[]> {
        const deniedPatternCache = new UUIDMap<string[]>();
        if (filters.FilterEntity) {
            deniedPatternCache.Set(filters.FilterEntity.ID, filters.FilterEntityDeniedPatterns);
        }
        const targetViewType = filters.ViewTypeName
            ? (NormalizeBuiltInViewTypeName(filters.ViewTypeName) ?? filters.ViewTypeName).toLowerCase()
            : undefined;

        const results: UserViewSearchResultDTO[] = [];
        for (const { view, score } of ranked) {
            const isOwner = UUIDsEqual(view.UserID, contextUser.ID);
            if (!this.canAccessView(view, contextUser, isOwner, filters)) {
                continue;
            }

            const viewTypeName = view.ViewTypeID ? (viewTypeMap.Get(view.ViewTypeID)?.Name ?? 'Grid') : 'Grid';
            if (targetViewType && viewTypeName.trim().toLowerCase() !== targetViewType) {
                continue;
            }

            const entityAccess = this.CheckEntityViewCanRead(provider, view.EntityID, contextUser);
            if (!entityAccess.readable || !entityAccess.entityInfo) {
                continue;
            }

            const targetEnt = entityAccess.entityInfo;
            let deniedPatterns = deniedPatternCache.Get(targetEnt.ID);
            if (!deniedPatterns) {
                const entPolicy = await this.EvaluateAgentReadPolicy(targetEnt.Name, contextUser, provider, params);
                if ('error' in entPolicy) {
                    continue;
                }
                deniedPatterns = entPolicy.deniedPatterns;
                deniedPatternCache.Set(targetEnt.ID, deniedPatterns);
            }

            results.push(
                this.projectSearchResult(view, targetEnt, contextUser, isOwner, viewTypeName, score, matchSource, deniedPatterns)
            );
            if (results.length >= filters.TopK) {
                break;
            }
        }
        return results;
    }

    private canAccessView(
        view: MJUserViewEntityExtended,
        contextUser: UserInfo,
        isOwner: boolean,
        filters: SearchFilters
    ): boolean {
        if (filters.Scope === 'mine') {
            return isOwner;
        }
        if (filters.Scope === 'shared' && isOwner) {
            return false;
        }
        if (isOwner) {
            return true;
        }
        if (!filters.IncludeShared || !view.IsShared) {
            return false;
        }
        // Ensure contextUser is bound before evaluating Resource Permissions (`ResourceType = 'User Views'`)
        try {
            view.ContextCurrentUser = contextUser;
            return view.UserCanView === true;
        } catch {
            // Fail closed when ResourcePermissionEngine is unavailable or throws
            return false;
        }
    }

    private async loadViewTypeNameMap(
        params: RunActionParams,
        contextUser: UserInfo
    ): Promise<ReturnType<typeof IndexByUUID<MJViewTypeEntity>>> {
        const rv = this.ResolveRunView(params);
        const res = await rv.RunView<MJViewTypeEntity>(
            {
                EntityName: 'MJ: View Types',
                ResultType: 'entity_object',
            },
            contextUser
        );
        const rows = res.Success && Array.isArray(res.Results) ? res.Results : [];
        return IndexByUUID(rows);
    }

    private projectSearchResult(
        view: MJUserViewEntityExtended,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        isOwner: boolean,
        viewTypeName: string,
        score: number,
        matchSource: 'hybrid' | 'lexical-fallback',
        agentDeniedPatterns: readonly string[]
    ): UserViewSearchResultDTO {
        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const nav = BuildViewNavigationOutputs(view.ID, view.Name, entityInfo.Name);

        const gridState =
            view.GridStateObject ?? (view.GridState ? SafeJSONParse<MJUserViewEntity_IGridState>(view.GridState) : null);
        const safeColumns = gridState?.columnSettings
            ? ScrubDeniedColumnSettings(gridState.columnSettings, deniedReadFields, agentDeniedPatterns)
            : undefined;

        const sortState =
            view.SortStateObject ??
            (view.SortState ? SafeJSONParse<MJUserViewEntity_ISortStateItem[]>(view.SortState) : null);
        const safeSort =
            Array.isArray(sortState) &&
            sortState.every((s) => s?.field && !IsFieldReadDenied(s.field, deniedReadFields, agentDeniedPatterns))
                ? sortState
                : undefined;

        const filterState =
            view.FilterStateObject ??
            (view.FilterState ? SafeJSONParse<MJUserViewEntity_IFilterState>(view.FilterState) : null);
        const safeFilter =
            filterState && !CollectDeniedFieldsInFilterState(filterState, deniedReadFields, agentDeniedPatterns)
                ? filterState
                : undefined;

        const displayState =
            view.DisplayStateObject ??
            (view.DisplayState ? SafeJSONParse<MJUserViewEntity_IDisplayState>(view.DisplayState) : null);
        const safeDisplayState =
            displayState &&
            !DisplayStateReferencesDeniedField(
                displayState,
                deniedReadFields,
                agentDeniedPatterns
            )
                ? displayState
                : undefined;

        return {
            ViewID: view.ID,
            Name: view.Name,
            Description: view.Description ?? null,
            EntityID: entityInfo.ID,
            EntityName: entityInfo.Name,
            ViewTypeID: view.ViewTypeID ?? null,
            ViewTypeName: viewTypeName,
            IsShared: Boolean(view.IsShared),
            IsDefault: Boolean(view.IsDefault),
            IsOwner: isOwner,
            UserID: view.UserID,
            Similarity: Math.round(score * 100) / 100,
            MatchSource: matchSource,
            DeepLinkUrl: nav.DeepLinkUrl,
            DirectViewUrl: nav.DirectViewUrl,
            OpenResourceCommand: nav.OpenResourceCommand,
            ...(safeColumns ? { Columns: safeColumns } : {}),
            ...(safeSort ? { SortState: safeSort } : {}),
            ...(safeFilter ? { FilterState: safeFilter } : {}),
            ...(safeDisplayState ? { DisplayState: safeDisplayState } : {}),
        };
    }
}
