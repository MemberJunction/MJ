import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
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

interface ValidatedQueryUpdateInput {
    Name: string;
    SQL: string;
    SQLChanged: boolean;
    Description: string | null;
    CategoryID: string | null;
    UserQuestion: string | null;
    Reusable: boolean;
    Status: MJQueryEntityExtended['Status'];
    ViewType: ResolvedQueryViewTypeInfo;
    DisplayState: CanonicalQueryDisplayState | null;
    CacheEnabled?: boolean;
    CacheTTLMinutes?: number | null;
    WriteFields: string[];
}

/**
 * Symmetric CoreAction updating an existing `MJ: Queries` record (including `ViewTypeID` and
 * canonical camelCase `DisplayState`).
 *
 * Enforces:
 * - Authenticated `ContextUser`, `MJ: Queries` `CanUpdate`, and ownership (`OwnerUserID === contextUser.ID` or Owner user)
 * - Read-only agent policy ceiling (refuses `.Save()`, returns `DraftQuerySpec`)
 * - Read-only SQL safety & FLS gate whenever `SQL` is modified
 * - Non-Owner `Status` elevation block (only Owner-type users may set `Status = 'Approved'`)
 * - Strict canonical camelCase `DisplayState` & `ViewTypeConfigJson` validation across all 13 ViewTypes
 */
@RegisterClass(BaseAction, 'Update Saved Query')
export class UpdateSavedQueryAction extends BaseSavedQueryAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const queryId = this.GetStringParam(params, 'QueryID');
        if (!queryId) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Parameter "QueryID" is required to update a saved query.',
                Params: params.Params,
            };
        }

        const permErr = this.CheckQueriesEntityPermission(provider, contextUser, 'Update', params);
        if (permErr) {
            return permErr;
        }

        const readPolicy = await this.EvaluateQueryReadPolicy(contextUser, provider, params);
        if ('error' in readPolicy) {
            return readPolicy.error;
        }

        const loaded = await this.loadOwnedQuery(provider, queryId, contextUser, params);
        if ('error' in loaded) {
            return loaded.error;
        }
        const query = loaded.query;

        const validated = await this.validateUpdate(params, provider, query, contextUser, readPolicy.deniedPatterns);
        if ('error' in validated) {
            return validated.error;
        }
        const input = validated.data;

        const ceiling = await this.EvaluateQueryMutationPolicyCeiling(
            'Update',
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

        if (input.SQLChanged) {
            const sqlErr = this.ValidateQuerySqlForUser(input.SQL, provider, contextUser, params);
            if (sqlErr) {
                return sqlErr;
            }
        }

        return this.persistUpdate(params, query, input);
    }

    private async loadOwnedQuery(
        provider: IMetadataProvider,
        queryId: string,
        contextUser: UserInfo,
        params: RunActionParams
    ): Promise<{ query: MJQueryEntityExtended } | { error: ActionResultSimple }> {
        const query = await provider.GetEntityObject<MJQueryEntityExtended>('MJ: Queries', contextUser);
        if (!query) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'QUERY_NOT_FOUND',
                    Message: 'Failed to instantiate MJ: Queries entity object.',
                    Params: params.Params,
                },
            };
        }
        const ok = await query.Load(queryId);
        if (!ok) {
            const msg = query.LatestResult?.CompleteMessage ?? '';
            const isPerm = msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('denied');
            return {
                error: {
                    Success: false,
                    ResultCode: isPerm ? 'PERMISSION_DENIED' : 'QUERY_NOT_FOUND',
                    Message: isPerm ? `Permission denied loading query '${queryId}'.` : `Saved Query '${queryId}' not found.`,
                    Params: params.Params,
                },
            };
        }
        const ownerErr = this.CheckQueryUpdateOwnership(query, contextUser, params);
        if (ownerErr) {
            return { error: ownerErr };
        }
        return { query };
    }

    private async validateUpdate(
        params: RunActionParams,
        provider: IMetadataProvider,
        query: MJQueryEntityExtended,
        contextUser: UserInfo,
        agentDeniedPatterns: readonly string[]
    ): Promise<{ data: ValidatedQueryUpdateInput } | { error: ActionResultSimple }> {
        const writeFields: string[] = [];

        const providedName = this.GetStringParam(params, 'Name');
        const name = providedName ?? query.Name;
        if (providedName) writeFields.push('Name');

        const providedSql = this.GetStringParam(params, 'SQL');
        const sql = providedSql ?? query.SQL;
        const sqlChanged = providedSql !== undefined;
        if (sqlChanged) writeFields.push('SQL');

        const providedStatus = this.GetStringParam(params, 'Status') as MJQueryEntityExtended['Status'] | undefined;
        let status = query.Status;
        if (providedStatus) {
            if (providedStatus === 'Approved' && query.Status !== 'Approved' && !this.CanApproveQueries(contextUser, provider)) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'PERMISSION_DENIED',
                        Message: 'Only an administrator (Owner-type user) may approve a saved query.',
                        Params: params.Params,
                    },
                };
            }
            status = providedStatus;
            writeFields.push('Status');
        }

        const requestedTypeName = this.GetStringParam(params, 'ViewTypeName');
        const requestedTypeId =
            this.GetStringParam(params, 'ViewTypeID') ?? (!requestedTypeName ? (query.ViewTypeID ?? undefined) : undefined);
        const viewTypeRes = await this.ResolveViewType(params, contextUser, requestedTypeName, requestedTypeId);
        if ('error' in viewTypeRes) {
            return viewTypeRes;
        }
        if (requestedTypeName || this.GetStringParam(params, 'ViewTypeID')) {
            writeFields.push('ViewTypeID');
        }

        const deniedFields = this.CollectCatalogDeniedFields(provider, contextUser);
        let displayState: CanonicalQueryDisplayState | null = query.DisplayState
            ? SafeJSONParse<CanonicalQueryDisplayState>(query.DisplayState)
            : null;

        const displayParam = this.GetJsonParam(params, 'DisplayStateJson', 'DisplayState');
        if (displayParam.error) {
            return { error: displayParam.error };
        }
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
            writeFields.push('DisplayState');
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
            if (!writeFields.includes('DisplayState')) {
                writeFields.push('DisplayState');
            }
        }

        const descVal = this.GetParamValue(params, 'Description');
        const description = descVal !== undefined ? (descVal === null ? null : String(descVal)) : query.Description;
        if (descVal !== undefined) writeFields.push('Description');

        const catId = this.GetStringParam(params, 'CategoryID') ?? query.CategoryID;
        if (this.GetStringParam(params, 'CategoryID')) writeFields.push('CategoryID');

        const userQuestion = this.GetStringParam(params, 'UserQuestion') ?? query.UserQuestion;
        if (this.GetStringParam(params, 'UserQuestion')) writeFields.push('UserQuestion');

        const reusableParam = this.GetBooleanParam(params, 'Reusable');
        const reusable = reusableParam ?? Boolean(query.Reusable);
        if (reusableParam !== undefined) writeFields.push('Reusable');

        const cacheEnabled = this.GetBooleanParam(params, 'CacheEnabled');
        if (cacheEnabled !== undefined) writeFields.push('CacheEnabled');

        const cacheTTL = this.GetNumberParam(params, 'CacheTTLMinutes');
        if (cacheTTL !== undefined) writeFields.push('CacheTTLMinutes');

        return {
            data: {
                Name: name,
                SQL: sql,
                SQLChanged: sqlChanged,
                Description: description,
                CategoryID: catId,
                UserQuestion: userQuestion,
                Reusable: reusable,
                Status: status,
                ViewType: viewTypeRes.viewType,
                DisplayState: displayState,
                CacheEnabled: cacheEnabled,
                CacheTTLMinutes: cacheTTL !== undefined ? Math.max(0, Math.trunc(cacheTTL)) : undefined,
                WriteFields: writeFields.length > 0 ? writeFields : ['Name'],
            },
        };
    }

    private async persistUpdate(
        params: RunActionParams,
        query: MJQueryEntityExtended,
        input: ValidatedQueryUpdateInput
    ): Promise<ActionResultSimple> {
        query.Name = input.Name;
        query.SQL = input.SQL;
        query.Description = input.Description;
        query.CategoryID = input.CategoryID;
        query.UserQuestion = input.UserQuestion;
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
                Message: `Failed to update query '${query.Name}': ${query.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                Params: params.Params,
            };
        }

        this.EmitQuerySuccessOutputs(params, query, input.ViewType.Name);
        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Updated Saved Query "${query.Name}" (Status: ${query.Status}, ViewType: ${input.ViewType.Name}).`,
            Params: params.Params,
        };
    }

    private buildDraftSpec(input: ValidatedQueryUpdateInput): SavedQueryDraftSpec {
        return {
            Name: input.Name,
            Description: input.Description,
            CategoryID: input.CategoryID,
            UserQuestion: input.UserQuestion,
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
