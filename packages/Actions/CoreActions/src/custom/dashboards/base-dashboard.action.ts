import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { IMetadataProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    DashboardEngine,
    MJDashboardEntityExtended,
    type DashboardUserPermissions,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, TypedActionPolicyGuard } from '@memberjunction/ai-core-plus';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { DashboardConfig, DashboardLayoutMode } from '@memberjunction/dashboards-core';

interface ActionContextWithPolicy {
    AgentID?: string;
    ToolPolicy?: string;
    toolPolicy?: string;
}

interface ParamsWithProvider {
    Provider?: IMetadataProvider;
}

/** Draft dashboard specification returned when a read-only policy blocks persistence. */
export interface DashboardDraftSpec {
    DashboardID?: string;
    Name: string;
    Description?: string | null;
    CategoryID?: string | null;
    LayoutMode: DashboardLayoutMode;
    Config: DashboardConfig;
}

/**
 * Shared base class for server-side Dashboard CoreActions.
 * Centralizes caller enforcement, provider resolution, entity & dashboard permission checks,
 * read-only agent policy ceiling checks, and typed parameter helpers.
 */
export abstract class BaseDashboardAction extends BaseAction {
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
                    Message: 'ContextUser is required for dashboard operations.',
                    Params: params.Params,
                },
            };
        }
        return { user: params.ContextUser };
    }

    protected CheckDashboardsEntityPermission(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        operation: 'Read' | 'Create' | 'Update',
        params: RunActionParams
    ): ActionResultSimple | null {
        const entity = provider.EntityByName('MJ: Dashboards');
        if (!entity) {
            return null;
        }
        const perms = entity.GetUserPermisions(contextUser);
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
                Message: `User lacks '${operation}' permission on 'MJ: Dashboards'.`,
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
                message: `Active ToolPolicy is 'read-only'; '${operation}' on 'MJ: Dashboards' was refused and returned as DraftDashboardSpec.`,
            };
        }

        const outcome = await TypedActionPolicyGuard.CheckEntityAccess({
            entityName: 'MJ: Dashboards',
            operation,
            writeFields,
            contextUser,
            actionContext: params.Context,
            provider,
        });

        if (!outcome.Allowed) {
            const msg = outcome.Message ?? `Agent policy blocked '${operation}' on 'MJ: Dashboards'.`;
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

    /** Ensures DashboardEngine metadata and share permissions are loaded before permission checks. */
    protected async EnsureDashboardEngineLoaded(
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<void> {
        await DashboardEngine.Instance.Config(false, contextUser, provider);
    }

    /**
     * Resolves effective permissions for a user on a dashboard record, falling back to owner check
     * when a freshly created record is not yet in DashboardEngine's cache.
     */
    protected ResolveDashboardPermissions(
        dashboard: Pick<MJDashboardEntityExtended, 'ID' | 'UserID'>,
        contextUser: UserInfo
    ): DashboardUserPermissions {
        const enginePerms = DashboardEngine.Instance.GetDashboardPermissions(dashboard.ID, contextUser.ID);
        if (enginePerms.PermissionSource !== 'none') {
            return enginePerms;
        }
        if (dashboard.UserID && UUIDsEqual(dashboard.UserID, contextUser.ID)) {
            return {
                DashboardID: dashboard.ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: true,
                CanShare: true,
                IsOwner: true,
                PermissionSource: 'owner',
            };
        }
        return enginePerms;
    }

    /** Loads a single dashboard by UUID or case-insensitive Name, verifying caller read access. */
    protected async LoadAccessibleDashboard(
        provider: IMetadataProvider,
        rv: RunView,
        contextUser: UserInfo,
        dashboardId: string | undefined,
        dashboardName: string | undefined,
        params: RunActionParams
    ): Promise<
        | { dashboard: MJDashboardEntityExtended; permissions: DashboardUserPermissions }
        | { error: ActionResultSimple }
    > {
        const trimmedId = dashboardId?.trim();
        const trimmedName = dashboardName?.trim();
        if (!trimmedId && !trimmedName) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'MISSING_PARAMETER',
                    Message: 'Provide either DashboardID or DashboardName.',
                    Params: params.Params,
                },
            };
        }

        await this.EnsureDashboardEngineLoaded(contextUser, provider);

        let targetId: string | null = trimmedId && IsValidUUID(trimmedId) ? trimmedId : null;
        if (!targetId) {
            const lookupName = trimmedName ?? trimmedId!;
            const safeName = lookupName.replace(/'/g, "''");
            const res = await rv.RunView<{ ID: string; UserID: string; Name: string }>(
                {
                    EntityName: 'MJ: Dashboards',
                    ExtraFilter: `Name = '${safeName}'`,
                    Fields: ['ID', 'UserID', 'Name'],
                    ResultType: 'simple',
                },
                contextUser
            );
            const candidates = (res.Results ?? []).filter((row) =>
                this.ResolveDashboardPermissions({ ID: row.ID, UserID: row.UserID }, contextUser).CanRead
            );
            if (candidates.length === 0) {
                return {
                    error: {
                        Success: false,
                        ResultCode: 'DASHBOARD_NOT_FOUND',
                        Message: `No accessible dashboard found matching '${lookupName}'.`,
                        Params: params.Params,
                    },
                };
            }
            targetId = candidates[0].ID;
        }

        const dashboard = await provider.GetEntityObject<MJDashboardEntityExtended>('MJ: Dashboards', contextUser);
        dashboard.ContextCurrentUser = contextUser;
        if (!(await dashboard.Load(targetId))) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'DASHBOARD_NOT_FOUND',
                    Message: `Dashboard '${targetId}' was not found.`,
                    Params: params.Params,
                },
            };
        }

        const permissions = this.ResolveDashboardPermissions(dashboard, contextUser);
        if (!permissions.CanRead) {
            return {
                error: {
                    Success: false,
                    ResultCode: 'PERMISSION_DENIED',
                    Message: `User does not have read permission on dashboard '${dashboard.Name || targetId}'.`,
                    Params: params.Params,
                },
            };
        }

        return { dashboard, permissions };
    }

    protected GetRawParam(params: RunActionParams, name: string): unknown {
        const lower = name.toLowerCase();
        const found = params.Params.find(
            (p) => p.Name.toLowerCase() === lower && (p.Type === 'Input' || p.Type === 'Both')
        );
        return found?.Value;
    }

    protected GetStringParam(params: RunActionParams, name: string): string | undefined {
        const raw = this.GetRawParam(params, name);
        if (typeof raw !== 'string') return undefined;
        const trimmed = raw.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    protected GetNumberParam(params: RunActionParams, name: string): number | undefined {
        const raw = this.GetRawParam(params, name);
        if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
        if (typeof raw === 'string' && raw.trim() !== '') {
            const parsed = Number(raw);
            return Number.isFinite(parsed) ? parsed : undefined;
        }
        return undefined;
    }

    protected GetJsonParam<T = unknown>(params: RunActionParams, name: string): { ok: true; value: T | undefined } | { ok: false; error: string } {
        const raw = this.GetRawParam(params, name);
        if (raw === undefined || raw === null || raw === '') {
            return { ok: true, value: undefined };
        }
        if (typeof raw === 'string') {
            try {
                return { ok: true, value: JSON.parse(raw) as T };
            } catch {
                return { ok: false, error: `Parameter '${name}' is not valid JSON.` };
            }
        }
        return { ok: true, value: raw as T };
    }

    protected SetOutputParam(params: RunActionParams, name: string, value: unknown): void {
        const lower = name.toLowerCase();
        const existing = params.Params.find((p) => p.Name.toLowerCase() === lower);
        if (existing) {
            existing.Value = value;
            if (existing.Type === 'Input') {
                existing.Type = 'Both';
            }
        } else {
            params.Params.push({
                Name: name,
                Value: value,
                Type: 'Output',
            });
        }
    }
}
