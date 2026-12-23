import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { MJDashboardEntityExtended } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseDashboardAction, type DashboardDraftSpec } from './base-dashboard.action';
import {
    BuildDashboardConfigObject,
    BuildDashboardNavigationOutputs,
    NormalizeDashboardSettings,
    NormalizeLayoutMode,
    SummarizeDashboardConfigJson,
    ValidateAndNormalizePanels,
} from './dashboard-action-validation';

/**
 * Creates a new `Config` `MJ: Dashboards` record owned by `ContextUser` in either
 * Golden Layout (default) or Card Grid mode, enforcing permissions and read-only policy ceilings.
 */
@RegisterClass(BaseAction, 'Create Dashboard')
export class CreateDashboardAction extends BaseDashboardAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);

        const name = this.GetStringParam(params, 'Name');
        if (!name) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Parameter "Name" is required to create a dashboard.',
                Params: params.Params,
            };
        }

        const permErr = this.CheckDashboardsEntityPermission(provider, contextUser, 'Create', params);
        if (permErr) {
            return permErr;
        }

        const layoutModeRes = NormalizeLayoutMode(this.GetRawParam(params, 'LayoutMode'));
        if ('error' in layoutModeRes) {
            return {
                Success: false,
                ResultCode: 'INVALID_LAYOUT_MODE',
                Message: layoutModeRes.error,
                Params: params.Params,
            };
        }
        const layoutMode = layoutModeRes.value;

        const panelsJson = this.GetJsonParam(params, 'Panels');
        if ('error' in panelsJson) {
            return {
                Success: false,
                ResultCode: 'INVALID_PANEL_CONFIG',
                Message: panelsJson.error,
                Params: params.Params,
            };
        }
        const normalizedPanels = ValidateAndNormalizePanels(panelsJson.value);
        if ('error' in normalizedPanels) {
            return {
                Success: false,
                ResultCode: 'INVALID_PANEL_CONFIG',
                Message: normalizedPanels.error,
                Params: params.Params,
            };
        }

        const settingsJson = this.GetJsonParam(params, 'Settings');
        if ('error' in settingsJson) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMETER',
                Message: settingsJson.error,
                Params: params.Params,
            };
        }
        const settings = NormalizeDashboardSettings(settingsJson.value);
        const columns = this.GetNumberParam(params, 'Columns');
        const gapPx = this.GetNumberParam(params, 'GapPx');

        const builtConfig = BuildDashboardConfigObject({
            LayoutMode: layoutMode,
            Panels: normalizedPanels.panels,
            Settings: settings,
            Columns: columns,
            GapPx: gapPx,
        });
        if ('error' in builtConfig) {
            return {
                Success: false,
                ResultCode: 'INVALID_PANEL_CONFIG',
                Message: builtConfig.error,
                Params: params.Params,
            };
        }

        const description = this.GetStringParam(params, 'Description') ?? null;
        const categoryId = this.GetStringParam(params, 'CategoryID') ?? null;
        const writeFields = ['Name', 'Description', 'CategoryID', 'UserID', 'Type', 'Scope', 'UIConfigDetails'];

        const policy = await this.EvaluateMutationPolicyCeiling('Create', writeFields, contextUser, provider, params);
        if (policy.blocked) {
            if (policy.isReadOnlyCeiling) {
                const draft: DashboardDraftSpec = {
                    Name: name,
                    Description: description,
                    CategoryID: categoryId,
                    LayoutMode: layoutMode,
                    Config: builtConfig.config,
                };
                this.SetOutputParam(params, 'DraftDashboardSpec', draft);
            }
            return {
                Success: false,
                ResultCode: policy.resultCode,
                Message: policy.message,
                Params: params.Params,
            };
        }

        const uiConfigJson = JSON.stringify(builtConfig.config);
        const dashboard = await provider.GetEntityObject<MJDashboardEntityExtended>('MJ: Dashboards', contextUser);
        dashboard.ContextCurrentUser = contextUser;
        dashboard.NewRecord();
        dashboard.Name = name;
        dashboard.Description = description;
        if (categoryId) {
            dashboard.CategoryID = categoryId;
        }
        dashboard.UserID = contextUser.ID;
        dashboard.Type = 'Config';
        dashboard.Scope = 'Global';
        dashboard.UIConfigDetails = uiConfigJson;

        const saved = await dashboard.Save();
        if (!saved) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: `Failed to save dashboard '${name}': ${dashboard.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                Params: params.Params,
            };
        }

        const summary = SummarizeDashboardConfigJson(dashboard.UIConfigDetails);
        const nav = BuildDashboardNavigationOutputs(dashboard.ID, dashboard.Name);

        this.SetOutputParam(params, 'DashboardID', dashboard.ID);
        this.SetOutputParam(params, 'DashboardName', dashboard.Name);
        this.SetOutputParam(params, 'LayoutMode', summary.LayoutMode);
        this.SetOutputParam(params, 'PanelCount', summary.Panels.length);
        this.SetOutputParam(params, 'Panels', summary.Panels);
        this.SetOutputParam(params, 'LayoutTree', summary.LayoutTree);
        this.SetOutputParam(params, 'DeepLinkUrl', nav.DeepLinkUrl);
        this.SetOutputParam(params, 'OpenResourceCommand', nav.OpenResourceCommand);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Created dashboard "${dashboard.Name}" (${summary.LayoutMode}, ${summary.Panels.length} panel${summary.Panels.length === 1 ? '' : 's'}).`,
            Params: params.Params,
        };
    }
}
