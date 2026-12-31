import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    FieldSecuritySQLGate,
    IMetadataProvider,
    Metadata,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { MJQueryEntityExtended, MJViewTypeEntity, UserCanApproveQueries } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, TypedActionPolicyGuard, type OpenResourceCommand } from '@memberjunction/ai-core-plus';
import { ScanSQLForScreening, SQLExpressionValidator, type SQLScreeningDialect, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { NormalizeBuiltInViewTypeName } from '@memberjunction/viewing-core';
import type { UserViewJsonValue } from '../views/user-view-validation';
import type { CanonicalQueryDisplayState } from './query-display-validation';

interface ParamsWithProvider {
    Provider?: IMetadataProvider;
}

interface ActionContextWithPolicy {
    ToolPolicy?: string;
    toolPolicy?: string;
}

/** Resolved ViewType record info for `MJ: Queries.ViewTypeID`. */
export interface ResolvedQueryViewTypeInfo {
    ID: string | null;
    Name: string;
}

/** Draft specification emitted when a query mutation is blocked by a read-only tool policy. */
export interface SavedQueryDraftSpec {
    Name: string;
    Description?: string | null;
    CategoryID?: string | null;
    UserQuestion?: string | null;
    SQL: string;
    Reusable: boolean;
    Status: MJQueryEntityExtended['Status'];
    ViewTypeName: string;
    DisplayState?: CanonicalQueryDisplayState | null;
    CacheEnabled?: boolean;
    CacheTTLMinutes?: number | null;
}

/** Strongly-typed output parameter values emitted by Saved Query actions. */
export type SavedQueryOutputValue =
    | string
    | number
    | boolean
    | null
    | OpenResourceCommand
    | SavedQueryDraftSpec
    | Record<string, unknown>
    | readonly unknown[];

/** Complete Nunjucks expression, block, or comment tag that may expand SQL at render time. */
const NUNJUCKS_TEMPLATE_TAG_RE = /(?:\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\{#[\s\S]*?#\})/;

/**
 * Shared base class for `Create Saved Query`, `Update Saved Query`, and `Get Query Display Schema`.
 * Mirrors `BaseUserViewAction` to provide strict `ContextUser`, multi-provider resolution,
 * entity permission checks, read-only policy ceiling handling, SQL FLS screening, and ViewType lookup.
 */
export abstract class BaseSavedQueryAction extends BaseAction {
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
                    Message: 'ContextUser is required for saved query operations.',
                    Params: params.Params,
                },
            };
        }
        return { user: params.ContextUser };
    }

    protected IsOwnerUser(contextUser: UserInfo): boolean {
        return contextUser.Type?.trim().toLowerCase() === 'owner';
    }

    /** Checks whether `contextUser` holds the `Queries: Approve` authorization (or is an Owner). */
    protected CanApproveQueries(contextUser: UserInfo, provider: IMetadataProvider): boolean {
        if (this.IsOwnerUser(contextUser)) {
            return true;
        }
        return UserCanApproveQueries(contextUser, provider);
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
        if (val === undefined || val === null) return undefined;
        const trimmed = String(val).trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    protected GetBooleanParam(params: RunActionParams, name: string): boolean | undefined {
        const val = this.GetParamValue(params, name);
        if (val === undefined || val === null) return undefined;
        if (typeof val === 'boolean') return val;
        const lower = String(val).trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') return true;
        if (lower === 'false' || lower === '0' || lower === 'no') return false;
        return undefined;
    }

    protected GetNumberParam(params: RunActionParams, name: string): number | undefined {
        const val = this.GetParamValue(params, name);
        if (val === undefined || val === null) return undefined;
        const num = Number(val);
        return Number.isFinite(num) ? num : undefined;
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
            if (!trimmed) return { provided: false };
            try {
                return { provided: true, value: JSON.parse(trimmed) as UserViewJsonValue };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                    provided: true,
                    error: {
                        Success: false,
                        ResultCode: 'INVALID_DISPLAY_STATE',
                        Message: `Parameter '${primaryName}' is not valid JSON: ${msg}`,
                        Params: params.Params,
                    },
                };
            }
        }
        return { provided: true, value: raw };
    }

    protected SetOutputParam(params: RunActionParams, name: string, value: SavedQueryOutputValue): void {
        const existing = params.Params?.find((p) => p.Name?.trim().toLowerCase() === name.toLowerCase());
        if (existing) {
            existing.Value = value;
            const existingType = existing.Type?.trim().toLowerCase();
            existing.Type = existingType === 'input' || existingType === 'both' ? 'Both' : 'Output';
        } else {
            if (!params.Params) {
                params.Params = [];
            }
            params.Params.push({ Name: name, Value: value, Type: 'Output' });
        }
    }

    protected CheckQueriesEntityPermission(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        operation: 'Read' | 'Create' | 'Update',
        params: RunActionParams
    ): ActionResultSimple | null {
        const qEntity = provider.EntityByName('MJ: Queries');
        if (!qEntity) {
            return null;
        }
        const perms = qEntity.GetUserPermisions(contextUser);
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
                Message: `User lacks '${operation}' permission on 'MJ: Queries'.`,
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
        if (!ctx || typeof ctx !== 'object') return false;
        const raw = ctx.ToolPolicy ?? ctx.toolPolicy;
        return typeof raw === 'string' && raw.trim().toLowerCase() === 'read-only';
    }

    protected async EvaluateQueryReadPolicy(
        contextUser: UserInfo,
        provider: IMetadataProvider,
        params: RunActionParams
    ): Promise<{ deniedPatterns: string[] } | { error: ActionResultSimple }> {
        const outcome = await TypedActionPolicyGuard.CheckEntityAccess({
            entityName: 'MJ: Queries',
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
                    Message: outcome.Message ?? "Agent policy denied read access to 'MJ: Queries'.",
                    Params: params.Params,
                },
            };
        }
        return { deniedPatterns: outcome.DeniedFieldPatterns };
    }

    protected async EvaluateQueryMutationPolicyCeiling(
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
                message: `Active ToolPolicy is 'read-only'; '${operation}' on 'MJ: Queries' was refused and returned as DraftQuerySpec.`,
            };
        }
        const outcome = await TypedActionPolicyGuard.CheckEntityAccess({
            entityName: 'MJ: Queries',
            operation,
            writeFields,
            contextUser,
            actionContext: params.Context,
            provider,
        });
        if (!outcome.Allowed) {
            const msg = outcome.Message ?? `Agent policy blocked '${operation}' on 'MJ: Queries'.`;
            const isReadOnly = msg.toLowerCase().includes('read-only') || msg.toLowerCase().includes('readonly');
            return {
                blocked: true,
                isReadOnlyCeiling: isReadOnly,
                resultCode: outcome.ResultCode ?? 'POLICY_DENIED',
                message: msg,
            };
        }
        return { blocked: false, isReadOnlyCeiling: false, resultCode: 'SUCCESS', message: '' };
    }

    /**
     * Validates that query SQL is a safe read-only statement and passes field-level security
     * screening (`FieldSecuritySQLGate.AssertStatementAllowed`) for `contextUser`.
     * Fails closed on comments, string literals, unparseable template syntax, and unknown relations
     * whenever the user carries field denials. Note: this gate checks FLS field denials only; it
     * does not check entity-level `CanRead` permissions.
     */
    protected ValidateQuerySqlForUser(
        sql: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
        params: RunActionParams
    ): ActionResultSimple | null {
        const screen = SQLExpressionValidator.Instance.validateFullQuery(sql);
        if (!screen.valid) {
            return {
                Success: false,
                ResultCode: 'DANGEROUS_QUERY',
                Message: screen.error || 'Query SQL failed safety validation (only read-only SELECT statements are allowed).',
                Params: params.Params,
            };
        }

        const catalog = provider.Entities ?? [];
        if (catalog.length > 0) {
            try {
                const platform = 'PlatformKey' in provider && typeof provider.PlatformKey === 'string' ? provider.PlatformKey : '';
                const screeningDialect: SQLScreeningDialect = /postgres/i.test(platform || provider.constructor?.name || '')
                    ? 'postgresql'
                    : 'sqlserver';
                FieldSecuritySQLGate.AssertStatementAllowed(sql, contextUser, catalog, screeningDialect);
                if (FieldSecuritySQLGate.CatalogHasDenialsForUser(catalog, contextUser)) {
                    const scan = ScanSQLForScreening(sql, screeningDialect);
                    if (
                        !scan.Classified ||
                        scan.Code.includes('{{') ||
                        scan.Code.includes('{%') ||
                        NUNJUCKS_TEMPLATE_TAG_RE.test(sql)
                    ) {
                        return {
                            Success: false,
                            ResultCode: 'PERMISSION_DENIED',
                            Message: 'Query SQL is not permitted for the current user: templated SQL cannot be verified against field-level security at save time.',
                            Params: params.Params,
                        };
                    }
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `Query SQL is not permitted for the current user: ${msg}`,
                    Params: params.Params,
                };
            }
        }
        return null;
    }

    protected async ResolveViewType(
        params: RunActionParams,
        contextUser: UserInfo,
        viewTypeName: string | undefined,
        viewTypeId: string | undefined
    ): Promise<{ viewType: ResolvedQueryViewTypeInfo; viewTypeNameById: UUIDMap<string> } | { error: ActionResultSimple }> {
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

        const gridRow = rows.find((r) => r.Name?.trim().toLowerCase() === 'grid');
        return {
            viewType: { ID: gridRow?.ID ?? null, Name: gridRow?.Name ?? 'Grid' },
            viewTypeNameById,
        };
    }

    protected BuildQueryNavigationOutputs(queryId: string, queryName: string): {
        DeepLinkUrl: string;
        DirectQueryUrl: string;
        OpenResourceCommand: OpenResourceCommand;
    } {
        const encodedId = encodeURIComponent(queryId);
        const deepLinkUrl = `/app/query-browser?queryId=${encodedId}`;
        const directQueryUrl = `/resource/query/${encodedId}`;
        const openResourceCommand: OpenResourceCommand = {
            type: 'open:resource',
            label: `Open "${queryName}" Query`,
            icon: 'fa-solid fa-database',
            resourceType: 'Query',
            resourceId: queryId,
            mode: 'view',
            parameters: {
                queryId,
                deepLinkUrl,
                directQueryUrl,
            },
        };
        return {
            DeepLinkUrl: deepLinkUrl,
            DirectQueryUrl: directQueryUrl,
            OpenResourceCommand: openResourceCommand,
        };
    }

    protected EmitQuerySuccessOutputs(
        params: RunActionParams,
        query: MJQueryEntityExtended,
        viewTypeName: string
    ): void {
        const nav = this.BuildQueryNavigationOutputs(query.ID, query.Name);
        this.SetOutputParam(params, 'QueryID', query.ID);
        this.SetOutputParam(params, 'QueryName', query.Name);
        this.SetOutputParam(params, 'Status', query.Status);
        this.SetOutputParam(params, 'ViewTypeName', viewTypeName);
        this.SetOutputParam(params, 'DeepLinkUrl', nav.DeepLinkUrl);
        this.SetOutputParam(params, 'DirectQueryUrl', nav.DirectQueryUrl);
        this.SetOutputParam(params, 'OpenResourceCommand', nav.OpenResourceCommand);
    }

    protected CollectCatalogDeniedFields(provider: IMetadataProvider, contextUser: UserInfo): Set<string> {
        const denied = new Set<string>();
        const queriesEntity = provider.EntityByName('MJ: Queries');
        if (queriesEntity && typeof queriesEntity.GetEffectiveDeniedReadFields === 'function') {
            for (const name of queriesEntity.GetEffectiveDeniedReadFields(contextUser)) {
                denied.add(name.trim().toLowerCase());
            }
        }
        return denied;
    }

    protected CheckQueryUpdateOwnership(
        query: MJQueryEntityExtended,
        contextUser: UserInfo,
        params: RunActionParams
    ): ActionResultSimple | null {
        if (this.IsOwnerUser(contextUser)) {
            return null;
        }
        if (query.OwnerUserID && UUIDsEqual(query.OwnerUserID, contextUser.ID)) {
            return null;
        }
        return {
            Success: false,
            ResultCode: 'PERMISSION_DENIED',
            Message: 'Permission denied: only the query owner or an administrator (Owner) may update this saved query.',
            Params: params.Params,
        };
    }
}
