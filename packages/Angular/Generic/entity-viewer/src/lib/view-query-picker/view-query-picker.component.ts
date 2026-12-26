import { DOCUMENT } from '@angular/common';
import { AnnounceLive, type StructuralDocument } from '@memberjunction/ui-primitives-core/core';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { RunView, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ALL_BUILT_IN_VIEW_TYPE_NAMES,
  ApplyPickerFacetFilters,
  BuildViewQueryPickerItems,
  ExtractFacetOptions,
  FilterAuthorizedQueries,
  FilterAuthorizedUserViews,
  FilterPickerItemsLocally,
  GetResourcePermissionEngineForProvider,
  RunHybridViewQuerySearch,
  type ViewQueryCategoryInput,
  type ViewQueryItemKind,
  type ViewQueryPickerItem,
  type ViewQueryPickerScope,
  type ViewQueryQueryInput,
  type ViewQueryUserViewInput,
  type ViewQueryViewTypeInput,
} from './view-query-discovery.helper';

/** Mode controlling which resource kinds `<mj-view-query-picker>` loads and displays. */
export type ViewQueryPickerMode = 'both' | 'views' | 'queries';

/** Payload emitted when a user selects a view or query in `<mj-view-query-picker>`. */
export interface ViewQueryPickerSelectionEvent {
  Item: ViewQueryPickerItem;
  Kind: ViewQueryItemKind;
  Id: string;
  Name: string;
  EntityName: string;
}

/**
 * Reusable L3A permission-aware hybrid semantic + keyword picker for `MJ: User Views` and
 * `MJ: Queries`.
 *
 * Security contract:
 * - User Views are strictly filtered to owner OR (`IsShared === true` AND approved
 *   `MJ: Resource Permissions` via `ResourcePermissionEngine` with `ResourceType = 'User Views'`)
 *   AND entity `Read` permission (`EntityInfo.GetUserPermisions(currentUser)`).
 * - Queries are strictly filtered to `Status === 'Approved'` (unless `IncludeNonApprovedQueries`
 *   is explicitly enabled for admins) AND `query.UserHasRunPermissions(currentUser)`.
 * - Remote vector search results (`Provider.SearchEntity`) are strictly intersected with the
 *   authorized candidate set before reciprocal-rank fusion (RRF).
 *
 * Accessibility (WCAG 2.1 AA):
 * - Full `role="combobox"` / `role="listbox"` / `role="option"` pattern with keyboard navigation
 *   (`ArrowDown`, `ArrowUp`, `Home`, `End`, `Enter`, `Escape`), `aria-activedescendant`, and a
 *   polite `role="status"` live region announcing result counts.
 */
@Component({
  standalone: false,
  selector: 'mj-view-query-picker',
  templateUrl: './view-query-picker.component.html',
  styleUrls: ['./view-query-picker.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ViewQueryPickerComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private static nextInstanceId = 0;
  private static readonly SEMANTIC_DEBOUNCE_MS = 220; // Debounce window before issuing remote SearchEntity calls

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly doc = inject(DOCUMENT, { optional: true });
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly instanceId = `mj-vqp-${++ViewQueryPickerComponent.nextInstanceId}`;

  public readonly ListboxId = `${this.instanceId}-listbox`;
  public readonly ComboboxId = `${this.instanceId}-combobox`;
  public readonly AllViewTypes = ALL_BUILT_IN_VIEW_TYPE_NAMES;

  // ─── Backing Fields ─────────────────────────────────────────────────────────
  private _mode: ViewQueryPickerMode = 'both';
  private _selectedItemId: string | null = null;
  private _selectedItemKind: ViewQueryItemKind | null = null;
  private _entityFilter = '';
  private _categoryFilter = '';
  private _viewTypeFilter = '';
  private _scopeFilter: ViewQueryPickerScope = 'all';
  private _includeNonApprovedQueries = false;
  private _items: ViewQueryPickerItem[] | null = null;
  private _userViewsSource: ViewQueryUserViewInput[] | null = null;
  private _queriesSource: ViewQueryQueryInput[] | null = null;
  private _viewTypesSource: ViewQueryViewTypeInput[] | null = null;
  private _viewCategoriesSource: ViewQueryCategoryInput[] | null = null;
  private _queryCategoriesSource: ViewQueryCategoryInput[] | null = null;
  private _currentUserOverride: UserInfo | null = null;
  private _isInitialized = false;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private reloadSequence = 0;
  private searchSequence = 0;
  private lastHybridSearchText: string | null = null;
  private lastHybridResultItems: ViewQueryPickerItem[] | null = null;

  // ─── Public State (PascalCase per MJ rules) ─────────────────────────────────
  public SearchText = '';
  public IsOpen = false;
  public IsLoading = false;
  public IsSearchingSemantic = false;
  public LoadError: string | null = null;
  public ActiveOptionIndex = -1;
  public UsedRemoteSemantic = false;

  public AuthorizedItems: ViewQueryPickerItem[] = [];
  public DisplayedItems: ViewQueryPickerItem[] = [];
  public EntityOptions: string[] = [];
  public CategoryOptions: string[] = [];

  // ─── Inputs ─────────────────────────────────────────────────────────────────

  /** Which kinds of items to load: `'both'`, `'views'`, or `'queries'`. */
  @Input()
  get Mode(): ViewQueryPickerMode {
    return this._mode;
  }
  set Mode(value: ViewQueryPickerMode) {
    if (value !== this._mode) {
      this._mode = value;
      this.syncScopeToMode();
      if (this._isInitialized) {
        void this.Reload();
      }
    }
  }

  /** Currently selected view or query ID. */
  @Input()
  get SelectedItemId(): string | null {
    return this._selectedItemId;
  }
  set SelectedItemId(value: string | null) {
    this._selectedItemId = value;
    this.cdr.markForCheck();
  }

  /** Optional kind discriminator when `Mode === 'both'`. */
  @Input()
  get SelectedItemKind(): ViewQueryItemKind | null {
    return this._selectedItemKind;
  }
  set SelectedItemKind(value: ViewQueryItemKind | null) {
    this._selectedItemKind = value;
    this.cdr.markForCheck();
  }

  /** Pre-selected entity name filter. */
  @Input()
  get EntityFilter(): string {
    return this._entityFilter;
  }
  set EntityFilter(value: string) {
    this._entityFilter = value ?? '';
    this.recomputeDisplayedItems();
  }

  /** Pre-selected category name filter. */
  @Input()
  get CategoryFilter(): string {
    return this._categoryFilter;
  }
  set CategoryFilter(value: string) {
    this._categoryFilter = value ?? '';
    this.recomputeDisplayedItems();
  }

  /** Pre-selected ViewType name filter (any of the 13 built-in ViewTypes). */
  @Input()
  get ViewTypeFilter(): string {
    return this._viewTypeFilter;
  }
  set ViewTypeFilter(value: string) {
    this._viewTypeFilter = value ?? '';
    this.recomputeDisplayedItems();
  }

  /** Active scope tab (`'all' | 'my-views' | 'shared-views' | 'approved-queries'`). */
  @Input()
  get ScopeFilter(): ViewQueryPickerScope {
    return this._scopeFilter;
  }
  set ScopeFilter(value: ViewQueryPickerScope) {
    this._scopeFilter = value ?? 'all';
    this.recomputeDisplayedItems();
  }

  /** Admin opt-in allowing non-`Approved` queries that still pass `UserHasRunPermissions`. */
  @Input()
  get IncludeNonApprovedQueries(): boolean {
    return this._includeNonApprovedQueries;
  }
  set IncludeNonApprovedQueries(value: boolean) {
    if (Boolean(value) !== this._includeNonApprovedQueries) {
      this._includeNonApprovedQueries = Boolean(value);
      if (this._isInitialized) {
        void this.Reload();
      }
    }
  }

  /** Optional pre-authorized items supplied directly by a host or test suite. */
  @Input()
  get Items(): ViewQueryPickerItem[] | null {
    return this._items;
  }
  set Items(value: ViewQueryPickerItem[] | null) {
    this._items = value;
    if (value !== null) {
      this.clearHybridCache();
      this.UsedRemoteSemantic = false;
      this.AuthorizedItems = [...value];
      this.refreshFacets();
      this.recomputeDisplayedItems();
    }
  }

  /** Optional raw User Views source; filtered strictly via `FilterAuthorizedUserViews`. */
  @Input()
  get UserViewsSource(): ViewQueryUserViewInput[] | null {
    return this._userViewsSource;
  }
  set UserViewsSource(value: ViewQueryUserViewInput[] | null) {
    this._userViewsSource = value;
    if (this._isInitialized && value !== null) {
      this.buildFromProvidedSources();
    }
  }

  /** Optional raw Queries source; filtered strictly via `FilterAuthorizedQueries`. */
  @Input()
  get QueriesSource(): ViewQueryQueryInput[] | null {
    return this._queriesSource;
  }
  set QueriesSource(value: ViewQueryQueryInput[] | null) {
    this._queriesSource = value;
    if (this._isInitialized && value !== null) {
      this.buildFromProvidedSources();
    }
  }

  /** Optional `MJ: View Types` metadata source for preview motif resolution. */
  @Input()
  get ViewTypesSource(): ViewQueryViewTypeInput[] | null {
    return this._viewTypesSource;
  }
  set ViewTypesSource(value: ViewQueryViewTypeInput[] | null) {
    this._viewTypesSource = value;
    if (this._isInitialized && (this._userViewsSource !== null || this._queriesSource !== null)) {
      this.buildFromProvidedSources();
    }
  }

  /** Optional `MJ: User View Categories` source. */
  @Input()
  get ViewCategoriesSource(): ViewQueryCategoryInput[] | null {
    return this._viewCategoriesSource;
  }
  set ViewCategoriesSource(value: ViewQueryCategoryInput[] | null) {
    this._viewCategoriesSource = value;
    if (this._isInitialized && this._userViewsSource !== null) {
      this.buildFromProvidedSources();
    }
  }

  /** Optional `MJ: Query Categories` source. */
  @Input()
  get QueryCategoriesSource(): ViewQueryCategoryInput[] | null {
    return this._queryCategoriesSource;
  }
  set QueryCategoriesSource(value: ViewQueryCategoryInput[] | null) {
    this._queryCategoriesSource = value;
    if (this._isInitialized && this._queriesSource !== null) {
      this.buildFromProvidedSources();
    }
  }

  /** Explicit user override (primarily for tests); defaults to `ProviderToUse.CurrentUser`. */
  @Input()
  get CurrentUserOverride(): UserInfo | null {
    return this._currentUserOverride;
  }
  set CurrentUserOverride(value: UserInfo | null) {
    this._currentUserOverride = value;
    if (this._isInitialized && (this._userViewsSource !== null || this._queriesSource !== null)) {
      this.buildFromProvidedSources();
    }
  }

  /** Enables debounced hybrid vector search via `Provider.SearchEntity`. */
  @Input() EnableSemanticSearch = true;
  /** Shows the scope tabs (`All` / `My Views` / `Shared` / `Approved Queries`). */
  @Input() ShowScopeTabs = true;
  /** Shows the Entity, Category, and ViewType facet filter controls. */
  @Input() ShowFilters = true;
  /** Shows ViewType preview motif badges (`Chart · Donut`, `Gantt`, `Map · Choropleth`). */
  @Input() ShowPreviewMotifs = true;
  /** Placeholder shown inside the combobox input. */
  @Input() Placeholder = 'Search views & queries by name or meaning...';
  /** Accessible label for the combobox input. */
  @Input() AriaLabel = 'Search and select a view or query';
  /** Keeps the listbox permanently expanded inline rather than opening on focus. */
  @Input() AlwaysOpen = false;
  /** Disables user interaction. */
  @Input() Disabled = false;

  // ─── Outputs ────────────────────────────────────────────────────────────────
  @Output() ItemSelected = new EventEmitter<ViewQueryPickerSelectionEvent>();
  @Output() ViewSelected = new EventEmitter<ViewQueryPickerItem>();
  @Output() QuerySelected = new EventEmitter<ViewQueryPickerItem>();
  @Output() SelectionCleared = new EventEmitter<void>();

  ngOnInit(): void {
    this._isInitialized = true;
    this.IsOpen = this.AlwaysOpen;
    this.syncScopeToMode();
    if (this._items !== null) {
      this.AuthorizedItems = [...this._items];
      this.refreshFacets();
      this.recomputeDisplayedItems();
    } else if (this._userViewsSource !== null || this._queriesSource !== null) {
      this.buildFromProvidedSources();
    } else {
      void this.Reload();
    }
  }

  ngOnDestroy(): void {
    this.clearDebounce();
    if (this.announceTimer) {
      clearTimeout(this.announceTimer);
      this.announceTimer = null;
    }
    this.searchSequence++;
  }

  // ─── Computed Getters ───────────────────────────────────────────────────────

  /** Currently selected item resolved from {@link AuthorizedItems}. */
  public get SelectedItem(): ViewQueryPickerItem | null {
    if (!this._selectedItemId) {
      return null;
    }
    return (
      this.AuthorizedItems.find(
        (item) =>
          UUIDsEqual(item.Id, this._selectedItemId) &&
          (!this._selectedItemKind || item.Kind === this._selectedItemKind),
      ) ?? null
    );
  }

  /** Whether the listbox is currently expanded for WCAG `aria-expanded`. */
  public get IsListboxExpanded(): boolean {
    return this.AlwaysOpen || this.IsOpen;
  }

  /** DOM ID of the active option for `aria-activedescendant`. */
  public get ActiveDescendantId(): string | null {
    if (!this.IsListboxExpanded || this.ActiveOptionIndex < 0 || this.ActiveOptionIndex >= this.DisplayedItems.length) {
      return null;
    }
    return this.GetOptionId(this.ActiveOptionIndex);
  }

  /** Issues a debounced polite announcement of result count via the shared singleton announcer (A1). */
  private scheduleLiveAnnouncement(): void {
    if (this.announceTimer) {
      clearTimeout(this.announceTimer);
    }
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null;
      AnnounceLive(this.LiveAnnouncement, 'polite', (this.doc as unknown as StructuralDocument | null) ?? undefined);
    }, 150);
  }

  public get LiveAnnouncement(): string {
    if (this.IsLoading) {
      return 'Loading accessible views and queries.';
    }
    if (this.LoadError) {
      return this.LoadError;
    }
    const count = this.DisplayedItems.length;
    const noun = count === 1 ? 'result' : 'results';
    const modeNote = this.UsedRemoteSemantic ? ' (hybrid semantic and keyword)' : '';
    if (this.IsSearchingSemantic) {
      return `${count} ${noun} so far; refining with semantic search.`;
    }
    return `${count} ${noun} available${modeNote}.`;
  }

  /** Available scope tabs filtered for the current {@link Mode}. */
  public get AvailableScopeTabs(): ReadonlyArray<{ Value: ViewQueryPickerScope; Label: string }> {
    if (this._mode === 'views') {
      return [
        { Value: 'all', Label: 'All Views' },
        { Value: 'my-views', Label: 'My Views' },
        { Value: 'shared-views', Label: 'Shared' },
      ];
    }
    if (this._mode === 'queries') {
      return [{ Value: 'approved-queries', Label: this._includeNonApprovedQueries ? 'All Queries' : 'Approved Queries' }];
    }
    return [
      { Value: 'all', Label: 'All' },
      { Value: 'my-views', Label: 'My Views' },
      { Value: 'shared-views', Label: 'Shared' },
      { Value: 'approved-queries', Label: this._includeNonApprovedQueries ? 'Queries' : 'Approved Queries' },
    ];
  }

  /** Whether any facet filter or search term is active. */
  public get HasActiveFilters(): boolean {
    return Boolean(
      this.SearchText.trim() ||
        this._entityFilter ||
        this._categoryFilter ||
        this._viewTypeFilter ||
        (this._mode !== 'queries' && this._scopeFilter !== 'all'),
    );
  }

  /** Stable DOM option ID used by `aria-activedescendant`. */
  public GetOptionId(index: number): string {
    return `${this.instanceId}-opt-${index}`;
  }

  /** TrackBy helper for `@for` over displayed items. */
  public TrackItem(_index: number, item: ViewQueryPickerItem): string {
    return `${item.Kind}:${item.Id}`;
  }

  /** Returns the human-readable count badge for a scope tab. */
  public GetScopeCount(scope: ViewQueryPickerScope): number {
    return ApplyPickerFacetFilters(this.AuthorizedItems, { Scope: scope }).length;
  }

  /** Reloads authorized User Views, Queries, View Types, and Categories via `ProviderToUse`. */
  public async Reload(): Promise<void> {
    if (this._items !== null || this._userViewsSource !== null || this._queriesSource !== null) {
      this.buildFromProvidedSources();
      return;
    }

    const provider = this.ProviderToUse;
    const currentUser = this._currentUserOverride ?? provider?.CurrentUser ?? null;
    if (!provider || !currentUser?.ID) {
      this.AuthorizedItems = [];
      this.refreshFacets();
      this.recomputeDisplayedItems();
      return;
    }

    this.IsLoading = true;
    this.LoadError = null;
    this.scheduleLiveAnnouncement();
    const seq = ++this.reloadSequence;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const permissionEngine = GetResourcePermissionEngineForProvider(provider);
      await permissionEngine.Config(false, currentUser, provider);
      if (seq !== this.reloadSequence) return;

      const loadViews = this._mode === 'both' || this._mode === 'views';
      const loadQueries = this._mode === 'both' || this._mode === 'queries';
      const escapedUserId = EscapeSQLString(currentUser.ID);

      const runViewRequests: RunViewParams[] = [
        {
          EntityName: 'MJ: View Types',
          Fields: ['ID', 'Name', 'DisplayName', 'Icon', 'Configuration'],
          OrderBy: 'Sequence ASC',
          ResultType: 'simple',
        },
      ];
      const viewsIdx = loadViews
        ? runViewRequests.push({
            EntityName: 'MJ: User Views',
            Fields: ['ID', 'Name', 'UserID', 'EntityID', 'Entity', 'CategoryID', 'Category', 'ViewTypeID', 'Description', 'IsShared', 'IsDefault', 'DisplayState', 'SmartFilterPrompt'],
            ExtraFilter: `UserID = '${escapedUserId}' OR IsShared = 1`,
            OrderBy: 'Name ASC',
            ResultType: 'simple',
          }) - 1
        : -1;
      const viewCatsIdx = loadViews
        ? runViewRequests.push({
            EntityName: 'MJ: User View Categories',
            Fields: ['ID', 'Name'],
            OrderBy: 'Name ASC',
            ResultType: 'simple',
          }) - 1
        : -1;
      const queryCatsIdx = loadQueries
        ? runViewRequests.push({
            EntityName: 'MJ: Query Categories',
            Fields: ['ID', 'Name'],
            OrderBy: 'Name ASC',
            ResultType: 'simple',
          }) - 1
        : -1;

      const results = await rv.RunViews(runViewRequests, currentUser);
      if (seq !== this.reloadSequence) return;
      const viewTypesRes = results[0];
      const viewsRes = viewsIdx >= 0 ? results[viewsIdx] : null;
      const viewCatsRes = viewCatsIdx >= 0 ? results[viewCatsIdx] : null;
      const queryCatsRes = queryCatsIdx >= 0 ? results[queryCatsIdx] : null;

      if (viewTypesRes && !viewTypesRes.Success) {
        throw new Error(viewTypesRes.ErrorMessage || 'Failed to load View Types.');
      }
      if (viewsRes && !viewsRes.Success) {
        throw new Error(viewsRes.ErrorMessage || 'Failed to load User Views.');
      }

      let authorizedQueries: ViewQueryQueryInput[] = [];
      if (loadQueries) {
        const queryEngine = QueryEngine.GetProviderInstance<QueryEngine>(provider, QueryEngine) as QueryEngine;
        await queryEngine.Config(false, currentUser, provider);
        if (seq !== this.reloadSequence) return;
        const rawQueries = (queryEngine.Queries ?? []) as unknown as ViewQueryQueryInput[];
        authorizedQueries = FilterAuthorizedQueries(rawQueries, currentUser, {
          IncludeNonApprovedQueries: this._includeNonApprovedQueries,
        });
      }

      const rawViews = loadViews ? ((viewsRes?.Results ?? []) as ViewQueryUserViewInput[]) : [];
      const authorizedViews = FilterAuthorizedUserViews(rawViews, currentUser, permissionEngine, provider);

      this.clearHybridCache();
      this.UsedRemoteSemantic = false;
      this.AuthorizedItems = BuildViewQueryPickerItems(
        authorizedViews,
        authorizedQueries,
        (viewTypesRes?.Results ?? []) as ViewQueryViewTypeInput[],
        (viewCatsRes?.Results ?? []) as ViewQueryCategoryInput[],
        (queryCatsRes?.Results ?? []) as ViewQueryCategoryInput[],
        currentUser,
        provider,
      );
      this.refreshFacets();
      this.recomputeDisplayedItems();
    } catch (err) {
      if (seq !== this.reloadSequence) return;
      this.LoadError = err instanceof Error ? err.message : 'Failed to load views and queries.';
      this.clearHybridCache();
      this.UsedRemoteSemantic = false;
      this.AuthorizedItems = [];
      this.DisplayedItems = [];
    } finally {
      if (seq === this.reloadSequence) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  // ─── Interaction Handlers ───────────────────────────────────────────────────

  public OnFocus(): void {
    if (!this.Disabled) {
      this.IsOpen = true;
      this.cdr.markForCheck();
    }
  }

  public OnSearchInput(value: string): void {
    this.SearchText = value;
    this.IsOpen = true;
    this.ActiveOptionIndex = -1;
    this.clearHybridCache();
    this.UsedRemoteSemantic = false;
    this.recomputeDisplayedItems();
    this.scheduleSemanticSearch(value);
  }

  public OnSearchInputEvent(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.OnSearchInput(target?.value ?? '');
  }

  public OnEntitySelectEvent(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.OnEntityFilterChange(target?.value ?? '');
  }

  public OnCategorySelectEvent(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.OnCategoryFilterChange(target?.value ?? '');
  }

  public OnViewTypeSelectEvent(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.OnViewTypeFilterChange(target?.value ?? '');
  }

  public OnKeydown(event: KeyboardEvent): void {
    if (this.Disabled) {
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.IsOpen = true;
        this.moveActiveOption(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.IsOpen = true;
        this.moveActiveOption(-1);
        break;
      case 'Home':
        if (this.IsListboxExpanded && this.DisplayedItems.length > 0) {
          event.preventDefault();
          this.ActiveOptionIndex = 0;
          this.cdr.markForCheck();
        }
        break;
      case 'End':
        if (this.IsListboxExpanded && this.DisplayedItems.length > 0) {
          event.preventDefault();
          this.ActiveOptionIndex = this.DisplayedItems.length - 1;
          this.cdr.markForCheck();
        }
        break;
      case 'Enter':
        if (this.IsListboxExpanded && this.ActiveOptionIndex >= 0 && this.ActiveOptionIndex < this.DisplayedItems.length) {
          event.preventDefault();
          this.SelectItem(this.DisplayedItems[this.ActiveOptionIndex]);
        }
        break;
      case 'Escape':
        if (this.IsOpen && !this.AlwaysOpen) {
          event.preventDefault();
          this.closePanel();
        } else if (this.SearchText) {
          event.preventDefault();
          this.ClearSearch();
        }
        break;
      default:
        break;
    }
  }

  /** Closes the discovery panel when focus moves outside this component host. */
  @HostListener('focusout', ['$event'])
  public OnFocusOut(event: FocusEvent): void {
    if (this.AlwaysOpen || !this.IsOpen) {
      return;
    }
    const related = event.relatedTarget as Node | null;
    if (related && this.hostRef.nativeElement.contains(related)) {
      return;
    }
    this.closePanel();
  }

  /** Closes the discovery panel when the user clicks outside this component host. */
  @HostListener('document:mousedown', ['$event'])
  public OnDocumentMouseDown(event: MouseEvent): void {
    if (this.AlwaysOpen || !this.IsOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (target && this.hostRef.nativeElement.contains(target)) {
      return;
    }
    this.closePanel();
  }

  public SelectScope(scope: ViewQueryPickerScope): void {
    this._scopeFilter = scope;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public OnEntityFilterChange(entity: string): void {
    this._entityFilter = entity;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public OnCategoryFilterChange(category: string): void {
    this._categoryFilter = category;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public OnViewTypeFilterChange(viewType: string): void {
    this._viewTypeFilter = viewType;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public ClearSearch(): void {
    this.clearDebounce();
    this.searchSequence++;
    this.SearchText = '';
    this.clearHybridCache();
    this.IsSearchingSemantic = false;
    this.UsedRemoteSemantic = false;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public ResetFilters(): void {
    this.clearDebounce();
    this.searchSequence++;
    this.SearchText = '';
    this._entityFilter = '';
    this._categoryFilter = '';
    this._viewTypeFilter = '';
    this._scopeFilter = this._mode === 'queries' ? 'approved-queries' : 'all';
    this.clearHybridCache();
    this.IsSearchingSemantic = false;
    this.UsedRemoteSemantic = false;
    this.ActiveOptionIndex = -1;
    this.recomputeDisplayedItems();
  }

  public SelectItem(item: ViewQueryPickerItem): void {
    this._selectedItemId = item.Id;
    this._selectedItemKind = item.Kind;
    this.SearchText = '';
    this.clearHybridCache();
    this.UsedRemoteSemantic = false;
    if (!this.AlwaysOpen) {
      this.IsOpen = false;
    }
    this.ActiveOptionIndex = -1;

    const payload: ViewQueryPickerSelectionEvent = {
      Item: item,
      Kind: item.Kind,
      Id: item.Id,
      Name: item.Name,
      EntityName: item.EntityName,
    };
    this.ItemSelected.emit(payload);
    if (item.Kind === 'view') {
      this.ViewSelected.emit(item);
    } else {
      this.QuerySelected.emit(item);
    }
    this.recomputeDisplayedItems();
  }

  public ClearSelection(): void {
    this._selectedItemId = null;
    this._selectedItemKind = null;
    this.SelectionCleared.emit();
    this.cdr.markForCheck();
  }

  public IsItemSelected(item: ViewQueryPickerItem): boolean {
    return (
      Boolean(this._selectedItemId) &&
      UUIDsEqual(item.Id, this._selectedItemId) &&
      (!this._selectedItemKind || item.Kind === this._selectedItemKind)
    );
  }

  // ─── Private Helpers ────────────────────────────────────────────────────────

  private syncScopeToMode(): void {
    if (this._mode === 'queries') {
      this._scopeFilter = 'approved-queries';
    } else if (this._mode === 'views' && this._scopeFilter === 'approved-queries') {
      this._scopeFilter = 'all';
    }
  }

  private buildFromProvidedSources(): void {
    this.clearHybridCache();
    this.UsedRemoteSemantic = false;
    if (this._items !== null) {
      this.AuthorizedItems = [...this._items];
      this.refreshFacets();
      this.recomputeDisplayedItems();
      return;
    }
    const provider = this.ProviderToUse;
    const currentUser = this._currentUserOverride ?? provider?.CurrentUser ?? null;
    const permissionEngine = GetResourcePermissionEngineForProvider(provider);

    const loadViews = this._mode === 'both' || this._mode === 'views';
    const loadQueries = this._mode === 'both' || this._mode === 'queries';

    const authorizedViews = loadViews
      ? FilterAuthorizedUserViews(this._userViewsSource ?? [], currentUser, permissionEngine, provider)
      : [];
    const authorizedQueries = loadQueries
      ? FilterAuthorizedQueries(this._queriesSource ?? [], currentUser, {
          IncludeNonApprovedQueries: this._includeNonApprovedQueries,
        })
      : [];

    this.AuthorizedItems = BuildViewQueryPickerItems(
      authorizedViews,
      authorizedQueries,
      this._viewTypesSource ?? [],
      this._viewCategoriesSource ?? [],
      this._queryCategoriesSource ?? [],
      currentUser,
      provider,
    );
    this.refreshFacets();
    this.recomputeDisplayedItems();
  }

  private refreshFacets(): void {
    this.EntityOptions = ExtractFacetOptions(this.AuthorizedItems, (i) => i.EntityName);
    this.CategoryOptions = ExtractFacetOptions(this.AuthorizedItems, (i) => i.CategoryName);
  }

  private recomputeDisplayedItems(): void {
    const trimmedSearch = this.SearchText.trim();
    const cachedHybrid =
      trimmedSearch.length > 0 && this.lastHybridSearchText === trimmedSearch
        ? this.lastHybridResultItems
        : null;

    if (cachedHybrid) {
      this.DisplayedItems = ApplyPickerFacetFilters(cachedHybrid, {
        Entity: this._entityFilter,
        Category: this._categoryFilter,
        ViewType: this._viewTypeFilter,
        Scope: this._scopeFilter,
      });
    } else {
      const faceted = ApplyPickerFacetFilters(this.AuthorizedItems, {
        Entity: this._entityFilter,
        Category: this._categoryFilter,
        ViewType: this._viewTypeFilter,
        Scope: this._scopeFilter,
      });
      this.DisplayedItems = FilterPickerItemsLocally(faceted, this.SearchText);
    }

    if (this.ActiveOptionIndex >= this.DisplayedItems.length) {
      this.ActiveOptionIndex = this.DisplayedItems.length > 0 ? 0 : -1;
    }
    if (this._isInitialized) {
      this.scheduleLiveAnnouncement();
    }
    this.cdr.markForCheck();
  }

  private moveActiveOption(delta: number): void {
    const len = this.DisplayedItems.length;
    if (len === 0) {
      this.ActiveOptionIndex = -1;
      this.cdr.markForCheck();
      return;
    }
    if (this.ActiveOptionIndex < 0) {
      this.ActiveOptionIndex = delta > 0 ? 0 : len - 1;
    } else {
      this.ActiveOptionIndex = (this.ActiveOptionIndex + delta + len) % len;
    }
    this.cdr.markForCheck();
  }

  private scheduleSemanticSearch(rawQuery: string): void {
    this.clearDebounce();
    const trimmed = rawQuery.trim();
    if (!trimmed || !this.EnableSemanticSearch) {
      this.IsSearchingSemantic = false;
      this.UsedRemoteSemantic = false;
      this.cdr.markForCheck();
      return;
    }

    const seq = ++this.searchSequence;
    this.IsSearchingSemantic = true;
    this.cdr.markForCheck();

    this.debounceTimer = setTimeout(() => {
      void this.executeSemanticSearch(trimmed, seq);
    }, ViewQueryPickerComponent.SEMANTIC_DEBOUNCE_MS);
  }

  private async executeSemanticSearch(query: string, seq: number): Promise<void> {
    const currentUser = this._currentUserOverride ?? this.ProviderToUse?.CurrentUser ?? null;
    const result = await RunHybridViewQuerySearch(this.AuthorizedItems, query, {
      Provider: this.ProviderToUse,
      CurrentUser: currentUser,
      EnableSemantic: this.EnableSemanticSearch,
      SearchViews: this._mode === 'both' || this._mode === 'views',
      SearchQueries: this._mode === 'both' || this._mode === 'queries',
    });

    if (seq !== this.searchSequence) {
      return;
    }

    this.IsSearchingSemantic = false;
    this.UsedRemoteSemantic = result.UsedRemoteSemantic;
    this.lastHybridSearchText = query;
    this.lastHybridResultItems = result.Items;
    this.recomputeDisplayedItems();
  }

  private clearHybridCache(): void {
    this.lastHybridSearchText = null;
    this.lastHybridResultItems = null;
  }

  private closePanel(): void {
    this.IsOpen = false;
    this.ActiveOptionIndex = -1;
    this.cdr.markForCheck();
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
