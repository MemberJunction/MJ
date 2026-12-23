import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseDashboardAction } from './base-dashboard.action';
import {
    BuildDashboardNavigationOutputs,
    NormalizeLayoutMode,
    SummarizeDashboardConfigJson,
} from './dashboard-action-validation';

interface DashboardRow {
    ID: string;
    Name: string;
    Description?: string | null;
    CategoryID?: string | null;
    Category?: string | null;
    UserID: string;
    User?: string | null;
    Type: string;
    Scope?: string;
    UIConfigDetails?: string | null;
}

/**
 * Lists `MJ: Dashboards` records readable by `ContextUser` with optional filtering by
 * search text, category, type, and layout mode.
 */
@RegisterClass(BaseAction, 'List Dashboards')
export class ListDashboardsAction extends BaseDashboardAction {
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

        const searchText = (this.GetStringParam(params, 'SearchText') ?? '').toLowerCase();
        const categoryId = this.GetStringParam(params, 'CategoryID');
        const typeFilter = this.GetStringParam(params, 'Type')?.toLowerCase();
        const rawLayoutMode = this.GetRawParam(params, 'LayoutMode');
        let layoutModeFilter: string | undefined;
        if (rawLayoutMode !== undefined && rawLayoutMode !== null && rawLayoutMode !== '') {
            const norm = NormalizeLayoutMode(rawLayoutMode);
            if ('error' in norm) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_LAYOUT_MODE',
                    Message: norm.error,
                    Params: params.Params,
                };
            }
            layoutModeFilter = norm.value;
        }

        const requestedMax = this.GetNumberParam(params, 'MaxRows');
        const maxRows = requestedMax ? Math.min(200, Math.max(1, Math.floor(requestedMax))) : 50;

        const rvRes = await rv.RunView<DashboardRow>(
            {
                EntityName: 'MJ: Dashboards',
                Fields: ['ID', 'Name', 'Description', 'CategoryID', 'Category', 'UserID', 'User', 'Type', 'Scope', 'UIConfigDetails'],
                OrderBy: 'Name ASC',
                ResultType: 'simple',
            },
            contextUser
        );
        if (!rvRes.Success) {
            return {
                Success: false,
                ResultCode: 'QUERY_FAILED',
                Message: rvRes.ErrorMessage ?? 'Failed to list dashboards.',
                Params: params.Params,
            };
        }

        await this.EnsureDashboardEngineLoaded(contextUser, provider);

        const summaries = [];
        for (const row of rvRes.Results ?? []) {
            const perms = this.ResolveDashboardPermissions({ ID: row.ID, UserID: row.UserID }, contextUser);
            if (!perms.CanRead) continue;
            if (categoryId && (!row.CategoryID || !UUIDsEqual(row.CategoryID, categoryId))) continue;
            if (typeFilter && (row.Type ?? '').toLowerCase() !== typeFilter) continue;
            if (searchText) {
                const haystack = `${row.Name ?? ''} ${row.Description ?? ''}`.toLowerCase();
                if (!haystack.includes(searchText)) continue;
            }
            const parsed = SummarizeDashboardConfigJson(row.UIConfigDetails);
            if (layoutModeFilter && parsed.LayoutMode !== layoutModeFilter) continue;

            const nav = BuildDashboardNavigationOutputs(row.ID, row.Name);
            summaries.push({
                DashboardID: row.ID,
                Name: row.Name,
                Description: row.Description ?? null,
                Type: row.Type,
                Scope: row.Scope ?? 'Global',
                CategoryID: row.CategoryID ?? null,
                CategoryName: row.Category ?? null,
                Owner: row.User ?? null,
                LayoutMode: parsed.LayoutMode,
                PanelCount: parsed.Panels.length,
                IsOwner: perms.IsOwner,
                CanEdit: perms.CanEdit,
                DeepLinkUrl: nav.DeepLinkUrl,
                OpenResourceCommand: nav.OpenResourceCommand,
            });
            if (summaries.length >= maxRows) break;
        }

        this.SetOutputParam(params, 'Dashboards', summaries);
        this.SetOutputParam(params, 'TotalCount', summaries.length);

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Found ${summaries.length} accessible dashboard${summaries.length === 1 ? '' : 's'}.`,
            Params: params.Params,
        };
    }
}
