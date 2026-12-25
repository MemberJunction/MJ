import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { CompositeFilterDescriptor, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IGridColumnSetting,
    MJUserViewEntity_IGridState,
    MJUserViewEntity_ISortStateItem,
} from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { NormalizeViewTypeConfigs } from '@memberjunction/viewing-core';
import { BaseUserViewAction, type ResolvedViewTypeInfo, type UserViewDraftSpec } from './base-user-view.action';
import {
    CheckWhereClauseForDeniedFields,
    MergeViewTypeConfigIntoDisplayState,
    ScrubDeniedColumnSettings,
    ValidateAndBuildColumns,
    ValidateAndNormalizeFilterState,
    ValidateAndNormalizeSortBy,
    ValidateAndNormalizeViewTypeConfig,
    ValidateDisplayState,
    type ValidatedUserViewDisplayState,
} from './user-view-validation';

/** Validated partial updates computed against an existing `MJ: User Views` record. */
interface ValidatedUpdateInput {
    Name: string;
    Description: string | null;
    CategoryID: string | null;
    IsShared: boolean;
    IsDefault: boolean;
    CustomWhereClause: boolean;
    WhereClause: string | null;
    SmartFilterEnabled: boolean;
    SmartFilterPrompt: string | null;
    SmartFilterWhereClause?: string;
    SmartFilterExplanation?: string;
    Columns?: MJUserViewEntity_IGridColumnSetting[];
    SortState: MJUserViewEntity_ISortStateItem[] | null;
    FilterState: CompositeFilterDescriptor | null;
    DisplayState: ValidatedUserViewDisplayState | null;
    ViewType: ResolvedViewTypeInfo;
    AlternateBaseView?: string;
    WriteFields: string[];
    HasWhereClauseOverride: boolean;
}

/**
 * Typed CoreAction that updates an existing `MJ: User Views` record owned by `ContextUser` after enforcing:
 * - Authenticated `ContextUser`, `MJ: User Views` `CanUpdate`, `UI: Own Rows by UserID` ownership, and target entity `CanRead`
 * - Owner-only `CustomWhereClause` authorization
 * - FLS `GetEffectiveDeniedReadFields(user)` + agent policy field scrubbing/rejection
 * - Read-only agent policy ceiling (refuses `.Save()` and returns `DraftViewSpec`)
 * - Mandatory dry-run `RunView` (`MaxRows: 1`) BEFORE `.Save()` returning `INVALID_FILTER` on failure
 */
@RegisterClass(BaseAction, 'Update User View')
export class UpdateUserViewAction extends BaseUserViewAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const viewId = this.GetStringParam(params, 'ViewID');
        if (!viewId) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Parameter "ViewID" is required to update a user view.',
                Params: params.Params,
            };
        }

        const updatePermError = this.CheckUserViewsEntityPermission(provider, contextUser, 'Update', params);
        if (updatePermError) {
            return updatePermError;
        }

        const loadedView = await this.loadOwnedView(provider, viewId, contextUser, params);
        if ('error' in loadedView) {
            return loadedView.error;
        }
        const view = loadedView.view;

        const entityRes = this.ResolveTargetEntity(provider, undefined, view.EntityID, contextUser, params);
        if ('error' in entityRes) {
            return entityRes.error;
        }
        const entityInfo = entityRes.entityInfo;

        const agentReadPolicy = await this.EvaluateAgentReadPolicy(entityInfo.Name, contextUser, provider, params);
        if ('error' in agentReadPolicy) {
            return agentReadPolicy.error;
        }

        const validated = await this.validateUpdateInput(
            params,
            provider,
            view,
            entityInfo,
            contextUser,
            agentReadPolicy.deniedPatterns
        );
        if ('error' in validated) {
            return validated.error;
        }
        const input = validated.data;

        const policyCeiling = await this.EvaluateMutationPolicyCeiling(
            'Update',
            input.WriteFields,
            contextUser,
            provider,
            params
        );
        if (policyCeiling.blocked) {
            if (policyCeiling.isReadOnlyCeiling) {
                this.SetOutputParam(params, 'DraftViewSpec', this.buildDraftSpec(entityInfo, input));
            }
            return {
                Success: false,
                ResultCode: policyCeiling.resultCode,
                Message: policyCeiling.message,
                Params: params.Params,
            };
        }

        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const smartDryRun = await this.ResolveAndScreenSmartFilterForDryRun(
            provider,
            entityInfo,
            contextUser,
            view,
            input.SmartFilterEnabled,
            input.SmartFilterPrompt,
            input.AlternateBaseView,
            deniedReadFields,
            agentReadPolicy.deniedPatterns,
            params
        );
        if ('error' in smartDryRun) {
            return smartDryRun.error;
        }
        if (smartDryRun.generated && smartDryRun.whereClause) {
            input.SmartFilterWhereClause = smartDryRun.whereClause;
            input.SmartFilterExplanation = smartDryRun.explanation;
        }

        const compiled = this.CompileDryRunWhereClause(
            entityInfo,
            contextUser,
            input.CustomWhereClause,
            input.WhereClause ?? undefined,
            input.SmartFilterEnabled,
            smartDryRun.whereClause,
            input.FilterState,
            params
        );
        if ('error' in compiled) {
            return compiled.error;
        }

        const orderBy = this.BuildOrderByString(input.SortState);
        const dryRun = await this.RunDryRunValidation(
            params,
            entityInfo,
            contextUser,
            compiled.extraFilter,
            orderBy,
            input.AlternateBaseView,
            compiled.filter
        );
        if ('error' in dryRun) {
            return dryRun.error;
        }

        return this.persistUpdatedView(params, view, entityInfo, input, dryRun.totalRowCount);
    }

    private async loadOwnedView(
        provider: IMetadataProvider,
        viewId: string,
        contextUser: UserInfo,
        params: RunActionParams
    ): Promise<{ view: MJUserViewEntityExtended } | { error: ActionResultSimple }> {
        const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
        if (!view) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'VIEW_NOT_FOUND',
                    Message: 'Failed to instantiate MJ: User Views entity object.',
                    Params: params.Params,
                },
            };
        }

        const loaded = await view.Load(viewId);
        if (!loaded) {
            const msg = view.LatestResult?.CompleteMessage ?? '';
            const isPerm = msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('denied');
            return {
                error: {
                    Success: false,
                    ResultCode: isPerm ? 'PERMISSION_DENIED' : 'VIEW_NOT_FOUND',
                    Message: isPerm ? `Permission denied loading User View '${viewId}'.` : `User View '${viewId}' not found.`,
                    Params: params.Params,
                },
            };
        }

        const ownerError = this.CheckEntityUpdateOwnership(view, contextUser, params);
        if (ownerError) {
            return { error: ownerError };
        }
        return { view };
    }

    private async validateUpdateInput(
        params: RunActionParams,
        provider: IMetadataProvider,
        view: MJUserViewEntityExtended,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        agentDeniedPatterns: readonly string[]
    ): Promise<{ data: ValidatedUpdateInput } | { error: ActionResultSimple }> {
        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const writeFields: string[] = [];

        const providedCustom = this.GetBooleanParam(params, 'CustomWhereClause');
        const effectiveCustomWhereClause = providedCustom ?? Boolean(view.CustomWhereClause);
        const providedWhereClause = this.GetStringParam(params, 'WhereClause');

        // Enforce owner-only CustomWhereClause if enabling it, modifying an existing CustomWhereClause view's SQL, or passing raw WhereClause
        const touchingCustomSql =
            providedCustom === true ||
            (Boolean(view.CustomWhereClause) && (providedWhereClause !== undefined || providedCustom !== undefined)) ||
            providedWhereClause !== undefined;
        if (touchingCustomSql) {
            const ownerGateError = this.EnforceCustomWhereClauseOwnerGate(
                effectiveCustomWhereClause,
                providedWhereClause,
                contextUser,
                params
            );
            if (ownerGateError) {
                return { error: ownerGateError };
            }
        }

        if (providedWhereClause) {
            const whereFlsError = CheckWhereClauseForDeniedFields(
                providedWhereClause,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                this.ResolveSqlDialect(provider),
                params
            );
            if (whereFlsError) {
                return { error: whereFlsError };
            }
            writeFields.push('WhereClause');
        }
        if (providedCustom !== undefined) {
            writeFields.push('CustomWhereClause');
        }

        const columnsParam = this.GetJsonParam(params, 'Columns');
        if (columnsParam.error) {
            return { error: columnsParam.error };
        }
        let columns: MJUserViewEntity_IGridColumnSetting[] | undefined;
        if (columnsParam.provided) {
            const colResult = ValidateAndBuildColumns(
                columnsParam.value,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params
            );
            if ('error' in colResult) {
                return { error: colResult.error };
            }
            columns = colResult.columns;
            writeFields.push('GridState');
        } else {
            const existingGrid = this.parseExistingGridState(view);
            if (existingGrid?.columnSettings) {
                columns = ScrubDeniedColumnSettings(existingGrid.columnSettings, deniedReadFields, agentDeniedPatterns);
            }
        }

        const sortParam = this.GetJsonParam(params, 'SortBy');
        let sortState: MJUserViewEntity_ISortStateItem[] | null = this.parseExistingSortState(view);
        if (sortParam.provided) {
            if (sortParam.error && typeof this.GetParamValue(params, 'SortBy') !== 'string') {
                return { error: sortParam.error };
            }
            const rawSort = sortParam.error ? this.GetStringParam(params, 'SortBy') : sortParam.value;
            const sortResult = ValidateAndNormalizeSortBy(
                rawSort,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params
            );
            if ('error' in sortResult) {
                return { error: sortResult.error };
            }
            sortState = sortResult.sortItems;
            writeFields.push('SortState');
        }

        const filterParam = this.GetJsonParam(params, 'FilterStateJson', 'FilterState');
        if (filterParam.error) {
            return { error: filterParam.error };
        }
        let filterState: CompositeFilterDescriptor | null = this.parseExistingFilterState(view);
        if (filterParam.provided) {
            const filterResult = ValidateAndNormalizeFilterState(
                filterParam.value,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params,
                { Entities: provider.Entities, ContextUser: contextUser }
            );
            if ('error' in filterResult) {
                return { error: filterResult.error };
            }
            filterState = filterResult.filterState;
            writeFields.push('FilterState');
        }

        const displayParam = this.GetJsonParam(params, 'DisplayStateJson', 'DisplayState');
        if (displayParam.error) {
            return { error: displayParam.error };
        }
        let displayState: ValidatedUserViewDisplayState | null = this.parseExistingDisplayState(view);
        const rawDefaultMode =
            displayParam.provided &&
            displayParam.value &&
            typeof displayParam.value === 'object' &&
            !Array.isArray(displayParam.value) &&
            typeof displayParam.value['defaultMode'] === 'string'
                ? displayParam.value['defaultMode']
                : displayState?.defaultMode;

        const requestedTypeName = this.GetStringParam(params, 'ViewTypeName');
        const requestedTypeId =
            this.GetStringParam(params, 'ViewTypeID') ?? (!requestedTypeName ? (view.ViewTypeID ?? undefined) : undefined);
        const viewTypeResult = await this.ResolveViewType(
            params,
            contextUser,
            requestedTypeName,
            requestedTypeId,
            rawDefaultMode
        );
        if ('error' in viewTypeResult) {
            return { error: viewTypeResult.error };
        }
        if (requestedTypeName || this.GetStringParam(params, 'ViewTypeID')) {
            writeFields.push('ViewTypeID');
        }

        if (displayParam.provided) {
            const displayResult = ValidateDisplayState(
                displayParam.value,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params,
                {
                    ActiveViewTypeName: viewTypeResult.viewType.Name,
                    ViewTypeNameById: viewTypeResult.viewTypeNameById,
                }
            );
            if ('error' in displayResult) {
                return { error: displayResult.error };
            }
            displayState = displayResult.displayState;
            writeFields.push('DisplayState');
        }

        const viewTypeConfigParam = this.GetJsonParam(params, 'ViewTypeConfigJson', 'ViewTypeConfig');
        if (viewTypeConfigParam.error) {
            return { error: viewTypeConfigParam.error };
        }
        if (viewTypeConfigParam.provided) {
            const configResult = ValidateAndNormalizeViewTypeConfig(
                viewTypeResult.viewType.Name,
                viewTypeConfigParam.value,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                params
            );
            if ('error' in configResult) {
                return { error: configResult.error };
            }
            displayState = MergeViewTypeConfigIntoDisplayState(
                displayState,
                viewTypeResult.viewType.ID,
                viewTypeResult.viewType.Name,
                configResult.normalizedConfig,
                Boolean(requestedTypeName || this.GetStringParam(params, 'ViewTypeID')) || !displayState
            );
            if (!writeFields.includes('DisplayState')) {
                writeFields.push('DisplayState');
            }
        }

        const name = this.GetStringParam(params, 'Name') ?? view.Name;
        if (this.GetStringParam(params, 'Name')) writeFields.push('Name');

        const descriptionParam = this.GetParamValue(params, 'Description');
        const description =
            descriptionParam !== undefined
                ? (descriptionParam === null ? null : String(descriptionParam))
                : view.Description;
        if (descriptionParam !== undefined) writeFields.push('Description');

        const categoryParam = this.GetStringParam(params, 'CategoryID');
        const categoryId = categoryParam ?? view.CategoryID;
        if (categoryParam) writeFields.push('CategoryID');

        const isSharedParam = this.GetBooleanParam(params, 'IsShared');
        const isShared = isSharedParam ?? Boolean(view.IsShared);
        if (isSharedParam !== undefined) writeFields.push('IsShared');

        const isDefaultParam = this.GetBooleanParam(params, 'IsDefault');
        const isDefault = isDefaultParam ?? Boolean(view.IsDefault);
        if (isDefaultParam !== undefined) writeFields.push('IsDefault');

        const smartEnabledParam = this.GetBooleanParam(params, 'SmartFilterEnabled');
        const smartFilterEnabled = smartEnabledParam ?? Boolean(view.SmartFilterEnabled);
        if (smartEnabledParam !== undefined) writeFields.push('SmartFilterEnabled');

        const smartPromptParam = this.GetStringParam(params, 'SmartFilterPrompt');
        const smartFilterPrompt = smartPromptParam ?? view.SmartFilterPrompt;
        if (smartPromptParam !== undefined) writeFields.push('SmartFilterPrompt');

        if (smartFilterEnabled && (!smartFilterPrompt || !smartFilterPrompt.trim())) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'SmartFilterPrompt is required when SmartFilterEnabled is true.',
                    Params: params.Params,
                },
            };
        }

        const effectiveWhereClause = providedWhereClause !== undefined ? providedWhereClause : view.WhereClause;
        const altRaw = displayState?.alternateBaseView?.trim();

        return {
            data: {
                Name: name,
                Description: description,
                CategoryID: categoryId,
                IsShared: isShared,
                IsDefault: isDefault,
                CustomWhereClause: effectiveCustomWhereClause,
                WhereClause: effectiveWhereClause,
                SmartFilterEnabled: smartFilterEnabled,
                SmartFilterPrompt: smartFilterPrompt,
                Columns: columns,
                SortState: sortState,
                FilterState: filterState,
                DisplayState: displayState,
                ViewType: viewTypeResult.viewType,
                AlternateBaseView: altRaw && altRaw.length > 0 ? altRaw : undefined,
                WriteFields: writeFields.length > 0 ? writeFields : ['Name'],
                HasWhereClauseOverride: providedWhereClause !== undefined,
            },
        };
    }

    private async persistUpdatedView(
        params: RunActionParams,
        view: MJUserViewEntityExtended,
        entityInfo: EntityInfo,
        input: ValidatedUpdateInput,
        sampleTotalRowCount: number
    ): Promise<ActionResultSimple> {
        view.Name = input.Name;
        view.Description = input.Description;
        view.CategoryID = input.CategoryID;
        view.IsShared = input.IsShared;
        view.IsDefault = input.IsDefault;
        view.ViewTypeID = input.ViewType.ID;
        view.CustomWhereClause = input.CustomWhereClause;
        view.SmartFilterEnabled = input.SmartFilterEnabled;
        view.SmartFilterPrompt = input.SmartFilterPrompt;
        if (input.SmartFilterEnabled && input.SmartFilterWhereClause) {
            view.SmartFilterWhereClause = input.SmartFilterWhereClause;
            if (input.SmartFilterExplanation !== undefined) {
                view.SmartFilterExplanation = input.SmartFilterExplanation;
            }
        }
        if (input.HasWhereClauseOverride && input.CustomWhereClause) {
            view.WhereClause = input.WhereClause;
        }
        if (input.FilterState) {
            view.FilterState = JSON.stringify(input.FilterState);
        }
        view.SortStateObject = input.SortState;
        const existingGrid = this.parseExistingGridState(view);
        const columns = input.Columns ?? existingGrid?.columnSettings ?? [];
        view.GridStateObject = this.BuildGridState(columns, input.SortState, existingGrid);
        if (input.DisplayState) {
            view.DisplayStateObject = input.DisplayState as MJUserViewEntity_IDisplayState;
            view.DisplayState = JSON.stringify(input.DisplayState);
        }

        const saved = await view.Save();
        if (!saved) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: `Failed to update user view '${view.Name}': ${view.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                Params: params.Params,
            };
        }

        this.EmitViewSuccessOutputs(
            params,
            view.ID,
            view.Name,
            entityInfo.Name,
            input.ViewType.Name,
            sampleTotalRowCount
        );
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Updated User View "${view.Name}" on "${entityInfo.Name}" (${sampleTotalRowCount} matching row(s)).`,
            Params: params.Params,
        };
    }

    private parseExistingGridState(view: MJUserViewEntityExtended): MJUserViewEntity_IGridState | null {
        if (view.GridStateObject) {
            return view.GridStateObject;
        }
        return view.GridState ? SafeJSONParse<MJUserViewEntity_IGridState>(view.GridState) : null;
    }

    private parseExistingSortState(view: MJUserViewEntityExtended): MJUserViewEntity_ISortStateItem[] | null {
        if (view.SortStateObject) {
            return view.SortStateObject;
        }
        return view.SortState ? SafeJSONParse<MJUserViewEntity_ISortStateItem[]>(view.SortState) : null;
    }

    private parseExistingFilterState(view: MJUserViewEntityExtended): CompositeFilterDescriptor | null {
        if (view.FilterState) {
            return SafeJSONParse<CompositeFilterDescriptor>(view.FilterState);
        }
        return null;
    }

    private parseExistingDisplayState(view: MJUserViewEntityExtended): ValidatedUserViewDisplayState | null {
        const parsed = view.DisplayStateObject
            ? ({ ...view.DisplayStateObject } as ValidatedUserViewDisplayState)
            : view.DisplayState
              ? SafeJSONParse<ValidatedUserViewDisplayState>(view.DisplayState)
              : null;
        if (parsed) {
            const rawConfigs = (parsed as Record<string, unknown>)['viewTypeConfigs'];
            if (rawConfigs && typeof rawConfigs === 'object' && !Array.isArray(rawConfigs)) {
                (parsed as Record<string, unknown>)['viewTypeConfigs'] = NormalizeViewTypeConfigs(rawConfigs);
            }
        }
        return parsed;
    }

    private buildDraftSpec(entityInfo: EntityInfo, input: ValidatedUpdateInput): UserViewDraftSpec {
        return {
            EntityName: entityInfo.Name,
            Name: input.Name,
            Description: input.Description,
            ViewTypeName: input.ViewType.Name,
            IsShared: input.IsShared,
            IsDefault: input.IsDefault,
            Columns: input.Columns,
            FilterState: input.FilterState,
            SortState: input.SortState,
            DisplayState: input.DisplayState,
            SmartFilterEnabled: input.SmartFilterEnabled,
            SmartFilterPrompt: input.SmartFilterPrompt,
        };
    }
}
