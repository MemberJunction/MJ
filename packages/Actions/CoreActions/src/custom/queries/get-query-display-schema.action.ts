import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { QueryInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    BUILT_IN_VIEW_TYPE_NAMES,
    EvaluateMJDisplayAvailability,
    NormalizeBuiltInViewTypeName,
    QuerySchemaAdapter,
    ResolveSmartDisplayDefaultsForSchema,
    VIEW_TYPE_CONFIG_SCHEMAS,
    type ViewTypeConfigSchemaDescriptor,
} from '@memberjunction/viewing-core';
import { BaseSavedQueryAction } from './base-saved-query.action';
import {
    CollectQueryDeniedFields,
    QueryDisplayStateReferencesDeniedField,
    type CanonicalQueryDisplayState,
} from './query-display-validation';

/**
 * Symmetric read-only CoreAction for `MJ: Queries` mirroring `Get View Type Schema`.
 *
 * Returns the strongly-typed `ViewTypeConfigJson` schemas for all 13 built-in ViewTypes
 * (optionally narrowed by `ViewTypeName`). When `QueryID` or `QueryName` is supplied:
 * - Verifies `MJ: Queries` `CanRead`, `UserHasRunPermissions`, and `UserCanRun(contextUser)`
 * - Builds an FLS-filtered `IMJDatasetSchema` via `QuerySchemaAdapter.FromQuery`
 * - Emits `AvailableViewTypes` (13-modality evaluation), FLS-safe `RecommendedDefaults`,
 *   and scrubbed `CurrentDisplayState` (canonical camelCase `IDisplayConfiguration`)
 */
@RegisterClass(BaseAction, 'Get Query Display Schema')
export class GetQueryDisplaySchemaAction extends BaseSavedQueryAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const requestedViewType = this.GetStringParam(params, 'ViewTypeName');
        let schemas: ViewTypeConfigSchemaDescriptor[];
        if (requestedViewType) {
            const canonical = NormalizeBuiltInViewTypeName(requestedViewType);
            if (!canonical) {
                return {
                    Success: false,
                    ResultCode: 'VIEW_TYPE_NOT_FOUND',
                    Message: `Unsupported ViewTypeName '${requestedViewType}'. Valid built-in types: ${BUILT_IN_VIEW_TYPE_NAMES.join(', ')}.`,
                    Params: params.Params,
                };
            }
            schemas = [VIEW_TYPE_CONFIG_SCHEMAS[canonical]];
        } else {
            schemas = BUILT_IN_VIEW_TYPE_NAMES.map((name) => VIEW_TYPE_CONFIG_SCHEMAS[name]);
        }

        const queryId = this.GetStringParam(params, 'QueryID');
        const queryName = this.GetStringParam(params, 'QueryName');
        if (queryId || queryName) {
            const permErr = this.CheckQueriesEntityPermission(provider, contextUser, 'Read', params);
            if (permErr) {
                return permErr;
            }
            const readPolicy = await this.EvaluateQueryReadPolicy(contextUser, provider, params);
            if ('error' in readPolicy) {
                return readPolicy.error;
            }
            const inspectErr = await this.attachQuerySchemaOutputs(
                params,
                provider,
                contextUser,
                queryId,
                queryName,
                readPolicy.deniedPatterns
            );
            if (inspectErr) {
                return inspectErr;
            }
        }

        this.SetOutputParam(params, 'ViewTypeNames', [...BUILT_IN_VIEW_TYPE_NAMES]);
        this.SetOutputParam(params, 'Schemas', schemas);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: requestedViewType
                ? `Returned display schema for ViewType '${schemas[0].ViewType}' (${schemas[0].Properties.length} properties).`
                : `Returned display schemas for all ${schemas.length} built-in ViewTypes.`,
            Params: params.Params,
        };
    }

    private async attachQuerySchemaOutputs(
        params: RunActionParams,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        queryId: string | undefined,
        queryName: string | undefined,
        agentDeniedPatterns: readonly string[]
    ): Promise<ActionResultSimple | null> {
        const loaded = await this.loadQueryRecord(params, provider, contextUser, queryId, queryName);
        if ('error' in loaded) {
            return loaded.error;
        }
        const query = loaded.query;

        // Strict permission gate: caller must be allowed to run this query
        const access = query.UserCanRun(contextUser);
        if (!query.UserHasRunPermissions(contextUser) || !access.canRun) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: `User does not have permission to inspect or run query '${query.Name}'.`,
                Params: params.Params,
            };
        }

        const queryInfo = this.resolveQueryInfo(provider, query);
        const datasetSchema = queryInfo
            ? QuerySchemaAdapter.FromQuery(queryInfo, { User: contextUser, Provider: provider })
            : null;
        const deniedFields = CollectQueryDeniedFields(datasetSchema, agentDeniedPatterns);

        if (datasetSchema) {
            const readableFields = datasetSchema.Fields.filter(
                (f) => !f.MJ?.IsDeniedByFLS && !deniedFields.has(f.Name.trim().toLowerCase())
            ).map((f) => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                DataType: f.DataType,
                SemanticRole: f.SemanticRole,
                IsAggregate: Boolean(f.IsAggregate),
                IsLinkable: Boolean(f.IsLinkable),
            }));
            this.SetOutputParam(params, 'DatasetSchema', {
                Name: datasetSchema.Name,
                SourceKind: datasetSchema.SourceKind,
                Fields: readableFields,
            });
            this.SetOutputParam(params, 'AvailableViewTypes', EvaluateMJDisplayAvailability(datasetSchema));
            this.SetOutputParam(params, 'RecommendedDefaults', { ...ResolveSmartDisplayDefaultsForSchema(datasetSchema) });
        }

        const parsedDisplay = query.DisplayState
            ? SafeJSONParse<Record<string, unknown>>(query.DisplayState)
            : null;
        const safeDisplay =
            parsedDisplay &&
            !QueryDisplayStateReferencesDeniedField(
                parsedDisplay,
                deniedFields,
                agentDeniedPatterns
            )
                ? parsedDisplay
                : null;

        this.SetOutputParam(params, 'QueryID', query.ID);
        this.SetOutputParam(params, 'QueryName', query.Name);
        this.SetOutputParam(params, 'CurrentViewTypeID', query.ViewTypeID ?? null);
        this.SetOutputParam(params, 'CurrentViewTypeName', query.ViewType ?? 'Grid');
        this.SetOutputParam(params, 'CurrentDisplayState', safeDisplay);

        return null;
    }

    private async loadQueryRecord(
        params: RunActionParams,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        queryId: string | undefined,
        queryName: string | undefined
    ): Promise<{ query: MJQueryEntityExtended } | { error: ActionResultSimple }> {
        if (queryId) {
            const query = await provider.GetEntityObject<MJQueryEntityExtended>('MJ: Queries', contextUser);
            const ok = query ? await query.Load(queryId) : false;
            if (!ok || !query) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'QUERY_NOT_FOUND',
                        Message: `Saved Query '${queryId}' was not found.`,
                        Params: params.Params,
                    },
                };
            }
            return { query };
        }

        const rv = this.ResolveRunView(params);
        const res = await rv.RunView<MJQueryEntityExtended>(
            {
                EntityName: 'MJ: Queries',
                ExtraFilter: `Name = '${EscapeSQLString(queryName!)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        const match = res.Success && Array.isArray(res.Results) ? res.Results[0] : undefined;
        if (!match) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'QUERY_NOT_FOUND',
                    Message: `Saved Query '${queryName}' was not found.`,
                    Params: params.Params,
                },
            };
        }
        return { query: match };
    }

    private resolveQueryInfo(provider: IMetadataProvider, query: MJQueryEntityExtended): QueryInfo | undefined {
        const queries = provider.Queries ?? [];
        return queries.find((q) => UUIDsEqual(q.ID, query.ID));
    }
}
