import { AfterViewInit, ChangeDetectorRef, Component, ViewChild, inject } from '@angular/core';
import { ActionParam } from '@memberjunction/actions-base';
import { CompositeKey, IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { MJPageWidgetTypeEntity, ResourceData } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { GraphQLActionClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    AfterDraftSaveEventArgs,
    ExtractActionOutputValue,
    ExtractPromotedSplitTestID,
    ExtractPublishedVersionID,
    ExtractPublishResultCode,
    ExtractPublishWarnings,
    IsPagesWorkspacePanel,
    PagePasswordChangeOutcome,
    PagePasswordChangeRequestedEventArgs,
    PagePublicationOutcome,
    PagePublishedEventArgs,
    PagePublishResult,
    PagesWorkspaceComponent,
    PagesWorkspaceHostNavigation,
    PagesWorkspacePanel,
    PUBLISH_RECONCILIATION_REQUIRED_CODE,
    PUBLISH_STALE_CODE,
    PublishPageVersionDirect,
    RecordOpenRequestedEventArgs,
} from '@memberjunction/ng-pages';
import { PageJsonValue, PageWidgetTypeDefinition, ParsePageJson } from '@memberjunction/public-pages-core';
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

/** Server action that configures, rotates, generates, or removes password protection on a `MJ: Pages` row. */
export const PAGES_SET_PASSWORD_ACTION_NAME = 'Pages: Set Page Password';

/** Result of looking up an installed action by name: only a successful lookup can prove it is absent. */
export type PublishActionLookup =
    | { Status: 'installed'; ActionID: string }
    | { Status: 'absent' }
    | { Status: 'failed'; Error: string };

/** The publish a completion belongs to; its result only lands on the workspace that is still showing it. */
interface PublishOrigin {
    PageID: string;
    VersionID: string;
    VersionNumber: number;
    Generation: number;
}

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
    public IsUpdatingPassword = false;
    public LastPasswordOutcome: PagePasswordChangeOutcome | null = null;
    /** Active `MJ: Page Widget Types` loaded via `RunView` and forwarded to the workspace editor & preview. */
    public WidgetTypes: PageWidgetTypeDefinition[] = [];
    /** The version being published (bound to the workspace so it disables publish triggers). */
    public PublishingVersionID: string | null = null;
    /** Bumped per publish; a completion from an older generation never touches the workspace. */
    private publishGeneration = 0;
    private widgetTypesLoadGeneration = 0;

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<PagesResourcePrefs>(PagesResourceComponent.PREFS_SETTING, {}, (raw) =>
            typeof raw['LastPageID'] === 'string' ? { LastPageID: raw['LastPageID'] } : {},
        );
        this.SelectedPageID = prefs.LastPageID ?? null;
        // 1) Initial query-param read — deep links override the saved preference.
        this.applyQueryParams(this.GetQueryParams());
        await this.loadActiveWidgetTypes();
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

    /**
     * Applies `?page=&panel=&variant=`. Once the workspace exists the three go to it as ONE host
     * navigation, so a page change held by the unsaved-changes prompt never lands its panel/variant
     * on the page still showing; the bound inputs then mirror what the workspace accepted (re-binding
     * the refused target would re-trigger the prompt). Before the workspace exists they seed its inputs.
     */
    private applyQueryParams(params: Record<string, string>): void {
        const nav: PagesWorkspaceHostNavigation = {
            PageID: params['page'] || undefined,
            Panel: IsPagesWorkspacePanel(params['panel']) ? params['panel'] : undefined,
            PreviewVariantKey: params['variant'] || null,
        };
        const ws = this.workspace;
        if (ws) {
            ws.ApplyHostNavigation(nav);
            this.SelectedPageID = ws.SelectedPageID;
            this.ActivePanel = ws.ActivePanel;
            this.PreviewVariantKey = ws.PreviewVariantKey;
        } else {
            this.SelectedPageID = nav.PageID ?? this.SelectedPageID;
            this.ActivePanel = nav.Panel ?? this.ActivePanel;
            this.PreviewVariantKey = nav.PreviewVariantKey ?? null;
        }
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
     * Warnings are surfaced as a notification and — only when the workspace still shows the
     * published page and version — in the workspace banner. A second request while one is running
     * is refused (the workspace also disables its publish triggers).
     */
    public async OnPagePublished(args: PagePublishedEventArgs): Promise<void> {
        if (this.IsPublishing) {
            MJNotificationService.Instance.CreateSimpleNotification('A publish is already running. Wait for it to finish.', 'warning', 5000);
            return;
        }
        const origin: PublishOrigin = { PageID: args.PageID, VersionID: args.PageVersionID, VersionNumber: args.VersionNumber, Generation: ++this.publishGeneration };
        this.setPublishing(args.PageVersionID);
        try {
            const outcome = await this.runPublishSafely(args);
            this.notifyPublishOutcome(origin, outcome);
            await this.applyPublishOutcome(origin, outcome);
        } catch (err) {
            LogError(`PagesResource: applying the publish outcome failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            if (origin.Generation === this.publishGeneration) {
                this.setPublishing(null);
            }
        }
    }

    /** Runs the publish; a thrown error becomes a failed outcome (its effect on the server is then re-read, never assumed). */
    private async runPublishSafely(args: PagePublishedEventArgs): Promise<PagePublishResult> {
        try {
            return await this.runPublish(args);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`PagesResource: publish failed: ${message}`);
            return publishRefusal(`Publishing failed: ${message}`);
        }
    }

    private setPublishing(versionID: string | null): void {
        this.IsPublishing = versionID !== null;
        this.PublishingVersionID = versionID;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private notifyPublishOutcome(origin: PublishOrigin, outcome: PagePublishResult): void {
        const notifications = MJNotificationService.Instance;
        if (!outcome.Success) {
            notifications.CreateSimpleNotification(outcome.Message || 'Publishing failed.', 'error', 5000);
            return;
        }
        notifications.CreateSimpleNotification(`Published version ${origin.VersionNumber}.`, 'success', 3000);
        if (outcome.Warnings.length > 0) {
            notifications.CreateSimpleNotification(`Published with warnings: ${outcome.Warnings.join(' ')}`, 'warning', 8000);
        }
    }

    /**
     * Applies a completed publish to the workspace in two independent steps:
     *
     * 1. Publication state — ALWAYS, whatever page/version is showing and whether or not it
     *    succeeded: the workspace is told the publish settled, so it re-reads (or marks stale) that
     *    page's versions and refuses saves onto a cached Draft of the affected version until a fresh
     *    read confirms its status. A failure that left the version Published (reconciliation
     *    required) is treated as live.
     * 2. UI — only when the workspace still shows the published page: the reload / keep-edits banner
     *    (when unsaved edits held the reload back) and the outcome banner.
     */
    private async applyPublishOutcome(origin: PublishOrigin, outcome: PagePublishResult): Promise<void> {
        const ws = this.workspace;
        if (!ws) {
            return;
        }
        const kind = PublicationOutcomeOf(outcome);
        const live = kind === 'published' || kind === 'reconciliation-required';
        const versionID = kind === 'reconciliation-required' ? (outcome.PublishedVersionID ?? origin.VersionID) : origin.VersionID;
        const wasShowing = ws.IsShowingVersion(origin.PageID, origin.VersionID);
        const settled = await ws.NotifyPublicationSettled({ PageID: origin.PageID, VersionID: versionID, Outcome: kind });
        if (origin.Generation !== this.publishGeneration || !UUIDsEqual(ws.SelectedPage?.ID ?? null, origin.PageID)) {
            return; // the user moved on: never show page A's outcome on page B
        }
        if (live && settled.HeldByUnsavedChanges && ws.IsShowingVersion(origin.PageID, versionID)) {
            ws.ShowPublishReconcile({ PageID: origin.PageID, VersionID: versionID, VersionNumber: ws.WorkingVersion?.VersionNumber ?? origin.VersionNumber });
        }
        // after a successful refresh the working version may legitimately change (a newer draft wins), so live outcomes match the page
        if (outcome.Success || wasShowing) {
            ws.ShowPublishOutcome({ Success: outcome.Success, Message: outcome.Success ? `Published version ${origin.VersionNumber}.` : outcome.Message || 'Publishing failed.', Warnings: outcome.Warnings });
        }
    }

    private isCurrentPublish(origin: PublishOrigin, ws: PagesWorkspaceComponent): boolean {
        return origin.Generation === this.publishGeneration && ws.IsShowingVersion(origin.PageID, origin.VersionID);
    }

    public OnRecordOpenRequested(args: RecordOpenRequestedEventArgs): void {
        const entity = this.ProviderToUse.EntityByName(args.EntityName);
        this.navigationService.OpenEntityRecord(args.EntityName, CompositeKey.FromURLSegment(entity, args.RecordID));
    }

    /** Executes `Pages: Set Page Password` via `GraphQLActionClient` (never writing `PasswordHash` directly). */
    public async OnPasswordChangeRequested(args: PagePasswordChangeRequestedEventArgs): Promise<void> {
        if (this.IsUpdatingPassword) {
            return;
        }
        this.IsUpdatingPassword = true;
        this.cdr.markForCheck();
        try {
            const outcome = await this.runSetPasswordAction(args);
            this.LastPasswordOutcome = outcome;
            this.workspace?.ApplyPasswordOutcome(outcome);
            MJNotificationService.Instance.CreateSimpleNotification(
                outcome.Message || (outcome.Success ? 'Page password updated.' : 'Failed to update page password.'),
                outcome.Success ? 'success' : 'error',
                outcome.Success ? 3500 : 5000,
            );
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`PagesResource: password update failed: ${message}`);
            const failure: PagePasswordChangeOutcome = {
                Success: false,
                PageID: args.PageID,
                Action: args.Action,
                Message: `Updating password failed: ${message}`,
            };
            this.LastPasswordOutcome = failure;
            this.workspace?.ApplyPasswordOutcome(failure);
            MJNotificationService.Instance.CreateSimpleNotification(failure.Message, 'error', 5000);
        } finally {
            this.IsUpdatingPassword = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    private async runSetPasswordAction(args: PagePasswordChangeRequestedEventArgs): Promise<PagePasswordChangeOutcome> {
        const provider = this.ProviderToUse;
        const lookup = await this.resolveActionID(provider, PAGES_SET_PASSWORD_ACTION_NAME);
        if (lookup.Status !== 'installed') {
            const reason =
                lookup.Status === 'absent'
                    ? `The '${PAGES_SET_PASSWORD_ACTION_NAME}' action is not installed.`
                    : `Could not resolve '${PAGES_SET_PASSWORD_ACTION_NAME}' (${lookup.Error}).`;
            return { Success: false, PageID: args.PageID, Action: args.Action, Message: reason };
        }
        if (!isGraphQLProvider(provider)) {
            return {
                Success: false,
                PageID: args.PageID,
                Action: args.Action,
                Message: 'This data provider cannot execute server actions.',
            };
        }

        const actionParams: ActionParam[] = [{ Name: 'PageID', Value: args.PageID, Type: 'Input' }];
        if (args.Action === 'clear') {
            actionParams.push({ Name: 'ClearPassword', Value: true, Type: 'Input' });
        } else if (args.Action === 'generate') {
            actionParams.push({ Name: 'GenerateMemorable', Value: true, Type: 'Input' });
            if (args.PasswordHint !== undefined) {
                actionParams.push({ Name: 'PasswordHint', Value: args.PasswordHint, Type: 'Input' });
            }
        } else {
            actionParams.push({ Name: 'Password', Value: args.Password ?? '', Type: 'Input' });
            if (args.PasswordHint !== undefined) {
                actionParams.push({ Name: 'PasswordHint', Value: args.PasswordHint, Type: 'Input' });
            }
        }

        const result = await new GraphQLActionClient(provider).RunAction(lookup.ActionID, actionParams);
        const parsed = ParsePageJson(JSON.stringify(result.Result ?? null));
        const output = parsed.Ok ? readPasswordActionOutputs(parsed.Value) : {};
        return {
            Success: result.Success,
            PageID: args.PageID,
            Action: args.Action,
            Message: result.Message ?? (result.Success ? 'Password settings updated.' : 'Password update failed.'),
            IsPasswordProtected: output.IsPasswordProtected,
            PasswordHint: output.PasswordHint,
            PasswordUpdatedAt: output.PasswordUpdatedAt,
            GeneratedPassword: output.GeneratedPassword,
        };
    }

    /** Loads active `MJ: Page Widget Types` through `ProviderToUse` for the palette, inspector, and live preview. */
    private async loadActiveWidgetTypes(): Promise<void> {
        const generation = ++this.widgetTypesLoadGeneration;
        const provider = this.ProviderToUse;
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<MJPageWidgetTypeEntity>({
                EntityName: 'MJ: Page Widget Types',
                ExtraFilter: "Status IN ('Active', 'Deprecated')",
                OrderBy: 'DisplayName ASC',
                ResultType: 'simple',
            });
            if (generation !== this.widgetTypesLoadGeneration || provider !== this.ProviderToUse) {
                return;
            }
            if (!result.Success) {
                LogError(`[PagesResource] Failed to load MJ: Page Widget Types: ${result.ErrorMessage ?? 'unknown error'}`);
                return;
            }
            this.WidgetTypes = result.Results.map((row) => ({
                ID: row.ID,
                Code: row.Code,
                DisplayName: row.DisplayName,
                Description: row.Description,
                Category: row.Category,
                Icon: row.Icon,
                IslandKind: row.IslandKind,
                IslandScriptPath: row.IslandScriptPath,
                CustomElementTag: row.CustomElementTag,
                PropsSchemaJSON: row.PropsSchemaJSON,
                DefaultPropsJSON: row.DefaultPropsJSON,
                ConfigDriverClass: row.ConfigDriverClass,
                ConversionEventType: row.ConversionEventType,
                Aliases: row.Aliases,
                PackageName: row.PackageName,
                Status: row.Status,
            }));
            this.cdr.markForCheck();
        } catch (error) {
            LogError(`[PagesResource] Error loading MJ: Page Widget Types: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    public NewPage(): void {
        this.workspace?.StartNewPage();
    }

    /** Header refresh button: reloads, prompting Save / Discard / Cancel when edits are unsaved. */
    public async RefreshData(): Promise<void> {
        this.IsRefreshing = true;
        try {
            await Promise.all([
                this.loadActiveWidgetTypes(),
                this.workspace?.Refresh({ Interactive: true }),
            ]);
        } finally {
            this.IsRefreshing = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    // ── Publish action ────────────────────────────────────────────────────────────────────────

    /**
     * Installed action → run it over GraphQL. Only a successful lookup that finds NO action falls back
     * to the direct publish through `ProviderToUse`; a failed lookup, or an installed action this
     * provider cannot run, fails without writing anything (never silently switching implementations).
     */
    private async runPublish(args: PagePublishedEventArgs): Promise<PagePublishResult> {
        const { PageID: pageID, PageVersionID: pageVersionID, ArtifactCapture: capture } = args;
        const provider = this.ProviderToUse;
        const lookup = await this.resolveActionID(provider, PAGES_PUBLISH_ACTION_NAME);
        switch (lookup.Status) {
            case 'failed':
                return publishRefusal(`Could not check whether the '${PAGES_PUBLISH_ACTION_NAME}' action is installed (${lookup.Error}). Nothing was published.`);
            case 'installed':
                if (!isGraphQLProvider(provider)) {
                    return publishRefusal(`The '${PAGES_PUBLISH_ACTION_NAME}' action is installed, but this data provider cannot run actions. Nothing was published.`);
                }
                return this.runPublishAction(provider, lookup.ActionID, pageVersionID, capture?.ExpectedSpecDigest);
            case 'absent':
                return PublishPageVersionDirect(provider, provider.CurrentUser, pageID, pageVersionID, { Registry: this.workspace?.EffectiveRegistry, ArtifactCapture: capture });
        }
    }

    /**
     * Runs the installed action. The result code comes from the action's `ResultCode` output param
     * (the GraphQL client drops the top-level code), falling back to a top-level `ResultCode`. On a
     * reconciliation-required failure `PublishedVersionID` names the version left Published.
     */
    private async runPublishAction(provider: GraphQLDataProvider, actionID: string, pageVersionID: string, expectedSpecDigest?: string): Promise<PagePublishResult> {
        const params: ActionParam[] = [{ Name: 'PageVersionID', Value: pageVersionID, Type: 'Input' }];
        if (expectedSpecDigest) params.push({ Name: 'ExpectedSpecDigest', Value: expectedSpecDigest, Type: 'Input' });
        const result = await new GraphQLActionClient(provider).RunAction(actionID, params);
        const data = ParsePageJson(JSON.stringify(result.Result ?? null));
        const value: PageJsonValue | undefined = data.Ok ? data.Value : undefined;
        const resultCode = ExtractPublishResultCode(value) ?? (result.ResultCode?.trim() || null);
        const retainedPublished = !result.Success && resultCode === PUBLISH_RECONCILIATION_REQUIRED_CODE;
        const outcome: PagePublishResult = {
            Success: result.Success,
            Message: result.Message ?? '',
            Warnings: ExtractPublishWarnings(value),
            PublishedVersionID: result.Success || retainedPublished ? (ExtractPublishedVersionID(value) ?? pageVersionID) : null,
            PinnedBrandKitVersionID: null,
            PromotedSplitTestID: ExtractPromotedSplitTestID(value),
            Path: 'action',
        };
        if (resultCode) {
            outcome.ResultCode = resultCode;
        }
        return outcome;
    }

    /** Looks the action up by name. `absent` is returned only when the lookup itself succeeded. */
    private async resolveActionID(provider: IMetadataProvider, actionName: string): Promise<PublishActionLookup> {
        try {
            const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
                { EntityName: 'MJ: Actions', Fields: ['ID'], ExtraFilter: `Name='${EscapeSQLString(actionName)}'`, MaxRows: 1, ResultType: 'simple' },
                provider.CurrentUser,
            );
            if (!result.Success) {
                return { Status: 'failed', Error: result.ErrorMessage || 'the action lookup failed' };
            }
            const rows = result.Results;
            if (!Array.isArray(rows)) {
                return { Status: 'failed', Error: 'the action lookup returned no result set' };
            }
            if (rows.length === 0) {
                return { Status: 'absent' }; // only a successful, empty lookup proves the action is not installed
            }
            const actionID = rows[0]?.ID;
            return actionID ? { Status: 'installed', ActionID: actionID } : { Status: 'failed', Error: 'the action lookup returned a row without an ID' };
        } catch (err) {
            return { Status: 'failed', Error: err instanceof Error ? err.message : String(err) };
        }
    }

    // ── Agent context + tools (navigation/read-only — see SAFETY BOUNDARY) ──────────────────

    /**
     * Publishes the agent context from the workspace's ACCEPTED state: the page it actually shows
     * (not a host-pushed selection still waiting on the unsaved-changes prompt — that one is reported
     * separately as `PendingPageID`), its working version, dirty state and preview.
     */
    private publishAgentContext(): void {
        const ws = this.workspace;
        this.navigationService.SetAgentContext(
            this,
            BuildPagesAgentContext({
                ActivePanel: ws?.ActivePanel ?? this.ActivePanel ?? 'compose',
                SelectedPageID: ws ? (ws.SelectedPage?.ID ?? ws.SelectedPageID) : this.SelectedPageID,
                PendingPageID: ws?.PendingPageID ?? null,
                Pages: this.pageRows(),
                WorkingVersionNumber: ws?.WorkingVersion?.VersionNumber ?? null,
                WorkingVersionStatus: ws?.WorkingVersion?.Status ?? null,
                HasUnsavedChanges: ws?.IsDirty ?? false,
                ValidationErrorCount: ws?.ErrorCount ?? 0,
                PreviewVariantKey: ws ? ws.PreviewVariantKey : this.PreviewVariantKey,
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
            if (result && !result.Changed && result.Reason === 'unsaved_changes') {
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

/** A publish that was refused before any write. */
function publishRefusal(message: string): PagePublishResult {
    return { Success: false, Message: message, Warnings: [], PublishedVersionID: null, PinnedBrandKitVersionID: null, PromotedSplitTestID: null, Path: 'action' };
}

/** How a publish ended for the version's persisted state (drives the workspace's publication-state invalidation). */
export function PublicationOutcomeOf(outcome: PagePublishResult): PagePublicationOutcome {
    if (outcome.Success) {
        return 'published';
    }
    if (outcome.ResultCode === PUBLISH_RECONCILIATION_REQUIRED_CODE) {
        return 'reconciliation-required';
    }
    if (outcome.ResultCode === PUBLISH_STALE_CODE || outcome.Message.startsWith(PUBLISH_STALE_CODE)) {
        return 'stale';
    }
    return 'failed';
}

/** Parses typed output parameters returned by `Pages: Set Page Password`. */
function readPasswordActionOutputs(resultData: PageJsonValue | undefined): {
    IsPasswordProtected?: boolean;
    PasswordHint?: string | null;
    PasswordUpdatedAt?: string | null;
    GeneratedPassword?: string | null;
} {
    const rawProtected = ExtractActionOutputValue(resultData, 'IsPasswordProtected');
    const rawHint = ExtractActionOutputValue(resultData, 'PasswordHint');
    const rawUpdated = ExtractActionOutputValue(resultData, 'PasswordUpdatedAt');
    const rawGenerated = ExtractActionOutputValue(resultData, 'GeneratedPassword');
    return {
        IsPasswordProtected: typeof rawProtected === 'boolean' ? rawProtected : undefined,
        PasswordHint: typeof rawHint === 'string' ? rawHint : rawHint === null ? null : undefined,
        PasswordUpdatedAt: typeof rawUpdated === 'string' ? rawUpdated : rawUpdated === null ? null : undefined,
        GeneratedPassword: typeof rawGenerated === 'string' && rawGenerated.length > 0 ? rawGenerated : null,
    };
}

/** True when the provider can run actions over GraphQL (MJ Explorer's normal provider). */
function isGraphQLProvider(provider: IMetadataProvider): provider is IMetadataProvider & GraphQLDataProvider {
    return typeof (provider as Partial<GraphQLDataProvider>).ExecuteGQL === 'function';
}

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadPagesResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
