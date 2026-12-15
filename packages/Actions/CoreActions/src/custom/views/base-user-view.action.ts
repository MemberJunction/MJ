import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    CompositeFilterDescriptor,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    Metadata,
    RequiresRuntimeFilterCompilation,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IFilterState,
    MJUserViewEntity_IGridColumnSetting,
    MJUserViewEntity_IGridState,
    MJUserViewEntity_ISortStateItem,
    MJViewTypeEntity,
} from '@memberjunction/core-entities';
import { SmartFilterPreviewRegistry } from '@memberjunction/core-entities-server';
import { AgentUserPolicyEngine, type OpenResourceCommand, TypedActionPolicyGuard } from '@memberjunction/ai-core-plus';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { NormalizeBuiltInViewTypeName } from '@memberjunction/viewing-core';
import {
    BuildViewNavigationOutputs,
    CheckWhereClauseForDeniedFields,
    CollectDeniedReadFieldNames,
    type UserViewJsonValue,
    type ValidatedUserViewDisplayState,
} from './user-view-validation';

/** Shape used to inspect optional read-only tool policy flags stamped on `params.Context`. */
interface ActionContextWithPolicy {
    AgentID?: string;
    ToolPolicy?: string;
    toolPolicy?: string;
}

/** Shape used to inspect optional `Provider` property passed on `RunActionParams`. */
interface ParamsWithProvider {
    Provider?: IMetadataProvider;
}

/** Resolved ViewType record info for `MJ: User Views.ViewTypeID` and `ViewTypeName` output. */
export interface ResolvedViewTypeInfo {
    ID: string | null;
    Name: string;
}

/** Draft specification emitted when a mutation is refused due to a read-only policy ceiling. */
export interface UserViewDraftSpec {
    EntityName: string;
    Name: string;
    Description?: string | null;
    ViewTypeName: string;
    IsShared: boolean;
    IsDefault: boolean;
    Columns?: MJUserViewEntity_IGridColumnSetting[];
    FilterState?: MJUserViewEntity_IFilterState | CompositeFilterDescriptor | null;
    SortState?: MJUserViewEntity_ISortStateItem[] | null;
    DisplayState?: ValidatedUserViewDisplayState | MJUserViewEntity_IDisplayState | null;
    SmartFilterEnabled?: boolean;
    SmartFilterPrompt?: string | null;
}

/** JSON-safe projected summary of an accessible `MJ: User Views` record. */
export interface UserViewListItemDTO {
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

/** Strongly-typed output parameter values emitted by User View actions. */
export type UserViewOutputParamValue =
    | string
    | number
    | boolean
    | null
    | OpenResourceCommand
    | UserViewDraftSpec
    | UserViewListItemDTO[]
    | Record<string, unknown>
    | readonly unknown[];

/**
 * Shared base class for `Create User View`, `Update User View`, and `List User Views` actions.
 * Centralizes ContextUser enforcement, multi-provider resolution, entity permission & RLS checks,
 * FLS field-access collection, read-only policy ceiling detection, dry-run SQL probing, and
 * Data Explorer deep-link / `OpenResourceCommand` output emission.
 */
export abstract class BaseUserViewAction extends BaseAction {
    /** Single-row probe verifies compiled filter/sort SQL without loading full datasets. */
    protected static readonly DRY_RUN_MAX_ROWS = 1;

    protected ResolveProvider(params: RunActionParams): IMetadataProvider {
        const withProvider = params as ParamsWithProvider;
        return withProvider.Provider ?? Metadata.Provider;
    }

    protected ResolveRunView(params: RunActionParams): RunView {
        const withProvider = params as ParamsWithProvider;
        return withProvider.Provider ? RunView.FromMetadataProvider(withProvider.Provider) : new RunView();
    }

    protected RequireContextUser(params: RunActionParams): { user: UserInfo } | { error: ActionResultSimple } {
        if (!params.ContextUser?.ID) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_CONTEXT_USER',
                    Message: 'ContextUser is required for user view operations.',
                    Params: params.Params,
                },
            };
        }
        return { user: params.ContextUser };
    }

    protected GetParamValue(params: RunActionParams, name: string): UserViewJsonValue | undefined {
        const lower = name.trim().toLowerCase();
        const found = params.Params?.find(
            (p) => p.Name?.trim().toLowerCase() === lower && p.Type?.trim().toLowerCase() !== 'output'
        );
        return found?.Value;
    }

    protected GetStringParam(params: RunActionParams, name: string): string | undefined {
        const val = this.GetParamValue(params, name);
        if (val === undefined || val === null) {
            return undefined;
        }
        const trimmed = String(val).trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    protected GetBooleanParam(params: RunActionParams, name: string): boolean | undefined {
        const val = this.GetParamValue(params, name);
        if (val === undefined || val === null) {
            return undefined;
        }
        if (typeof val === 'boolean') {
            return val;
        }
        const lower = String(val).trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') {
            return true;
        }
        if (lower === 'false' || lower === '0' || lower === 'no') {
            return false;
        }
        return undefined;
    }

    protected GetJsonParam(
        params: RunActionParams,
        primaryName: string,
        fallbackName?: string
    ): { provided: boolean; value?: UserViewJsonValue; error?: ActionResultSimple } {
        let raw = this.GetParamValue(params, primaryName);
        if ((raw === undefined || raw === null) && fallbackName) {
            raw = this.GetParamValue(params, fallbackName);
        }
        if (raw === undefined || raw === null) {
            return { provided: false };
        }
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (!trimmed) {
                return { provided: false };
            }
            try {
                const parsed: UserViewJsonValue = JSON.parse(trimmed);
                return { provided: true, value: parsed };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                    provided: true,
                    error: {
                        Success: false,
                        ResultCode: 'INVALID_FILTER',
                        Message: `Parameter '${primaryName}' is not valid JSON: ${msg}`,
                        Params: params.Params,
                    },
                };
            }
        }
        return { provided: true, value: raw };
    }

    protected SetOutputParam(params: RunActionParams, name: string, value: UserViewOutputParamValue): void {
        const existing = params.Params?.find((p) => p.Name?.trim().toLowerCase() === name.toLowerCase());
        if (existing) {
            existing.Value = value;
            const existingType = existing.Type?.trim().toLowerCase();
            existing.Type = existingType === 'input' || existingType === 'both' ? 'Both' : 'Output';
        } else {
            if (!params.Params) {
                params.Params = [];
            }
            params.Params.push({
                Name: name,
                Value: value,
                Type: 'Output',
            });
        }
    }

    protected ResolveTargetEntity(
        provider: IMetadataProvider,
        entityName: string | undefined,
        entityId: string | undefined,
        contextUser: UserInfo,
        params: RunActionParams
    ): { entityInfo: EntityInfo } | { error: ActionResultSimple } {
        if (!entityName && !entityId) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Either EntityName or EntityID is required.',
                    Params: params.Params,
                },
            };
        }

        const entityInfo = entityId
            ? provider.Entities?.find((e) => UUIDsEqual(e.ID, entityId))
            : provider.EntityByName(entityName!);

        if (!entityInfo) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'ENTITY_NOT_FOUND',
                    Message: `Entity '${entityName ?? entityId}' was not found in metadata.`,
                    Params: params.Params,
                },
            };
        }

        const perms = entityInfo.GetUserPermisions(contextUser);
        if (!perms?.CanRead) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `User does not have read permission on entity '${entityInfo.Name}'.`,
                    Params: params.Params,
                },
            };
        }

        return { entityInfo };
    }

    protected CheckUserViewsEntityPermission(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        operation: 'Read' | 'Create' | 'Update',
        params: RunActionParams
    ): ActionResultSimple | null {
        const uvEntity = provider.EntityByName('MJ: User Views');
        if (!uvEntity) {
            return null;
        }
        const perms = uvEntity.GetUserPermisions(contextUser);
        const allowed =
            operation === 'Read'
                ? perms?.CanRead
                : operation === 'Create'
                  ? perms?.CanCreate
                  : perms?.CanUpdate;
        if (!allowed) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: `User lacks '${operation}' permission on 'MJ: User Views'.`,
                Params: params.Params,
            };
        }
        return null;
    }

    protected IsOwnerUser(contextUser: UserInfo): boolean {
        return contextUser.Type?.trim().toLowerCase() === 'owner';
    }

    protected EnforceCustomWhereClauseOwnerGate(
        customWhereClause: boolean,
        whereClause: string | undefined,
        contextUser: UserInfo,
        params: RunActionParams
    ): ActionResultSimple | null {
        if (customWhereClause && !this.IsOwnerUser(contextUser)) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message:
                    'Only an administrator (Owner-type user) may create or modify a view with CustomWhereClause enabled.',
                Params: params.Params,
            };
        }
        if (!customWhereClause && whereClause !== undefined && whereClause.trim().length > 0) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message:
                    'Supplying a raw SQL WhereClause requires CustomWhereClause=true (Owner-only). Use FilterStateJson or SmartFilterPrompt instead.',
                Params: params.Params,
            };
        }
        return null;
    }

    protected IsContextReadOnlyToolPolicy(params: RunActionParams): boolean {
        if (AgentUserPolicyEngine.Instance.IsActiveExecutingAgentReadOnly()) {
            return true;
        }
        const ctx = params.Context as ActionContextWithPolicy | undefined;
        if (!ctx || typeof ctx !== 'object') {
            return false;
        }
        const raw = ctx.ToolPolicy ?? ctx.toolPolicy;
        return typeof raw === 'string' && raw.trim().toLowerCase() === 'read-only';
    }

    protected async EvaluateAgentReadPolicy(
        entityName: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        params: RunActionParams
    ): Promise<{ deniedPatterns: string[] } | { error: ActionResultSimple }> {
        const outcome = await TypedActionPolicyGuard.CheckEntityAccess({
            entityName,
            operation: 'Read',
            contextUser,
            actionContext: params.Context,
            provider,
        });
        if (!outcome.Allowed) {
            return {
                error: {
                    Success: false,
                    ResultCode: outcome.ResultCode ?? 'POLICY_DENIED',
                    Message: outcome.Message ?? `Agent policy denied read access to '${entityName}'.`,
                    Params: params.Params,
                },
            };
        }
        return { deniedPatterns: outcome.DeniedFieldPatterns };
    }

    protected async EvaluateMutationPolicyCeiling(
        operation: 'Create' | 'Update',
        writeFields: readonly string[],
        contextUser: UserInfo,
        provider: IMetadataProvider,
        params: RunActionParams
    ): Promise<{ blocked: boolean; isReadOnlyCeiling: boolean; resultCode: string; message: string }> {
        if (this.IsContextReadOnlyToolPolicy(params)) {
            return {
                blocked: true,
                isReadOnlyCeiling: true,
                resultCode: 'POLICY_DENIED',
                message: `Active ToolPolicy is 'read-only'; '${operation}' on 'MJ: User Views' was refused and returned as DraftViewSpec.`,
            };
        }

        const outcome = await TypedActionPolicyGuard.CheckEntityAccess({
            entityName: 'MJ: User Views',
            operation,
            writeFields,
            contextUser,
            actionContext: params.Context,
            provider,
        });

        if (!outcome.Allowed) {
            const msg = outcome.Message ?? `Agent policy blocked '${operation}' on 'MJ: User Views'.`;
            const isReadOnly =
                msg.toLowerCase().includes('read-only') || msg.toLowerCase().includes('readonly');
            return {
                blocked: true,
                isReadOnlyCeiling: isReadOnly,
                resultCode: outcome.ResultCode ?? 'POLICY_DENIED',
                message: msg,
            };
        }

        return {
            blocked: false,
            isReadOnlyCeiling: false,
            resultCode: 'SUCCESS',
            message: '',
        };
    }

    protected async ResolveViewType(
        params: RunActionParams,
        contextUser: UserInfo,
        viewTypeName: string | undefined,
        viewTypeId: string | undefined,
        defaultModeFallback?: string
    ): Promise<{ viewType: ResolvedViewTypeInfo; viewTypeNameById: UUIDMap<string> } | { error: ActionResultSimple }> {
        const rv = this.ResolveRunView(params);
        const queryResult = await rv.RunView<MJViewTypeEntity>(
            {
                EntityName: 'MJ: View Types',
                ExtraFilter: 'IsActive = 1',
                OrderBy: 'Sequence ASC',
                ResultType: 'entity_object',
            },
            contextUser
        );
        const rows = queryResult.Success && Array.isArray(queryResult.Results) ? queryResult.Results : [];
        const viewTypeNameById = new UUIDMap<string>();
        for (const row of rows) {
            if (row.ID && row.Name) {
                viewTypeNameById.Set(row.ID, row.Name);
            }
        }

        if (viewTypeId) {
            const byId = rows.find((r) => UUIDsEqual(r.ID, viewTypeId));
            if (!byId) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'VIEW_TYPE_NOT_FOUND',
                        Message: `Active ViewType with ID '${viewTypeId}' was not found.`,
                        Params: params.Params,
                    },
                };
            }
            return { viewType: { ID: byId.ID, Name: byId.Name }, viewTypeNameById };
        }

        if (viewTypeName) {
            const needle = viewTypeName.trim().toLowerCase();
            const canonicalAlias = NormalizeBuiltInViewTypeName(viewTypeName)?.toLowerCase();
            const byName = rows.find(
                (r) =>
                    r.Name?.trim().toLowerCase() === needle ||
                    r.DisplayName?.trim().toLowerCase() === needle ||
                    r.DriverClass?.trim().toLowerCase() === needle ||
                    (canonicalAlias !== undefined && r.Name?.trim().toLowerCase() === canonicalAlias)
            );
            if (!byName) {
                const available = rows.map((r) => r.Name).join(', ');
                return {
                    error: {
                        Success: false,
                        ResultCode: 'VIEW_TYPE_NOT_FOUND',
                        Message: `Active ViewType '${viewTypeName}' was not found.${available ? ` Available view types: ${available}.` : ''}`,
                        Params: params.Params,
                    },
                };
            }
            return { viewType: { ID: byName.ID, Name: byName.Name }, viewTypeNameById };
        }

        if (defaultModeFallback) {
            const modeNeedle = defaultModeFallback.trim().toLowerCase();
            const canonicalMode = NormalizeBuiltInViewTypeName(defaultModeFallback)?.toLowerCase();
            const byMode = rows.find(
                (r) =>
                    r.Name?.trim().toLowerCase() === modeNeedle ||
                    (canonicalMode !== undefined && r.Name?.trim().toLowerCase() === canonicalMode)
            );
            if (byMode) {
                return { viewType: { ID: byMode.ID, Name: byMode.Name }, viewTypeNameById };
            }
        }

        const gridRow = rows.find((r) => r.Name?.trim().toLowerCase() === 'grid');
        return {
            viewType: {
                ID: gridRow?.ID ?? null,
                Name: gridRow?.Name ?? 'Grid',
            },
            viewTypeNameById,
        };
    }

    /**
     * Generates and FLS-screens a fresh Smart Filter WHERE clause prior to dry-run probing whenever
     * `smartFilterEnabled` is true and the prompt/base-view changed (or on create), without
     * persisting any database records. Reuses `existingView.SmartFilterWhereClause` only when the
     * prompt and alternateBaseView are unchanged and non-empty.
     */
    protected async ResolveAndScreenSmartFilterForDryRun(
        provider: IMetadataProvider,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        existingView: MJUserViewEntityExtended | null,
        smartFilterEnabled: boolean,
        smartFilterPrompt: string | null | undefined,
        alternateBaseView: string | undefined,
        deniedReadFields: ReadonlySet<string>,
        agentDeniedPatterns: readonly string[],
        params: RunActionParams
    ): Promise<{ whereClause: string | undefined; explanation: string | undefined; generated: boolean } | { error: ActionResultSimple }> {
        const trimmedPrompt = smartFilterPrompt?.trim();
        if (!smartFilterEnabled || !trimmedPrompt) {
            return { whereClause: undefined, explanation: undefined, generated: false };
        }

        const existingAbv = (existingView?.AlternateBaseView ?? '').trim().toLowerCase();
        const nextAbv = (alternateBaseView ?? '').trim().toLowerCase();
        const promptUnchanged =
            Boolean(existingView?.SmartFilterEnabled) &&
            (existingView?.SmartFilterPrompt ?? '').trim() === trimmedPrompt &&
            existingAbv === nextAbv &&
            Boolean(existingView?.SmartFilterWhereClause?.trim());

        let resolvedWhere: string | undefined;
        let resolvedExplanation: string | undefined;
        let generated = false;

        if (promptUnchanged) {
            resolvedWhere = existingView!.SmartFilterWhereClause!.trim();
            resolvedExplanation = existingView!.SmartFilterExplanation ?? undefined;
        } else {
            try {
                const tempView = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
                if (tempView && typeof tempView.GenerateSmartFilterWhereClause === 'function') {
                    tempView.ContextCurrentUser = contextUser;
                    tempView.EntityID = entityInfo.ID;
                    if (alternateBaseView) {
                        tempView.AlternateBaseView = alternateBaseView;
                    }
                    const aiResult = await tempView.GenerateSmartFilterWhereClause(trimmedPrompt, entityInfo);
                    const candidate = aiResult?.whereClause?.trim();
                    if (candidate) {
                        resolvedWhere = candidate;
                        resolvedExplanation = aiResult.userExplanation ?? '';
                        generated = true;
                    }
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                    error: {
                        Success: false,
                        ResultCode: 'INVALID_FILTER',
                        Message: `Failed to generate Smart Filter SQL for prompt: ${msg}`,
                        Params: params.Params,
                    },
                };
            }
        }

        if (resolvedWhere) {
            const flsError = CheckWhereClauseForDeniedFields(
                resolvedWhere,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                this.ResolveSqlDialect(provider),
                params
            );
            if (flsError) {
                return { error: flsError };
            }
            if (generated) {
                SmartFilterPreviewRegistry.Instance.RegisterVerifiedPreview({
                    UserID: contextUser.ID,
                    EntityID: entityInfo.ID,
                    Prompt: trimmedPrompt,
                    WhereClause: resolvedWhere,
                    AlternateBaseView: alternateBaseView ?? null,
                });
            }
        }

        return {
            whereClause: resolvedWhere,
            explanation: resolvedExplanation,
            generated,
        };
    }

    protected CompileDryRunWhereClause(
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        customWhereClause: boolean,
        whereClause: string | undefined,
        smartFilterEnabled: boolean,
        smartFilterWhereClause: string | undefined,
        filterState: MJUserViewEntity_IFilterState | CompositeFilterDescriptor | null | undefined,
        params: RunActionParams
    ): { extraFilter: string | undefined; filter?: CompositeFilterDescriptor } | { error: ActionResultSimple } {
        if (customWhereClause) {
            const trimmed = whereClause?.trim();
            return { extraFilter: trimmed && trimmed.length > 0 ? trimmed : undefined };
        }
        if (smartFilterEnabled) {
            const trimmedSmart = smartFilterWhereClause?.trim();
            return { extraFilter: trimmedSmart && trimmedSmart.length > 0 ? trimmedSmart : undefined };
        }
        if (!filterState || !Array.isArray(filterState.filters) || filterState.filters.length === 0) {
            return { extraFilter: undefined };
        }
        if (RequiresRuntimeFilterCompilation(filterState as CompositeFilterDescriptor)) {
            return { extraFilter: undefined, filter: filterState as CompositeFilterDescriptor };
        }
        try {
            const compiled = MJUserViewEntityExtended.GenerateWhereClauseFromFilterState(
                JSON.stringify(filterState),
                entityInfo,
                contextUser
            );
            return { extraFilter: compiled.trim().length > 0 ? compiled : undefined };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: `Failed to compile FilterStateJson into SQL WHERE clause: ${msg}`,
                    Params: params.Params,
                },
            };
        }
    }

    protected BuildOrderByString(sortState: readonly MJUserViewEntity_ISortStateItem[] | null | undefined): string | undefined {
        if (!sortState || sortState.length === 0) {
            return undefined;
        }
        return sortState
            .map((s) => `${s.field}${s.direction === 'desc' ? ' DESC' : ''}`)
            .join(', ');
    }

    protected async RunDryRunValidation(
        params: RunActionParams,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        extraFilter: string | undefined,
        orderBy: string | undefined,
        alternateBaseView: string | undefined,
        filter?: CompositeFilterDescriptor
    ): Promise<{ totalRowCount: number } | { error: ActionResultSimple }> {
        const rv = this.ResolveRunView(params);
        try {
            const dryRunResult = await rv.RunView<Record<string, UserViewJsonValue>>(
                {
                    EntityName: entityInfo.Name,
                    ...(filter ? { Filter: filter } : {}),
                    ...(extraFilter ? { ExtraFilter: extraFilter } : {}),
                    ...(orderBy ? { OrderBy: orderBy } : {}),
                    ...(alternateBaseView ? { AlternateBaseView: alternateBaseView } : {}),
                    MaxRows: BaseUserViewAction.DRY_RUN_MAX_ROWS,
                    ResultType: 'simple',
                },
                contextUser
            );
            if (!dryRunResult.Success) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'INVALID_FILTER',
                        Message: `Dry-run view execution failed: ${dryRunResult.ErrorMessage || 'Invalid filter, sort, or view configuration.'}`,
                        Params: params.Params,
                        ErrorRecovery: {
                            Retryable: true,
                            RecoverySuggestion:
                                'Fix the FilterStateJson, SortBy, AlternateBaseView, or WhereClause and retry before saving.',
                        },
                    },
                };
            }
            const total =
                typeof dryRunResult.TotalRowCount === 'number'
                    ? dryRunResult.TotalRowCount
                    : Array.isArray(dryRunResult.Results)
                      ? dryRunResult.Results.length
                      : 0;
            return { totalRowCount: total };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                error: {
                    Success: false,
                    ResultCode: 'INVALID_FILTER',
                    Message: `Dry-run view execution threw an error: ${msg}`,
                    Params: params.Params,
                },
            };
        }
    }

    protected EmitViewSuccessOutputs(
        params: RunActionParams,
        viewId: string,
        viewName: string,
        entityName: string,
        viewTypeName: string,
        sampleTotalRowCount: number
    ): void {
        const nav = BuildViewNavigationOutputs(viewId, viewName, entityName);
        this.SetOutputParam(params, 'ViewID', viewId);
        this.SetOutputParam(params, 'ViewName', viewName);
        this.SetOutputParam(params, 'EntityName', entityName);
        this.SetOutputParam(params, 'ViewTypeName', viewTypeName);
        this.SetOutputParam(params, 'SampleTotalRowCount', sampleTotalRowCount);
        this.SetOutputParam(params, 'DeepLinkUrl', nav.DeepLinkUrl);
        this.SetOutputParam(params, 'DirectViewUrl', nav.DirectViewUrl);
        this.SetOutputParam(params, 'OpenResourceCommand', nav.OpenResourceCommand);
    }

    protected ResolveSqlDialect(provider: IMetadataProvider): SQLParserDialect {
        return ClientClauseScreen.DialectFor(provider);
    }

    protected CollectDeniedFields(entityInfo: EntityInfo, contextUser: UserInfo): Set<string> {
        return CollectDeniedReadFieldNames(entityInfo, contextUser);
    }

    protected BuildGridState(
        columns: MJUserViewEntity_IGridColumnSetting[],
        sortState: MJUserViewEntity_ISortStateItem[] | null | undefined,
        existingGridState?: MJUserViewEntity_IGridState | null
    ): MJUserViewEntity_IGridState {
        const gridState: MJUserViewEntity_IGridState = existingGridState ? { ...existingGridState } : {};
        gridState.columnSettings = columns;
        if (sortState && sortState.length > 0) {
            gridState.sortSettings = sortState.map((s) => ({ field: s.field, dir: s.direction }));
        } else {
            delete gridState.sortSettings;
        }
        return gridState;
    }

    protected CheckEntityUpdateOwnership(view: MJUserViewEntityExtended, contextUser: UserInfo, params: RunActionParams): ActionResultSimple | null {
        // Enforce UI: Own Rows by UserID RLS strictly on view mutations
        if (!UUIDsEqual(view.UserID, contextUser.ID)) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: 'Permission denied: users may only update their own User Views (UI: Own Rows by UserID).',
                Params: params.Params,
            };
        }
        if (typeof view.UserCanEdit === 'boolean' && !view.UserCanEdit) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: 'User does not have permission to edit this view.',
                Params: params.Params,
            };
        }
        return null;
    }

    protected CheckEntityViewCanRead(
        provider: IMetadataProvider,
        entityId: string,
        contextUser: UserInfo
    ): { readable: boolean; entityInfo?: EntityInfo } {
        const entityInfo = provider.Entities?.find((e) => UUIDsEqual(e.ID, entityId));
        if (!entityInfo) {
            return { readable: false };
        }
        const perms = entityInfo.GetUserPermisions(contextUser);
        return { readable: Boolean(perms?.CanRead), entityInfo };
    }

    protected SafeCheckRlsOwnership(userId: string, contextUser: UserInfo): boolean {
        return UUIDsEqual(userId, contextUser.ID);
    }

    protected ResolveEntityPermissionCheck(entityInfo: EntityInfo, contextUser: UserInfo, perm: EntityPermissionType): boolean {
        return entityInfo.CheckPermissions(contextUser, perm, false);
    }
}
