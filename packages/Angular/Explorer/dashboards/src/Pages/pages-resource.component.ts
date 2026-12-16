import { AfterViewInit, ChangeDetectorRef, Component, ViewChild, inject } from '@angular/core';
import { ActionParam } from '@memberjunction/actions-base';
import { CompositeKey, IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { GraphQLActionClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    AfterDraftSaveEventArgs,
    ExtractPromotedSplitTestID,
    ExtractPublishWarnings,
    IsPagesWorkspacePanel,
    PagePublishedEventArgs,
    PagePublishResult,
    PagesWorkspaceComponent,
    PagesWorkspacePanel,
    PublishPageVersionDirect,
    RecordOpenRequestedEventArgs,
} from '@memberjunction/ng-pages';
import { ParsePageJson } from '@memberjunction/public-pages-core';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    NavigationService,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildPagesAgentContext, IsPagesAgentPanel, PageSummaryRow, ResolvePageByIDOrName } from './pages-agent-context';

/** Server action that publishes a `MJ: Page Versions` row (takes `PageVersionID`). */
export const PAGES_PUBLISH_ACTION_NAME = 'Pages: Publish Page';

/** Persisted dashboard preferences (via `UserInfoEngine`, never Storage). */
interface PagesResourcePrefs {
    LastPageID?: string;
}

/** Agent-tool result that refuses to discard the user's unsaved edits. */
const UNSAVED_CHANGES_REFUSAL = {
    Success: false,
    ErrorMessage: 'The open page has unsaved changes. Ask the user to save the draft or discard the changes first — nothing was changed.',
    Data: { Changed: false, Reason: 'unsaved_changes' },
} as const;

/**
 * Pages app — thin Explorer (L3) host for `<mj-pages-workspace>` from `@memberjunction/ng-pages`.
 *
 * Owns only Explorer concerns: page chrome, the `?page=&panel=&variant=` query-param round trip,
 * the last-opened-page preference, record navigation, running the `Pages: Publish Page` action when
 * the workspace emits `PagePublished`, and the agent context/tools. All composing, previewing,
 * versioning and domain logic lives in the widget.
 *
 * 🚨 SAFETY BOUNDARY 🚨 (full statement in pages-agent-context.ts)
 * Agent tools here are navigation / select / preview / refresh only (plus opening the unsaved New
 * Page form). The agent can never publish, save a draft, create a page, or write a domain.
 */
@RegisterClass(BaseResourceComponent, 'PagesResource')
@Component({
    standalone: false,
    selector: 'mj-pages-resource',
    templateUrl: './pages-resource.component.html',
    styleUrls: ['./pages-resource.component.css'],
})
export class PagesResourceComponent extends BaseResourceComponent implements AfterViewInit {
    private static readonly PREFS_SETTING = 'mj.pages.resource.prefs.v1';

    protected override navigationService = inject(NavigationService);
    private readonly cdr = inject(ChangeDetectorRef);

    @ViewChild('workspace') private workspace?: PagesWorkspaceComponent;

    public SelectedPageID: string | null = null;
    /** `null` lets the workspace restore its own saved panel preference. */
    public ActivePanel: PagesWorkspacePanel | null = null;
    public PreviewVariantKey: string | null = null;
    public IsPublishing = false;
    public IsRefreshing = false;

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<PagesResourcePrefs>(PagesResourceComponent.PREFS_SETTING, {}, (raw) =>
            typeof raw['LastPageID'] === 'string' ? { LastPageID: raw['LastPageID'] } : {},
        );
        this.SelectedPageID = prefs.LastPageID ?? null;
        // 1) Initial query-param read — deep links override the saved preference.
        this.applyQueryParams(this.GetQueryParams());
        this.NotifyLoadComplete();
    }

    ngAfterViewInit(): void {
        this.registerAgentTools();
        this.publishAgentContext();
    }

    override ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(PagesResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Pages';
    }

    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-file-lines';
    }

    /** 2) React to later query-param changes (back/forward, pins, cached re-focus). */
    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.publishAgentContext();
    }

    private applyQueryParams(params: Record<string, string>): void {
        if (params['page']) {
            this.SelectedPageID = params['page'];
        }
        if (IsPagesWorkspacePanel(params['panel'])) {
            this.ActivePanel = params['panel'];
        }
        this.PreviewVariantKey = params['variant'] || null;
        this.cdr.markForCheck();
    }

    // ── Workspace wiring ──────────────────────────────────────────────────────────────────────

    public OnSelectionChanged(pageID: string | null): void {
        this.SelectedPageID = pageID;
        this.PreviewVariantKey = null;
        this.UpdateQueryParams({ page: pageID, variant: null });
        if (pageID) {
            WriteUserJsonSettingDebounced<PagesResourcePrefs>(PagesResourceComponent.PREFS_SETTING, { LastPageID: pageID });
        }
        this.publishAgentContext();
    }

    public OnActivePanelChanged(panel: PagesWorkspacePanel): void {
        this.ActivePanel = panel;
        this.UpdateQueryParams({ panel });
        this.publishAgentContext();
    }

    public OnPreviewVariantChanged(variantKey: string | null): void {
        this.PreviewVariantKey = variantKey;
        this.UpdateQueryParams({ variant: variantKey });
        this.publishAgentContext();
    }

    public OnAfterDraftSave(_args: AfterDraftSaveEventArgs): void {
        this.publishAgentContext();
    }

    /** Keeps the agent context live as the workspace loads, edits, validates, saves, previews and publishes. */
    public OnWorkspaceStateChange(): void {
        this.publishAgentContext();
    }

    /**
     * Publishes the version the workspace asked to publish: through the `Pages: Publish Page`
     * action when it is installed, otherwise through the equivalent fail-closed direct publish.
     * Warnings are surfaced as a notification and in the workspace banner.
     */
    public async OnPagePublished(args: PagePublishedEventArgs): Promise<void> {
        this.IsPublishing = true;
        this.publishAgentContext();
        try {
            const outcome = await this.runPublish(args.PageID, args.PageVersionID);
            if (outcome.Success) {
                MJNotificationService.Instance.CreateSimpleNotification(`Published version ${args.VersionNumber}.`, 'success', 3000);
                if (outcome.Warnings.length > 0) {
                    MJNotificationService.Instance.CreateSimpleNotification(`Published with warnings: ${outcome.Warnings.join(' ')}`, 'warning', 8000);
                }
                await this.workspace?.Refresh();
            } else {
                MJNotificationService.Instance.CreateSimpleNotification(outcome.Message || 'Publishing failed.', 'error', 5000);
            }
            this.workspace?.ShowPublishOutcome({ Success: outcome.Success, Message: outcome.Success ? `Published version ${args.VersionNumber}.` : outcome.Message || 'Publishing failed.', Warnings: outcome.Warnings });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`PagesResource: publish failed: ${message}`);
            MJNotificationService.Instance.CreateSimpleNotification(`Publishing failed: ${message}`, 'error', 5000);
        } finally {
            this.IsPublishing = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public OnRecordOpenRequested(args: RecordOpenRequestedEventArgs): void {
        const entity = this.ProviderToUse.EntityByName(args.EntityName);
        this.navigationService.OpenEntityRecord(args.EntityName, CompositeKey.FromURLSegment(entity, args.RecordID));
    }

    public NewPage(): void {
        this.workspace?.StartNewPage();
    }

    /** Header refresh button: reloads, prompting Save / Discard / Cancel when edits are unsaved. */
    public async RefreshData(): Promise<void> {
        this.IsRefreshing = true;
        try {
            await this.workspace?.Refresh({ Interactive: true });
        } finally {
            this.IsRefreshing = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    // ── Publish action ────────────────────────────────────────────────────────────────────────

    /** Installed action → run it over GraphQL; otherwise publish directly through `ProviderToUse`. */
    private async runPublish(pageID: string, pageVersionID: string): Promise<PagePublishResult> {
        const provider = this.ProviderToUse;
        const actionID = await this.resolveActionID(provider, PAGES_PUBLISH_ACTION_NAME);
        if (actionID && isGraphQLProvider(provider)) {
            return this.runPublishAction(provider, actionID, pageID, pageVersionID);
        }
        return PublishPageVersionDirect(provider, provider.CurrentUser, pageID, pageVersionID);
    }

    private async runPublishAction(provider: GraphQLDataProvider, actionID: string, pageID: string, pageVersionID: string): Promise<PagePublishResult> {
        const params: ActionParam[] = [{ Name: 'PageVersionID', Value: pageVersionID, Type: 'Input' }];
        const result = await new GraphQLActionClient(provider).RunAction(actionID, params);
        const data = ParsePageJson(JSON.stringify(result.Result ?? null));
        return {
            Success: result.Success,
            Message: result.Message ?? '',
            Warnings: data.Ok ? ExtractPublishWarnings(data.Value) : [],
            PublishedVersionID: result.Success ? pageVersionID : null,
            PinnedBrandKitVersionID: null,
            PromotedSplitTestID: data.Ok ? ExtractPromotedSplitTestID(data.Value) : null,
            Path: 'action',
        };
    }

    private async resolveActionID(provider: IMetadataProvider, actionName: string): Promise<string | null> {
        const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            { EntityName: 'MJ: Actions', Fields: ['ID'], ExtraFilter: `Name='${EscapeSQLString(actionName)}'`, MaxRows: 1, ResultType: 'simple' },
            provider.CurrentUser,
        );
        return result.Success ? (result.Results?.[0]?.ID ?? null) : null;
    }

    // ── Agent context + tools (navigation/read-only — see SAFETY BOUNDARY) ──────────────────

    private publishAgentContext(): void {
        const ws = this.workspace;
        this.navigationService.SetAgentContext(
            this,
            BuildPagesAgentContext({
                ActivePanel: ws?.ActivePanel ?? this.ActivePanel ?? 'compose',
                SelectedPageID: this.SelectedPageID,
                Pages: this.pageRows(),
                WorkingVersionNumber: ws?.WorkingVersion?.VersionNumber ?? null,
                WorkingVersionStatus: ws?.WorkingVersion?.Status ?? null,
                HasUnsavedChanges: ws?.IsDirty ?? false,
                ValidationErrorCount: ws?.ErrorCount ?? 0,
                PreviewVariantKey: this.PreviewVariantKey,
                AvailableVariantKeys: ws?.PreviewVariantKeys ?? [],
                PreviewMode: ws?.PreviewMode ?? 'desktop',
                IsPublishing: this.IsPublishing,
            }),
        );
    }

    private pageRows(): PageSummaryRow[] {
        return (this.workspace?.Pages ?? []).map((p) => ({ ID: p.ID, Name: p.Name, Slug: p.Slug, Status: p.Status }));
    }

    // SAFETY BOUNDARY: every tool below only navigates, selects, previews, or refreshes. Publishing,
    // draft saves, page creation and domain writes are intentionally NOT exposed to the agent.
    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshPages',
                Description: 'Reload the pages list and the selected page from the server.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleRefreshPages(),
            },
            {
                Name: 'SelectPage',
                Description: 'Open a page in the composer, by ID, slug or name (partial, case-insensitive name match accepted).',
                ParameterSchema: { type: 'object', properties: { page: { type: 'string', description: 'Page ID, slug or name.' } }, required: ['page'] },
                Handler: async (params) => this.handleSelectPage(params),
            },
            {
                Name: 'SwitchPagesPanel',
                Description: "Switch the workspace panel: 'compose', 'versions' or 'domains'.",
                ParameterSchema: { type: 'object', properties: { panel: { type: 'string', description: "'compose' | 'versions' | 'domains'" } }, required: ['panel'] },
                Handler: async (params) => this.handleSwitchPanel(params),
            },
            {
                Name: 'SetPagePreviewVariant',
                Description: 'Preview a split-test variant of the selected page by its variant key. Pass an empty string for the control layout.',
                ParameterSchema: { type: 'object', properties: { variant: { type: 'string', description: 'Variant key, or empty for control.' } }, required: ['variant'] },
                Handler: async (params) => this.handlePreviewVariant(params),
            },
            {
                Name: 'OpenNewPageForm',
                Description: 'Open the New Page form for the user. This only opens the form — it does NOT create or save anything.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    this.NewPage();
                    return { Success: true };
                },
            },
        ]);
    }

    /** Agent refresh: refuses (non-destructively) while the user has unsaved edits. */
    private async handleRefreshPages(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const ws = this.workspace;
        if (ws?.IsDirty) {
            return UNSAVED_CHANGES_REFUSAL;
        }
        this.IsRefreshing = true;
        try {
            const result = await ws?.Refresh();
            if (result && !result.Changed) {
                return UNSAVED_CHANGES_REFUSAL;
            }
        } finally {
            this.IsRefreshing = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
        return { Success: true, Data: { TotalPageCount: this.pageRows().length } };
    }

    /** Agent select: refuses (non-destructively) while the user has unsaved edits. */
    private async handleSelectPage(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateStringParam(params['page'], 'page');
        if (!check.ok) {
            return check.result;
        }
        const resolved = ResolvePageByIDOrName(this.pageRows(), check.value);
        if (!resolved.Ok) {
            return { Success: false, ErrorMessage: resolved.Error };
        }
        const ws = this.workspace;
        if (ws?.IsDirty && !UUIDsEqual(ws.SelectedPageID, resolved.Page.ID)) {
            return UNSAVED_CHANGES_REFUSAL;
        }
        const outcome = ws?.SelectPage(resolved.Page.ID);
        if (outcome && !outcome.Changed && outcome.Reason === 'unsaved_changes') {
            return UNSAVED_CHANGES_REFUSAL;
        }
        return { Success: true, Data: { PageID: resolved.Page.ID, PageName: resolved.Page.Name } };
    }

    private async handleSwitchPanel(params: Record<string, unknown>): Promise<AgentToolResult> {
        const check = ValidateStringParam(params['panel'], 'panel');
        if (!check.ok) {
            return check.result;
        }
        const panel = check.value.trim().toLowerCase();
        if (!IsPagesAgentPanel(panel)) {
            return { Success: false, ErrorMessage: `'${check.value}' is not a panel. Use 'compose', 'versions' or 'domains'.` };
        }
        this.workspace?.SetActivePanel(panel);
        return { Success: true };
    }

    private async handlePreviewVariant(params: Record<string, unknown>): Promise<AgentToolResult> {
        const check = ValidateStringParam(params['variant'], 'variant');
        if (!check.ok) {
            return check.result;
        }
        const key = check.value.trim();
        const available = this.workspace?.PreviewVariantKeys ?? [];
        if (key && !available.includes(key)) {
            return { Success: false, ErrorMessage: `Variant '${key}' does not exist. Available: ${available.join(', ') || 'none'}.` };
        }
        this.workspace?.SetPreviewVariant(key || null);
        return { Success: true };
    }
}

/** True when the provider can run actions over GraphQL (MJ Explorer's normal provider). */
function isGraphQLProvider(provider: IMetadataProvider): provider is IMetadataProvider & GraphQLDataProvider {
    return typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL === 'function';
}

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadPagesResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
