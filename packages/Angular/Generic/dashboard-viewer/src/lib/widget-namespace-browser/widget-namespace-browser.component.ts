import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    HostListener,
    Input,
    OnDestroy,
    Output,
    ViewChild,
    inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { WidgetSurface } from '@memberjunction/interactive-component-types';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    ResolveUserInfoStore,
    type WidgetDiscoveryMetadata,
} from '../models/widget-discovery';
import {
    BuildNamespaceBreadcrumbs,
    BuildWidgetBrowserEntries,
    BuildWidgetNamespaceTree,
    CollectNamespaceTreeEntries,
    FilterEntriesLocally,
    FindNamespaceTreeNode,
    FlattenVisibleTreeNodes,
    IsWidgetIdInSet,
    MatchesKindFilter,
    MatchesSurfaceFilter,
    RunHybridWidgetSearch,
    WIDGET_NAMESPACE_ALL_KEY,
    type HybridWidgetSearchResult,
    type WidgetBrowserDataViewItem,
    type WidgetBrowserEntry,
    type WidgetBrowserItemKind,
    type WidgetNamespaceApplicationMeta,
    type WidgetNamespaceGroupMode,
    type WidgetNamespaceTreeNode,
    type WidgetSearchMatchMeta,
} from '../models/widget-namespace-tree';

/** Layout presentation of `<mj-widget-namespace-browser>`. */
export type WidgetNamespaceBrowserMode = 'dialog' | 'palette';

/** Hidden default section descriptor surfaced as a restore strip (e.g. Home's hidden sections). */
export interface WidgetBrowserHiddenSection {
    PlacementId: string;
    Title: string;
}

/** UserInfoEngine setting key storing the user's preferred `By Namespace` vs `By App` tree mode. */
export const WIDGET_BROWSER_GROUP_BY_SETTING_KEY = 'mj.widget-browser.group-by';

/** UserInfoEngine setting key storing the user's pinned palette widget IDs. */
export const WIDGET_BROWSER_PINNED_SETTING_KEY = 'mj.widget-browser.pinned-parts';

/** UserInfoEngine setting key storing the user's recently added palette widget IDs. */
export const WIDGET_BROWSER_RECENT_SETTING_KEY = 'mj.widget-browser.recent-parts';

/** Available widget surfaces shown in the surface filter dropdown. */
const SURFACE_OPTIONS: ReadonlyArray<{ Value: WidgetSurface | 'all'; Label: string }> = [
    { Value: 'all', Label: 'Surface: All' },
    { Value: 'home', Label: 'Surface: Home' },
    { Value: 'dashboard', Label: 'Surface: Dashboard' },
    { Value: 'tray', Label: 'Surface: Tray' },
    { Value: 'desktop-widget', Label: 'Surface: Desktop' },
    { Value: 'companion', Label: 'Surface: Companion' },
];

/** Available execution-mode options shown in the mode filter dropdown. */
const KIND_OPTIONS: ReadonlyArray<{ Value: WidgetBrowserItemKind | 'all'; Label: string }> = [
    { Value: 'all', Label: 'Mode: All' },
    { Value: 'compiled-angular', Label: 'Mode: Compiled' },
    { Value: 'runtime-spec', Label: 'Mode: Runtime' },
    { Value: 'data-view', Label: 'Mode: Data & Views' },
];

/**
 * Reusable L2 Generic Namespace-aware Widget Picker (`mode="dialog"`) and
 * Dashboard Studio Left-Rail Palette (`mode="palette"`).
 *
 * - Option A desktop layout: hierarchical `/` namespace tree sidebar + clickable
 *   breadcrumbs + hybrid semantic search + inspector preview pane.
 * - Option B responsive fallback: collapses sidebar below `CompactBreakpointPx` (640px)
 *   into compact root pills + contextual sub-namespace drill-down strip.
 * - Strictly L2 Generic: zero `@angular/router` or Explorer imports; persists preferences
 *   (`By Namespace` vs `By App`, pinned/recent palette hints) exclusively via `UserInfoEngine`.
 */
@Component({
    standalone: true,
    selector: 'mj-widget-namespace-browser',
    imports: [FormsModule, MJButtonDirective],
    templateUrl: './widget-namespace-browser.component.html',
    styleUrls: ['./widget-namespace-browser.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WidgetNamespaceBrowserComponent extends BaseAngularComponent implements AfterViewInit, OnDestroy {
    private static readonly SEMANTIC_DEBOUNCE_MS = 220; // Debounce window before issuing remote Provider.SearchEntity() so keystrokes stay instant
    private static readonly DEFAULT_COMPACT_BREAKPOINT_PX = 640; // Breakpoint where Option A sidebar collapses into Option B drill-down pills
    private static readonly RECENT_HISTORY_DISPLAY_SLOTS = 5; // Compact Pinned & Recent section in the 280px palette rail
    private static readonly GRID_PREVIEW_COLUMNS = 12; // Standard 12-column Card Grid footprint preview in inspector

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly hostEl = inject(ElementRef<HTMLElement>);

    @ViewChild('searchInput') private searchInputRef?: ElementRef<HTMLInputElement>;
    @ViewChild('treeContainer') private treeContainerRef?: ElementRef<HTMLElement>;

    // ── Inputs (getter/setter pattern per MJ Angular guidelines) ──
    private _mode: WidgetNamespaceBrowserMode = 'dialog';
    @Input()
    set Mode(value: WidgetNamespaceBrowserMode) {
        if (value !== this._mode) {
            this._mode = value;
            this.cdr.markForCheck();
        }
    }
    get Mode(): WidgetNamespaceBrowserMode {
        return this._mode;
    }

    @Input() Title = 'Part Gallery';

    private _widgets: readonly WidgetDiscoveryMetadata[] = [];
    @Input()
    set Widgets(value: readonly WidgetDiscoveryMetadata[] | null | undefined) {
        this._widgets = value ?? [];
        this.rebuildEntriesAndState();
    }
    get Widgets(): readonly WidgetDiscoveryMetadata[] {
        return this._widgets;
    }

    private _dataViews: readonly WidgetBrowserDataViewItem[] = [];
    @Input()
    set DataViews(value: readonly WidgetBrowserDataViewItem[] | null | undefined) {
        this._dataViews = value ?? [];
        this.rebuildEntriesAndState();
    }
    get DataViews(): readonly WidgetBrowserDataViewItem[] {
        return this._dataViews;
    }

    @Input() Loading = false;

    private _addedIdSet = new Set<string>();
    @Input()
    set AddedWidgetIds(value: ReadonlySet<string> | readonly string[] | null | undefined) {
        const next = new Set<string>();
        if (value) {
            for (const id of value) {
                const clean = id?.trim().toLowerCase();
                if (clean) next.add(clean);
            }
        }
        this._addedIdSet = next;
        this.cdr.markForCheck();
    }

    /** When true (Home), clicking an already-added card button emits `WidgetRemoved`; when false (DashboardEditor), emits `WidgetAdded` to add another instance. */
    @Input() AllowRemoveAdded = false;

    private _surfaceFilter: WidgetSurface | 'all' = 'all';
    @Input()
    set SurfaceFilter(value: WidgetSurface | 'all') {
        const normalized = value || 'all';
        if (normalized !== this._surfaceFilter) {
            this._surfaceFilter = normalized;
            if (this.viewInitialized) {
                this.recomputeView();
            }
        }
    }
    get SurfaceFilter(): WidgetSurface | 'all' {
        return this._surfaceFilter;
    }

    @Input() ShowSurfaceFilter = true;
    @Input() ShowCloseButton = true;
    @Input() ShowInspector = true;
    @Input() EnableDrag = false;
    @Input() EnableSemanticSearch = true;
    @Input() HiddenSections: readonly WidgetBrowserHiddenSection[] = [];
    @Input() CompactBreakpointPx = WidgetNamespaceBrowserComponent.DEFAULT_COMPACT_BREAKPOINT_PX;

    private _forceCompact: boolean | null = null;
    /** Optional override for Option B compact mode (null = auto via ResizeObserver below `CompactBreakpointPx`). */
    @Input()
    set ForceCompact(value: boolean | null) {
        if (value !== this._forceCompact) {
            this._forceCompact = value;
            this.updateCompactState();
            this.cdr.markForCheck();
        }
    }
    get ForceCompact(): boolean | null {
        return this._forceCompact;
    }

    // ── Outputs ────────────────────────────────────────────────
    @Output() WidgetAdded = new EventEmitter<WidgetDiscoveryMetadata>();
    @Output() WidgetRemoved = new EventEmitter<WidgetDiscoveryMetadata>();
    @Output() DataViewAdded = new EventEmitter<WidgetBrowserDataViewItem>();
    @Output() HiddenSectionRestored = new EventEmitter<string>();
    @Output() CloseRequested = new EventEmitter<void>();
    @Output() CollapsePaletteRequested = new EventEmitter<void>();

    // ── Public Template State (PascalCase) ─────────────────────
    public readonly SurfaceOptions = SURFACE_OPTIONS;
    public readonly KindOptions = KIND_OPTIONS;
    public readonly GridPreviewSlots: readonly number[] = Array.from(
        { length: WidgetNamespaceBrowserComponent.GRID_PREVIEW_COLUMNS },
        (_, i) => i + 1,
    );
    public readonly AllNodeKey = WIDGET_NAMESPACE_ALL_KEY;

    public SearchQuery = '';
    public KindFilter: WidgetBrowserItemKind | 'all' = 'all';
    public GroupBy: WidgetNamespaceGroupMode = 'namespace';
    public FoldTrailingWidgets = true;
    public HybridSearchEnabled = true;
    public IsSemanticSearching = false;
    public SemanticHitCount = 0;
    public LexicalHitCount = 0;
    public UsedRemoteSemantic = false;
    public IsCompactViewport = false;
    public SelectedNodeKey: string = WIDGET_NAMESPACE_ALL_KEY;
    public FocusedTreeKey: string = WIDGET_NAMESPACE_ALL_KEY;
    public SelectedEntryId: string | null = null;
    public PaletteExpandAll = false;

    public RootNode: WidgetNamespaceTreeNode = BuildWidgetNamespaceTree([]);
    public VisibleTreeNodes: WidgetNamespaceTreeNode[] = [];
    public Breadcrumbs: WidgetNamespaceTreeNode[] = [];
    public VisibleEntries: WidgetBrowserEntry[] = [];
    public SelectedEntry: WidgetBrowserEntry | null = null;
    public DrillDownParentNode: WidgetNamespaceTreeNode | null = null;
    public ActiveRootKey: string = WIDGET_NAMESPACE_ALL_KEY;
    public PinnedAndRecentEntries: WidgetBrowserEntry[] = [];
    public MatchMetaById: ReadonlyMap<string, WidgetSearchMatchMeta> = new Map<string, WidgetSearchMatchMeta>();

    // ── Private State (camelCase) ──────────────────────────────
    private allEntries: WidgetBrowserEntry[] = [];
    private expandedKeys = new Set<string>(['mj']);
    private pinnedIds: string[] = [];
    private recentIds: string[] = [];
    private remoteSearchResult: HybridWidgetSearchResult | null = null;
    private semanticDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private searchRequestSeq = 0;
    private resizeObserver: ResizeObserver | null = null;
    private measuredWidth = 0;
    private viewInitialized = false;
    private destroyed = false;

    // ── Lifecycle ──────────────────────────────────────────────
    ngAfterViewInit(): void {
        this.viewInitialized = true;
        this.initResizeObserver();
        void this.loadPersistedPreferences();
        this.rebuildEntriesAndState();
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.clearSemanticTimer();
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
    }

    // ── Keyboard Shortcuts ─────────────────────────────────────
    @HostListener('keydown', ['$event'])
    public OnHostKeydown(event: KeyboardEvent): void {
        if (event.key === 'Escape' && this.Mode === 'dialog') {
            event.stopPropagation();
            this.CloseRequested.emit();
            return;
        }
        if (
            event.key === '/'
            && this.Mode === 'dialog'
            && !isTextInputElement(event.target)
        ) {
            event.preventDefault();
            this.searchInputRef?.nativeElement?.focus();
        }
    }

    // ── Public Actions (Template Bindings) ─────────────────────
    public OnSearchInput(rawValue: string): void {
        this.SearchQuery = rawValue;
        this.remoteSearchResult = null;
        this.clearSemanticTimer();
        this.recomputeView();

        const trimmed = rawValue.trim();
        if (!trimmed || !this.EnableSemanticSearch || !this.HybridSearchEnabled) {
            this.IsSemanticSearching = false;
            this.cdr.markForCheck();
            return;
        }

        const seq = ++this.searchRequestSeq;
        this.IsSemanticSearching = true;
        this.cdr.markForCheck();

        this.semanticDebounceTimer = setTimeout(() => {
            void this.executeRemoteHybridSearch(trimmed, seq);
        }, WidgetNamespaceBrowserComponent.SEMANTIC_DEBOUNCE_MS);
    }

    public ClearSearch(): void {
        this.OnSearchInput('');
        this.searchInputRef?.nativeElement?.focus();
    }

    public ToggleHybridSearch(): void {
        this.HybridSearchEnabled = !this.HybridSearchEnabled;
        if (this.SearchQuery.trim()) {
            this.OnSearchInput(this.SearchQuery);
        } else {
            this.cdr.markForCheck();
        }
    }

    public OnSurfaceFilterChange(value: string): void {
        this._surfaceFilter = (value as WidgetSurface | 'all') || 'all';
        this.recomputeView();
    }

    public OnKindFilterChange(value: string): void {
        this.KindFilter = (value as WidgetBrowserItemKind | 'all') || 'all';
        this.recomputeView();
    }

    public OnFoldWidgetsChange(checked: boolean): void {
        this.FoldTrailingWidgets = checked;
        this.SelectedNodeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.FocusedTreeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.recomputeView();
    }

    public SetGroupBy(mode: WidgetNamespaceGroupMode): void {
        if (this.GroupBy === mode) return;
        this.GroupBy = mode;
        this.SelectedNodeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.FocusedTreeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.persistSetting(WIDGET_BROWSER_GROUP_BY_SETTING_KEY, mode);
        this.recomputeView();
    }

    public ResetFilters(): void {
        this.SearchQuery = '';
        this._surfaceFilter = 'all';
        this.KindFilter = 'all';
        this.SelectedNodeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.FocusedTreeKey = WIDGET_NAMESPACE_ALL_KEY;
        this.remoteSearchResult = null;
        this.IsSemanticSearching = false;
        this.clearSemanticTimer();
        this.recomputeView();
    }

    public SelectTreeNode(nodeKey: string): void {
        this.SelectedNodeKey = nodeKey;
        this.FocusedTreeKey = nodeKey;
        if (nodeKey !== WIDGET_NAMESPACE_ALL_KEY) {
            this.expandedKeys.add(nodeKey);
        }
        this.recomputeView();
    }

    public ToggleTreeNodeExpand(nodeKey: string, event?: Event): void {
        event?.stopPropagation();
        if (nodeKey === WIDGET_NAMESPACE_ALL_KEY) return;
        if (this.expandedKeys.has(nodeKey)) {
            this.expandedKeys.delete(nodeKey);
        } else {
            this.expandedKeys.add(nodeKey);
        }
        this.recomputeVisibleTreeNodes();
        this.cdr.markForCheck();
    }

    public IsTreeNodeExpanded(node: WidgetNamespaceTreeNode): boolean {
        if (node.Key === WIDGET_NAMESPACE_ALL_KEY) return true;
        if (this.SearchQuery.trim().length > 0 || this.PaletteExpandAll) return true;
        return this.expandedKeys.has(node.Key);
    }

    public TogglePaletteExpandAll(): void {
        this.PaletteExpandAll = !this.PaletteExpandAll;
        if (this.PaletteExpandAll) {
            this.expandAllBranches(this.RootNode);
        } else {
            this.expandedKeys = new Set<string>(['mj']);
        }
        this.recomputeVisibleTreeNodes();
        this.cdr.markForCheck();
    }

    public OnTreeKeydown(event: KeyboardEvent, node: WidgetNamespaceTreeNode, index: number): void {
        const nodes = this.VisibleTreeNodes;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            const next = nodes[index + 1];
            if (next) this.focusTreeNodeKey(next.Key);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            const prev = nodes[index - 1];
            if (prev) this.focusTreeNodeKey(prev.Key);
        } else if (event.key === 'Home') {
            event.preventDefault();
            if (nodes[0]) this.focusTreeNodeKey(nodes[0].Key);
        } else if (event.key === 'End') {
            event.preventDefault();
            const last = nodes[nodes.length - 1];
            if (last) this.focusTreeNodeKey(last.Key);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            if (node.HasChildren) {
                if (!this.IsTreeNodeExpanded(node)) {
                    this.expandedKeys.add(node.Key);
                    this.recomputeVisibleTreeNodes();
                    this.cdr.markForCheck();
                } else if (node.Children[0]) {
                    this.focusTreeNodeKey(node.Children[0].Key);
                }
            }
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            if (node.HasChildren && this.IsTreeNodeExpanded(node) && node.Key !== WIDGET_NAMESPACE_ALL_KEY) {
                this.expandedKeys.delete(node.Key);
                this.recomputeVisibleTreeNodes();
                this.cdr.markForCheck();
            } else if (node.Depth > 1) {
                const parentKey = node.KeyPath.slice(0, -1).join('/');
                this.focusTreeNodeKey(parentKey);
            } else if (node.Depth === 1) {
                this.focusTreeNodeKey(WIDGET_NAMESPACE_ALL_KEY);
            }
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.SelectTreeNode(node.Key);
            this.focusTreeNodeKey(node.Key);
        }
    }

    public SelectEntry(entry: WidgetBrowserEntry): void {
        this.SelectedEntryId = entry.Id;
        this.SelectedEntry = entry;
        this.cdr.markForCheck();
    }

    public OnPrimaryActionClick(entry: WidgetBrowserEntry, event?: Event): void {
        event?.stopPropagation();
        if (entry.Kind === 'data-view' && entry.DataView) {
            this.recordRecentEntry(entry.Id);
            this.DataViewAdded.emit(entry.DataView);
            return;
        }
        if (!entry.Widget) return;

        if (this.IsEntryAdded(entry) && this.AllowRemoveAdded) {
            this.WidgetRemoved.emit(entry.Widget);
            return;
        }

        this.recordRecentEntry(entry.Id);
        this.WidgetAdded.emit(entry.Widget);
    }

    public OnPaletteLeafDragStart(event: DragEvent, entry: WidgetBrowserEntry): void {
        if (!this.EnableDrag || !event.dataTransfer) return;
        if (entry.Kind === 'data-view') {
            event.preventDefault();
            return;
        }
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('application/x-mj-widget-id', entry.Id);
        event.dataTransfer.setData('text/plain', entry.Id);
    }

    public TogglePinEntry(entry: WidgetBrowserEntry, event: Event): void {
        event.stopPropagation();
        const normalized = entry.Id.toLowerCase();
        const exists = this.pinnedIds.some(id => id.toLowerCase() === normalized);
        if (exists) {
            this.pinnedIds = this.pinnedIds.filter(id => id.toLowerCase() !== normalized);
        } else {
            this.pinnedIds = [entry.Id, ...this.pinnedIds];
        }
        this.persistSetting(WIDGET_BROWSER_PINNED_SETTING_KEY, JSON.stringify(this.pinnedIds));
        this.recomputePinnedAndRecent();
        this.cdr.markForCheck();
    }

    public IsEntryPinned(entry: WidgetBrowserEntry): boolean {
        const normalized = entry.Id.toLowerCase();
        return this.pinnedIds.some(id => id.toLowerCase() === normalized);
    }

    public IsEntryAdded(entry: WidgetBrowserEntry): boolean {
        if (entry.Kind === 'data-view') return false;
        return IsWidgetIdInSet(entry.Id, this._addedIdSet);
    }

    public GetMatchMeta(entry: WidgetBrowserEntry): WidgetSearchMatchMeta | null {
        if (!this.SearchQuery.trim()) return null;
        return this.MatchMetaById.get(entry.Id) ?? null;
    }

    public GetKindLabel(kind: WidgetBrowserItemKind): string {
        if (kind === 'compiled-angular') return 'Compiled';
        if (kind === 'runtime-spec') return 'Runtime';
        return 'Built-in';
    }

    public ReadInputValue(event: Event): string {
        return (event.target as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';
    }

    public ReadCheckboxValue(event: Event): boolean {
        return (event.target as HTMLInputElement | null)?.checked ?? true;
    }

    // ── Private Helpers ────────────────────────────────────────
    private initResizeObserver(): void {
        if (typeof ResizeObserver === 'undefined') {
            this.updateCompactState();
            return;
        }
        this.resizeObserver = new ResizeObserver(entries => {
            const width = entries[0]?.contentRect.width ?? 0;
            if (width !== this.measuredWidth) {
                this.measuredWidth = width;
                this.updateCompactState();
                this.cdr.markForCheck();
            }
        });
        this.resizeObserver.observe(this.hostEl.nativeElement);
        this.measuredWidth = this.hostEl.nativeElement.getBoundingClientRect().width;
        this.updateCompactState();
    }

    private updateCompactState(): void {
        if (this._forceCompact !== null) {
            this.IsCompactViewport = this._forceCompact;
            return;
        }
        this.IsCompactViewport = this.measuredWidth > 0 && this.measuredWidth < this.CompactBreakpointPx;
    }

    private async loadPersistedPreferences(): Promise<void> {
        try {
            const store = ResolveUserInfoStore(this.ProviderToUse);
            if (!store) return;
            const user = this.ProviderToUse?.CurrentUser;
            if (user) {
                await store.Config(false, user, this.ProviderToUse);
            }
            if (this.destroyed) return;

            const savedGroupBy = store.GetSetting(WIDGET_BROWSER_GROUP_BY_SETTING_KEY);
            if (savedGroupBy === 'namespace' || savedGroupBy === 'app') {
                this.GroupBy = savedGroupBy;
            }

            this.pinnedIds = parseStringArraySetting(store.GetSetting(WIDGET_BROWSER_PINNED_SETTING_KEY));
            this.recentIds = parseStringArraySetting(store.GetSetting(WIDGET_BROWSER_RECENT_SETTING_KEY));
            this.recomputeView();
        } catch {
            // Unloaded or stripped provider in tests -> use clean defaults
        }
    }

    private persistSetting(key: string, value: string): void {
        try {
            const provider = this.ProviderToUse;
            const store = ResolveUserInfoStore(provider);
            const user = provider?.CurrentUser;
            if (!store || !user || typeof provider.GetEntityObject !== 'function') return;
            store.SetSettingDebounced(key, value, user);
        } catch {
            // Non-fatal preference persistence error
        }
    }

    private recordRecentEntry(entryId: string): void {
        const normalized = entryId.toLowerCase();
        const withoutDup = this.recentIds.filter(id => id.toLowerCase() !== normalized);
        this.recentIds = [entryId, ...withoutDup].slice(0, WidgetNamespaceBrowserComponent.RECENT_HISTORY_DISPLAY_SLOTS);
        this.persistSetting(WIDGET_BROWSER_RECENT_SETTING_KEY, JSON.stringify(this.recentIds));
        this.recomputePinnedAndRecent();
    }

    private rebuildEntriesAndState(): void {
        this.allEntries = BuildWidgetBrowserEntries(this._widgets, this._dataViews);
        if (this.SearchQuery.trim() && this.EnableSemanticSearch && this.HybridSearchEnabled) {
            this.remoteSearchResult = null;
        }
        this.recomputeView();
    }

    private async executeRemoteHybridSearch(query: string, seq: number): Promise<void> {
        const preFiltered = this.applySurfaceAndKindFilters(this.allEntries);
        const result = await RunHybridWidgetSearch(preFiltered, query, {
            Provider: this.ProviderToUse,
            EnableSemantic: this.EnableSemanticSearch && this.HybridSearchEnabled,
        });
        if (this.destroyed || seq !== this.searchRequestSeq) return;
        this.remoteSearchResult = result;
        this.IsSemanticSearching = false;
        this.SelectedEntryId = null;
        this.recomputeView();
    }

    private applySurfaceAndKindFilters(entries: readonly WidgetBrowserEntry[]): WidgetBrowserEntry[] {
        return entries.filter(e =>
            MatchesSurfaceFilter(e, this._surfaceFilter)
            && MatchesKindFilter(e, this.KindFilter),
        );
    }

    private resolveApplicationMetadata(): WidgetNamespaceApplicationMeta[] {
        const apps = this.ProviderToUse?.Applications;
        if (!Array.isArray(apps) || apps.length === 0) return [];
        return apps.map(app => ({
            ID: app.ID,
            Name: app.Name,
            Icon: app.Icon,
            Color: app.Color,
            Description: app.Description,
        }));
    }

    private recomputeView(): void {
        const preFiltered = this.applySurfaceAndKindFilters(this.allEntries);
        const trimmedQuery = this.SearchQuery.trim();

        let searchEntries: WidgetBrowserEntry[];
        if (!trimmedQuery) {
            searchEntries = preFiltered;
            this.MatchMetaById = new Map<string, WidgetSearchMatchMeta>();
            this.SemanticHitCount = 0;
            this.LexicalHitCount = 0;
            this.UsedRemoteSemantic = false;
        } else if (this.remoteSearchResult && this.HybridSearchEnabled && this.EnableSemanticSearch) {
            // Intersect remote result with current surface/kind filters
            const allowedIds = new Set(preFiltered.map(e => e.Id));
            searchEntries = this.remoteSearchResult.Entries.filter(e => allowedIds.has(e.Id));
            this.MatchMetaById = this.remoteSearchResult.MatchMap;
            this.SemanticHitCount = this.remoteSearchResult.SemanticHitCount;
            this.LexicalHitCount = this.remoteSearchResult.LexicalHitCount;
            this.UsedRemoteSemantic = this.remoteSearchResult.UsedRemoteSemantic;
        } else {
            const local = FilterEntriesLocally(preFiltered, trimmedQuery);
            searchEntries = local.Entries;
            this.MatchMetaById = local.MatchMap;
            this.SemanticHitCount = 0;
            this.LexicalHitCount = local.Entries.length;
            this.UsedRemoteSemantic = false;
        }

        this.RootNode = BuildWidgetNamespaceTree(searchEntries, {
            GroupBy: this.GroupBy,
            FoldTrailingWidgets: this.FoldTrailingWidgets,
            Applications: this.resolveApplicationMetadata(),
        });

        let activeNode = FindNamespaceTreeNode(this.RootNode, this.SelectedNodeKey);
        if (!activeNode) {
            this.SelectedNodeKey = WIDGET_NAMESPACE_ALL_KEY;
            activeNode = this.RootNode;
        }

        this.Breadcrumbs = BuildNamespaceBreadcrumbs(this.RootNode, this.SelectedNodeKey);
        this.ActiveRootKey = this.SelectedNodeKey === WIDGET_NAMESPACE_ALL_KEY
            ? WIDGET_NAMESPACE_ALL_KEY
            : this.SelectedNodeKey.split('/')[0];

        this.DrillDownParentNode = this.resolveDrillDownParent(activeNode);

        if (this.SelectedNodeKey === WIDGET_NAMESPACE_ALL_KEY) {
            this.VisibleEntries = searchEntries;
        } else {
            const branchEntries = CollectNamespaceTreeEntries(activeNode);
            if (trimmedQuery) {
                branchEntries.sort((a, b) => (this.MatchMetaById.get(b.Id)?.Score ?? 0) - (this.MatchMetaById.get(a.Id)?.Score ?? 0));
            }
            this.VisibleEntries = branchEntries;
        }

        if (!this.VisibleEntries.some(e => e.Id === this.SelectedEntryId)) {
            this.SelectedEntry = this.VisibleEntries[0] ?? null;
            this.SelectedEntryId = this.SelectedEntry?.Id ?? null;
        } else {
            this.SelectedEntry = this.VisibleEntries.find(e => e.Id === this.SelectedEntryId) ?? null;
        }

        this.recomputeVisibleTreeNodes();
        this.recomputePinnedAndRecent(preFiltered);
        this.cdr.markForCheck();
    }

    private resolveDrillDownParent(activeNode: WidgetNamespaceTreeNode): WidgetNamespaceTreeNode | null {
        if (this.SelectedNodeKey === WIDGET_NAMESPACE_ALL_KEY) return null;
        if (activeNode.HasChildren) return activeNode;
        if (activeNode.Depth > 1) {
            const parentKey = activeNode.KeyPath.slice(0, -1).join('/');
            const parent = FindNamespaceTreeNode(this.RootNode, parentKey);
            return parent && parent.HasChildren ? parent : null;
        }
        return null;
    }

    private recomputeVisibleTreeNodes(): void {
        const expandAll = this.SearchQuery.trim().length > 0 || this.PaletteExpandAll;
        this.VisibleTreeNodes = FlattenVisibleTreeNodes(this.RootNode, this.expandedKeys, expandAll);
        if (!this.VisibleTreeNodes.some(n => n.Key === this.FocusedTreeKey)) {
            this.FocusedTreeKey = this.SelectedNodeKey;
        }
    }

    private recomputePinnedAndRecent(sourceEntries?: readonly WidgetBrowserEntry[]): void {
        const pool = sourceEntries ?? this.applySurfaceAndKindFilters(this.allEntries);
        const byLowerId = new Map<string, WidgetBrowserEntry>();
        for (const entry of pool) {
            byLowerId.set(entry.Id.toLowerCase(), entry);
        }

        const ordered: WidgetBrowserEntry[] = [];
        const seen = new Set<string>();
        for (const id of [...this.pinnedIds, ...this.recentIds]) {
            const lower = id.toLowerCase();
            if (seen.has(lower)) continue;
            const entry = byLowerId.get(lower);
            if (entry) {
                seen.add(lower);
                ordered.push(entry);
            }
            if (ordered.length >= WidgetNamespaceBrowserComponent.RECENT_HISTORY_DISPLAY_SLOTS) break;
        }
        this.PinnedAndRecentEntries = ordered;
    }

    private expandAllBranches(node: WidgetNamespaceTreeNode): void {
        if (node.Key !== WIDGET_NAMESPACE_ALL_KEY && node.HasChildren) {
            this.expandedKeys.add(node.Key);
        }
        for (const child of node.Children) {
            this.expandAllBranches(child);
        }
    }

    private focusTreeNodeKey(nodeKey: string): void {
        this.FocusedTreeKey = nodeKey;
        this.cdr.markForCheck();
        queueMicrotask(() => {
            const container = this.treeContainerRef?.nativeElement;
            if (!container) return;
            const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
            const match = items.find(el => el.dataset['nodeKey'] === nodeKey);
            match?.focus();
        });
    }

    private clearSemanticTimer(): void {
        if (this.semanticDebounceTimer !== null) {
            clearTimeout(this.semanticDebounceTimer);
            this.semanticDebounceTimer = null;
        }
    }
}

function isTextInputElement(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function parseStringArraySetting(raw: string | undefined): string[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    } catch {
        return [];
    }
}
