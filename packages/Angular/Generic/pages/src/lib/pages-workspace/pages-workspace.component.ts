import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnInit, Output } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { LogError, RunView } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, TabConfig } from '@memberjunction/ng-ui-components';
import {
    BlockRegistry,
    IBrandKitStyleInput,
    IBrandWebTokensInput,
    IPageSpec,
    IsValidPageSlug,
    ListVariantKeys,
    NormalizePageSlug,
    PageSpecDiagnostic,
    RenderPageDocument,
    ValidatePageSpec,
} from '@memberjunction/public-pages-core';
import { PageBlockEditorComponent } from '../page-block-editor/page-block-editor.component';
import { PageDomainsPanelComponent } from '../page-domains-panel/page-domains-panel.component';
import { CreateEmptyPageSpec, ParsePageSpecText } from '../page-spec-editing';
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
    imports: [MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, SharedGenericModule, PageBlockEditorComponent, PageDomainsPanelComponent],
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
    private loadSequence = 0;

    /** The page to open. Changing it after init loads that page. */
    @Input()
    set SelectedPageID(value: string | null | undefined) {
        const next = value || null;
        if (UUIDsEqual(next, this._selectedPageID) || (next === null && this._selectedPageID === null)) {
            return;
        }
        this._selectedPageID = next;
        if (this.initialized) {
            void this.loadSelectedPage();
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

    // ── Lifecycle ─────────────────────────────────────────────────────────────────────────────

    public async ngOnInit(): Promise<void> {
        this.restorePreferences();
        this.initialized = true;
        await this.Refresh();
    }

    /** Reloads the page list and the selected page's versions. Call after an external publish. */
    public async Refresh(): Promise<void> {
        await this.loadPages();
        await this.loadSelectedPage();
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

    // ── Page list / selection ─────────────────────────────────────────────────────────────────

    public OnPageFilterInput(value: string): void {
        this.PageFilter = value;
        this.cdr.markForCheck();
    }

    /** Selects a page (or clears with `null`) and announces it through `SelectionChanged`. */
    public SelectPage(pageID: string | null): void {
        if (UUIDsEqual(pageID, this._selectedPageID)) {
            return;
        }
        this._selectedPageID = pageID;
        this.SelectionChanged.emit(pageID);
        void this.loadSelectedPage();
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
            this.cdr.markForCheck();
        }
    }

    private async loadSelectedPage(): Promise<void> {
        const sequence = ++this.loadSequence;
        const page = this.Pages.find((p) => UUIDsEqual(p.ID, this._selectedPageID)) ?? null;
        this.SelectedPage = page;
        this.PublishCandidate = null;
        if (!page) {
            this.Versions = [];
            this.adoptWorkingVersion(null);
            return;
        }
        const versions = await this.loadVersions(page.ID);
        if (sequence !== this.loadSequence) {
            return; // a newer selection superseded this load
        }
        this.Versions = versions;
        this.adoptWorkingVersion(this.pickWorkingVersion(page, versions));
        await this.resolveBrand(page, this.WorkingVersion);
        this.refreshPreview();
    }

    private async loadVersions(pageID: string): Promise<MJPageVersionEntity[]> {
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
            this.ErrorMessage = result.ErrorMessage || 'Failed to load page versions.';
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

    private adoptWorkingVersion(version: MJPageVersionEntity | null): void {
        this.WorkingVersion = version;
        this.WorkingSpec = ParsePageSpecText(version?.SpecJSON);
        this.IsDirty = false;
        this.refreshValidation();
        this.refreshPreview();
    }

    private async resolveBrand(page: MJPageEntity, version: MJPageVersionEntity | null): Promise<void> {
        this.BrandStyle = null;
        this.BrandWebTokens = null;
        if (!page.BrandKitID && !page.BrandID) {
            return;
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
            this.BrandStyle = resolved?.Style ?? null;
            this.BrandWebTokens = resolved?.WebTokens ?? null;
        } catch (err) {
            LogError(`PagesWorkspace: BrandKit resolution failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    // ── Compose ───────────────────────────────────────────────────────────────────────────────

    public OnSpecChange(spec: IPageSpec): void {
        this.WorkingSpec = spec;
        this.IsDirty = true;
        this.refreshValidation();
        this.refreshPreview();
    }

    /** Loads a historical version into the editor; saving it creates a new draft. */
    public EditVersion(version: MJPageVersionEntity): void {
        this.adoptWorkingVersion(version);
        this.SetActivePanel('compose');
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
    }

    public SetPreviewMode(mode: PagePreviewMode): void {
        this.PreviewMode = mode;
        this.writePreference(PAGES_WORKSPACE_PREVIEW_MODE_SETTING, mode);
        this.cdr.markForCheck();
    }

    public SetActivePanel(panel: PagesWorkspacePanel | string): void {
        if (!IsPagesWorkspacePanel(panel) || panel === this._activePanel) {
            return;
        }
        this._activePanel = panel;
        this.writePreference(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING, panel);
        this.ActivePanelChanged.emit(panel);
        this.cdr.markForCheck();
    }

    // ── Draft save ────────────────────────────────────────────────────────────────────────────

    /** Saves the working spec as a draft version (updating the working draft or creating one). */
    public async SaveDraft(): Promise<boolean> {
        const page = this.SelectedPage;
        if (!page || this.IsSaving) {
            return false;
        }
        const existingDraftID = this.WorkingVersion?.Status === 'Draft' ? this.WorkingVersion.ID : null;
        const before = new BeforeDraftSaveEventArgs(page.ID, existingDraftID);
        this.BeforeDraftSave.emit(before);
        if (before.Cancel) {
            this.ErrorMessage = before.CancelReason ?? 'Draft save canceled.';
            this.cdr.markForCheck();
            return false;
        }
        return this.persistDraft(page);
    }

    private async persistDraft(page: MJPageEntity): Promise<boolean> {
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const version = await this.resolveDraftEntity(page);
            version.SpecJSON = JSON.stringify(this.WorkingSpec);
            const saved = await version.Save();
            const error = saved ? null : (version.LatestResult?.CompleteMessage ?? 'Saving the draft failed.');
            this.AfterDraftSave.emit(new AfterDraftSaveEventArgs(page.ID, saved ? version.ID : null, saved, error));
            if (!saved) {
                this.ErrorMessage = error;
                return false;
            }
            this.onDraftSaved(version);
            return true;
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            LogError(`PagesWorkspace: draft save failed: ${this.ErrorMessage}`);
            return false;
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    private async resolveDraftEntity(page: MJPageEntity): Promise<MJPageVersionEntity> {
        if (this.WorkingVersion?.Status === 'Draft') {
            return this.WorkingVersion;
        }
        const p = this.ProviderToUse;
        const version = await p.GetEntityObject<MJPageVersionEntity>(PAGE_VERSIONS_ENTITY, p.CurrentUser);
        version.NewRecord();
        version.PageID = page.ID;
        version.VersionNumber = this.Versions.reduce((max, v) => Math.max(max, v.VersionNumber ?? 0), 0) + 1;
        version.Status = 'Draft';
        version.Title = this.WorkingVersion?.Title || page.Name;
        version.MetaDescription = this.WorkingVersion?.MetaDescription ?? null;
        version.PinnedBrandKitVersionID = this.WorkingVersion?.PinnedBrandKitVersionID ?? null;
        return version;
    }

    private onDraftSaved(version: MJPageVersionEntity): void {
        if (!this.Versions.some((v) => UUIDsEqual(v.ID, version.ID))) {
            this.Versions = [version, ...this.Versions];
        }
        this.WorkingVersion = version;
        this.IsDirty = false;
        this.StatusMessage = `Draft v${version.VersionNumber} saved.`;
    }

    // ── Publish ───────────────────────────────────────────────────────────────────────────────

    /** Opens the publish drawer for a version (defaults to the working version). */
    public OpenPublishDrawer(version: MJPageVersionEntity | null = this.WorkingVersion): void {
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
        if (!page || !candidate) {
            return;
        }
        if (this.IsWorkingVersion(candidate) && this.IsDirty) {
            if (!(await this.SaveDraft())) {
                this.PublishMessage = this.ErrorMessage ?? 'Save the draft before publishing.';
                return;
            }
            candidate = this.WorkingVersion ?? candidate;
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
        this.cdr.markForCheck();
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
        this.NewPageSlug = value.trim().toLowerCase();
        this.newPageSlugEdited = true;
    }

    /** Creates the page from the inline form, selects it, and emits `PageCreated`. */
    public async CreatePage(): Promise<boolean> {
        const name = this.NewPageName.trim();
        if (!name || !IsValidPageSlug(this.NewPageSlug)) {
            this.NewPageError = !name ? 'Enter a page name.' : 'Slugs are lower-case words joined by single hyphens.';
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
        this.SelectPage(page.ID);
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
