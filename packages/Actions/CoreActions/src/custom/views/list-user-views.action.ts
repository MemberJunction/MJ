import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IFilterState,
    MJUserViewEntity_IGridColumnSetting,
    MJUserViewEntity_IGridState,
    MJUserViewEntity_ISortStateItem,
    MJViewTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { OpenResourceCommand } from '@memberjunction/ai-core-plus';
import { BaseUserViewAction } from './base-user-view.action';
import {
    BuildViewNavigationOutputs,
    CollectDeniedFieldsInFilterState,
    IsFieldReadDenied,
    ScrubDeniedColumnSettings,
} from './user-view-validation';

/** JSON-safe projected summary of an accessible `MJ: User Views` record. */
interface UserViewListItemDTO {
    ViewID: string;
    Name: string;
    Description: string | null;
    EntityID: string;
    EntityName: string;
    ViewTypeID: string | null;
    ViewTypeName: string;
    IsShared: boolean;
    IsDefault: boolean;
    IsOwner: boolean;
    UserID: string;
    DeepLinkUrl: string;
    DirectViewUrl: string;
    OpenResourceCommand: OpenResourceCommand;
    Columns?: MJUserViewEntity_IGridColumnSetting[];
    SortState?: MJUserViewEntity_ISortStateItem[];
    FilterState?: MJUserViewEntity_IFilterState;
}

/**
 * Typed read-only CoreAction that lists `MJ: User Views` readable by `ContextUser`, optionally
 * filtered by `EntityName`/`EntityID` and `SearchText`. Enforces entity `CanRead`, `UI: Own or
 * Shared User Views` ownership/sharing isolation, agent policy narrowing, and FLS field scrubbing.
 */
@RegisterClass(BaseAction, 'List User Views')
export class ListUserViewsAction extends BaseUserViewAction {
    public static readonly AuthorizesCaller = true;

    /** Default page size for conversational view listings so responses remain compact. */
    private static readonly DEFAULT_MAX_ROWS = 50;

    /** Safety ceiling preventing unbounded view metadata payloads in agent turns. */
    private static readonly MAX_ROWS_CAP = 500;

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

        const entityNameParam = this.GetStringParam(params, 'EntityName');
        const entityIdParam = this.GetStringParam(params, 'EntityID');
        let filterEntity: EntityInfo | undefined;
        let filterEntityDeniedPatterns: string[] = [];
        if (entityNameParam || entityIdParam) {
            const entityRes = this.ResolveTargetEntity(provider, entityNameParam, entityIdParam, contextUser, params);
            if ('error' in entityRes) {
                return entityRes.error;
            }
            filterEntity = entityRes.entityInfo;
            const targetPolicy = await this.EvaluateAgentReadPolicy(filterEntity.Name, contextUser, provider, params);
            if ('error' in targetPolicy) {
                return targetPolicy.error;
            }
            filterEntityDeniedPatterns = targetPolicy.deniedPatterns;
        }

        const includeShared = this.GetBooleanParam(params, 'IncludeShared') ?? true;
        const searchText = this.GetStringParam(params, 'SearchText')?.toLowerCase();
        const maxRows = this.clampMaxRows(this.GetParamValue(params, 'MaxRows'));

        const rv = this.ResolveRunView(params);
        const filterParts: string[] = [];
        if (filterEntity) {
            filterParts.push(`EntityID = '${EscapeSQLString(filterEntity.ID)}'`);
        }
        if (!includeShared) {
            filterParts.push(`UserID = '${EscapeSQLString(contextUser.ID)}'`);
        }

        const viewsResult = await rv.RunView<MJUserViewEntityExtended>(
            {
                EntityName: 'MJ: User Views',
                ...(filterParts.length > 0 ? { ExtraFilter: filterParts.join(' AND ') } : {}),
                OrderBy: 'Name ASC',
                MaxRows: maxRows,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!viewsResult.Success) {
            return {
                Success: false,
                ResultCode: 'LIST_FAILED',
                Message: `Failed to query User Views: ${viewsResult.ErrorMessage || 'unknown error'}`,
                Params: params.Params,
            };
        }

        const viewTypeMap = await this.loadViewTypeNameMap(params, contextUser);
        const entityDeniedPatternCache = new Map<string, string[]>();
        if (filterEntity) {
            entityDeniedPatternCache.set(filterEntity.ID.toLowerCase(), filterEntityDeniedPatterns);
        }

        const projected: UserViewListItemDTO[] = [];
        for (const view of viewsResult.Results ?? []) {
            const isOwner = UUIDsEqual(view.UserID, contextUser.ID);
            if (!isOwner && (!includeShared || !view.IsShared)) {
                continue;
            }
            if (!this.canUserViewSafely(view, isOwner)) {
                continue;
            }

            if (searchText) {
                const nameMatch = view.Name?.toLowerCase().includes(searchText) ?? false;
                const descMatch = view.Description?.toLowerCase().includes(searchText) ?? false;
                if (!nameMatch && !descMatch) {
                    continue;
                }
            }

            const entityAccess = this.CheckEntityViewCanRead(provider, view.EntityID, contextUser);
            if (!entityAccess.readable || !entityAccess.entityInfo) {
                continue;
            }

            const targetEnt = entityAccess.entityInfo;
            const cacheKey = targetEnt.ID.toLowerCase();
            let deniedPatterns = entityDeniedPatternCache.get(cacheKey);
            if (!deniedPatterns) {
                const entPolicy = await this.EvaluateAgentReadPolicy(targetEnt.Name, contextUser, provider, params);
                if ('error' in entPolicy) {
                    continue;
                }
                deniedPatterns = entPolicy.deniedPatterns;
                entityDeniedPatternCache.set(cacheKey, deniedPatterns);
            }

            projected.push(
                this.projectSafeViewDto(view, targetEnt, contextUser, isOwner, viewTypeMap, deniedPatterns)
            );
        }

        this.SetOutputParam(params, 'Views', projected);
        this.SetOutputParam(params, 'TotalCount', projected.length);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Found ${projected.length} accessible User View(s)${filterEntity ? ` for "${filterEntity.Name}"` : ''}.`,
            Params: params.Params,
        };
    }

    private clampMaxRows(raw: unknown): number {
        if (raw === undefined || raw === null) {
            return ListUserViewsAction.DEFAULT_MAX_ROWS;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed < 1) {
            return ListUserViewsAction.DEFAULT_MAX_ROWS;
        }
        return Math.min(Math.trunc(parsed), ListUserViewsAction.MAX_ROWS_CAP);
    }

    private canUserViewSafely(view: MJUserViewEntityExtended, isOwner: boolean): boolean {
        if (isOwner) {
            return true;
        }
        try {
            return typeof view.UserCanView === 'boolean' ? view.UserCanView : Boolean(view.IsShared);
        } catch {
            // ResourcePermissionEngine may be unconfigured in isolated unit test environments
            return Boolean(view.IsShared);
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

    private projectSafeViewDto(
        view: MJUserViewEntityExtended,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        isOwner: boolean,
        viewTypeMap: ReturnType<typeof IndexByUUID<MJViewTypeEntity>>,
        agentDeniedPatterns: readonly string[]
    ): UserViewListItemDTO {
        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const viewTypeName = view.ViewTypeID ? (viewTypeMap.Get(view.ViewTypeID)?.Name ?? 'Grid') : 'Grid';
        const nav = BuildViewNavigationOutputs(view.ID, view.Name, entityInfo.Name);

        const gridState = view.GridState ? SafeJSONParse<MJUserViewEntity_IGridState>(view.GridState) : null;
        const safeColumns = gridState?.columnSettings
            ? ScrubDeniedColumnSettings(gridState.columnSettings, deniedReadFields, agentDeniedPatterns)
            : undefined;

        const sortState = view.SortState ? SafeJSONParse<MJUserViewEntity_ISortStateItem[]>(view.SortState) : null;
        const safeSort =
            Array.isArray(sortState) &&
            sortState.every((s) => s?.field && !IsFieldReadDenied(s.field, deniedReadFields, agentDeniedPatterns))
                ? sortState
                : undefined;

        const filterState = view.FilterState ? SafeJSONParse<MJUserViewEntity_IFilterState>(view.FilterState) : null;
        const filterHasDenied = CollectDeniedFieldsInFilterState(filterState, deniedReadFields, agentDeniedPatterns);
        const safeFilter = filterState && !filterHasDenied ? filterState : undefined;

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
            DeepLinkUrl: nav.DeepLinkUrl,
            DirectViewUrl: nav.DirectViewUrl,
            OpenResourceCommand: nav.OpenResourceCommand,
            ...(safeColumns ? { Columns: safeColumns } : {}),
            ...(safeSort ? { SortState: safeSort } : {}),
            ...(safeFilter ? { FilterState: safeFilter } : {}),
        };
    }
}
