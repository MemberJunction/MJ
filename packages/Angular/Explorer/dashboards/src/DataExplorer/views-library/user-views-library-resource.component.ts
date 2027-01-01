import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { CompositeKey, EntityInfo, RunView } from '@memberjunction/core';
import {
  MJProjectEntity,
  MJUserViewCategoryEntity,
  ProjectHubEngine,
  ProjectRecordLinkSummary,
  ResourceData,
  UserInfoEngine,
  UserViewEngine,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { ViewTypeEngine, type ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  BaseResourceComponent,
  FlushPendingUserJsonSetting,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { MJConfirmService, ViewToggleOption } from '@memberjunction/ng-ui-components';
import { BuildSavedViewAgentTools, DescribeSavedViews, SAVED_VIEW_PARAMETERS, UseSavedView } from './saved-view-agent-tools';
import { BoundNameList } from '../../shared/agent-tool-validation';
import {
  BuildSavedViewCardModels,
  BuildViewTypeNameLookup,
  ComputeSavedViewScopeCounts,
  DEFAULT_USER_VIEWS_LIBRARY_PREFS,
  DuplicateSavedView,
  FilterAndSortSavedViews,
  NormalizeUserViewsLibraryPrefs,
  ReadPinnedViewIdsFromUserSettings,
  ResolvedViewTypeKind,
  SavedViewCardModel,
  SavedViewDisplayMode,
  SavedViewScope,
  SavedViewScopeCounts,
  SavedViewSortMode,
  SavedViewTypeDescriptor,
  SavePinnedViewIdsToUserSettings,
  USER_VIEWS_LIBRARY_PREFS_KEY,
  UserViewsLibraryPrefs,
  VIEWS_LIBRARY_AGENT_NAME_CAP,
} from './user-views-library.helper';

/** Option item shape for `<mj-dropdown>` filter selectors. */
export interface ViewsLibraryDropdownOption {
  Label: string;
  Value: string;
}

/**
 * Cross-entity Saved Views Library for Data Explorer (`Views` tab).
 *
 * Backed by `UserViewEngine`, `MJ: User View Categories`, and `UserInfoEngine` (for pinned views
 * and filter/layout preferences). Supports scope filtering (`All` / `My Views` / `Shared With Me` /
 * `Favorites`), filterable entity & category dropdowns, view-type filtering, gallery cards vs
 * compact table display, a right-side preview drawer, `+ New View` entity picker, duplicate,
 * open in Data Explorer, open standalone tab, and permission-gated delete.
 *
 * 🚨 SAFETY BOUNDARY (AI Agent Tools):
 * Exposes read-only / navigational / filter / open tools ONLY (`SearchSavedViews`,
 * `FilterSavedViewsByScope`, `FilterSavedViewsByEntity`, `FilterSavedViewsByViewType`,
 * `SetViewsDisplayMode`, `SelectSavedView`, `OpenSavedViewInExplorer`, `RefreshSavedViews`).
 * Destructive and write operations (`Delete`, `Duplicate`, `Share`, `Create`) are NEVER exposed
 * as agent tools — the user performs those explicitly in the UI.
 */
@RegisterClass(BaseResourceComponent, 'UserViewsLibraryResource')
@Component({
  standalone: false,
  selector: 'mj-user-views-library-resource',
  templateUrl: './user-views-library-resource.component.html',
  styleUrls: ['./user-views-library-resource.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserViewsLibraryResourceComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly appManager = inject(ApplicationManager);
  private readonly confirmService = inject(MJConfirmService);

  private isDestroyed = false;
  private pinnedViewIds = new UUIDSet();

  // ========================================
  // Public UI State (PascalCase per MJ rules)
  // ========================================

  public IsLoading = true;
  public IsMutating = false;
  public AllViews: SavedViewCardModel[] = [];
  public FilteredViews: SavedViewCardModel[] = [];
  public ScopeCounts: SavedViewScopeCounts = { All: 0, Mine: 0, Shared: 0, Favorites: 0 };
  public Categories: MJUserViewCategoryEntity[] = [];
  public AccessibleEntities: EntityInfo[] = [];

  public ActiveScope: SavedViewScope = 'all';
  public SelectedEntityId: string = '';
  public SelectedCategoryId: string = '';
  public SelectedProjectId: string = '';
  public SelectedViewType: ResolvedViewTypeKind | 'all' = 'all';
  public SearchText = '';
  public SortBy: SavedViewSortMode = 'updated';
  public DisplayMode: SavedViewDisplayMode = 'cards';

  /** Currently inspected view shown in the right-side Preview Drawer, or null when closed. */
  public PreviewedView: SavedViewCardModel | null = null;

  /** Controls the inline semantic hybrid finder panel (`<mj-view-query-picker>`). */
  public ShowSemanticFinder = false;

  /** Controls the `+ New View` entity-picker dialog. */
  public ShowNewViewDialog = false;
  public NewViewSelectedEntityName = '';

  public EntityFilterOptions: ViewsLibraryDropdownOption[] = [{ Label: 'All Entities', Value: '' }];
  public CategoryFilterOptions: ViewsLibraryDropdownOption[] = [{ Label: 'All Categories', Value: '' }];
  public ProjectFilterOptions: ViewsLibraryDropdownOption[] = [{ Label: 'All Projects', Value: '' }];
  public NewViewEntityOptions: ViewsLibraryDropdownOption[] = [];

  // Cross-App Projects integration (pills, project filter & link-to-project dialog)
  public AccessibleProjects: MJProjectEntity[] = [];
  public ProjectsByViewId = new UUIDMap<ProjectRecordLinkSummary[]>();
  public ShowLinkToProjectDialog = false;
  public LinkingView: SavedViewCardModel | null = null;

  public readonly ViewTypeOptions: ViewsLibraryDropdownOption[] = [
    { Label: 'All View Types', Value: 'all' },
    { Label: 'Grid', Value: 'grid' },
    { Label: 'Cards', Value: 'cards' },
    { Label: 'Kanban', Value: 'kanban' },
    { Label: 'Chart', Value: 'chart' },
    { Label: 'Pivot', Value: 'pivot' },
    { Label: 'Timeline', Value: 'timeline' },
    { Label: 'Map', Value: 'map' },
  ];

  public readonly SortOptions: ViewsLibraryDropdownOption[] = [
    { Label: 'Recently Updated', Value: 'updated' },
    { Label: 'Name A–Z', Value: 'name' },
    { Label: 'Entity', Value: 'entity' },
  ];

  public readonly DisplayModeToggleOptions: ViewToggleOption[] = [
    { key: 'cards', icon: 'fa-solid fa-grip', title: 'Gallery cards' },
    { key: 'table', icon: 'fa-solid fa-list', title: 'Compact table' },
  ];

  public get HasActiveFilters(): boolean {
    return (
      this.ActiveScope !== 'all' ||
      Boolean(this.SelectedEntityId) ||
      Boolean(this.SelectedCategoryId) ||
      Boolean(this.SelectedProjectId) ||
      this.SelectedViewType !== 'all' ||
      this.SearchText.trim().length > 0
    );
  }

  public get LibrarySubtitle(): string {
    return 'Browse, filter, preview, and launch saved views across every accessible entity';
  }

  // ========================================
  // BaseResourceComponent Overrides
  // ========================================

  public override async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return data?.Name || 'Views';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-table-columns';
  }

  // ========================================
  // Lifecycle
  // ========================================

  public override async ngOnInit(): Promise<void> {
    super.ngOnInit();

    try {
      await UserInfoEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
      const prefs = ReadUserJsonSetting(
        USER_VIEWS_LIBRARY_PREFS_KEY,
        DEFAULT_USER_VIEWS_LIBRARY_PREFS,
        NormalizeUserViewsLibraryPrefs
      );
      this.ActiveScope = prefs.Scope;
      this.DisplayMode = prefs.DisplayMode;
      this.SortBy = prefs.SortBy;
      this.pinnedViewIds = ReadPinnedViewIdsFromUserSettings();

      this.applyQueryParams(this.GetQueryParams());
      await this.loadLibraryData(false);
    } catch (error) {
      console.error('[UserViewsLibrary] ngOnInit failed:', error);
    } finally {
      this.IsLoading = false;
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
      this.NotifyLoadComplete();
    }
  }

  public ngAfterViewInit(): void {
    this.registerAgentTools();
    this.publishAgentContext();
  }

  public override ngOnDestroy(): void {
    this.isDestroyed = true;
    void FlushPendingUserJsonSetting(USER_VIEWS_LIBRARY_PREFS_KEY);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.recomputeFilteredViews();
    this.syncPreviewFromQueryParam(params['viewId'] || null);
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  // ========================================
  // Data Loading
  // ========================================

  public async Refresh(): Promise<void> {
    this.IsLoading = true;
    this.cdr.markForCheck();
    try {
      await this.loadLibraryData(true);
    } finally {
      this.IsLoading = false;
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
    }
  }

  private async loadLibraryData(forceRefresh: boolean): Promise<void> {
    const provider = this.ProviderToUse;
    const currentUser = provider.CurrentUser;

    this.AccessibleEntities = provider.Entities
      .filter((e) => e.IncludeInAPI && e.GetUserPermisions(currentUser).CanRead)
      .sort((a, b) => a.DisplayNameOrName.localeCompare(b.DisplayNameOrName));

    this.NewViewEntityOptions = this.AccessibleEntities.map((e) => ({
      Label: e.DisplayNameOrName,
      Value: e.Name,
    }));

    const [categories] = await Promise.all([
      this.loadCategories(),
      this.safeConfigViewEngines(forceRefresh),
    ]);
    this.Categories = categories;
    this.pinnedViewIds = ReadPinnedViewIdsFromUserSettings();

    this.rebuildModelsAndOptions();
    void this.LoadViewProjectLinks();
    this.syncPreviewFromQueryParam(this.GetQueryParams()['viewId'] || null);
    this.publishAgentContext();
  }

  private async safeConfigViewEngines(forceRefresh: boolean): Promise<void> {
    await UserViewEngine.Instance.Config(forceRefresh, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    try {
      await ViewTypeEngine.Instance.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
    } catch {
      // ViewTypeEngine is optional when DisplayState provides fallback mode
    }
  }

  private async loadCategories(): Promise<MJUserViewCategoryEntity[]> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJUserViewCategoryEntity>({
        EntityName: 'MJ: User View Categories',
        OrderBy: 'Name ASC',
        ResultType: 'entity_object',
      });
      return result.Success && result.Results ? result.Results : [];
    } catch {
      return [];
    }
  }

  private rebuildModelsAndOptions(): void {
    const currentUserId = this.ProviderToUse.CurrentUser?.ID ?? null;
    const viewTypes = this.readViewTypesSafely();
    this.AllViews = BuildSavedViewCardModels({
      Views: UserViewEngine.Instance.AllViews ?? [],
      Entities: this.AccessibleEntities,
      Categories: this.Categories,
      CurrentUserId: currentUserId,
      PinnedViewIds: this.pinnedViewIds,
      ViewTypeNamesById: BuildViewTypeNameLookup(viewTypes),
      ViewTypes: viewTypes,
    });

    this.ScopeCounts = ComputeSavedViewScopeCounts(this.AllViews);
    this.buildDropdownOptions();
    this.recomputeFilteredViews();
  }

  private readViewTypesSafely(): ReadonlyArray<SavedViewTypeDescriptor> {
    try {
      return ViewTypeEngine.Instance.ViewTypes ?? [];
    } catch {
      return [];
    }
  }

  private buildDropdownOptions(): void {
    const entityMap = new Map<string, string>();
    for (const v of this.AllViews) {
      if (!entityMap.has(v.EntityID)) {
        entityMap.set(v.EntityID, v.EntityDisplayName);
      }
    }
    const sortedEntities = Array.from(entityMap.entries())
      .map(([Value, Label]) => ({ Value, Label }))
      .sort((a, b) => a.Label.localeCompare(b.Label));
    this.EntityFilterOptions = [{ Label: 'All Entities', Value: '' }, ...sortedEntities];

    const categoryOpts: ViewsLibraryDropdownOption[] = [{ Label: 'All Categories', Value: '' }];
    for (const cat of this.Categories) {
      categoryOpts.push({ Label: cat.Name, Value: cat.ID });
    }
    if (this.AllViews.some((v) => v.CategoryID === null)) {
      categoryOpts.push({ Label: 'Uncategorized', Value: '__uncategorized__' });
    }
    this.CategoryFilterOptions = categoryOpts;
  }

  private recomputeFilteredViews(): void {
    let list = FilterAndSortSavedViews(this.AllViews, {
      Scope: this.ActiveScope,
      EntityID: this.SelectedEntityId || null,
      CategoryID: this.SelectedCategoryId || null,
      ViewTypeKind: this.SelectedViewType,
      SearchText: this.SearchText,
      SortBy: this.SortBy,
    });
    if (this.SelectedProjectId) {
      const selectedProjectSet = new UUIDSet([this.SelectedProjectId]);
      list = list.filter((v) =>
        (this.ProjectsByViewId.Get(v.ID) ?? []).some((p) => selectedProjectSet.Has(p.ProjectID)),
      );
    }
    this.FilteredViews = list;

    if (this.PreviewedView) {
      const updated = this.AllViews.find((v) => UUIDsEqual(v.ID, this.PreviewedView!.ID)) ?? null;
      this.PreviewedView = updated;
    }
  }

  public async LoadViewProjectLinks(): Promise<void> {
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    if (!provider || !user) {
      return;
    }
    try {
      const [projects, linksMap] = await Promise.all([
        ProjectHubEngine.Instance.LoadAccessibleProjects({ IncludeArchived: false }, user, provider),
        this.AllViews.length > 0
          ? ProjectHubEngine.Instance.GetProjectsForRecords(
              'MJ: User Views',
              this.AllViews.map((v) => v.ID),
              user,
              provider,
            )
          : Promise.resolve(new UUIDMap<ProjectRecordLinkSummary[]>()),
      ]);
      this.AccessibleProjects = projects;
      this.ProjectsByViewId = linksMap;
      this.ProjectFilterOptions = [
        { Label: 'All Projects', Value: '' },
        ...projects.map((p) => ({ Label: p.Name, Value: p.ID })),
      ];
      if (this.SelectedProjectId) {
        this.recomputeFilteredViews();
      }
      this.cdr.markForCheck();
    } catch {
      this.ProjectFilterOptions = [{ Label: 'All Projects', Value: '' }];
    }
  }

  public GetProjectsForView(viewId: string): ProjectRecordLinkSummary[] {
    return this.ProjectsByViewId.Get(viewId) ?? [];
  }

  public OnProjectFilterChanged(projectId: unknown): void {
    this.SelectedProjectId = typeof projectId === 'string' ? projectId : '';
    this.recomputeFilteredViews();
    this.cdr.markForCheck();
  }

  public OpenLinkViewToProject(view: SavedViewCardModel, event?: Event): void {
    event?.stopPropagation();
    this.LinkingView = view;
    this.ShowLinkToProjectDialog = true;
    this.cdr.markForCheck();
  }

  public OpenProjectRecord(projectId: string): void {
    this.navigationService?.OpenEntityRecord('MJ: Projects', CompositeKey.FromID(projectId));
  }

  public async OnViewProjectLinkChanged(): Promise<void> {
    await this.LoadViewProjectLinks();
  }

  // ========================================
  // Filter, Scope & Display Handlers
  // ========================================

  public SetScope(scope: SavedViewScope): void {
    if (this.ActiveScope === scope) return;
    this.ActiveScope = scope;
    this.recomputeFilteredViews();
    this.persistPrefs();
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnSearchChanged(value: string): void {
    this.SearchText = value ?? '';
    this.recomputeFilteredViews();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnEntityFilterChanged(entityId: unknown): void {
    this.SelectedEntityId = typeof entityId === 'string' ? entityId : '';
    this.recomputeFilteredViews();
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnCategoryFilterChanged(categoryId: unknown): void {
    this.SelectedCategoryId = typeof categoryId === 'string' ? categoryId : '';
    this.recomputeFilteredViews();
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnViewTypeFilterChanged(viewType: unknown): void {
    const val = typeof viewType === 'string' ? viewType : 'all';
    if (
      val === 'all' ||
      val === 'grid' ||
      val === 'cards' ||
      val === 'kanban' ||
      val === 'chart' ||
      val === 'pivot' ||
      val === 'timeline' ||
      val === 'map' ||
      val === 'other'
    ) {
      this.SelectedViewType = val;
    } else {
      this.SelectedViewType = 'all';
    }
    this.recomputeFilteredViews();
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnSortChanged(sort: unknown): void {
    if (sort === 'updated' || sort === 'name' || sort === 'entity') {
      this.SortBy = sort;
      this.recomputeFilteredViews();
      this.persistPrefs();
      this.cdr.markForCheck();
    }
  }

  public OnDisplayModeChanged(mode: string): void {
    if (mode === 'cards' || mode === 'table') {
      this.DisplayMode = mode;
      this.persistPrefs();
      this.publishAgentContext();
      this.cdr.markForCheck();
    }
  }

  public ResetFilters(): void {
    this.ActiveScope = 'all';
    this.SelectedEntityId = '';
    this.SelectedCategoryId = '';
    this.SelectedProjectId = '';
    this.SelectedViewType = 'all';
    this.SearchText = '';
    this.recomputeFilteredViews();
    this.persistPrefs();
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  // ========================================
  // Preview Drawer & View Actions
  // ========================================

  public ToggleSemanticFinder(): void {
    this.ShowSemanticFinder = !this.ShowSemanticFinder;
    this.cdr.markForCheck();
  }

  public OnSemanticViewPicked(event: ViewQueryPickerSelectionEvent): void {
    if (!event || event.Kind !== 'view') {
      return;
    }
    const match = this.AllViews.find((v) => UUIDsEqual(v.ID, event.Id));
    if (match) {
      this.SelectViewForPreview(match);
      this.ShowSemanticFinder = false;
      this.cdr.markForCheck();
    }
  }

  public SelectViewForPreview(view: SavedViewCardModel): void {
    this.PreviewedView = view;
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public ClosePreviewDrawer(): void {
    this.PreviewedView = null;
    this.pushQueryParams();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public IsViewPreviewed(view: SavedViewCardModel): boolean {
    return Boolean(this.PreviewedView && UUIDsEqual(this.PreviewedView.ID, view.ID));
  }

  public async TogglePinView(view: SavedViewCardModel, event?: Event): Promise<void> {
    event?.stopPropagation();
    if (this.pinnedViewIds.Has(view.ID)) {
      this.pinnedViewIds.Delete(view.ID);
    } else {
      this.pinnedViewIds.Add(view.ID);
    }
    this.rebuildModelsAndOptions();
    this.publishAgentContext();
    this.cdr.markForCheck();
    await SavePinnedViewIdsToUserSettings(this.pinnedViewIds);
  }

  /** Opens the selected saved view directly in Data Explorer (`Data` tab with `?entity=&viewId=`). */
  public async OpenInDataExplorer(view: SavedViewCardModel, event?: Event): Promise<void> {
    event?.stopPropagation();
    const dataExplorerApp = this.findDataExplorerApp();
    if (dataExplorerApp) {
      await this.navigationService.SwitchToApp(dataExplorerApp.ID, 'Data', {
        entity: view.EntityName,
        viewId: view.ID,
      });
    } else {
      this.navigationService.OpenView(view.ID, view.Name);
    }
  }

  /** Opens the saved view in its own standalone `UserViewResource` tab. */
  public OpenInStandaloneTab(view: SavedViewCardModel, event?: Event): void {
    event?.stopPropagation();
    this.navigationService.OpenView(view.ID, view.Name, { forceNewTab: true });
  }

  /** Opens the underlying `MJ: User Views` record form to inspect sharing/permissions/settings. */
  public OpenViewRecord(view: SavedViewCardModel, event?: Event): void {
    event?.stopPropagation();
    this.navigationService.OpenEntityRecord('MJ: User Views', CompositeKey.FromID(view.ID));
  }

  /** Creates a personal duplicate of `view` owned by the current user. */
  public async DuplicateView(view: SavedViewCardModel, event?: Event): Promise<void> {
    event?.stopPropagation();
    if (this.IsMutating) return;
    this.IsMutating = true;
    this.cdr.markForCheck();
    try {
      const result = await DuplicateSavedView(view.View, this.ProviderToUse);
      if (!result.Success) {
        MJNotificationService.Instance.CreateSimpleNotification(
          result.ErrorMessage || 'Could not duplicate view.',
          'error',
          4000
        );
        return;
      }
      await UserViewEngine.Instance.RefreshCache(this.ProviderToUse.CurrentUser, this.ProviderToUse);
      this.rebuildModelsAndOptions();
      if (result.NewView) {
        const created = this.AllViews.find((v) => UUIDsEqual(v.ID, result.NewView!.ID)) ?? null;
        if (created) {
          this.PreviewedView = created;
        }
      }
      MJNotificationService.Instance.CreateSimpleNotification(
        `Created personal copy "${result.NewView?.Name ?? `${view.Name} (Copy)`}".`,
        'success',
        3000
      );
    } finally {
      this.IsMutating = false;
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
    }
  }

  /** Deletes a saved view after explicit user confirmation (gated on `view.UserCanDelete`). */
  public async DeleteView(view: SavedViewCardModel, event?: Event): Promise<void> {
    event?.stopPropagation();
    if (!view.UserCanDelete || this.IsMutating) {
      return;
    }
    const confirmed = await this.confirmService.ConfirmDelete({
      title: 'Delete Saved View',
      message: `Delete "${view.Name}"?`,
      detail: view.IsShared
        ? 'This view is shared with other users. Deleting it will remove access for everyone.'
        : 'This action cannot be undone.',
    });
    if (!confirmed) {
      return;
    }

    this.IsMutating = true;
    this.cdr.markForCheck();
    try {
      const deleted = await view.View.Delete();
      if (!deleted) {
        MJNotificationService.Instance.CreateSimpleNotification(
          view.View.LatestResult?.CompleteMessage || 'Failed to delete view.',
          'error',
          4500
        );
        return;
      }
      if (this.pinnedViewIds.Has(view.ID)) {
        this.pinnedViewIds.Delete(view.ID);
        await SavePinnedViewIdsToUserSettings(this.pinnedViewIds);
      }
      if (this.PreviewedView && UUIDsEqual(this.PreviewedView.ID, view.ID)) {
        this.PreviewedView = null;
      }
      await UserViewEngine.Instance.RefreshCache(this.ProviderToUse.CurrentUser, this.ProviderToUse);
      this.rebuildModelsAndOptions();
      this.publishAgentContext();
      MJNotificationService.Instance.CreateSimpleNotification(`Deleted "${view.Name}".`, 'success', 3000);
    } finally {
      this.IsMutating = false;
      if (!this.isDestroyed) {
        this.cdr.markForCheck();
      }
    }
  }

  // ========================================
  // + New View Entity Picker Dialog
  // ========================================

  public OpenNewViewDialog(): void {
    this.NewViewSelectedEntityName = this.AccessibleEntities[0]?.Name ?? '';
    this.ShowNewViewDialog = true;
    this.cdr.markForCheck();
  }

  public CloseNewViewDialog(): void {
    this.ShowNewViewDialog = false;
    this.cdr.markForCheck();
  }

  public async ConfirmNewView(): Promise<void> {
    const entityName = this.NewViewSelectedEntityName.trim();
    if (!entityName) {
      return;
    }
    this.ShowNewViewDialog = false;
    this.cdr.markForCheck();

    const dataExplorerApp = this.findDataExplorerApp();
    if (dataExplorerApp) {
      await this.navigationService.SwitchToApp(dataExplorerApp.ID, 'Data', {
        entity: entityName,
      });
    }
  }

  // ========================================
  // Query Params & Preferences Persistence
  // ========================================

  private applyQueryParams(params: Record<string, string>): void {
    const scope = params['scope'];
    if (scope === 'all' || scope === 'mine' || scope === 'shared' || scope === 'favorites') {
      this.ActiveScope = scope;
    }
    if (typeof params['entity'] === 'string') {
      const entity = this.ProviderToUse.EntityByName(params['entity']);
      this.SelectedEntityId = entity ? entity.ID : params['entity'];
    }
    if (typeof params['category'] === 'string') {
      this.SelectedCategoryId = params['category'];
    }
    const vt = params['viewType'];
    if (vt === 'all' || vt === 'grid' || vt === 'cards' || vt === 'kanban' || vt === 'chart' || vt === 'pivot' || vt === 'timeline' || vt === 'map') {
      this.SelectedViewType = vt;
    }
  }

  private syncPreviewFromQueryParam(viewId: string | null): void {
    if (!viewId) {
      return;
    }
    const match = this.AllViews.find((v) => UUIDsEqual(v.ID, viewId)) ?? null;
    if (match) {
      this.PreviewedView = match;
    }
  }

  private pushQueryParams(): void {
    this.UpdateQueryParams({
      scope: this.ActiveScope !== 'all' ? this.ActiveScope : null,
      entity: this.SelectedEntityId || null,
      category: this.SelectedCategoryId || null,
      viewType: this.SelectedViewType !== 'all' ? this.SelectedViewType : null,
      viewId: this.PreviewedView?.ID ?? null,
    });
  }

  private persistPrefs(): void {
    const prefs: UserViewsLibraryPrefs = {
      Scope: this.ActiveScope,
      DisplayMode: this.DisplayMode,
      SortBy: this.SortBy,
    };
    WriteUserJsonSettingDebounced(USER_VIEWS_LIBRARY_PREFS_KEY, prefs);
  }

  private findDataExplorerApp() {
    const apps = typeof this.appManager.GetAllApps === 'function' ? this.appManager.GetAllApps() : [];
    return (
      apps.find((a) => a.Name === 'Data Explorer') ??
      (typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null) ??
      null
    );
  }

  // ========================================
  // AI Agent Context & Client Tools
  // ========================================

  private publishAgentContext(): void {
    const visibleNames = BoundNameList(
      this.FilteredViews.map((v) => v.Name),
      VIEWS_LIBRARY_AGENT_NAME_CAP
    );
    this.navigationService.SetAgentContext(this, {
      Surface: 'UserViewsLibrary',
      ActiveScope: this.ActiveScope,
      SelectedEntityId: this.SelectedEntityId || null,
      SelectedCategoryId: this.SelectedCategoryId || null,
      SelectedViewType: this.SelectedViewType,
      SearchText: this.SearchText,
      DisplayMode: this.DisplayMode,
      TotalViewCount: this.AllViews.length,
      FilteredViewCount: this.FilteredViews.length,
      ScopeCounts: this.ScopeCounts,
      PreviewedViewId: this.PreviewedView?.ID ?? null,
      PreviewedViewName: this.PreviewedView?.Name ?? null,
      VisibleSavedViews: DescribeSavedViews(this.FilteredViews),
      VisibleViewNames: visibleNames,
      ...(this.FilteredViews.length > visibleNames.length ? { VisibleViewCount: this.FilteredViews.length } : {}),
    });
  }

  private registerAgentTools(): void {
    const self = this;
    this.navigationService.SetAgentClientTools(this, [
      ...BuildSavedViewAgentTools({
        get SavedViewsLoading() { return self.IsLoading; },
        get AccessibleSavedViews() { return self.AllViews; },
        get VisibleSavedViews() { return self.FilteredViews; },
        OpenSavedView: card => this.OpenInDataExplorer(card),
      }),
      {
        Name: 'SearchSavedViews',
        Description: 'Filter the Saved Views Library by search text (view name, entity, category, or owner).',
        ParameterSchema: {
          type: 'object',
          properties: { searchText: { type: 'string', description: 'Search text (empty clears search).' } },
        },
        Handler: async (params: Record<string, unknown>) => {
          this.OnSearchChanged(String(params['searchText'] ?? ''));
          return { Success: true, Data: { FilteredCount: this.FilteredViews.length } };
        },
      },
      {
        Name: 'FilterSavedViewsByScope',
        Description: 'Filter the Saved Views Library by ownership/pin scope (all, mine, shared, favorites).',
        ParameterSchema: {
          type: 'object',
          properties: { scope: { type: 'string', enum: ['all', 'mine', 'shared', 'favorites'] } },
          required: ['scope'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const scope = String(params['scope'] ?? '').toLowerCase();
          if (scope !== 'all' && scope !== 'mine' && scope !== 'shared' && scope !== 'favorites') {
            return { Success: false, ErrorMessage: `Invalid scope "${scope}". Expected all, mine, shared, or favorites.` };
          }
          this.SetScope(scope);
          return { Success: true, Data: { Scope: scope, FilteredCount: this.FilteredViews.length } };
        },
      },
      {
        Name: 'SelectSavedView',
        Description: 'Select a saved view by ID or name to inspect its details in the preview drawer.',
        ParameterSchema: SAVED_VIEW_PARAMETERS,
        Handler: params => UseSavedView(params, this.AllViews, card => this.SelectViewForPreview(card), this.IsLoading),
      },
      {
        Name: 'RefreshSavedViews',
        Description: 'Reload all accessible saved views and categories from the server.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.Refresh();
          return { Success: true, Data: { TotalViewCount: this.AllViews.length } };
        },
      },
    ]);
  }
}

/** Retains `UserViewsLibraryResourceComponent` from tree-shaking. */
export function LoadUserViewsLibraryResource(): void {
  // Intentionally empty — referencing the class prevents tree-shaking
  void UserViewsLibraryResourceComponent;
}
