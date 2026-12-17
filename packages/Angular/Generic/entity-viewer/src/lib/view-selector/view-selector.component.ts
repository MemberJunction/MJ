import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges, ChangeDetectorRef, OnDestroy, ViewEncapsulation } from '@angular/core';
import { EntityInfo, RunView } from '@memberjunction/core';
import { MJUserViewEntityExtended, UserViewEngine, ViewInfo } from '@memberjunction/core-entities';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

/**
 * Represents a view in the dropdown
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ViewListItem {
  id: string;
  name: string;
  isOwned: boolean;
  isShared: boolean;
  isDefault: boolean;
  userCanEdit: boolean;
  categoryId: string | null;
  categoryName: string | null;
  entity: MJUserViewEntityExtended;
}

/** Category group wrapper for organizing saved views in the selector dropdown. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ViewCategoryGroup {
  categoryId: string | null;
  categoryName: string;
  views: ViewListItem[];
}

/**
 * Event emitted when a view is selected
 */
export interface ViewSelectedEvent {
  ViewID: string | null;
  View: MJUserViewEntityExtended | null;
}

/**
 * Event emitted when user requests to save the current view
 */
export interface SaveViewRequestedEvent {
  /** True if user wants to save as a new view */
  SaveAsNew: boolean;
}

/**
 * ViewSelectorComponent - Dropdown for selecting saved views
 *
 * Features:
 * - Shows "(Default)" option when no view is selected
 * - Groups views into "My Views" and "Shared Views"
 * - "Save Current View" and "Manage Views" actions
 * - "Open in Tab" button for saved views
 */
@Component({
  standalone: false,
  selector: 'mj-view-selector',
  templateUrl: './view-selector.component.html',
  styleUrls: ['./view-selector.component.css'],
  encapsulation: ViewEncapsulation.None
})
export class ViewSelectorComponent extends BaseAngularComponent implements OnChanges, OnDestroy {
  /**
   * The entity to load views for
   */
  @Input() Entity: EntityInfo | null = null;

  /**
   * Currently selected view ID (null = default view)
   */
  @Input() SelectedViewID: string | null = null;

  /**
   * Optional pre-resolved view entity matching {@link SelectedViewID}. When supplied by the host
   * (e.g. `ViewWorkspaceComponent`), the selector immediately renders the view's name on frame 1
   * without flashing `(Default)` while categories/view lists finish loading.
   */
  @Input() SelectedViewEntity: MJUserViewEntityExtended | null = null;

  /**
   * Currently active Alternate Base View name when on the default view (null = standard BaseView)
   */
  @Input() SelectedAlternateBaseView: string | null = null;

  /**
   * Whether the current view has unsaved modifications
   */
  @Input() ViewModified: boolean = false;

  /**
   * Whether to render the Export icon button in the selector bar. Defaults to `true` for standalone
   * usage; `mj-view-workspace` sets this to `false` when the active view type (such as Grid) already
   * provides an Export button in its own toolbar.
   */
  @Input() ShowExportButton: boolean = true;

  /**
   * Emitted when a view is selected
   */
  @Output() ViewSelected = new EventEmitter<ViewSelectedEvent>();

  /**
   * Emitted when an Alternate Base View is selected from the dropdown (or cleared back to Default)
   */
  @Output() AlternateBaseViewSelected = new EventEmitter<string | null>();

  /**
   * Emitted when user requests to save the current view
   */
  @Output() SaveViewRequested = new EventEmitter<SaveViewRequestedEvent>();

  /**
   * Emitted when user wants to open the view management panel
   */
  @Output() ManageViewsRequested = new EventEmitter<void>();

  /**
   * Emitted when user wants to open the current view in its own tab
   */
  @Output() OpenInTabRequested = new EventEmitter<string>();

  /**
   * Emitted when user wants to configure the current view
   */
  @Output() ConfigureViewRequested = new EventEmitter<void>();

  /**
   * Emitted when user wants to create a new record
   */
  @Output() CreateNewRecordRequested = new EventEmitter<void>();

  /**
   * Emitted when user wants to export data to Excel
   */
  @Output() ExportRequested = new EventEmitter<void>();

  /**
   * Emitted when user wants to duplicate a view (F-005)
   */
  @Output() DuplicateViewRequested = new EventEmitter<string>();

  /**
   * Emitted when user wants to use the quick save dialog (F-001)
   * Emits true when user explicitly requested "Save As New", false for general save
   */
  @Output() QuickSaveRequested = new EventEmitter<boolean>();

  /**
   * Emitted when user wants to revert to saved state (F-007)
   */
  @Output() RevertRequested = new EventEmitter<void>();

  // Internal state
  public IsLoading: boolean = false;
  public IsDropdownOpen: boolean = false;
  public MyViews: ViewListItem[] = [];
  public SharedViews: ViewListItem[] = [];
  public CategoryMap = new Map<string, string>();
  public SelectedView: MJUserViewEntityExtended | null = null;
  public SearchText: string = '';

  private destroy$ = new Subject<void>();
  /** Guards the one-time reactive subscription to UserViewEngine set up in {@link ensureEngineSubscription}. */
  private subscribedToEngine = false;
  private get metadata() { return this.ProviderToUse; }

  constructor(private cdr: ChangeDetectorRef) { super(); }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['Entity']) {
      if (this.Entity) {
        void this.LoadViews();
      } else {
        this.MyViews = [];
        this.SharedViews = [];
        this.SelectedView = null;
      }
    }

    if (changes['SelectedViewID'] || changes['SelectedViewEntity']) {
      // Update selectedView (including clearing back to Default when SelectedViewID becomes null)
      this.updateSelectedViewFromId();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Ensure the {@link UserViewEngine} cache is loaded, establish a one-time reactive
   * subscription to it, and (re)derive the view lists for the current entity.
   *
   * The subscription is what keeps this dropdown correct: BaseEntity `.Save()`/`.Delete()`
   * on a User View auto-invalidates the engine cache (an in-place array mutation), which
   * emits on `ObserveProperty('_views')`. So when the workspace creates, updates, duplicates,
   * or deletes a view, the list here re-derives automatically — no manual reload required,
   * and no stale-cache race between a fire-and-forget reload and the async cache update.
   */
  public async LoadViews(): Promise<void> {
    if (!this.Entity) {
      return;
    }

    this.IsLoading = true;
    this.cdr.detectChanges();

    try {
      // Load once; subsequent calls are cheap no-ops. We never force a refresh here — the
      // reactive subscription below keeps the lists fresh once data has changed.
      await Promise.all([
        UserViewEngine.Instance.Config(false),
        this.loadCategories()
      ]);
    } catch (error) {
      console.error('Failed to load views:', error);
    } finally {
      this.IsLoading = false;
    }

    this.ensureEngineSubscription();
    this.recomputeViews();
  }

  /**
   * Subscribe (once for the component's lifetime) to the engine's cached `_views` array.
   * The BehaviorSubject replays the current array on subscribe and re-emits on every
   * subsequent create/update/delete/refresh, so {@link recomputeViews} runs whenever the
   * underlying data actually changes.
   */
  private ensureEngineSubscription(): void {
    if (this.subscribedToEngine) {
      return;
    }
    this.subscribedToEngine = true;
    UserViewEngine.Instance
      .ObserveProperty<MJUserViewEntityExtended>('_views')
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => this.recomputeViews());
  }

  /**
   * Re-derive the owned/shared view lists for the current entity from the engine cache.
   * `GetAccessibleViewsForEntity()` already filters by owned + shared and checks UserCanView.
   */
  private recomputeViews(): void {
    if (!this.Entity) {
      this.MyViews = [];
      this.SharedViews = [];
      this.SelectedView = null;
      this.cdr.detectChanges();
      return;
    }

    try {
      const userId = this.metadata.CurrentUser?.ID;
      const accessibleViews = UserViewEngine.Instance.GetAccessibleViewsForEntity(this.Entity.ID);

      // Separate into owned and shared
      this.MyViews = accessibleViews
        .filter(v => UUIDsEqual(v.UserID, userId))
        .map(v => this.mapViewToListItem(v, true));

      this.SharedViews = accessibleViews
        .filter(v => !UUIDsEqual(v.UserID, userId))
        .map(v => this.mapViewToListItem(v, false));

      // Update selected view reference
      this.updateSelectedViewFromId();
    } catch (error) {
      console.error('Failed to derive views:', error);
    } finally {
      this.cdr.detectChanges();
    }
  }

  /**
   * Map a view entity to a list item
   */
  private mapViewToListItem(view: MJUserViewEntityExtended, isOwned: boolean): ViewListItem {
    const categoryId = view.CategoryID || null;
    const categoryName = categoryId ? (this.CategoryMap.get(categoryId.toLowerCase()) ?? null) : null;
    return {
      id: view.ID,
      name: view.Name,
      isOwned,
      isShared: view.IsShared,
      isDefault: view.IsDefault,
      userCanEdit: view.UserCanEdit,
      categoryId,
      categoryName,
      entity: view
    };
  }

  private async loadCategories(): Promise<void> {
    if (!this.Entity) {
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(this.metadata);
      const userId = this.metadata.CurrentUser?.ID;
      const filters = [`(EntityID IS NULL OR EntityID = '${this.Entity.ID}')`];
      if (userId) {
        filters.push(`(UserID IS NULL OR UserID = '${userId}')`);
      }
      const res = await rv.RunView<{ ID: string; Name: string }>({
        EntityName: 'MJ: User View Categories',
        ExtraFilter: filters.join(' AND '),
        OrderBy: 'Name ASC',
        ResultType: 'simple'
      });
      if (res.Success) {
        this.CategoryMap.clear();
        for (const cat of res.Results) {
          this.CategoryMap.set(cat.ID.toLowerCase(), cat.Name);
        }
      }
    } catch {
      // Category lookup is optional; views still display uncategorized
    }
  }

  /**
   * Update the selectedView reference based on selectedViewId
   */
  private updateSelectedViewFromId(): void {
    if (!this.SelectedViewID) {
      this.SelectedView = null;
      this.cdr.markForCheck();
      return;
    }

    // Search in both lists using case-insensitive UUID comparison
    const myView = this.MyViews.find(v => UUIDsEqual(v.id, this.SelectedViewID));
    if (myView) {
      this.SelectedView = myView.entity;
      this.cdr.markForCheck();
      return;
    }

    const sharedView = this.SharedViews.find(v => UUIDsEqual(v.id, this.SelectedViewID));
    if (sharedView) {
      this.SelectedView = sharedView.entity;
      this.cdr.markForCheck();
      return;
    }

    // Use the host-supplied view entity immediately if it matches SelectedViewID so the toolbar
    // never flashes "(Default)" while LoadViews / loadCategories finishes.
    if (this.SelectedViewEntity && UUIDsEqual(this.SelectedViewEntity.ID, this.SelectedViewID)) {
      this.SelectedView = this.SelectedViewEntity;
      this.cdr.markForCheck();
      return;
    }

    // View not in lists yet - it might need to be loaded
    this.SelectedView = null;
    this.cdr.markForCheck();
  }

  /**
   * Get the display name for the current selection
   */
  get DisplayName(): string {
    if (this.SelectedView) {
      return this.SelectedView.Name;
    }
    if (this.SelectedViewID && this.SelectedViewEntity && UUIDsEqual(this.SelectedViewEntity.ID, this.SelectedViewID)) {
      return this.SelectedViewEntity.Name;
    }
    if (this.SelectedAlternateBaseView && this.Entity) {
      const abv = this.Entity.GetAlternateBaseView(this.SelectedAlternateBaseView);
      return abv?.EffectiveDisplayName ?? this.SelectedAlternateBaseView;
    }
    return '(Default)';
  }

  /**
   * Toggle dropdown open/closed
   */
  ToggleDropdown(): void {
    this.IsDropdownOpen = !this.IsDropdownOpen;
    this.cdr.detectChanges();
  }

  /**
   * Close the dropdown
   */
  CloseDropdown(): void {
    this.IsDropdownOpen = false;
    this.SearchText = '';
    this.cdr.detectChanges();
  }

  /**
   * Select the default view (no saved view)
   */
  SelectDefault(): void {
    this.SelectedView = null;
    if (this.SelectedAlternateBaseView) {
      this.AlternateBaseViewSelected.emit(null);
    }
    this.ViewSelected.emit({ ViewID: null, View: null });
    this.CloseDropdown();
  }

  /**
   * Select a view from the list
   */
  SelectView(item: ViewListItem): void {
    this.SelectedView = item.entity;
    this.ViewSelected.emit({ ViewID: item.id, View: item.entity });
    this.CloseDropdown();
  }

  /**
   * Request to save the current view
   */
  OnSaveView(): void {
    this.SaveViewRequested.emit({ SaveAsNew: false });
    this.CloseDropdown();
  }

  /**
   * Request to save as a new view - opens Quick Save dialog in "Save As New" mode
   */
  OnSaveAsNewView(): void {
    this.QuickSaveRequested.emit(true);
    this.CloseDropdown();
  }

  /**
   * Create a brand-new view directly in the Unified View Studio slide-over panel
   * without an intermediate modal dialog.
   */
  OnCreateNewView(): void {
    this.SaveViewRequested.emit({ SaveAsNew: true });
    this.CloseDropdown();
  }

  /**
   * Request to manage views
   */
  OnManageViews(): void {
    this.ManageViewsRequested.emit();
    this.CloseDropdown();
  }

  /**
   * Request to open the current view in a tab
   */
  OnOpenInTab(): void {
    if (this.SelectedViewID) {
      this.OpenInTabRequested.emit(this.SelectedViewID);
    }
  }

  /**
   * Request to configure the current view
   */
  OnConfigureView(): void {
    this.ConfigureViewRequested.emit();
  }

  /**
   * Request to create a new record
   */
  OnCreateNewRecord(): void {
    this.CreateNewRecordRequested.emit();
  }

  /**
   * Request to export data to Excel
   */
  OnExport(): void {
    this.ExportRequested.emit();
  }

  /**
   * Request to duplicate a view (F-005)
   */
  OnDuplicateView(viewId: string, event: MouseEvent): void {
    event.stopPropagation(); // Don't select the view
    this.DuplicateViewRequested.emit(viewId);
    this.CloseDropdown();
  }

  /**
   * Request to open the quick save dialog (F-001)
   */
  OnQuickSave(): void {
    this.QuickSaveRequested.emit(false);
    this.CloseDropdown();
  }

  /**
   * Request to revert view to saved state (F-007)
   */
  OnRevert(): void {
    this.RevertRequested.emit();
  }

  /**
   * Check if there are any views to show
   */
  get HasViews(): boolean {
    return this.MyViews.length > 0 || this.SharedViews.length > 0;
  }

  /**
   * Title for the "no search results" empty state — echoes the current search term.
   */
  get NoViewsMatchMessage(): string {
    return `No views match "${this.SearchText}"`;
  }

  /**
   * Check if the current user can edit the selected view
   */
  get CanEditSelectedView(): boolean {
    return this.SelectedView?.UserCanEdit ?? false;
  }

  /**
   * Handle click outside to close dropdown
   */
  OnClickOutside(event: Event): void {
    this.CloseDropdown();
  }

  // ========================================
  // RICH VIEW PANEL: Search & Metadata
  // ========================================

  /**
   * My views filtered by search text
   */
  get FilteredMyViews(): ViewListItem[] {
    if (!this.SearchText.trim()) return this.MyViews;
    const term = this.SearchText.toLowerCase();
    return this.MyViews.filter(v =>
      v.name.toLowerCase().includes(term) ||
      (v.entity.Description || '').toLowerCase().includes(term)
    );
  }

  /**
   * Shared views filtered by search text
   */
  get FilteredSharedViews(): ViewListItem[] {
    if (!this.SearchText.trim()) return this.SharedViews;
    const term = this.SearchText.toLowerCase();
    return this.SharedViews.filter(v =>
      v.name.toLowerCase().includes(term) ||
      (v.entity.Description || '').toLowerCase().includes(term)
    );
  }

  /** My views organized into named User View Category groups when categories are present. */
  get GroupedMyViews(): ViewCategoryGroup[] {
    return this.groupByCategory(this.FilteredMyViews);
  }

  /** Shared views organized into named User View Category groups when categories are present. */
  get GroupedSharedViews(): ViewCategoryGroup[] {
    return this.groupByCategory(this.FilteredSharedViews);
  }

  /** True when at least one visible view carries a resolved category label. */
  get HasCategorizedViews(): boolean {
    return [...this.MyViews, ...this.SharedViews].some(v => v.categoryId !== null);
  }

  private groupByCategory(items: ViewListItem[]): ViewCategoryGroup[] {
    const groups = new Map<string, ViewCategoryGroup>();
    for (const item of items) {
      const key = item.categoryId?.toLowerCase() ?? '__uncategorized__';
      const label = item.categoryName ?? 'General';
      let bucket = groups.get(key);
      if (!bucket) {
        bucket = { categoryId: item.categoryId, categoryName: label, views: [] };
        groups.set(key, bucket);
      }
      bucket.views.push(item);
    }
    return Array.from(groups.values()).sort((a, b) => {
      if (a.categoryId === null && b.categoryId !== null) return 1;
      if (a.categoryId !== null && b.categoryId === null) return -1;
      return a.categoryName.localeCompare(b.categoryName);
    });
  }

  /**
   * Get the number of filters configured in a view by parsing its FilterState
   */
  GetViewFilterCount(view: ViewListItem): number {
    try {
      const filterState = view.entity.FilterState;
      if (!filterState) return 0;
      const parsed = JSON.parse(filterState);
      if (parsed?.filters?.length) return parsed.filters.length;
      // CompositeFilterDescriptor format
      if (parsed?.logic && parsed?.filters) return parsed.filters.length;
      return 0;
    } catch {
      return 0;
    }
  }

  /**
   * Get the number of visible columns in a view by parsing GridState
   */
  GetViewColumnCount(view: ViewListItem): number {
    try {
      const gridState = view.entity.GridState;
      if (!gridState) return 0;
      const parsed = JSON.parse(gridState);
      if (Array.isArray(parsed)) {
        return parsed.filter((c: Record<string, unknown>) => !c['hidden']).length;
      }
      return 0;
    } catch {
      return 0;
    }
  }

  /**
   * Get sort info string from a view's SortState
   */
  GetViewSortInfo(view: ViewListItem): string {
    try {
      const sortState = view.entity.SortState;
      if (!sortState) return '';
      const parsed = JSON.parse(sortState);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return `${parsed.length} sort${parsed.length > 1 ? 's' : ''}`;
      }
      return '';
    } catch {
      return '';
    }
  }

  /**
   * Get display label for the alternate base view configured on a view, if any.
   */
  GetViewAlternateBaseViewLabel(view: ViewListItem): string {
    const abvName = view.entity.AlternateBaseView;
    if (!abvName) {
      return '';
    }
    const abvInfo = this.Entity?.GetAlternateBaseView(abvName);
    return abvInfo?.EffectiveDisplayName ?? abvName;
  }

  /**
   * Select a specific view and open the config panel for it
   */
  OnConfigureViewById(viewId: string, event: MouseEvent): void {
    event.stopPropagation();
    // First select the view, then open config
    const item = this.MyViews.find(v => v.id === viewId) || this.SharedViews.find(v => v.id === viewId);
    if (item) {
      this.SelectedView = item.entity;
      this.ViewSelected.emit({ ViewID: item.id, View: item.entity });
    }
    this.ConfigureViewRequested.emit();
    this.CloseDropdown();
  }

  /**
   * Open a specific view in a new tab
   */
  OnOpenViewInTab(viewId: string, event: MouseEvent): void {
    event.stopPropagation();
    this.OpenInTabRequested.emit(viewId);
    this.CloseDropdown();
  }

  /**
   * Reset to default view (select no view)
   */
  OnResetToDefault(): void {
    this.SelectDefault();
  }

  /**
   * Switch to the (Default) view if needed and open the View Studio in Personal Default Layout mode.
   */
  OnConfigureDefaultLayout(event?: MouseEvent): void {
    event?.stopPropagation();
    if (this.SelectedViewID || this.SelectedAlternateBaseView) {
      this.SelectedView = null;
      if (this.SelectedAlternateBaseView) {
        this.AlternateBaseViewSelected.emit(null);
      }
      this.ViewSelected.emit({ ViewID: null, View: null });
    }
    this.ConfigureViewRequested.emit();
    this.CloseDropdown();
  }
}
