import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseSavedQueryAction,
    type ResolvedQueryViewTypeInfo,
    type SavedQueryDraftSpec,
} from './base-saved-query.action';
import {
    MergeQueryViewTypeConfig,
    ValidateQueryDisplayState,
    ValidateQueryViewTypeConfig,
    type CanonicalQueryDisplayState,
} from './query-display-validation';

interface ValidatedQueryCreateInput {
    Name: string;
    SQL: string;
    Description?: string;
    CategoryID?: string;
    UserQuestion?: string;
    Reusable: boolean;
    Status: MJQueryEntityExtended['Status'];
    ViewType: ResolvedQueryViewTypeInfo;
    DisplayState: CanonicalQueryDisplayState | null;
    CacheEnabled?: boolean;
    CacheTTLMinutes?: number | null;
    WriteFields: string[];
}

/**
 * Symmetric CoreAction creating a saved `MJ: Queries` record with optional `ViewTypeID` and
 * canonical camelCase `DisplayState` (`IDisplayConfiguration`).
 *
 * Enforces:
 * - Authenticated `ContextUser` and `MJ: Queries` `CanCreate`
 * - Read-only agent policy ceiling (refuses `.Save()`, returns `DraftQuerySpec`)
 * - Read-only SQL safety & FLS gate (`SQLExpressionValidator` + `FieldSecuritySQLGate`)
 * - Non-Owner `Status` gating (non-Owner cannot create directly as `'Approved'`)
 * - Strict canonical camelCase `DisplayState` & `ViewTypeConfigJson` validation across all 13 ViewTypes
 */
@RegisterClass(BaseAction, 'Create Saved Query')
export class CreateSavedQueryAction extends BaseSavedQueryAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const permErr = this.CheckQueriesEntityPermission(provider, contextUser, 'Create', params);
        if (permErr) {
            return permErr;
        }

        const readPolicy = await this.EvaluateQueryReadPolicy(contextUser, provider, params);
        if ('error' in readPolicy) {
            return readPolicy.error;
        }

        const validated = await this.validateInput(params, provider, contextUser, readPolicy.deniedPatterns);
        if ('error' in validated) {
            return validated.error;
        }
        const input = validated.data;

        const ceiling = await this.EvaluateQueryMutationPolicyCeiling(
            'Create',
            input.WriteFields,
            contextUser,
            provider,
            params
        );
        if (ceiling.blocked) {
            if (ceiling.isReadOnlyCeiling) {
                this.SetOutputParam(params, 'DraftQuerySpec', this.buildDraftSpec(input));
            }
            return {
                Success: false,
                ResultCode: ceiling.resultCode,
                Message: ceiling.message,
                Params: params.Params,
            };
        }

        const sqlErr = this.ValidateQuerySqlForUser(input.SQL, provider, contextUser, params);
        if (sqlErr) {
            return sqlErr;
        }

        return this.persistQuery(params, provider, contextUser, input);
    }

    private async validateInput(
        params: RunActionParams,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        agentDeniedPatterns: readonly string[]
    ): Promise<{ data: ValidatedQueryCreateInput } | { error: ActionResultSimple }> {
        const name = this.GetStringParam(params, 'Name');
        if (!name) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Parameter "Name" is required to create a saved query.',
                    Params: params.Params,
                },
            };
        }
        const sql = this.GetStringParam(params, 'SQL');
        if (!sql) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Parameter "SQL" is required to create a saved query.',
                    Params: params.Params,
                },
            };
        }

        const requestedStatus = this.GetStringParam(params, 'Status') as MJQueryEntityExtended['Status'] | undefined;
        let status: MJQueryEntityExtended['Status'] = 'Pending';
        if (requestedStatus) {
            if (requestedStatus === 'Approved' && !this.CanApproveQueries(contextUser, provider)) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'PERMISSION_DENIED',
                        Message: 'Only an administrator (Owner-type user) may create a query directly with Status="Approved".',
                        Params: params.Params,
                    },
                };
            }
            status = requestedStatus;
        }

        const viewTypeRes = await this.ResolveViewType(
            params,
            contextUser,
            this.GetStringParam(params, 'ViewTypeName'),
            this.GetStringParam(params, 'ViewTypeID')
        );
        if ('error' in viewTypeRes) {
            return viewTypeRes;
        }

        const deniedFields = this.CollectCatalogDeniedFields(provider, contextUser);
        const displayParam = this.GetJsonParam(params, 'DisplayStateJson', 'DisplayState');
        if (displayParam.error) {
            return { error: displayParam.error };
        }
        let displayState: CanonicalQueryDisplayState | null = null;
        if (displayParam.provided) {
            const dsRes = ValidateQueryDisplayState(displayParam.value, {
                ActiveViewTypeName: viewTypeRes.viewType.Name,
                ViewTypeNameById: viewTypeRes.viewTypeNameById,
                DeniedFields: deniedFields,
                AgentDeniedPatterns: agentDeniedPatterns,
                Params: params,
            });
            if ('error' in dsRes) {
                return dsRes;
            }
            displayState = dsRes.displayState;
        }

        const cfgParam = this.GetJsonParam(params, 'ViewTypeConfigJson', 'ViewTypeConfig');
        if (cfgParam.error) {
            return { error: cfgParam.error };
        }
        if (cfgParam.provided) {
            const cfgRes = ValidateQueryViewTypeConfig(viewTypeRes.viewType.Name, cfgParam.value, {
                DeniedFields: deniedFields,
                AgentDeniedPatterns: agentDeniedPatterns,
                Params: params,
            });
            if ('error' in cfgRes) {
                return cfgRes;
            }
            displayState = MergeQueryViewTypeConfig(
                displayState,
                viewTypeRes.viewType.ID,
                viewTypeRes.viewType.Name,
                cfgRes.normalizedConfig
            );
        }

        const cacheEnabled = this.GetBooleanParam(params, 'CacheEnabled');
        const cacheTTLMinutes = this.GetNumberParam(params, 'CacheTTLMinutes');
        const reusable = this.GetBooleanParam(params, 'Reusable') ?? false;
        const writeFields = [
            'Name',
            'SQL',
            'Status',
            'Reusable',
            'OwnerUserID',
            ...(viewTypeRes.viewType.ID ? ['ViewTypeID'] : []),
            ...(displayState ? ['DisplayState'] : []),
            ...(cacheEnabled !== undefined ? ['CacheEnabled'] : []),
            ...(cacheTTLMinutes !== undefined ? ['CacheTTLMinutes'] : []),
        ];

        return {
            data: {
                Name: name,
                SQL: sql,
                Description: this.GetStringParam(params, 'Description'),
                CategoryID: this.GetStringParam(params, 'CategoryID'),
                UserQuestion: this.GetStringParam(params, 'UserQuestion'),
                Reusable: reusable,
                Status: status,
                ViewType: viewTypeRes.viewType,
                DisplayState: displayState,
                CacheEnabled: cacheEnabled,
                CacheTTLMinutes: cacheTTLMinutes !== undefined ? Math.max(0, Math.trunc(cacheTTLMinutes)) : undefined,
                WriteFields: writeFields,
            },
        };
    }

    private async persistQuery(
        params: RunActionParams,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        input: ValidatedQueryCreateInput
    ): Promise<ActionResultSimple> {
        const query = await provider.GetEntityObject<MJQueryEntityExtended>('MJ: Queries', contextUser);
        if (!query) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: 'Failed to instantiate MJ: Queries entity object.',
                Params: params.Params,
            };
        }

        query.NewRecord();
        query.OwnerUserID = contextUser.ID;
        query.Name = input.Name;
        query.SQL = input.SQL;
        query.Description = input.Description ?? null;
        query.CategoryID = input.CategoryID ?? null;
        query.UserQuestion = input.UserQuestion ?? null;
        query.Reusable = input.Reusable;
        query.Status = input.Status;
        query.ViewTypeID = input.ViewType.ID;
        if (input.DisplayState) {
            query.DisplayState = JSON.stringify(input.DisplayState);
        }
        if (input.CacheEnabled !== undefined) {
            query.CacheEnabled = input.CacheEnabled;
        }
        if (input.CacheTTLMinutes !== undefined) {
            query.CacheTTLMinutes = input.CacheTTLMinutes;
        }

        const saved = await query.Save();
        if (!saved) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: `Failed to save query '${input.Name}': ${query.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                Params: params.Params,
            };
        }

        this.EmitQuerySuccessOutputs(params, query, input.ViewType.Name);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Created Saved Query "${query.Name}" (Status: ${query.Status}, ViewType: ${input.ViewType.Name}).`,
            Params: params.Params,
        };
    }

    private buildDraftSpec(input: ValidatedQueryCreateInput): SavedQueryDraftSpec {
        return {
            Name: input.Name,
            Description: input.Description ?? null,
            CategoryID: input.CategoryID ?? null,
            UserQuestion: input.UserQuestion ?? null,
            SQL: input.SQL,
            Reusable: input.Reusable,
            Status: input.Status,
            ViewTypeName: input.ViewType.Name,
            DisplayState: input.DisplayState,
            CacheEnabled: input.CacheEnabled,
            CacheTTLMinutes: input.CacheTTLMinutes,
        };
    }
}
