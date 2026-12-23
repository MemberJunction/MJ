import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { BaseDashboardAction } from './base-dashboard.action';
import { BuildDashboardNavigationOutputs, SummarizeDashboardConfigJson } from './dashboard-action-validation';

/**
 * Reads an accessible `MJ: Dashboards` record by ID or name, returning metadata, layout mode,
 * parsed panel summaries, simplified layout tree, caller permissions, and `OpenResourceCommand`.
 */
@RegisterClass(BaseAction, 'Get Dashboard')
export class GetDashboardAction extends BaseDashboardAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);
        const rv = this.ResolveRunView(params);

        const permErr = this.CheckDashboardsEntityPermission(provider, contextUser, 'Read', params);
        if (permErr) {
            return permErr;
        }

        const loaded = await this.LoadAccessibleDashboard(
            provider,
            rv,
            contextUser,
            this.GetStringParam(params, 'DashboardID'),
            this.GetStringParam(params, 'DashboardName'),
            params
        );
        if ('error' in loaded) {
            return loaded.error;
        }
        const { dashboard, permissions } = loaded;
        const summary = SummarizeDashboardConfigJson(dashboard.UIConfigDetails);
        const nav = BuildDashboardNavigationOutputs(dashboard.ID, dashboard.Name);

        this.SetOutputParam(params, 'Dashboard', {
            ID: dashboard.ID,
            Name: dashboard.Name,
            Description: dashboard.Description ?? null,
            Type: dashboard.Type,
            Scope: dashboard.Scope,
            CategoryID: dashboard.CategoryID ?? null,
            CategoryName: dashboard.Category ?? null,
            Owner: dashboard.User ?? null,
            CreatedAt: toIsoOrNull(dashboard.__mj_CreatedAt),
            UpdatedAt: toIsoOrNull(dashboard.__mj_UpdatedAt),
        });
        this.SetOutputParam(params, 'LayoutMode', summary.LayoutMode);
        this.SetOutputParam(params, 'Panels', summary.Panels);
        this.SetOutputParam(params, 'LayoutTree', summary.LayoutTree);
        this.SetOutputParam(params, 'Access', {
            CanRead: permissions.CanRead,
            CanEdit: permissions.CanEdit,
            CanDelete: permissions.CanDelete,
            CanShare: permissions.CanShare,
            IsOwner: permissions.IsOwner,
            PermissionSource: permissions.PermissionSource,
        });
        this.SetOutputParam(params, 'DeepLinkUrl', nav.DeepLinkUrl);
        this.SetOutputParam(params, 'OpenResourceCommand', nav.OpenResourceCommand);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Loaded dashboard "${dashboard.Name}" (${summary.LayoutMode}, ${summary.Panels.length} panel${summary.Panels.length === 1 ? '' : 's'}).`,
            Params: params.Params,
        };
    }
}

function toIsoOrNull(value: Date | null | undefined): string | null {
    if (!value) return null;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
