import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ComponentRef,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  QueryList,
  ViewChild,
  ViewChildren,
  reflectComponentType,
  Type,
  ViewContainerRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DOCUMENT } from '@angular/common';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { AnnounceLive, type StructuralDocument } from '@memberjunction/ui-primitives-core/core';
import {
  BuildDrilldownSqlFilterPredicates,
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  EnrichDrilldownPredicate,
  HydrateDrilldownTabs,
  NormalizePersistedDrilldownTabs,
  OpenOrFocusDrilldownTab,
  ResolveActiveDrilldownTabId,
  type BuiltInViewTypeName,
  type CompositeFilterDescriptor,
  type DisplayRecord,
  type DrilldownTargetPanelConfig,
  type GridMasterDetailSlotConfig,
  type DrilldownTabPredicate,
  type HydratedDrilldownTab,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type PersistedDrilldownTab,
  type SortState,
  type TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MJDrilldownTabsPaneController,
  type MapGeoResolver,
} from '@memberjunction/display-core/dom';
import {
  AnalyzeDatasetGrain,
  IsMJDatasetSchema,
  ViewTypeRegistryCore,
  type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import type { IViewingDataSource } from '@memberjunction/viewing-core/datasources';
import type {
  DataViewTypeOption,
  IDataRenderer,
  IDataViewTypeDescriptor,
  ViewTypeRowLike,
} from '../contracts/data-renderer.contracts';
import {
  AfterViewTypeSwitchEventArgs,
  BeforeViewTypeSwitchEventArgs,
  DataViewerCellEditEventArgs,
  DataViewerConfigureDrilldownEventArgs,
  DataViewerDataRequest,
  DataViewerDrilldownNavigateEventArgs,
  DataViewerDrilldownRequest,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
  DataViewerRowExpandEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
  DataViewerUniversalFilterEventArgs,
  DataViewerUniversalSortEventArgs,
} from '../contracts/data-viewer.events';
import {
  ApplyUniversalRefinements,
  DoViewTypeKeysMatch,
  GetViewTypeConfigEntry,
  MapLegacyTimelineToGanttConfig,
  ResolveEffectiveViewType,
  UpdateUniversalSettings,
  UpsertViewTypeConfigEntry,
} from '../helpers/display-config.helper';
import { ProjectRowsForFLS, CollectDeniedFieldNames, ResolvePrimaryKeyField } from '../helpers/fls-fk.helper';
import { MJ_DATA_VIEWER_COMPONENT_TOKEN } from '../contracts/data-viewer-nesting.token';
import { DataViewTypeRegistry } from '../registry/data-view-type.registry';
import {
  GridRowDetailComposerComponent,
  type DetailOpenRecordEvent,
} from '../renderers/grid-row-detail-composer.component';

/**
 * Source-agnostic L2A Angular `<mj-data-viewer>` orchestrating all 13 PascalCase
 * `IDataRenderer` implementations over pure L1A widgets.
 *
 * Accepts EITHER an `IViewingDataSource` (Entity, Saved Query, or Runtime) OR raw
 * `Data` + `Schema` + canonical `IDisplayConfiguration`. Preserves universal
 * `searchText`, `clientFilter`, `sort`, `fieldOverrides`, and `conditionalFormatRules`
 * across every view switch, enforces FLS/FK rules, delegates legacy `Timeline` views
 * with `layoutMode: 'gantt'` cleanly to `GanttViewType`, and propagates synchronous
 * `MJCancellableEventArgs` (`Before*`/`After*`) up to L3A/host callers.
 */
@Component({
  standalone: true,
  selector: 'mj-data-viewer',
  host: { 'data-mj-ui-layer': 'L2A', 'data-mj-ui-name': 'mj-data-viewer' },
  providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useFactory: () => MJDataViewerComponent }],
  imports: [CommonModule, FormsModule, GridRowDetailComposerComponent],
  templateUrl: './data-viewer.component.html',
  styleUrls: ['./data-viewer.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class MJDataViewerComponent extends BaseAngularComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly doc = inject(DOCUMENT, { optional: true });
  private static nextInstanceId = 0;
  private static readonly searchReloadDebounceMs = 250; // 250ms typing debounce before reloading DataSource

  @ViewChild('rendererHost', { read: ViewContainerRef, static: true })
  private rendererHost?: ViewContainerRef;

  @ViewChild('splitPanel', { static: false })
  private splitPanelRef?: ElementRef<HTMLDivElement>;

  @ViewChild('drilldownHost', { static: false })
  private drilldownHostRef?: ElementRef<HTMLDivElement>;

  @ViewChildren('switcherTab')
  private switcherTabs?: QueryList<ElementRef<HTMLButtonElement>>;

  public readonly ViewerId = `mj-data-viewer-${++MJDataViewerComponent.nextInstanceId}`;

  private dataSource: IViewingDataSource<DisplayRecord> | null = null;
  private rawData: DisplayRecord[] = [];
  private schema: IMJDatasetSchema | IDatasetSchema | null = null;
  private displayConfig: IDisplayConfiguration | null = null;
  private viewTypes: ViewTypeRowLike[] | null = null;
  private activeViewType: BuiltInViewTypeName | string = 'Grid';
  private requestedViewType: BuiltInViewTypeName | string = 'Grid';
  private selectedKeys: string[] = [];
  private geoResolver: MapGeoResolver | null = null;
  private drilldownTabs: PersistedDrilldownTab[] = [];
  private activeDrilldownTabId: string | null = null;
  private drilldownPreMatchedById = new Map<string, DisplayRecord[]>();
  private drilldownPaneController: MJDrilldownTabsPaneController | null = null;
  private splitDragCleanup: (() => void) | null = null;
  public DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public IsDraggingDrilldownSplit = false;
  private readOnly = false;
  private loading = false;
  private totalRowCount = 0;
  private serverSorted = false;
  private nestingDepth = 0;
  private ancestorKeys: readonly string[] = [];
  private parentQueryParameters: Record<string, unknown> | null = null;
  public ActiveDrilldownContextRow: DisplayRecord = {};
  public ActiveDrilldownTargetSlot: GridMasterDetailSlotConfig | null = null;
  private extraDescriptors: IDataViewTypeDescriptor[] = [];
  private isInitialized = false;
  private destroyed = false;
  private activeRendererRef: ComponentRef<IDataRenderer<unknown>> | null = null;
  private activeRendererKey = '';
  private rendererUnsubscribes: Array<() => void> = [];
  private loadSequence = 0;
  private searchReloadTimer: ReturnType<typeof setTimeout> | null = null;

  public AvailableViewTypes: DataViewTypeOption[] = [];
  public RefinedData: DisplayRecord[] = [];
  public SearchDraft = '';
  public ErrorMessage: string | null = null;
  public LiveAnnouncement = '';
  public DelegatedFromTimeline = false;

  // ── Inputs (strict PascalCase, setter-driven) ──────────────────────────────

  @Input()
  public set DataSource(value: IViewingDataSource<DisplayRecord> | null) {
    if (value === this.dataSource) return;
    this.cancelPendingSearchReload();
    this.dataSource = value ?? null;
    if (value) {
      this.schema = value.Schema;
      const sourceCfg = value.GetDisplayConfiguration();
      if (sourceCfg) {
        this.displayConfig = sourceCfg;
        this.SearchDraft = sourceCfg.universalSettings?.searchText ?? '';
      }
      this.recomputeOptionsAndData();
      this.resolveActiveFromRequest();
      if (this.isInitialized) {
        void this.loadFromDataSource();
      }
    } else {
      this.recomputeOptionsAndData();
    }
  }
  public get DataSource(): IViewingDataSource<DisplayRecord> | null {
    return this.dataSource;
  }

  /** Optional `MJ: View Types` metadata rows enabling UUID matching for `enabledViewTypeIds` and `viewTypeConfigs`. */
  @Input()
  public set ViewTypes(value: readonly ViewTypeRowLike[] | null | undefined) {
    this.viewTypes = value ? [...value] : null;
    this.recomputeOptionsAndData();
    this.resolveActiveFromRequest();
    if (this.isInitialized) {
      this.mountOrSyncRenderer();
    }
  }
  public get ViewTypes(): readonly ViewTypeRowLike[] | null {
    return this.viewTypes;
  }

  @Input()
  public set Data(value: DisplayRecord[] | null | undefined) {
    this.rawData = value ? [...value] : [];
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
  }
  public get Data(): DisplayRecord[] {
    return this.rawData;
  }

  @Input()
  public set Schema(value: IMJDatasetSchema | IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.recomputeOptionsAndData();
    this.mountOrSyncRenderer();
  }
  public get Schema(): IMJDatasetSchema | IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set DisplayConfiguration(value: IDisplayConfiguration | null | undefined) {
    this.displayConfig = value ?? null;
    this.SearchDraft = value?.universalSettings?.searchText ?? '';
    this.recomputeOptionsAndData();
    this.resolveActiveFromRequest();
    this.mountOrSyncRenderer();
  }
  public get DisplayConfiguration(): IDisplayConfiguration | null {
    return this.displayConfig;
  }

  @Input()
  public set ActiveViewType(value: BuiltInViewTypeName | string) {
    const next = value?.trim() || 'Grid';
    this.requestedViewType = next;
    this.resolveActiveFromRequest();
    if (this.isInitialized) {
      this.mountOrSyncRenderer();
    }
  }
  public get ActiveViewType(): BuiltInViewTypeName | string {
    return this.activeViewType;
  }

  @Input()
  public set GeoResolver(value: MapGeoResolver | null | undefined) {
    this.geoResolver = value ?? null;
    this.syncRendererInputs();
  }
  public get GeoResolver(): MapGeoResolver | null {
    return this.geoResolver;
  }

  public get HasDrilldownTabs(): boolean {
    return this.drilldownTabs.length > 0 && this.supportsInlineDrilldownPane();
  }

  public get ActiveDrilldownTabId(): string | null {
    return this.activeDrilldownTabId;
  }

  public get ActiveDrilldownTarget(): DrilldownTargetPanelConfig | null {
    const raw = this.GetActiveViewConfig()['drilldownTarget'];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const candidate = raw as Partial<DrilldownTargetPanelConfig>;
      if (candidate.type === 'related-view' || candidate.type === 'related-query') {
        return candidate as DrilldownTargetPanelConfig;
      }
    }
    return null;
  }

  public get HasActiveDrilldownTarget(): boolean {
    return this.HasDrilldownTabs && this.ActiveDrilldownTarget !== null;
  }

  public get IsAggregatedQuerySchema(): boolean {
    if (!this.schema || !IsMJDatasetSchema(this.schema) || this.schema.SourceKind !== 'query') {
      return false;
    }
    const analysis = AnalyzeDatasetGrain(this.schema, this.RefinedData);
    return (
      analysis.Grain === 'dimension-aggregation' ||
      analysis.Grain === 'computed-projection' ||
      analysis.SummaryFieldNames.length > 0
    );
  }

  @Input()
  public set SelectedKeys(value: string[] | null | undefined) {
    this.selectedKeys = value ? [...value] : [];
    this.syncRendererInputs();
  }
  public get SelectedKeys(): string[] {
    return this.selectedKeys;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    this.readOnly = value;
    this.syncRendererInputs();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
  }

  @Input()
  public set Loading(value: boolean) {
    this.loading = value;
    this.syncRendererInputs();
  }
  public get Loading(): boolean {
    return this.loading;
  }

  @Input()
  public set TotalRowCount(value: number) {
    this.totalRowCount = value;
    this.syncRendererInputs();
  }
  public get TotalRowCount(): number {
    return this.totalRowCount;
  }

  /**
   * When `true`, rows in `Data` are already sorted server-side (e.g., via `RunQueryParams.OrderBy`),
   * so client-side universal refinement skips JS re-sorting while preserving `universalSettings.sort`
   * for column sort indicators and sort pills.
   */
  @Input()
  public set ServerSorted(value: boolean) {
    const next = Boolean(value);
    if (next === this.serverSorted) {
      return;
    }
    this.serverSorted = next;
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
  }
  public get ServerSorted(): boolean {
    return this.serverSorted;
  }

  /** Zero-based nesting depth when mounted inside a master-detail row expansion. */
  @Input()
  public set NestingDepth(value: number) {
    const next = Math.max(0, Math.floor(Number(value) || 0));
    if (next === this.nestingDepth) return;
    this.nestingDepth = next;
    this.syncRendererInputs();
  }
  public get NestingDepth(): number {
    return this.nestingDepth;
  }

  /** Ancestor row keys propagated into recursive master-detail children for UUID cycle protection. */
  @Input()
  public set AncestorKeys(value: readonly string[] | null | undefined) {
    this.ancestorKeys = value ? [...value] : [];
    this.syncRendererInputs();
  }
  public get AncestorKeys(): readonly string[] {
    return this.ancestorKeys;
  }

  @Input()
  public set ParentQueryParameters(value: Record<string, unknown> | null | undefined) {
    this.parentQueryParameters = value ? { ...value } : null;
    this.syncRendererInputs();
  }
  public get ParentQueryParameters(): Record<string, unknown> | null {
    return this.parentQueryParameters;
  }

  private allowDrilldownNavigation?: boolean;
  /** Explicit host override indicating whether drill-down full-tab navigation is wired. */
  @Input()
  public set AllowDrilldownNavigation(value: boolean | undefined) {
    this.allowDrilldownNavigation = value;
    this.syncRendererInputs();
  }
  public get AllowDrilldownNavigation(): boolean | undefined {
    return this.allowDrilldownNavigation;
  }

  public get EffectiveAllowDrilldownNavigation(): boolean {
    return this.allowDrilldownNavigation ?? this.DrilldownNavigateRequested.observed;
  }

  @Input()
  public set ExtraDescriptors(value: IDataViewTypeDescriptor[] | null | undefined) {
    this.extraDescriptors = value ? [...value] : [];
    this.recomputeOptionsAndData();
    this.mountOrSyncRenderer();
  }
  public get ExtraDescriptors(): IDataViewTypeDescriptor[] {
    return this.extraDescriptors;
  }

  @Input() public ShowToolbar = true;
  @Input() public ShowViewSwitcher = true;
  @Input() public ShowSearchBar = true;
  @Input() public AllowViewSwitch = true;
  @Input() public AriaLabel = 'Data viewer';
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _detailRowHeightPx: number | null = null;
  private _allowMultiSelect: boolean | undefined = undefined;
  private _multiSelectActive = false;

  @Input()
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncRendererInputs();
  }
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }

  @Input()
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncRendererInputs();
  }
  public get Summary(): string | undefined {
    return this._summary;
  }

  /** Optional user-preferred expanded detail row height in pixels for Grid master-detail (null = auto-fit). */
  @Input()
  public set DetailRowHeightPx(value: number | null | undefined) {
    const next = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
    if (next === this._detailRowHeightPx) return;
    this._detailRowHeightPx = next;
    this.syncRendererInputs();
  }
  public get DetailRowHeightPx(): number | null {
    return this._detailRowHeightPx;
  }

  /** Enables multi-row selection mode on Grid renderers (defaults to true at NestingDepth 0, false on nested sub-grids). */
  @Input()
  public set AllowMultiSelect(value: boolean | undefined) {
    if (value === this._allowMultiSelect) return;
    this._allowMultiSelect = value;
    this.syncRendererInputs();
  }
  public get AllowMultiSelect(): boolean | undefined {
    return this._allowMultiSelect;
  }

  /** Controls whether multi-row checkbox selection mode is currently active (checkboxes hidden at rest). */
  @Input()
  public set MultiSelectActive(value: boolean) {
    const next = Boolean(value);
    if (next === this._multiSelectActive) return;
    this._multiSelectActive = next;
    this.syncRendererInputs();
  }
  public get MultiSelectActive(): boolean {
    return this._multiSelectActive;
  }

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeViewTypeSwitch = new EventEmitter<BeforeViewTypeSwitchEventArgs>();
  @Output() public readonly AfterViewTypeSwitch = new EventEmitter<AfterViewTypeSwitchEventArgs>();
  @Output() public readonly BeforeRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly AfterRowSelect = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly BeforeRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly AfterRowOpen = new EventEmitter<DataViewerRowEventArgs>();
  @Output() public readonly BeforeRowExpand = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly AfterRowExpand = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly BeforeRowCollapse = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly AfterRowCollapse = new EventEmitter<DataViewerRowExpandEventArgs>();
  @Output() public readonly BeforeCellEdit = new EventEmitter<DataViewerCellEditEventArgs>();
  @Output() public readonly AfterCellEdit = new EventEmitter<DataViewerCellEditEventArgs>();
  @Output() public readonly BeforeTaskReschedule = new EventEmitter<DataViewerTaskRescheduleEventArgs>();
  @Output() public readonly AfterTaskReschedule = new EventEmitter<DataViewerTaskRescheduleEventArgs>();
  @Output() public readonly BeforeTaskResize = new EventEmitter<DataViewerTaskResizeEventArgs>();
  @Output() public readonly AfterTaskResize = new EventEmitter<DataViewerTaskResizeEventArgs>();
  @Output() public readonly BeforeProgressChange = new EventEmitter<DataViewerProgressChangeEventArgs>();
  @Output() public readonly AfterProgressChange = new EventEmitter<DataViewerProgressChangeEventArgs>();
  @Output() public readonly BeforeLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkCreate = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly BeforeLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly AfterLinkDelete = new EventEmitter<DataViewerLinkEventArgs>();
  @Output() public readonly BeforeQuickCreate = new EventEmitter<DataViewerQuickCreateEventArgs>();
  @Output() public readonly AfterQuickCreate = new EventEmitter<DataViewerQuickCreateEventArgs>();
  @Output() public readonly BeforeCardMove = new EventEmitter<DataViewerKanbanMoveEventArgs>();
  @Output() public readonly AfterCardMove = new EventEmitter<DataViewerKanbanMoveEventArgs>();
  @Output() public readonly BeforeNodeReparent = new EventEmitter<DataViewerNodeReparentEventArgs>();
  @Output() public readonly AfterNodeReparent = new EventEmitter<DataViewerNodeReparentEventArgs>();
  @Output() public readonly BeforeEventMove = new EventEmitter<DataViewerEventMoveEventArgs>();
  @Output() public readonly AfterEventMove = new EventEmitter<DataViewerEventMoveEventArgs>();
  @Output() public readonly BeforeEventResize = new EventEmitter<DataViewerEventResizeEventArgs>();
  @Output() public readonly AfterEventResize = new EventEmitter<DataViewerEventResizeEventArgs>();
  @Output() public readonly BeforeRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() public readonly AfterRelatedRecordOpen = new EventEmitter<DataViewerRelatedRecordEventArgs>();
  @Output() public readonly BeforeUniversalFilterChange = new EventEmitter<DataViewerUniversalFilterEventArgs>();
  @Output() public readonly AfterUniversalFilterChange = new EventEmitter<DataViewerUniversalFilterEventArgs>();
  @Output() public readonly BeforeUniversalSortChange = new EventEmitter<DataViewerUniversalSortEventArgs>();
  @Output() public readonly AfterUniversalSortChange = new EventEmitter<DataViewerUniversalSortEventArgs>();
  @Output() public readonly DisplayConfigurationChange = new EventEmitter<IDisplayConfiguration>();
  @Output() public readonly SelectionChange = new EventEmitter<string[]>();
  @Output() public readonly DataChange = new EventEmitter<DisplayRecord[]>();
  @Output() public readonly DrilldownRequested = new EventEmitter<DataViewerDrilldownRequest>();
  @Output() public readonly DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();
  @Output() public readonly ConfigureDrilldownRequested = new EventEmitter<DataViewerConfigureDrilldownEventArgs>();
  @Output() public readonly DataRequest = new EventEmitter<DataViewerDataRequest>();
  /** Emitted when the user resizes a Grid master-detail row via the bottom splitter or double-clicks to reset (null). */
  @Output() public readonly DetailRowHeightChanged = new EventEmitter<number | null>();
  /** Emitted when the user toggles multi-row selection mode from the Grid renderer toolbar. */
  @Output() public readonly MultiSelectActiveChanged = new EventEmitter<boolean>();
  @Output() public readonly ConfigureRequested = new EventEmitter<void>();
  @Output() public readonly CreateRecordRequested = new EventEmitter<void>();
  @Output() public readonly RefreshRequested = new EventEmitter<void>();

  public get HasActiveFilters(): boolean {
    const u = this.displayConfig?.universalSettings;
    return Boolean(u?.searchText?.trim() || (u?.clientFilter?.filters?.length ?? 0) > 0);
  }

  public get ActiveSortCount(): number {
    return this.displayConfig?.universalSettings?.sort?.length ?? 0;
  }

  public get ActiveRendererInstance(): IDataRenderer<unknown> | null {
    return this.activeRendererRef?.instance ?? null;
  }

  public ngOnInit(): void {
    this.isInitialized = true;
    this.recomputeOptionsAndData();
    this.resolveActiveFromRequest();
    this.mountOrSyncRenderer();
    const provider = this.ProviderToUse;
    if (!this.viewTypes?.length && provider && ViewTypeRegistryCore.Instance.ViewTypes.length === 0) {
      void this.ensureViewTypesLoadedFromProvider();
    }
    if (this.dataSource) {
      void this.loadFromDataSource();
    }
  }

  public ngAfterViewInit(): void {
    if (!this.activeRendererRef) {
      this.mountOrSyncRenderer();
    }
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.cancelPendingSearchReload();
    this.destroyDrilldownPane();
    this.destroyActiveRenderer();
  }

  // ── Public Imperative API ──────────────────────────────────────────────────

  /** Reloads data from the attached `DataSource` (or notifies host in raw-data mode). */
  public async Refresh(): Promise<void> {
    this.RefreshRequested.emit();
    if (this.dataSource) {
      this.cancelPendingSearchReload();
      await this.loadFromDataSource(true);
    } else {
      this.recomputeOptionsAndData();
      this.activeRendererRef?.instance.Refresh?.();
      this.cdr.markForCheck();
    }
  }

  /** Switches the active ViewType synchronously honoring `BeforeViewTypeSwitch` cancellation. */
  public SwitchViewType(nextViewType: BuiltInViewTypeName | string): boolean {
    if (!this.AllowViewSwitch) {
      return false;
    }
    const resolution = ResolveEffectiveViewType(nextViewType, this.displayConfig, this.viewTypes);
    const target = resolution.EffectiveViewTypeName;
    if (DoViewTypeKeysMatch(target, this.activeViewType, this.viewTypes)) {
      return true;
    }

    const before = new BeforeViewTypeSwitchEventArgs(
      this,
      this.activeViewType,
      target,
      resolution.DelegatedFromTimelineGantt,
    );
    this.BeforeViewTypeSwitch.emit(before);
    if (before.Cancel) {
      this.announce(before.CancelReason ?? `Switch to ${target} canceled.`);
      return false;
    }

    const previous = this.activeViewType;
    this.requestedViewType = nextViewType;
    this.activeViewType = target;
    this.DelegatedFromTimeline = resolution.DelegatedFromTimelineGantt;
    const focusedKey = this.captureActiveItemKey();
    this.mountOrSyncRenderer();
    this.restoreActiveItemKey(focusedKey);
    this.AfterViewTypeSwitch.emit(
      new AfterViewTypeSwitchEventArgs(this, previous, target, resolution.DelegatedFromTimelineGantt),
    );
    const note = resolution.DelegatedFromTimelineGantt ? ' (delegated from Timeline Gantt mode)' : '';
    this.announce(`Switched to ${target} view${note}. Showing ${this.RefinedData.length} records.`);
    this.cdr.markForCheck();
    return true;
  }

  /** Applies universal search text across all view types synchronously (cancelable) and reloads DataSource (debounced). */
  public SetSearchText(searchText: string): boolean {
    const filter = this.displayConfig?.universalSettings?.clientFilter ?? null;
    const before = new DataViewerUniversalFilterEventArgs(this, searchText, filter);
    this.BeforeUniversalFilterChange.emit(before);
    if (before.Cancel) {
      this.announce(before.CancelReason ?? 'Search update canceled.');
      return false;
    }
    this.SearchDraft = searchText;
    this.displayConfig = UpdateUniversalSettings(this.displayConfig, { searchText });
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
    this.DisplayConfigurationChange.emit(this.displayConfig);
    this.AfterUniversalFilterChange.emit(new DataViewerUniversalFilterEventArgs(this, searchText, filter));
    this.announce(`${this.RefinedData.length} matching records.`);
    this.scheduleDataSourceReload(true);
    this.cdr.markForCheck();
    return true;
  }

  /** Applies a universal `CompositeFilterDescriptor` across all view types synchronously and reloads DataSource. */
  public SetClientFilter(clientFilter: CompositeFilterDescriptor | null): boolean {
    const searchText = this.displayConfig?.universalSettings?.searchText ?? '';
    const before = new DataViewerUniversalFilterEventArgs(this, searchText, clientFilter);
    this.BeforeUniversalFilterChange.emit(before);
    if (before.Cancel) {
      this.announce(before.CancelReason ?? 'Filter update canceled.');
      return false;
    }
    this.displayConfig = UpdateUniversalSettings(this.displayConfig, { clientFilter });
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
    this.DisplayConfigurationChange.emit(this.displayConfig);
    this.AfterUniversalFilterChange.emit(new DataViewerUniversalFilterEventArgs(this, searchText, clientFilter));
    this.announce(`Filter applied. ${this.RefinedData.length} matching records.`);
    this.scheduleDataSourceReload(false);
    this.cdr.markForCheck();
    return true;
  }

  /** Applies universal sort descriptors across all view types synchronously and reloads DataSource. */
  public SetSort(sort: readonly SortState[]): boolean {
    const before = new DataViewerUniversalSortEventArgs(this, sort);
    this.BeforeUniversalSortChange.emit(before);
    if (before.Cancel) {
      this.announce(before.CancelReason ?? 'Sort update canceled.');
      return false;
    }
    this.displayConfig = UpdateUniversalSettings(this.displayConfig, { sort: [...sort] });
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
    this.DisplayConfigurationChange.emit(this.displayConfig);
    this.AfterUniversalSortChange.emit(new DataViewerUniversalSortEventArgs(this, [...sort]));
    this.scheduleDataSourceReload(false);
    this.cdr.markForCheck();
    return true;
  }

  /** Clears universal search text and client filter while preserving sort, overrides, and per-view configs. */
  public ClearUniversalFilters(): void {
    const before = new DataViewerUniversalFilterEventArgs(this, '', null);
    this.BeforeUniversalFilterChange.emit(before);
    if (before.Cancel) return;
    this.SearchDraft = '';
    this.displayConfig = UpdateUniversalSettings(this.displayConfig, { searchText: '', clientFilter: null });
    this.recomputeOptionsAndData();
    this.syncRendererInputs();
    this.DisplayConfigurationChange.emit(this.displayConfig);
    this.AfterUniversalFilterChange.emit(new DataViewerUniversalFilterEventArgs(this, '', null));
    this.announce(`Filters cleared. Showing ${this.RefinedData.length} records.`);
    this.scheduleDataSourceReload(false);
    this.cdr.markForCheck();
  }

  /** Clears universal sort state while preserving filters and per-view configs. */
  public ClearUniversalSort(): void {
    this.SetSort([]);
  }

  /** Returns the active view's persisted config object (with Timeline→Gantt mapping when delegated). */
  public GetActiveViewConfig(): Record<string, unknown> {
    const existing = GetViewTypeConfigEntry<Record<string, unknown>>(
      this.displayConfig,
      this.activeViewType,
      this.viewTypes,
    );
    if (this.DelegatedFromTimeline) {
      const timelineCfg = GetViewTypeConfigEntry<TimelineViewConfigSpec>(
        this.displayConfig,
        'Timeline',
        this.viewTypes,
      );
      return MapLegacyTimelineToGanttConfig(timelineCfg, existing) as Record<string, unknown>;
    }
    return existing ? { ...existing } : {};
  }

  /** Exports the active renderer's data if supported. */
  public async Export(format?: 'csv' | 'excel' | 'json' | 'svg' | 'png'): Promise<boolean> {
    const instance = this.activeRendererRef?.instance;
    if (instance?.Export) {
      return instance.Export(format);
    }
    return false;
  }

  /** Keyboard navigation handler implementing WAI-ARIA Tabs roving tabindex (`ArrowLeft`/`ArrowRight`/`Home`/`End`). */
  public OnTabKeyDown(event: KeyboardEvent, index: number): void {
    const count = this.AvailableViewTypes.length;
    if (count === 0) return;

    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % count;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + count) % count;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = count - 1;
    }

    if (nextIndex >= 0) {
      event.preventDefault();
      const target = this.AvailableViewTypes[nextIndex];
      this.SwitchViewType(target.ViewTypeName);
      const tabButtons = this.switcherTabs?.toArray() ?? [];
      tabButtons[nextIndex]?.nativeElement.focus();
    }
  }

  public IsOptionActive(option: DataViewTypeOption): boolean {
    return (
      DoViewTypeKeysMatch(option.ViewTypeName, this.activeViewType, this.viewTypes) ||
      DoViewTypeKeysMatch(option.ViewTypeId, this.activeViewType, this.viewTypes)
    );
  }

  public GetTabId(option: DataViewTypeOption): string {
    return `${this.ViewerId}-tab-${option.ViewTypeName.toLowerCase()}`;
  }

  public GetPanelId(): string {
    return `${this.ViewerId}-panel`;
  }

  public GetActiveTabId(): string {
    const active = this.AvailableViewTypes.find((o) => this.IsOptionActive(o));
    return active ? this.GetTabId(active) : `${this.ViewerId}-tab-grid`;
  }

  // ── Internal Data & Mounting ───────────────────────────────────────────────

  private async loadFromDataSource(forceRefresh: boolean = false): Promise<void> {
    const source = this.dataSource;
    if (!source) return;
    const seq = ++this.loadSequence;
    this.loading = true;
    this.ErrorMessage = null;
    this.syncRendererInputs();
    this.cdr.markForCheck();

    try {
      const universal = this.displayConfig?.universalSettings;
      const result = await source.Load({
        SearchText: universal?.searchText,
        ClientFilter: universal?.clientFilter,
        Sort: universal?.sort,
        ForceRefresh: forceRefresh,
      });
      if (seq !== this.loadSequence) return;
      this.loading = false;
      if (!result.Success) {
        this.ErrorMessage = result.ErrorMessage ?? 'Unable to load dataset.';
        this.announce(`Error loading data: ${this.ErrorMessage}`);
      } else {
        this.schema = result.Schema;
        this.rawData = result.Rows;
        this.totalRowCount = result.TotalRowCount;
        this.recomputeOptionsAndData();
        this.mountOrSyncRenderer();
        this.DataChange.emit(this.RefinedData);
        this.announce(`Loaded ${this.RefinedData.length} of ${this.totalRowCount} records.`);
      }
    } catch (err) {
      if (seq !== this.loadSequence) return;
      this.loading = false;
      this.ErrorMessage = err instanceof Error ? err.message : 'Unexpected error loading data.';
      this.announce(`Error loading data: ${this.ErrorMessage}`);
    }
    this.syncRendererInputs();
    this.cdr.markForCheck();
  }

  private async ensureViewTypesLoadedFromProvider(): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider) return;
    try {
      await ViewTypeRegistryCore.Instance.Config(false, provider.CurrentUser, provider);
      if (this.destroyed) return;
      if (!this.viewTypes?.length && ViewTypeRegistryCore.Instance.ViewTypes.length > 0) {
        this.recomputeOptionsAndData();
        this.resolveActiveFromRequest();
        this.mountOrSyncRenderer();
        this.cdr.markForCheck();
      }
    } catch {
      // Optional when ViewType metadata is unavailable (e.g. isolated unit tests with minimal provider stubs).
    }
  }

  private scheduleDataSourceReload(debounce: boolean): void {
    if (!this.dataSource || !this.isInitialized) {
      return;
    }
    this.cancelPendingSearchReload();
    if (debounce) {
      this.searchReloadTimer = setTimeout(() => {
        this.searchReloadTimer = null;
        void this.loadFromDataSource();
      }, MJDataViewerComponent.searchReloadDebounceMs);
      return;
    }
    void this.loadFromDataSource();
  }

  private cancelPendingSearchReload(): void {
    if (this.searchReloadTimer !== null) {
      clearTimeout(this.searchReloadTimer);
      this.searchReloadTimer = null;
    }
  }

  private recomputeOptionsAndData(): void {
    this.AvailableViewTypes = DataViewTypeRegistry.GetAvailableOptions(
      this.schema,
      {
        Provider: this.Provider,
        EnabledViewTypeIds: this.displayConfig?.enabledViewTypeIds,
        ViewTypes: this.viewTypes,
      },
      this.extraDescriptors,
    );
    const flsSafe = ProjectRowsForFLS(this.rawData, this.schema);
    const universalForRefinement =
      this.serverSorted && this.displayConfig?.universalSettings
        ? { ...this.displayConfig.universalSettings, sort: undefined }
        : this.displayConfig?.universalSettings;
    this.RefinedData = ApplyUniversalRefinements(
      flsSafe,
      universalForRefinement,
      this.schema,
    );
  }

  private resolveActiveFromRequest(): void {
    const resolution = ResolveEffectiveViewType(
      this.requestedViewType,
      this.displayConfig,
      this.viewTypes,
    );
    this.activeViewType = resolution.EffectiveViewTypeName;
    this.DelegatedFromTimeline = resolution.DelegatedFromTimelineGantt;
  }

  private mountOrSyncRenderer(): void {
    if (!this.rendererHost) {
      return;
    }
    const hasEnabledRestriction = (this.displayConfig?.enabledViewTypeIds?.length ?? 0) > 0;
    const activeOption = this.AvailableViewTypes.find((o) => this.IsOptionActive(o));
    let descriptor: IDataViewTypeDescriptor | null = activeOption?.Descriptor ?? null;

    // A saved Timeline view with `layoutMode: 'gantt'` delegates cleanly to Gantt whenever Timeline itself is enabled.
    if (!descriptor && this.DelegatedFromTimeline) {
      const timelineEnabled = this.AvailableViewTypes.some((o) =>
        DoViewTypeKeysMatch(o.ViewTypeName, 'Timeline', this.viewTypes),
      );
      if (!hasEnabledRestriction || timelineEnabled) {
        descriptor = DataViewTypeRegistry.GetDescriptor('Gantt', this.viewTypes);
      }
    }

    if (!descriptor) {
      if (hasEnabledRestriction) {
        if (this.AvailableViewTypes.length === 0) {
          this.destroyActiveRenderer();
          this.rendererHost.clear();
          this.cdr.markForCheck();
          return;
        }
        const fallbackOption = this.AvailableViewTypes[0];
        this.activeViewType = fallbackOption.ViewTypeName;
        this.DelegatedFromTimeline = false;
        descriptor = fallbackOption.Descriptor;
      } else {
        descriptor =
          DataViewTypeRegistry.GetDescriptor(this.activeViewType, this.viewTypes) ??
          DataViewTypeRegistry.GetDescriptor('Grid', this.viewTypes);
      }
    }

    if (!descriptor) {
      return;
    }

    const key = descriptor.DriverClass;
    if (this.activeRendererRef && this.activeRendererKey === key) {
      this.syncRendererInputs();
      return;
    }

    this.destroyDrilldownPane();
    this.drilldownPreMatchedById.clear();
    this.hydrateDrilldownStateFromActiveConfig();
    this.destroyActiveRenderer();
    this.rendererHost.clear();
    const ref = this.rendererHost.createComponent(descriptor.RendererComponent);
    this.activeRendererRef = ref;
    this.activeRendererKey = key;
    this.wireRendererOutputs(ref.instance);
    this.syncRendererInputs();
    this.cdr.markForCheck();
  }

  private static readonly rendererInputCache = new WeakMap<Type<unknown>, ReadonlySet<string>>();

  /** Returns true when the dynamically created renderer component declares the given @Input() name (avoids NG0303 on third-party ExtraDescriptors). */
  private rendererDeclaresInput(ref: ComponentRef<IDataRenderer<unknown>>, inputName: string): boolean {
    const compType = ref.componentType as Type<unknown>;
    let declared = MJDataViewerComponent.rendererInputCache.get(compType);
    if (!declared) {
      const mirror = reflectComponentType(compType);
      declared = new Set<string>(mirror ? mirror.inputs.map((i) => i.templateName) : []);
      MJDataViewerComponent.rendererInputCache.set(compType, declared);
    }
    return declared.has(inputName);
  }

  private syncRendererInputs(): void {
    const ref = this.activeRendererRef;
    if (!ref) return;
    ref.setInput('Schema', this.schema);
    ref.setInput('Data', this.RefinedData);
    ref.setInput('UniversalSettings', this.displayConfig?.universalSettings ?? null);
    ref.setInput('Config', this.GetActiveViewConfig());
    ref.setInput('SelectedKeys', this.selectedKeys);
    ref.setInput('Provider', this.Provider);
    ref.setInput('ReadOnly', this.readOnly);
    ref.setInput('Loading', this.loading);
    ref.setInput('TotalRowCount', this.totalRowCount || this.RefinedData.length);
    if (this.rendererDeclaresInput(ref, 'NestingDepth')) {
      ref.setInput('NestingDepth', this.nestingDepth);
    }
    if (this.rendererDeclaresInput(ref, 'AncestorKeys')) {
      ref.setInput('AncestorKeys', this.ancestorKeys);
    }
    if (this.rendererDeclaresInput(ref, 'ParentQueryParameters')) {
      ref.setInput('ParentQueryParameters', this.parentQueryParameters);
    }
    if (this.rendererDeclaresInput(ref, 'AllowDrilldownNavigation')) {
      ref.setInput('AllowDrilldownNavigation', this.EffectiveAllowDrilldownNavigation);
    }
    if (this.rendererDeclaresInput(ref, 'DetailRowHeightPx')) {
      ref.setInput('DetailRowHeightPx', this._detailRowHeightPx);
    }
    if (this.rendererDeclaresInput(ref, 'AllowMultiSelect')) {
      ref.setInput('AllowMultiSelect', this._allowMultiSelect ?? (this.nestingDepth === 0));
    }
    if (this.rendererDeclaresInput(ref, 'MultiSelectActive')) {
      ref.setInput('MultiSelectActive', this._multiSelectActive);
    }
    ref.setInput('AriaLabel', `${this.AriaLabel} — ${this.activeViewType} view`);
    if ('GeoResolver' in ref.instance) {
      ref.setInput('GeoResolver', this.geoResolver);
    }
    if (this.rendererDeclaresInput(ref, 'AriaLabelledBy')) {
      ref.setInput('AriaLabelledBy', this.AriaLabelledBy);
    }
    if (this.rendererDeclaresInput(ref, 'Summary')) {
      ref.setInput('Summary', this.Summary);
    }
    if (this.rendererDeclaresInput(ref, 'HideTableToggle')) {
      const gridAvailable = this.AvailableViewTypes.some((o) =>
        DoViewTypeKeysMatch(o.ViewTypeName, 'Grid', this.viewTypes),
      );
      ref.setInput('HideTableToggle', gridAvailable);
    }
    this.syncDrilldownPane();
  }

  private wireRendererOutputs(inst: IDataRenderer<unknown>): void {
    const track = <T>(emitter: EventEmitter<T> | undefined, handler: (val: T) => void): void => {
      if (!emitter) return;
      const sub = emitter.subscribe(handler);
      this.rendererUnsubscribes.push(() => sub.unsubscribe());
    };

    track(inst.BeforeRowSelect, (e) => this.BeforeRowSelect.emit(e));
    track(inst.AfterRowSelect, (e) => this.AfterRowSelect.emit(e));
    track(inst.BeforeRowOpen, (e) => this.BeforeRowOpen.emit(e));
    track(inst.AfterRowOpen, (e) => this.AfterRowOpen.emit(e));
    track(inst.BeforeRowExpand, (e) => this.BeforeRowExpand.emit(e));
    track(inst.AfterRowExpand, (e) => this.AfterRowExpand.emit(e));
    track(inst.BeforeRowCollapse, (e) => this.BeforeRowCollapse.emit(e));
    track(inst.AfterRowCollapse, (e) => this.AfterRowCollapse.emit(e));
    track(inst.BeforeCellEdit, (e) => this.BeforeCellEdit.emit(e));
    track(inst.AfterCellEdit, (e) => this.AfterCellEdit.emit(e));
    track(inst.BeforeTaskReschedule, (e) => this.BeforeTaskReschedule.emit(e));
    track(inst.AfterTaskReschedule, (e) => this.AfterTaskReschedule.emit(e));
    track(inst.BeforeTaskResize, (e) => this.BeforeTaskResize.emit(e));
    track(inst.AfterTaskResize, (e) => this.AfterTaskResize.emit(e));
    track(inst.BeforeProgressChange, (e) => this.BeforeProgressChange.emit(e));
    track(inst.AfterProgressChange, (e) => this.AfterProgressChange.emit(e));
    track(inst.BeforeLinkCreate, (e) => this.BeforeLinkCreate.emit(e));
    track(inst.AfterLinkCreate, (e) => this.AfterLinkCreate.emit(e));
    track(inst.BeforeLinkDelete, (e) => this.BeforeLinkDelete.emit(e));
    track(inst.AfterLinkDelete, (e) => this.AfterLinkDelete.emit(e));
    track(inst.BeforeQuickCreate, (e) => this.BeforeQuickCreate.emit(e));
    track(inst.AfterQuickCreate, (e) => this.AfterQuickCreate.emit(e));
    track(inst.BeforeCardMove, (e) => this.BeforeCardMove.emit(e));
    track(inst.AfterCardMove, (e) => this.AfterCardMove.emit(e));
    track(inst.BeforeNodeReparent, (e) => this.BeforeNodeReparent.emit(e));
    track(inst.AfterNodeReparent, (e) => this.AfterNodeReparent.emit(e));
    track(inst.BeforeEventMove, (e) => this.BeforeEventMove.emit(e));
    track(inst.AfterEventMove, (e) => this.AfterEventMove.emit(e));
    track(inst.BeforeEventResize, (e) => this.BeforeEventResize.emit(e));
    track(inst.AfterEventResize, (e) => this.AfterEventResize.emit(e));
    track(inst.BeforeRelatedRecordOpen, (e) => this.BeforeRelatedRecordOpen.emit(e));
    track(inst.AfterRelatedRecordOpen, (e) => this.AfterRelatedRecordOpen.emit(e));

    track(inst.ConfigChange, (cfg) => {
      const activeOption = this.AvailableViewTypes.find((o) => this.IsOptionActive(o));
      const writeKey = activeOption?.ViewTypeId ?? this.activeViewType;
      this.displayConfig = UpsertViewTypeConfigEntry(this.displayConfig, writeKey, cfg, this.viewTypes);
      this.DisplayConfigurationChange.emit(this.displayConfig);
    });
    track(inst.FieldOverridesChange, (overrides) => {
      const existing = this.displayConfig ?? { viewTypeConfigs: [] };
      this.displayConfig = {
        ...existing,
        universalSettings: {
          ...(existing.universalSettings ?? {}),
          fieldOverrides: overrides.map((o) => ({ ...o })),
        },
      };
      this.DisplayConfigurationChange.emit(this.displayConfig);
    });
    track(inst.SelectionChange, (keys) => {
      this.selectedKeys = [...keys];
      this.SelectionChange.emit([...keys]);
    });
    track(inst.DrilldownRequested, (req) => this.handleRendererDrilldown(req));
    track(inst.DrilldownNavigateRequested, (e) => this.DrilldownNavigateRequested.emit(e));
    track(inst.DataRequest, (req) => {
      if (req.Sort) {
        this.SetSort(req.Sort);
      }
      this.DataRequest.emit(req);
    });
    track(inst.DetailRowHeightChanged, (heightPx) => {
      this._detailRowHeightPx = heightPx;
      this.DetailRowHeightChanged.emit(heightPx);
    });
    track(inst.MultiSelectActiveChanged, (active) => {
      this._multiSelectActive = active;
      this.MultiSelectActiveChanged.emit(active);
    });
    track(inst.ConfigureRequested, () => this.ConfigureRequested.emit());
    track(inst.CreateRecordRequested, () => this.CreateRecordRequested.emit());
  }

  private destroyActiveRenderer(): void {
    for (const unsub of this.rendererUnsubscribes) {
      unsub();
    }
    this.rendererUnsubscribes = [];
    if (this.activeRendererRef) {
      this.activeRendererRef.destroy();
      this.activeRendererRef = null;
    }
    this.activeRendererKey = '';
  }

  private supportsInlineDrilldownPane(): boolean {
    const t = String(this.activeViewType ?? '').toLowerCase();
    if (t === 'chart' || t === 'pivot' || t === 'map' || t === 'tagcloud' || t === 'cluster') {
      return true;
    }
    return this.ActiveDrilldownTarget !== null && (t === 'kanban' || t === 'cards' || t === 'graph');
  }

  private hydrateDrilldownStateFromActiveConfig(): void {
    const cfg = this.GetActiveViewConfig();
    this.drilldownTabs = NormalizePersistedDrilldownTabs(cfg['drilldownTabs']);
    this.activeDrilldownTabId = ResolveActiveDrilldownTabId(
      this.drilldownTabs,
      typeof cfg['activeDrilldownTabId'] === 'string' ? cfg['activeDrilldownTabId'] : null,
    );
    this.DrilldownSplitSize = ClampDrilldownSplitSize(
      typeof cfg['drilldownSplitSize'] === 'number' ? cfg['drilldownSplitSize'] : DEFAULT_DRILLDOWN_SPLIT_SIZE,
    );
  }

  private handleRendererDrilldown(req: DataViewerDrilldownRequest): void {
    if (!this.supportsInlineDrilldownPane()) {
      this.DrilldownRequested.emit(req);
      return;
    }

    const enrichedPredicates: DrilldownTabPredicate[] = (req.Filters ?? []).map((f) =>
      EnrichDrilldownPredicate(
        {
          Field: f.Field,
          FieldLabel: f.FieldLabel,
          Value: f.Value,
          IsBlank: f.IsBlank,
          ExcludeValues: f.ExcludeValues,
          StartDate: f.StartDate,
          EndExclusiveDate: f.EndExclusiveDate,
        },
        this.schema,
      ),
    );
    const id =
      enrichedPredicates.length > 0
        ? BuildDrilldownTabId(enrichedPredicates)
        : `region:${req.Label.trim().toLowerCase()}`;
    const candidate: PersistedDrilldownTab = {
      id,
      label: req.Label,
      filterPredicates: enrichedPredicates,
      accentColor: req.AccentColor ?? 'var(--mj-viz-1)',
    };
    if (Array.isArray(req.Records)) {
      this.drilldownPreMatchedById.set(id, req.Records);
    }

    const res = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = res.Tabs;
    this.activeDrilldownTabId = res.ActiveTabId;
    this.cdr.detectChanges();
    this.syncDrilldownPane();
  }

  private syncDrilldownPane(): void {
    if (!this.HasDrilldownTabs) {
      this.destroyDrilldownPane();
      return;
    }
    const hostEl = this.drilldownHostRef?.nativeElement;
    if (!hostEl) {
      // Trigger change detection so @if (HasDrilldownTabs) creates #drilldownHost, then mount on next microtask
      this.cdr.markForCheck();
      queueMicrotask(() => {
        if (!this.destroyed && this.HasDrilldownTabs) {
          this.syncDrilldownPane();
        }
      });
      return;
    }

    const deniedSet = CollectDeniedFieldNames(this.schema);
    const hydrated: HydratedDrilldownTab[] = HydrateDrilldownTabs(
      this.drilldownTabs,
      this.RefinedData,
      this.schema,
      deniedSet,
    ).map((entry) => {
      const preMatched = this.drilldownPreMatchedById.get(entry.Tab.id);
      return preMatched ? { Tab: entry.Tab, Records: preMatched } : entry;
    });
    const keyField = ResolvePrimaryKeyField(this.schema);
    const deniedArr = Array.from(deniedSet);
    const prefix = String(this.activeViewType || 'drilldown').toLowerCase();
    const target = this.ActiveDrilldownTarget;
    const activeEntry =
      hydrated.find((entry) => entry.Tab.id === this.activeDrilldownTabId) ?? hydrated[0] ?? null;

    this.ActiveDrilldownTargetSlot = target
      ? { enabled: true, layout: 'stacked', panels: [target] }
      : null;
    this.ActiveDrilldownContextRow = activeEntry
      ? this.buildDrilldownContextRow(activeEntry)
      : {};

    const isQuerySchema = Boolean(this.schema && IsMJDatasetSchema(this.schema) && this.schema.SourceKind === 'query');
    const showConnectCta = !target && isQuerySchema && (this.IsAggregatedQuerySchema || (activeEntry !== null && activeEntry.Records.length <= 1));
    const onConnectTarget = showConnectCta
      ? () => {
          this.ConfigureDrilldownRequested.emit(
            new DataViewerConfigureDrilldownEventArgs(
              this,
              this.activeViewType,
              this.ActiveDrilldownContextRow,
            ),
          );
        }
      : null;

    if (!this.drilldownPaneController) {
      this.drilldownPaneController = new MJDrilldownTabsPaneController({
        Container: hostEl,
        Tabs: hydrated,
        ActiveTabId: this.activeDrilldownTabId,
        Schema: this.schema,
        KeyField: keyField,
        DeniedFields: deniedArr,
        TestIdPrefix: prefix,
        HideBuiltInGrid: Boolean(target),
        OnConnectTarget: onConnectTarget,
        ConnectTargetLabel: 'Connect a Detail View or Query →',
        OnTabSelect: (tabId) => {
          this.activeDrilldownTabId = tabId;
          this.syncDrilldownPane();
          this.cdr.markForCheck();
        },
        OnTabClose: (tabId) => {
          const closed = CloseDrilldownTab(this.drilldownTabs, this.activeDrilldownTabId, tabId);
          this.drilldownTabs = closed.Tabs;
          this.activeDrilldownTabId = closed.ActiveTabId;
          this.drilldownPreMatchedById.delete(tabId);
          if (this.drilldownTabs.length === 0) {
            this.destroyDrilldownPane();
          }
          this.cdr.detectChanges();
          this.syncDrilldownPane();
        },
        OnCloseAll: () => {
          this.drilldownTabs = [];
          this.activeDrilldownTabId = null;
          this.drilldownPreMatchedById.clear();
          this.destroyDrilldownPane();
          this.cdr.detectChanges();
        },
        OnOpenAsGridFilter: (tab) => {
          const sql = BuildDrilldownSqlFilterPredicates(tab.filterPredicates, this.schema);
          this.DrilldownRequested.emit({
            Label: tab.label,
            AccentColor: tab.accentColor,
            Filters: sql.Filters.map((f) => ({
              Field: f.Field,
              Value: f.Value === null || f.Value === undefined ? null : String(f.Value),
              IsBlank: f.IsBlank,
              ExcludeValues: f.ExcludeValues,
              StartDate: f.StartDate,
              EndExclusiveDate: f.EndExclusiveDate,
            })),
            ...(sql.DateRanges.length > 0 ? { DateRanges: sql.DateRanges } : {}),
          });
        },
        OnRowSelect: (rec, rowKey) => {
          this.AfterRowSelect.emit(new DataViewerRowEventArgs(this, rec, rowKey, -1, false, [rowKey]));
        },
        OnRowOpen: (rec, rowKey) => {
          this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, rec, rowKey));
        },
      });
      this.cdr.markForCheck();
      return;
    }

    this.drilldownPaneController.Update({
      Tabs: hydrated,
      ActiveTabId: this.activeDrilldownTabId,
      Schema: this.schema,
      KeyField: keyField,
      DeniedFields: deniedArr,
      TestIdPrefix: prefix,
      HideBuiltInGrid: Boolean(target),
      OnConnectTarget: onConnectTarget,
      ConnectTargetLabel: 'Connect a Detail View or Query →',
    });
    this.cdr.markForCheck();
  }

  /** Builds a synthetic context row from the active drilldown tab's predicates (merged with a unique matched source row when available). */
  private buildDrilldownContextRow(entry: HydratedDrilldownTab): DisplayRecord {
    const base: DisplayRecord = entry.Records.length === 1 ? { ...entry.Records[0]! } : {};
    for (const pred of entry.Tab.filterPredicates) {
      if (!pred.Field) continue;
      if (pred.IsBlank) {
        base[pred.Field] = null;
      } else if (pred.Value !== null && pred.Value !== undefined) {
        base[pred.Field] = pred.Value;
      }
    }
    return base;
  }

  public OnTargetDrilldownOpenRecord(event: DetailOpenRecordEvent): void {
    const targetEntity = event.EntityName?.trim();
    if (!targetEntity) {
      return;
    }
    const parentIsSameEntity =
      !(this.schema && 'SourceKind' in this.schema && this.schema.SourceKind === 'query') &&
      this.schema?.Name?.trim().toLowerCase() === targetEntity.toLowerCase();
    if (!parentIsSameEntity) {
      const relatedEvent = new DataViewerRelatedRecordEventArgs(this, targetEntity, event.RowKey, '', false);
      this.BeforeRelatedRecordOpen.emit(relatedEvent);
      if (!relatedEvent.Cancel) {
        this.AfterRelatedRecordOpen.emit(relatedEvent);
      }
      return;
    }
    const before = new DataViewerRowEventArgs(this, event.Record, event.RowKey, -1);
    this.BeforeRowOpen.emit(before);
    if (!before.Cancel) {
      this.AfterRowOpen.emit(new DataViewerRowEventArgs(this, event.Record, event.RowKey, -1));
    }
  }

  public OnTargetDrilldownRelatedRecord(event: DataViewerRelatedRecordEventArgs): void {
    this.BeforeRelatedRecordOpen.emit(event);
    if (!event.Cancel) {
      this.AfterRelatedRecordOpen.emit(event);
    }
  }

  public OnDrilldownSplitMouseDown(event: MouseEvent): void {
    event.preventDefault();
    const panel = this.splitPanelRef?.nativeElement;
    if (!panel) return;
    this.IsDraggingDrilldownSplit = true;
    const panelRect = panel.getBoundingClientRect();
    const doc = panel.ownerDocument;
    const onMove = (ev: MouseEvent) => {
      if (panelRect.height <= 0) return;
      const bottomPx = panelRect.bottom - ev.clientY;
      const pct = (bottomPx / panelRect.height) * 100;
      this.DrilldownSplitSize = ClampDrilldownSplitSize(pct);
      this.cdr.markForCheck();
    };
    const onUp = () => {
      this.IsDraggingDrilldownSplit = false;
      doc.removeEventListener('mousemove', onMove);
      doc.removeEventListener('mouseup', onUp);
      this.splitDragCleanup = null;
      this.cdr.markForCheck();
    };
    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', onUp);
    this.splitDragCleanup = onUp;
  }

  private destroyDrilldownPane(): void {
    this.splitDragCleanup?.();
    this.splitDragCleanup = null;
    if (this.drilldownPaneController) {
      this.drilldownPaneController.Destroy();
      this.drilldownPaneController = null;
    }
  }

  private captureActiveItemKey(): string | null {
    const active = this.doc?.activeElement;
    const hostEl: HTMLElement | null = this.hostRef.nativeElement ?? null;
    if (!active || !hostEl || !hostEl.contains(active) || typeof active.closest !== 'function') {
      return null;
    }
    const keyed = active.closest('[data-mj-item-key]');
    if (!keyed || !hostEl.contains(keyed)) return null;
    return keyed.getAttribute('data-mj-item-key');
  }

  private restoreActiveItemKey(key: string | null): void {
    if (!key) return;
    const hostEl: HTMLElement | null = this.hostRef.nativeElement ?? null;
    if (!hostEl) return;
    const escaped = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const tryFocus = (): void => {
      const target = hostEl.querySelector<HTMLElement>(`[data-mj-item-key="${escaped}"]`);
      if (target && target.isConnected && typeof target.focus === 'function') {
        target.focus();
      }
    };
    Promise.resolve().then(tryFocus);
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    AnnounceLive(message, 'polite', (this.doc as unknown as StructuralDocument | null) ?? undefined);
  }
}
