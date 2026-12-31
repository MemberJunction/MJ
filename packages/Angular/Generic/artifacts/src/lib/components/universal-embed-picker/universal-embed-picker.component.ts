import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  OnDestroy,
  Output,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { QueryEngine, type MJArtifactEntity } from '@memberjunction/core-entities';
import {
  FilterAuthorizedQueries,
  FilterAuthorizedUserViews,
  GetResourcePermissionEngineForProvider,
  type ViewQueryPickerSelectionEvent,
  type ViewQueryQueryInput,
  type ViewQueryUserViewInput,
} from '@memberjunction/ng-entity-viewer';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type EmbedContractSpec,
  type EmbedDisplayMode,
  type EmbedSourceKind,
} from '@memberjunction/viewing-core';

/** Tab identifier for {@link UniversalEmbedPickerComponent}. */
export type UniversalEmbedPickerTab = 'user_views' | 'artifacts' | 'components' | 'queries_sheets';

/** Single selectable catalog entry displayed in {@link UniversalEmbedPickerComponent}. */
export interface UniversalEmbedCatalogItem {
  Id: string;
  Tab: UniversalEmbedPickerTab;
  SourceKind: EmbedSourceKind;
  DashboardID?: string;
  DashboardPartID?: string;
  Title: string;
  Subtitle: string;
  Description?: string;
  Icon: string;
  Badge: string;
  EntityName?: string;
  ViewName?: string;
  ViewTypeID?: string;
  ViewTypeName?: BuiltInViewTypeName | null;
  ArtifactTypeName?: string;
  QueryName?: string;
  ComponentName?: string;
}

/** Event emitted when the user confirms a selection in {@link UniversalEmbedPickerComponent}. */
export interface UniversalEmbedSelectionEvent {
  Spec: EmbedContractSpec;
  Label: string;
  Subtitle?: string;
  EntityName?: string;
  ViewName?: string;
  ViewTypeID?: string;
  ViewTypeName?: BuiltInViewTypeName | null;
  ArtifactTypeName?: string;
  QueryName?: string;
  ComponentName?: string;
  /** Optional Diagram page selector (`'flow'` for Workflow embeds, §2.7.1). */
  PageID?: string;
  /** OLE embed mode (`'Link'` standalone or `'Inline'` delegated child; Workflow always uses `'Link'`, §2.7.1). */
  EmbedMode?: 'Link' | 'Inline';
}

/** Maximum catalog rows fetched per source category when opening the universal picker. */
const PICKER_CATALOG_MAX_ROWS = 150; // Keeps modal catalog responsive while showing active views/artifacts

interface TabDefinition {
  Id: UniversalEmbedPickerTab;
  Label: string;
  Icon: string;
}

const ALL_PICKER_TABS: readonly TabDefinition[] = [
  { Id: 'user_views', Label: 'User Views', Icon: 'fa-solid fa-table-cells-large' },
  { Id: 'artifacts', Label: 'Artifacts', Icon: 'fa-solid fa-cubes' },
  { Id: 'components', Label: 'Components', Icon: 'fa-solid fa-bolt' },
  { Id: 'queries_sheets', Label: 'Queries & Sheets', Icon: 'fa-solid fa-database' },
];

/**
 * Unified searchable embed picker shared by MJ Docs (`/embed`, `/view`), MJ Sheets (`+ Embed`),
 * and MJ Slides (`+ Embed`).
 *
 * Lets users pick any Saved User View (all 10 ViewTypes), MJ Artifact, Interactive Component,
 * Saved Query, or Sheet, configure `DisplayMode` (`live` / `card` / `snapshot`) and optional
 * `ViewTypeOverride`, and emits a strongly-typed {@link EmbedContractSpec}.
 */
@Component({
  standalone: false,
  selector: 'mj-universal-embed-picker',
  templateUrl: './universal-embed-picker.component.html',
  styleUrls: ['./universal-embed-picker.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UniversalEmbedPickerComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  private _visible = false;
  private _allowedTabs: ReadonlyArray<UniversalEmbedPickerTab> | null = null;
  private _initialTab: UniversalEmbedPickerTab = 'user_views';
  private _excludeArtifactIDs: ReadonlySet<string> | null = null;
  private _catalogItems: UniversalEmbedCatalogItem[] | null = null;
  private initialized = false;
  private searchGeneration = 0;
  private searchTimer?: ReturnType<typeof setTimeout>;
  private afterID?: string;
  private artifactOnly = false;
  public MoreArtifacts = false;

  @Input()
  public get ArtifactOnlyMode(): boolean { return this.artifactOnly; }
  public set ArtifactOnlyMode(value: boolean) {
    if (value === this.artifactOnly) return;
    this.artifactOnly = value;
    this.cancelSearch();
    this.resetDraftSelection();
    if (this.initialized && this._visible && !this._catalogItems) void this.LoadCatalog();
  }

  public ngOnDestroy(): void {
    this.cancelSearch();
  }

  private cancelSearch(): void {
    this.searchGeneration++;
    clearTimeout(this.searchTimer);
    this.MoreArtifacts = false;
    this.IsLoading = false;
  }

  public Search(text: string): void {
    this.SearchQuery = text;
    if (!this.ArtifactOnlyMode || this._catalogItems) {
      this.ensureDefaultSelection();
      return;
    }
    this.cancelSearch();
    this.loadedItems = [];
    this.SelectedItem = null;
    this.IsLoading = true;
    // Wait for a short typing pause before issuing a server search.
    this.searchTimer = setTimeout(() => void this.LoadArtifacts(), 250);
  }

  public async LoadArtifacts(append = false): Promise<void> {
    if (!this.ArtifactOnlyMode || this._catalogItems) return;
    const provider = this.ProviderToUse;
    const user = provider.CurrentUser;
    const generation = ++this.searchGeneration;
    this.IsLoading = true;
    this.LoadError = null;
    this.MoreArtifacts = false;
    if (!append) {
      this.SelectedItem = null;
      this.loadedItems = [];
    }
    this.cdr.markForCheck();
    try {
      const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJArtifactEntity, 'ID' | 'Name' | 'Type' | 'Description'>>({
        EntityName: 'MJ: Artifacts', ResultType: 'simple', Fields: ['ID', 'Name', 'Type', 'Description'],
        UserSearchString: this.SearchQuery.trim() || undefined, OrderBy: 'ID', MaxRows: PICKER_CATALOG_MAX_ROWS,
        AfterKey: append && this.afterID ? CompositeKey.FromID(this.afterID) : undefined,
      }, user);
      if (generation !== this.searchGeneration || this.ProviderToUse !== provider || !UUIDsEqual(user.ID, provider.CurrentUser.ID)) return;
      if (!result.Success) throw new Error('Library search failed.');
      this.loadedItems.push(...this.mapArtifactItems(result.Results));
      this.afterID = result.Results.at(-1)?.ID;
      this.MoreArtifacts = !!this.afterID && result.Results.length === PICKER_CATALOG_MAX_ROWS;
      this.ensureDefaultSelection();
    } catch {
      if (generation === this.searchGeneration) this.LoadError = 'Could not search the Library. Try again.';
    } finally {
      if (generation === this.searchGeneration) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }
  private catalogLoaded = false;

  public readonly BuiltInViewTypeOptions: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

  public ActiveTab: UniversalEmbedPickerTab = 'user_views';
  public SearchQuery = '';
  public SelectedViewTypeFilter: BuiltInViewTypeName | 'All' = 'All';
  public SelectedItem: UniversalEmbedCatalogItem | null = null;
  public SelectedDisplayMode: EmbedDisplayMode = 'live';
  public SelectedViewTypeOverride: BuiltInViewTypeName | '' = '';
  public SelectedPageID = '';
  public SelectedEmbedMode: 'Link' | 'Inline' = 'Link';
  public CustomTitle = '';
  public IsLoading = false;
  public LoadError: string | null = null;

  private loadedItems: UniversalEmbedCatalogItem[] = [];

  @Input() Title = 'Embed Live View or Artifact';

  @Input()
  get Visible(): boolean {
    return this._visible;
  }
  set Visible(value: boolean) {
    const next = Boolean(value);
    const wasVisible = this._visible;
    this._visible = next;
    if (!next) this.cancelSearch();
    if (next && !wasVisible) {
      this.resetDraftSelection();
      if (this.initialized && !this._catalogItems) {
        void this.LoadCatalog();
      }
    }
    this.cdr.markForCheck();
  }

  @Input()
  get AllowedTabs(): ReadonlyArray<UniversalEmbedPickerTab> | null {
    return this._allowedTabs;
  }
  set AllowedTabs(value: ReadonlyArray<UniversalEmbedPickerTab> | null) {
    this._allowedTabs = value;
    if (!this.artifactOnly && value && value.length > 0 && !value.includes(this.ActiveTab)) {
      this.ActiveTab = value[0];
    }
    this.cdr.markForCheck();
  }

  @Input()
  get InitialTab(): UniversalEmbedPickerTab {
    return this._initialTab;
  }
  set InitialTab(value: UniversalEmbedPickerTab) {
    this._initialTab = value;
    this.ActiveTab = this.artifactOnly ? 'artifacts' : value;
    this.cdr.markForCheck();
  }

  @Input()
  get ExcludeArtifactIDs(): ReadonlySet<string> | null {
    return this._excludeArtifactIDs;
  }
  set ExcludeArtifactIDs(value: ReadonlySet<string> | null) {
    this._excludeArtifactIDs = value;
    this.cdr.markForCheck();
  }

  /** Optional host-supplied catalog items (skips network fetch when provided). */
  @Input()
  get CatalogItems(): UniversalEmbedCatalogItem[] | null {
    return this._catalogItems;
  }
  set CatalogItems(value: UniversalEmbedCatalogItem[] | null) {
    this._catalogItems = value;
    if (value) {
      this.loadedItems = [...value];
      this.catalogLoaded = true;
      this.ensureDefaultSelection();
    }
    this.cdr.markForCheck();
  }

  @Output() EmbedSelected = new EventEmitter<UniversalEmbedSelectionEvent>();
  @Output() Cancelled = new EventEmitter<void>();

  ngOnInit(): void {
    this.initialized = true;
    this.ActiveTab = this.artifactOnly ? 'artifacts' : this._initialTab;
    if (this._visible && !this._catalogItems) {
      void this.LoadCatalog();
    }
  }

  /** Visible tabs filtered by {@link AllowedTabs}. */
  public get VisibleTabs(): readonly TabDefinition[] {
    if (this.ArtifactOnlyMode) return ALL_PICKER_TABS.filter(tab => tab.Id === 'artifacts');
    if (!this._allowedTabs || this._allowedTabs.length === 0) {
      return ALL_PICKER_TABS;
    }
    return ALL_PICKER_TABS.filter((t) => this._allowedTabs!.includes(t.Id));
  }

  /** Filtered catalog entries matching the active tab, search query, and ViewType filter chip. */
  public get FilteredItems(): UniversalEmbedCatalogItem[] {
    const query = this.SearchQuery.trim().toLowerCase();
    const excluded = this.buildExcludedSet();

    return this.loadedItems.filter((item) => {
      if (this.ArtifactOnlyMode ? item.SourceKind !== 'artifact' : item.Tab !== this.ActiveTab) {
        return false;
      }
      if (
        (item.SourceKind === 'artifact' || item.SourceKind === 'component_spec') &&
        excluded.has(item.Id.trim().toLowerCase())
      ) {
        return false;
      }
      if (
        this.ActiveTab === 'user_views' &&
        this.SelectedViewTypeFilter !== 'All' &&
        item.ViewTypeName !== this.SelectedViewTypeFilter
      ) {
        return false;
      }
      if (!query || (this.ArtifactOnlyMode && !this._catalogItems)) {
        return true;
      }
      const haystack = `${item.Title} ${item.Subtitle} ${item.Description ?? ''} ${item.Badge} ${item.EntityName ?? ''}`.toLowerCase();
      return haystack.includes(query);
    });
  }

  /** Count of items available in a given tab. */
  public GetTabCount(tab: UniversalEmbedPickerTab): number {
    const excluded = this.buildExcludedSet();
    return this.loadedItems.filter(
      (i) =>
        (this.ArtifactOnlyMode ? i.SourceKind === 'artifact' : i.Tab === tab) &&
        !(
          (i.SourceKind === 'artifact' || i.SourceKind === 'component_spec') &&
          excluded.has(i.Id.trim().toLowerCase())
        ),
    ).length;
  }

  public SelectTab(tab: UniversalEmbedPickerTab): void {
    this.ActiveTab = tab;
    if (tab !== 'user_views') {
      this.SelectedViewTypeFilter = 'All';
    }
    this.ensureDefaultSelection();
    this.cdr.markForCheck();
  }

  public SelectViewTypeFilter(filter: BuiltInViewTypeName | 'All'): void {
    this.SelectedViewTypeFilter = filter;
    this.ensureDefaultSelection();
    this.cdr.markForCheck();
  }

  public SelectItem(item: UniversalEmbedCatalogItem): void {
    this.SelectedItem = item;
    this.SelectedViewTypeOverride = '';
    this.SelectedPageID = this.isWorkflowItem(item) ? 'flow' : '';
    this.SelectedEmbedMode = 'Link';
    this.CustomTitle = '';
    this.cdr.markForCheck();
  }

  public get IsSelectedDiagram(): boolean {
    return this.isDiagramItem(this.SelectedItem);
  }

  public get IsSelectedWorkflow(): boolean {
    return this.isWorkflowItem(this.SelectedItem);
  }

  private isDiagramItem(item: UniversalEmbedCatalogItem | null): boolean {
    return item?.SourceKind === 'artifact' && (item.ArtifactTypeName ?? '').trim().toLowerCase() === 'diagram';
  }

  private isWorkflowItem(item: UniversalEmbedCatalogItem | null): boolean {
    return item?.SourceKind === 'artifact' && (item.ArtifactTypeName ?? '').trim().toLowerCase() === 'workflow';
  }

  public SelectDisplayMode(mode: EmbedDisplayMode): void {
    this.SelectedDisplayMode = mode;
    this.cdr.markForCheck();
  }

  private sourceBinding(item: UniversalEmbedCatalogItem): Pick<EmbedContractSpec, 'SourceKind' | 'TargetId' | 'DashboardID' | 'DashboardPartID'> {
    switch (item.SourceKind) {
      case 'dashboard_part':
        return { SourceKind: item.SourceKind, TargetId: item.DashboardID || item.Id,
          DashboardID: item.DashboardID || item.Id, DashboardPartID: item.DashboardPartID };
      case 'artifact':
      case 'component_spec':
      case 'entity_records':
      case 'user_view':
      case 'saved_query':
        return { SourceKind: item.SourceKind, TargetId: item.Id };
      default: {
        const exhaustive: never = item.SourceKind;
        throw new Error(`Unsupported embed source ${exhaustive}`);
      }
    }
  }

  public OnConfirm(): void {
    if (!this.SelectedItem || (this.ArtifactOnlyMode && (this.SelectedItem.SourceKind !== 'artifact' || this.IsLoading))) {
      return;
    }
    const item = this.SelectedItem;
    const override =
      item.SourceKind === 'user_view' && this.SelectedViewTypeOverride
        ? NormalizeBuiltInViewTypeName(this.SelectedViewTypeOverride)
        : null;

    const spec: EmbedContractSpec = {
      ...this.sourceBinding(item),
      VersionId: null,
      DisplayMode: this.ArtifactOnlyMode ? 'snapshot' : this.SelectedDisplayMode,
      ViewTypeOverride: override,
      TitleOverride: this.CustomTitle.trim() || null,
      RefreshPolicy: this.ArtifactOnlyMode || this.SelectedDisplayMode === 'snapshot' ? 'manual' : 'on_open',
    };

    const isWorkflow = this.isWorkflowItem(item);
    const isDiagram = this.isDiagramItem(item);
    const resolvedPageId = isWorkflow ? 'flow' : isDiagram ? (this.SelectedPageID.trim() || undefined) : undefined;
    const resolvedEmbedMode: 'Link' | 'Inline' = isWorkflow ? 'Link' : this.SelectedEmbedMode;

    this.EmbedSelected.emit({
      Spec: spec,
      Label: this.CustomTitle.trim() || item.Title,
      Subtitle: item.Subtitle,
      EntityName: item.EntityName,
      ViewName: item.ViewName,
      ViewTypeID: item.ViewTypeID,
      ViewTypeName: override ?? item.ViewTypeName ?? null,
      ArtifactTypeName: item.ArtifactTypeName,
      QueryName: item.QueryName,
      ComponentName: item.ComponentName,
      ...(resolvedPageId ? { PageID: resolvedPageId } : {}),
      ...(item.SourceKind === 'artifact' ? { EmbedMode: resolvedEmbedMode } : {}),
    });
  }

  public OnCancel(): void {
    this.Cancelled.emit();
  }

  /** Whether the host supplied catalog items explicitly (skips remote fetch & embedded hybrid picker). */
  public get HasHostCatalogItems(): boolean {
    return this._catalogItems !== null;
  }

  /** Handles selection from the embedded `<mj-view-query-picker>` inside Docs/Sheets/Slides embed dialogs. */
  public OnHybridPickerSelected(event: ViewQueryPickerSelectionEvent): void {
    if (!event) {
      return;
    }
    const existing = this.loadedItems.find(
      (i) => i.Id === event.Id && ((event.Kind === 'view' && i.SourceKind === 'user_view') || (event.Kind === 'query' && i.SourceKind === 'saved_query')),
    );
    if (existing) {
      this.SelectItem(existing);
      return;
    }
    const synthetic: UniversalEmbedCatalogItem = {
      Id: event.Id,
      Tab: event.Kind === 'view' ? 'user_views' : 'queries_sheets',
      SourceKind: event.Kind === 'view' ? 'user_view' : 'saved_query',
      Title: event.Name,
      Subtitle: event.Kind === 'view' ? `${event.Item.PreviewBadgeLabel} · ${event.EntityName || 'Entity View'}` : 'Saved Query',
      Description: event.Item.Description || undefined,
      Icon: event.Item.Icon,
      Badge: event.Kind === 'view' ? event.Item.PreviewBadgeLabel : 'Query',
      EntityName: event.EntityName || undefined,
      ViewName: event.Kind === 'view' ? event.Name : undefined,
      ViewTypeID: event.Item.ViewTypeId ?? undefined,
      ViewTypeName: event.Item.ViewTypeName,
      QueryName: event.Kind === 'query' ? event.Name : undefined,
    };
    this.loadedItems = [synthetic, ...this.loadedItems];
    this.SelectItem(synthetic);
  }

  /** Loads User Views, View Types, Artifacts, Components, and Queries via `ProviderToUse`. */
  public async LoadCatalog(): Promise<void> {
    if (this._catalogItems) {
      return;
    }
    const provider = this.ProviderToUse;
    if (!provider) {
      return;
    }
    if (this.ArtifactOnlyMode) return this.LoadArtifacts();
    const generation = ++this.searchGeneration;
    try {
      this.IsLoading = true;
      this.LoadError = null;
      this.cdr.markForCheck();

      const rv = RunView.FromMetadataProvider(provider);
      const user = provider.CurrentUser;
      const permissionEngine = GetResourcePermissionEngineForProvider(provider);
      await permissionEngine.Config(false, user, provider);
      const [viewsRes, viewTypesRes, artifactsRes, componentsRes] = await rv.RunViews(
        [
          {
            EntityName: 'MJ: User Views',
            Fields: ['ID', 'Name', 'UserID', 'Entity', 'EntityID', 'ViewTypeID', 'Description', 'IsShared'],
            OrderBy: 'Name',
            MaxRows: PICKER_CATALOG_MAX_ROWS,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: View Types',
            Fields: ['ID', 'Name', 'DisplayName'],
            OrderBy: 'Name',
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Artifacts',
            Fields: ['ID', 'Name', 'Type', 'Description'],
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: PICKER_CATALOG_MAX_ROWS,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Components',
            Fields: ['ID', 'Name', 'Title', 'Description'],
            OrderBy: 'Name',
            MaxRows: PICKER_CATALOG_MAX_ROWS,
            ResultType: 'simple',
          },
        ],
        user,
      );

      // Strict permission gate on User Views: Owner OR (IsShared AND approved ResourcePermission) AND entity Read
      const authorizedViewRows = FilterAuthorizedUserViews(
        (viewsRes?.Results ?? []) as ViewQueryUserViewInput[],
        user,
        permissionEngine,
        provider,
      );

      // Strict permission gate on Queries: Status === 'Approved' AND UserHasRunPermissions(user)
      const queryEngine = QueryEngine.GetProviderInstance<QueryEngine>(provider, QueryEngine) as QueryEngine;
      await queryEngine.Config(false, user, provider);
      const authorizedQueryRows = FilterAuthorizedQueries(
        (queryEngine.Queries ?? []) as unknown as ViewQueryQueryInput[],
        user,
      );

      const viewTypeMap = this.buildViewTypeLookup(
        (viewTypesRes?.Results ?? []) as Array<{ ID?: string; Name?: string; DisplayName?: string }>,
      );

      const items: UniversalEmbedCatalogItem[] = [
        ...this.mapUserViewItems(authorizedViewRows, viewTypeMap),
        ...this.mapArtifactItems(
          (artifactsRes?.Results ?? []) as Array<{
            ID?: string;
            Name?: string;
            Type?: string;
            Description?: string | null;
          }>,
        ),
        ...this.mapComponentItems(
          (componentsRes?.Results ?? []) as Array<{
            ID?: string;
            Name?: string;
            Title?: string | null;
            Description?: string | null;
          }>,
        ),
        ...this.mapQueryItems(authorizedQueryRows),
      ];

      if (generation !== this.searchGeneration) return;
      this.loadedItems = items;
      this.catalogLoaded = true;
      this.ensureDefaultSelection();
    } catch (err) {
      if (generation !== this.searchGeneration) return;
      LogError(err);
      this.LoadError = err instanceof Error ? err.message : 'Failed to load embed catalog.';
    } finally {
      if (generation === this.searchGeneration) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private resetDraftSelection(): void {
    this.SearchQuery = '';
    this.SelectedViewTypeFilter = 'All';
    this.SelectedDisplayMode = 'live';
    this.SelectedViewTypeOverride = '';
    this.SelectedPageID = '';
    this.SelectedEmbedMode = 'Link';
    this.CustomTitle = '';
    this.ActiveTab = this.artifactOnly ? 'artifacts' :
      this._allowedTabs && this._allowedTabs.length > 0 && !this._allowedTabs.includes(this._initialTab)
        ? this._allowedTabs[0]
        : this._initialTab;
    if (this.catalogLoaded) {
      this.ensureDefaultSelection();
    }
  }

  private ensureDefaultSelection(): void {
    const visible = this.FilteredItems;
    if (!this.SelectedItem || !visible.some((v) => UUIDsEqual(v.Id, this.SelectedItem?.Id) && v.Tab === this.SelectedItem?.Tab)) {
      this.SelectedItem = visible[0] ?? null;
    }
  }

  private buildExcludedSet(): Set<string> {
    const set = new Set<string>();
    if (this._excludeArtifactIDs) {
      for (const id of this._excludeArtifactIDs) {
        const normalized = id.trim().toLowerCase();
        if (normalized) {
          set.add(normalized);
        }
      }
    }
    return set;
  }

  private buildViewTypeLookup(
    rows: Array<{ ID?: string; Name?: string; DisplayName?: string }>,
  ): Map<string, BuiltInViewTypeName> {
    const map = new Map<string, BuiltInViewTypeName>();
    for (const row of rows) {
      const canonical = NormalizeBuiltInViewTypeName(row.Name);
      if (row.ID && canonical) {
        map.set(row.ID.trim().toLowerCase(), canonical);
      }
    }
    return map;
  }

  private mapUserViewItems(
    rows: ReadonlyArray<{ ID?: string; Name?: string; Entity?: string | null; ViewTypeID?: string | null; Description?: string | null }>,
    viewTypeMap: Map<string, BuiltInViewTypeName>,
  ): UniversalEmbedCatalogItem[] {
    const items: UniversalEmbedCatalogItem[] = [];
    for (const row of rows) {
      if (!row.ID || !row.Name) continue;
      const vtName: BuiltInViewTypeName =
        (row.ViewTypeID ? viewTypeMap.get(row.ViewTypeID.trim().toLowerCase()) : undefined) ?? 'Grid';
      items.push({
        Id: row.ID,
        Tab: 'user_views',
        SourceKind: 'user_view',
        Title: row.Name,
        Subtitle: `${vtName} · ${row.Entity || 'Entity View'}`,
        Description: row.Description ?? undefined,
        Icon: this.iconForViewType(vtName),
        Badge: vtName,
        EntityName: row.Entity || undefined,
        ViewName: row.Name,
        ViewTypeID: row.ViewTypeID ?? undefined,
        ViewTypeName: vtName,
      });
    }
    return items;
  }

  private mapArtifactItems(
    rows: Array<Partial<Pick<MJArtifactEntity, 'ID' | 'Name' | 'Type' | 'Description'>>>,
  ): UniversalEmbedCatalogItem[] {
    const items: UniversalEmbedCatalogItem[] = [];
    for (const row of rows) {
      if (!row.ID || !row.Name) continue;
      const typeName = row.Type || 'Artifact';
      const lower = typeName.toLowerCase();
      const isSheet = lower.includes('sheet') || lower.includes('excel');
      const isComponent = lower.includes('component');
      const tab: UniversalEmbedPickerTab = this.ArtifactOnlyMode ? 'artifacts' : isSheet
        ? 'queries_sheets'
        : isComponent
          ? 'components'
          : 'artifacts';
      items.push({
        Id: row.ID,
        Tab: tab,
        SourceKind: 'artifact',
        Title: row.Name,
        Subtitle: typeName,
        Description: row.Description ?? undefined,
        Icon: isSheet
          ? 'fa-solid fa-file-excel'
          : isComponent
            ? 'fa-solid fa-bolt'
            : lower === 'diagram'
              ? 'fa-solid fa-shapes'
              : lower === 'workflow'
                ? 'fa-solid fa-diagram-project'
                : lower === 'image production'
                  ? 'fa-solid fa-wand-magic-sparkles'
                  : lower === 'video production'
                    ? 'fa-solid fa-clapperboard'
                    : lower === 'audio production'
                      ? 'fa-solid fa-microphone-lines'
                      : lower === 'media'
                        ? 'fa-solid fa-photo-film'
                        : lower === 'image'
                          ? 'fa-solid fa-image'
                          : lower === 'video'
                            ? 'fa-solid fa-video'
                            : lower === 'audio'
                              ? 'fa-solid fa-volume-high'
                              : lower.includes('slide') || lower.includes('present')
                                ? 'fa-solid fa-display'
                                : lower.includes('whiteboard')
                                  ? 'fa-solid fa-chalkboard'
                                  : 'fa-solid fa-file-lines',
        Badge: typeName,
        ArtifactTypeName: typeName,
      });
    }
    return items;
  }

  private mapComponentItems(
    rows: Array<{ ID?: string; Name?: string; Title?: string | null; Description?: string | null }>,
  ): UniversalEmbedCatalogItem[] {
    const items: UniversalEmbedCatalogItem[] = [];
    for (const row of rows) {
      if (!row.ID || !row.Name) continue;
      items.push({
        Id: row.ID,
        Tab: 'components',
        SourceKind: 'component_spec',
        Title: row.Title || row.Name,
        Subtitle: `MJ Component · ${row.Name}`,
        Description: row.Description ?? undefined,
        Icon: 'fa-solid fa-bolt',
        Badge: 'Component',
        ComponentName: row.Name,
        ArtifactTypeName: 'Component',
      });
    }
    return items;
  }

  private mapQueryItems(
    rows: ReadonlyArray<{ ID?: string; Name?: string; Description?: string | null; Category?: string | null }>,
  ): UniversalEmbedCatalogItem[] {
    const items: UniversalEmbedCatalogItem[] = [];
    for (const row of rows) {
      if (!row.ID || !row.Name) continue;
      items.push({
        Id: row.ID,
        Tab: 'queries_sheets',
        SourceKind: 'saved_query',
        Title: row.Name,
        Subtitle: row.Category ? `Saved Query · ${row.Category}` : 'Saved Query',
        Description: row.Description ?? undefined,
        Icon: 'fa-solid fa-database',
        Badge: 'Query',
        QueryName: row.Name,
      });
    }
    return items;
  }

  private iconForViewType(vt: BuiltInViewTypeName): string {
    switch (vt) {
      case 'Chart':
        return 'fa-solid fa-chart-column';
      case 'Pivot':
        return 'fa-solid fa-table-cells';
      case 'Kanban':
        return 'fa-solid fa-columns';
      case 'Cards':
        return 'fa-solid fa-grip';
      case 'Timeline':
        return 'fa-solid fa-timeline';
      case 'Gantt':
        return 'fa-solid fa-chart-gantt';
      case 'Map':
        return 'fa-solid fa-map-location-dot';
      case 'Calendar':
        return 'fa-solid fa-calendar-days';
      case 'Cluster':
        return 'fa-solid fa-diagram-project';
      case 'TagCloud':
        return 'fa-solid fa-cloud';
      case 'Graph':
        return 'fa-solid fa-circle-nodes';
      case 'Hierarchy':
        return 'fa-solid fa-sitemap';
      case 'Grid':
      default:
        return 'fa-solid fa-table';
    }
  }
}
