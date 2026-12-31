import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, OnDestroy, OnInit, Output, ViewChild } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { LogError, RunView } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, TabConfig } from '@memberjunction/ng-ui-components';
import {
    BlockRegistry,
    BuildBlockRegistryWithWidgets,
    GetArtifactPageCacheWindow,
    IBrandKitStyleInput,
    IBrandWebTokensInput,
    IPageSpec,
    IsValidPageSlug,
    ListVariantKeys,
    MAX_PAGE_SLUG_LENGTH,
    NormalizePageSlug,
    PageSpecDiagnostic,
    PageWidgetTypeDefinition,
    RenderPageDocument,
    ValidatePageSpec,
} from '@memberjunction/public-pages-core';
import { PageBlockEditorComponent } from '../page-block-editor/page-block-editor.component';
import { PageDomainsPanelComponent } from '../page-domains-panel/page-domains-panel.component';
import { PageSettingsPanelComponent } from '../page-settings-panel/page-settings-panel.component';
import { PageArtifactCapture } from '../page-artifact-capture';
import { PagePublishResult } from '../page-publishing';
import { CopyVersionDraftFields, CreateEmptyPageSpec, ParsePageSpecText } from '../page-spec-editing';
import {
    AfterDraftSaveEventArgs,
    BeforeDomainSaveEventArgs,
    BeforeDraftSaveEventArgs,
    BeforePagePublishEventArgs,
    DomainSavedEventArgs,
    PageCreatedEventArgs,
    PagePasswordChangeOutcome,
    PagePasswordChangeRequestedEventArgs,
    PagePublishedEventArgs,
    RecordOpenRequestedEventArgs,
} from '../pages-events';
import {
    ClampSplitterValue,
    DefaultPagesWorkspaceLayout,
    DragSplitterValue,
    GetSplitterBounds,
    PagesWorkspaceLayout,
    PagesWorkspaceSplitter,
    ParsePagesWorkspaceLayout,
    SerializePagesWorkspaceLayout,
    SplitterBounds,
    SplitterDragStart,
    StepSplitterValue,
} from './pages-workspace-layout';

/** The workspace's four panels. */
export type PagesWorkspacePanel = 'compose' | 'versions' | 'domains' | 'settings';

/** Preview frame width preset. */
export type PagePreviewMode = 'desktop' | 'mobile';

/** Every panel, in tab order. */
export const PAGES_WORKSPACE_PANELS: readonly PagesWorkspacePanel[] = ['compose', 'versions', 'domains', 'settings'];

/** Prefix of every `MJ: User Settings` key the workspace persists (via `UserInfoEngine`, never Storage). */
export const PAGES_WORKSPACE_SETTING_PREFIX = 'mj.pages.workspace.';

/** User-setting key for the last active panel. */
export const PAGES_WORKSPACE_ACTIVE_PANEL_SETTING = `${PAGES_WORKSPACE_SETTING_PREFIX}activePanel`;

/** User-setting key for the preview width preset. */
export const PAGES_WORKSPACE_PREVIEW_MODE_SETTING = `${PAGES_WORKSPACE_SETTING_PREFIX}previewMode`;

/**
 * User-setting key for the resizable layout — JSON `{ RailWidthPx, ComposerSplitRatio,
 * RailCollapsed, PreviewCollapsed }` (see `pages-workspace-layout.ts`). `v1`: the shape may evolve.
 */
export const PAGES_WORKSPACE_LAYOUT_SETTING = `${PAGES_WORKSPACE_SETTING_PREFIX}layout.v1`;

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

/**
 * Why a navigation request did not change the workspace. `superseded`: a newer selection replaced
 * the one this request was loading, so its result was dropped instead of being applied.
 */
export type PagesWorkspaceNavigationRefusal = 'unsaved_changes' | 'already_selected' | 'superseded';

/** Result of a navigation request. `Changed: false` never discards anything. */
export interface PagesWorkspaceNavigationResult {
    Changed: boolean;
    Reason?: PagesWorkspaceNavigationRefusal;
}

/**
 * A navigation the host derived from its own state (in MJ Explorer, the `?page=&panel=&variant=`
 * query params), applied as ONE unit by {@link PagesWorkspaceComponent.ApplyHostNavigation}.
 * `undefined` leaves that part unchanged; `PreviewVariantKey: null` selects the control layout.
 */
export interface PagesWorkspaceHostNavigation {
    PageID?: string | null;
    Panel?: PagesWorkspacePanel | null;
    PreviewVariantKey?: string | null;
}

/** The panel / preview part of a host navigation, staged until its page change is accepted. */
export type PagesWorkspaceHostView = Pick<PagesWorkspaceHostNavigation, 'Panel' | 'PreviewVariantKey'>;

/** A navigation waiting on the user's Save / Discard / Cancel decision. */
export interface PendingWorkspaceNavigation {
    Kind: 'select' | 'refresh';
    /** Target page for `select`. */
    PageID: string | null;
    /** True when the host pushed the selection (via `SelectedPageID` / `ApplyHostNavigation`) rather than a click. */
    FromHost: boolean;
    /** Host-requested panel, applied only if the page change is accepted (dropped when it is refused). */
    Panel?: PagesWorkspacePanel;
    /** Host-requested preview variant (`null` = control), applied only if the page change is accepted. */
    PreviewVariantKey?: string | null;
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

/**
 * How a host-run publish of one version ended, as far as that version's persisted state goes:
 * `published` and `reconciliation-required` (a failed publish that left the version Published) mean
 * the server now holds it as Published; `failed` and `stale` mean it should still be a Draft.
 */
export type PagePublicationOutcome = 'published' | 'reconciliation-required' | 'failed' | 'stale';

/** Tells the workspace that a publish of (`PageID`, `VersionID`) finished — whatever page it shows now. */
export interface PagePublicationSettledNotice {
    PageID: string;
    VersionID: string;
    Outcome: PagePublicationOutcome;
}

/** What {@link PagesWorkspaceComponent.NotifyPublicationSettled} could do with the cached copies. */
export interface PagePublicationSettledResult {
    /** The selected page's versions were reloaded from the server. */
    Refreshed: boolean;
    /** The selected page had unsaved edits: they were kept (only the version list could be reloaded beneath them). */
    HeldByUnsavedChanges: boolean;
}

/** A version whose persisted state is unknown since a publish settled on it. */
interface UncertainVersion {
    PageID: string;
    /** The publish left it Published on the server, so a freshly loaded `Draft` row is a stale read. */
    ExpectPublished: boolean;
}

/** Result of reading a page's versions: `Ok: false` means the read failed (never "the page has no versions"). */
interface VersionsLoad {
    Ok: boolean;
    Versions: MJPageVersionEntity[];
}

/** How a reload that keeps the unsaved working copy ended. */
type UnderEditsReload = 'reloaded' | 'failed' | 'superseded';

const PAGES_ENTITY = 'MJ: Pages';
/** Monotonic per-page counter so each workspace instance gets unique `aria-controls` target ids. */
let nextWorkspaceInstanceId = 0;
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
    imports: [MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, MJTabNavComponent, SharedGenericModule, PageBlockEditorComponent, PageDomainsPanelComponent, PageSettingsPanelComponent],
    templateUrl: './pages-workspace.component.html',
    styleUrls: ['./pages-workspace.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PagesWorkspaceComponent extends BaseAngularComponent implements OnInit, OnDestroy {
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
    private capturingVersionID: string | null = null;
    private _publishingVersionID: string | null = null;
    /**
     * Versions a host-run publish settled on whose persisted state has not been re-read yet. Saving
     * onto a cached `Draft` entity of one of them is refused until a fresh load confirms its status.
     */
    private readonly uncertainVersions = new UUIDMap<UncertainVersion>();
    /** Pages whose cached rows predate a publish; their next version read bypasses caches. */
    private readonly stalePages = new UUIDSet();
    /** The resizable layout (rail width, composer split, collapsed panes) — persisted via `UserInfoEngine`. */
    private layout: PagesWorkspaceLayout = DefaultPagesWorkspaceLayout();
    /** The splitter drag in progress (window pointer listeners are attached only while set). */
    private activeDrag: SplitterDragStart | null = null;
    /** Pointer that started the active drag — other pointers (a second touch, a pen) are ignored. */
    private dragPointerId: number | null = null;
    /** Splitter handle holding pointer capture for the active drag (released when the drag ends). */
    private dragCaptureTarget: Element | null = null;
    private readonly onWindowPointerMove = (event: PointerEvent): void => {
        if (this.isDragPointer(event)) this.applyDragMove(event.clientX);
    };
    private readonly onWindowPointerUp = (event: PointerEvent): void => {
        if (this.isDragPointer(event)) this.endSplitterDrag(true);
    };
    /** Window blur / lost capture: the release may never arrive, so end the drag and keep its value. */
    private readonly onDragInterrupted = (): void => this.endSplitterDrag(true);
    /** Set by `StartNewPage()`; the name input focuses itself once the form renders. */
    private focusNewPageNameOnRender = false;

    /** The new-page name input; focused once after `StartNewPage()` reveals the form. */
    @ViewChild('np')
    private set newPageNameInput(ref: ElementRef<HTMLInputElement> | undefined) {
        if (ref && this.focusNewPageNameOnRender) {
            this.focusNewPageNameOnRender = false;
            ref.nativeElement.focus();
        }
    }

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

    private _registry: BlockRegistry | null = null;
    private _widgetTypes: PageWidgetTypeDefinition[] = [];
    private _effectiveRegistry: BlockRegistry = BlockRegistry.Default;

    /** Block registry for the editor and preview. Defaults to `BlockRegistry.Default`. */
    @Input()
    set Registry(value: BlockRegistry | null) {
        this._registry = value;
        this.rebuildEffectiveRegistry();
    }
    get Registry(): BlockRegistry | null {
        return this._registry;
    }

    /** External `MJ: Page Widget Types` hydrated into both the block editor palette and SSR preview. */
    @Input()
    set WidgetTypes(value: PageWidgetTypeDefinition[] | null | undefined) {
        this._widgetTypes = value ? [...value] : [];
        this.rebuildEffectiveRegistry();
    }
    get WidgetTypes(): PageWidgetTypeDefinition[] {
        return this._widgetTypes;
    }

    private rebuildEffectiveRegistry(): void {
        const base = this._registry ?? BlockRegistry.Default;
        this._effectiveRegistry = this._widgetTypes.length > 0
            ? BuildBlockRegistryWithWidgets(this._widgetTypes, base, { IncludeDeprecated: true })
            : base;
        if (this.initialized) {
            this.refreshValidation();
            this.refreshPreview();
        }
        this.cdr.markForCheck();
    }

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

    /** True while the host is running `Pages: Set Page Password`. */
    @Input() IsUpdatingPassword = false;
    /** Latest password-protection action outcome forwarded to `<mj-page-settings-panel>`. */
    @Input() LastPasswordOutcome: PagePasswordChangeOutcome | null = null;

    @Output() SelectionChanged = new EventEmitter<string | null>();
    @Output() ActivePanelChanged = new EventEmitter<PagesWorkspacePanel>();
    @Output() PreviewVariantChanged = new EventEmitter<string | null>();
    /** Fired when the author requests setting, rotating, generating, or clearing a page's password. */
    @Output() PasswordChangeRequested = new EventEmitter<PagePasswordChangeRequestedEventArgs>();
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
    /** True while the user's reconcile choice reloads; the banner stays (and saving stays blocked) until it is confirmed. */
    public IsResolvingReconcile = false;

    // ── Lifecycle ─────────────────────────────────────────────────────────────────────────────

    public async ngOnInit(): Promise<void> {
        this.restorePreferences();
        this.initialized = true;
        await this.Refresh({ Force: true });
    }

    public ngOnDestroy(): void {
        this.endSplitterDrag(false);
        this.flushPreferences();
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
        const generation = this.selectionGeneration;
        await this.loadPages();
        if (this.editRevision !== revision) {
            return { Changed: false, Reason: 'unsaved_changes' };
        }
        if (generation !== this.selectionGeneration && this.isSelectionResolved()) {
            // a newer selection already loaded (or is loading) its page: reloading here would load it twice
            return { Changed: false, Reason: 'superseded' };
        }
        await this.loadSelectedPage();
        return { Changed: true };
    }

    /** True when `SelectedPage` is the page `SelectedPageID` asks for (both may be null). */
    private isSelectionResolved(): boolean {
        return this._selectedPageID === null ? this.SelectedPage === null : UUIDsEqual(this.SelectedPage?.ID ?? null, this._selectedPageID);
    }

    /**
     * Applies a host navigation (page + panel + preview variant) as one unit. Same page: the panel and
     * variant apply at once and `StateChange` fires. Another page with unsaved edits: the page change
     * waits on the Save / Discard / Cancel prompt and the panel/variant are staged with it — applied
     * only when the change is accepted, dropped when it is refused. Never emits `SelectionChanged`
     * (the host already knows what it asked for).
     */
    public ApplyHostNavigation(nav: PagesWorkspaceHostNavigation): PagesWorkspaceNavigationResult {
        const target = nav.PageID === undefined ? this._selectedPageID : nav.PageID || null;
        if (this.isCurrentSelection(target)) {
            if (this.PendingNavigation?.Kind === 'select' && this.PendingNavigation.FromHost) {
                this.PendingNavigation = null; // the host came back to the page that is showing
            }
            this.applyHostView(nav);
            this.notifyStateChange();
            return { Changed: true };
        }
        if (this.initialized && this.IsDirty) {
            this.PendingNavigation = { Kind: 'select', PageID: target, FromHost: true, ...stagedHostView(nav) };
            this.notifyStateChange();
            return { Changed: false, Reason: 'unsaved_changes' };
        }
        this._selectedPageID = target;
        this.applyHostView(nav);
        if (this.initialized) {
            void this.loadSelectedPage(); // announces the accepted navigation through StateChange
        }
        return { Changed: true };
    }

    private isCurrentSelection(pageID: string | null): boolean {
        return pageID === null ? this._selectedPageID === null : UUIDsEqual(pageID, this._selectedPageID);
    }

    /** Applies a host-requested panel / preview variant (no preference write: host-bound state is the host's). */
    private applyHostView(view: PagesWorkspaceHostView): void {
        if (view.Panel && IsPagesWorkspacePanel(view.Panel)) {
            this._activePanel = view.Panel;
            this.activePanelFromHost = true;
        }
        if (view.PreviewVariantKey !== undefined) {
            this._previewVariantKey = view.PreviewVariantKey || null;
            this.refreshPreview();
        }
        this.cdr.markForCheck();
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
                this.reannounceHostState();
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

    /**
     * After a refused host navigation: re-announces the page, panel and preview variant that are
     * actually showing, so a host that already reflected the refused target (e.g. in its URL) resyncs.
     */
    private reannounceHostState(): void {
        this.SelectionChanged.emit(this._selectedPageID);
        this.ActivePanelChanged.emit(this._activePanel);
        this.PreviewVariantChanged.emit(this._previewVariantKey);
    }

    private async continueNavigation(pending: PendingWorkspaceNavigation): Promise<void> {
        if (pending.Kind === 'refresh') {
            await this.Refresh({ Force: true });
        } else if (pending.FromHost) {
            this._selectedPageID = pending.PageID;
            this.applyHostView(pending); // the staged panel/variant land only now that the page change is accepted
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
            {
                key: 'settings',
                label: 'Settings',
                icon: this.SelectedPage?.IsPasswordProtected ? 'fa-solid fa-lock' : 'fa-solid fa-sliders',
            },
        ];
    }

    public get PreviewTitle(): string {
        return this.WorkingVersion?.Title || this.SelectedPage?.Name || 'Untitled page';
    }

    public get EffectiveRegistry(): BlockRegistry {
        return this._effectiveRegistry;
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
        return this._publishingVersionID !== null || this.capturingVersionID !== null;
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

    /** Reloads the page list. Returns false when the read failed (the previous list is kept). */
    private async loadPages(): Promise<boolean> {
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
                return false;
            }
            this.Pages = result.Results ?? [];
            return true;
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
            LogError(`PagesWorkspace: page load failed: ${this.LoadError}`);
            return false;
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
            const loaded = await this.loadVersions(page.ID, generation);
            if (this.isStale(generation, page.ID)) {
                return; // a newer selection superseded this load
            }
            this.Versions = loaded.Versions;
            this.AdoptWorkingVersion(this.pickWorkingVersion(page, loaded.Versions));
            if (loaded.Ok) {
                this.settleUncertainVersions(page.ID, loaded.Versions);
            }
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

    /** Reads a page's versions; after a publish settled on the page, the read bypasses caches. */
    private async loadVersions(pageID: string, generation: number): Promise<VersionsLoad> {
        const p = this.ProviderToUse;
        let error: string;
        try {
            const result = await RunView.FromMetadataProvider(p).RunView<MJPageVersionEntity>(
                {
                    EntityName: PAGE_VERSIONS_ENTITY,
                    ExtraFilter: `PageID='${EscapeSQLString(pageID)}'`,
                    OrderBy: 'VersionNumber DESC',
                    ResultType: 'entity_object',
                    BypassCache: this.needsFreshVersions(pageID),
                },
                p.CurrentUser,
            );
            if (result.Success) {
                return { Ok: true, Versions: result.Results ?? [] };
            }
            error = result.ErrorMessage || 'Failed to load page versions.';
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
            LogError(`PagesWorkspace: version load failed: ${error}`);
        }
        if (!this.isStale(generation, pageID)) {
            this.ErrorMessage = error;
        }
        return { Ok: false, Versions: [] };
    }

    /** True when a publish settled on the page since its versions were last read. */
    private needsFreshVersions(pageID: string): boolean {
        return this.stalePages.Has(pageID) || [...this.uncertainVersions.Values()].some((v) => UUIDsEqual(v.PageID, pageID));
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

    /**
     * Why saving onto the working version is unsafe right now, or null: the server is publishing it,
     * has published it (until the user reconciles), or a publish settled on it and its cached Draft
     * entity has not been re-read since.
     */
    private draftSaveBlockReason(): string | null {
        const working = this.WorkingVersion;
        const workingID = working?.ID ?? null;
        if (!working || !workingID) {
            return null;
        }
        if (UUIDsEqual(workingID, this._publishingVersionID) || UUIDsEqual(workingID, this.capturingVersionID)) {
            return 'This version is being published. Wait for publishing to finish before saving.';
        }
        if (this.PublishReconcile && UUIDsEqual(workingID, this.PublishReconcile.VersionID)) {
            return `Version ${this.PublishReconcile.VersionNumber} was published. Reload it or keep your edits as a new draft first.`;
        }
        if (working.Status === 'Draft' && this.uncertainVersions.Has(workingID)) {
            return `Version ${working.VersionNumber} was just published or its publish could not be confirmed. Reload the page before saving onto it.`;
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

    /** Maximum shared-cache lifetime if the published response is eligible for static caching. */
    public get PublishCacheWindowSeconds(): number {
        const cache = GetArtifactPageCacheWindow(this.PublishCandidate?.ConfigurationObject?.CacheTTLSeconds);
        return cache.FreshSeconds + cache.StaleSeconds;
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
        await this.emitPublish(page, candidate);
    }

    private async emitPublish(page: MJPageEntity, version: MJPageVersionEntity): Promise<void> {
        const before = new BeforePagePublishEventArgs(page.ID, version.ID, version.VersionNumber);
        this.BeforePagePublish.emit(before);
        if (before.Cancel) {
            this.PublishMessage = before.CancelReason ?? 'Publishing was canceled.';
            this.cdr.markForCheck();
            return;
        }
        const generation = this.selectionGeneration;
        const revision = this.editRevision;
        const drawer = this.PublishCandidate;
        const provider = this.ProviderToUse;
        this.capturingVersionID = version.ID;
        this.PublishMessage = null;
        this.notifyStateChange();
        try {
            const capture = await PageArtifactCapture.ForDraft(provider, provider.CurrentUser, page.ID, version.ID, version.SpecJSON, this.EffectiveRegistry);
            if (this.isStale(generation, page.ID) || drawer !== this.PublishCandidate || this.ProviderToUse !== provider) return;
            if (revision !== this.editRevision || (capture && !capture.Matches(provider, page.ID, version.ID, provider.CurrentUser, version.SpecJSON))) {
                this.PublishMessage = 'The draft changed while preparing publication. Review it again.';
                return;
            }
            this.PagePublished.emit(new PagePublishedEventArgs(page.ID, version.ID, version.VersionNumber, capture));
            this.StatusMessage = `Publish requested for v${version.VersionNumber}.`;
            this.PublishCandidate = null;
        } catch {
            if (!this.isStale(generation, page.ID) && drawer === this.PublishCandidate) {
                this.PublishMessage = 'Artifact capture failed. Check pinned versions, access and public release permissions. Nothing was published.';
            }
        } finally {
            this.capturingVersionID = null;
            this.notifyStateChange();
        }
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
     * refuses saves onto the now-published version until the user decides AND the reload confirms it.
     */
    public ShowPublishReconcile(state: PublishReconcileState): void {
        if (!this.IsShowingVersion(state.PageID, state.VersionID)) {
            return;
        }
        this.markPublicationUncertain({ PageID: state.PageID, VersionID: state.VersionID, Outcome: 'published' });
        this.PublishReconcile = { ...state };
        this.notifyStateChange();
    }

    /**
     * Answers the publish-reconcile banner. `reload` drops the edits and shows the published version.
     * `keep` reloads the page and its versions underneath the edits, so the working version becomes
     * the freshly read published record and the next save creates a new draft. The banner — and the
     * save block — stay until the reload succeeds and confirms the version's persisted state; a
     * refused, failed, superseded or stale reload keeps them.
     */
    public async ResolvePublishReconcile(decision: PublishReconcileDecision): Promise<void> {
        const reconcile = this.PublishReconcile;
        if (!reconcile || this.IsResolvingReconcile) {
            return;
        }
        this.IsResolvingReconcile = true;
        this.notifyStateChange();
        try {
            if (decision === 'reload') {
                await this.reloadPublishedVersion(reconcile);
            } else {
                await this.keepEditsOverPublished(reconcile);
            }
        } finally {
            this.IsResolvingReconcile = false;
            this.notifyStateChange();
        }
    }

    private async reloadPublishedVersion(reconcile: PublishReconcileState): Promise<void> {
        const result = await this.Refresh({ Force: true });
        if (result.Changed) {
            this.finishReconcile(reconcile, null, `Reloaded version ${reconcile.VersionNumber}, the live version.`);
            return;
        }
        const failure = result.Reason === 'unsaved_changes'
            ? 'You kept editing while the published version reloaded. Choose again: reload it, or keep your edits.'
            : 'The page changed while reloading. Try again.';
        this.finishReconcile(reconcile, failure, '');
    }

    private async keepEditsOverPublished(reconcile: PublishReconcileState): Promise<void> {
        const outcome = await this.reloadPageUnderEdits(reconcile.PageID);
        const failure = outcome === 'reloaded' ? null : 'Could not reload the published version. Try again.';
        this.finishReconcile(reconcile, failure, `Version ${reconcile.VersionNumber} is live. Your edits will be saved as a new draft.`);
    }

    /** Clears the banner only when the reload confirmed the published state; otherwise keeps it (and the save block). */
    private finishReconcile(reconcile: PublishReconcileState, failure: string | null, success: string): void {
        if (!UUIDsEqual(this.SelectedPage?.ID ?? null, reconcile.PageID)) {
            this.PublishReconcile = null; // another page is showing; the uncertain-version guard still protects this one
            return;
        }
        if (!failure && this.isReconcileSettled(reconcile)) {
            this.PublishReconcile = null;
            this.StatusMessage = success;
            this.ErrorMessage = null;
            return;
        }
        this.PublishReconcile = reconcile;
        this.ErrorMessage = failure ?? `The server still reports version ${reconcile.VersionNumber} as a draft. Reload again before saving.`;
    }

    /** True once a fresh read confirmed the reconciled version's state and the editor no longer holds a stale Draft of it. */
    private isReconcileSettled(reconcile: PublishReconcileState): boolean {
        const working = this.WorkingVersion;
        const staleDraft = working !== null && working.Status === 'Draft' && UUIDsEqual(working.ID, reconcile.VersionID);
        return !this.uncertainVersions.Has(reconcile.VersionID) && !staleDraft;
    }

    /**
     * Reloads the page row and its versions while keeping the working spec, its dirty state and the
     * selection. The working entity is swapped for its freshly read copy (so its persisted status is
     * current) unless a save replaced it while the reload ran.
     */
    private async reloadPageUnderEdits(pageID: string): Promise<UnderEditsReload> {
        const generation = this.selectionGeneration;
        const workingBefore = this.WorkingVersion;
        const pagesLoaded = await this.loadPages();
        const page = this.Pages.find((p) => UUIDsEqual(p.ID, pageID)) ?? null;
        if (this.isStale(generation, pageID)) {
            return 'superseded';
        }
        if (!pagesLoaded || !page) {
            return 'failed';
        }
        const loaded = await this.loadVersions(page.ID, generation);
        if (this.isStale(generation, page.ID)) {
            return 'superseded';
        }
        if (!loaded.Ok) {
            return 'failed';
        }
        this.SelectedPage = page;
        this.Versions = this.mergeFreshVersions(loaded.Versions, this.WorkingVersion === workingBefore && !this.IsSaving);
        this.settleUncertainVersions(page.ID, loaded.Versions);
        this.notifyStateChange();
        return 'reloaded';
    }

    /**
     * The fresh version list, with the working version handled: adopted as the fresh copy when
     * `adoptFresh`, otherwise kept as the in-memory entity (a save landed while the list loaded).
     */
    private mergeFreshVersions(fresh: MJPageVersionEntity[], adoptFresh: boolean): MJPageVersionEntity[] {
        const working = this.WorkingVersion;
        if (!working) {
            return fresh;
        }
        const freshWorking = fresh.find((v) => UUIDsEqual(v.ID, working.ID)) ?? null;
        if (freshWorking && adoptFresh) {
            this.WorkingVersion = freshWorking;
            this.lastPersistedSpecJSON = freshWorking.SpecJSON;
            return fresh;
        }
        return freshWorking ? fresh.map((v) => (v === freshWorking ? working : v)) : [working, ...fresh];
    }

    // ── Publication settlement (host-run publishes, whatever page is showing) ────────────────

    /**
     * Called by the host whenever ANY publish finishes — success or failure, whichever page and
     * version the workspace shows now. Flags the version as publish-uncertain (saves onto its cached
     * Draft entity are refused until a fresh read confirms its status), then refreshes what it can:
     * the selected page reloads (beneath unsaved edits when there are any); another page is marked
     * stale and the page list reloads, so selecting it later reads it fresh.
     */
    public async NotifyPublicationSettled(notice: PagePublicationSettledNotice): Promise<PagePublicationSettledResult> {
        this.markPublicationUncertain(notice);
        this.notifyStateChange();
        if (!UUIDsEqual(this.SelectedPage?.ID ?? null, notice.PageID)) {
            this.stalePages.Add(notice.PageID);
            await this.loadPages(); // refresh the rows (status, live version); the selection is untouched
            return { Refreshed: false, HeldByUnsavedChanges: false };
        }
        if (this.IsDirty) {
            const outcome = await this.reloadPageUnderEdits(notice.PageID);
            return { Refreshed: outcome === 'reloaded', HeldByUnsavedChanges: true };
        }
        const refreshed = await this.Refresh();
        return { Refreshed: refreshed.Changed, HeldByUnsavedChanges: refreshed.Reason === 'unsaved_changes' };
    }

    private markPublicationUncertain(notice: PagePublicationSettledNotice): void {
        const expectPublished = notice.Outcome === 'published' || notice.Outcome === 'reconciliation-required';
        const prior = this.uncertainVersions.Get(notice.VersionID);
        this.uncertainVersions.Set(notice.VersionID, { PageID: notice.PageID, ExpectPublished: expectPublished || (prior?.ExpectPublished ?? false) });
    }

    /**
     * Clears the publish-uncertain flag of every version of `pageID` whose persisted state the fresh
     * read confirms. A flag stays when the version is missing from the read, when a publish left it
     * Published but the read still says Draft (a stale read), or when the editor holds an older
     * in-memory entity of it than the one just read.
     */
    private settleUncertainVersions(pageID: string, fresh: MJPageVersionEntity[]): void {
        const freshByID = IndexByUUID(fresh);
        for (const [versionID, state] of [...this.uncertainVersions]) {
            const read = UUIDsEqual(state.PageID, pageID) ? freshByID.Get(versionID) : undefined;
            if (!read || (state.ExpectPublished && read.Status === 'Draft')) {
                continue;
            }
            const working = this.WorkingVersion;
            if (working && UUIDsEqual(working.ID, versionID) && working !== read) {
                continue;
            }
            this.uncertainVersions.Delete(versionID);
        }
        this.stalePages.Delete(pageID);
    }

    // ── New page ──────────────────────────────────────────────────────────────────────────────

    /**
     * Opens the inline "new page" form. The form lives in the page-list rail, so a collapsed rail is
     * expanded (and that choice persisted) first — otherwise the action would do nothing visible.
     */
    public StartNewPage(): void {
        if (this.layout.RailCollapsed) {
            this.updateLayout({ RailCollapsed: false });
        }
        this.focusNewPageNameOnRender = true;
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

    public OnPasswordChangeRequested(args: PagePasswordChangeRequestedEventArgs): void {
        this.PasswordChangeRequested.emit(args);
    }

    /** Applies a host-completed password change to the cached page list without discarding unsaved spec edits. */
    public ApplyPasswordOutcome(outcome: PagePasswordChangeOutcome): void {
        this.LastPasswordOutcome = outcome;
        if (outcome.Success) {
            const page = this.Pages.find((p) => UUIDsEqual(p.ID, outcome.PageID));
            if (page) {
                if (outcome.IsPasswordProtected !== undefined) {
                    page.IsPasswordProtected = outcome.IsPasswordProtected;
                }
                if (outcome.PasswordHint !== undefined) {
                    page.PasswordHint = outcome.PasswordHint;
                }
                if (outcome.PasswordUpdatedAt !== undefined) {
                    page.PasswordUpdatedAt = outcome.PasswordUpdatedAt ? new Date(outcome.PasswordUpdatedAt) : null;
                }
            }
        }
        this.cdr.markForCheck();
    }

    // ── Resizable layout (rail width, composer / preview split, collapsible panes) ───────────

    /** Page-list rail width in px (clamped to the rail splitter's bounds). */
    public get RailWidthPx(): number {
        return this.layout.RailWidthPx;
    }

    /** Composer share of the compose area, 0..1 (clamped to the composer splitter's bounds). */
    public get ComposerSplitRatio(): number {
        return this.layout.ComposerSplitRatio;
    }

    /** True when the page-list rail is hidden. */
    public get RailCollapsed(): boolean {
        return this.layout.RailCollapsed;
    }

    /** True when the preview pane is hidden (the composer takes the full width). */
    public get PreviewCollapsed(): boolean {
        return this.layout.PreviewCollapsed;
    }

    /** DOM id of the page-list rail (the rail toggle / splitter `aria-controls` target), unique per instance. */
    public readonly RailId = `pw-rail-${++nextWorkspaceInstanceId}`;
    /** DOM id of the preview pane (the preview toggle / splitter `aria-controls` target). */
    public readonly PreviewId = `${this.RailId}-preview`;

    /** True while a splitter is being dragged (the template disables iframe hit-testing meanwhile). */
    public get IsResizing(): boolean {
        return this.activeDrag !== null;
    }

    /** Bounds / default / keyboard step of `splitter`, for the separator's `aria-value*` attributes. */
    public SplitterBounds(splitter: PagesWorkspaceSplitter): SplitterBounds {
        return GetSplitterBounds(splitter);
    }

    /** Current value of `splitter` (rail: px, composer: ratio). */
    public SplitterValue(splitter: PagesWorkspaceSplitter): number {
        return splitter === 'rail' ? this.layout.RailWidthPx : this.layout.ComposerSplitRatio;
    }

    /** `aria-valuenow/min/max` for `splitter`: rail in px, composer as a whole percentage. */
    public SplitterAriaValue(splitter: PagesWorkspaceSplitter, which: 'now' | 'min' | 'max'): number {
        const bounds = GetSplitterBounds(splitter);
        const value = which === 'now' ? this.SplitterValue(splitter) : which === 'min' ? bounds.Min : bounds.Max;
        return splitter === 'rail' ? value : Math.round(value * PERCENT);
    }

    /** Shows / hides the page-list rail and persists the choice. */
    public ToggleRail(): void {
        this.updateLayout({ RailCollapsed: !this.layout.RailCollapsed });
    }

    /** Shows / hides the preview pane and persists the choice. */
    public TogglePreview(): void {
        this.updateLayout({ PreviewCollapsed: !this.layout.PreviewCollapsed });
    }

    /** Sets `splitter` to `value` (clamped) and persists it. */
    public SetSplitterValue(splitter: PagesWorkspaceSplitter, value: number): void {
        this.updateLayout(layoutPatchFor(splitter, ClampSplitterValue(splitter, value)));
    }

    /** Double-click on a splitter: back to its default, persisted. */
    public ResetSplitter(splitter: PagesWorkspaceSplitter): void {
        this.SetSplitterValue(splitter, GetSplitterBounds(splitter).Default);
    }

    /** Keyboard on a focused splitter: ArrowLeft / ArrowRight step, Home / End jump to the bounds. */
    public OnSplitterKeydown(event: KeyboardEvent, splitter: PagesWorkspaceSplitter): void {
        const target = this.keyTarget(event.key, splitter);
        if (target === null) return;
        event.preventDefault();
        this.SetSplitterValue(splitter, target);
    }

    /**
     * Starts a pointer drag on a splitter handle. `track` is the element the composer ratio divides
     * (its width converts pointer px into ratio); window listeners live only for the drag's duration.
     */
    public OnSplitterPointerDown(event: PointerEvent, splitter: PagesWorkspaceSplitter, track: HTMLElement | null = null): void {
        if (event.button !== 0) return;
        if (this.activeDrag) {
            if (event.pointerId !== this.dragPointerId) return; // a second pointer never hijacks a drag in progress
            this.endSplitterDrag(false); // same pointer pressing again: its release was missed — drop the stale drag
        }
        event.preventDefault();
        const trackWidth = track?.getBoundingClientRect().width ?? 0;
        this.activeDrag = { Splitter: splitter, StartClientX: event.clientX, StartValue: this.SplitterValue(splitter), TrackWidthPx: trackWidth };
        this.dragPointerId = event.pointerId;
        this.capturePointer(event);
        window.addEventListener('pointermove', this.onWindowPointerMove);
        window.addEventListener('pointerup', this.onWindowPointerUp);
        window.addEventListener('pointercancel', this.onWindowPointerUp);
        window.addEventListener('blur', this.onDragInterrupted);
        this.cdr.markForCheck();
    }

    /** True for events from the pointer that started the drag (any pointer when the id is unknown). */
    private isDragPointer(event: PointerEvent): boolean {
        return this.dragPointerId == null || event.pointerId == null || event.pointerId === this.dragPointerId;
    }

    /** Captures the drag's pointer on the splitter handle where supported, and ends the drag if capture is lost. */
    private capturePointer(event: PointerEvent): void {
        const target = event.currentTarget instanceof Element ? event.currentTarget : null;
        if (!target || typeof target.setPointerCapture !== 'function') return;
        try {
            target.setPointerCapture(event.pointerId);
            target.addEventListener('lostpointercapture', this.onDragInterrupted);
            this.dragCaptureTarget = target;
        } catch {
            // Synthetic / already-released pointers cannot be captured — window listeners still track the drag.
        }
    }

    /** Releases pointer capture and its listener (idempotent). */
    private releasePointerCapture(): void {
        const target = this.dragCaptureTarget;
        this.dragCaptureTarget = null;
        if (!target) return;
        target.removeEventListener('lostpointercapture', this.onDragInterrupted);
        if (this.dragPointerId != null && typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(this.dragPointerId)) {
            target.releasePointerCapture(this.dragPointerId);
        }
    }

    private keyTarget(key: string, splitter: PagesWorkspaceSplitter): number | null {
        const bounds = GetSplitterBounds(splitter);
        const current = this.SplitterValue(splitter);
        switch (key) {
            case 'ArrowLeft':
                return StepSplitterValue(splitter, current, -1);
            case 'ArrowRight':
                return StepSplitterValue(splitter, current, 1);
            case 'Home':
                return bounds.Min;
            case 'End':
                return bounds.Max;
            default:
                return null;
        }
    }

    private applyDragMove(clientX: number): void {
        const drag = this.activeDrag;
        if (!drag) return;
        this.layout = { ...this.layout, ...layoutPatchFor(drag.Splitter, DragSplitterValue(drag, clientX)) };
        this.cdr.markForCheck();
    }

    /** Ends any drag: always detaches the window listeners; `persist` saves the final value (not on destroy). */
    private endSplitterDrag(persist: boolean): void {
        if (!this.activeDrag) return;
        this.activeDrag = null;
        this.releasePointerCapture();
        this.dragPointerId = null;
        window.removeEventListener('pointermove', this.onWindowPointerMove);
        window.removeEventListener('pointerup', this.onWindowPointerUp);
        window.removeEventListener('pointercancel', this.onWindowPointerUp);
        window.removeEventListener('blur', this.onDragInterrupted);
        if (persist) {
            this.persistLayout();
        }
        this.cdr.markForCheck();
    }

    private updateLayout(patch: Partial<PagesWorkspaceLayout>): void {
        this.layout = { ...this.layout, ...patch };
        this.persistLayout();
        this.cdr.markForCheck();
    }

    private persistLayout(): void {
        this.writePreference(PAGES_WORKSPACE_LAYOUT_SETTING, SerializePagesWorkspaceLayout(this.layout));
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
        this.layout = ParsePagesWorkspaceLayout(this.readPreference(PAGES_WORKSPACE_LAYOUT_SETTING));
    }

    private readPreference(key: string): string | undefined {
        try {
            return UserInfoEngine.Instance.GetSetting(key);
        } catch {
            return undefined; // engine not configured (embedded/test host): fall back to defaults
        }
    }

    /** Writes any debounced preference change now (teardown can precede the debounce timer). */
    private flushPreferences(): void {
        try {
            UserInfoEngine.Instance.FlushPendingSettings().catch((err: unknown) => {
                LogError(`PagesWorkspace: could not flush preferences: ${err instanceof Error ? err.message : String(err)}`);
            });
        } catch {
            // engine not configured (embedded/test host): nothing was queued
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

/** Ratio → whole-percentage factor for the composer separator's `aria-value*`. */
const PERCENT = 100;

/** The layout field a splitter drives. */
function layoutPatchFor(splitter: PagesWorkspaceSplitter, value: number): Partial<PagesWorkspaceLayout> {
    return splitter === 'rail' ? { RailWidthPx: value } : { ComposerSplitRatio: value };
}

/** The panel / variant part of a host navigation, with only the parts the host actually set. */
function stagedHostView(nav: PagesWorkspaceHostNavigation): Pick<PendingWorkspaceNavigation, 'Panel' | 'PreviewVariantKey'> {
    const staged: Pick<PendingWorkspaceNavigation, 'Panel' | 'PreviewVariantKey'> = {};
    if (nav.Panel && IsPagesWorkspacePanel(nav.Panel)) {
        staged.Panel = nav.Panel;
    }
    if (nav.PreviewVariantKey !== undefined) {
        staged.PreviewVariantKey = nav.PreviewVariantKey || null;
    }
    return staged;
}
