import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import { BaseDashboardAction, type DashboardDraftSpec } from './base-dashboard.action';
import {
    ApplyIncrementalDashboardUpdates,
    BuildDashboardConfigObject,
    BuildDashboardNavigationOutputs,
    NormalizeDashboardSettings,
    NormalizeLayoutMode,
    IsUnreadableDashboardConfig,
    ParseRawDashboardConfigObject,
    SummarizeDashboardConfigJson,
    ValidateAndNormalizePanels,
    type DashboardPanelMoveInput,
    type DashboardPanelResizeInput,
    type DashboardPanelUpdateInput,
} from './dashboard-action-validation';

/**
 * Updates an existing `Config` `MJ: Dashboards` record that `ContextUser` owns or can edit.
 * Supports metadata edits, full panel replacement, and incremental Golden Layout or Card Grid edits.
 */
@RegisterClass(BaseAction, 'Update Dashboard')
export class UpdateDashboardAction extends BaseDashboardAction {
    public static readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const userCheck = this.RequireContextUser(params);
        if ('error' in userCheck) {
            return userCheck.error;
        }
        const contextUser = userCheck.user;
        const provider = this.ResolveProvider(params);
        const rv = this.ResolveRunView(params);

        const permErr = this.CheckDashboardsEntityPermission(provider, contextUser, 'Update', params);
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

        if (!permissions.CanEdit) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: `User does not have edit permission on dashboard '${dashboard.Name}'.`,
                Params: params.Params,
            };
        }

        if (dashboard.Type !== 'Config') {
            return {
                Success: false,
                ResultCode: 'UNSUPPORTED_DASHBOARD_TYPE',
                Message: `Dashboard '${dashboard.Name}' has Type='${dashboard.Type}'. Only Config dashboards can be modified with Update Dashboard.`,
                Params: params.Params,
            };
        }

        const rawPanelsParam = this.GetRawParam(params, 'Panels');
        const rawAddParam = this.GetRawParam(params, 'AddPanels');
        const rawRemoveParam = this.GetRawParam(params, 'RemovePanelIDs');
        const rawUpdateParam = this.GetRawParam(params, 'UpdatePanels');
        const rawMoveParam = this.GetRawParam(params, 'MovePanels');
        const rawResizeParam = this.GetRawParam(params, 'ResizePanels');
        const rawLayoutModeParam = this.GetRawParam(params, 'LayoutMode');

        const isProvided = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
        const hasFullReplace = isProvided(rawPanelsParam);
        const hasIncremental =
            isProvided(rawAddParam) ||
            isProvided(rawRemoveParam) ||
            isProvided(rawUpdateParam) ||
            isProvided(rawMoveParam) ||
            isProvided(rawResizeParam);
        const hasLayoutMode = isProvided(rawLayoutModeParam);

        if (hasFullReplace && hasIncremental) {
            return {
                Success: false,
                ResultCode: 'CONFLICTING_PARAMETERS',
                Message: 'Specify either Panels (full replacement) or incremental operations (AddPanels/RemovePanelIDs/UpdatePanels/MovePanels/ResizePanels), not both.',
                Params: params.Params,
            };
        }

        const rawSettingsParam = this.GetRawParam(params, 'Settings');
        const hasSettings = isProvided(rawSettingsParam);
        const changesConfig = hasFullReplace || hasIncremental || hasSettings || hasLayoutMode;
        if (changesConfig && !hasFullReplace && IsUnreadableDashboardConfig(dashboard.UIConfigDetails)) {
            return {
                Success: false,
                ResultCode: 'UNREADABLE_LAYOUT',
                Message: `The stored layout of dashboard '${dashboard.Name}' cannot be read, so it was not changed. Send Panels to replace the whole layout.`,
                Params: params.Params,
            };
        }

        const currentConfig = ParseRawDashboardConfigObject(dashboard.UIConfigDetails);
        if (hasLayoutMode && !hasFullReplace) {
            const requestedMode = NormalizeLayoutMode(rawLayoutModeParam);
            if ('error' in requestedMode) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_LAYOUT_MODE',
                    Message: requestedMode.error,
                    Params: params.Params,
                };
            }
            const currentMode = currentConfig.layoutMode ?? 'golden-layout';
            if (requestedMode.value !== currentMode) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMETER',
                    Message: `Changing LayoutMode from '${currentMode}' to '${requestedMode.value}' requires providing the Panels parameter.`,
                    Params: params.Params,
                };
            }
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
        const nextSettings = NormalizeDashboardSettings(settingsJson.value, currentConfig.settings);

        let nextConfig = { ...currentConfig, settings: nextSettings };

        if (hasFullReplace) {
            const rawLayoutMode = this.GetRawParam(params, 'LayoutMode');
            const modeRes =
                rawLayoutMode !== undefined && rawLayoutMode !== null && rawLayoutMode !== ''
                    ? NormalizeLayoutMode(rawLayoutMode)
                    : { ok: true as const, value: currentConfig.layoutMode ?? ('golden-layout' as const) };
            if ('error' in modeRes) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_LAYOUT_MODE',
                    Message: modeRes.error,
                    Params: params.Params,
                };
            }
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
            const built = BuildDashboardConfigObject({
                LayoutMode: modeRes.value,
                Panels: normalizedPanels.panels,
                Settings: nextSettings,
                Columns: this.GetNumberParam(params, 'Columns') ?? currentConfig.cardGrid?.columns,
                GapPx: this.GetNumberParam(params, 'GapPx') ?? currentConfig.cardGrid?.gapPx,
            });
            if ('error' in built) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PANEL_CONFIG',
                    Message: built.error,
                    Params: params.Params,
                };
            }
            nextConfig = built.config;
        } else if (hasIncremental) {
            const addJson = this.GetJsonParam(params, 'AddPanels');
            if ('error' in addJson) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: addJson.error, Params: params.Params };
            }
            const removeJson = this.GetJsonParam<string[]>(params, 'RemovePanelIDs');
            if ('error' in removeJson) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: removeJson.error, Params: params.Params };
            }
            const updateJson = this.GetJsonParam<DashboardPanelUpdateInput[]>(params, 'UpdatePanels');
            if ('error' in updateJson) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: updateJson.error, Params: params.Params };
            }
            const moveJson = this.GetJsonParam<DashboardPanelMoveInput[]>(params, 'MovePanels');
            if ('error' in moveJson) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: moveJson.error, Params: params.Params };
            }
            const resizeJson = this.GetJsonParam<DashboardPanelResizeInput[]>(params, 'ResizePanels');
            if ('error' in resizeJson) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: resizeJson.error, Params: params.Params };
            }

            const ensureArray = <T>(
                paramName: string,
                parsed: { ok: true; value: T[] | undefined }
            ): { ok: true; value: T[] | undefined } | { error: string } => {
                if (parsed.value !== undefined && !Array.isArray(parsed.value)) {
                    return { error: `Parameter '${paramName}' must be a JSON array.` };
                }
                return { ok: true, value: parsed.value };
            };

            const removeArr = ensureArray('RemovePanelIDs', removeJson);
            if ('error' in removeArr) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: removeArr.error, Params: params.Params };
            }
            const updateArr = ensureArray('UpdatePanels', updateJson);
            if ('error' in updateArr) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: updateArr.error, Params: params.Params };
            }
            const moveArr = ensureArray('MovePanels', moveJson);
            if ('error' in moveArr) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: moveArr.error, Params: params.Params };
            }
            const resizeArr = ensureArray('ResizePanels', resizeJson);
            if ('error' in resizeArr) {
                return { Success: false, ResultCode: 'INVALID_PANEL_CONFIG', Message: resizeArr.error, Params: params.Params };
            }

            const normalizedAdds = ValidateAndNormalizePanels(addJson.value);
            if ('error' in normalizedAdds) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PANEL_CONFIG',
                    Message: normalizedAdds.error,
                    Params: params.Params,
                };
            }

            const applied = ApplyIncrementalDashboardUpdates(nextConfig, {
                AddPanels: normalizedAdds.panels,
                RemovePanelIDs: removeArr.value,
                UpdatePanels: updateArr.value,
                MovePanels: moveArr.value,
                ResizePanels: resizeArr.value,
            });
            if ('error' in applied) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PANEL_CONFIG',
                    Message: applied.error,
                    Params: params.Params,
                };
            }
            nextConfig = applied.config;
        }

        const nextName = this.GetStringParam(params, 'Name') ?? dashboard.Name;
        const rawDescription = this.GetRawParam(params, 'Description');
        const nextDescription =
            rawDescription !== undefined ? (typeof rawDescription === 'string' ? rawDescription : null) : dashboard.Description;
        const rawCategoryId = this.GetRawParam(params, 'CategoryID');
        const nextCategoryId =
            rawCategoryId !== undefined
                ? typeof rawCategoryId === 'string' && rawCategoryId.trim()
                    ? rawCategoryId.trim()
                    : null
                : dashboard.CategoryID;

        const writeFields: string[] = changesConfig ? ['UIConfigDetails'] : [];
        if (nextName !== dashboard.Name) writeFields.push('Name');
        if (nextDescription !== dashboard.Description) writeFields.push('Description');
        if (nextCategoryId !== dashboard.CategoryID) writeFields.push('CategoryID');

        const policy = await this.EvaluateMutationPolicyCeiling('Update', writeFields, contextUser, provider, params);
        if (policy.blocked) {
            if (policy.isReadOnlyCeiling) {
                const draft: DashboardDraftSpec = {
                    DashboardID: dashboard.ID,
                    Name: nextName,
                    Description: nextDescription,
                    CategoryID: nextCategoryId,
                    LayoutMode: nextConfig.layoutMode ?? 'golden-layout',
                    Config: nextConfig,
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

        dashboard.Name = nextName;
        dashboard.Description = nextDescription;
        dashboard.CategoryID = nextCategoryId;
        if (changesConfig) dashboard.UIConfigDetails = JSON.stringify(nextConfig);

        const saved = await dashboard.Save();
        if (!saved) {
            return {
                Success: false,
                ResultCode: 'SAVE_FAILED',
                Message: `Failed to update dashboard '${dashboard.Name}': ${dashboard.LatestResult?.CompleteMessage ?? 'unknown error'}`,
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
            Message: `Updated dashboard "${dashboard.Name}" (${summary.LayoutMode}, ${summary.Panels.length} panel${summary.Panels.length === 1 ? '' : 's'}).`,
            Params: params.Params,
        };
    }
}
