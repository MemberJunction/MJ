import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { CompositeFilterDescriptor, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    MJUserViewEntityExtended,
    MJUserViewEntity_IDisplayState,
    MJUserViewEntity_IGridColumnSetting,
    MJUserViewEntity_ISortStateItem,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseUserViewAction, type ResolvedViewTypeInfo, type UserViewDraftSpec } from './base-user-view.action';
import {
    BuildDefaultColumnSettings,
    CheckWhereClauseForDeniedFields,
    MergeViewTypeConfigIntoDisplayState,
    ValidateAndBuildColumns,
    ValidateAndNormalizeFilterState,
    ValidateAndNormalizeSortBy,
    ValidateAndNormalizeViewTypeConfig,
    ValidateDisplayState,
    type ValidatedUserViewDisplayState,
} from './user-view-validation';

/** Validated and FLS-checked inputs ready for dry-run probing and persistence on create. */
interface ValidatedCreateInput {
    Name: string;
    Description?: string;
    CategoryID?: string;
    IsShared: boolean;
    IsDefault: boolean;
    CustomWhereClause: boolean;
    WhereClause?: string;
    SmartFilterEnabled: boolean;
    SmartFilterPrompt?: string;
    SmartFilterWhereClause?: string;
    SmartFilterExplanation?: string;
    Columns: MJUserViewEntity_IGridColumnSetting[];
    SortState: MJUserViewEntity_ISortStateItem[] | null;
    FilterState: CompositeFilterDescriptor;
    DisplayState: ValidatedUserViewDisplayState | null;
    ViewType: ResolvedViewTypeInfo;
    AlternateBaseView?: string;
    WriteFields: string[];
}

/**
 * Typed CoreAction that creates a new `MJ: User Views` record after enforcing:
 * - Authenticated `ContextUser` and target entity `CanRead` + `MJ: User Views` `CanCreate`
 * - `UI: Own Rows by UserID` ownership pinning (`UserID = contextUser.ID`)
 * - Owner-only `CustomWhereClause` authorization
 * - FLS `GetEffectiveDeniedReadFields(user)` + agent policy field scrubbing/rejection
 * - Read-only agent policy ceiling (refuses `.Save()` and returns `DraftViewSpec`)
 * - Mandatory dry-run `RunView` (`MaxRows: 1`) BEFORE `.Save()` returning `INVALID_FILTER` on failure
 */
@RegisterClass(BaseAction, 'Create User View')
export class CreateUserViewAction extends BaseUserViewAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const viewName = this.GetStringParam(params, 'Name');
        if (!viewName) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Parameter "Name" is required to create a user view.',
                Params: params.Params,
            };
        }

        const createPermError = this.CheckUserViewsEntityPermission(provider, contextUser, 'Create', params);
        if (createPermError) {
            return createPermError;
        }

        const entityRes = this.ResolveTargetEntity(
            provider,
            this.GetStringParam(params, 'EntityName'),
            this.GetStringParam(params, 'EntityID'),
            contextUser,
            params
        );
        if ('error' in entityRes) {
            return entityRes.error;
        }
        const entityInfo = entityRes.entityInfo;

        const agentReadPolicy = await this.EvaluateAgentReadPolicy(entityInfo.Name, contextUser, provider, params);
        if ('error' in agentReadPolicy) {
            return agentReadPolicy.error;
        }

        const validated = await this.validateCreateInput(
            params,
            provider,
            entityInfo,
            contextUser,
            viewName,
            agentReadPolicy.deniedPatterns
        );
        if ('error' in validated) {
            return validated.error;
        }
        const input = validated.data;

        const policyCeiling = await this.EvaluateMutationPolicyCeiling(
            'Create',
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
            null,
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
        if (smartDryRun.whereClause) {
            input.SmartFilterWhereClause = smartDryRun.whereClause;
            input.SmartFilterExplanation = smartDryRun.explanation;
        }

        const compiled = this.CompileDryRunWhereClause(
            entityInfo,
            contextUser,
            input.CustomWhereClause,
            input.WhereClause,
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

        return this.persistNewView(params, provider, entityInfo, contextUser, input, dryRun.totalRowCount);
    }

    private async validateCreateInput(
        params: RunActionParams,
        provider: IMetadataProvider,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        viewName: string,
        agentDeniedPatterns: readonly string[]
    ): Promise<{ data: ValidatedCreateInput } | { error: ActionResultSimple }> {
        const deniedReadFields = this.CollectDeniedFields(entityInfo, contextUser);
        const customWhereClause = this.GetBooleanParam(params, 'CustomWhereClause') ?? false;
        const whereClause = this.GetStringParam(params, 'WhereClause');
        const ownerGateError = this.EnforceCustomWhereClauseOwnerGate(customWhereClause, whereClause, contextUser, params);
        if (ownerGateError) {
            return { error: ownerGateError };
        }

        if (whereClause) {
            const whereFlsError = CheckWhereClauseForDeniedFields(
                whereClause,
                entityInfo,
                deniedReadFields,
                agentDeniedPatterns,
                this.ResolveSqlDialect(provider),
                params
            );
            if (whereFlsError) {
                return { error: whereFlsError };
            }
        }

        const columnsParam = this.GetJsonParam(params, 'Columns');
        if (columnsParam.error) {
            return { error: columnsParam.error };
        }
        let columns: MJUserViewEntity_IGridColumnSetting[];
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
        } else {
            columns = BuildDefaultColumnSettings(entityInfo, deniedReadFields, agentDeniedPatterns);
        }

        const sortParam = this.GetJsonParam(params, 'SortBy');
        let sortState: MJUserViewEntity_ISortStateItem[] | null = null;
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
        }

        const filterParam = this.GetJsonParam(params, 'FilterStateJson', 'FilterState');
        if (filterParam.error) {
            return { error: filterParam.error };
        }
        let filterState: CompositeFilterDescriptor = { logic: 'and', filters: [] };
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
        }

        const displayParam = this.GetJsonParam(params, 'DisplayStateJson', 'DisplayState');
        if (displayParam.error) {
            return { error: displayParam.error };
        }
        const rawDefaultMode =
            displayParam.provided &&
            displayParam.value &&
            typeof displayParam.value === 'object' &&
            !Array.isArray(displayParam.value) &&
            typeof displayParam.value['defaultMode'] === 'string'
                ? displayParam.value['defaultMode']
                : undefined;

        const viewTypeResult = await this.ResolveViewType(
            params,
            contextUser,
            this.GetStringParam(params, 'ViewTypeName'),
            this.GetStringParam(params, 'ViewTypeID'),
            rawDefaultMode
        );
        if ('error' in viewTypeResult) {
            return { error: viewTypeResult.error };
        }

        let displayState: ValidatedUserViewDisplayState | null = null;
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
                true
            );
        }

        const smartFilterEnabled = this.GetBooleanParam(params, 'SmartFilterEnabled') ?? false;
        const smartFilterPrompt = this.GetStringParam(params, 'SmartFilterPrompt');
        if (smartFilterEnabled && !smartFilterPrompt) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'SmartFilterPrompt is required when SmartFilterEnabled is true.',
                    Params: params.Params,
                },
            };
        }

        const writeFields = [
            'UserID',
            'EntityID',
            'Name',
            'GridState',
            'FilterState',
            'CustomWhereClause',
            'IsShared',
            'IsDefault',
            ...(sortState ? ['SortState'] : []),
            ...(displayState ? ['DisplayState'] : []),
            ...(whereClause ? ['WhereClause'] : []),
            ...(smartFilterEnabled ? ['SmartFilterEnabled', 'SmartFilterPrompt'] : []),
        ];

        const altRaw = displayState?.alternateBaseView?.trim();
        return {
            data: {
                Name: viewName,
                Description: this.GetStringParam(params, 'Description'),
                CategoryID: this.GetStringParam(params, 'CategoryID'),
                IsShared: this.GetBooleanParam(params, 'IsShared') ?? false,
                IsDefault: this.GetBooleanParam(params, 'IsDefault') ?? false,
                CustomWhereClause: customWhereClause,
                WhereClause: whereClause,
                SmartFilterEnabled: smartFilterEnabled,
                SmartFilterPrompt: smartFilterPrompt,
                Columns: columns,
                SortState: sortState,
                FilterState: filterState,
                DisplayState: displayState,
                ViewType: viewTypeResult.viewType,
                AlternateBaseView: altRaw && altRaw.length > 0 ? altRaw : undefined,
                WriteFields: writeFields,
            },
        };
    }

    private async persistNewView(
        params: RunActionParams,
        provider: IMetadataProvider,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        input: ValidatedCreateInput,
        sampleTotalRowCount: number
    ): Promise<ActionResultSimple> {
        const view = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', contextUser);
        if (!view) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: 'Failed to instantiate MJ: User Views entity object.',
                Params: params.Params,
            };
        }

        view.NewRecord();
        view.UserID = contextUser.ID;
        view.EntityID = entityInfo.ID;
        view.Name = input.Name;
        view.Description = input.Description ?? '';
        view.CategoryID = input.CategoryID ?? null;
        view.IsShared = input.IsShared;
        view.IsDefault = input.IsDefault;
        view.ViewTypeID = input.ViewType.ID;
        view.CustomWhereClause = input.CustomWhereClause;
        view.SmartFilterEnabled = input.SmartFilterEnabled;
        if (input.SmartFilterPrompt) {
            view.SmartFilterPrompt = input.SmartFilterPrompt;
        }
        if (input.SmartFilterEnabled && input.SmartFilterWhereClause) {
            view.SmartFilterWhereClause = input.SmartFilterWhereClause;
            if (input.SmartFilterExplanation !== undefined) {
                view.SmartFilterExplanation = input.SmartFilterExplanation;
            }
        }
        if (input.CustomWhereClause && input.WhereClause) {
            view.WhereClause = input.WhereClause;
        }
        view.FilterState = JSON.stringify(input.FilterState);
        view.SortStateObject = input.SortState;
        view.GridStateObject = this.BuildGridState(input.Columns, input.SortState);
        if (input.DisplayState) {
            view.DisplayStateObject = input.DisplayState as MJUserViewEntity_IDisplayState;
            view.DisplayState = JSON.stringify(input.DisplayState);
        }

        const saved = await view.Save();
        if (!saved) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: `Failed to save user view '${input.Name}': ${view.LatestResult?.CompleteMessage ?? 'unknown error'}`,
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
            Message: `Created User View "${view.Name}" on "${entityInfo.Name}" (${sampleTotalRowCount} matching row(s)).`,
            Params: params.Params,
        };
    }

    private buildDraftSpec(entityInfo: EntityInfo, input: ValidatedCreateInput): UserViewDraftSpec {
        return {
            EntityName: entityInfo.Name,
            Name: input.Name,
            Description: input.Description ?? null,
            ViewTypeName: input.ViewType.Name,
            IsShared: input.IsShared,
            IsDefault: input.IsDefault,
            Columns: input.Columns,
            FilterState: input.FilterState,
            SortState: input.SortState,
            DisplayState: input.DisplayState,
            SmartFilterEnabled: input.SmartFilterEnabled,
            SmartFilterPrompt: input.SmartFilterPrompt ?? null,
        };
    }
}
