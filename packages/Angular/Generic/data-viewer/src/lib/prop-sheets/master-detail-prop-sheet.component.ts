import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { IMetadataProvider } from '@memberjunction/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  ClampMasterDetailMaxDepth,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  SanitizeDashboardDetailPanelConfig,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  ResolveEffectiveDetailLayout,
  type BuiltInViewTypeName,
  type DisplayRecord,
  type DrilldownTargetPanelConfig,
  type GridDetailDashboardPanelConfig,
  type GridDetailFormContributionPanelConfig,
  type GridDetailNestedViewType,
  type GridDetailPanelConfig,
  type GridDetailPanelLayout,
  type GridDetailQueryParamBinding,
  type GridDetailRecordOverviewPanelConfig,
  type GridDetailRelatedQueryPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailRowFilterBinding,
  type GridDetailSelfHierarchyPanelConfig,
  type GridMasterDetailSlotConfig,
  type IDatasetSchema,
  type RowBindingTransform,
  type RowBindingValueSource,
  type RowFilterBindingOp,
  type SelfReferencingFieldMatch,
} from '@memberjunction/display-core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  BaseGridDashboardDetailDriver,
  GRID_DASHBOARD_DETAIL_DRIVER_KEY,
  MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
  type DashboardDetailCatalogProvider,
  type GridDashboardDetailCatalogItem,
  type GridDashboardDetailCatalogResult,
} from '../contracts/grid-dashboard-detail.contracts';
import {
  AnalyzeDatasetGrain,
  CompileQueryBindings,
  CompileViewFilterBindings,
  DiscoverDrilldownTargets,
  GetIncludeNonApprovedDrilldownQueries,
  IsMJDatasetSchema,
  ListAccessibleSavedViewsForEntity,
  SetIncludeNonApprovedDrilldownQueries,
  type AccessibleDrilldownQueryOption,
  type DatasetEntityAnchor,
  type DatasetGrainAnalysis,
  type DrilldownDiscoveryResult,
  type IMJDatasetSchema,
  type RecommendedFormContributionTarget,
  type RecommendedRelatedQueryTarget,
  type RecommendedRelatedViewTarget,
  type SavedViewSummaryOption,
} from '@memberjunction/viewing-core';

/** Active inline add-panel picker category. */
export type MasterDetailAddPickerMode =
  | 'none'
  | 'related-view'
  | 'related-query'
  | 'form-contribution'
  | 'dashboard';

/** Result snapshot rendered by the synchronous "Test on Row 1" preview. */
export interface Row1PreviewResult {
  readonly Ok: boolean;
  readonly Summary: string;
  readonly Detail: string;
}

const ROW_BINDING_TRANSFORMS: readonly { Value: RowBindingTransform; Label: string }[] = [
  { Value: 'identity', Label: 'As-is' },
  { Value: 'date-bucket-start', Label: 'Date Bucket Start' },
  { Value: 'date-bucket-end-exclusive', Label: 'Date Bucket End (Excl.)' },
  { Value: 'date-bucket-end-inclusive', Label: 'Date Bucket End (Incl.)' },
  { Value: 'as-array', Label: 'As Array' },
  { Value: 'as-string', Label: 'As String' },
  { Value: 'as-number', Label: 'As Number' },
  { Value: 'as-year', Label: 'Extract Year' },
];

const ROW_FILTER_OPS: readonly { Value: RowFilterBindingOp; Label: string }[] = [
  { Value: 'eq', Label: '= (or IS NULL)' },
  { Value: 'date-bucket', Label: 'Date Bucket Range' },
  { Value: 'in', Label: 'IN (...)' },
  { Value: 'gte', Label: '>=' },
  { Value: 'lte', Label: '<=' },
  { Value: 'contains', Label: 'Contains' },
];

const MAX_RECOMMENDATIONS_SHOWN = 6; // Keeps 1-click recommendation list compact and scannable inside property drawers

/**
 * Unified L2A Schema-Driven Master-Detail & Drilldown Property Sheet (`<mj-master-detail-prop-sheet>`).
 *
 * Shared cleanly by BOTH `<mj-entity-viewer>` (`GridViewPropSheetComponent`) AND `<mj-query-viewer>`
 * with zero circular dependencies. Operates over any `IMJDatasetSchema` / `IDatasetSchema` and
 * supports both Grid Master-Detail multi-panel configuration and single-target `drilldownTarget`
 * configuration for Chart, Pivot, Map, Kanban, Cards, TagCloud, Cluster, and Graph modalities.
 */
@Component({
  standalone: true,
  selector: 'mj-master-detail-prop-sheet',
  imports: [CommonModule, FormsModule, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  styleUrls: ['./master-detail-prop-sheet.component.css'],
  templateUrl: "./master-detail-prop-sheet.component.html",
})
export class MasterDetailPropSheetComponent extends BaseAngularComponent implements OnInit, OnChanges, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly dashboardCatalogProvider: DashboardDetailCatalogProvider | null = inject(
    MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
    { optional: true },
  );

  @Input() public Schema: IMJDatasetSchema | IDatasetSchema | null = null;
  @Input() public Config: GridMasterDetailSlotConfig | null = null;
  @Input() public SampleRow: DisplayRecord | null = null;
  @Input() public SampleRows: readonly DisplayRecord[] = [];
  @Input() public ParentQueryParameters: Record<string, unknown> | null = null;
  @Input() public ShowDiscoveryBanner = false;
  @Input() public DrilldownTargetMode = false;
  @Input() public DrilldownTarget: DrilldownTargetPanelConfig | null = null;
  @Input() public ShowEnableToggle = true;
  @Input() public ShowExistingPanels = true;

  @Output() public readonly ConfigChange = new EventEmitter<GridMasterDetailSlotConfig>();
  @Output() public readonly DrilldownTargetChange = new EventEmitter<DrilldownTargetPanelConfig | null>();
  @Output() public readonly DiscoveryBannerDismissed = new EventEmitter<void>();

  public readonly NestedViewTypes: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;
  public readonly MaxDepthLimit = MAX_MASTER_DETAIL_DEPTH_LIMIT;
  public readonly Transforms = ROW_BINDING_TRANSFORMS;
  public readonly FilterOps = ROW_FILTER_OPS;

  public GrainAnalysis: DatasetGrainAnalysis | null = null;
  public Discovery: DrilldownDiscoveryResult | null = null;
  public DashboardCatalog: GridDashboardDetailCatalogResult = { DirectMatches: [], ForeignKeyMatches: [] };
  public SelfReferencingFields: SelfReferencingFieldMatch[] = [];
  public IncludeNonApprovedQueries = false;
  public ActivePicker: MasterDetailAddPickerMode = 'none';
  public PickerSearch = '';

  private readonly savedViewsByEntityLower = new Map<string, SavedViewSummaryOption[]>();
  private readonly loadingSavedViews = new Set<string>();
  private readonly row1PreviewByPanelId = new Map<string, Row1PreviewResult>();
  private discoveryGeneration = 0;
  private destroyed = false;
  private initialized = false;

  public get IsMasterDetailEnabled(): boolean {
    return Boolean(this.Config?.enabled);
  }

  public get EffectiveLayout(): GridDetailPanelLayout {
    return ResolveEffectiveDetailLayout(this.Config);
  }

  public get EffectiveMaxDepth(): number {
    return ClampMasterDetailMaxDepth(this.Config?.maxDepth ?? DEFAULT_MASTER_DETAIL_MAX_DEPTH);
  }

  public get ActivePanels(): readonly GridDetailPanelConfig[] {
    if (this.DrilldownTargetMode) {
      return this.DrilldownTarget ? [this.DrilldownTarget] : [];
    }
    return this.Config?.panels ?? [];
  }

  public get GrainAnchors(): readonly DatasetEntityAnchor[] {
    return this.GrainAnalysis?.Anchors ?? [];
  }

  public get IsAggregatedOrComputedGrain(): boolean {
    return (
      this.GrainAnalysis?.Grain === 'dimension-aggregation' ||
      this.GrainAnalysis?.Grain === 'computed-projection'
    );
  }

  public get SourceFieldNames(): string[] {
    return (this.Schema?.Fields ?? []).map((f) => f.Name);
  }

  public get TopRecommendedViews(): readonly RecommendedRelatedViewTarget[] {
    return (this.Discovery?.RelatedViews ?? []).slice(0, MAX_RECOMMENDATIONS_SHOWN);
  }

  public get TopRecommendedQueries(): readonly RecommendedRelatedQueryTarget[] {
    return (this.Discovery?.RelatedQueries ?? []).slice(0, MAX_RECOMMENDATIONS_SHOWN);
  }

  public get TopRecommendedContributions(): readonly RecommendedFormContributionTarget[] {
    return (this.Discovery?.FormContributions ?? []).slice(0, MAX_RECOMMENDATIONS_SHOWN);
  }

  public get AllFormContributions(): readonly RecommendedFormContributionTarget[] {
    return this.Discovery?.FormContributions ?? [];
  }

  public get HasMatchedDashboards(): boolean {
    return (
      this.DashboardCatalog.DirectMatches.length > 0 ||
      this.DashboardCatalog.ForeignKeyMatches.length > 0
    );
  }

  public get FilteredDirectDashboards(): readonly GridDashboardDetailCatalogItem[] {
    const q = this.PickerSearch.trim().toLowerCase();
    const list = this.DashboardCatalog.DirectMatches;
    if (!q) return list;
    return list.filter(
      (d) =>
        d.DashboardName.toLowerCase().includes(q) ||
        d.BoundEntityName.toLowerCase().includes(q) ||
        (d.Description ?? '').toLowerCase().includes(q),
    );
  }

  public get FilteredForeignKeyDashboards(): readonly GridDashboardDetailCatalogItem[] {
    const q = this.PickerSearch.trim().toLowerCase();
    const list = this.DashboardCatalog.ForeignKeyMatches;
    if (!q) return list;
    return list.filter(
      (d) =>
        d.DashboardName.toLowerCase().includes(q) ||
        d.BoundEntityName.toLowerCase().includes(q) ||
        (d.SourceForeignKeyField ?? '').toLowerCase().includes(q) ||
        (d.SourceForeignKeyDisplayName ?? '').toLowerCase().includes(q),
    );
  }

  public get TotalRecommendationCount(): number {
    const includeViews = this.DrilldownTargetMode || this.ShowExistingPanels;
    const includeContribs = !this.DrilldownTargetMode && this.ShowExistingPanels;
    return (
      (includeViews ? (this.Discovery?.RelatedViews.length ?? 0) : 0) +
      (this.Discovery?.RelatedQueries.length ?? 0) +
      (includeContribs ? (this.Discovery?.FormContributions.length ?? 0) : 0)
    );
  }

  public get FilteredRelatedViews(): readonly RecommendedRelatedViewTarget[] {
    const q = this.PickerSearch.trim().toLowerCase();
    const all = this.Discovery?.RelatedViews ?? [];
    if (!q) return all;
    return all.filter(
      (v) =>
        v.DisplayLabel.toLowerCase().includes(q) ||
        v.RelatedEntityName.toLowerCase().includes(q) ||
        v.MatchReason.toLowerCase().includes(q),
    );
  }

  public get FilteredAccessibleQueries(): readonly AccessibleDrilldownQueryOption[] {
    const q = this.PickerSearch.trim().toLowerCase();
    const all = this.Discovery?.AccessibleQueries ?? [];
    if (!q) return all;
    return all.filter(
      (item) =>
        item.QueryName.toLowerCase().includes(q) ||
        (item.CategoryName ?? '').toLowerCase().includes(q) ||
        (item.Description ?? '').toLowerCase().includes(q),
    );
  }

  public ngOnInit(): void {
    this.IncludeNonApprovedQueries = GetIncludeNonApprovedDrilldownQueries();
    this.initialized = true;
    this.refreshAnalysisAndDiscovery();
    this.preloadSavedViewsForActivePanels();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (!this.initialized) {
      return;
    }
    if (changes['Schema'] || changes['Provider'] || changes['SampleRows'] || changes['ParentQueryParameters']) {
      this.refreshAnalysisAndDiscovery();
    }
    if (changes['Config'] || changes['DrilldownTarget']) {
      this.preloadSavedViewsForActivePanels();
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.discoveryGeneration++;
  }

  public FormatGrainBadge(grain: DatasetGrainAnalysis['Grain']): string {
    switch (grain) {
      case 'single-entity':
        return 'Entity-Keyed';
      case 'multi-entity-join':
        return 'Multi-Entity Join';
      case 'dimension-aggregation':
        return 'Aggregated';
      case 'computed-projection':
        return 'Computed';
    }
  }

  public OnDismissDiscoveryBanner(): void {
    this.DiscoveryBannerDismissed.emit();
  }

  public OnToggleEnabledEvent(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.OnToggleEnabled(Boolean(target?.checked));
  }

  public OnToggleEnabled(enabled: boolean): void {
    this.emitMasterDetailPatch({ enabled });
  }

  public OnLayoutChange(layout: GridDetailPanelLayout): void {
    this.emitMasterDetailPatch({ layout });
  }

  public OnMaxDepthChange(rawDepth: number): void {
    this.emitMasterDetailPatch({ maxDepth: ClampMasterDetailMaxDepth(Number(rawDepth)) });
  }

  public TogglePicker(mode: MasterDetailAddPickerMode): void {
    this.ActivePicker = this.ActivePicker === mode ? 'none' : mode;
    this.PickerSearch = '';
    this.cdr.markForCheck();
  }

  public OnToggleIncludeNonApprovedEvent(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.OnToggleIncludeNonApprovedQueries(Boolean(target?.checked));
  }

  public OnToggleIncludeNonApprovedQueries(include: boolean): void {
    this.IncludeNonApprovedQueries = include;
    void SetIncludeNonApprovedDrilldownQueries(include);
    this.refreshAnalysisAndDiscovery();
  }

  public OnAddRecommendedView(rec: RecommendedRelatedViewTarget): void {
    const panel: GridDetailRelatedViewPanelConfig = {
      ...rec.SuggestedPanel,
      id: this.buildUniquePanelId(rec.SuggestedPanel.id),
    };
    this.addOrReplacePanel(panel);
    this.ActivePicker = 'none';
  }

  public OnAddRecommendedQuery(rec: RecommendedRelatedQueryTarget): void {
    const panel: GridDetailRelatedQueryPanelConfig = {
      ...rec.SuggestedPanel,
      id: this.buildUniquePanelId(rec.SuggestedPanel.id),
      parameterBindings: rec.SuggestedPanel.parameterBindings.map((b) => ({ ...b })),
    };
    this.addOrReplacePanel(panel);
    this.ActivePicker = 'none';
  }

  public OnSelectAccessibleQuery(query: AccessibleDrilldownQueryOption): void {
    const recommended = this.Discovery?.RelatedQueries.find((r) => UUIDsEqual(r.QueryID, query.QueryID));
    if (recommended) {
      this.OnAddRecommendedQuery(recommended);
      return;
    }
    const defaultBindings: GridDetailQueryParamBinding[] = query.Parameters
      .filter((p) => p.IsRequired && !p.IsServerSet)
      .map((p) => ({
        parameterName: p.Name,
        source: 'row-field',
        parentField: '',
        transform: p.Type === 'array' ? 'as-array' : 'identity',
        required: true,
      }));
    const panel: GridDetailRelatedQueryPanelConfig = {
      id: this.buildUniquePanelId(`rq-${query.QueryName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
      type: 'related-query',
      title: query.QueryName,
      queryId: query.QueryID,
      queryName: query.QueryName,
      parameterBindings: defaultBindings,
      viewType: 'inherit',
      showOpenFullButton: true,
    };
    this.addOrReplacePanel(panel);
    this.ActivePicker = 'none';
  }

  public OnAddRecommendedContribution(rec: RecommendedFormContributionTarget): void {
    const panel: GridDetailFormContributionPanelConfig = {
      ...rec.SuggestedPanel,
      id: this.buildUniquePanelId(rec.SuggestedPanel.id),
    };
    this.addOrReplacePanel(panel);
    this.ActivePicker = 'none';
  }

  public OnAddMatchedDashboard(item: GridDashboardDetailCatalogItem): void {
    const slug = item.DashboardName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const isQuery = IsMJDatasetSchema(this.Schema) && this.Schema.SourceKind === 'query';
    const anchor = this.GrainAnchors[0];
    const title = item.MatchKind === 'foreign-key' && item.SourceForeignKeyDisplayName
      ? `${item.DashboardName} (${item.SourceForeignKeyDisplayName})`
      : item.DashboardName;
    const rawPanel: GridDetailDashboardPanelConfig = {
      id: this.buildUniquePanelId(`dash-${slug}`),
      type: 'dashboard',
      kind: 'dashboard',
      title,
      dashboardId: item.DashboardID,
      dashboardName: item.DashboardName,
      boundEntityName: item.BoundEntityName,
      ...(item.SourceForeignKeyField ? { sourceForeignKeyField: item.SourceForeignKeyField } : {}),
      ...(isQuery && anchor && !item.SourceForeignKeyField
        ? { entityAnchor: { entityName: anchor.EntityName, keyField: anchor.KeyField } }
        : {}),
      showOpenFullButton: true,
    };
    const sanitized = SanitizeDashboardDetailPanelConfig(rawPanel);
    if (!sanitized) {
      return;
    }
    const duplicate = this.ActivePanels.some(
      (p) =>
        p.type === 'dashboard' &&
        UUIDsEqual(p.dashboardId, sanitized.dashboardId) &&
        (p.sourceForeignKeyField ?? '').trim().toLowerCase() === (sanitized.sourceForeignKeyField ?? '').trim().toLowerCase(),
    );
    if (duplicate) {
      this.ActivePicker = 'none';
      return;
    }
    this.addOrReplacePanel(sanitized);
    this.ActivePicker = 'none';
  }

  public OnToggleDashboardOpenFullEvent(index: number, event: Event): void {
    const target = event.target as HTMLInputElement | null;
    const current = this.ActivePanels[index];
    if (!current || current.type !== 'dashboard') return;
    this.replacePanelAt(index, { ...current, showOpenFullButton: Boolean(target?.checked) });
  }

  public OnAddRecordOverview(): void {
    const anchor = this.GrainAnchors[0];
    const isQuery = IsMJDatasetSchema(this.Schema) && this.Schema.SourceKind === 'query';
    const panel: GridDetailRecordOverviewPanelConfig = {
      id: this.buildUniquePanelId('overview'),
      type: 'record-overview',
      title: 'Record Overview',
      columns: 3,
      showOpenRecordButton: Boolean(!isQuery || anchor),
      ...(isQuery && anchor ? { entityAnchor: { entityName: anchor.EntityName, keyField: anchor.KeyField } } : {}),
    };
    this.addOrReplacePanel(panel);
  }

  public OnAddSelfHierarchy(): void {
    const first = this.SelfReferencingFields[0];
    if (!first) return;
    const panel: GridDetailSelfHierarchyPanelConfig = {
      id: this.buildUniquePanelId('self-hierarchy'),
      type: 'self-hierarchy',
      title: `Child ${this.Schema?.DisplayName ?? this.Schema?.Name ?? 'Records'}`,
      parentKeyField: first.FieldName,
      showEmptyChildrenState: true,
    };
    this.addOrReplacePanel(panel);
  }

  public OnRemovePanel(index: number): void {
    if (this.DrilldownTargetMode) {
      this.DrilldownTargetChange.emit(null);
      return;
    }
    const nextPanels = [...this.ActivePanels];
    const removed = nextPanels.splice(index, 1)[0];
    if (removed) {
      this.row1PreviewByPanelId.delete(removed.id);
    }
    this.emitMasterDetailPatch({ panels: nextPanels });
  }

  public OnUpdatePanelField(
    index: number,
    field: 'title' | 'viewType' | 'savedViewId',
    value: string | GridDetailNestedViewType | undefined,
  ): void {
    const panel = this.ActivePanels[index];
    if (!panel) return;
    const updated: GridDetailPanelConfig = { ...panel, [field]: value } as GridDetailPanelConfig;
    this.replacePanelAt(index, updated);
  }

  public FormatAnchorValue(anchor?: { entityName: string; keyField: string }): string {
    if (!anchor?.entityName || !anchor?.keyField) return '';
    return `${anchor.entityName}::${anchor.keyField}`;
  }

  public OnUpdateEntityAnchor(index: number, encoded: string): void {
    const panel = this.ActivePanels[index];
    if (!panel || (panel.type !== 'form-contribution' && panel.type !== 'record-overview')) return;
    const [entityName, keyField] = encoded.split('::');
    const updated = {
      ...panel,
      entityAnchor: entityName && keyField ? { entityName, keyField } : undefined,
    };
    this.replacePanelAt(index, updated);
  }

  public OnAddQueryParamBinding(panelIndex: number): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-query') return;
    const nextBindings: GridDetailQueryParamBinding[] = [
      ...panel.parameterBindings,
      {
        parameterName: '',
        source: 'row-field',
        parentField: this.SourceFieldNames[0] ?? '',
        transform: 'identity',
      },
    ];
    this.replacePanelAt(panelIndex, { ...panel, parameterBindings: nextBindings });
  }

  public OnUpdateQueryBinding(
    panelIndex: number,
    bindingIndex: number,
    patch: Partial<{
      source: RowBindingValueSource;
      parentField: string;
      parentParam: string;
      staticValue: string;
      transform: RowBindingTransform;
      parameterName: string;
    }>,
  ): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-query') return;
    const nextBindings = panel.parameterBindings.map((b, i) => (i === bindingIndex ? { ...b, ...patch } : b));
    this.replacePanelAt(panelIndex, { ...panel, parameterBindings: nextBindings });
  }

  public OnRemoveQueryBinding(panelIndex: number, bindingIndex: number): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-query') return;
    const nextBindings = panel.parameterBindings.filter((_, i) => i !== bindingIndex);
    this.replacePanelAt(panelIndex, { ...panel, parameterBindings: nextBindings });
  }

  public OnAddViewFilterBinding(panelIndex: number): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-view') return;
    const nextBindings: GridDetailRowFilterBinding[] = [
      ...(panel.filterBindings ?? []),
      {
        targetField: '',
        op: 'eq',
        source: 'row-field',
        parentField: this.SourceFieldNames[0] ?? '',
        matchNullAsIsNull: true,
        provenance: this.IsAggregatedOrComputedGrain ? 'computed-explicit' : 'exact-attribute',
      },
    ];
    this.replacePanelAt(panelIndex, { ...panel, filterBindings: nextBindings });
  }

  public OnUpdateViewFilterBinding(
    panelIndex: number,
    bindingIndex: number,
    patch: Partial<{
      source: RowBindingValueSource;
      parentField: string;
      parentParam: string;
      staticValue: string;
      op: RowFilterBindingOp;
      targetField: string;
    }>,
  ): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-view') return;
    const nextBindings = (panel.filterBindings ?? []).map((b, i) => (i === bindingIndex ? { ...b, ...patch } : b));
    this.replacePanelAt(panelIndex, { ...panel, filterBindings: nextBindings });
  }

  public OnRemoveViewFilterBinding(panelIndex: number, bindingIndex: number): void {
    const panel = this.ActivePanels[panelIndex];
    if (!panel || panel.type !== 'related-view') return;
    const nextBindings = (panel.filterBindings ?? []).filter((_, i) => i !== bindingIndex);
    this.replacePanelAt(panelIndex, { ...panel, filterBindings: nextBindings });
  }

  /** Synchronously evaluates the configured bindings against Row 1 and displays the exact resolved SQL or Parameters. */
  public OnTestPanelOnRow1(panel: GridDetailRelatedQueryPanelConfig | GridDetailRelatedViewPanelConfig): void {
    const sample = this.SampleRow ?? this.SampleRows[0] ?? null;
    if (!sample) {
      this.row1PreviewByPanelId.set(panel.id, {
        Ok: false,
        Summary: 'No sample row loaded',
        Detail: 'Run the view or query first to preview compiled bindings on Row 1.',
      });
      this.cdr.markForCheck();
      return;
    }

    if (panel.type === 'related-query') {
      const targetMeta = this.Discovery?.AccessibleQueries.find((q) => UUIDsEqual(q.QueryID, panel.queryId));
      const fallbackInfo = !targetMeta
        ? (this.Provider?.Queries ?? []).find((q) => UUIDsEqual(q.ID, panel.queryId))
        : null;
      const targetParams =
        targetMeta?.Parameters ??
        (fallbackInfo?.Parameters ?? []).map((p) => ({
          Name: p.Name,
          Type: p.Type,
          IsRequired: Boolean(p.IsRequired),
          DefaultValue: p.DefaultValue ?? null,
          IsServerSet: Boolean((p as { IsServerSet?: boolean }).IsServerSet),
        }));
      const compiled = CompileQueryBindings(panel, sample, targetParams, {
        ParentQueryParameters: this.ParentQueryParameters,
        SourceSchema: this.Schema,
      });
      if (compiled.Ok) {
        this.row1PreviewByPanelId.set(panel.id, {
          Ok: true,
          Summary: `Row 1 Query Parameters (${compiled.ResolvedSummary})`,
          Detail: JSON.stringify(compiled.Parameters, null, 2),
        });
      } else {
        this.row1PreviewByPanelId.set(panel.id, {
          Ok: false,
          Summary: `Binding failed (${compiled.Reason})`,
          Detail: compiled.Error,
        });
      }
      this.cdr.markForCheck();
      return;
    }

    const compiled = CompileViewFilterBindings(panel, sample, {
      ParentQueryParameters: this.ParentQueryParameters,
      SourceSchema: this.Schema,
      RelatedEntity: this.Provider?.EntityByName(panel.relatedEntityName) ?? null,
      DefaultParentKeyField: this.Schema?.KeyFields?.[0] ?? 'ID',
    });
    if (compiled.Ok) {
      this.row1PreviewByPanelId.set(panel.id, {
        Ok: true,
        Summary: 'Row 1 PlatformSQL ExtraFilter',
        Detail: `SQL Server: ${compiled.Filter.sqlserver}\nPostgreSQL: ${compiled.Filter.postgresql}`,
      });
    } else {
      this.row1PreviewByPanelId.set(panel.id, {
        Ok: false,
        Summary: `Filter failed (${compiled.Reason})`,
        Detail: compiled.Error,
      });
    }
    this.cdr.markForCheck();
  }

  public GetRow1Preview(panelId: string): Row1PreviewResult | null {
    return this.row1PreviewByPanelId.get(panelId) ?? null;
  }

  public GetSavedViewsForEntityName(entityName: string): readonly SavedViewSummaryOption[] {
    return this.savedViewsByEntityLower.get(entityName.trim().toLowerCase()) ?? [];
  }

  private addOrReplacePanel(panel: GridDetailPanelConfig): void {
    if (this.DrilldownTargetMode) {
      if (panel.type === 'related-view' || panel.type === 'related-query') {
        this.DrilldownTargetChange.emit(panel);
        this.preloadSavedViewsForActivePanels(panel);
      }
      return;
    }
    const nextPanels = [...this.ActivePanels, panel];
    this.emitMasterDetailPatch({ enabled: true, panels: nextPanels });
    this.preloadSavedViewsForActivePanels(panel);
  }

  private replacePanelAt(index: number, updated: GridDetailPanelConfig): void {
    if (this.DrilldownTargetMode) {
      if (updated.type === 'related-view' || updated.type === 'related-query') {
        this.DrilldownTargetChange.emit(updated);
      }
      return;
    }
    const nextPanels = this.ActivePanels.map((p, i) => (i === index ? updated : p));
    this.emitMasterDetailPatch({ panels: nextPanels });
  }

  private emitMasterDetailPatch(patch: Partial<GridMasterDetailSlotConfig>): void {
    const next: GridMasterDetailSlotConfig = {
      ...(this.Config ?? { enabled: true }),
      ...patch,
    };
    this.ConfigChange.emit(next);
  }

  private buildUniquePanelId(base: string): string {
    const clean = base.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'panel';
    const existing = new Set(this.ActivePanels.map((p) => p.id));
    if (!existing.has(clean)) return clean;
    let suffix = 2;
    while (existing.has(`${clean}-${suffix}`)) suffix++;
    return `${clean}-${suffix}`;
  }

  private refreshAnalysisAndDiscovery(): void {
    this.GrainAnalysis = AnalyzeDatasetGrain(this.Schema, this.SampleRows);
    this.SelfReferencingFields = DetectSelfReferencingFields(this.Schema);
    const generation = ++this.discoveryGeneration;
    const provider = this.ProviderToUse;
    if (!this.Schema || !provider) {
      this.Discovery = null;
      this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
      this.cdr.markForCheck();
      return;
    }
    void this.loadDashboardCatalog(provider, generation);
    void DiscoverDrilldownTargets(this.Schema, provider, provider.CurrentUser, {
      IncludeNonApprovedQueries: this.IncludeNonApprovedQueries,
      SampleRows: this.SampleRows,
    }).then((result) => {
      if (this.destroyed || generation !== this.discoveryGeneration) return;
      this.Discovery = result;
      this.GrainAnalysis = result.Grain;
      this.preloadSavedViewsForActivePanels();
      this.cdr.markForCheck();
    }).catch(() => {
      if (this.destroyed || generation !== this.discoveryGeneration) return;
      this.Discovery = null;
      this.cdr.markForCheck();
    });
  }

  private preloadSavedViewsForActivePanels(extra?: GridDetailPanelConfig): void {
    const provider = this.ProviderToUse;
    if (!provider) return;
    const panels = extra ? [...this.ActivePanels, extra] : this.ActivePanels;
    for (const panel of panels) {
      if (panel.type !== 'related-view' || !panel.relatedEntityName) continue;
      const key = panel.relatedEntityName.trim().toLowerCase();
      if (this.savedViewsByEntityLower.has(key) || this.loadingSavedViews.has(key)) continue;
      const entity = provider.EntityByName(panel.relatedEntityName);
      if (!entity) continue;
      this.loadingSavedViews.add(key);
      void ListAccessibleSavedViewsForEntity(entity.ID, provider, provider.CurrentUser)
        .then((views) => {
          if (!this.destroyed) {
            this.savedViewsByEntityLower.set(key, views);
            this.cdr.markForCheck();
          }
        })
        .catch(() => {
          if (!this.destroyed) {
            this.savedViewsByEntityLower.set(key, []);
          }
        })
        .finally(() => {
          this.loadingSavedViews.delete(key);
        });
    }
  }

  private resolveDashboardCatalogProvider(): DashboardDetailCatalogProvider | null {
    if (this.dashboardCatalogProvider) {
      return this.dashboardCatalogProvider;
    }
    try {
      if (!MJGlobal.Instance.ClassFactory.GetRegistration(BaseGridDashboardDetailDriver, GRID_DASHBOARD_DETAIL_DRIVER_KEY)) {
        return null;
      }
      return MJGlobal.Instance.ClassFactory.CreateInstance<BaseGridDashboardDetailDriver>(
        BaseGridDashboardDetailDriver,
        GRID_DASHBOARD_DETAIL_DRIVER_KEY,
      ) ?? null;
    } catch {
      return null;
    }
  }

  private async loadDashboardCatalog(provider: IMetadataProvider, generation: number): Promise<void> {
    const catalogProvider = this.resolveDashboardCatalogProvider();
    const targetEntityName = IsMJDatasetSchema(this.Schema) && this.Schema.SourceKind === 'query'
      ? (this.GrainAnchors[0]?.EntityName ?? '')
      : (this.Schema?.Name || this.GrainAnchors[0]?.EntityName || '');
    const entityInfo = targetEntityName && typeof provider.EntityByName === 'function' ? provider.EntityByName(targetEntityName) : null;
    if (!catalogProvider || !entityInfo) {
      if (!this.destroyed && generation === this.discoveryGeneration) {
        this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
        this.cdr.markForCheck();
      }
      return;
    }
    try {
      const result = await catalogProvider.ListDashboardsForEntity(entityInfo, provider, provider.CurrentUser);
      if (this.destroyed || generation !== this.discoveryGeneration) return;
      this.DashboardCatalog = result;
      this.cdr.markForCheck();
    } catch {
      if (!this.destroyed && generation === this.discoveryGeneration) {
        this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
        this.cdr.markForCheck();
      }
    }
  }
}
