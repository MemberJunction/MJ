import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnInit, Output } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { LogError, RunView } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, TabConfig } from '@memberjunction/ng-ui-components';
import {
    BlockRegistry,
    IBrandKitStyleInput,
    IBrandWebTokensInput,
    IPageSpec,
    IsValidPageSlug,
    ListVariantKeys,
    MAX_PAGE_SLUG_LENGTH,
    NormalizePageSlug,
    PageSpecDiagnostic,
    RenderPageDocument,
    ValidatePageSpec,
} from '@memberjunction/public-pages-core';
import { PageBlockEditorComponent } from '../page-block-editor/page-block-editor.component';
import { PageDomainsPanelComponent } from '../page-domains-panel/page-domains-panel.component';
import { PagePublishResult } from '../page-publishing';
import { CopyVersionDraftFields, CreateEmptyPageSpec, ParsePageSpecText } from '../page-spec-editing';
import {
    AfterDraftSaveEventArgs,
    BeforeDomainSaveEventArgs,
    BeforeDraftSaveEventArgs,
    BeforePagePublishEventArgs,
    DomainSavedEventArgs,
    PageCreatedEventArgs,
    PagePublishedEventArgs,
    RecordOpenRequestedEventArgs,
} from '../pages-events';

/** The workspace's three panels. */
export type PagesWorkspacePanel = 'compose' | 'versions' | 'domains';

/** Preview frame width preset. */
export type PagePreviewMode = 'desktop' | 'mobile';

/** Every panel, in tab order. */
export const PAGES_WORKSPACE_PANELS: readonly PagesWorkspacePanel[] = ['compose', 'versions', 'domains'];

/** Prefix of every `MJ: User Settings` key the workspace persists (via `UserInfoEngine`, never Storage). */
export const PAGES_WORKSPACE_SETTING_PREFIX = 'mj.pages.workspace.';

/** User-setting key for the last active panel. */
export const PAGES_WORKSPACE_ACTIVE_PANEL_SETTING = `${PAGES_WORKSPACE_SETTING_PREFIX}activePanel`;

/** User-setting key for the preview width preset. */
export const PAGES_WORKSPACE_PREVIEW_MODE_SETTING = `${PAGES_WORKSPACE_SETTING_PREFIX}previewMode`;

/** True when the value is one of the workspace panels. */
export function IsPagesWorkspacePanel(value: string | null | undefined): value is PagesWorkspacePanel {
    return PAGES_WORKSPACE_PANELS.some((p) => p === value);
}

/** Options for workspace navigation that could discard unsaved edits ({@link PagesWorkspaceComponent.SelectPage}, `Refresh`). */
export interface PagesWorkspaceNavigationOptions {
    /** Discard unsaved edits without asking. Only for callers that already got the user's consent. */
    Force?: boolean;
    /** A user click: when edits are unsaved, show the Save / Discard / Cancel prompt instead of refusing silently. */
    Interactive?: boolean;
}

/** Why a navigation request did not change the workspace. */
export type PagesWorkspaceNavigationRefusal = 'unsaved_changes' | 'already_selected';

/** Result of a navigation request. `Changed: false` never discards anything. */
export interface PagesWorkspaceNavigationResult {
    Changed: boolean;
    Reason?: PagesWorkspaceNavigationRefusal;
}

/** A navigation waiting on the user's Save / Discard / Cancel decision. */
export interface PendingWorkspaceNavigation {
    Kind: 'select' | 'refresh';
    /** Target page for `select`. */
    PageID: string | null;
    /** True when the host pushed the selection (via `SelectedPageID`) rather than a click. */
    FromHost: boolean;
}

/** The user's answer to the unsaved-changes prompt. */
export type UnsavedChangesDecision = 'save' | 'discard' | 'cancel';

/** What a publish outcome banner needs (see `@memberjunction/ng-pages` `PagePublishResult`). */
export type PagePublishOutcomeView = Pick<PagePublishResult, 'Success' | 'Message' | 'Warnings'>;

/**
 * A publish that succeeded on the server while the working copy had unsaved edits. Until the user
 * reconciles it, the local working version still says Draft, so saving onto it is refused.
 */
export interface PublishReconcileState {
    PageID: string;
    VersionID: string;
    VersionNumber: number;
}

/** The user's answer to the publish-reconcile banner: reload the published version, or keep the edits as a new draft. */
export type PublishReconcileDecision = 'reload' | 'keep';

const PAGES_ENTITY = 'MJ: Pages';
const PAGE_VERSIONS_ENTITY = 'MJ: Page Versions';

/**
 * `<mj-pages-workspace>` — the MJ Pages composer (L2 composite).
 *
 * Lists `MJ: Pages`, edits the working `IPageSpec` through `<mj-page-block-editor>`, renders a
 * sanitized SSR preview (with split-test variant selection) in a sandboxed iframe, lists
 * `MJ: Page Versions` with a publish drawer, and hosts `<mj-page-domains-panel>`. All data access
 * goes through `ProviderToUse`. It never navigates and never publishes by itself: publishing emits
 * the cancelable `BeforePagePublish` then `PagePublished`, and the host runs the publish.
 */
@Component({
    standalone: true,
    selector: 'mj-pages-workspace',
    imports: [MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, SharedGenericModule, PageBlockEditorComponent, PageDomainsPanelComponent],
    templateUrl: './pages-workspace.component.html',
    styleUrls: ['./pages-workspace.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PagesWorkspaceComponent extends BaseAngularComponent implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly sanitizer = inject(DomSanitizer);

    private initialized = false;
    private activePanelFromHost = false;
    private _selectedPageID: string | null = null;
    private _activePanel: PagesWorkspacePanel = 'compose';
    private _previewVariantKey: string | null = null;
    private newPageSlugEdited = false;
    /** Bumped on every selection change/reload; async callbacks from an older generation are discarded. */
    private selectionGeneration = 0;
    /** Bumped on every user edit; async completions compare it to decide whether newer edits exist. */
    private editRevision = 0;
    /** The working version's spec as last read from / written to the database (the Discard baseline). */
    private lastPersistedSpecJSON: string | null = null;
    private _publishingVersionID: string | null = null;

    /**
     * The page to open. Changing it after init loads that page — unless the working spec has
     * unsaved edits, in which case the Save / Discard / Cancel prompt is shown first.
     */
    @Input()
    set SelectedPageID(value: string | null | undefined) {
        const next = value || null;
        if (UUIDsEqual(next, this._selectedPageID) || (next === null && this._selectedPageID === null)) {
            return;
        }
        if (this.initialized && this.IsDirty) {
            this.PendingNavigation = { Kind: 'select', PageID: next, FromHost: true };
            this.notifyStateChange();
            return;
        }
        this._selectedPageID = next;
        if (this.initialized) {
            void this.loadSelectedPage(); // announces the accepted selection through StateChange
        }
    }
    get SelectedPageID(): string | null {
        return this._selectedPageID;
    }

    /** Active panel. When the host binds it, the saved preference is not applied. */
    @Input()
    set ActivePanel(value: PagesWorkspacePanel | string | null | undefined) {
        if (IsPagesWorkspacePanel(value)) {
            this._activePanel = value;
            this.activePanelFromHost = true;
            this.cdr.markForCheck();
        }
    }
    get ActivePanel(): PagesWorkspacePanel {
        return this._activePanel;
    }

    /** Split-test variant rendered in the preview (`null` = control layout). */
    @Input()
    set PreviewVariantKey(value: string | null | undefined) {
        this._previewVariantKey = value || null;
        this.refreshPreview();
    }
    get PreviewVariantKey(): string | null {
        return this._previewVariantKey;
    }

    /** Block registry for the editor and preview. Defaults to `BlockRegistry.Default`. */
    @Input() Registry: BlockRegistry | null = null;

    /**
     * The version the host is publishing right now (`null` when idle). While set, every publish
     * trigger is disabled, and saving onto that same version is refused — the server is changing it.
     */
    @Input()
    set PublishingVersionID(value: string | null | undefined) {
        this._publishingVersionID = value || null;
        this.cdr.markForCheck();
    }
    get PublishingVersionID(): string | null {
        return this._publishingVersionID;
    }

    @Output() SelectionChanged = new EventEmitter<string | null>();
    @Output() ActivePanelChanged = new EventEmitter<PagesWorkspacePanel>();
    @Output() PreviewVariantChanged = new EventEmitter<string | null>();
    /** Cancelable. Fired before the host is asked to publish a version. */
    @Output() BeforePagePublish = new EventEmitter<BeforePagePublishEventArgs>();
    /** Fired when publishing was confirmed and not canceled; the host performs the publish. */
    @Output() PagePublished = new EventEmitter<PagePublishedEventArgs>();
    @Output() BeforeDraftSave = new EventEmitter<BeforeDraftSaveEventArgs>();
    @Output() AfterDraftSave = new EventEmitter<AfterDraftSaveEventArgs>();
    @Output() PageCreated = new EventEmitter<PageCreatedEventArgs>();
    @Output() BeforeDomainSave = new EventEmitter<BeforeDomainSaveEventArgs>();
    @Output() DomainSaved = new EventEmitter<DomainSavedEventArgs>();
    @Output() RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();
    /**
     * Fired after every observable state change (loads, version selection, spec edits and the
     * validation that follows, saves, preview variant/mode/panel switches, publish requests and
     * outcomes) so hosts can keep derived state — such as an agent context — in sync.
     */
    @Output() StateChange = new EventEmitter<void>();

    public Pages: MJPageEntity[] = [];
    public PageFilter = '';
    public SelectedPage: MJPageEntity | null = null;
    public Versions: MJPageVersionEntity[] = [];
    public WorkingVersion: MJPageVersionEntity | null = null;
    public WorkingSpec: IPageSpec = CreateEmptyPageSpec();
    public IsDirty = false;
    public Diagnostics: PageSpecDiagnostic[] = [];
    public BrandStyle: IBrandKitStyleInput | null = null;
    public BrandWebTokens: IBrandWebTokensInput | null = null;
    public PreviewHtml: SafeHtml | null = null;
    public PreviewError: string | null = null;
    public PreviewVariantKeys: string[] = [];
    public PreviewMode: PagePreviewMode = 'desktop';
    public IsLoading = false;
    /** True while the selected page's versions/brand load; editing, saving and publishing are disabled. */
    public IsLoadingPage = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public StatusMessage: string | null = null;
    public ErrorMessage: string | null = null;
    public PublishCandidate: MJPageVersionEntity | null = null;
    public PublishMessage: string | null = null;
    public ShowNewPageForm = false;
    public NewPageName = '';
    public NewPageSlug = '';
    public NewPageError: string | null = null;
    /** `maxlength` for the slug input (matches `MJ: Pages.Slug`). */
    public readonly MaxPageSlugLength = MAX_PAGE_SLUG_LENGTH;
    /** A navigation blocked by unsaved edits, waiting for the user's decision. */
    public PendingNavigation: PendingWorkspaceNavigation | null = null;
    /** Non-fatal warnings reported by the last publish (shown in a banner). */
    public PublishWarnings: string[] = [];
    /** A server-side publish the unsaved working copy has not been reconciled with (shown in a banner). */
    public PublishReconcile: PublishReconcileState | null = null;

    // ── Lifecycle ─────────────────────────────────────────────────────────────────────────────

    public async ngOnInit(): Promise<void> {
        this.restorePreferences();
        this.initialized = true;
        await this.Refresh({ Force: true });
    }

    /**
     * Reloads the page list and the selected page's versions (call after an external publish).
     * With unsaved edits and no `Force`, nothing is reloaded and `{ Changed: false, Reason:
     * 'unsaved_changes' }` comes back (an `Interactive` call shows the Save / Discard / Cancel prompt).
     */
    public async Refresh(options: PagesWorkspaceNavigationOptions = {}): Promise<PagesWorkspaceNavigationResult> {
        const refusal = this.guardUnsavedChanges({ Kind: 'refresh', PageID: null, FromHost: false }, options);
        if (refusal) {
            return refusal;
        }
        // `Force` consents to dropping the edits that exist now — never to edits made while the list loads.
        const revision = this.editRevision;
        await this.loadPages();
        if (this.editRevision !== revision) {
            return { Changed: false, Reason: 'unsaved_changes' };
        }
        await this.loadSelectedPage();
        return { Changed: true };
    }

    /** Returns a refusal (and, for interactive calls, opens the prompt) when unsaved edits would be lost. */
    private guardUnsavedChanges(pending: PendingWorkspaceNavigation, options: PagesWorkspaceNavigationOptions): PagesWorkspaceNavigationResult | null {
        if (!this.IsDirty || options.Force) {
            return null;
        }
        if (options.Interactive) {
            this.PendingNavigation = pending;
            this.notifyStateChange();
        }
        return { Changed: false, Reason: 'unsaved_changes' };
    }

    /**
     * Answers the unsaved-changes prompt: `save` saves the draft then continues, `discard` drops the
     * edits then continues, `cancel` keeps editing (and re-announces the current selection so a host
     * that pushed the blocked selection can resync).
     */
    public async ResolvePendingNavigation(decision: UnsavedChangesDecision): Promise<void> {
        const pending = this.PendingNavigation;
        if (!pending) {
            return;
        }
        this.PendingNavigation = null;
        if (decision === 'cancel') {
            if (pending.FromHost) {
                this.SelectionChanged.emit(this._selectedPageID);
            }
            this.notifyStateChange();
            return;
        }
        if (decision === 'save') {
            const saveRevision = this.editRevision;
            if (!(await this.SaveDraft())) {
                this.notifyStateChange();
                return; // the save error is shown; the edits stay
            }
            if (this.editRevision !== saveRevision) {
                // edits made while saving are not in the saved draft: keep them and ask again
                this.PendingNavigation = pending;
                this.StatusMessage = 'Draft saved, but you kept editing while it saved. Save or discard the newer edits to continue.';
                this.notifyStateChange();
                return;
            }
        }
        this.IsDirty = false;
        await this.continueNavigation(pending);
    }

    private async continueNavigation(pending: PendingWorkspaceNavigation): Promise<void> {
        if (pending.Kind === 'refresh') {
            await this.Refresh({ Force: true });
        } else if (pending.FromHost) {
            this._selectedPageID = pending.PageID;
            await this.loadSelectedPage();
        } else {
            this.SelectPage(pending.PageID, { Force: true });
        }
    }

    /** Drops unsaved edits and reloads the working version from its last persisted state. */
    public DiscardChanges(): void {
        const working = this.WorkingVersion;
        if (working && this.lastPersistedSpecJSON !== null && working.SpecJSON !== this.lastPersistedSpecJSON) {
            working.SpecJSON = this.lastPersistedSpecJSON;
        }
        this.AdoptWorkingVersion(working);
        this.notifyStateChange();
    }

    // ── Derived view state ────────────────────────────────────────────────────────────────────

    public get FilteredPages(): MJPageEntity[] {
        const term = this.PageFilter.trim().toLowerCase();
        if (!term) {
            return this.Pages;
        }
        return this.Pages.filter((p) => (p.Name ?? '').toLowerCase().includes(term) || (p.Slug ?? '').toLowerCase().includes(term));
    }

    public get ErrorCount(): number {
        return this.Diagnostics.filter((d) => d.Severity === 'error').length;
    }

    public get PanelTabs(): TabConfig[] {
        return [
            { key: 'compose', label: 'Compose', icon: 'fa-solid fa-pen-ruler', badge: this.ErrorCount || null, badgeVariant: 'error' },
            { key: 'versions', label: 'Versions', icon: 'fa-solid fa-clock-rotate-left', badge: this.Versions.length || null },
            { key: 'domains', label: 'Domains', icon: 'fa-solid fa-globe' },
        ];
    }

    public get PreviewTitle(): string {
        return this.WorkingVersion?.Title || this.SelectedPage?.Name || 'Untitled page';
    }

    public get EffectiveRegistry(): BlockRegistry {
        return this.Registry ?? BlockRegistry.Default;
    }

    public IsPageSelected(page: MJPageEntity): boolean {
        return UUIDsEqual(page.ID, this._selectedPageID);
    }

    public IsCurrentPublished(version: MJPageVersionEntity): boolean {
        return UUIDsEqual(version.ID, this.SelectedPage?.CurrentPublishedVersionID);
    }

    public IsWorkingVersion(version: MJPageVersionEntity): boolean {
        return UUIDsEqual(version.ID, this.WorkingVersion?.ID);
    }

    /** True while a host-run publish is in flight (every publish trigger is disabled). */
    public get IsPublishPending(): boolean {
        return this._publishingVersionID !== null;
    }

    /** True when the workspace currently shows `versionID` of `pageID` as its working version. */
    public IsShowingVersion(pageID: string, versionID: string): boolean {
        return UUIDsEqual(this.SelectedPage?.ID ?? null, pageID) && UUIDsEqual(this.WorkingVersion?.ID ?? null, versionID);
    }

    /** The page a dirty-state prompt is holding back (`null` when no selection is pending). */
    public get PendingPageID(): string | null {
        return this.PendingNavigation?.Kind === 'select' ? this.PendingNavigation.PageID : null;
    }

    // ── Page list / selection ─────────────────────────────────────────────────────────────────

    public OnPageFilterInput(value: string): void {
        this.PageFilter = value;
        this.cdr.markForCheck();
    }

    /** Page-list click: selects interactively (prompts when edits are unsaved). */
    public OnPageItemClick(pageID: string): void {
        this.SelectPage(pageID, { Interactive: true });
    }

    /**
     * Selects a page (or clears with `null`) and announces it through `SelectionChanged`. With
     * unsaved edits and no `Force`, nothing changes and `{ Changed: false, Reason:
     * 'unsaved_changes' }` is returned (an `Interactive` call shows the Save / Discard / Cancel prompt).
     */
    public SelectPage(pageID: string | null, options: PagesWorkspaceNavigationOptions = {}): PagesWorkspaceNavigationResult {
        if (UUIDsEqual(pageID, this._selectedPageID) || (pageID === null && this._selectedPageID === null)) {
            return { Changed: false, Reason: 'already_selected' };
        }
        const refusal = this.guardUnsavedChanges({ Kind: 'select', PageID: pageID, FromHost: false }, options);
        if (refusal) {
            return refusal;
        }
        this._selectedPageID = pageID;
        this.SelectionChanged.emit(pageID);
        void this.loadSelectedPage();
        return { Changed: true };
    }

    private async loadPages(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const p = this.ProviderToUse;
            const result = await RunView.FromMetadataProvider(p).RunView<MJPageEntity>(
                { EntityName: PAGES_ENTITY, OrderBy: 'Name', ResultType: 'entity_object' },
                p.CurrentUser,
            );
            if (!result.Success) {
                this.LoadError = result.ErrorMessage || 'Failed to load pages.';
                return;
            }
            this.Pages = result.Results ?? [];
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
            LogError(`PagesWorkspace: page load failed: ${this.LoadError}`);
        } finally {
            this.IsLoading = false;
            this.notifyStateChange();
        }
    }

    /** True when a newer selection/reload replaced the one an async callback belongs to. */
    private isStale(generation: number, pageID: string | null): boolean {
        return generation !== this.selectionGeneration || !UUIDsEqual(this.SelectedPage?.ID ?? null, pageID);
    }

    /** Clears every piece of per-page working state so nothing from the previous page can leak or be saved onto the next. */
    private resetWorkingState(page: MJPageEntity | null): void {
        const pageChanged = !UUIDsEqual(this.SelectedPage?.ID ?? null, page?.ID ?? null);
        this.SelectedPage = page;
        this.WorkingVersion = null;
        this.WorkingSpec = CreateEmptyPageSpec();
        this.Versions = [];
        this.PublishCandidate = null;
        this.PublishMessage = null;
        this.PreviewHtml = null;
        this.PreviewError = null;
        this.PreviewVariantKeys = [];
        this.Diagnostics = [];
        this.IsDirty = false;
        this.PendingNavigation = null;
        this.PublishReconcile = null;
        this.BrandStyle = null;
        this.BrandWebTokens = null;
        if (pageChanged) {
            this.PublishWarnings = [];
            this.StatusMessage = null;
            this.ErrorMessage = null;
        }
    }

    private async loadSelectedPage(): Promise<void> {
        const generation = ++this.selectionGeneration;
        const page = this.Pages.find((p) => UUIDsEqual(p.ID, this._selectedPageID)) ?? null;
        this.resetWorkingState(page);
        if (!page) {
            this.IsLoadingPage = false;
            this.AdoptWorkingVersion(null);
            this.notifyStateChange();
            return;
        }
        this.IsLoadingPage = true;
        this.notifyStateChange();
        try {
            const versions = await this.loadVersions(page.ID, generation);
            if (this.isStale(generation, page.ID)) {
                return; // a newer selection superseded this load
            }
            this.Versions = versions;
            this.AdoptWorkingVersion(this.pickWorkingVersion(page, versions));
            const brand = await this.resolveBrand(page, this.WorkingVersion);
            if (this.isStale(generation, page.ID)) {
                return;
            }
            this.BrandStyle = brand.Style;
            this.BrandWebTokens = brand.WebTokens;
            this.refreshPreview();
        } finally {
            if (generation === this.selectionGeneration) {
                this.IsLoadingPage = false;
                this.notifyStateChange();
            }
        }
    }

    private async loadVersions(pageID: string, generation: number): Promise<MJPageVersionEntity[]> {
        const p = this.ProviderToUse;
        const result = await RunView.FromMetadataProvider(p).RunView<MJPageVersionEntity>(
            {
                EntityName: PAGE_VERSIONS_ENTITY,
                ExtraFilter: `PageID='${EscapeSQLString(pageID)}'`,
                OrderBy: 'VersionNumber DESC',
                ResultType: 'entity_object',
            },
            p.CurrentUser,
        );
        if (!result.Success) {
            if (!this.isStale(generation, pageID)) {
                this.ErrorMessage = result.ErrorMessage || 'Failed to load page versions.';
            }
            return [];
        }
        return result.Results ?? [];
    }

    /** Latest draft wins; otherwise the current published version; otherwise the newest version. */
    private pickWorkingVersion(page: MJPageEntity, versions: MJPageVersionEntity[]): MJPageVersionEntity | null {
        const draft = versions.find((v) => v.Status === 'Draft');
        if (draft) {
            return draft;
        }
        return versions.find((v) => UUIDsEqual(v.ID, page.CurrentPublishedVersionID)) ?? versions[0] ?? null;
    }

    /**
     * Makes `version` the working version (or clears it with `null`). A version that does not belong
     * to the selected page is rejected, so one page's edits can never be saved onto another's version.
     * Returns false when the version was rejected.
     */
    public AdoptWorkingVersion(version: MJPageVersionEntity | null): boolean {
        const page = this.SelectedPage;
        const belongs = version === null || (page !== null && UUIDsEqual(version.PageID, page.ID));
        if (!belongs) {
            LogError(`PagesWorkspace: refused version ${version.ID}: it belongs to page ${version.PageID}, not ${page?.ID ?? '(none)'}.`);
            this.ErrorMessage = 'That version belongs to a different page.';
        }
        this.WorkingVersion = belongs ? version : null;
        this.lastPersistedSpecJSON = this.WorkingVersion?.SpecJSON ?? null;
        this.WorkingSpec = ParsePageSpecText(this.WorkingVersion?.SpecJSON);
        this.IsDirty = false;
        this.refreshValidation();
        this.refreshPreview();
        return belongs;
    }

    private async resolveBrand(page: MJPageEntity, version: MJPageVersionEntity | null): Promise<{ Style: IBrandKitStyleInput | null; WebTokens: IBrandWebTokensInput | null }> {
        const none = { Style: null, WebTokens: null };
        if (!page.BrandKitID && !page.BrandID) {
            return none;
        }
        try {
            const p = this.ProviderToUse;
            const engine = BrandKitEngine.GetProviderInstance<BrandKitEngine>(p, BrandKitEngine) as BrandKitEngine;
            await engine.Config(false, p.CurrentUser, p);
            const resolved = await engine.ResolveBrandKit({
                brandKitId: page.BrandKitID,
                brandId: page.BrandID,
                brandKitVersionId: version?.PinnedBrandKitVersionID ?? null,
            });
            return { Style: resolved?.Style ?? null, WebTokens: resolved?.WebTokens ?? null };
        } catch (err) {
            LogError(`PagesWorkspace: BrandKit resolution failed: ${err instanceof Error ? err.message : String(err)}`);
            return none;
        }
    }

    // ── Compose ───────────────────────────────────────────────────────────────────────────────

    public OnSpecChange(spec: IPageSpec): void {
        if (this.IsLoadingPage || !this.SelectedPage) {
            return; // edits are disabled while a page loads
        }
        this.WorkingSpec = spec;
        this.IsDirty = true;
        this.editRevision++;
        this.refreshValidation();
        this.refreshPreview();
        this.notifyStateChange();
    }

    /**
     * Loads a historical version into the editor; saving it creates a new draft. Refused while edits
     * are unsaved. Editing the version that is already the working version just returns to Compose —
     * the working spec and its unsaved edits stay as they are.
     */
    public EditVersion(version: MJPageVersionEntity): void {
        if (this.IsWorkingVersion(version)) {
            this.SetActivePanel('compose');
            this.notifyStateChange();
            return;
        }
        if (this.IsDirty) {
            this.ErrorMessage = 'Save or discard your unsaved changes before opening another version.';
            this.notifyStateChange();
            return;
        }
        this.AdoptWorkingVersion(version);
        this.SetActivePanel('compose');
        this.notifyStateChange();
    }

    private refreshValidation(): void {
        const result = ValidatePageSpec(this.WorkingSpec, { Registry: this.EffectiveRegistry });
        this.Diagnostics = [...result.Errors, ...result.Warnings];
        this.cdr.markForCheck();
    }

    /**
     * Re-renders the preview document.
     *
     * SAFETY: `RenderPageDocument` sanitizes the whole spec (allowlist HTML sanitizer, safe-URL
     * policy, escaped interpolation, no inline handlers) before producing HTML — it is the same
     * XSS-safe pipeline the public SSR edge uses. That already-sanitized output is the ONLY value
     * passed to `bypassSecurityTrustHtml`, and it is rendered into an `<iframe sandbox="">` with no
     * `allow-scripts` / `allow-same-origin`, so even the nonce'd island bootstrap cannot execute
     * and the frame has an opaque origin with no access to the host app.
     */
    private refreshPreview(): void {
        this.PreviewVariantKeys = ListVariantKeys(this.WorkingSpec);
        try {
            const rendered = RenderPageDocument({
                Spec: this.WorkingSpec,
                Title: this.PreviewTitle,
                MetaDescription: this.WorkingVersion?.MetaDescription ?? null,
                VariantKey: this._previewVariantKey,
                Brand: { Style: this.BrandStyle, WebTokens: this.BrandWebTokens, ThemeTokenOverrides: this.WorkingSpec.ThemeTokenOverrides ?? null },
                Registry: this.EffectiveRegistry,
                PageID: this.SelectedPage?.ID ?? null,
            });
            this.PreviewHtml = this.sanitizer.bypassSecurityTrustHtml(rendered.Html);
            this.PreviewError = null;
        } catch (err) {
            this.PreviewHtml = null;
            this.PreviewError = err instanceof Error ? err.message : String(err);
        }
        this.cdr.markForCheck();
    }

    public SetPreviewVariant(key: string | null): void {
        const next = key && this.PreviewVariantKeys.includes(key) ? key : null;
        if (next === this._previewVariantKey) {
            return;
        }
        this._previewVariantKey = next;
        this.refreshPreview();
        this.PreviewVariantChanged.emit(next);
        this.notifyStateChange();
    }

    public SetPreviewMode(mode: PagePreviewMode): void {
        this.PreviewMode = mode;
        this.writePreference(PAGES_WORKSPACE_PREVIEW_MODE_SETTING, mode);
        this.notifyStateChange();
    }

    public SetActivePanel(panel: PagesWorkspacePanel | string): void {
        if (!IsPagesWorkspacePanel(panel) || panel === this._activePanel) {
            return;
        }
        this._activePanel = panel;
        this.writePreference(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING, panel);
        this.ActivePanelChanged.emit(panel);
        this.notifyStateChange();
    }

    /** Marks for check and announces a state change to the host. */
    private notifyStateChange(): void {
        this.cdr.markForCheck();
        this.StateChange.emit();
    }

    // ── Draft save ────────────────────────────────────────────────────────────────────────────

    /** Saves the working spec as a draft version (updating the working draft or creating one). */
    public async SaveDraft(): Promise<boolean> {
        const page = this.SelectedPage;
        if (!page || this.IsSaving || this.IsLoadingPage) {
            return false;
        }
        const blocked = this.draftSaveBlockReason();
        if (blocked) {
            this.ErrorMessage = blocked;
            this.notifyStateChange();
            return false;
        }
        const existingDraftID = this.WorkingVersion?.Status === 'Draft' ? this.WorkingVersion.ID : null;
        const before = new BeforeDraftSaveEventArgs(page.ID, existingDraftID);
        this.BeforeDraftSave.emit(before);
        if (before.Cancel) {
            this.ErrorMessage = before.CancelReason ?? 'Draft save canceled.';
            this.notifyStateChange();
            return false;
        }
        return this.persistDraft(page);
    }

    /** True when saving onto the working version is refused (it is being, or has just been, published). */
    public get IsDraftSaveBlocked(): boolean {
        return this.draftSaveBlockReason() !== null;
    }

    /** Why saving onto the working version is unsafe right now (the server is publishing / has published it), or null. */
    private draftSaveBlockReason(): string | null {
        const workingID = this.WorkingVersion?.ID ?? null;
        if (workingID && UUIDsEqual(workingID, this._publishingVersionID)) {
            return 'This version is being published. Wait for publishing to finish before saving.';
        }
        if (workingID && this.PublishReconcile && UUIDsEqual(workingID, this.PublishReconcile.VersionID)) {
            return `Version ${this.PublishReconcile.VersionNumber} was published. Reload it or keep your edits as a new draft first.`;
        }
        return null;
    }

    private async persistDraft(page: MJPageEntity): Promise<boolean> {
        const generation = this.selectionGeneration;
        const saveRevision = this.editRevision;
        const specJSONAtSave = JSON.stringify(this.WorkingSpec);
        let version: MJPageVersionEntity | null = null;
        let priorSpecJSON: string | null = null;
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            version = await this.resolveDraftEntity(page);
            priorSpecJSON = version.SpecJSON;
            version.SpecJSON = specJSONAtSave;
            const saved = await version.Save();
            const error = saved ? null : (version.LatestResult?.CompleteMessage ?? 'Saving the draft failed.');
            if (!saved) {
                version.SpecJSON = priorSpecJSON; // a failed save must not leave unsaved content looking persisted
            }
            this.AfterDraftSave.emit(new AfterDraftSaveEventArgs(page.ID, saved ? version.ID : null, saved, error));
            if (this.isStale(generation, page.ID)) {
                return saved; // the user moved on; never apply this page's save result to another page
            }
            if (!saved) {
                this.ErrorMessage = error;
                return false;
            }
            this.onDraftSaved(version, specJSONAtSave, saveRevision);
            return true;
        } catch (err) {
            if (version && priorSpecJSON !== null) {
                version.SpecJSON = priorSpecJSON;
            }
            if (!this.isStale(generation, page.ID)) {
                this.ErrorMessage = err instanceof Error ? err.message : String(err);
            }
            LogError(`PagesWorkspace: draft save failed: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        } finally {
            this.IsSaving = false;
            this.notifyStateChange();
        }
    }

    /**
     * The draft to save into: the working Draft (only if it belongs to `page`), else a new Draft
     * that inherits every content field of the working version via {@link CopyVersionDraftFields}.
     */
    private async resolveDraftEntity(page: MJPageEntity): Promise<MJPageVersionEntity> {
        const working = this.WorkingVersion;
        if (working && !UUIDsEqual(working.PageID, page.ID)) {
            throw new Error('The working version belongs to a different page; reload the page before saving.');
        }
        if (working?.Status === 'Draft') {
            return working;
        }
        const p = this.ProviderToUse;
        const version = await p.GetEntityObject<MJPageVersionEntity>(PAGE_VERSIONS_ENTITY, p.CurrentUser);
        version.NewRecord();
        version.PageID = page.ID;
        version.VersionNumber = this.Versions.reduce((max, v) => Math.max(max, v.VersionNumber ?? 0), 0) + 1;
        version.Status = 'Draft';
        CopyVersionDraftFields(working, version);
        version.Title = version.Title || page.Name;
        return version;
    }

    private onDraftSaved(version: MJPageVersionEntity, savedSpecJSON: string, saveRevision: number): void {
        if (!this.Versions.some((v) => UUIDsEqual(v.ID, version.ID))) {
            this.Versions = [version, ...this.Versions];
        }
        this.WorkingVersion = version;
        this.lastPersistedSpecJSON = savedSpecJSON;
        this.IsDirty = this.editRevision !== saveRevision; // edits made while saving stay unsaved
        this.StatusMessage = `Draft v${version.VersionNumber} saved.`;
    }

    // ── Publish ───────────────────────────────────────────────────────────────────────────────

    /** Opens the publish drawer for a version (defaults to the working version). */
    public OpenPublishDrawer(version: MJPageVersionEntity | null = this.WorkingVersion): void {
        if (this.IsLoadingPage || this.IsPublishPending || (version && this.SelectedPage && !UUIDsEqual(version.PageID, this.SelectedPage.ID))) {
            return;
        }
        this.PublishCandidate = version;
        this.PublishMessage = null;
        this.cdr.markForCheck();
    }

    public ClosePublishDrawer(): void {
        this.PublishCandidate = null;
        this.cdr.markForCheck();
    }

    /** Error count for the publish candidate (the live working spec when it is the working version). */
    public get PublishCandidateErrorCount(): number {
        const candidate = this.PublishCandidate;
        if (!candidate) {
            return 0;
        }
        if (this.IsWorkingVersion(candidate)) {
            return this.ErrorCount;
        }
        return ValidatePageSpec(candidate.SpecJSON, { Registry: this.EffectiveRegistry }).Errors.length;
    }

    /**
     * Confirms the drawer: saves unsaved edits first, blocks specs with validation errors, then
     * emits `BeforePagePublish` (cancelable) and — only when not canceled — `PagePublished`.
     */
    public async ConfirmPublish(): Promise<void> {
        const page = this.SelectedPage;
        let candidate = this.PublishCandidate;
        if (!page || !candidate || this.IsLoadingPage) {
            return;
        }
        if (this.IsPublishPending) {
            this.PublishMessage = 'Another publish is still running. Wait for it to finish.';
            this.notifyStateChange();
            return;
        }
        const generation = this.selectionGeneration;
        if (this.IsWorkingVersion(candidate) && this.IsDirty) {
            const saved = await this.SaveDraft();
            if (this.isStale(generation, page.ID)) {
                return;
            }
            if (!saved) {
                this.PublishMessage = this.ErrorMessage ?? 'Save the draft before publishing.';
                return;
            }
            candidate = this.WorkingVersion ?? candidate;
        }
        if (!UUIDsEqual(candidate.PageID, page.ID)) {
            this.PublishMessage = 'That version belongs to a different page.';
            this.notifyStateChange();
            return;
        }
        if (this.PublishCandidateErrorCount > 0) {
            this.PublishMessage = `Fix ${this.PublishCandidateErrorCount} validation error(s) before publishing.`;
            this.cdr.markForCheck();
            return;
        }
        this.emitPublish(page, candidate);
    }

    private emitPublish(page: MJPageEntity, version: MJPageVersionEntity): void {
        const before = new BeforePagePublishEventArgs(page.ID, version.ID, version.VersionNumber);
        this.BeforePagePublish.emit(before);
        if (before.Cancel) {
            this.PublishMessage = before.CancelReason ?? 'Publishing was canceled.';
            this.cdr.markForCheck();
            return;
        }
        this.PagePublished.emit(new PagePublishedEventArgs(page.ID, version.ID, version.VersionNumber));
        this.StatusMessage = `Publish requested for v${version.VersionNumber}.`;
        this.PublishCandidate = null;
        this.notifyStateChange();
    }

    /** Shows a host-run publish's outcome: the message plus any non-fatal warnings in a banner. */
    public ShowPublishOutcome(outcome: PagePublishOutcomeView): void {
        this.PublishWarnings = [...outcome.Warnings];
        if (outcome.Success) {
            this.StatusMessage = outcome.Message;
            this.ErrorMessage = null;
        } else {
            this.ErrorMessage = outcome.Message;
        }
        this.notifyStateChange();
    }

    public DismissPublishWarnings(): void {
        this.PublishWarnings = [];
        this.notifyStateChange();
    }

    /**
     * Called by the host when a publish of the working version succeeded but the workspace could not
     * reload because the user kept editing while it ran. Shows the reload / keep-edits banner and
     * refuses saves onto the now-published version until the user decides.
     */
    public ShowPublishReconcile(state: PublishReconcileState): void {
        if (!this.IsShowingVersion(state.PageID, state.VersionID)) {
            return;
        }
        this.PublishReconcile = { ...state };
        this.notifyStateChange();
    }

    /**
     * Answers the publish-reconcile banner. `reload` drops the edits and shows the published version.
     * `keep` reloads the page and its versions underneath the edits, so the working version becomes
     * the published record and the next save creates a new draft instead of rewriting live content.
     */
    public async ResolvePublishReconcile(decision: PublishReconcileDecision): Promise<void> {
        const reconcile = this.PublishReconcile;
        if (!reconcile) {
            return;
        }
        this.PublishReconcile = null;
        if (decision === 'reload') {
            await this.Refresh({ Force: true });
            return;
        }
        await this.reloadUnderEdits(reconcile);
    }

    /** Reloads the page list and versions while keeping the working spec, its dirty state and the selection. */
    private async reloadUnderEdits(reconcile: PublishReconcileState): Promise<void> {
        const generation = this.selectionGeneration;
        await this.loadPages();
        const page = this.Pages.find((p) => UUIDsEqual(p.ID, reconcile.PageID)) ?? null;
        if (!page || this.isStale(generation, reconcile.PageID)) {
            return;
        }
        const versions = await this.loadVersions(page.ID, generation);
        const fresh = versions.find((v) => UUIDsEqual(v.ID, reconcile.VersionID)) ?? null;
        if (this.isStale(generation, page.ID) || !fresh) {
            if (!fresh && !this.isStale(generation, page.ID)) {
                this.PublishReconcile = reconcile; // could not confirm the published state; keep saving blocked
                this.ErrorMessage = 'Could not reload the published version. Try again.';
                this.notifyStateChange();
            }
            return;
        }
        this.SelectedPage = page;
        this.Versions = versions;
        this.WorkingVersion = fresh;
        this.lastPersistedSpecJSON = fresh.SpecJSON;
        this.StatusMessage = `Version ${reconcile.VersionNumber} is live. Your edits will be saved as a new draft.`;
        this.notifyStateChange();
    }

    // ── New page ──────────────────────────────────────────────────────────────────────────────

    /** Opens the inline "new page" form. */
    public StartNewPage(): void {
        this.ShowNewPageForm = true;
        this.NewPageName = '';
        this.NewPageSlug = '';
        this.NewPageError = null;
        this.newPageSlugEdited = false;
        this.cdr.markForCheck();
    }

    public CancelNewPage(): void {
        this.ShowNewPageForm = false;
        this.cdr.markForCheck();
    }

    public OnNewPageNameInput(value: string): void {
        this.NewPageName = value;
        if (!this.newPageSlugEdited) {
            this.NewPageSlug = NormalizePageSlug(value) ?? '';
        }
        this.cdr.markForCheck();
    }

    public OnNewPageSlugInput(value: string): void {
        this.NewPageSlug = value.trim().toLowerCase().slice(0, MAX_PAGE_SLUG_LENGTH);
        this.newPageSlugEdited = true;
    }

    /** Creates the page from the inline form, selects it, and emits `PageCreated`. */
    public async CreatePage(): Promise<boolean> {
        const name = this.NewPageName.trim();
        if (!name || !IsValidPageSlug(this.NewPageSlug)) {
            this.NewPageError = !name ? 'Enter a page name.' : `Slugs are lower-case words joined by single hyphens, at most ${MAX_PAGE_SLUG_LENGTH} characters.`;
            this.cdr.markForCheck();
            return false;
        }
        try {
            const p = this.ProviderToUse;
            const page = await p.GetEntityObject<MJPageEntity>(PAGES_ENTITY, p.CurrentUser);
            page.NewRecord();
            page.Name = name;
            page.Slug = this.NewPageSlug;
            if (!(await page.Save())) {
                this.NewPageError = page.LatestResult?.CompleteMessage ?? 'Creating the page failed.';
                return false;
            }
            this.onPageCreated(page);
            return true;
        } catch (err) {
            this.NewPageError = err instanceof Error ? err.message : String(err);
            return false;
        } finally {
            this.cdr.markForCheck();
        }
    }

    private onPageCreated(page: MJPageEntity): void {
        this.Pages = [...this.Pages, page].sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
        this.ShowNewPageForm = false;
        this.PageCreated.emit(new PageCreatedEventArgs(page.ID, page.Name, page.Slug));
        this.SelectPage(page.ID, { Interactive: true });
        this.SetActivePanel('compose');
    }

    // ── Host intents ──────────────────────────────────────────────────────────────────────────

    public OpenRecord(entityName: string, recordID: string | null | undefined): void {
        if (recordID) {
            this.RecordOpenRequested.emit(new RecordOpenRequestedEventArgs(entityName, recordID));
        }
    }

    public OnBeforeDomainSave(args: BeforeDomainSaveEventArgs): void {
        this.BeforeDomainSave.emit(args); // same instance, so a host veto flows back to the panel
    }

    public OnDomainSaved(args: DomainSavedEventArgs): void {
        this.DomainSaved.emit(args);
    }

    public OnDomainRecordOpenRequested(args: RecordOpenRequestedEventArgs): void {
        this.RecordOpenRequested.emit(args);
    }

    // ── Preferences (UserInfoEngine only — never localStorage/sessionStorage) ────────────────

    private restorePreferences(): void {
        const panel = this.readPreference(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING);
        if (!this.activePanelFromHost && IsPagesWorkspacePanel(panel)) {
            this._activePanel = panel;
        }
        const mode = this.readPreference(PAGES_WORKSPACE_PREVIEW_MODE_SETTING);
        if (mode === 'desktop' || mode === 'mobile') {
            this.PreviewMode = mode;
        }
    }

    private readPreference(key: string): string | undefined {
        try {
            return UserInfoEngine.Instance.GetSetting(key);
        } catch {
            return undefined; // engine not configured (embedded/test host): fall back to defaults
        }
    }

    private writePreference(key: string, value: string): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(key, value);
        } catch (err) {
            LogError(`PagesWorkspace: could not persist ${key}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}
