import { ReadableNameField, type DisplayNameReader } from '../agent/grid-row-names';
import { RegisterAgentComponent } from '@memberjunction/ui-primitives-core/angular';
import { GridAgent } from '../agent/grid-agent';
import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnInit,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ChangeDetectorRef,
  ElementRef,
  ViewChild,
  NgZone
} from '@angular/core';
import { trigger, transition, style, animate } from '@angular/animations';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { EntityActionUXContext, EntityActionUXResult } from '@memberjunction/ng-entity-action-ux';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import {
  AggregateField,
  BatchResolvePolymorphicRecordNames,
  BuildEntityFieldEditEligibilityCache,
  BuildPkString,
  BuildPolymorphicCompositeKey,
  BuildUsablePkString,
  type BulkExecuteFieldRulesOutput,
  BulkFieldEditResult,
  CanInlineEditField,
  CanonicalizeColumnFields,
  ColumnLayoutCore,
  ComputeFieldsList,
  DescribeFieldReadonlyReason,
  EntityFieldEditEligibilityCache,
  ExportColumnTypeForSQLType,
  FieldFormatterCore,
  GRID_DENSITY_ROW_HEIGHT,
  GridCellFormatEvaluation,
  GridConditionalFormatEngine,
  GridConditionalFormatRule,
  GridConditionalFormatTone,
  GridMutationProvider,
  HighlightUtil,
  IsEligibilityCacheValidFor,
  PolymorphicCacheKey,
  ReloadLatestEntityRow,
  ResolvePolymorphicTargetEntity,
  SaveInlineCellEdit,
  ViewerQueryPlanner,
  ViewingFieldValue,
  ViewingRecord,
  type GridDensityMode,
} from '@memberjunction/viewing-core';
import { LogError, LogStatus, RunView, RunViewParams, Metadata, EntityInfo, EntityFieldInfo, type IMetadataProvider, AggregateResult, AggregateValue, AggregateExpression, CoerceImageSrc, ParseCssHexColor, CompositeKey, IsDateOnlySQLType, FormatDateOnly, EntityFieldTSType, BaseEntity, BaseEntityEvent, UserViewRequiresRuntimeFilterCompilation, ResolvePlatformKey } from '@memberjunction/core';
import { UUIDsEqual, MJGlobal, MJEvent } from '@memberjunction/global';
import { EntityActionEngineBase } from '@memberjunction/actions-base';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { ExcelAddinClient, type ExcelWorkbookSourceRequest } from '@memberjunction/excel-addin';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import type { MJEmptyStateVariant } from '@memberjunction/ng-ui-components';
import {
  ExcelSourceMenuDescription,
  ExcelSourceTooltip,
  ResolveGridExcelSource,
} from './open-in-excel';
import {
  MJUserViewEntityExtended,
  ViewInfo,
  ViewGridState,
  UserViewEngine,
  UserInfoEngine,
  MJUserViewEntity_IColumnFormat as ColumnFormat,
  MJUserViewEntity_IColumnTextStyle as ColumnTextStyle,
  MJUserViewEntity_IColumnConditionalRule as ColumnConditionalRule,
  MJUserViewEntity_IGridAggregatesConfig as ViewGridAggregatesConfig,
  MJUserViewEntity_IGridAggregate as ViewGridAggregate
} from '@memberjunction/core-entities';
import {
  ColDef,
  CellClassParams,
  CellStyle,
  ColumnState,
  GridReadyEvent,
  RowClickedEvent,
  GridApi,
  RowDoubleClickedEvent,
  ModuleRegistry,
  AllCommunityModule,
  RowSelectionOptions,
  GetRowIdParams,
  themeAlpine,
  SortChangedEvent as AgSortChangedEvent,
  type Theme,
  ColumnResizedEvent,
  ColumnMovedEvent,
  SelectionChangedEvent,
  CellClickedEvent,
  ICellRendererParams,
  IDatasource,
  IGetRowsParams,
  GridOptions,
  CellValueChangedEvent,
  CellContextMenuEvent,
  CellKeyDownEvent,
  FullWidthCellKeyDownEvent,
  IRowNode
} from 'ag-grid-community';
import { ApplyHostColumnOptions, HostColumnFormat } from './host-column-options';
import { BuildFilterFields, CollectFilterFieldNames } from '../utils/filter-fields.util';
import {
  BuildUserFilterWhereClause,
  ComposeExtraFilter,
  RemoveTopLevelCondition,
  UserFilterChips
} from '../utils/user-filter.util';
import { FilterBuilderConfig, FilterFieldInfo } from '@memberjunction/ng-filter-builder';
import { type CompositeFilterDescriptor } from '@memberjunction/core';
import { MJFilterPopoverComponent, AppliedFilter } from '@memberjunction/ng-ui-components';
import {
  GridContextMenuActionEvent,
  GridContextMenuMode,
} from './grid-context-menu/grid-context-menu.component';
import { MjGridFkCellEditorComponent } from './grid-fk-cell-editor/grid-fk-cell-editor.component';
import {
  GridSelectionMode,
  GridEditMode,
  GridLinesMode,
  GridColumnConfig,
  GridColumnType,
  GridToolbarConfig,
  GridToolbarButton,
  DataGridSortState,
  FilterState,
  PendingChange,
  GridState,
  GridRowData,
  ColumnRuntimeState,
  GridRunViewParams,
  ViewGridColumnSetting,
  ViewGridSortSetting,
  GridStateChangedEvent,
  EntityActionConfig,
  GridVisualConfig,
  DEFAULT_VISUAL_CONFIG,
  ForeignKeyClickEvent,
  GridColumnPinChangeEvent
} from './models/grid-types';
import {
  BeforeRowSelectEventArgs,
  AfterRowSelectEventArgs,
  BeforeRowDeselectEventArgs,
  AfterRowDeselectEventArgs,
  BeforeRowClickEventArgs,
  AfterRowClickEventArgs,
  BeforeRowDoubleClickEventArgs,
  AfterRowDoubleClickEventArgs,
  BeforeCellEditEventArgs,
  AfterCellEditBeginEventArgs,
  BeforeCellEditCommitEventArgs,
  AfterCellEditCommitEventArgs,
  BeforeCellEditCancelEventArgs,
  AfterCellEditCancelEventArgs,
  BeforeRowSaveEventArgs,
  AfterRowSaveEventArgs,
  BeforeRowDeleteEventArgs,
  AfterRowDeleteEventArgs,
  BeforeDataLoadEventArgs,
  AfterDataLoadEventArgs,
  BeforeDataRefreshEventArgs,
  AfterDataRefreshEventArgs,
  BeforeSortEventArgs,
  AfterSortEventArgs,
  BeforeColumnReorderEventArgs,
  AfterColumnReorderEventArgs,
  BeforeColumnResizeEventArgs,
  AfterColumnResizeEventArgs,
  BeforeColumnVisibilityChangeEventArgs,
  AfterColumnVisibilityChangeEventArgs
} from './events/grid-events';
import {
  ExportService,
  ExportDialogConfig,
  ExportDialogResult
} from '@memberjunction/ng-export-service';
import {
  ExportOptions,
  ExportResult,
  ExportColumn,
  ExportData
} from '@memberjunction/export-engine';

// Register AG Grid modules (required for v34+)
ModuleRegistry.registerModules([AllCommunityModule]);

/**
 * A modern, flexible data grid component for displaying and managing entity data.
 * Built on AG Grid Community edition with a rich Before/After cancelable event system.
 *
 * Features:
 * - RunView-based data loading with automatic refresh
 * - AG Grid for high-performance rendering
 * - Rich event system with Before/After cancelable patterns
 * - Column configuration with type-aware formatters
 * - Row selection (single, multiple, checkbox modes)
 * - Inline cell and row editing
 * - Column reordering, resizing, and visibility toggle
 * - State persistence to User Settings
 * - Compatible with ViewGridState from User Views
 *
 * @example
 * ```html
 * <mj-entity-data-grid
 *   [entityName]="'Contacts'"
 *   [showToolbar]="true"
 *   [allowSorting]="true"
 *   [selectionMode]="'multiple'"
 *   (afterRowDoubleClick)="onRowDoubleClick($event)">
 * </mj-entity-data-grid>
 * ```
 */

/**
 * Floor for a column declared `width: 'auto'` (see `mapColumnConfigToColDef`). A flex column with no
 * `minWidth` collapses toward zero once its fixed siblings claim the row, so the "fill the slack"
 * column would paradoxically become the narrowest one on a crowded grid. 160px is roughly the width
 * at which a text cell still reads as a sentence rather than a fragment. Overridable per column via
 * `GridColumnConfig.minWidth`.
 */
const AUTO_WIDTH_COLUMN_MIN_PX = 160;

/** Column id of the inert width-filler appended when `FillWidth` is on. See `buildFillerColumnDef`. */
const FILLER_COLUMN_ID = '__mjFill';
/** Field (and column id) of the row-number column added when `ShowRowNumbers` is on. */
const ROW_NUMBER_FIELD = '__rowNumber';

/**
 * Flex weight given to a `width: 'auto'` column so it outranks the filler when leftover row width is
 * shared out. Any value that dwarfs the filler's weight of 1 works; the effect is "this column takes
 * what it needs (up to its maxWidth) and the filler takes the remainder", rather than a 50/50 split.
 */
const AUTO_WIDTH_FLEX_WEIGHT = 1000;

/**
 * `SortChangedEvent.source` values that mean the user sorted: a header click (AG Grid's
 * `progressSort`) or a column/context menu. Every other source is the grid reacting to data or
 * state it was given.
 */
const USER_SORT_SOURCES: ReadonlySet<string> = new Set(['uiColumnSorted', 'columnMenu', 'contextMenu']);

/** Minimum heatmap cell tint opacity percentage so low-end matched cells remain visibly tinted. */
const HEATMAP_MIN_INTENSITY_PCT = 10;
/** Additional heatmap tint opacity span (10%..45%) keeping cell text legible across light and dark themes. */
const HEATMAP_INTENSITY_RANGE_PCT = 35;
/** Inline sparkline SVG viewport width in pixels inside a standard grid cell. */
const SPARKLINE_SVG_WIDTH_PX = 64;
/** Inline sparkline SVG viewport height in pixels matching compact row height. */
const SPARKLINE_SVG_HEIGHT_PX = 18;
/** Inner padding in pixels preventing sparkline stroke clipping at top/bottom bounds. */
const SPARKLINE_SVG_PAD_PX = 2;
/** Valid semantic tone tokens accepted by conditional formatting CSS classes. */
const VALID_CONDITIONAL_TONES: ReadonlySet<GridConditionalFormatTone> = new Set([
  'brand',
  'success',
  'warning',
  'error',
  'info',
]);

/**
 * @deprecated For entity views and general grid surfaces, use `<mj-entity-viewer>` / `<mj-data-viewer>`
 * backed by `@memberjunction/display-core` (`GridController`). Kept exported solely for backwards
 * compatibility with existing CodeGen-generated related-entity form tabs until CodeGen migrates them.
 */
@Component({
  standalone: false,
  selector: 'mj-entity-data-grid',
  templateUrl: './entity-data-grid.component.html',
  styleUrls: ['./entity-data-grid.component.css'],
  animations: [
    trigger('fadeIn', [
      transition(':enter', [
        style({ opacity: 0, transform: 'translateY(-8px)' }),
        animate('150ms ease-out', style({ opacity: 1, transform: 'translateY(0)' }))
      ]),
      transition(':leave', [
        animate('100ms ease-in', style({ opacity: 0, transform: 'translateY(-8px)' }))
      ])
    ])
  ]
})
export class EntityDataGridComponent extends BaseAngularComponent implements OnInit, OnChanges, OnDestroy  {
  // ========================================
  // Data Source Inputs (RunViewParams-based)
  // ========================================

  private _params: RunViewParams | null = null;
  /**
   * RunViewParams for data loading - the primary way to specify data source.
   * Supports stored views (ViewID, ViewName, ViewEntity) and dynamic views (EntityName + filters).
   * Mutually exclusive with the legacy entityName/extraFilter inputs.
   * When Params is provided, it takes precedence over legacy inputs.
   */
  @Input()
  set Params(value: RunViewParams | null) {
    const previousValue = this._params;
    this._params = value;
    // Use deep comparison to avoid triggering changes when the same params are passed
    // as a new object reference (common with template bindings like BuildRelationshipViewParamsByEntityName)
    if (!RunViewParams.Equals(value, previousValue)) {
      this.onParamsChanged();
    }
  }
  get Params(): RunViewParams | null {
    return this._params;
  }

  private _alternateBaseView: string | null = null;
  /**
   * Optional semantic `Name` of a registered alternate base view on the entity (`MJ: Entity Alternate Base Views.Name`).
   * Overrides `Params.AlternateBaseView` when set.
   */
  @Input()
  set AlternateBaseView(value: string | null) {
    const normalized = value?.trim() || null;
    if (normalized !== this._alternateBaseView) {
      this._alternateBaseView = normalized;
      if (this._params) {
        this.onParamsChanged();
      }
    }
  }
  get AlternateBaseView(): string | null {
    return this._alternateBaseView;
  }

  private _allowLoad: boolean = true;
  /**
   * Controls whether data loading is allowed.
   * Set to false to defer loading until ready (useful for complex forms where params may change multiple times).
   * When set to true and Params is provided, triggers a data load.
   */
  @Input()
  set AllowLoad(value: boolean) {
    const previousValue = this._allowLoad;
    this._allowLoad = value;
    if (value && !previousValue && this._params) {
      // AllowLoad was just enabled and we have params - load now
      this.loadData(false);
    }
  }
  get AllowLoad(): boolean {
    return this._allowLoad;
  }

  private _autoRefreshOnParamsChange: boolean = true;
  /**
   * When true, automatically refreshes data when Params changes.
   * When false, you must call Refresh() manually after changing Params.
   */
  @Input()
  set AutoRefreshOnParamsChange(value: boolean) {
    this._autoRefreshOnParamsChange = value;
  }
  get AutoRefreshOnParamsChange(): boolean {
    return this._autoRefreshOnParamsChange;
  }

  // ========================================
  // Pagination Inputs
  // ========================================

  private _paginationMode: 'client' | 'infinite' = 'client';
  /**
   * Pagination mode for the grid:
   * - 'client': All data loaded upfront (default, legacy behavior)
   * - 'infinite': Server-side pagination with infinite scroll (recommended for large datasets)
   */
  @Input()
  set PaginationMode(value: 'client' | 'infinite') {
    this._paginationMode = value;
  }
  get PaginationMode(): 'client' | 'infinite' {
    return this._paginationMode;
  }

  private _pageSize: number = 100;
  /**
   * Number of rows to fetch per page when using infinite pagination mode.
   * Default is 100 rows per page.
   */
  @Input()
  set PageSize(value: number) {
    this._pageSize = value;
  }
  get PageSize(): number {
    return this._pageSize;
  }

  private _cacheBlockSize: number = 100;
  /**
   * Size of each cache block in infinite scroll mode.
   * Should match or be a multiple of PageSize for optimal performance.
   */
  @Input()
  set CacheBlockSize(value: number) {
    this._cacheBlockSize = value;
  }
  get CacheBlockSize(): number {
    return this._cacheBlockSize;
  }

  private _maxBlocksInCache: number = 10;
  /**
   * Maximum number of blocks to keep in cache.
   * When exceeded, oldest blocks are purged.
   */
  @Input()
  set MaxBlocksInCache(value: number) {
    this._maxBlocksInCache = value;
  }
  get MaxBlocksInCache(): number {
    return this._maxBlocksInCache;
  }

  /**
   * Whether to show the shared PaginationComponent below the grid.
   * When true, displays page-based navigation (first/prev/next/last) using the
   * TotalRowCount from server responses. The pager auto-hides when there's only one page.
   */
  @Input() ShowPager: boolean = false;

  /**
   * Optional provider that returns the FULL result set for export. Because the grid is server-side
   * paged, `Data`/`rowData` only hold the current page (default 100 rows), so exporting them would
   * silently cap the export at the page size (bug C1). The host (entity-viewer) supplies this callback
   * to fetch every matching row (honoring the active filter/sort) on demand; the grid awaits it when
   * the user opens the export dialog. When not provided, export falls back to the loaded page.
   */
  @Input() ExportDataProvider: (() => Promise<Record<string, unknown>[]>) | null = null;

  /** Dialog provider. Request a projection only when no existing output needs complete rows. */
  @Input() ListDataProvider: ((project: boolean) => Promise<ViewingRecord[]>) | null = null;

  /** True while an export is fetching the full result set via ExportDataProvider. */
  public IsPreparingExport: boolean = false;

  /** True while "Add to List" (with no explicit selection) is fetching the full result set. */
  public IsPreparingAddToList: boolean = false;

  /**
   * Whether to render the Recycle Bin chip in the toolbar. The chip
   * auto-hides itself when the entity has no deleted records, doesn't
   * track changes, or the user lacks Delete permission — so it stays
   * out of the way on entities where it's not relevant.
   * @default true
   */
  @Input() ShowRecycleBin: boolean = true;

  /**
   * Convenience accessor for the resolved entity name. Returns null when
   * the entity hasn't been resolved yet (e.g., before data loads).
   */
  public get EntityInfoName(): string | null {
    return this._entityInfo?.Name ?? null;
  }

  /** @deprecated Use {@link EntityInfoName}. */
  public get entityInfoName(): string | null {
    return this.EntityInfoName;
  }

  /**
   * Current page number for the shared pager (1-based).
   * Set by parent when using external data with server-side paging.
   */
  @Input() PagerPageNumber: number = 1;

  /**
   * Total row count from server for the shared pager.
   * When using external data ([Data] input), the parent must set this
   * so the pager knows the total number of rows across all pages.
   */
  @Input()
  set TotalRowCount(value: number) {
    this.totalRowCount = value;
  }

  /**
   * Emits when the user navigates to a different page via the shared PaginationComponent.
   * Parent components should handle this by re-fetching data with updated StartRow/MaxRows.
   */
  @Output() PageChange = new EventEmitter<PageChangeEvent>();

  // ========================================
  // External Data Input
  // ========================================

  private _data: Record<string, unknown>[] = [];
  /**
   * Pre-loaded data (bypass RunView, use provided data).
   * When provided, the grid displays this data instead of loading via RunView.
   * Parent component is responsible for data loading and passing results here.
   */
  @Input()
  set Data(value: Record<string, unknown>[]) {
    const hadData = this._data.length > 0;
    this._data = value || [];
    this._useExternalData = this._data.length > 0;
    if (this._useExternalData || hadData) {
      // Suppress sort events during data update to prevent AG Grid from clearing
      // our saved sort state when it processes the new row data
      const savedSortState = [...this._sortState];
      this.suppressSortEvents = true;

      try {
        this.processData();
      } finally {
        this.suppressSortEvents = false;
      }

      // Reapply sort state to grid after data changes to maintain visual indicators
      // Use microtask to ensure AG Grid has processed the new row data first
      if (this.gridApi && savedSortState.length > 0) {
        // Restore sort state in case it was cleared during processData
        this._sortState = savedSortState;
        Promise.resolve().then(() => {
          this.applySortStateToGrid();
        });
      }
    }
  }
  get Data(): Record<string, unknown>[] {
    return this._data;
  }

  // ========================================
  // Column Configuration Inputs
  // ========================================

  private _columns: GridColumnConfig[] = [];

  /**
   * True when `_columns` holds a list the HOST supplied via `[Columns]`, as opposed to one derived
   * from a saved view or generated from entity metadata. Both origins share `_columns`, and a
   * host-supplied list is an explicit instruction that must outlive view/params churn — whereas a
   * derived one is disposable and should be rebuilt when the view changes.
   */
  private _columnsFromHost: boolean = false;

  /**
   * True when `_gridState` was adopted from this user's saved entity-browser default rather than
   * supplied by the host. Such a state is a convenience, not an instruction, so an explicit
   * `[Columns]` may discard it; a host-passed `[GridState]` never is.
   */
  private _gridStateFromUserDefault: boolean = false;
  /**
   * Column definitions - if not provided, auto-generates from entity metadata
   */
  @Input()
  set Columns(value: GridColumnConfig[]) {
    this._columns = value || [];
    // Remember that THIS list came from the host, not from metadata/a saved view. `_columns` is
    // shared by both origins, and code that resets it needs to tell them apart — see the reset in
    // the dynamic-view branch of the params handler.
    this._columnsFromHost = this._columns.length > 0;
    // Angular assigns inputs in template order, and `[Params]` is conventionally bound before
    // `[Columns]`. That means the params handler may already have adopted this user's saved
    // entity-browser default into `_gridState` while `_columnsFromHost` was still false — and
    // `buildAgColumnDefs()` prefers `_gridState`, so the host's list would lose despite the guard
    // there. An explicit `[Columns]` arriving at ANY point supersedes a merely-inherited default,
    // so drop it. A `_gridState` the host passed deliberately via `[GridState]` is left alone.
    if (this._columnsFromHost && this._gridStateFromUserDefault) {
      this._gridState = null;
      this._gridStateFromUserDefault = false;
    }
    // Put the host's field names into the entity's spelling before anything derives from them.
    // No-op when `[Params]` has not resolved the entity yet — the params handler repeats it.
    this.canonicalizeHostColumns();
    if (this._columns.length > 0) {
      this.initializeColumnStates();
      this.buildAgColumnDefs();
    }
  }
  get Columns(): GridColumnConfig[] {
    return this._columns;
  }

  private _gridState: ViewGridState | null = null;
  /**
   * Explicit `[GridState]` passed by the host. Mirroring `_columnsFromHost`, a host-supplied
   * grid state must survive `Params` filter churn on the same entity (where Angular skips
   * `set GridState` because the object reference is unchanged, while `onParamsChanged()` runs).
   */
  private _hostGridState: ViewGridState | null = null;
  private _gridStateFromHost: boolean = false;
  /**
   * Explicit `[AggregatesConfig]` passed by the host, preserved across same-entity `Params` churn.
   */
  private _hostAggregatesConfig: ViewGridAggregatesConfig | null = null;
  private _aggregatesConfigFromHost: boolean = false;
  /**
   * Grid state from a User View - controls columns, widths, order, sort
   * When provided, this takes precedence over auto-generated columns
   */
  @Input()
  set GridState(value: ViewGridState | null) {
    const previousValue = this._gridState;
    this._hostGridState = value;
    this._gridStateFromHost = value != null;
    this._gridStateFromUserDefault = false;
    this._gridState = value;
    if (value !== previousValue) {
      if (value) {
        this.onGridStateChanged();
      } else if (previousValue) {
        // Grid state was cleared (e.g. switching to entity with no saved view) -
        // rebuild columns from entity metadata instead of retaining stale columns
        this.buildAgColumnDefs();
      }
    }
  }
  get GridState(): ViewGridState | null {
    return this._gridState;
  }

  private _pinnedLeftFields: string[] = [];
  private _pinnedRightFields: string[] = [];
  private _conditionalFormatRules: GridConditionalFormatRule[] = [];
  private lastAppliedPinSignature = '|';
  private lastAppliedFormatRulesSignature = '[]';
  private conditionalFormatBounds = new Map<string, { Min: number; Max: number }>();

  /** Column field names pinned to the left edge (case-insensitive match). */
  @Input()
  set PinnedLeftFields(value: string[]) {
    this._pinnedLeftFields = Array.isArray(value) ? value : [];
    this.syncPinningIfChanged();
  }
  get PinnedLeftFields(): string[] {
    return this._pinnedLeftFields;
  }

  /** Column field names pinned to the right edge (case-insensitive match). */
  @Input()
  set PinnedRightFields(value: string[]) {
    this._pinnedRightFields = Array.isArray(value) ? value : [];
    this.syncPinningIfChanged();
  }
  get PinnedRightFields(): string[] {
    return this._pinnedRightFields;
  }

  /** Declarative conditional formatting rules evaluated on rendered cells via GridConditionalFormatEngine. */
  @Input()
  set ConditionalFormatRules(value: GridConditionalFormatRule[]) {
    this._conditionalFormatRules = Array.isArray(value) ? value : [];
    this.syncConditionalFormattingIfChanged();
  }
  get ConditionalFormatRules(): GridConditionalFormatRule[] {
    return this._conditionalFormatRules;
  }

  /** Emitted when a column's pin side changes from inside the grid (e.g. header context menu). */
  @Output() ColumnPinChange = new EventEmitter<GridColumnPinChangeEvent>();

  private _allowColumnReorder: boolean = true;
  @Input()
  set AllowColumnReorder(value: boolean) {
    this._allowColumnReorder = value;
  }
  get AllowColumnReorder(): boolean {
    return this._allowColumnReorder;
  }

  private _allowColumnResize: boolean = true;
  @Input()
  set AllowColumnResize(value: boolean) {
    this._allowColumnResize = value;
  }
  get AllowColumnResize(): boolean {
    return this._allowColumnResize;
  }

  private _allowColumnToggle: boolean = true;
  @Input()
  set AllowColumnToggle(value: boolean) {
    this._allowColumnToggle = value;
  }
  get AllowColumnToggle(): boolean {
    return this._allowColumnToggle;
  }

  private _showHeader: boolean = true;
  @Input()
  set ShowHeader(value: boolean) {
    this._showHeader = value;
  }
  get ShowHeader(): boolean {
    return this._showHeader;
  }

  // ========================================
  // Sorting & Filtering Inputs
  // ========================================

  private _allowSorting: boolean = true;
  @Input()
  set AllowSorting(value: boolean) {
    this._allowSorting = value;
  }
  get AllowSorting(): boolean {
    return this._allowSorting;
  }

  private _allowMultiSort: boolean = true;
  @Input()
  set AllowMultiSort(value: boolean) {
    this._allowMultiSort = value;
  }
  get AllowMultiSort(): boolean {
    return this._allowMultiSort;
  }

  private _serverSideSorting: boolean = true;
  /**
   * Whether sorting is handled server-side
   * When true, sort changes trigger a new data load
   */
  @Input()
  set ServerSideSorting(value: boolean) {
    this._serverSideSorting = value;
  }
  get ServerSideSorting(): boolean {
    return this._serverSideSorting;
  }

  private _allowColumnFilters: boolean = false;
  @Input()
  set AllowColumnFilters(value: boolean) {
    this._allowColumnFilters = value;
  }
  get AllowColumnFilters(): boolean {
    return this._allowColumnFilters;
  }

  private _showSearch: boolean = true;
  @Input()
  set ShowSearch(value: boolean) {
    this._showSearch = value;
  }
  get ShowSearch(): boolean {
    return this._showSearch;
  }

  private _showFilterButton: boolean = false;
  /**
   * Shows a Filter button next to Search that lets the user narrow the rows with a filter
   * builder. Off by default; the user's filter is always combined with the host's
   * `Params.ExtraFilter`, never replacing it. Not shown for grids fed by `[Data]`.
   */
  @Input()
  set ShowFilterButton(value: boolean) {
    this._showFilterButton = value;
  }
  get ShowFilterButton(): boolean {
    return this._showFilterButton;
  }

  private _userFilter: CompositeFilterDescriptor | null = null;
  /**
   * The user's filter, within the host's scope. Session state: the grid does not persist it.
   * A host that wants to keep it binds this and {@link UserFilterChange}.
   */
  @Input()
  set UserFilter(value: CompositeFilterDescriptor | null) {
    const next = value?.filters?.length ? value : null;
    if (this.sameUserFilter(next)) return;
    this._userFilter = next;
    void this.reloadForUserFilter();
  }
  get UserFilter(): CompositeFilterDescriptor | null {
    return this._userFilter;
  }

  /** Emits when the user applies, edits, removes or clears their filter. */
  @Output() UserFilterChange = new EventEmitter<CompositeFilterDescriptor | null>();

  // ========================================
  // Selection Inputs
  // ========================================

  private _selectionMode: GridSelectionMode = 'single';
  @Input()
  set SelectionMode(value: GridSelectionMode) {
    this._selectionMode = value;
    this.updateAgRowSelection();
    if (value === 'none') {
      this.ClearSelection();
    }
  }
  get SelectionMode(): GridSelectionMode {
    return this._selectionMode;
  }

  private _selectedKeys: string[] = [];
  @Input()
  set SelectedKeys(value: string[]) {
    this._selectedKeys = value || [];
    this.updateRowSelectionState();
  }
  get SelectedKeys(): string[] {
    return this._selectedKeys;
  }

  private _keyField: string = 'ID';
  @Input()
  set KeyField(value: string) {
    this._keyField = value || 'ID';
  }
  get KeyField(): string {
    return this._keyField;
  }

  // ========================================
  // Editing Inputs
  // ========================================

  private _editMode: GridEditMode = 'none';
  @Input()
  set EditMode(value: GridEditMode) {
    this._editMode = value;
  }
  get EditMode(): GridEditMode {
    return this._editMode;
  }

  private _allowAdd: boolean = false;
  @Input()
  set AllowAdd(value: boolean) {
    this._allowAdd = value;
  }
  get AllowAdd(): boolean {
    return this._allowAdd;
  }

  private _allowDelete: boolean = false;
  @Input()
  set AllowDelete(value: boolean) {
    this._allowDelete = value;
  }
  get AllowDelete(): boolean {
    return this._allowDelete;
  }

  private _allowCellFocus: boolean = false;
  /** Enables AG Grid cell focus ring and arrow/tab/Enter/j/k keyboard navigation when true. */
  @Input()
  set AllowCellFocus(value: boolean) {
    this._allowCellFocus = value;
  }
  get AllowCellFocus(): boolean {
    return this._allowCellFocus;
  }

  private _enableInlineEdit: boolean = false;
  /** Enables FLS/PK/Encrypt/AllowUpdateAPI-gated inline editing and FK lookup cell editors. */
  @Input()
  set EnableInlineEdit(value: boolean) {
    if (this._enableInlineEdit !== value) {
      this._enableInlineEdit = value;
      if (this._entityInfo) {
        this.buildAgColumnDefs();
      }
    }
  }
  get EnableInlineEdit(): boolean {
    return this._enableInlineEdit;
  }

  /** Controls whether the floating bulk action bar renders when grid rows are selected. */
  @Input() ShowBulkActionBar: boolean = false;

  // ========================================
  // Display Inputs
  // ========================================

  private _height: number | 'auto' | 'fit-content' = 'auto';
  @Input()
  set Height(value: number | 'auto' | 'fit-content') {
    this._height = value;
  }
  get Height(): number | 'auto' | 'fit-content' {
    return this._height;
  }

  /** Hug-height related grids get a top-aligned inline empty, not a padded hero. */
  get EmptyStateSize(): 'inline' | 'default' {
    return typeof this._height === 'number' ? 'inline' : 'default';
  }

  private _density: GridDensityMode = 'comfortable';
  /**
   * Grid row density mode (`'compact' | 'comfortable' | 'spacious'`).
   * Updating Density automatically adjusts {@link RowHeight} via `GRID_DENSITY_ROW_HEIGHT`.
   */
  @Input()
  set Density(value: GridDensityMode) {
    if (value && value !== this._density) {
      this._density = value;
      this.RowHeight = GRID_DENSITY_ROW_HEIGHT[value];
    }
  }
  get Density(): GridDensityMode {
    return this._density;
  }

  /**
   * Whether to render the Compact / Comfortable / Spacious density segmented control inside the grid toolbar.
   * Defaults to `false` for standalone/embedded grids; enabled by default inside `GridViewRendererComponent`.
   */
  @Input() ShowDensitySelector: boolean = false;

  /** Emitted when the user picks a row density mode from the grid toolbar segmented control. */
  @Output() DensityChange = new EventEmitter<GridDensityMode>();

  /** Ordered row density choices rendered in the grid toolbar segmented control. */
  public readonly DensityOptions: ReadonlyArray<{ Mode: GridDensityMode; Label: string; ShortLabel: string }> = [
    { Mode: 'compact', Label: 'Compact', ShortLabel: 'S' },
    { Mode: 'comfortable', Label: 'Comfortable', ShortLabel: 'M' },
    { Mode: 'spacious', Label: 'Spacious', ShortLabel: 'L' },
  ];

  /** Updates row density & row height immediately and emits {@link DensityChange}. */
  public OnDensitySelected(mode: GridDensityMode): void {
    const targetRowHeight = GRID_DENSITY_ROW_HEIGHT[mode];
    if (this._density === mode && this._rowHeight === targetRowHeight) {
      return;
    }
    this._density = mode;
    this.RowHeight = targetRowHeight;
    this.DensityChange.emit(mode);
    this.cdr.markForCheck();
  }

  private _rowHeight: number = 40;
  @Input()
  set RowHeight(value: number) {
    if (this._rowHeight !== value) {
      this._rowHeight = value;
      this.gridApi?.setGridOption('rowHeight', value);
      this.gridApi?.resetRowHeights();
    }
  }
  get RowHeight(): number {
    return this._rowHeight;
  }

  /**
   * Enable text wrapping in grid cells
   * When true, long text will wrap to multiple lines and rows will auto-size
   * Note: This disables fixed row height and may impact performance with large datasets
   */
  private _wrapText: boolean = false;
  @Input()
  set WrapText(value: boolean) {
    if (this._wrapText !== value) {
      this._wrapText = value;
      this.updateDefaultColDefForWrapping();
    }
  }
  get WrapText(): boolean {
    return this._wrapText;
  }

  private _virtualScroll: boolean = true;
  @Input()
  set VirtualScroll(value: boolean) {
    this._virtualScroll = value;
  }
  get VirtualScroll(): boolean {
    return this._virtualScroll;
  }

  private _showRowNumbers: boolean = false;
  @Input()
  set ShowRowNumbers(value: boolean) {
    this._showRowNumbers = value;
    this.buildAgColumnDefs();
  }
  get ShowRowNumbers(): boolean {
    return this._showRowNumbers;
  }

  /**
   * Append an inert trailing column that soaks up leftover row width, so the row backgrounds, banding
   * and horizontal rules reach the container's right edge rather than stopping wherever the last real
   * column happens to end (which reads as a half-drawn table inside its own card).
   *
   * Off by default: it is purely cosmetic, it changes the look of EVERY grid it is enabled on, and
   * existing layouts were built against the current behaviour. Opt in per grid; flipping the default
   * is a product-wide styling decision, not a per-page one.
   *
   * Composes with `width: 'auto'`: give the text column `width: 'auto'` plus a `maxWidth` so it grows
   * only as far as its content warrants, and the filler takes whatever is left over.
   */
  private _fillWidth: boolean = false;
  @Input()
  set FillWidth(value: boolean) {
    this._fillWidth = value;
    this.buildAgColumnDefs();
  }
  get FillWidth(): boolean {
    return this._fillWidth;
  }

  private _striped: boolean = true;
  @Input()
  set Striped(value: boolean) {
    this._striped = value;
  }
  get Striped(): boolean {
    return this._striped;
  }

  private _gridLines: GridLinesMode = 'horizontal';
  @Input()
  set GridLines(value: GridLinesMode) {
    this._gridLines = value;
  }
  get GridLines(): GridLinesMode {
    return this._gridLines;
  }

  // ========================================
  // Visual Customization Inputs
  // ========================================

  private _visualConfig: GridVisualConfig = {};
  private _effectiveVisualConfig: Required<GridVisualConfig> = { ...DEFAULT_VISUAL_CONFIG };
  private _effectiveVisualConfigSource: GridVisualConfig | null = null;
  /**
   * Visual configuration for the grid appearance.
   * Allows customization of header styles, row colors, cell formatting, and more.
   * All properties are optional - unset properties use attractive defaults.
   */
  @Input()
  set VisualConfig(value: GridVisualConfig) {
    this._visualConfig = value || {};
    this._effectiveVisualConfigSource = null;
    this.applyVisualConfig();
  }
  get VisualConfig(): GridVisualConfig {
    return this._visualConfig;
  }

  /**
   * Get the effective visual config (user config merged with defaults).
   * Memoized on `_visualConfig` reference to avoid allocating a new object on every change-detection pass.
   */
  get EffectiveVisualConfig(): Required<GridVisualConfig> {
    if (this._effectiveVisualConfigSource !== this._visualConfig) {
      this._effectiveVisualConfigSource = this._visualConfig;
      this._effectiveVisualConfig = { ...DEFAULT_VISUAL_CONFIG, ...this._visualConfig };
    }
    return this._effectiveVisualConfig;
  }

  /** @deprecated Use {@link EffectiveVisualConfig}. */
  get effectiveVisualConfig(): Required<GridVisualConfig> {
    return this.EffectiveVisualConfig;
  }

  // ========================================
  // Toolbar Inputs
  // ========================================

  private _showToolbar: boolean = true;
  @Input()
  set ShowToolbar(value: boolean) {
    this._showToolbar = value;
  }
  get ShowToolbar(): boolean {
    return this._showToolbar;
  }

  private _toolbarConfig: GridToolbarConfig = {};
  @Input()
  set ToolbarConfig(value: GridToolbarConfig) {
    this._toolbarConfig = value || {};
  }
  get ToolbarConfig(): GridToolbarConfig {
    return this._toolbarConfig;
  }

  // ========================================
  // State Inputs
  // ========================================

  private _stateKey: string = '';
  @Input()
  set StateKey(value: string) {
    this._stateKey = value || '';
    if (this._stateKey) {
      this.loadPersistedState();
    }
  }
  get StateKey(): string {
    return this._stateKey;
  }

  private _autoPersistState: boolean = true;
  /**
   * When true and using a stored view (ViewID/ViewName/ViewEntity in Params),
   * automatically persists grid state changes (column widths, order, sort) to the UserView entity.
   * Only saves if the user has edit permission on the view.
   * For dynamic views, only emits the gridStateChanged event.
   */
  @Input()
  set AutoPersistState(value: boolean) {
    this._autoPersistState = value;
  }
  get AutoPersistState(): boolean {
    return this._autoPersistState;
  }

  private _statePersistDebounce: number = 5000;
  /**
   * Debounce time in milliseconds before persisting state changes to the server.
   * Default is 5000ms (5 seconds) to avoid excessive server calls during rapid column adjustments.
   */
  @Input()
  set StatePersistDebounce(value: number) {
    this._statePersistDebounce = value;
    // Re-setup the debounce subscription with new timing
    this.setupStatePersistDebounce();
  }
  get StatePersistDebounce(): number {
    return this._statePersistDebounce;
  }

  private _refreshDebounce: number = 300;
  @Input()
  set RefreshDebounce(value: number) {
    this._refreshDebounce = value;
  }
  get RefreshDebounce(): number {
    return this._refreshDebounce;
  }

  // ========================================
  // Highlighting Input
  // ========================================

  private _filterText: string = '';
  /**
   * Text to highlight in grid cells.
   * Supports SQL-style % wildcards for pattern matching.
   */
  @Input()
  set FilterText(value: string) {
    const previousValue = this._filterText;
    this._filterText = value || '';
    if (value !== previousValue) {
      this.onFilterTextChanged();
    }
  }
  get FilterText(): string {
    return this._filterText;
  }

  // ========================================
  // Predefined Toolbar Button Inputs
  // ========================================

  private _showNewButton: boolean = true;
  /**
   * Show the "New" button in toolbar (creates new record)
   */
  @Input()
  set ShowNewButton(value: boolean) {
    this._showNewButton = value;
  }
  get ShowNewButton(): boolean {
    return this._showNewButton;
  }

  private _showRefreshButton: boolean = true;
  /**
   * Show the "Refresh" button in toolbar
   */
  @Input()
  set ShowRefreshButton(value: boolean) {
    this._showRefreshButton = value;
  }
  get ShowRefreshButton(): boolean {
    return this._showRefreshButton;
  }

  private _showExportButton: boolean = true;
  /**
   * Show the "Export" button in toolbar (opens the export dialog — Excel/CSV/JSON)
   */
  @Input()
  set ShowExportButton(value: boolean) {
    this._showExportButton = value;
  }
  get ShowExportButton(): boolean {
    return this._showExportButton;
  }

  private _showOpenInExcelButton: boolean = true;
  /**
   * Show the "Open in Excel" button in the toolbar. It appears only for a saved view, and only when the
   * MemberJunction host serves the Excel add-in; it downloads a workbook that loads the view in Excel.
   */
  @Input()
  set ShowOpenInExcelButton(value: boolean) {
    this._showOpenInExcelButton = value;
  }
  get ShowOpenInExcelButton(): boolean {
    return this._showOpenInExcelButton;
  }

  private _showDeleteButton: boolean = false;
  /**
   * Show the "Delete" button in toolbar (deletes selected rows)
   */
  @Input()
  set ShowDeleteButton(value: boolean) {
    this._showDeleteButton = value;
  }
  get ShowDeleteButton(): boolean {
    return this._showDeleteButton;
  }

  private _showCompareButton: boolean = false;
  /**
   * Show the "Compare" button in toolbar (compare selected records)
   */
  @Input()
  set ShowCompareButton(value: boolean) {
    this._showCompareButton = value;
  }
  get ShowCompareButton(): boolean {
    return this._showCompareButton;
  }

  private _showMergeButton: boolean = false;
  /**
   * Show the "Merge" button in toolbar (merge selected records)
   */
  @Input()
  set ShowMergeButton(value: boolean) {
    this._showMergeButton = value;
  }
  get ShowMergeButton(): boolean {
    return this._showMergeButton;
  }

  private _showAddToListButton: boolean = false;
  /**
   * Show the "Add to List" button in toolbar
   */
  @Input()
  set ShowAddToListButton(value: boolean) {
    this._showAddToListButton = value;
  }
  get ShowAddToListButton(): boolean {
    return this._showAddToListButton;
  }

  private _showDuplicateSearchButton: boolean = false;
  /**
   * Show the "Search for Duplicates" button in toolbar
   */
  @Input()
  set ShowDuplicateSearchButton(value: boolean) {
    this._showDuplicateSearchButton = value;
  }
  get ShowDuplicateSearchButton(): boolean {
    return this._showDuplicateSearchButton;
  }

  private _showCommunicationButton: boolean = false;
  /**
   * Show the "Send Message" button in toolbar (if entity supports communication)
   */
  @Input()
  set ShowCommunicationButton(value: boolean) {
    this._showCommunicationButton = value;
  }
  get ShowCommunicationButton(): boolean {
    return this._showCommunicationButton;
  }

  private _entitySupportsCommunication = false;
  private _communicationCheckedForEntityID: string | null = null;
  /**
   * True when the current entity has at least one active Entity Communication Message Type. "Send
   * Message" is offered — as a toolbar button or in the overflow menu — only when this is true, so an
   * entity with no communication setup never shows a control that cannot do anything.
   */
  get EntitySupportsCommunication(): boolean {
    return this._entitySupportsCommunication;
  }

  /** Resolves {@link EntitySupportsCommunication} for the current entity, once per entity. */
  private async resolveCommunicationSupport(): Promise<void> {
    const entity = this._entityInfo;
    if (!entity) {
      this._entitySupportsCommunication = false;
      this._communicationCheckedForEntityID = null;
      return;
    }
    if (this._communicationCheckedForEntityID && UUIDsEqual(this._communicationCheckedForEntityID, entity.ID)) {
      return;
    }
    this._communicationCheckedForEntityID = entity.ID;
    this._entitySupportsCommunication = false;
    try {
      const provider = this.ProviderToUse;
      const engine = <CommunicationEngineBase>CommunicationEngineBase.GetProviderInstance(provider, CommunicationEngineBase);
      await engine.Config(false, provider.CurrentUser, provider);
      if (this._entityInfo !== entity) {
        return; // the grid moved to another entity while the engine loaded
      }
      this._entitySupportsCommunication = engine.Metadata.EntityCommunicationMessageTypes
        .some(m => m.IsActive && UUIDsEqual(m.EntityID, entity.ID));
      this.cdr.detectChanges();
    } catch {
      // Non-fatal: leave Send Message hidden, and retry on the next entity resolution.
      this._communicationCheckedForEntityID = null;
    }
  }

  private static _nextExcelMenuInstanceId = 0;
  private _excelAddinEnabled = false;
  private _savedViewID: string | null = null;
  @ViewChild('excelMenuTrigger') private _excelMenuTrigger?: ElementRef<HTMLButtonElement>;

  /** Unique DOM id pairing the unified Export/Excel disclosure trigger with its action popover. */
  public readonly ExcelMenuId = `mj-entity-grid-excel-menu-${++EntityDataGridComponent._nextExcelMenuInstanceId}`;
  /** True while the unified Export/Excel toolbar action popover is open. */
  public ShowExcelMenu = false;

  /**
   * Optional ID of the persisted `MJ: User Views` record backing the rows on screen when a parent
   * container (such as `<mj-entity-viewer>` / `<mj-grid-view-renderer>`) loads the view itself and
   * feeds the grid `[Data]` + `{ EntityName }` params. Used by Open in Excel without giving the grid
   * ownership of persisting the `UserView` record.
   */
  @Input()
  set SavedViewID(value: string | null) {
    const normalized = value?.trim() || null;
    if (normalized !== this._savedViewID) {
      this._savedViewID = normalized;
      if (normalized) {
        void this.resolveExcelAddinAvailability();
      }
    }
  }
  get SavedViewID(): string | null {
    return this._savedViewID;
  }

  /** The saved view ID to open in Excel: explicit `SavedViewID` input, else the grid's loaded `_viewEntity`. */
  private get effectiveSavedViewID(): string | null {
    if (this._savedViewID) {
      return this._savedViewID;
    }
    const view = this._viewEntity;
    if (!view || view.IsSaved === false) {
      return null;
    }
    return view.ID?.trim() || null;
  }

  /** Resolves the workbook source (`View` for saved views, `Entity` for unscoped default entity grids). */
  private get resolvedExcelSource(): ExcelWorkbookSourceRequest | null {
    return ResolveGridExcelSource({
      ShowButton: this._showOpenInExcelButton,
      AddinEnabled: this._excelAddinEnabled,
      SavedViewID: this.effectiveSavedViewID,
      EntityID: this._entityInfo?.ID ?? null,
      // A user filter scopes the grid like a host filter does, so the workbook cannot be the whole entity.
      ExtraFilter: this.userFilterWhereClause
        ? ComposeExtraFilter(this.hostExtraFilterText(this._params?.ExtraFilter), this.userFilterWhereClause) ?? null
        : this._params?.ExtraFilter ?? null,
      AlternateBaseView: this._alternateBaseView ?? this._params?.AlternateBaseView ?? null,
    });
  }

  /** True while Open in Excel is building the workbook. */
  public IsOpeningInExcel = false;

  /** Tooltip matching the resolved workbook source (`View` vs `Entity`). */
  get OpenInExcelTooltip(): string {
    return ExcelSourceTooltip(this.resolvedExcelSource);
  }

  /** Subtitle shown under "Open in Excel" inside the unified toolbar menu. */
  get OpenInExcelDescription(): string {
    return ExcelSourceMenuDescription(this.resolvedExcelSource);
  }

  /** True when the toolbar offers Open in Excel (saved view or unscoped entity, and the host serves the add-in). */
  get CanOpenInExcel(): boolean {
    return this.resolvedExcelSource !== null;
  }

  /** Toggles the unified Export/Excel action popover. */
  public ToggleExcelMenu(): void {
    if (this.ShowOverflowMenu) {
      this.CloseOverflowMenu();
    }
    this.ShowExcelMenu = !this.ShowExcelMenu;
    this.cdr.detectChanges();

    if (this.ShowExcelMenu) {
      setTimeout(() => {
        document.addEventListener('click', this.handleExcelMenuOutsideClick);
      }, 0);
    } else {
      document.removeEventListener('click', this.handleExcelMenuOutsideClick);
    }
  }

  /** Closes the unified Export/Excel action popover, optionally restoring focus to the trigger button. */
  public CloseExcelMenu(restoreFocus = false): void {
    if (!this.ShowExcelMenu) {
      document.removeEventListener('click', this.handleExcelMenuOutsideClick);
      return;
    }
    this.ShowExcelMenu = false;
    document.removeEventListener('click', this.handleExcelMenuOutsideClick);
    this.cdr.detectChanges();
    if (restoreFocus) {
      this._excelMenuTrigger?.nativeElement?.focus();
    }
  }

  /** Handles Escape key dismissal inside the unified Export/Excel dropdown. */
  public OnExcelMenuEscape(event: Event): void {
    if (!this.ShowExcelMenu) {
      return;
    }
    event.stopPropagation();
    this.CloseExcelMenu(true);
  }

  /** Invokes Open in Excel from the unified toolbar popover. */
  public OnOpenInExcelFromMenu(): void {
    this.CloseExcelMenu();
    void this.OnOpenInExcelClick();
  }

  /** Invokes static snapshot export from the unified toolbar popover. */
  public OnExportSnapshotFromMenu(): void {
    this.CloseExcelMenu();
    this.OnExportClick();
  }

  private handleExcelMenuOutsideClick = (): void => {
    this.CloseExcelMenu();
  };

  /**
   * Asks the host, once per provider (the client caches the answer), whether it serves the Excel add-in.
   */
  private async resolveExcelAddinAvailability(): Promise<void> {
    const provider = this.ProviderToUse;
    if ((!this.effectiveSavedViewID && !this._entityInfo?.ID) || this._excelAddinEnabled || !provider) {
      return;
    }
    try {
      this._excelAddinEnabled = await ExcelAddinClient.Instance.IsEnabled(provider);
      if (this._excelAddinEnabled) {
        this.cdr.detectChanges();
      }
    } catch (e) {
      // Non-fatal: the option stays hidden. The client already treats an unreadable status as "off".
      LogError(`EntityDataGrid: Excel add-in status check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Builds a workbook that loads the saved view or unscoped entity in Excel, and downloads it. */
  public async OnOpenInExcelClick(): Promise<void> {
    const source = this.resolvedExcelSource;
    if (!source || this.IsOpeningInExcel) {
      return;
    }
    this.IsOpeningInExcel = true;
    this.cdr.detectChanges();
    try {
      const result = await ExcelAddinClient.Instance.OpenInExcel([source], this.ProviderToUse);
      if (result.Success) {
        MJNotificationService.Instance?.CreateSimpleNotification(
          `Downloaded ${result.FileName}. Open it in Excel and sign in to load the data.`, 'success', 5000);
      } else {
        MJNotificationService.Instance?.CreateSimpleNotification(result.ErrorMessage || 'The workbook could not be built.', 'error', 6000);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`EntityDataGrid: Open in Excel failed: ${message}`);
      MJNotificationService.Instance?.CreateSimpleNotification(`Open in Excel failed: ${message}`, 'error', 6000);
    } finally {
      this.IsOpeningInExcel = false;
      this.cdr.detectChanges();
    }
  }

  // ========================================
  // Navigation Inputs
  // ========================================

  private _autoNavigate: boolean = true;
  /**
   * When true, clicking or double-clicking a row will emit a navigation request.
   * The parent component can handle the navigationRequested event to open the record.
   */
  @Input()
  set AutoNavigate(value: boolean) {
    this._autoNavigate = value;
  }
  get AutoNavigate(): boolean {
    return this._autoNavigate;
  }

  private _navigateOnDoubleClick: boolean = true;
  /**
   * When true, navigation is triggered on double-click only.
   * When false, navigation is triggered on single click.
   * Only applies when AutoNavigate is true.
   */
  @Input()
  set NavigateOnDoubleClick(value: boolean) {
    this._navigateOnDoubleClick = value;
  }
  get NavigateOnDoubleClick(): boolean {
    return this._navigateOnDoubleClick;
  }

  private _createRecordMode: 'Dialog' | 'Tab' = 'Tab';
  /**
   * How to open new records when the "New" button is clicked:
   * - 'Tab': Emit event to open in a new tab (default)
   * - 'Dialog': Emit event to open in a dialog
   */
  @Input()
  set CreateRecordMode(value: 'Dialog' | 'Tab') {
    this._createRecordMode = value;
  }
  get CreateRecordMode(): 'Dialog' | 'Tab' {
    return this._createRecordMode;
  }

  private _newRecordValues: Record<string, unknown> = {};
  /**
   * Default values to set on new records.
   * These values are passed with the newRecordDialogRequested event.
   */
  @Input()
  set NewRecordValues(value: Record<string, unknown>) {
    this._newRecordValues = value || {};
  }
  get NewRecordValues(): Record<string, unknown> {
    return this._newRecordValues;
  }

  // ========================================
  // Entity Actions Inputs
  // ========================================

  private _showEntityActionButtons: boolean = false;
  /**
   * When true, displays entity action buttons in the toolbar overflow menu.
   * Entity actions are loaded dynamically based on the current entity.
   * The entityActionsLoaded event is emitted when actions are ready.
   */
  @Input()
  set ShowEntityActionButtons(value: boolean) {
    this._showEntityActionButtons = value;
    if (value && this._entityInfo) {
      this.LoadEntityActionsRequested.emit({ entityInfo: this._entityInfo });
    }
  }
  get ShowEntityActionButtons(): boolean {
    return this._showEntityActionButtons;
  }

  private _entityActions: EntityActionConfig[] = [];
  /**
   * Array of entity actions to display in the toolbar.
   * Set this after receiving the entityActionsLoaded event.
   */
  @Input()
  set EntityActions(value: EntityActionConfig[]) {
    this._entityActions = value || [];
  }
  get EntityActions(): EntityActionConfig[] {
    return this._entityActions;
  }

  private _autoLoadEntityActions = false;
  private _entityActionsAutoLoaded = false;
  /**
   * When true, the grid resolves the current entity's active EntityActions itself (via the metadata-only
   * `EntityActionEngineBase`) and shows them — no parent wiring or `LoadEntityActionsRequested` handler
   * needed. Buttons appear only when the entity actually has active actions (data-driven). Actions whose
   * invocation names a `RuntimeUXDriverClass` mount that interactive driver in-place when clicked.
   */
  @Input()
  set AutoLoadEntityActions(value: boolean) {
    this._autoLoadEntityActions = value;
    void this.maybeAutoLoadEntityActions();
  }
  get AutoLoadEntityActions(): boolean {
    return this._autoLoadEntityActions;
  }

  /** Loads + maps the entity's active actions once, when auto-load is on and the entity is known. */
  private async maybeAutoLoadEntityActions(): Promise<void> {
    if (!this._autoLoadEntityActions || !this._entityInfo || this._entityActionsAutoLoaded) {
      return;
    }
    this._entityActionsAutoLoaded = true;
    try {
      const provider = this.ProviderToUse;
      const engine = this.entityActionEngine();
      await engine.Config(false, provider.CurrentUser, provider);
      const configs = this.mapEntityActionsToConfigs(engine, this._entityInfo.Name);
      if (configs.length > 0) {
        this._entityActions = configs;
        this._showEntityActionButtons = true;
        this.cdr.detectChanges();
      }
    } catch {
      // Non-fatal: leave the action bar empty if the engine can't load.
      this._entityActionsAutoLoaded = false;
    }
  }

  /** The EntityAction engine for this grid's provider, so a multi-provider client reads the right server's actions. */
  private entityActionEngine(): EntityActionEngineBase {
    return <EntityActionEngineBase>EntityActionEngineBase.GetProviderInstance(this.ProviderToUse, EntityActionEngineBase);
  }

  /** Maps the entity's active EntityActions to grid configs, carrying the driver key + RecordProcessID. */
  private mapEntityActionsToConfigs(engine: EntityActionEngineBase, entityName: string): EntityActionConfig[] {
    return engine.GetActionsByEntityName(entityName, 'Active').map((ea): EntityActionConfig => {
      const driverInvocation = engine.Invocations.find(i => UUIDsEqual(i.EntityActionID, ea.ID) && !!i.RuntimeUXDriverClass);
      const recordProcessParam = engine.Params.find(p => UUIDsEqual(p.EntityActionID, ea.ID) && p.ActionParam?.trim().toLowerCase() === 'recordprocessid');
      const config: EntityActionConfig = {
        id: ea.ID,
        name: ea.Action ?? 'Action',
        icon: 'fa-solid fa-bolt',
        runtimeUXDriverClass: driverInvocation?.RuntimeUXDriverClass ?? undefined,
      };
      if (recordProcessParam?.Value) {
        config.metadata = { RecordProcessID: recordProcessParam.Value };
      }
      return config;
    });
  }

  // ========================================
  // Aggregate Inputs
  // ========================================

  /**
   * Aggregate configuration for the grid.
   * When provided, aggregate expressions are calculated alongside data and displayed:
   * - Column-bound aggregates appear in a pinned bottom row
   * - Card-bound aggregates are exposed via AggregateValues for use with AggregatePanelComponent
   */
  @Input()
  set AggregatesConfig(value: ViewGridAggregatesConfig | null) {
    this._hostAggregatesConfig = value;
    this._aggregatesConfigFromHost = value != null;
    this._aggregatesConfig = value;
  }
  get AggregatesConfig(): ViewGridAggregatesConfig | null {
    return this._aggregatesConfig;
  }

  /**
   * Returns the aggregate values map, keyed by expression or id.
   * Use this to pass values to AggregatePanelComponent.
   */
  public get AggregateValuesMap(): Map<string, AggregateValue> {
    return this._aggregateValues;
  }

  /**
   * Returns the raw aggregate results from the last RunView call.
   */
  public get AggregateResultsList(): AggregateResult[] {
    return this._aggregateResults;
  }

  /**
   * Whether aggregates are currently loading.
   */
  public get AggregatesLoading(): boolean {
    return this._aggregatesLoading;
  }

  /**
   * Whether `_gridState` can be believed to describe the CURRENT entity.
   *
   * The evidence is the one `buildAgColumnDefs()` already relies on: a `columnSettings` list none
   * of whose names resolve to a field of this entity did not come from this entity. A state with
   * no `columnSettings` at all is no evidence either way, so it is trusted — refusing there would
   * break a perfectly valid aggregates-only state.
   *
   * Deliberately NOT a check of the aggregate expressions themselves. Those are raw SQL
   * (`SUM(OrderTotal)`, `COUNT(*)`), so validating them means parsing SQL and would reject valid
   * expressions over joins or literals. The column list is the honest, already-computed signal.
   */
  private gridStateDescribesCurrentEntity(): boolean {
    const settings = this._gridState?.columnSettings;
    if (!this._entityInfo || !settings?.length) {
      return true;
    }
    return settings.some(col =>
      this._entityInfo!.Fields.some(f => f.Name.toLowerCase() === col.Name.toLowerCase())
    );
  }

  /**
   * The aggregates to write into CAPTURED state, as distinct from the ones to compute.
   *
   * These differ in exactly one case. {@link effectiveAggregatesConfig} returns `undefined` when it
   * refuses a foreign grid state, which is right for computing — but `persistGridStateToView()` and
   * `persistUserDefaultGridState()` both assign `aggregates` unconditionally, so `undefined` does not mean
   * "no opinion", it means "this view has no aggregates". A single column resize would then erase
   * the loaded view's real aggregates. Refusing the wrong numbers only to delete the right ones is
   * not an improvement (raised by @rkihm-BC reviewing #4656).
   *
   * So on refusal — and ONLY on refusal, so that nothing about a non-refused state changes — fall
   * back to what the loaded view record legitimately holds.
   *
   * Which hosts this protects. It serves a host that binds `mj-entity-data-grid` DIRECTLY with a
   * saved-view `[Params]` (`ViewID`/`ViewName`) and a separate `[GridState]`: only there does the
   * grid hold a `_viewEntity` whose aggregates can differ from the state's. It does NOT reach the
   * `mj-entity-viewer` path. There `mj-grid-view-renderer` hands the grid `{ EntityName }` unless a
   * view-type config supplies `params` (nothing in-repo does), so `_viewEntity` is null; and both
   * in-repo hosts parse the `[GridState]` they bind from the very record the viewer saves to. A
   * foreign state on that path is therefore a POLLUTED record whose aggregates are the foreign
   * ones, and capturing `undefined` is what removes them — which is the intended outcome.
   *
   * The user-default path needs no equivalent: `loadUserDefaultGridState()` adopts its aggregates
   * into `_aggregatesConfig`, which outranks the grid state and so never reaches a refusal.
   */
  private get capturableAggregatesConfig(): ViewGridAggregatesConfig | undefined {
    const refusedForeignState =
      !this._aggregatesConfig &&
      !!this._gridState?.aggregates &&
      !this.gridStateDescribesCurrentEntity();

    if (refusedForeignState) {
      return this._viewEntity?.GridStateObject?.aggregates ?? undefined;
    }
    return this.effectiveAggregatesConfig ?? undefined;
  }

  /**
   * Returns the effective aggregates config, preferring _aggregatesConfig but falling back to _gridState.aggregates.
   * This ensures aggregates work regardless of whether they came from explicit config or from view's GridState.
   *
   * The fallback is refused when the grid state is not this entity's. Aggregates are raw SQL
   * expressions carrying their own labels, so a foreign state does not fail visibly the way a
   * foreign column list does — `COUNT(*)` evaluates against any entity, so a card reading
   * "Open Orders" renders a real count of whatever this grid is actually showing. A plausible
   * number under someone else's label is worse than a blank one, because nothing looks wrong.
   * An explicit `[AggregatesConfig]` is the host's instruction and always wins.
   */
  private get effectiveAggregatesConfig(): ViewGridAggregatesConfig | null | undefined {
    if (this._aggregatesConfig) {
      return this._aggregatesConfig;
    }
    return this.gridStateDescribesCurrentEntity() ? this._gridState?.aggregates : undefined;
  }

  private _cardAggregatesCache: ViewGridAggregate[] = [];
  private _cardAggregatesKey = '';
  private _columnAggregatesCache: ViewGridAggregate[] = [];
  private _columnAggregatesKey = '';

  private buildAggregatesCacheKey(expressions: ViewGridAggregate[] | undefined, displayType: 'card' | 'column'): string {
    if (!expressions || expressions.length === 0) {
      return '';
    }
    return expressions
      .filter(a => a.enabled !== false && a.displayType === displayType)
      .map(a => `${a.id ?? a.expression}:${a.label ?? ''}:${a.order ?? 0}:${a.column ?? ''}`)
      .join('|');
  }

  /**
   * Returns enabled aggregates configured for card display.
   * Memoized by expression signature so template bindings do not allocate a new array
   * or trigger `AggregatePanelComponent.ngOnChanges` on unrelated change-detection passes.
   */
  public get CardAggregates(): ViewGridAggregate[] {
    const config = this.effectiveAggregatesConfig;
    const expressions = config?.expressions;
    if (!expressions || expressions.length === 0) {
      return this._cardAggregatesCache.length === 0 ? this._cardAggregatesCache : (this._cardAggregatesCache = []);
    }
    const key = this.buildAggregatesCacheKey(expressions, 'card');
    if (key !== this._cardAggregatesKey) {
      this._cardAggregatesKey = key;
      this._cardAggregatesCache = expressions
        .filter(a => a.enabled !== false && a.displayType === 'card')
        .sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    return this._cardAggregatesCache;
  }

  /**
   * Returns enabled aggregates configured for column footer display.
   * Memoized by expression signature to avoid per-CD array allocation and sorting.
   */
  public get ColumnAggregates(): ViewGridAggregate[] {
    const config = this.effectiveAggregatesConfig;
    const expressions = config?.expressions;
    if (!expressions || expressions.length === 0) {
      return this._columnAggregatesCache.length === 0 ? this._columnAggregatesCache : (this._columnAggregatesCache = []);
    }
    const key = this.buildAggregatesCacheKey(expressions, 'column');
    if (key !== this._columnAggregatesKey) {
      this._columnAggregatesKey = key;
      this._columnAggregatesCache = expressions
        .filter(a => a.enabled !== false && a.displayType === 'column')
        .sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    return this._columnAggregatesCache;
  }

  /**
   * Whether to show aggregate summary row (has column-type aggregates with values).
   */
  public get ShowAggregateSummary(): boolean {
    const hasColumnAggs = this.ColumnAggregates.length > 0;
    const hasValues = this._aggregateValues.size > 0;
    return hasColumnAggs && hasValues;
  }

  /**
   * Whether to show aggregate panel (has card-type aggregates with values).
   */
  public get ShowAggregatePanel(): boolean {
    return this.CardAggregates.length > 0 && this._aggregateValues.size > 0;
  }

  /**
   * Get formatted aggregate value for display
   */
  public GetAggregateValue(agg: ViewGridAggregate): string {
    const key = agg.id || agg.expression;
    const value = this._aggregateValues.get(key);
    if (value == null) return '—';

    // Format based on value type
    if (typeof value === 'number') {
      return value.toLocaleString('en-US', {
        maximumFractionDigits: 2,
        minimumFractionDigits: 0
      });
    }
    // A date aggregate reaches the browser as an ISO string: the server JSON-stringifies the value
    // and the client parses it back, which turns a Date into text. Resolve the column's type first
    // so a `date` column renders as its stored day whether the value is a Date or that string.
    if (typeof value !== 'boolean' && this.aggregateIsDateOnly(agg)) {
      return FormatDateOnly(value);
    }
    if (value instanceof Date) {
      return value.toLocaleDateString();
    }
    // A timestamp aggregate arrives as the same ISO string. It names an instant, so it is rendered
    // in local time, as a Date instance would be — not printed as the wire text.
    if (typeof value === 'string' && AggregateField(agg, this._entityInfo)?.TSType === EntityFieldTSType.Date) {
      const date = new Date(value);
      if (!isNaN(date.getTime())) return date.toLocaleDateString();
    }
    return String(value);
  }

  /** @deprecated Use {@link GetAggregateValue}. */
  public getAggregateValue(agg: ViewGridAggregate): string {
    return this.GetAggregateValue(agg);
  }

  /**
   * Whether an aggregate summarises a date-only column. An aggregate carries no field metadata of
   * its own, so the column is read from a single-field expression such as `MIN(IntakeDate)` or
   * from the column the aggregate is pinned under. A `date` column is a calendar day and must not
   * be shifted into the reader's zone (MJ#4210).
   */
  private aggregateIsDateOnly(agg: ViewGridAggregate): boolean {
    return IsDateOnlySQLType(AggregateField(agg, this._entityInfo)?.Type);
  }

  // ========================================
  // Event Outputs
  // ========================================

  // Aggregate Results
  /**
   * Emitted when aggregate results are loaded.
   * Contains the array of AggregateResult objects and a values map for easy lookup.
   */
  @Output() AggregatesLoaded = new EventEmitter<{ results: AggregateResult[]; values: Map<string, AggregateValue>; executionTime?: number }>();

  // Row Selection
  @Output() BeforeRowSelect = new EventEmitter<BeforeRowSelectEventArgs>();
  @Output() AfterRowSelect = new EventEmitter<AfterRowSelectEventArgs>();
  @Output() BeforeRowDeselect = new EventEmitter<BeforeRowDeselectEventArgs>();
  @Output() AfterRowDeselect = new EventEmitter<AfterRowDeselectEventArgs>();
  @Output() SelectionChange = new EventEmitter<string[]>();

  // Row Click
  @Output() BeforeRowClick = new EventEmitter<BeforeRowClickEventArgs>();
  @Output() AfterRowClick = new EventEmitter<AfterRowClickEventArgs>();
  @Output() BeforeRowDoubleClick = new EventEmitter<BeforeRowDoubleClickEventArgs>();
  @Output() AfterRowDoubleClick = new EventEmitter<AfterRowDoubleClickEventArgs>();

  // Foreign Key Link Click
  /**
   * Emitted when a foreign key link is clicked in the grid.
   * Parent components should handle this to navigate to the related record.
   */
  @Output() ForeignKeyClick = new EventEmitter<ForeignKeyClickEvent>();

  // Editing
  @Output() BeforeCellEdit = new EventEmitter<BeforeCellEditEventArgs>();
  @Output() AfterCellEditBegin = new EventEmitter<AfterCellEditBeginEventArgs>();
  @Output() BeforeCellEditCommit = new EventEmitter<BeforeCellEditCommitEventArgs>();
  @Output() AfterCellEditCommit = new EventEmitter<AfterCellEditCommitEventArgs>();
  @Output() BeforeCellEditCancel = new EventEmitter<BeforeCellEditCancelEventArgs>();
  @Output() AfterCellEditCancel = new EventEmitter<AfterCellEditCancelEventArgs>();
  @Output() BeforeRowSave = new EventEmitter<BeforeRowSaveEventArgs>();
  @Output() AfterRowSave = new EventEmitter<AfterRowSaveEventArgs>();
  @Output() BeforeRowDelete = new EventEmitter<BeforeRowDeleteEventArgs>();
  @Output() AfterRowDelete = new EventEmitter<AfterRowDeleteEventArgs>();

  // Data Loading
  @Output() BeforeDataLoad = new EventEmitter<BeforeDataLoadEventArgs>();
  @Output() AfterDataLoad = new EventEmitter<AfterDataLoadEventArgs>();
  @Output() BeforeDataRefresh = new EventEmitter<BeforeDataRefreshEventArgs>();
  @Output() AfterDataRefresh = new EventEmitter<AfterDataRefreshEventArgs>();

  // Sorting
  @Output() BeforeSort = new EventEmitter<BeforeSortEventArgs>();
  @Output() AfterSort = new EventEmitter<AfterSortEventArgs>();

  // Column Management
  @Output() BeforeColumnReorder = new EventEmitter<BeforeColumnReorderEventArgs>();
  @Output() AfterColumnReorder = new EventEmitter<AfterColumnReorderEventArgs>();
  @Output() BeforeColumnResize = new EventEmitter<BeforeColumnResizeEventArgs>();
  @Output() AfterColumnResize = new EventEmitter<AfterColumnResizeEventArgs>();
  @Output() BeforeColumnVisibilityChange = new EventEmitter<BeforeColumnVisibilityChangeEventArgs>();
  @Output() AfterColumnVisibilityChange = new EventEmitter<AfterColumnVisibilityChangeEventArgs>();

  // Grid State
  @Output() GridStateChanged = new EventEmitter<GridStateChangedEvent>();

  // Toolbar Actions (legacy names)
  @Output() AddRequested = new EventEmitter<void>();
  @Output() DeleteRequested = new EventEmitter<Record<string, unknown>[]>();
  @Output() ExportRequested = new EventEmitter<void>();

  // Predefined Toolbar Button Events
  @Output() NewButtonClick = new EventEmitter<void>();
  @Output() RefreshButtonClick = new EventEmitter<void>();
  @Output() ExportButtonClick = new EventEmitter<void>();
  @Output() DeleteButtonClick = new EventEmitter<Record<string, unknown>[]>();
  @Output() CompareButtonClick = new EventEmitter<Record<string, unknown>[]>();
  @Output() MergeButtonClick = new EventEmitter<Record<string, unknown>[]>();
  @Output() AddToListButtonClick = new EventEmitter<Record<string, unknown>[]>();
  @Output() DuplicateSearchButtonClick = new EventEmitter<Record<string, unknown>[]>();
  @Output() CommunicationButtonClick = new EventEmitter<Record<string, unknown>[]>();
  /** Raised when the user clicks the column-chooser / "Manage Columns" toolbar affordance. The host opens its column-management UI (see {@link onColumnChooserClick}). */
  @Output() ManageColumnsRequested = new EventEmitter<void>();

  // Navigation Events
  /**
   * Emitted when a row is clicked/double-clicked and AutoNavigate is enabled.
   * Parent components should handle this to open the entity record.
   */
  @Output() NavigationRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    record: Record<string, unknown>;
    compositeKey: string;
  }>();

  /**
   * Emitted when the "New" button is clicked and CreateRecordMode is 'Dialog'.
   * Parent components should handle this to show a new record dialog.
   */
  @Output() NewRecordDialogRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    defaultValues: Record<string, unknown>;
  }>();

  /**
   * Emitted when the "New" button is clicked and CreateRecordMode is 'Tab'.
   * Parent components should handle this to open a new record in a tab.
   */
  @Output() NewRecordTabRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    defaultValues: Record<string, unknown>;
  }>();

  // Dialog Request Events (for Explorer-specific dialogs)
  /**
   * Emitted when Compare Records functionality is requested.
   * Parent components should handle this to show the compare dialog.
   */
  @Output() CompareRecordsRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    records: Record<string, unknown>[];
  }>();

  /**
   * Emitted when Merge Records functionality is requested.
   * Parent components should handle this to show the merge dialog.
   */
  @Output() MergeRecordsRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    records: Record<string, unknown>[];
  }>();

  /**
   * Emitted when Communication/Send Message functionality is requested.
   * Parent components should handle this to show the communication dialog.
   */
  @Output() CommunicationRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    records: Record<string, unknown>[];
    viewParams: RunViewParams | null;
  }>();

  /**
   * Emitted when duplicate search functionality is requested.
   * Parent components should handle this to show the duplicate search results.
   */
  @Output() DuplicateSearchRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    records: Record<string, unknown>[];
  }>();

  /**
   * Emitted when the Add to List button is clicked.
   * Parent components should handle this to show the list management dialog.
   */
  @Output() AddToListRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    records: Record<string, unknown>[];
    recordIds: string[];
  }>();

  /** Dialog-only event. Unlike the public full-record events, these rows can be keys and labels only. */
  @Output() ListDialogRequested = new EventEmitter<{ Entity: EntityInfo; Records: ViewingRecord[]; Projected: boolean }>();

  // Entity Action Events
  /**
   * Emitted when entity actions need to be loaded.
   * Parent components should load actions and set the EntityActions input.
   */
  @Output() LoadEntityActionsRequested = new EventEmitter<{
    entityInfo: EntityInfo;
  }>();

  /**
   * Emitted when an entity action is selected for execution.
   * Parent components should handle the action execution.
   */
  @Output() EntityActionRequested = new EventEmitter<{
    entityInfo: EntityInfo;
    action: EntityActionConfig;
    selectedRecords: Record<string, unknown>[];
  }>();

  // ========================================
  // View Children
  // ========================================

  @ViewChild('gridContainer') GridContainer!: ElementRef<HTMLDivElement>;

  /** @deprecated Use {@link GridContainer}. */
  get gridContainer(): ElementRef<HTMLDivElement> {
    return this.GridContainer;
  }
  /** @deprecated Use {@link GridContainer}. */
  set gridContainer(value: ElementRef<HTMLDivElement>) {
    this.GridContainer = value;
  }

  // ========================================
  // AG Grid Properties
  // ========================================

  /** AG Grid column definitions */
  public AgColumnDefs: ColDef[] = [];

  /** @deprecated Use {@link AgColumnDefs}. */
  public get agColumnDefs(): ColDef[] {
    return this.AgColumnDefs;
  }
  /** @deprecated Use {@link AgColumnDefs}. */
  public set agColumnDefs(value: ColDef[]) {
    this.AgColumnDefs = value;
  }

  /** AG Grid row data */
  public RowData: Record<string, unknown>[] = [];

  /** @deprecated Use {@link RowData}. */
  public get rowData(): Record<string, unknown>[] {
    return this.RowData;
  }
  /** @deprecated Use {@link RowData}. */
  public set rowData(value: Record<string, unknown>[]) {
    this.RowData = value;
  }

  /** AG Grid API reference */
  private gridApi: GridApi | null = null;

  /** AG Grid theme (v34+) with custom selection colors */
  public AgGridTheme: Theme = themeAlpine.withParams({
    backgroundColor: 'var(--mj-bg-surface)',
    foregroundColor: 'var(--mj-text-primary)',
    textColor: 'var(--mj-text-primary)',
    borderColor: 'var(--mj-border-default)',
    chromeBackgroundColor: 'var(--mj-bg-surface-card)',
    headerBackgroundColor: 'var(--mj-bg-surface-card)',
    headerTextColor: 'var(--mj-text-secondary)',
    cellTextColor: 'var(--mj-text-primary)',
    subtleTextColor: 'var(--mj-text-muted)',
    dataBackgroundColor: 'var(--mj-bg-surface)',
    oddRowBackgroundColor: 'var(--mj-bg-surface-card)',
    rowHoverColor: 'var(--mj-bg-surface-hover, color-mix(in srgb, var(--mj-brand-primary) 5%, var(--mj-bg-surface)))',
    selectedRowBackgroundColor: 'color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface))',
    accentColor: 'var(--mj-brand-primary)',
    borderRadius: 'var(--mj-radius-sm)',
    browserColorScheme: 'inherit',
  });

  /** @deprecated Use {@link AgGridTheme}. */
  public get agGridTheme(): Theme {
    return this.AgGridTheme;
  }
  /** @deprecated Use {@link AgGridTheme}. */
  public set agGridTheme(value: Theme) {
    this.AgGridTheme = value;
  }

  /** AG Grid row selection configuration */
  public AgRowSelection: RowSelectionOptions = { mode: 'singleRow' };

  /** @deprecated Use {@link AgRowSelection}. */
  public get agRowSelection(): RowSelectionOptions {
    return this.AgRowSelection;
  }
  /** @deprecated Use {@link AgRowSelection}. */
  public set agRowSelection(value: RowSelectionOptions) {
    this.AgRowSelection = value;
  }

  /** Default column settings */
  public DefaultColDef: ColDef = {
    sortable: true,
    filter: false,
    resizable: true,
    minWidth: 80
  };

  /** @deprecated Use {@link DefaultColDef}. */
  public get defaultColDef(): ColDef {
    return this.DefaultColDef;
  }
  /** @deprecated Use {@link DefaultColDef}. */
  public set defaultColDef(value: ColDef) {
    this.DefaultColDef = value;
  }

  /**
   * Update defaultColDef when text wrapping setting changes
   * Enables/disables auto row height and cell text wrapping
   */
  private updateDefaultColDefForWrapping(): void {
    if (this._wrapText) {
      this.DefaultColDef = {
        ...this.DefaultColDef,
        wrapText: true,
        autoHeight: true,
        cellClass: 'cell-wrap-text'
      };
    } else {
      // Remove wrapping properties
      const { wrapText, autoHeight, cellClass, ...rest } = this.DefaultColDef;
      this.DefaultColDef = rest;
    }

    // Refresh the grid to apply changes
    if (this.gridApi) {
      this.gridApi.setGridOption('defaultColDef', this.DefaultColDef);
      this.gridApi.refreshCells({ force: true });
    }
  }

  /**
   * Get row ID function for AG Grid.
   *
   * `__pk` is minted by {@link getRowKey}, which guarantees a non-empty, collision-free value.
   * The guard here covers the one case that does not come from there: the infinite row model
   * hands `getRowId` a node whose `data` is not yet loaded, and reading `['__pk']` off that
   * throws inside ag-Grid's own call stack.
   */
  public GetRowId = (params: GetRowIdParams<Record<string, unknown>>): string => this.resolveRowId(params);

  /**
   * The body of {@link GetRowId}, on the prototype so it is reachable without constructing the
   * component (the public member has to stay an arrow field: the template passes it to ag-Grid
   * as a bare reference, `[getRowId]="getRowId"` (the deprecated accessor returning this field), which would lose `this`).
   */
  private resolveRowId(params: GetRowIdParams<Record<string, unknown>>): string {
    const pk = params.data?.['__pk'];
    return typeof pk === 'string' && pk.length > 0
      ? pk
      : `mjrow_pending_${this._syntheticRowKeySeq++}`;
  }

  /** @deprecated Use {@link GetRowId}. */
  public get getRowId() {
    return this.GetRowId;
  }
  /** @deprecated Use {@link GetRowId}. */
  public set getRowId(value) {
    this.GetRowId = value;
  }

  /** Suppress sort changed events during programmatic updates */
  private suppressSortEvents: boolean = false;

  /** AG Grid options for infinite scroll mode */
  public GridOptions: GridOptions = {};

  /** @deprecated Use {@link GridOptions}. */
  public get gridOptions(): GridOptions {
    return this.GridOptions;
  }
  /** @deprecated Use {@link GridOptions}. */
  public set gridOptions(value: GridOptions) {
    this.GridOptions = value;
  }

  /** Datasource for infinite scroll mode */
  private infiniteDatasource: IDatasource | null = null;

  // ========================================
  // Internal State
  // ========================================

  private _useExternalData: boolean = false;
  private _allData: Record<string, unknown>[] = [];
  private _rowDataMap = new Map<string, GridRowData>();
  private _entityInfo: EntityInfo | null = null;
  private _viewEntity: MJUserViewEntityExtended | null = null;
  private _columnStates: ColumnRuntimeState[] = [];
  private _sortState: DataGridSortState[] = [];
  private _filterState: FilterState[] = [];
  private _editingRowKey: string | null = null;
  private _editingField: string | null = null;
  private _pendingChanges: PendingChange[] = [];

  // Aggregate state
  private _aggregatesConfig: ViewGridAggregatesConfig | null = null;
  private _aggregateResults: AggregateResult[] = [];
  private _aggregateValues: Map<string, AggregateValue> = new Map();
  private _aggregatesLoading: boolean = false;

  // ========================================
  // Public Read-Only Properties
  // ========================================

  /**
   * The loaded view entity if using a stored view (ViewID, ViewName, or ViewEntity in Params).
   * Null for dynamic views or when using legacy entityName input.
   */
  public get ViewEntity(): MJUserViewEntityExtended | null {
    return this._viewEntity;
  }

  /**
   * The entity metadata for the current data source.
   * Available after Params is set and data is loaded.
   */
  public get EntityInfo(): EntityInfo | null {
    return this._entityInfo;
  }

  /**
   * True if using a dynamic view (EntityName only) rather than a stored view.
   * False if using ViewID, ViewName, ViewEntity in Params, or viewEntity input.
   */
  public get IsDynamicView(): boolean {
    // If we have a viewEntity (from either Params or input), it's a stored view
    if (this._viewEntity) return false;

    // Check Params for stored view indicators
    if (this._params) {
      return !this._params.ViewID && !this._params.ViewName && !this._params.ViewEntity;
    }

    // Legacy mode without viewEntity is considered dynamic
    return true;
  }

  // Loading state
  Loading: boolean = false;

  /** @deprecated Use {@link Loading}. */
  get loading(): boolean {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  set loading(value: boolean) {
    this.Loading = value;
  }
  private _errorMessage: string = '';
  /**
   * Raw technical error from the last failed load. Kept for callers and the
   * console; the error STATE shown to users leads with FriendlyErrorMessage.
   * Setting a non-empty value logs the technical detail.
   */
  get errorMessage(): string {
    return this._errorMessage;
  }
  set errorMessage(value: string) {
    this._errorMessage = value;
    if (value) {
      LogError(`EntityDataGrid data load failed: ${value}`);
    }
  }
  /**
   * Matches permission/authorization refusals returned by MJCore/MJServer/database
   * providers (e.g. "does not have read permissions on ...", "permission denied for ...",
   * "Unauthorized", "Forbidden") where retrying cannot succeed.
   */
  private static readonly permissionErrorPattern =
    /\b(does not have[^.;\n]{0,40}\bpermissions?\b|do not have[^.;\n]{0,40}\bpermissions?\b|don't have[^.;\n]{0,40}\bpermissions?\b|do not have access|don't have access|permission denied|permissions? (?:was|were) denied|access denied|not authorized|unauthorized|forbidden|insufficient permissions?)\b/i;

  /**
   * True when the last load error represents a permission/authorization refusal
   * where retrying cannot succeed.
   */
  public get IsPermissionError(): boolean {
    if (!this._errorMessage) return false;
    return EntityDataGridComponent.permissionErrorPattern.test(this._errorMessage);
  }

  /**
   * Title shown in the error empty-state. Distinguishes permission refusals
   * from transient server/network load failures.
   */
  public get ErrorStateTitle(): string {
    return this.IsPermissionError ? 'Access denied' : "Couldn't load this data";
  }

  /**
   * Font Awesome icon shown in the error empty-state.
   */
  public get ErrorStateIcon(): string {
    return this.IsPermissionError ? 'fa-solid fa-lock' : 'fa-solid fa-triangle-exclamation';
  }

  /**
   * Empty-state variant for the error banner. Uses `warning` for permission
   * refusals so they do not read as broken server faults, and `error` otherwise.
   */
  public get ErrorStateVariant(): MJEmptyStateVariant {
    return this.IsPermissionError ? 'warning' : 'error';
  }

  /**
   * Retry button label shown in the error empty-state. Empty for permission
   * refusals so `<mj-empty-state>` hides the Retry button.
   */
  public get ErrorStateActionText(): string {
    return this.IsPermissionError ? '' : 'Retry';
  }

  /**
   * Human-first message for the error empty-state. Users see what happened and
   * what to do; the raw error rides along as a de-emphasized parenthetical so a
   * screenshot still carries the detail support needs.
   */
  get FriendlyErrorMessage(): string {
    if (this.IsPermissionError) {
      const friendly = "You don't have permission to view this data. Contact your administrator if you need access.";
      return `${friendly} (Detail: ${this._errorMessage})`;
    }
    const friendly = 'The server may be busy or briefly unreachable — retrying usually fixes this.';
    return this._errorMessage ? `${friendly} (Detail: ${this._errorMessage})` : friendly;
  }
  totalRowCount: number = 0;  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
  private _loadDataPromise: Promise<void> | null = null;
  private _paramsVersion: number = 0;
  private _inFlightParamsVersion: number = -1;
  private _loadSequence: number = 0;
  private _pendingReload: boolean = false;
  private _pendingReloadIsAutoRefresh: boolean = false;

  // Cleanup
  private destroy$ = new Subject<void>();
  private destroyed = false;
  private refreshSubject = new Subject<void>();
  private statesSaveSubject = new Subject<void>();
  private statePersistSubject = new Subject<ViewGridState>();
  private userDefaultsPersistSubject = new Subject<ViewGridState>();

  // Persist state tracking
  private pendingStateToSave: ViewGridState | null = null;
  private isSavingState: boolean = false;

  /**
   * Pending state waiting to be persisted (for flushing on destroy).
   * Tracks state for both saved views and user defaults separately.
   */
  private _pendingViewStateToPersist: ViewGridState | null = null;
  private _pendingUserDefaultsToPersist: ViewGridState | null = null;

  /**
   * Flag to suppress state persistence during view transitions.
   * When true, emitGridStateChanged will not trigger persistence.
   * This prevents the old view's column state from being saved to the new view.
   */
  private _suppressPersist: boolean = false;

  /**
   * Dirty flag to track if grid state has actually been modified by user actions.
   * Only set to true when: column resize, column move, or sort change.
   * Reset to false: when view loads, after successful persistence.
   * This prevents emitting gridStateChanged events when no real change occurred.
   */
  private _isGridStateDirty: boolean = false;

  /**
   * Whether the current user can edit the view.
   * For dynamic views, always true (persists to user settings).
   * For saved views, depends on view ownership and permissions.
   */
  public get CanEditCurrentView(): boolean {
    if (this.IsDynamicView) {
      return true; // Dynamic views persist to user settings
    }
    return this._viewEntity?.UserCanEdit ?? false;
  }

  /** @deprecated Use {@link CanEditCurrentView}. */
  public get canEditCurrentView(): boolean {
    return this.CanEditCurrentView;
  }

  // Overflow menu state
  public ShowOverflowMenu: boolean = false;

  /** @deprecated Use {@link ShowOverflowMenu}. */
  public get showOverflowMenu(): boolean {
    return this.ShowOverflowMenu;
  }
  /** @deprecated Use {@link ShowOverflowMenu}. */
  public set showOverflowMenu(value: boolean) {
    this.ShowOverflowMenu = value;
  }

  // Export dialog state
  public ShowExportDialog: boolean = false;

  /**
   * Number of live record creations or deletions detected for the current entity
   * since the last grid load. Displayed in a non-disruptive floating pill so
   * the user can refresh on demand without losing scroll or sort state.
   */
  public LivePendingChangesCount: number = 0;

  /**
   * Concatenated PK string (`__pk`) of the most recently live-patched visible row.
   */
  public LastPatchedRowKey: string | null = null;
  private _patchedRowClearTimer: ReturnType<typeof setTimeout> | null = null;

  /** @deprecated Use {@link ShowExportDialog}. */
  public get showExportDialog(): boolean {
    return this.ShowExportDialog;
  }
  /** @deprecated Use {@link ShowExportDialog}. */
  public set showExportDialog(value: boolean) {
    this.ShowExportDialog = value;
  }
  public ExportDialogConfig: ExportDialogConfig | null = null;

  /** @deprecated Use {@link ExportDialogConfig}. */
  public get exportDialogConfig(): ExportDialogConfig | null {
    return this.ExportDialogConfig;
  }
  /** @deprecated Use {@link ExportDialogConfig}. */
  public set exportDialogConfig(value: ExportDialogConfig | null) {
    this.ExportDialogConfig = value;
  }

  constructor(
    private cdr: ChangeDetectorRef,
    private elementRef: ElementRef,
    private exportService: ExportService,
    private ngZone: NgZone
  ) {
    super();
    RegisterAgentComponent(GridAgent({
      EntityName: () => this.EntityInfoName,
      Identity: () => JSON.stringify([this.EntityInfo?.ID, this.effectiveSavedViewID, this.agentRowsRevision,
        this.FilterText, this.PagerPageNumber, this._sortState]),
      PersistsSort: () => this.AutoPersistState || this.GridStateChanged.observed || this.AfterSort.observed,
      Ready: () => !!this.gridApi && !this.gridApi.isDestroyed() && !this.Loading &&
        !this._errorMessage && !!this.EntityInfo && !this.gridApi.getEditingCells().length,
      Columns: () => this.agentColumns(),
      RowCount: () => this.gridApi?.getDisplayedRowCount() ?? 0,
      NameReader: () => this.agentNameReader(),
      SelectionCount: () => this.SelectedRowCount,
      CanSelect: () => this.SelectionMode !== 'none',
      CanOpen: () => this.EditMode === 'none' && (this.AfterRowDoubleClick.observed ||
        (this.AutoNavigate && this.NavigateOnDoubleClick && this.NavigationRequested.observed)),
      CanSearch: () => this.ShowToolbar && this.ShowSearch,
      HasSearch: () => !!this.FilterText,
      Search: text => { this.FilterText = text; this.cdr.markForCheck(); },
      Sort: (field, direction) => this.applyUserInitiatedSort(field, direction),
      Activate: (index, open) => this.activateDisplayedRow(index, open)
    }));
  }

  private agentRowsRevision = 0;

  /** Only trust our plain string renderer. A replacement may mask or transform the value. */
  private readonly plainTextRenderers = new WeakSet<object>();

  private agentNameReader(): DisplayNameReader | null {
    const api = this.gridApi;
    const name = ReadableNameField(this.EntityInfo, this.CurrentGridUser);
    if (!api || !name) return null;
    const column = api.getAllDisplayedColumns().find(c => c.getColId() === name);
    const def = column?.getColDef();
    if (!def || def.field !== name || def.valueGetter || def.cellRendererSelector ||
        !this.plainTextRenderers.has(def.cellRenderer)) return null;
    return index => {
      const rowNode = api.getDisplayedRowAtIndex(index);
      if (!rowNode?.data || rowNode.group || !this._rowDataMap.has(rowNode.data.__pk)) return null;
      const text = api.getCellValue<string>({ rowNode, colKey: name, useFormatter: true });
      return typeof text === 'string' && text !== rowNode.data.__pk ? text : null;
    };
  }

  private agentColumns() {
    const entity = this.EntityInfo;
    const user = this.CurrentGridUser;
    if (!entity || !user) return [];
    const displayed = this.gridApi?.getAllDisplayedColumns() ?? [];
    return this.filterToSortableFields(displayed, col => col.getColId())
      .filter(col => col.getColDef().field === col.getColId())
      .map(col => ({
        field: col.getColId(),
        sortable: this.AllowSorting && col.isSortable(),
        sort: col.getSort() ?? null
      }));
  }

  private activateDisplayedRow(index: number, open: boolean): boolean {
    const node = this.gridApi?.getDisplayedRowAtIndex(index);
    const key = node?.data?.__pk;
    if (!node || typeof key !== 'string' || !this._rowDataMap.has(key)) return false;
    if (open) return this.dispatchRowDoubleClick(key, new MouseEvent('dblclick'));
    if (!node.selectable || this.SelectionMode === 'none') return false;
    return this.dispatchRowClick(key, new MouseEvent('click'), () => {
      if (this.gridApi?.getDisplayedRowAtIndex(index) !== node) return false;
      this.gridApi.ensureIndexVisible(index);
      node.setSelected(true, true);
      return !!node.isSelected();
    });
  }

  // ========================================
  // Lifecycle Hooks
  // ========================================

  async ngOnInit() {
    this.setupRefreshDebounce();
    this.setupStatePersistDebounce();
    this.setupUserDefaultsPersistDebounce();
    this.subscribeToLiveEntityEvents();
    this.updateAgRowSelection();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['PinnedLeftFields'] || changes['PinnedRightFields']) {
      this.syncPinningIfChanged();
    }
    if (changes['ConditionalFormatRules']) {
      this.syncConditionalFormattingIfChanged();
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    // Flush any pending state persistence immediately before destroying
    this.EnsurePendingChangesSaved();
    if (this._patchedRowClearTimer) {
      clearTimeout(this._patchedRowClearTimer);
      this._patchedRowClearTimer = null;
    }
    document.removeEventListener('click', this.handleOutsideClick);
    document.removeEventListener('click', this.handleExcelMenuOutsideClick);

    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Immediately persists any pending state changes without waiting for debounce.
   * Called on component destroy to ensure changes aren't lost.
   * Also exposed publicly so parent components can flush before view/entity switches.
   */
  public EnsurePendingChangesSaved(): void {
    // Flush pending view state
    if (this._pendingViewStateToPersist && this._viewEntity) {
      this.persistGridStateToView(this._pendingViewStateToPersist);
      this._pendingViewStateToPersist = null;
    }

    // Flush pending user defaults
    if (this._pendingUserDefaultsToPersist && this._entityInfo) {
      this.persistUserDefaultGridState(this._pendingUserDefaultsToPersist);
      this._pendingUserDefaultsToPersist = null;
    }
  }

  // ========================================
  // Setup Methods
  // ========================================

  private setupRefreshDebounce(): void {
    this.refreshSubject.pipe(
      debounceTime(this._refreshDebounce),
      takeUntil(this.destroy$)
    ).subscribe(() => {
      this.loadData(true);
    });
  }

  private setupStatePersistDebounce(): void {
    this.statePersistSubject.pipe(
      debounceTime(this._statePersistDebounce),
      takeUntil(this.destroy$)
    ).subscribe((state) => {
      this.persistGridStateToView(state);
    });
  }

  private setupUserDefaultsPersistDebounce(): void {
    this.userDefaultsPersistSubject.pipe(
      debounceTime(this._statePersistDebounce),
      takeUntil(this.destroy$)
    ).subscribe((state) => {
      this.persistUserDefaultGridState(state);
    });
  }

  /**
   * Subscribes to `MJGlobal` `BaseEntity.BaseEventCode` (`save`, `delete`, `remote-invalidate`)
   * events so visible rows in the grid are patched in-place on update without resetting scroll/sort,
   * and new/deleted records surface a non-disruptive floating refresh pill.
   */
  private subscribeToLiveEntityEvents(): void {
    MJGlobal.Instance.GetEventListener(false)
      .pipe(takeUntil(this.destroy$))
      .subscribe((event: MJEvent) => {
        this.handleLiveEntityEvent(event);
      });
  }

  private handleLiveEntityEvent(event: MJEvent): void {
    if (!this._entityInfo || event.eventCode !== BaseEntity.BaseEventCode) {
      return;
    }
    const baEvent = event.args as BaseEntityEvent | undefined;
    if (!baEvent) {
      return;
    }

    let entityName: string | undefined;
    let candidateKey = '';
    let action: 'save' | 'delete' = 'save';
    let localRecordData: Record<string, unknown> | null = null;

    if ((baEvent.type === 'save' || baEvent.type === 'delete') && baEvent.baseEntity) {
      entityName = baEvent.baseEntity.EntityInfo?.Name;
      action = baEvent.type;
      if (entityName && entityName.trim().toLowerCase() === this._entityInfo.Name.trim().toLowerCase()) {
        const rawData = baEvent.baseEntity.GetAll();
        localRecordData = rawData;
        candidateKey = BuildPkString(rawData, this._entityInfo);
      }
    } else if (baEvent.type === 'remote-invalidate' && baEvent.payload && typeof baEvent.payload === 'object') {
      const payload = baEvent.payload as { entityName?: string; key?: string; action?: 'save' | 'delete' };
      entityName = payload.entityName;
      candidateKey = payload.key ?? '';
      action = payload.action ?? 'save';
    } else {
      return;
    }

    if (!entityName || entityName.trim().toLowerCase() !== this._entityInfo.Name.trim().toLowerCase()) {
      return;
    }

    const matchedKey = candidateKey ? this.findMatchingRowKey(candidateKey) : null;
    if (action === 'save' && matchedKey !== null) {
      if (localRecordData) {
        this.patchRowInPlace(matchedKey, localRecordData);
      } else {
        void this.fetchAndPatchSingleRow(matchedKey);
      }
    } else {
      // Record created (not currently in visible rows) or deleted: surface non-disruptive pill
      this.LivePendingChangesCount++;
      this.cdr.detectChanges();
    }
  }

  private findMatchingRowKey(candidateKey: string): string | null {
    if (this._rowDataMap.has(candidateKey)) {
      return candidateKey;
    }
    const lower = candidateKey.toLowerCase();
    for (const existingKey of this._rowDataMap.keys()) {
      if (existingKey.toLowerCase() === lower) {
        return existingKey;
      }
    }
    return null;
  }

  private async fetchAndPatchSingleRow(matchedKey: string): Promise<void> {
    if (!this._entityInfo) {
      return;
    }
    try {
      const ck = new CompositeKey();
      ck.LoadFromConcatenatedString(matchedKey);
      if (!ck.HasValue) {
        return;
      }
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<Record<string, unknown>>({
        EntityName: this._entityInfo.Name,
        ExtraFilter: ck.ToWhereClause(),
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
        Fields: ComputeFieldsList(this._entityInfo, this._gridState, this.hostColumnFieldNames()),
      });
      if (result.Success && result.Results.length > 0) {
        this.patchRowInPlace(matchedKey, result.Results[0]);
      }
    } catch {
      // Non-fatal: row remains at previous snapshot until next full refresh
    }
  }

  private patchRowInPlace(matchedKey: string, updatedRecordData: Record<string, unknown>): void {
    const existingRowData = this._rowDataMap.get(matchedKey);
    if (!existingRowData || !this._entityInfo) {
      return;
    }

    const mergedEntity: Record<string, unknown> = {
      ...existingRowData.entity,
      ...updatedRecordData,
    };
    existingRowData.entity = mergedEntity;

    const agRow: Record<string, unknown> = {
      __pk: matchedKey,
    };
    for (const field of this._entityInfo.Fields) {
      agRow[field.Name] = mergedEntity[field.Name];
    }

    const rowIdx = this.RowData.findIndex((r) => r['__pk'] === matchedKey);
    if (rowIdx >= 0) {
      this.RowData[rowIdx] = agRow;
    }

    if (this.gridApi && !this.gridApi.isDestroyed()) {
      this.gridApi.applyTransaction({ update: [agRow] });
    }

    void this.resolvePolymorphicNamesForCurrentRows([agRow]);

    this.LastPatchedRowKey = matchedKey;
    if (this._patchedRowClearTimer) {
      clearTimeout(this._patchedRowClearTimer);
    }
    this._patchedRowClearTimer = setTimeout(() => {
      this.LastPatchedRowKey = null;
      this._patchedRowClearTimer = null;
      this.cdr.detectChanges();
    }, 2500);

    this.cdr.detectChanges();
  }

  /**
   * Triggered when the user clicks the floating live-updates pill to reload the grid.
   */
  public OnApplyLiveGridRefresh(): void {
    this.LivePendingChangesCount = 0;
    void this.Refresh();
  }

  /**
   * Dismisses the floating live-updates pill without reloading the grid.
   */
  public OnDismissLiveGridPill(event: MouseEvent): void {
    event.stopPropagation();
    this.LivePendingChangesCount = 0;
    this.cdr.detectChanges();
  }

  /**
   * Restores host-bound `[GridState]` and `[AggregatesConfig]` after `onParamsChanged()` resolves
   * `this._entityInfo`, ensuring same-entity filter/param churn preserves custom columns and
   * aggregates while cross-entity switches do not leak Entity A's state onto Entity B.
   */
  private restoreHostGridAndAggregateInputs(previousEntityName: string | null): void {
    const entityChanged = Boolean(
      previousEntityName && this._entityInfo && previousEntityName !== this._entityInfo.Name
    );
    if (this._gridStateFromHost && this._hostGridState) {
      const settings = this._hostGridState.columnSettings;
      const matchesEntityColumns = Boolean(
        this._entityInfo &&
        settings?.length &&
        settings.some(col =>
          this._entityInfo!.Fields.some(f => f.Name.toLowerCase() === col.Name.toLowerCase())
        )
      );
      if (!entityChanged || matchesEntityColumns) {
        this._gridState = this._hostGridState;
        this._gridStateFromUserDefault = false;
      }
    }
    if (this._aggregatesConfigFromHost && this._hostAggregatesConfig && !entityChanged) {
      this._aggregatesConfig = this._hostAggregatesConfig;
    }
  }

  /**
   * Called when Params input changes. Handles loading view entity metadata
   * and triggering data load if allowed.
   */
  private async onParamsChanged(): Promise<void> {
    const paramsVersion = ++this._paramsVersion;
    this._loadSequence++;

    if (!this._params) {
      // Params cleared - reset view entity
      this._viewEntity = null;
      return;
    }

    const previousEntityName = this._entityInfo?.Name ?? null;

    // Suppress persistence during view transition to prevent old view's state
    // from being saved to the new view's storage
    this._suppressPersist = true;

    // Reset dirty flag - no changes have been made to the new view yet
    this._isGridStateDirty = false;

    // Reset internal grid state when params change - this ensures we don't
    // carry over column/sort settings from a previous view when switching views
    this._gridState = null;
    this._gridStateFromUserDefault = false;
    this._sortState = [];

    // Reset aggregates when switching views - don't carry over from previous view
    this._aggregatesConfig = null;
    this._aggregateResults = [];
    this._aggregateValues.clear();

    // NOTE: Do NOT reset _allowLoad here. When a parent (e.g., entity-viewer) explicitly
    // sets [AllowLoad]="false" to manage data loading itself, resetting it to true here
    // causes a duplicate RunView because the Params setter fires before the AllowLoad
    // binding in Angular's template binding order.

    try {
      // If using a stored view, load the view entity first
      if (this._params.ViewEntity) {
        // ViewEntity was provided directly
        this._viewEntity = this._params.ViewEntity as MJUserViewEntityExtended;
        this._entityInfo = this.getEntityInfoFromViewEntity(this._viewEntity);
        this.restoreHostGridAndAggregateInputs(previousEntityName);
        this.applyViewEntitySettings();
      } else if (this._params.ViewID) {
        // Load view entity by ID from engine
        const cachedView = this.getViewFromEngine(this._params.ViewID);
        if (cachedView) {
          this._viewEntity = cachedView;
        } else {
          // View not in cache - use ViewInfo (which also uses engine)
          const loadedView = await ViewInfo.GetViewEntity(this._params.ViewID);
          if (paramsVersion !== this._paramsVersion) {
            return;
          }
          this._viewEntity = loadedView;
        }
        this._entityInfo = this.getEntityInfoFromViewEntity(this._viewEntity);
        this.restoreHostGridAndAggregateInputs(previousEntityName);
        this.applyViewEntitySettings();
      } else if (this._params.ViewName) {
        // Load view entity by name from engine
        const cachedView = this.getViewFromEngineByName(this._params.ViewName);
        if (cachedView) {
          this._viewEntity = cachedView;
        } else {
          // View not in cache - use ViewInfo (which also uses engine)
          const loadedView = await ViewInfo.GetViewEntityByName(this._params.ViewName);
          if (paramsVersion !== this._paramsVersion) {
            return;
          }
          this._viewEntity = loadedView;
        }
        this._entityInfo = this.getEntityInfoFromViewEntity(this._viewEntity);
        this.restoreHostGridAndAggregateInputs(previousEntityName);
        this.applyViewEntitySettings();
      } else if (this._params.EntityName) {
        // Dynamic view - just get entity metadata
        this._viewEntity = null;
        const md = this.ProviderToUse;
        this._entityInfo = md.Entities.find(e => e.Name === this._params!.EntityName) || null;
        this.restoreHostGridAndAggregateInputs(previousEntityName);

        // Reset columns to force regeneration from metadata when switching to dynamic view.
        // This ensures we don't carry over column config from a previous saved view.
        //
        // ...but ONLY when those columns were themselves derived from a view or from metadata. A
        // list the HOST passed via `[Columns]` must survive: `Params` is re-assigned on every filter
        // change, so wiping unconditionally meant a page's declared columns were destroyed the first
        // time the user touched a filter — the grid silently reverted to metadata-generated columns
        // (entity display names, estimated widths, `width: 'auto'` lost). It presents as "my column
        // config works on load and then randomly stops", which is near-impossible to trace back here.
        if (!this._columnsFromHost) {
          this._columns = [];
        }

        // For dynamic views, try to load user's saved defaults (only when host did not supply GridState)
        if (this._entityInfo && this._autoPersistState && !this._gridState) {
          this.loadUserDefaultGridState(this._entityInfo.Name);
        }
      }

      // The entity is only known now, and `[Columns]` is commonly bound BEFORE `[Params]` — so this
      // is the first point at which a host's field names can be checked against real metadata.
      // Idempotent, so the repeat on every params change costs nothing.
      if (this.canonicalizeHostColumns()) {
        this.initializeColumnStates();
      }

      // Generate columns if not already set
      if (this._columns.length === 0 && this._entityInfo) {
        this.generateColumnsFromMetadata();
      }

      // Rebuild AG Grid column definitions to reflect the new view's settings
      this.buildAgColumnDefs();

      // Synchronize _sortState from [GridState] or [Params.OrderBy] now that _entityInfo is known
      this.syncSortStateFromInputs();
      if (this.gridApi && !this.gridApi.isDestroyed()) {
        this.applySortStateToGrid();
      }

      // If the parent already supplied external [Data] BEFORE [Params] resolved the entity,
      // the earlier processData() ran with a null _entityInfo and produced rows with no field
      // values (empty cells). This happens when the grid is dynamic-mounted by the view-type
      // plug-in host, where Angular applies the batched inputs in template order ([Data] before
      // [Params]). Now that _entityInfo + columns exist, re-map the rows so values render.
      if (this._useExternalData && this._entityInfo) {
        this.processData();
      }

      // Load data if auto-refresh is enabled and parent hasn't disabled loading.
      // Defer the AllowLoad check to a microtask: Angular applies @Input setters synchronously
      // in template order, and [Params] is commonly bound before [AllowLoad] (see the wrapper in
      // explorer-entity-data-grid). Reading _allowLoad synchronously here would see its default
      // (true) before a later [AllowLoad]="false" binding lands, causing collapsed/deferred panels
      // to fire a RunView anyway. Yielding lets all sibling input setters apply first so the check
      // reflects the final AllowLoad value.
      if (this._autoRefreshOnParamsChange) {
        await Promise.resolve();
        if (paramsVersion !== this._paramsVersion) {
          return;
        }
        if (this._allowLoad) {
          await this.loadData(false);
        } else if (this.effectiveAggregatesConfig?.expressions?.length) {
          // Host manages row loading (`[AllowLoad]="false"`, e.g. GridViewRendererComponent inside
          // EntityViewerComponent); re-evaluate aggregates against the updated Params so cards and
          // footer summaries stay synchronized with filter changes instead of vanishing.
          void this.RefreshAggregates();
        }
      }
    } catch (error) {
      if (paramsVersion !== this._paramsVersion) {
        return;
      }
      this.errorMessage = error instanceof Error ? error.message : 'Failed to load view';
      this.cdr.detectChanges();
    } finally {
      if (paramsVersion === this._paramsVersion) {
        // Re-enable persistence now that the new view is fully loaded
        this._suppressPersist = false;
        // Entity is resolved by now — self-load its actions if auto-load is enabled.
        void this.maybeAutoLoadEntityActions();
        void this.resolveCommunicationSupport();
        void this.resolveExcelAddinAvailability();
      }
    }
  }

  /**
   * Gets a view from the UserViewEngine cache by ID.
   * Returns undefined if not found or engine not initialized.
   */
  private getViewFromEngine(viewId: string): MJUserViewEntityExtended | undefined {
    try {
      return UserViewEngine.Instance.GetViewById(viewId);
    } catch {
      // Engine may not be initialized yet
      return undefined;
    }
  }

  /**
   * Gets a view from the UserViewEngine cache by name.
   * Returns undefined if not found or engine not initialized.
   */
  private getViewFromEngineByName(viewName: string): MJUserViewEntityExtended | undefined {
    try {
      return UserViewEngine.Instance.GetViewByName(viewName);
    } catch {
      // Engine may not be initialized yet
      return undefined;
    }
  }

  /**
   * Gets EntityInfo from a ViewEntity with multiple fallback strategies.
   * Priority: 1) ViewEntityInfo property (set by Load)
   *           2) Entity name lookup (virtual field)
   *           3) EntityID lookup
   * Returns null if entity cannot be determined.
   */
  private getEntityInfoFromViewEntity(viewEntity: MJUserViewEntityExtended | null): EntityInfo | null {
    if (!viewEntity) return null;

    // First try: ViewEntityInfo is the preferred source (set by MJUserViewEntityExtended.Load)
    if (viewEntity.ViewEntityInfo) {
      return viewEntity.ViewEntityInfo;
    }

    const md = this.ProviderToUse;

    // Second try: Look up by Entity name (virtual field that returns entity name)
    if (viewEntity.Entity) {
      const entityByName = md.Entities.find(e => e.Name === viewEntity.Entity);
      if (entityByName) {
        return entityByName;
      }
    }

    // Third try: Look up by EntityID
    if (viewEntity.EntityID) {
      const entityById = md.Entities.find(e => UUIDsEqual(e.ID, viewEntity.EntityID));
      if (entityById) {
        return entityById;
      }
    }

    console.warn(`[EntityDataGrid] Could not determine entity for view "${viewEntity.Name}" (ID: ${viewEntity.ID})`);
    return null;
  }

  /**
   * Loads user's saved grid state defaults for a dynamic view.
   * Uses UserInfoEngine to retrieve settings stored with key format: "default-view-setting/{entityName}"
   */
  private loadUserDefaultGridState(entityName: string): void {
    try {
      const settingKey = `default-view-setting/${entityName}`;
      const savedState = UserInfoEngine.Instance.GetSetting(settingKey);

      if (savedState) {
        const gridState = JSON.parse(savedState) as ViewGridState;

        // Only apply if not already set via props (props take precedence).
        //
        // `Columns` is one of those props. It used to be missed here, and the effect was severe but
        // silent: this default is saved per USER per ENTITY from the generic entity browser, so the
        // moment anyone tweaked columns while browsing an entity there, EVERY bespoke page grid over
        // that same entity silently adopted those columns — overriding the page author's explicit
        // `[Columns]` titles, widths and order, for that user only. Symptoms look like anything but
        // the cause: a page's declared column titles never appear, widths edited in code have no
        // effect, and it reproduces for one user and not another.
        //
        // A page that hands the grid an explicit column list has stated exactly what it wants; a
        // user's entity-browser preference is not an instruction about that page. An explicitly
        // passed `[GridState]` still wins, as it always did — that is a deliberate act by the host.
        if (!this._gridState && !this._columnsFromHost && gridState.columnSettings?.length) {
          // Validate column settings against the current entity's fields to prevent
          // stale columns from a previously viewed entity leaking into the query.
          // This can happen when user defaults were saved for a different view of
          // the same entity with different columns, or when settings are mismatched.
          const validColumns = this.filterToExistingFields(gridState.columnSettings, col => col.Name);

          if (validColumns.length > 0) {
            this._gridState = {
              columnSettings: validColumns,
              sortSettings: gridState.sortSettings || [],
              aggregates: gridState.aggregates
            };
            this._gridStateFromUserDefault = true;
          }
        }

        // Apply sort state if not already set — validate sort fields exist on current entity
        if (this._sortState.length === 0 && gridState.sortSettings?.length) {
          const validSorts = this.filterToSortableFields(gridState.sortSettings, s => s.field);
          this._sortState = validSorts.map((s, index) => ({
            field: s.field,
            direction: s.dir,
            index
          }));
        }

        // Apply aggregates from user defaults if present and not already set
        if (gridState.aggregates && !this._aggregatesConfig) {
          this._aggregatesConfig = gridState.aggregates;
        }
      }
    } catch (error) {
      console.error('[entity-data-grid] Failed to load user default grid state:', error);
    }
  }

  /**
   * Persists the current grid state as user defaults for a dynamic view.
   * Uses UserInfoEngine to store settings with key format: "default-view-setting/{entityName}"
   */
  private async persistUserDefaultGridState(state: ViewGridState): Promise<void> {
    if (!this._entityInfo) {
      this._pendingUserDefaultsToPersist = null;
      return;
    }

    try {
      const settingKey = `default-view-setting/${this._entityInfo.Name}`;
      const gridStateJson: ViewGridState = {
        columnSettings: state.columnSettings,
        sortSettings: state.sortSettings,
        aggregates: state.aggregates
      };

      await UserInfoEngine.Instance.SetSetting(settingKey, JSON.stringify(gridStateJson));
      // Clear pending state and reset dirty flag after successful save
      this._pendingUserDefaultsToPersist = null;
      this._isGridStateDirty = false;
    } catch (error) {
      console.error('[entity-data-grid] Failed to persist user default grid state:', error);
    }
  }

  /**
   * Applies settings from a loaded ViewEntity (column configuration, sort state, etc.)
   *
   * Precedence rules (highest to lowest):
   * 1. Props passed directly (gridState, orderBy, etc.) - always take precedence
   * 2. Settings from ViewEntity.GridState (persisted column/sort configuration)
   * 3. Settings from ViewEntity.SortInfo (legacy sort configuration)
   * 4. Auto-generated defaults from entity metadata
   */
  private applyViewEntitySettings(): void {
    if (!this._viewEntity) return;

    // Only apply grid state from view entity if not already set via props
    // (gridState input takes precedence)
    if (!this._gridState && this._viewEntity.GridState) {
      const gridState = this._viewEntity.GridStateObject;
      if (gridState) {
        if (gridState.columnSettings?.length) {
          this._gridState = {
            columnSettings: gridState.columnSettings,
            sortSettings: gridState.sortSettings || [],
            aggregates: gridState.aggregates
          };
        }
        // Apply aggregates from view's GridState if present
        if (gridState.aggregates && !this._aggregatesConfig) {
          this._aggregatesConfig = gridState.aggregates;
        }
      }
    }

    // Only apply sort state if:
    // 1. No explicit OrderBy in Params
    // 2. No sort already set via gridState (either prop or from view)
    const hasExplicitOrderBy = this.resolveOrderByParam(this._params?.OrderBy).trim().length > 0;
    const hasSortFromGridState = this._gridState?.sortSettings && this._gridState.sortSettings.length > 0;

    if (!hasExplicitOrderBy && !hasSortFromGridState && this._sortState.length === 0) {
      const sortInfo = this._viewEntity.ViewSortInfo;
      if (sortInfo?.length) {
        // Validate sort fields exist on the current entity to prevent stale
        // sort fields from a previously viewed entity leaking into ORDER BY
        const validSorts = this.filterToSortableFields(sortInfo, s => s.field);
        this._sortState = validSorts.map((s, index) => ({
          field: s.field,
          direction: (typeof s.direction === 'string' ? s.direction.toLowerCase() : s.direction === 2 ? 'desc' : 'asc') === 'desc' ? 'desc' : 'asc',
          index
        }));
      }
    } else if (!hasExplicitOrderBy && hasSortFromGridState) {
      // Apply GridState sort settings to _sortState so the initial data load
      // includes the correct ORDER BY clause. Without this, _sortState remains
      // empty and buildOrderByClause() returns '' — causing the SQL to omit
      // ORDER BY on the first page load.
      // Validate sort fields exist on the current entity
      const validSorts = this.filterToSortableFields(this._gridState!.sortSettings!, s => s.field);
      this._sortState = validSorts.map((sortSetting, index) => ({
        field: sortSetting.field,
        direction: sortSetting.dir,
        index: index
      }));
    }
  }

  private onGridStateChanged(): void {
    if (this._gridState && this._entityInfo) {
      // Suppress sort events for the entire operation. AG Grid fires sortChanged
      // asynchronously when columnDefs are rebuilt (clears sort model) and when
      // applyColumnState re-applies sort. Without this, those async events leak
      // through to the parent (entity-viewer) and trigger redundant unsorted reloads.
      // setTimeout clears the flag after AG Grid's async events have been processed.
      this.suppressSortEvents = true;

      this.buildAgColumnDefs();

      // Update AG Grid with new column definitions to apply header styles
      if (this.gridApi && !this.gridApi.isDestroyed()) {
        this.gridApi.setGridOption('columnDefs', this.AgColumnDefs);
        // Refresh header to apply new header styles
        this.gridApi.refreshHeader();
        // Explicitly synchronize column pinning (including `pinned: null` for unpinned columns)
        this.applyPinningToGrid();
      }

      // Synchronize _sortState regardless of whether gridApi is ready yet (on browser refresh,
      // [GridState] arrives before OnGridReady, so _sortState must be populated before OnGridReady runs).
      this.syncSortStateFromInputs();

      // Apply sort if gridApi is already initialized (both non-empty and cleared states)
      if (this.gridApi && !this.gridApi.isDestroyed()) {
        this.applySortStateToGrid();
      }

      // Apply aggregates from GridState if present and fetch their values. Skipped for a state
      // that is not this entity's — adopting them here would COPY the foreign config into
      // `_aggregatesConfig`, which outranks every later check.
      if (this._gridState.aggregates && this.gridStateDescribesCurrentEntity()) {
        this._aggregatesConfig = this._gridState.aggregates;
        // Fetch aggregate values when gridState aggregates change
        this.RefreshAggregates();
      } else if (this._gridState.aggregates) {
        // The refusal is otherwise silent — the cards simply do not appear — so say so, once per
        // grid-state change, to make a "my aggregates vanished" report traceable. Deliberately
        // here and NOT in `gridStateDescribesCurrentEntity()`, which runs on every aggregates read
        // and would flood the console (suggested by @rkihm-BC reviewing #4656).
        const refusedCount = this._gridState.aggregates.expressions?.length ?? 0;
        LogStatus(
          `[entity-data-grid] Ignored ${refusedCount} aggregate(s) from a grid state that names none of ` +
          `"${this._entityInfo.Name}"'s fields; it describes a different entity.`
        );
      }

      // Clear suppression after AG Grid's async events have been processed.
      // setTimeout(0) fires after microtasks and rAF, catching all async sort events.
      setTimeout(() => { this.suppressSortEvents = false; }, 0);
    }
  }

  /**
   * Fetch aggregate values without reloading data.
   * Used when gridState changes and includes new aggregate config.
   * This runs a RunView with MaxRows=0 to get only aggregate results.
   */
  public async RefreshAggregates(): Promise<void> {
    const effectiveAggConfig = this.effectiveAggregatesConfig;
    if (!effectiveAggConfig?.expressions?.length) {
      this._aggregateResults = [];
      this._aggregateValues.clear();
      this._aggregatesLoading = false;
      this.cdr.detectChanges();
      return;
    }

    // Need entity info to run the query
    if (!this._entityInfo) {
      return;
    }

    this._aggregatesLoading = true;
    this.cdr.detectChanges();

    try {
      // Build aggregate expressions
      const aggregateExpressions: AggregateExpression[] = effectiveAggConfig.expressions
        .filter(agg => agg.enabled !== false && agg.expression)
        .map(agg => ({
          expression: agg.expression,
          alias: agg.id || agg.label || agg.expression
        }));

      if (aggregateExpressions.length === 0) {
        this._aggregateResults = [];
        this._aggregateValues.clear();
        this._aggregatesLoading = false;
        this.cdr.detectChanges();
        return;
      }

      const rv = RunView.FromMetadataProvider(this.ProviderToUse);

      // Build the ExtraFilter / RunView target from params or view entity; do not fall back to
      // stale WhereClause when params carry a dynamic Filter override, drop ViewID, or when the
      // view uses runtime-compiled structured filters (which store a fail-closed `1 = 0` placeholder).
      const hasDraftFilter = Boolean(this._params?.Filter);
      const hasDynamicParams = this._params != null && !this._params.ViewID;
      const useViewEntityForAggregates =
        !this._params?.ExtraFilter &&
        !hasDraftFilter &&
        !hasDynamicParams &&
        Boolean(this._viewEntity) &&
        this.viewRequiresRuntimeFilterCompilation(this._viewEntity);
      let extraFilter: string | undefined;
      if (this._params?.ExtraFilter) {
        extraFilter = typeof this._params.ExtraFilter === 'string' ? this._params.ExtraFilter : this._params.ExtraFilter.default;
      } else if (!hasDraftFilter && !hasDynamicParams && !useViewEntityForAggregates && this._viewEntity?.WhereClause) {
        extraFilter = this._viewEntity.WhereClause;
      }
      // Totals cover the same rows the grid shows.
      extraFilter = ComposeExtraFilter(extraFilter, this.userFilterWhereClause);

      const alternateBaseView =
        this._alternateBaseView ||
        this._params?.AlternateBaseView ||
        this._viewEntity?.AlternateBaseView ||
        undefined;

      const replaceViewWhereClause = Boolean(
        this._params &&
        !this._params.ViewID &&
        !useViewEntityForAggregates &&
        (hasDraftFilter || hasDynamicParams)
      );
      const aggregateParams = ViewerQueryPlanner.BuildAggregateParams({
        EntityInfo: this._entityInfo,
        ViewEntity: (this._params?.ViewEntity as MJUserViewEntityExtended | undefined) ?? this._viewEntity,
        Properties: this._params?.Properties,
        AlternateBaseView: alternateBaseView,
        Filter: this._params?.Filter,
        ExtraFilter: extraFilter,
        ReplaceViewWhereClause: replaceViewWhereClause,
        UserSearchString: this._params?.UserSearchString ?? (this._filterText || undefined),
        HasDraftChanges: hasDraftFilter || hasDynamicParams,
        Aggregates: aggregateExpressions,
      });
      if (useViewEntityForAggregates && this._viewEntity && !aggregateParams.ViewID) {
        if (this._viewEntity.ID) {
          aggregateParams.ViewID = this._viewEntity.ID;
        }
        aggregateParams.ViewEntity = this._viewEntity;
        delete aggregateParams.ExtraFilter;
      } else if (this._params?.ViewID && !aggregateParams.ViewID) {
        aggregateParams.ViewID = this._params.ViewID;
      }

      const result = await rv.RunView(aggregateParams);

      if (result.Success) {
        this.ngZone.run(() => {
          this.processAggregateResults(result.AggregateResults, result.AggregateExecutionTime);
        });
      } else {
        this.ngZone.run(() => {
          this._aggregatesLoading = false;
          this.cdr.detectChanges();
        });
      }
    } catch (error) {
      console.error('[EntityDataGrid] Error fetching aggregates:', error);
      this.ngZone.run(() => {
        this._aggregatesLoading = false;
        this.cdr.detectChanges();
      });
    }
  }

  /** @deprecated Use {@link RefreshAggregates}. */
  public async refreshAggregates(): Promise<void> {
    return this.RefreshAggregates();
  }

  private viewRequiresRuntimeFilterCompilation(view: MJUserViewEntityExtended | null | undefined): boolean {
    return UserViewRequiresRuntimeFilterCompilation(view);
  }

  private onFilterTextChanged(): void {
    // Rebuild column defs to update cell renderers with new filter text
    this.buildAgColumnDefs();

    // Update AG Grid with new column definitions and refresh cells
    if (this.gridApi) {
      // Update the column definitions in AG Grid
      this.gridApi.setGridOption('columnDefs', this.AgColumnDefs);
      // Force refresh all cells to apply new highlighting
      this.gridApi.refreshCells({ force: true });
      // Apply AG Grid quick filter to actually filter rows client-side
      this.gridApi.setGridOption('quickFilterText', this._filterText || undefined);
    }
  }

  private generateColumnsFromMetadata(): void {
    if (!this._entityInfo) return;

    this._columns = this._entityInfo.Fields
      .filter(f => this.shouldShowField(f))
      .map(field => ({
        field: field.Name,
        title: field.DisplayName || field.Name,
        type: this.mapFieldTypeToGridType(field.Type),
        sortable: true,
        filterable: true,
        visible: true,
        width: this.estimateColumnWidth(field)
      }));

    this.initializeColumnStates();
    this.buildAgColumnDefs();
  }

  /**
   * Determines if a field should be shown by default when no saved view exists.
   * This logic is aligned with MJUserViewEntity.SetDefaultsFromEntity() to ensure
   * consistent column visibility between initial load and saved views.
   */
  /**
   * NOTE: field security is deliberately NOT applied here. This decides the column MODEL, and
   * the user's saved column preference is captured from what ends up rendered — so filtering a
   * denied field out at this level writes a temporary restriction into a durable preference,
   * and the column never returns when access is restored. The denial is applied where columns
   * are RENDERED ({@link buildAgColumnDefs}), and {@link buildCurrentGridState} carries the
   * hidden entries forward so the saved preference stays complete.
   */
  private shouldShowField(field: EntityFieldInfo): boolean {
    return ColumnLayoutCore.ShouldShowField(field);
  }

  /**
   * Field names field-level security denies the current user READ on, lowercased, together with any
   * declared column hidden from them — empty when there is no entity or no resolved
   * user, when neither field security nor a declared column applies to the entity, or when
   * nothing is denied, so callers can treat it as "nothing to filter".
   *
   * Deliberately the BULK primitive: `EntityInfo.GetEffectiveDeniedReadFields` documents that the
   * per-field form costs `fields x rows` aggregations when called inside a loop, and every
   * caller here is a loop over fields or saved settings.
   */
  private deniedReadFieldsFor(entity: EntityInfo | null | undefined): Set<string> {
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity || !user) {
      return new Set<string>();
    }
    return entity.GetEffectiveDeniedReadFields(user);
  }

  /**
   * Drops saved settings naming a field that no longer EXISTS on the current entity — stale
   * state from another view, or a column the schema lost.
   *
   * Deliberately does NOT drop denied fields. A denial is temporary and reversible, so removing
   * the column here would launder a restriction into the user's saved column PREFERENCE and the
   * column would not return when access was restored. Field security is applied where the
   * columns are RENDERED ({@link buildAgColumnDefs}), which hides the column while leaving the
   * preference that mentions it intact.
   */
  private filterToExistingFields<T>(items: T[], nameOf: (item: T) => string): T[] {
    return ColumnLayoutCore.FilterToExistingFields(items, this._entityInfo, nameOf);
  }

  private filterToSortableFields<T>(items: T[], nameOf: (item: T) => string): T[] {
    return ColumnLayoutCore.FilterToSortableFields(
      items,
      this._entityInfo,
      this.ProviderToUse?.CurrentUser,
      nameOf
    );
  }

  private estimateColumnWidth(field: EntityFieldInfo): number {
    return ColumnLayoutCore.EstimateColumnWidth(field);
  }

  /**
   * Calculate minimum width needed to display header text without truncation.
   */
  private calculateHeaderWidth(text: string): number {
    // Average char width ~7.5px for typical grid font
    const charWidth = 7.5;
    // Padding for sort icon and cell padding
    const sortIconPadding = 24;
    const cellPadding = 16;
    return Math.ceil(text.length * charWidth + sortIconPadding + cellPadding);
  }

  /**
   * Calculate estimated data width based on field type and patterns.
   */
  private calculateDataWidth(field: EntityFieldInfo): number {
    const fieldNameLower = field.Name.toLowerCase();
    const tsType = field.TSType;

    // Fixed-width types
    if (tsType === 'boolean') return 90;
    if (tsType === 'Date') return 130;

    // Numeric fields - compact
    if (tsType === 'number') {
      if (fieldNameLower.includes('year') || fieldNameLower.includes('age')) return 80;
      if (fieldNameLower.includes('amount') || fieldNameLower.includes('price') ||
          fieldNameLower.includes('cost') || fieldNameLower.includes('total')) return 130;
      return 100;
    }

    // ID fields (typically UUIDs shown truncated or as links)
    if (fieldNameLower.endsWith('id') && field.Length <= 50) return 100;

    // Email - needs more space
    if (fieldNameLower.includes('email')) return 220;

    // Phone numbers
    if (fieldNameLower.includes('phone') || fieldNameLower.includes('mobile') || fieldNameLower.includes('fax')) return 140;

    // Description fields - give them adequate room (increased from 150)
    if (fieldNameLower.includes('description')) return 250;

    // Name fields - medium width
    if (fieldNameLower.includes('name') || fieldNameLower.includes('title')) {
      if (fieldNameLower === 'firstname' || fieldNameLower === 'lastname' ||
          fieldNameLower === 'first name' || fieldNameLower === 'last name') return 130;
      return 180;
    }

    // Location fields
    if (fieldNameLower.includes('city')) return 130;
    if (fieldNameLower.includes('state') || fieldNameLower.includes('country')) return 110;
    if (fieldNameLower.includes('zip') || fieldNameLower.includes('postal')) return 100;
    if (fieldNameLower.includes('address')) return 220;

    // Date-like strings
    if (fieldNameLower.includes('date') || fieldNameLower.includes('time')) return 130;

    // Status/Type/Category fields
    if (fieldNameLower.includes('status') || fieldNameLower.includes('type') ||
        fieldNameLower.includes('category') || fieldNameLower.includes('mode')) return 130;

    // Code/abbreviation fields
    if (fieldNameLower.includes('code') || fieldNameLower.includes('abbr')) return 110;

    // Long text fields - give them more room (nvarchar(max) has Length < 0)
    if (field.Length < 0) return 250;  // nvarchar(max)
    if (field.Length > 500) return 220;
    if (field.Length > 200) return 200;

    // Default: estimate based on field length with reasonable bounds
    const estimatedChars = Math.min(field.Length || 50, 40);
    return Math.max(estimatedChars * 6 + 24, 100);
  }

  private mapFieldTypeToGridType(fieldType: string): 'string' | 'number' | 'boolean' | 'date' | 'datetime' {
    switch (fieldType.toLowerCase()) {
      case 'int':
      case 'bigint':
      case 'smallint':
      case 'tinyint':
      case 'decimal':
      case 'numeric':
      case 'float':
      case 'real':
      case 'money':
      case 'smallmoney':
        return 'number';
      case 'bit':
        return 'boolean';
      case 'date':
        return 'date';
      case 'datetime':
      case 'datetime2':
      case 'smalldatetime':
      case 'datetimeoffset':
        return 'datetime';
      default:
        return 'string';
    }
  }

  private initializeColumnStates(): void {
    this._columnStates = this._columns.map((config, index) => ({
      config,
      computedWidth: typeof config.width === 'number' ? config.width : 150,
      sortDirection: config.sortDirection || 'none',
      sortIndex: config.sortIndex || 0,
      filterValue: undefined,
      visible: config.visible !== false,
      order: index
    }));
  }

  // ========================================
  // AG Grid Column Building
  // ========================================

  private buildAgColumnDefs(): void {
    // A grid state whose settings name NONE of this entity's fields is not a column preference —
    // it is evidence the state belongs to a different entity. `_gridState` outlives an entity
    // change when one viewer is rebound from entity A to entity B (`EntityName` is a rebindable
    // input), every setting is then dropped for naming a field B does not have, and taking that
    // empty array as the answer rendered a grid with no header and no cells while the rows loaded
    // and the row count read correctly — no error, no warning. So treat an empty result as NO
    // usable state and fall through to the sources that describe the entity actually in hand.
    // This is the floor `generateAgColumnDefs()` already has for an entity with no DefaultInView
    // fields; the grid-state branch was the one path without one.
    //
    // Only a TOTAL miss is treated this way. One surviving setting is a real preference — a saved
    // view whose entity has since lost a field — and discarding it would throw away the user's
    // columns to guess at state that is legitimately theirs.
    const fromGridState = (this._gridState?.columnSettings?.length && this._entityInfo)
      ? this.buildAgColumnDefsFromGridState(this._gridState.columnSettings)
      : [];

    if (fromGridState.length > 0) {
      this.AgColumnDefs = fromGridState;
    } else if (this._columns.length > 0) {
      this.AgColumnDefs = this._columns.map(col => this.mapColumnConfigToColDef(col));
    } else if (this._entityInfo) {
      this.AgColumnDefs = this.generateAgColumnDefs(this._entityInfo);
    } else {
      this.AgColumnDefs = [];
    }

    // Field security, applied to EVERY branch above rather than inside each one. This is the
    // only point all three column sources meet: a saved view's `columnSettings` (the usual path
    // in the entity browser) and a host-supplied `[Columns]` array both bypass the metadata
    // filter in shouldShowField(), so gating only there leaves the denied column rendered in
    // exactly the case that matters most. Runs BEFORE the row-number and filler columns are
    // appended — those are synthetic and have no entity field to check.

    const deniedReadFields = this.deniedReadFieldsFor(this._entityInfo);
    if (deniedReadFields.size > 0) {
      this.AgColumnDefs = this.AgColumnDefs.filter(
        c => !c.field || !deniedReadFields.has(c.field.trim().toLowerCase())
      );
    }

    this.applyInlineEditToColumnDefs(this.AgColumnDefs);
    this.applyPinningToColumnDefs(this.AgColumnDefs);
    this.applyConditionalFormattingToColumnDefs(this.AgColumnDefs);

    // Add row number column if enabled
    if (this._showRowNumbers && this.AgColumnDefs.length > 0) {
      this.AgColumnDefs.unshift({
        headerName: '#',
        field: ROW_NUMBER_FIELD,
        width: 60,
        minWidth: 50,
        maxWidth: 80,
        sortable: false,
        resizable: false,
        valueGetter: (params) => params.node ? params.node.rowIndex! + 1 : ''
      });
    }

    if (this._fillWidth && this.AgColumnDefs.length > 0) {
      this.AgColumnDefs.push(this.buildFillerColumnDef());
    }
  }

  /**
   * An inert trailing column whose only job is to soak up leftover row width so the row backgrounds,
   * banding and horizontal rules reach the container's edge instead of stopping mid-card.
   *
   * Why a filler rather than stretching a real column: a real column that grows to absorb slack is
   * either a short/numeric one — whose value then sits marooned in a sea of empty cell (or, if
   * right-aligned, drifts far from its neighbours) — or a text column blown out well past the width
   * its content needs, which reads as one enormous mostly-empty column. Neither is what "the table
   * should reach the edge" means. Growing something DELIBERATELY empty moves nothing and stretches
   * nothing: every real column keeps the width it earned.
   *
   * It is styled to disappear as a column (no header text, no left rule, no sort/menu/resize/move
   * affordances) so it reads as table background, not as an empty field the user should wonder about.
   */
  /**
   * Make a column absorb leftover row width, but only up to the ceiling the page gave it.
   *
   * The weighting is the point. Both this column and the filler are flex, and AG Grid splits leftover
   * space between flex columns in proportion to their weights — so an even 1:1 split would hand this
   * column only half the slack no matter how much it needed (that was a real bug: a memo column and
   * the filler each took ~160px of a 320px remainder). A dominant weight makes the real column the
   * FIRST claimant: it grows until it hits its own `maxWidth`, and only what it cannot use overflows
   * to the filler. AG Grid enforces `maxWidth` on flex columns, which is what makes the hand-off work.
   *
   * `maxWidth` is therefore load-bearing, not decoration — it is what stops "fill the row" from
   * becoming "one enormous mostly-empty column". It matters most for a RIGHT-ALIGNED column, where an
   * over-wide column pushes its values away from the columns they are read against; cap such a column
   * near its widest value and the drift cannot happen. A `width: 'auto'` column with no `maxWidth`
   * takes all remaining width, which is only the right call for a genuinely long free-text column.
   */
  private registerAutoWidthColumn(colDef: ColDef): void {
    colDef.colId ??= colDef.field;
    colDef.flex = AUTO_WIDTH_FLEX_WEIGHT;
  }

  /**
   * Field names from a host-supplied `[Columns]`, so the query fetches what the host chose to show.
   * Empty when the columns were generated from metadata or a view — those origins are already
   * reflected in the grid state / DefaultInView that `computeFieldsList` consults.
   *
   * Includes columns declared `visible: false`. Hiding a column is a DISPLAY decision, not a
   * statement that the data isn't wanted: this grid deliberately keeps hidden columns in its column
   * model as col defs with `hide: true` rather than omitting them (see `buildAgColumnDefsFromGridState`),
   * precisely so a saved `[GridState]` that marks one visible can bring it back. A column that
   * reappears with no data behind it renders every cell empty, which reads as a data bug rather
   * than a missing SELECT. The cost of the alternative is one column in the query that the host
   * itself asked for by name.
   */
  private hostColumnFieldNames(): string[] {
    if (!this._columnsFromHost) return [];
    return this._columns.map(c => c.field);
  }

  /**
   * Put host-supplied `[Columns]` into the entity's own field spelling — see
   * {@link canonicalizeColumnFields} for why the spelling is load-bearing rather than cosmetic.
   * Returns true when something actually changed, so the caller can rebuild derived state.
   *
   * Deliberately the ONLY place this normalisation happens. Everything downstream — the colDef's
   * `field` and hence its `colId`, `_columnStates`, captured grid state, sort settings, the export
   * column list, the fetched field list — reads `_columns`, so fixing it here keeps all of them
   * speaking one vocabulary instead of each needing its own case-insensitive comparison.
   */
  private canonicalizeHostColumns(): boolean {
    if (!this._columnsFromHost || !this._entityInfo || this._columns.length === 0) {
      return false;
    }
    const next = CanonicalizeColumnFields(this._entityInfo, this._columns);
    const changed = next.some((col, i) => col !== this._columns[i]);
    if (changed) {
      this._columns = next;
    }
    return changed;
  }

  private buildFillerColumnDef(): ColDef {
    return {
      colId: FILLER_COLUMN_ID,
      headerName: '',
      flex: 1,
      // No floor: this column is the one thing that SHOULD yield when real columns need the room —
      // it shrinks to nothing and the grid falls back to horizontal scrolling, exactly as before.
      minWidth: 0,
      sortable: false,
      resizable: false,
      suppressMovable: true,
      // Never let a filler participate in anything a real column does.
      suppressHeaderMenuButton: true,
      suppressColumnsToolPanel: true,
      lockPosition: 'right',
      valueGetter: () => '',
      headerClass: 'mj-grid-filler-header',
      cellClass: 'mj-grid-filler-cell'
    };
  }

  private buildAgColumnDefsFromGridState(columnSettings: ViewGridColumnSetting[]): ColDef[] {
    if (!this._entityInfo) return [];

    const sortedColumns = [...columnSettings].sort((a, b) =>
      (a.orderIndex ?? 0) - (b.orderIndex ?? 0)
    );

    const cols: ColDef[] = [];

    for (const colConfig of sortedColumns) {
      const field = this._entityInfo.Fields.find(f =>
        f.Name.toLowerCase() === colConfig.Name.toLowerCase()
      );

      if (!field) continue;

      // A saved grid state carries pixel widths only, so restoring one would otherwise drop the
      // `width: 'auto'` fill declared by the host page — the dead-space-on-the-right bug would come
      // back the moment a user resized any column and the state was persisted. Treat 'auto' as a
      // LAYOUT decision owned by the page author, not a user preference the saved state overrides:
      // everything else (order, visibility, the other columns' widths) still comes from the state.
      const declared = this._columns.find(c => c.field.toLowerCase() === colConfig.Name.toLowerCase());
      const isAutoWidth = declared?.width === 'auto';

      const colDef: ColDef = {
        field: field.Name,
        // Use userDisplayName if set, otherwise fall back to DisplayName or field name
        headerName: colConfig.userDisplayName || colConfig.DisplayName || field.DisplayNameOrName,
        width: isAutoWidth ? undefined : (colConfig.width || this.estimateColumnWidth(field)),
        // The declared min/max travel with the 'auto' decision. Dropping them here was a real bug:
        // the saved state has no notion of either, so the column lost its ceiling and its floor and
        // sized itself off whatever space happened to be left.
        minWidth: isAutoWidth ? (declared?.minWidth ?? AUTO_WIDTH_COLUMN_MIN_PX) : undefined,
        maxWidth: isAutoWidth ? declared?.maxWidth : undefined,
        sortable: this._allowSorting,
        resizable: this._allowColumnResize,
        // Hidden columns are still added as col defs with hide:true rather than omitted
        // entirely (bug C2). A column omitted from the col defs is invisible to AG Grid's
        // quick filter, so search couldn't match values in columns the user had hidden.
        // Adding it with hide:true keeps it out of the visible layout and CSV export while
        // making its values quick-filterable. (Server-side filtered grids additionally need
        // the field flagged IncludeInUserSearchAPI for the server to return matching rows.)
        hide: colConfig.hidden === true,
        pinned: colConfig.pinned ?? null
      };

      if (isAutoWidth) {
        this.registerAutoWidthColumn(colDef);
      }

      // Add type-specific formatters with optional custom format. A saved state that carries no
      // format of its own falls back to the host's declared one, so a resize or sort (which saves
      // the state) does not turn a host-typed number column back into a name-guessed currency.
      const format = colConfig.format ?? (declared ? HostColumnFormat(declared) : undefined);
      this.applyFieldFormatter(colDef, field, format, declared?.type);
      // The host's formatter, classes and templates outlive a saved state too.
      if (declared) {
        ApplyHostColumnOptions(colDef, declared);
      }

      cols.push(colDef);
    }

    return cols;
  }

  private mapColumnConfigToColDef(col: GridColumnConfig): ColDef {
    // `width: 'auto'` means "this column absorbs the leftover row width". It is part of the public
    // GridColumnConfig contract (`width?: number | 'auto'`) but was previously mapped to `undefined`,
    // so it silently did nothing and AG Grid fell back to its default width.
    //
    // Why it matters, and why this is the RIGHT place to fix it: `autoSizeColumnsSmartly()` below
    // deliberately declines to stretch when the pane is much wider than the columns (its `maxRatio`
    // guard), so a narrow `Status` column is never blown up to 400px on a wide monitor. That guard is
    // correct — but combined with `estimateColumnWidth()`'s hard 350px cap it meant a grid with a few
    // columns on a wide screen could NEVER fill, leaving permanent dead space to the right while a
    // text column truncated. `'auto'` is the per-column escape hatch for exactly that case: fixed
    // columns keep their pixel widths (what the guard protects) and only the column the page author
    // designated grows. AG Grid's `flex` is the native mechanism, so map straight onto it.
    const isAutoWidth = col.width === 'auto';
    const colDef: ColDef = {
      field: col.field,
      headerName: col.title || col.field,
      width: typeof col.width === 'number' ? col.width : undefined,
      // An auto-width column still needs a floor, or a column whose visible rows are all empty
      // measures to nothing and the header ends up unreadable.
      minWidth: col.minWidth ?? (isAutoWidth ? AUTO_WIDTH_COLUMN_MIN_PX : undefined),
      maxWidth: col.maxWidth,
      sortable: col.sortable !== false && this._allowSorting,
      filter: false,
      resizable: col.resizable !== false && this._allowColumnResize,
      hide: col.visible === false,
      pinned: col.pinned ?? (col.frozen ? col.frozen : null)
    };

    if (isAutoWidth) {
      this.registerAutoWidthColumn(colDef);
    }

    // Apply field formatter for highlighting and type-specific formatting
    // if we have entity metadata for this field
    if (this._entityInfo) {
      const field = this._entityInfo.Fields.find(f =>
        f.Name.toLowerCase() === col.field.toLowerCase()
      );
      if (field) {
        this.applyFieldFormatter(colDef, field, HostColumnFormat(col), col.type);
      }
    }

    // Host options last, so they win over the field defaults.
    ApplyHostColumnOptions(colDef, col);

    return colDef;
  }

  private generateAgColumnDefs(entity: EntityInfo): ColDef[] {
    const cols: ColDef[] = [];
    let visibleFields = entity.Fields.filter(f => this.shouldShowField(f));

    // Fallback: if no DefaultInView fields are defined, show first 10 non-system fields
    // sorted by importance to give users a reasonable starting point
    if (visibleFields.length === 0) {
      visibleFields = this.getDefaultFieldsFallback(entity);
    }

    // Sort fields by importance for better default ordering
    visibleFields = this.sortFieldsByImportance(visibleFields);

    for (const field of visibleFields) {
      const colDef: ColDef = {
        field: field.Name,
        headerName: field.DisplayNameOrName,
        width: this.estimateColumnWidth(field),
        sortable: this._allowSorting,
        resizable: this._allowColumnResize,
        headerTooltip: this.buildHeaderTooltip(field)
      };

      this.applyFieldFormatter(colDef, field);
      cols.push(colDef);
    }

    return cols;
  }

  /**
   * When no DefaultInView fields are set, fall back to showing the first 10
   * non-system, non-PK fields to give users something reasonable to start with.
   */
  private getDefaultFieldsFallback(entity: EntityInfo): EntityFieldInfo[] {
    return ColumnLayoutCore.GetDefaultFieldsFallback(entity);
  }

  private sortFieldsByImportance(fields: EntityFieldInfo[]): EntityFieldInfo[] {
    return ColumnLayoutCore.SortFieldsByImportance(fields);
  }

  private buildHeaderTooltip(field: EntityFieldInfo): string {
    return ColumnLayoutCore.BuildHeaderTooltip(field);
  }

  /**
   * @param declaredType The type a host column declared (`GridColumnConfig.type`). When set, it
   * replaces the field-name guess for currency, so a `number` column named like `TotalEntries` is
   * not rendered as money.
   */
  private applyFieldFormatter(colDef: ColDef, field: EntityFieldInfo, customFormat?: ColumnFormat, declaredType?: GridColumnType): void {
    // Store type info for use in cell renderer
    const fieldType = field.TSType;
    const fieldNameLower = field.Name.toLowerCase();
    const extendedType = field.ExtendedType?.toLowerCase() || '';
    const vc = this.EffectiveVisualConfig;

    // Determine special field types using ExtendedType metadata first, then field name patterns as fallback
    // An explicit format type or host-declared type decides; the name guess runs only without one.
    const explicitType = customFormat?.type && customFormat.type !== 'auto' ? customFormat.type : declaredType;
    const isCurrency = explicitType
      ? explicitType === 'currency'
      : fieldNameLower.includes('amount') ||
        fieldNameLower.includes('price') ||
        fieldNameLower.includes('cost') ||
        fieldNameLower.includes('total');
    // Use ExtendedType='Email' from metadata, fallback to field name pattern
    const isEmail = extendedType === 'email' ||
                    (!extendedType && fieldNameLower.includes('email'));
    // Use ExtendedType='URL' from metadata, fallback to field name pattern
    const isUrl = extendedType === 'url' ||
                  (!extendedType && (fieldNameLower.includes('url') ||
                                     fieldNameLower.includes('website') ||
                                     fieldNameLower.includes('link')));
    // Image cells key off ExtendedType (or a User View format override). Field-name
    // heuristics (PhotoURL/LogoURL) are not used — those columns are classified as
    // ExtendedType='Image' in metadata.
    const isImage = (customFormat?.type as string | undefined) === 'image' ||
                    extendedType === 'image';
    const isColor = extendedType === 'color';
    // Use ExtendedType='Tel' from metadata, fallback to field name pattern
    const isPhone = extendedType === 'tel' ||
                    (!extendedType && (fieldNameLower.includes('phone') ||
                                       fieldNameLower.includes('mobile') ||
                                       fieldNameLower.includes('fax')));

    // Check if this is a foreign key field (has a related entity)
    // Also check if this is a virtual display field that corresponds to an FK field
    let isForeignKey = !!field.RelatedEntityID;
    let fkField: EntityFieldInfo | undefined = field;
    let relatedEntityName = isForeignKey ? field.RelatedEntity : undefined;

    // If this field doesn't have RelatedEntityID but is virtual, check for a corresponding FK field
    // Pattern: for a field named "Category", look for "CategoryID" with RelatedEntityID
    if (!isForeignKey && field.IsVirtual && this._entityInfo) {
      const potentialFkFieldName = field.Name + 'ID';
      const correspondingFkField = this._entityInfo.Fields.find(
        f => f.Name.toLowerCase() === potentialFkFieldName.toLowerCase() && f.RelatedEntityID
      );
      if (correspondingFkField) {
        isForeignKey = true;
        fkField = correspondingFkField;
        relatedEntityName = correspondingFkField.RelatedEntity;
      }
    }

    // Apply alignment - use custom format alignment if provided, otherwise default to right for numbers
    const customAlign = customFormat?.align;
    if (customAlign) {
      colDef.cellClass = `cell-align-${customAlign}`;
      colDef.headerClass = `header-align-${customAlign}`;
    } else if (vc.rightAlignNumbers && (fieldType === 'number' || isCurrency)) {
      colDef.cellClass = 'cell-align-right';
      colDef.headerClass = 'header-align-right';
    }

    if (isImage) {
      colDef.cellClass = `${colDef.cellClass || ''} mj-grid-image-cell`.trim();
      colDef.headerClass = `${colDef.headerClass || ''} mj-grid-image-header`.trim();
      colDef.width = 48;
      colDef.minWidth = 44;
      colDef.maxWidth = 56;
      colDef.resizable = false;
    }

    // Apply custom header style if provided
    if (customFormat?.headerStyle) {
      const headerStyle = this.buildCssStyle(customFormat.headerStyle);
      if (headerStyle) {
        colDef.headerClass = (colDef.headerClass || '') + ' custom-header-style';
        // AG Grid uses headerStyle for inline styles
        (colDef as ColDef & { headerStyle: Record<string, string> }).headerStyle = this.buildStyleObject(customFormat.headerStyle);
      }
    }

    // Apply User View GridState columnSettings[].format.conditionalRules via colDef.cellStyle
    if (customFormat?.conditionalRules?.length) {
      this.applyColumnConditionalRules(colDef, customFormat.conditionalRules);
    }

    // Use cellRenderer for highlighting support and enhanced formatting
    colDef.cellRenderer = (params: ICellRendererParams) => {
      if (params.value === null || params.value === undefined) {
        return '<span class="cell-empty">—</span>';
      }

      if (isImage) {
        const raw = String(params.value).trim();
        const src = CoerceImageSrc(raw);
        if (src) {
          const escaped = HighlightUtil.escapeHtml(src);
          const img = `<img src="${escaped}" alt="" class="cell-image" width="28" height="28" style="width:28px;height:28px;max-width:28px;max-height:28px;object-fit:cover;object-position:center;border-radius:50%;display:block" />`;
          const inner = src.startsWith('data:')
            ? img
            : `<a href="${escaped}" target="_blank" rel="noopener noreferrer" class="cell-image-link" onclick="event.stopPropagation()">${img}</a>`;
          return this.wrapWithStyle(
            inner,
            customFormat?.cellStyle ? this.buildCssStyle(customFormat.cellStyle) : '',
          );
        }
      }

      if (isColor) {
        const raw = String(params.value).trim();
        const hex = ParseCssHexColor(raw);
        const escaped = HighlightUtil.escapeHtml(raw);
        const swatch = hex
          ? `<span style="width:14px;height:14px;border-radius:3px;background:${HighlightUtil.escapeHtml(hex)};border:1px solid rgba(0,0,0,.2);display:inline-block;flex-shrink:0"></span>`
          : '';
        return this.wrapWithStyle(
          `<span style="display:inline-flex;align-items:center;gap:6px">${swatch}${escaped}</span>`,
          customFormat?.cellStyle ? this.buildCssStyle(customFormat.cellStyle) : '',
        );
      }

      // Handle foreign key fields - render as clickable links
      // Only apply FK rendering if no custom format is specified
      if (isForeignKey && !customFormat && fkField?.RelatedEntityID) {
        // For virtual display fields, we show the display value but link to the FK value
        // For direct FK fields, the value IS the FK value
        const isVirtualDisplay = field.IsVirtual && fkField !== field;
        const displayValue = String(params.value);

        // Get the actual FK value - for virtual fields, look it up from row data
        let fkValue: string;
        if (isVirtualDisplay && params.data) {
          // Get the FK value from the corresponding FK field in the row data
          fkValue = String(params.data[fkField.Name] ?? '');
        } else {
          fkValue = displayValue;
        }

        // Skip if we don't have a valid FK value
        if (!fkValue) {
          return `<span>${HighlightUtil.escapeHtml(displayValue)}</span>`;
        }

        const escapedDisplayValue = HighlightUtil.escapeHtml(displayValue);
        const escapedFieldName = HighlightUtil.escapeHtml(fkField.Name);
        const escapedRelatedEntityId = HighlightUtil.escapeHtml(fkField.RelatedEntityID);
        const escapedRelatedEntityName = relatedEntityName ? HighlightUtil.escapeHtml(relatedEntityName) : '';

        // Build data attributes for the click handler
        const dataAttrs = `data-related-entity-id="${escapedRelatedEntityId}" data-record-id="${HighlightUtil.escapeHtml(fkValue)}" data-field-name="${escapedFieldName}"${relatedEntityName ? ` data-related-entity-name="${escapedRelatedEntityName}"` : ''}`;

        // Apply highlighting if filter text is set
        const displayText = this._filterText
          ? HighlightUtil.highlight(displayValue, this._filterText, true)
          : escapedDisplayValue;

        // NOTE: Do NOT add onclick="event.stopPropagation()" here - it prevents AG Grid's cellClicked from firing
        const linkHtml = `<a href="javascript:void(0)" class="cell-link cell-fk-link" ${dataAttrs}>${displayText}</a>`;

        return linkHtml;
      }

      // Polymorphic FK rendering (driven by hard metadata link EntityField.EntityIDFieldName)
      if (!customFormat && field?.EntityIDFieldName && params.data) {
        const rawRecordId = String(params.value ?? '').trim();
        if (rawRecordId) {
          const targetEntity = ResolvePolymorphicTargetEntity(params.data, field, this.ProviderToUse);
          if (targetEntity) {
            const compositeKey = BuildPolymorphicCompositeKey(rawRecordId, targetEntity);
            const resolvedName = compositeKey
              ? this._polymorphicRecordNames.get(PolymorphicCacheKey(targetEntity.Name, compositeKey))
              : undefined;
            const labelToDisplay = resolvedName || rawRecordId;
            const escapedLabel = HighlightUtil.escapeHtml(labelToDisplay);
            const escapedFieldName = HighlightUtil.escapeHtml(field.Name);
            const escapedRelatedEntityId = HighlightUtil.escapeHtml(targetEntity.ID);
            const escapedRelatedEntityName = HighlightUtil.escapeHtml(targetEntity.Name);
            const escapedRawRecordId = HighlightUtil.escapeHtml(rawRecordId);
            const titleAttr = resolvedName
              ? ` title="${HighlightUtil.escapeHtml(`${targetEntity.DisplayNameOrName}: ${resolvedName} (${rawRecordId})`)}"`
              : '';
            const dataAttrs = `data-related-entity-id="${escapedRelatedEntityId}" data-record-id="${escapedRawRecordId}" data-field-name="${escapedFieldName}" data-related-entity-name="${escapedRelatedEntityName}"${titleAttr}`;
            const displayText = this._filterText
              ? HighlightUtil.highlight(labelToDisplay, this._filterText, true)
              : escapedLabel;
            return `<a href="javascript:void(0)" class="cell-link cell-fk-link" ${dataAttrs}>${displayText}</a>`;
          }
        }
      }

      let displayValue = '';
      let extraClass = '';
      let inlineStyle = '';
      let isHtmlContent = false; // Track if displayValue contains HTML (icons, links)

      // Build inline style from custom cell style
      if (customFormat?.cellStyle) {
        inlineStyle = this.buildCssStyle(customFormat.cellStyle);
      }

      // Check if custom format is provided and has a non-auto type
      const useCustomFormat = customFormat && customFormat.type && customFormat.type !== 'auto';

      if (useCustomFormat) {
        // Use custom formatting
        displayValue = this.formatValueWithCustomFormat(params.value, customFormat, field);
        // Check if formatCustomBoolean returned HTML (icon or checkbox)
        if (customFormat.type === 'boolean' &&
            (customFormat.booleanDisplay === 'icon' || customFormat.booleanDisplay === 'checkbox')) {
          isHtmlContent = true;
        }
      } else {
        // Use default formatting based on field type
        // Boolean formatting
        if (fieldType === 'boolean') {
          if (vc.booleanIcons) {
            const iconClass = params.value
              ? 'fa-solid fa-check cell-boolean-true'
              : 'fa-solid fa-xmark cell-boolean-false';
            displayValue = `<i class="${iconClass}"></i>`;
            isHtmlContent = true;
          } else {
            displayValue = params.value ? 'Yes' : 'No';
          }
        }
        // Date formatting
        else if (fieldType === 'Date') {
          displayValue = this.formatDefaultDate(params.value, field, !!vc.friendlyDates);
        }
        // Currency formatting
        else if (fieldType === 'number' && isCurrency) {
          const num = Number(params.value);
          displayValue = isNaN(num) ? String(params.value) : `$${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        }
        // Regular number formatting
        else if (fieldType === 'number') {
          const num = Number(params.value);
          if (isNaN(num)) {
            displayValue = String(params.value);
          } else if (field.IsPrimaryKey) {
            // Primary-key integers are identifiers, not quantities — never group them with
            // thousands separators (an ID of 12345 must render as "12345", not "12,345").
            displayValue = String(params.value);
          } else {
            displayValue = num.toLocaleString();
          }
        }
        // Email formatting
        else if (isEmail && vc.clickableEmails) {
          const email = String(params.value);
          const escapedEmail = HighlightUtil.escapeHtml(email);
          if (this._filterText) {
            const highlighted = HighlightUtil.highlight(email, this._filterText, true);
            return this.wrapWithStyle(`<a href="mailto:${escapedEmail}" class="cell-link cell-email" onclick="event.stopPropagation()">${highlighted}</a>`, inlineStyle);
          }
          return this.wrapWithStyle(`<a href="mailto:${escapedEmail}" class="cell-link cell-email" onclick="event.stopPropagation()">${escapedEmail}</a>`, inlineStyle);
        }
        // URL formatting
        else if (isUrl && vc.clickableUrls) {
          let url = String(params.value);
          if (url && !/^https?:\/\//i.test(url)) {
            url = 'https://' + url;
          }
          const displayUrl = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
          const escapedDisplay = HighlightUtil.escapeHtml(displayUrl);
          if (this._filterText) {
            const highlighted = HighlightUtil.highlight(displayUrl, this._filterText, true);
            return this.wrapWithStyle(`<a href="${HighlightUtil.escapeHtml(url)}" target="_blank" class="cell-link cell-url" onclick="event.stopPropagation()">${highlighted}</a>`, inlineStyle);
          }
          return this.wrapWithStyle(`<a href="${HighlightUtil.escapeHtml(url)}" target="_blank" class="cell-link cell-url" onclick="event.stopPropagation()">${escapedDisplay}</a>`, inlineStyle);
        }
        // Phone formatting
        else if (isPhone) {
          displayValue = String(params.value);
          extraClass = 'cell-phone';
        }
        // Default string formatting
        else {
          displayValue = String(params.value);
        }
      }

      // Build the span with optional style and class
      const styleAttr = inlineStyle ? ` style="${HighlightUtil.EscapeHtml(inlineStyle)}"` : '';
      const classAttr = extraClass ? ` class="${extraClass}"` : '';

      // Handle content that's already HTML (icons, etc.)
      if (isHtmlContent) {
        if (inlineStyle) {
          return `<span${styleAttr}>${displayValue}</span>`;
        }
        return displayValue;
      }

      // Apply highlighting if filterText is set
      if (this._filterText && displayValue) {
        return `<span${classAttr}${styleAttr}>${HighlightUtil.highlight(displayValue, this._filterText, true)}</span>`;
      }

      return `<span${classAttr}${styleAttr}>${HighlightUtil.escapeHtml(displayValue)}</span>`;
    };
    if (!isForeignKey && !isEmail && !isPhone && !isUrl && !isImage && !isColor &&
        !customFormat?.cellStyle && (!customFormat?.type || customFormat.type === 'auto')) {
      this.plainTextRenderers.add(colDef.cellRenderer);
    }
  }

  /**
   * Helper to wrap content with an inline style span
   */
  private wrapWithStyle(content: string, style: string): string {
    if (!style) return content;
    return `<span style="${HighlightUtil.EscapeHtml(style)}">${content}</span>`;
  }



  /**
   * Build a CSS style string from a ColumnTextStyle object
   */
  private buildCssStyle(style: ColumnTextStyle): string {
    return FieldFormatterCore.BuildCssStyle(style);
  }

  private buildStyleObject(style: ColumnTextStyle): Record<string, string> {
    return FieldFormatterCore.BuildStyleObject(style);
  }

  private static readonly EMPTY_CONDITIONAL_TEXT_STYLE: CellStyle = {
    fontWeight: '',
    fontStyle: '',
    textDecoration: '',
    color: '',
    backgroundColor: '',
  };

  /**
   * Attaches User View GridState `format.conditionalRules` to a column's `cellStyle` callback.
   * Preserves any existing `cellStyle` and explicitly resets conditional style properties so
   * recycled AG Grid cells never retain stale styling.
   */
  private applyColumnConditionalRules(colDef: ColDef, rules: ColumnConditionalRule[]): void {
    const baseCellStyle = colDef.cellStyle;
    colDef.cellStyle = (params: CellClassParams): CellStyle => {
      const baseResult = typeof baseCellStyle === 'function' ? baseCellStyle(params) : baseCellStyle;
      const matchedStyle = this.evaluateColumnConditionalRules(params.value, rules);
      return {
        ...EntityDataGridComponent.EMPTY_CONDITIONAL_TEXT_STYLE,
        ...(baseResult ?? {}),
        ...(matchedStyle ?? {}),
      };
    };
  }

  private evaluateColumnConditionalRules(rawValue: unknown, rules: ColumnConditionalRule[]): CellStyle | null {
    for (const rule of rules) {
      if (!rule?.style) continue;
      if (this.matchesColumnConditionalRule(rawValue, rule)) {
        return this.buildStyleObject(rule.style);
      }
    }
    return null;
  }

  private matchesColumnConditionalRule(rawValue: unknown, rule: ColumnConditionalRule): boolean {
    const isEmpty = rawValue === null || rawValue === undefined || String(rawValue).trim() === '';
    if (rule.condition === 'isEmpty') return isEmpty;
    if (rule.condition === 'isNotEmpty') return !isEmpty;
    if (rawValue === null || rawValue === undefined) return false;

    const hasTarget = rule.value !== undefined && rule.value !== null;
    if (!hasTarget) return false;

    const valueStr = String(rawValue).trim().toLowerCase();
    const targetStr = String(rule.value).trim().toLowerCase();

    switch (rule.condition) {
      case 'equals':
        return this.valuesEqualForConditionalRule(rawValue, valueStr, rule.value, targetStr);
      case 'notEquals':
        return !this.valuesEqualForConditionalRule(rawValue, valueStr, rule.value, targetStr);
      case 'contains':
        return targetStr.length > 0 && valueStr.includes(targetStr);
      case 'startsWith':
        return targetStr.length > 0 && valueStr.startsWith(targetStr);
      case 'endsWith':
        return targetStr.length > 0 && valueStr.endsWith(targetStr);
      case 'greaterThan':
      case 'lessThan':
      case 'greaterThanOrEqual':
      case 'lessThanOrEqual':
      case 'between':
        return this.matchesNumericConditionalRule(rawValue, rule);
      default:
        // view-config-panel.component.html also offers 'notContains', which is not yet in IColumnConditionalRule
        return String(rule.condition) === 'notContains'
          ? targetStr.length > 0 && !valueStr.includes(targetStr)
          : false;
    }
  }

  private valuesEqualForConditionalRule(
    rawValue: unknown,
    valueStr: string,
    targetValue: ColumnConditionalRule['value'],
    targetStr: string
  ): boolean {
    const numValue = this.parseComparableNumber(rawValue);
    const numTarget = this.parseComparableNumber(targetValue);
    if (numValue !== null && numTarget !== null) {
      return numValue === numTarget;
    }
    return valueStr === targetStr;
  }

  private matchesNumericConditionalRule(rawValue: unknown, rule: ColumnConditionalRule): boolean {
    const numValue = this.parseComparableNumber(rawValue);
    const numTarget = this.parseComparableNumber(rule.value);
    if (numValue === null || numTarget === null) return false;
    switch (rule.condition) {
      case 'greaterThan':
        return numValue > numTarget;
      case 'lessThan':
        return numValue < numTarget;
      case 'greaterThanOrEqual':
        return numValue >= numTarget;
      case 'lessThanOrEqual':
        return numValue <= numTarget;
      case 'between': {
        const numMax = this.parseComparableNumber(rule.value2);
        return numMax !== null && numValue >= numTarget && numValue <= numMax;
      }
      default:
        return false;
    }
  }

  private parseComparableNumber(value: unknown): number | null {
    if (value === null || value === undefined || typeof value === 'boolean') return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const num = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(num) ? num : null;
  }

  private formatDefaultDate(value: unknown, field: EntityFieldInfo, friendlyDates: boolean): string {
    return FieldFormatterCore.FormatDefaultDate(value, field, friendlyDates);
  }

  private formatValueWithCustomFormat(value: unknown, format: ColumnFormat, field: EntityFieldInfo): string {
    return FieldFormatterCore.FormatWithCustomFormat(value, format, field);
  }

  // ========================================
  // AG Grid Row Selection Configuration
  // ========================================

  private updateAgRowSelection(): void {
    switch (this._selectionMode) {
      case 'none':
        this.AgRowSelection = { mode: 'singleRow', enableClickSelection: false, checkboxes: false };
        break;
      case 'single':
        this.AgRowSelection = { mode: 'singleRow', enableClickSelection: true, checkboxes: false };
        break;
      case 'multiple':
        // enableSelectionWithoutKeys replaces deprecated rowMultiSelectWithClick (as of AG Grid v32.2)
        this.AgRowSelection = { mode: 'multiRow', enableClickSelection: true, checkboxes: false, enableSelectionWithoutKeys: true };
        break;
      case 'checkbox':
        this.AgRowSelection = {
          mode: 'multiRow',
          enableClickSelection: true,
          checkboxes: true,
          headerCheckbox: true,
          enableSelectionWithoutKeys: true
        };
        break;
    }

    // Update the grid if it's already initialized
    if (this.gridApi) {
      this.gridApi.setGridOption('rowSelection', this.AgRowSelection);
    }
  }

  // ========================================
  // Data Loading
  // ========================================

  async loadData(isAutoRefresh: boolean = false): Promise<void> {
    if (this._useExternalData) {
      console.debug(`[entity-data-grid] loadData() skipped: using external data`);
      this.processData();
      return;
    }

    // Check if we have a valid data source via Params
    const hasDataSource = this._params && (
      this._params.ViewID ||
      this._params.ViewName ||
      this._params.ViewEntity ||
      this._params.EntityName
    );

    if (!hasDataSource) {
      console.debug(`[entity-data-grid] loadData() skipped: no data source in params`);
      return;
    }

    // Check AllowLoad for deferred loading
    if (!this._allowLoad) {
      console.debug(`[entity-data-grid] loadData() skipped: allowLoad=false`);
      return;
    }

    console.debug(`[entity-data-grid] loadData() proceeding: entity=${this._entityInfo?.Name}, isAutoRefresh=${isAutoRefresh}, allowLoad=${this._allowLoad}`);

    // For infinite scroll mode, setup or refresh the datasource
    if (this._paginationMode === 'infinite') {
      if (this.gridApi) {
        if (!this.infiniteDatasource) {
          this.setupInfiniteScroll();
        } else {
          this.refreshInfiniteCache();
        }
      }
      // In infinite mode, the datasource handles loading, so we're done
      return;
    }

    // If a load is already in progress, deduplicate when Params has not changed;
    // otherwise invalidate the stale in-flight query and schedule a follow-up reload.
    if (this._loadDataPromise) {
      if (this._paramsVersion !== this._inFlightParamsVersion) {
        this._loadSequence++;
        this._pendingReload = true;
        this._pendingReloadIsAutoRefresh = isAutoRefresh;
      }
      return this._loadDataPromise;
    }

    const loadId = ++this._loadSequence;
    this._inFlightParamsVersion = this._paramsVersion;
    this._loadDataPromise = this.executeLoadData(isAutoRefresh, loadId);

    try {
      await this._loadDataPromise;
    } finally {
      this._loadDataPromise = null;
      this._inFlightParamsVersion = -1;
      if (this._pendingReload) {
        const nextIsAutoRefresh = this._pendingReloadIsAutoRefresh;
        this._pendingReload = false;
        this._pendingReloadIsAutoRefresh = false;
        void this.loadData(nextIsAutoRefresh);
      }
    }
  }

  /**
   * Internal method that performs the actual data loading.
   * Called by loadData() which handles promise deduplication and stale-load tracking.
   */
  private async executeLoadData(isAutoRefresh: boolean, loadId: number): Promise<void> {
    // Client-side mode - load all data upfront
    const beforeRefreshEvent = new BeforeDataRefreshEventArgs(this, isAutoRefresh);
    this.BeforeDataRefresh.emit(beforeRefreshEvent);
    if (beforeRefreshEvent.cancel) {
      return;
    }

    // Build the RunViewParams - prefer new Params input over legacy inputs
    const runViewParams = this.buildRunViewParams();

    // Create GridRunViewParams for events (backward compatibility)
    const gridParams: GridRunViewParams = {
      entityName: runViewParams.EntityName || this._entityInfo?.Name || '',
      extraFilter: (typeof runViewParams.ExtraFilter === 'string' ? runViewParams.ExtraFilter : runViewParams.ExtraFilter?.default) || '',
      orderBy: this.resolveOrderByParam(runViewParams.OrderBy),
      maxRows: runViewParams.MaxRows || 0,
      fields: runViewParams.Fields,
      searchString: runViewParams.UserSearchString || ''
    };

    const beforeLoadEvent = new BeforeDataLoadEventArgs(this, gridParams);
    this.BeforeDataLoad.emit(beforeLoadEvent);
    if (beforeLoadEvent.cancel) {
      return;
    }

    // Apply any modifications from beforeLoadEvent
    if (beforeLoadEvent.modifiedParams) {
      if (beforeLoadEvent.modifiedParams.extraFilter) {
        runViewParams.ExtraFilter = beforeLoadEvent.modifiedParams.extraFilter;
      }
      if (beforeLoadEvent.modifiedParams.orderBy) {
        runViewParams.OrderBy = beforeLoadEvent.modifiedParams.orderBy;
      }
      if (beforeLoadEvent.modifiedParams.maxRows) {
        runViewParams.MaxRows = beforeLoadEvent.modifiedParams.maxRows;
      }
      if (beforeLoadEvent.modifiedParams.fields) {
        runViewParams.Fields = beforeLoadEvent.modifiedParams.fields;
      }
      if (beforeLoadEvent.modifiedParams.searchString) {
        runViewParams.UserSearchString = beforeLoadEvent.modifiedParams.searchString;
      }
    }

    this.Loading = true;
    this._aggregatesLoading = true;
    this.errorMessage = '';
    this.cdr.detectChanges();

    const startTime = performance.now();

    try {
      // Build aggregate expressions from config if present
      // Use EffectiveAggregatesConfig to check both _aggregatesConfig and _gridState.aggregates
      const effectiveAggConfig = this.effectiveAggregatesConfig;
      let aggregateExpressions: AggregateExpression[] | undefined;
      if (effectiveAggConfig?.expressions?.length) {
        aggregateExpressions = effectiveAggConfig.expressions
          .filter(agg => agg.enabled !== false && agg.expression)
          .map(agg => ({
            expression: agg.expression,
            alias: agg.id || agg.label || agg.expression
          }));
      }

      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<Record<string, unknown>>({
        ...runViewParams,
        ResultType: 'simple',
        Fields: this._entityInfo ? ComputeFieldsList(this._entityInfo, this._gridState, this.hostColumnFieldNames()) : undefined,
        Aggregates: aggregateExpressions
      });

      if (loadId !== this._loadSequence) {
        return;
      }

      const loadTimeMs = performance.now() - startTime;

      if (result.Success) {
        this.LivePendingChangesCount = 0;
        this._allData = result.Results || [];
        this.totalRowCount = result.TotalRowCount || this._allData.length;
        this.processData();

        // Process aggregate results
        this.processAggregateResults(result.AggregateResults, result.AggregateExecutionTime);

        // Reapply sort state to grid after data load to maintain visual indicators
        // Use Promise.resolve() to defer until after Angular's change detection cycle
        // has completed and AG Grid has processed the new row data
        if (this._sortState.length > 0) {
          Promise.resolve().then(() => {
            this.applySortStateToGrid();
          });
        }

        const afterLoadEvent = new AfterDataLoadEventArgs(
          this,
          gridParams,
          true,
          this.totalRowCount,
          this._allData.length,
          loadTimeMs
        );
        this.AfterDataLoad.emit(afterLoadEvent);

        const afterRefreshEvent = new AfterDataRefreshEventArgs(
          this,
          true,
          this.totalRowCount,
          loadTimeMs
        );
        this.AfterDataRefresh.emit(afterRefreshEvent);
      } else {
        this.errorMessage = result.ErrorMessage || 'Failed to load data';

        const afterLoadEvent = new AfterDataLoadEventArgs(
          this,
          gridParams,
          false,
          0,
          0,
          loadTimeMs,
          this.errorMessage
        );
        this.AfterDataLoad.emit(afterLoadEvent);
      }
    } catch (error) {
      if (loadId !== this._loadSequence) {
        return;
      }
      const loadTimeMs = performance.now() - startTime;
      this.errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';

      const afterLoadEvent = new AfterDataLoadEventArgs(
        this,
        gridParams,
        false,
        0,
        0,
        loadTimeMs,
        this.errorMessage
      );
      this.AfterDataLoad.emit(afterLoadEvent);
    } finally {
      this.ngZone.run(() => {
        this.Loading = false;
        this.cdr.detectChanges();
      });
    }
  }

  /**
   * Builds RunViewParams from the Params input.
   * Requires Params to be set - the grid needs a data source configured.
   */
  private buildRunViewParams(): RunViewParams {
    if (!this._params) {
      throw new Error('Params must be set before loading data');
    }

    const params: RunViewParams = { ...this._params };
    if (this._alternateBaseView) {
      params.AlternateBaseView = this._alternateBaseView;
    }

    // The user's filter narrows the host's scope; it never replaces it.
    const userWhere = this.userFilterWhereClause;
    if (userWhere) {
      params.ExtraFilter = ComposeExtraFilter(this.hostExtraFilterText(this._params.ExtraFilter), userWhere);
    }

    // Apply sort state (may be modified by user interactions)
    const orderBy = this.buildOrderByClause();
    if (orderBy) {
      params.OrderBy = orderBy;
    }

    return params;
  }

  /**
   * The filter the grid's rows are loaded with: the host's `Params.ExtraFilter` combined with the
   * user's filter. A host `ExportDataProvider` that re-queries all rows should use this so its
   * export matches the grid.
   */
  public get EffectiveExtraFilter(): string | undefined {
    return ComposeExtraFilter(this.hostExtraFilterText(this._params?.ExtraFilter), this.userFilterWhereClause);
  }

  /** The host filter as text. A per-platform filter contributes its `default` clause. */
  private hostExtraFilterText(extraFilter: RunViewParams['ExtraFilter'] | undefined): string | undefined {
    if (!extraFilter) return undefined;
    return typeof extraFilter === 'string' ? extraFilter : extraFilter.default;
  }

  /** The user's filter compiled to SQL; `''` when there is none or the entity is not resolved. */
  private get userFilterWhereClause(): string {
    if (!this._userFilter || !this._entityInfo) return '';
    return BuildUserFilterWhereClause(this._userFilter, this._entityInfo);
  }

  private buildOrderByClause(): string {
    if (this._sortState.length > 0) {
      return this._sortState
        .sort((a, b) => a.index - b.index)
        .map(s => `${s.field} ${s.direction.toUpperCase()}`)
        .join(', ');
    }
    // Fall back to OrderBy from Params if set
    return this.resolveOrderByParam(this._params?.OrderBy);
  }

  /**
   * Resolves a string or per-platform OrderBy value for the active provider's
   * database platform, falling back to `default` when no variant is provided.
   */
  private resolveOrderByParam(orderByParam: RunViewParams['OrderBy']): string {
    if (!orderByParam) {
      return '';
    }
    if (typeof orderByParam === 'string') {
      return orderByParam;
    }
    const platform = ResolvePlatformKey(this.ProviderToUse);
    const variant = orderByParam[platform];
    return variant != null && variant.trim().length > 0 ? variant : orderByParam.default;
  }

  // ========================================
  // Infinite Scroll Data Source
  // ========================================

  /**
   * Creates and returns an AG Grid IDatasource for infinite scroll mode.
   * This datasource fetches data in pages from the server as the user scrolls.
   */
  private createInfiniteDatasource(): IDatasource {
    return {
      getRows: async (params: IGetRowsParams) => {
        const startRow = params.startRow;
        const endRow = params.endRow;
        const blockSize = endRow - startRow;

        try {
          // Build params with pagination
          const runViewParams = this.buildRunViewParams();
          runViewParams.StartRow = startRow;
          runViewParams.MaxRows = blockSize;

          const rv = RunView.FromMetadataProvider(this.ProviderToUse);
          const result = await rv.RunView<Record<string, unknown>>({
            ...runViewParams,
            ResultType: 'simple',
            Fields: this._entityInfo ? ComputeFieldsList(this._entityInfo, this._gridState, this.hostColumnFieldNames()) : undefined
          });

          if (result.Success) {
            const entities = result.Results || [];

            // Process entities into row data
            const rowData = this.buildGridRows(entities, startRow);

            // Update total row count
            this.totalRowCount = result.TotalRowCount || 0;
            this.cdr.detectChanges();

            // Determine if we've reached the last row
            const lastRow = result.TotalRowCount != null && startRow + entities.length >= result.TotalRowCount
              ? result.TotalRowCount
              : undefined;

            params.successCallback(rowData, lastRow);
          } else {
            this.errorMessage = result.ErrorMessage || 'Failed to load data';
            this.cdr.detectChanges();
            params.failCallback();
          }
        } catch (error) {
          this.errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
          this.cdr.detectChanges();
          params.failCallback();
        }
      }
    };
  }

  /** Build independent display records for one ordinary page or infinite-scroll block. */
  private buildGridRows(entities: readonly Record<string, unknown>[], offset: number): Record<string, unknown>[] {
    if (!entities.length) return [];
    const fields = this._entityInfo?.Fields ?? [];
    // Chrome showed a layout win at 19 fields plus __pk. At 81 fields, five
    // rows still lost time to setup and 25 rows amortized it. Leave inherited
    // names on the assignment path to preserve normal object semantics.
    const useShape = entities.length >= 25 && fields.length >= 19 &&
      fields.every(field => typeof field.Name === 'string' && !(field.Name in Object.prototype));
    const shape = useShape
      ? Object.fromEntries([['__pk', undefined], ...fields.map(field => [field.Name, undefined])])
      : undefined;

    // Snapshot membership only for this synchronous pass. Individual changes
    // may share a row key. Keep the original edit list and selection intact.
    const selected = this._selectedKeys.length && entities.length > 1 ? new Set(this._selectedKeys) : undefined;
    const dirty = this._pendingChanges.length && entities.length > 1
      ? new Set(this._pendingChanges.map(change => change.rowKey)) : undefined;

    return entities.map((entity, position) => {
      const key = this.getRowKey(entity);
      const index = offset + position;
      this._rowDataMap.set(key, {
        key,
        index,
        entity,
        selected: selected ? selected.has(key) : this._selectedKeys.includes(key),
        editing: this._editingRowKey === key,
        dirty: dirty ? dirty.has(key) : this._pendingChanges.some(change => change.rowKey === key),
        cssClasses: this.computeRowClasses(index, entity)
      });

      const row: Record<string, unknown> = shape ? { ...shape } : {};
      row.__pk = key;
      // Include undefined fields as own properties, as before. Quick filter,
      // live updates and grid editing all see the complete field layout.
      for (const field of fields) {
        row[field.Name] = entity[field.Name];
      }
      return row;
    });
  }

  /**
   * Sets up the grid for infinite scroll mode.
   * Called when PaginationMode is 'infinite'.
   */
  private setupInfiniteScroll(): void {
    if (!this.gridApi) return;

    // Create datasource
    this.infiniteDatasource = this.createInfiniteDatasource();

    // Set datasource on grid
    this.gridApi.setGridOption('datasource', this.infiniteDatasource);
  }

  /**
   * Refreshes the infinite scroll cache.
   * Call this when data source parameters change.
   */
  private refreshInfiniteCache(): void {
    if (!this.gridApi || this._paginationMode !== 'infinite') return;

    // Clear the row data map since we're refreshing
    this.agentRowsRevision++;
    this._rowDataMap.clear();

    // Purge cache and refresh
    this.gridApi.refreshInfiniteCache();

    // Reapply sort state to grid after refresh to maintain visual indicators
    // Use Promise.resolve() to defer until after AG Grid has processed the cache refresh
    if (this._sortState.length > 0) {
      Promise.resolve().then(() => {
        this.applySortStateToGrid();
      });
    }
  }

  private processData(): void {
    this.agentRowsRevision++;
    this._rowDataMap.clear();
    const dataSource = this._useExternalData ? this._data : this._allData;

    this.RowData = this.buildGridRows(dataSource, 0);
    this.recomputeConditionalFormatBounds();

    if (this._entityInfo && this.RowData.length > 0) {
      void this.resolvePolymorphicNamesForCurrentRows(this.RowData);
    }

    this.cdr.detectChanges();
  }

  /** Cache of resolved polymorphic target record display names (`entityName::compositeKey` -> name). */
  private _polymorphicRecordNames = new Map<string, string>();

  private async resolvePolymorphicNamesForCurrentRows(rows: readonly Record<string, unknown>[]): Promise<void> {
    if (!this._entityInfo) return;
    const sizeBefore = this._polymorphicRecordNames.size;
    await BatchResolvePolymorphicRecordNames(
      rows,
      this._entityInfo,
      this.ProviderToUse,
      this._polymorphicRecordNames,
    );
    if (this._polymorphicRecordNames.size !== sizeBefore) {
      if (this.gridApi && !this.gridApi.isDestroyed()) {
        this.gridApi.refreshCells({ force: true });
      }
      this.cdr.detectChanges();
    }
  }

  /**
   * Process aggregate results from RunView and emit the AggregatesLoaded event.
   * Builds the value map for easy lookup by expression or id.
   */
  private processAggregateResults(results: AggregateResult[] | undefined, executionTime?: number): void {
    this._aggregatesLoading = false;

    if (!results || results.length === 0) {
      this._aggregateResults = [];
      this._aggregateValues.clear();
      return;
    }

    this._aggregateResults = results;
    this._aggregateValues.clear();

    // Build the values map, keyed by alias (which is set to id or expression)
    for (const result of results) {
      if (!result.error) {
        this._aggregateValues.set(result.alias, result.value);
      }
    }

    // Also map by expression for easy lookup
    for (const result of results) {
      if (!result.error && result.expression !== result.alias) {
        this._aggregateValues.set(result.expression, result.value);
      }
    }

    // Emit the aggregates loaded event
    this.AggregatesLoaded.emit({
      results: this._aggregateResults,
      values: this._aggregateValues,
      executionTime
    });

    this.cdr.detectChanges();
  }

  /**
   * Per-row synthetic identity for rows that carry no usable key, so {@link getRowKey} can
   * never hand ag-Grid the same id twice.
   *
   * Keyed on the row object reference, so the same source row keeps the same id across
   * re-processing (a sort, a filter, a re-render). A WeakMap, so it never retains rows past
   * their lifetime. Mirrors `query-data-grid.component.ts`, which already solved this.
   */
  private _syntheticRowKeys = new WeakMap<object, string>();
  private _syntheticRowKeySeq = 0;

  /**
   * Stable identity for one row — the value behind `__pk`, and therefore behind
   * {@link getRowId}.
   *
   * ag-Grid treats `getRowId` as authoritative and SILENTLY MERGES rows that share an id
   * (raising error #2, *"Duplicate node id … from getRowId"*). Both previous branches could
   * return the same value for every row in the grid:
   *
   * - `buildPkString` formats without validating, so a row whose primary-key column was not
   *   selected produced the constant `"ID|undefined"`;
   * - the configured-key-field branch returned `''` whenever that field was absent or null.
   *
   * Either way N rows collapsed to one, which reads as a data-loading bug rather than an
   * identity bug. A key is used only when it is actually a key; otherwise the row gets a
   * synthetic id, which cannot collide.
   *
   * The trade-off matches query-data-grid's: a synthetic id is per-object rather than
   * value-derived, so a keyless row loses its selection across a REFETCH. Not dropping rows
   * matters far more than preserving a selection on rows that cannot be addressed anyway.
   */
  private getRowKey(entity: Record<string, unknown>): string {
    // Build key from EntityInfo PK fields when available
    if (this._entityInfo) {
      const pk = BuildUsablePkString(entity, this._entityInfo);
      if (pk !== null) {
        return pk;
      }
    } else {
      // Fallback to configured key field via direct property access
      const keyValue = entity[this._keyField];
      if (keyValue != null && String(keyValue).length > 0) {
        return String(keyValue);
      }
    }
    return this.syntheticRowKey(entity);
  }

  /** Mint (or reuse) this row object's synthetic id. See {@link _syntheticRowKeys}. */
  private syntheticRowKey(entity: Record<string, unknown>): string {
    let key = this._syntheticRowKeys.get(entity);
    if (!key) {
      key = `mjrow_${this._syntheticRowKeySeq++}`;
      this._syntheticRowKeys.set(entity, key);
    }
    return key;
  }

  private computeRowClasses(index: number, _entity: Record<string, unknown>): string[] {
    const classes: string[] = [];
    if (this._striped && index % 2 === 1) {
      classes.push('grid-row-alt');
    }
    return classes;
  }

  // ========================================
  // AG Grid Event Handlers
  // ========================================

  OnGridReady(event: GridReadyEvent): void {
    this.gridApi = event.api;
    // Let the quick filter (search box) match values in HIDDEN columns too (bug C2). AG Grid
    // defaults `includeHiddenColumnsInQuickFilter` to false, so without this a search term that
    // only exists in a column the user has hidden would match nothing — even though we now add
    // hidden columns to the col defs with hide:true precisely so they remain searchable.
    this.gridApi.setGridOption('includeHiddenColumnsInQuickFilter', true);
    this.updateSelection();

    if (this._sortState.length > 0) {
      this.applySortStateToGrid();
    }

    if (this._pinnedLeftFields.length > 0 || this._pinnedRightFields.length > 0) {
      this.applyPinningToGrid();
    }

    // Smart column sizing: use our estimated widths but ensure grid fills available space
    // without making columns excessively wide
    this.autoSizeColumnsSmartly(event.api);

    // Setup infinite scroll if in that mode and we have params
    if (this._paginationMode === 'infinite' && this._allowLoad && this._params) {
      this.setupInfiniteScroll();
    }
  }

  /** @deprecated Use {@link OnGridReady}. */
  onGridReady(event: GridReadyEvent): void {
    return this.OnGridReady(event);
  }

  /**
   * Smart column auto-sizing that respects our width estimates
   * while ensuring the grid fills available space appropriately
   */
  private autoSizeColumnsSmartly(api: GridApi): void {
    // With a filler present, leftover width already has a home and it is deliberately an empty one.
    // The proportional stretch below would fight that: sizeColumnsToFit() assigns explicit widths to
    // every column, which clears the filler's flex and re-introduces the stretching of real columns
    // that the filler exists to avoid.
    if (this.AgColumnDefs.some(col => col.flex)) return;

    // Get total estimated width from our column definitions
    const totalEstimatedWidth = this.AgColumnDefs.reduce((sum, col) => sum + (col.width || 150), 0);

    // Get available width from the grid container
    const gridElement = this.elementRef.nativeElement.querySelector('.mj-ag-grid');
    const availableWidth = gridElement?.clientWidth || 0;

    if (availableWidth > 0 && totalEstimatedWidth < availableWidth) {
      // If our columns are narrower than available space, stretch proportionally
      // but cap individual column growth to prevent excessive widths
      const ratio = availableWidth / totalEstimatedWidth;
      const maxRatio = 1.5; // Don't let columns grow more than 50%

      if (ratio <= maxRatio) {
        // Moderate stretch - use sizeColumnsToFit
        api.sizeColumnsToFit();
      } else {
        // Too much stretch - just use our estimated widths
        // The grid will have some empty space on the right, which is fine
      }
    }
    // If our columns are wider than available space, let the user scroll horizontally
    // (AG Grid handles this automatically)
  }

  OnAgRowClicked(event: RowClickedEvent): void {
    if (!this._entityInfo || !event.data) return;

    this.dispatchRowClick(event.data['__pk'] as string, event.event as MouseEvent);
  }

  private dispatchRowClick(pkString: string, mouseEvent: MouseEvent, select?: () => boolean): boolean {
    const rowData = this._rowDataMap.get(pkString);
    if (!rowData) return false;

    // Fire before click event
    const beforeEvent = new BeforeRowClickEventArgs(
      this,
      rowData.entity,
      rowData.index,
      pkString,
      mouseEvent,
      undefined,
      undefined
    );
    this.BeforeRowClick.emit(beforeEvent);
    if (beforeEvent.cancel || (select && !select())) return false;

    // Fire after click event
    const afterEvent = new AfterRowClickEventArgs(
      this,
      rowData.entity,
      rowData.index,
      pkString,
      mouseEvent,
      undefined,
      undefined
    );
    this.AfterRowClick.emit(afterEvent);

    // Auto-navigate on single click (if enabled and not navigating on double-click only)
    if (this._autoNavigate && !this._navigateOnDoubleClick && this._editMode === 'none') {
      this.emitNavigationRequest(rowData.entity, pkString);
    }
    return true;
  }

  /** @deprecated Use {@link OnAgRowClicked}. */
  onAgRowClicked(event: RowClickedEvent): void {
    return this.OnAgRowClicked(event);
  }

  OnAgRowDoubleClicked(event: RowDoubleClickedEvent): void {
    if (!this._entityInfo || !event.data) return;

    this.dispatchRowDoubleClick(event.data['__pk'] as string, event.event as MouseEvent);
  }

  private dispatchRowDoubleClick(pkString: string, mouseEvent: MouseEvent): boolean {
    const rowData = this._rowDataMap.get(pkString);
    if (!rowData) return false;

    // Fire before double-click event
    const beforeEvent = new BeforeRowDoubleClickEventArgs(
      this,
      rowData.entity,
      rowData.index,
      pkString,
      mouseEvent,
      undefined,
      undefined
    );
    this.BeforeRowDoubleClick.emit(beforeEvent);
    if (beforeEvent.cancel) return false;

    // Fire after double-click event
    const afterEvent = new AfterRowDoubleClickEventArgs(
      this,
      rowData.entity,
      rowData.index,
      pkString,
      mouseEvent,
      undefined,
      undefined
    );
    this.AfterRowDoubleClick.emit(afterEvent);

    // Auto-navigate on double-click (if enabled)
    if (this._autoNavigate && this._navigateOnDoubleClick && this._editMode === 'none') {
      this.emitNavigationRequest(rowData.entity, pkString);
    }
    return true;
  }

  /** @deprecated Use {@link OnAgRowDoubleClicked}. */
  onAgRowDoubleClicked(event: RowDoubleClickedEvent): void {
    return this.OnAgRowDoubleClicked(event);
  }

  /**
   * Handles cell click events to detect FK link clicks.
   * When a user clicks on a foreign key link, emits ForeignKeyClick event
   * for the parent component to handle navigation.
   */
  OnAgCellClicked(event: CellClickedEvent): void {
    // Check if the click was on an FK link
    const target = event.event?.target as HTMLElement;
    if (!target) {
      return;
    }

    // Look for the FK link element (may be the target or a parent)
    const fkLink = target.closest('.cell-fk-link') as HTMLElement;
    if (!fkLink) {
      return;
    }

    // Prevent the row click handler from firing
    event.event?.stopPropagation();

    // Extract FK data from data attributes
    const relatedEntityId = fkLink.dataset['relatedEntityId'];
    const recordId = fkLink.dataset['recordId'];
    const fieldName = fkLink.dataset['fieldName'];
    const relatedEntityName = fkLink.dataset['relatedEntityName'];

    if (relatedEntityId && recordId && fieldName) {
      this.ForeignKeyClick.emit({
        relatedEntityId,
        recordId,
        fieldName,
        relatedEntityName
      });
    } else {
      //console.log('[FK Debug] Missing required data attributes, not emitting');
    }
  }

  /** @deprecated Use {@link OnAgCellClicked}. */
  onAgCellClicked(event: CellClickedEvent): void {
    return this.OnAgCellClicked(event);
  }

  /**
   * Emits a navigation request for the given entity record.
   */
  private emitNavigationRequest(entity: Record<string, unknown>, compositeKey: string): void {
    if (!this._entityInfo) return;

    this.NavigationRequested.emit({
      entityInfo: this._entityInfo,
      record: entity,
      compositeKey
    });
  }

  OnAgSortChanged(event: AgSortChangedEvent): void {
    // Only a sort the user made counts. AG Grid also emits `sortChanged` for its own reasons —
    // after a data reload, a column-state restore or a grid-option change — and some of those
    // arrive after `suppressSortEvents` was already cleared (the `Data` setter clears it
    // synchronously, AG Grid emits later). Treating them as user sorts re-sorted the grid and
    // saved the raw entity layout as the user's default.
    if (this.suppressSortEvents || !USER_SORT_SOURCES.has(event.source)) {
      return;
    }

    const sortModel = event.api.getColumnState()
      .filter(col => col.sort)
      .map(col => ({
        field: col.colId,
        direction: col.sort as 'asc' | 'desc',
        index: col.sortIndex ?? 0
      }));

    this.applySortChange(sortModel);
  }

  /**
   * Applies a user- or agent-initiated sort through AG Grid's column state API and commits the
   * resulting sort change (BeforeSort/AfterSort, `_sortState`, state persistence, and server-side
   * reload). Necessary because AG Grid 35 reports `applyColumnState` sorts with `source: 'api'`,
   * which {@link OnAgSortChanged} intentionally filters out to ignore programmatic restores.
   */
  private applyUserInitiatedSort(field: string, direction: 'asc' | 'desc' | null): boolean {
    if (!this.gridApi || this.gridApi.isDestroyed?.() || this.suppressSortEvents) {
      return false;
    }
    const applied = this.gridApi.applyColumnState({
      state: [{ colId: field, sort: direction }],
      defaultState: { sort: null },
    });
    if (!applied) {
      return false;
    }
    const colState = typeof this.gridApi.getColumnState === 'function' ? this.gridApi.getColumnState() : null;
    const sortModel: DataGridSortState[] = Array.isArray(colState) && colState.some(c => c.sort)
      ? colState
          .filter(col => col.sort)
          .map(col => ({
            field: col.colId,
            direction: col.sort as 'asc' | 'desc',
            index: col.sortIndex ?? 0,
          }))
      : direction
        ? [{ field, direction, index: 0 }]
        : [];
    this.applySortChange(sortModel);
    return true;
  }

  private applySortChange(sortModel: DataGridSortState[]): void {
    if (sortModel.length > 0) {
      // Find the column config
      const column = this._columnStates.find(c => c.config.field === sortModel[0].field);

      if (column) {
        // Fire before sort event
        const beforeEvent = new BeforeSortEventArgs(
          this,
          column.config,
          sortModel[0].direction,
          sortModel.length > 1,
          this._sortState
        );
        this.BeforeSort.emit(beforeEvent);
        if (beforeEvent.cancel) {
          // Revert to previous sort state
          this.applySortStateToGrid();
          return;
        }
      }

      this._sortState = sortModel;

      if (column) {
        // Fire after sort event
        const afterEvent = new AfterSortEventArgs(
          this,
          column.config,
          sortModel[0].direction,
          this._sortState
        );
        this.AfterSort.emit(afterEvent);
      }

      // User changed sort - mark as dirty and emit grid state changed
      this._isGridStateDirty = true;
      this.emitGridStateChanged('sort');

      // Determine if we need to reload data from server or can sort client-side
      // Client-side sorting is only possible if we have ALL the data loaded
      if (this._serverSideSorting && !this._useExternalData) {
        this.loadData(true);
      }
      // When using external data, parent receives afterSort event and can reload with new sort order
      // If we have all data, AG Grid handles client-side sorting automatically
    } else {
      this._sortState = [];
      // User cleared sort - mark as dirty and emit grid state changed
      this._isGridStateDirty = true;
      this.emitGridStateChanged('sort');
      if (this._serverSideSorting && !this._useExternalData) {
        this.loadData(true);
      }
    }
  }

  /** @deprecated Use {@link OnAgSortChanged}. */
  onAgSortChanged(event: AgSortChangedEvent): void {
    return this.OnAgSortChanged(event);
  }

  OnAgSelectionChanged(event: SelectionChangedEvent): void {
    const selectedNodes = event.api.getSelectedNodes();
    this.applyGridSelection(selectedNodes.map(node => node.data['__pk'] as string));
  }

  private applyGridSelection(newSelection: string[]): void {
    const previousSelection = [...this._selectedKeys];
    // The event arrays retain AG Grid order, duplicate keys and case. Index
    // membership only for this change, never across mutable input assignments.
    const current = newSelection.length > 1 ? new Set(newSelection) : undefined;
    const previous = previousSelection.length > 1 && newSelection.length > 1
      ? new Set(previousSelection) : undefined;
    const addedKeys = newSelection.filter(k => !(previous ? previous.has(k) : previousSelection.includes(k)));
    const removedKeys = previousSelection.filter(k => !(current ? current.has(k) : newSelection.includes(k)));

    // Each event constructor copies the selection. Only construct a snapshot
    // for an observed output. Check again after each synchronous callback.
    // Handle deselections
    for (const key of removedKeys) {
      const rowData = this._rowDataMap.get(key);
      if (rowData && this.BeforeRowDeselect.observed) {
        const beforeEvent = new BeforeRowDeselectEventArgs(
          this,
          rowData.entity,
          rowData.index,
          key,
          this._selectedKeys
        );
        this.BeforeRowDeselect.emit(beforeEvent);
        // Note: Can't cancel AG Grid's selection, but we emit the event
      }
    }

    // Handle selections
    for (const key of addedKeys) {
      const rowData = this._rowDataMap.get(key);
      if (rowData && this.BeforeRowSelect.observed) {
        const beforeEvent = new BeforeRowSelectEventArgs(
          this,
          rowData.entity,
          rowData.index,
          key,
          addedKeys.length > 1,
          this._selectedKeys
        );
        this.BeforeRowSelect.emit(beforeEvent);
        // Note: Can't cancel AG Grid's selection, but we emit the event
      }
    }

    this._selectedKeys = newSelection;
    this.updateRowSelectionState(current);

    // Fire after events
    for (const key of removedKeys) {
      const rowData = this._rowDataMap.get(key);
      if (rowData && this.AfterRowDeselect.observed) {
        const afterEvent = new AfterRowDeselectEventArgs(
          this,
          rowData.entity,
          rowData.index,
          key,
          this._selectedKeys,
          previousSelection
        );
        this.AfterRowDeselect.emit(afterEvent);
      }
    }

    for (const key of addedKeys) {
      const rowData = this._rowDataMap.get(key);
      if (rowData && this.AfterRowSelect.observed) {
        const afterEvent = new AfterRowSelectEventArgs(
          this,
          rowData.entity,
          rowData.index,
          key,
          addedKeys.length > 1,
          this._selectedKeys,
          previousSelection
        );
        this.AfterRowSelect.emit(afterEvent);
      }
    }

    this.SelectionChange.emit(this._selectedKeys);
  }

  /** @deprecated Use {@link OnAgSelectionChanged}. */
  onAgSelectionChanged(event: SelectionChangedEvent): void {
    return this.OnAgSelectionChanged(event);
  }

  OnAgColumnResized(event: ColumnResizedEvent): void {
    if (event.finished && event.source !== 'api') {
      // User manually resized a column - mark as dirty
      this._isGridStateDirty = true;
      this.emitGridStateChanged('columns');
    }
  }

  /** @deprecated Use {@link OnAgColumnResized}. */
  onAgColumnResized(event: ColumnResizedEvent): void {
    return this.OnAgColumnResized(event);
  }

  OnAgColumnMoved(event: ColumnMovedEvent): void {
    if (event.finished && event.source !== 'api') {
      // User manually moved a column - mark as dirty
      this._isGridStateDirty = true;
      this.emitGridStateChanged('columns');
    }
  }

  /** @deprecated Use {@link OnAgColumnMoved}. */
  onAgColumnMoved(event: ColumnMovedEvent): void {
    return this.OnAgColumnMoved(event);
  }

  // ========================================
  // Grid State Management
  // ========================================

  private emitGridStateChanged(changeType: 'columns' | 'sort' | 'filter'): void {
    if (!this.gridApi || !this._entityInfo) return;

    // Only emit and persist if we're dirty (user made actual changes)
    // This prevents emitting stale state during view transitions
    if (!this._isGridStateDirty) {
      return;
    }

    const currentState = this.buildCurrentGridState();

    // Emit the event for external consumers
    this.GridStateChanged.emit({
      gridState: currentState,
      changeType
    });

    // Schedule auto-persist if enabled, but NOT during view transitions
    // (suppressPersist prevents old view's state from being saved to new view)
    if (this._autoPersistState && !this._suppressPersist && this.CanEditCurrentView) {
      if (!this.IsDynamicView && this._viewEntity) {
        // Stored view - persist to UserView.GridState (debounced)
        // Track pending state for flush on destroy
        this._pendingViewStateToPersist = currentState;
        this.statePersistSubject.next(currentState);
      } else if (this.IsDynamicView) {
        // Dynamic view - persist to User Settings as defaults (debounced via same subject)
        // Track pending state for flush on destroy
        this._pendingUserDefaultsToPersist = currentState;
        this.userDefaultsPersistSubject.next(currentState);
      }
    }
  }

  /**
   * Persists the grid state to the UserView entity.
   * Only saves if the user has edit permission on the view.
   */
  private async persistGridStateToView(state: ViewGridState): Promise<void> {
    if (!this._viewEntity || this.isSavingState) {
      return;
    }

    // Check permission before saving
    if (!this._viewEntity.UserCanEdit) {
      this._pendingViewStateToPersist = null; // Clear pending since we can't save anyway
      return;
    }

    try {
      this.isSavingState = true;
      this.pendingStateToSave = state;

      // Mutate the existing GridState object and write back via typed setter
      const gridState = this._viewEntity.GridStateObject ?? {};
      gridState.columnSettings = state.columnSettings;
      gridState.sortSettings = state.sortSettings;
      gridState.aggregates = state.aggregates;
      this._viewEntity.GridStateObject = gridState;

      // Update SortState separately if changed
      if (state.sortSettings?.length) {
        this._viewEntity.SortStateObject = state.sortSettings.map(s => ({
            field: s.field,
            direction: s.dir
          }));
      }

      // Save the view entity
      const success = await this._viewEntity.Save();
      if (!success) {
        console.warn('[entity-data-grid] Failed to save view state:', this._viewEntity.LatestResult?.Message);
      } else {
        // Clear pending state and reset dirty flag after successful save
        this._pendingViewStateToPersist = null;
        this._isGridStateDirty = false;
      }
    } catch (error) {
      console.error('[entity-data-grid] Error persisting grid state:', error);
    } finally {
      this.isSavingState = false;
      this.pendingStateToSave = null;
    }
  }

  private buildCurrentGridState(): ViewGridState {
    if (!this.gridApi || !this._entityInfo || !this._entityInfo.Fields) {
      return { columnSettings: [], sortSettings: [] };
    }

    const columnState = this.gridApi.getColumnState();
    if (!columnState) {
      return { columnSettings: [], sortSettings: [] };
    }

    // Build lookup maps for existing custom properties to preserve them
    // AG Grid's column state doesn't track our custom format/userDisplayName properties,
    // so we need to carry them over from the current gridState
    const existingFormatsByName = new Map<string, ColumnFormat | undefined>();
    const existingUserDisplayNames = new Map<string, string | undefined>();
    // A view's own header text (DisplayName). Rebuilding it from the entity field on every resize
    // or sort replaced the view's custom headers with the raw field names.
    const existingDisplayNames = new Map<string, string>();
    if (this._gridState?.columnSettings) {
      for (const col of this._gridState.columnSettings) {
        const keyLower = col.Name.toLowerCase();
        if (col.format) {
          existingFormatsByName.set(keyLower, col.format);
        }
        if (col.DisplayName) {
          existingDisplayNames.set(keyLower, col.DisplayName);
        }
        if (col.userDisplayName) {
          existingUserDisplayNames.set(keyLower, col.userDisplayName);
        }
      }
    }

    const columnSettings: ViewGridColumnSetting[] = [];
    // Collect sorted columns with their sortIndex for proper ordering
    const sortedColumns: Array<{ field: string; dir: 'asc' | 'desc'; sortIndex: number }> = [];

    for (let i = 0; i < columnState.length; i++) {
      const col = columnState[i];
      if (col.colId === ROW_NUMBER_FIELD) continue; // Skip row number column

      // Case-insensitive: `colId` originates from a colDef's `field`, which for host-supplied
      // columns is whatever the page wrote. `canonicalizeHostColumns()` normally settles that
      // before we get here, but an exact-case miss silently DROPS the column from the captured
      // state — and that state is what the grid is rebuilt from, so the column would disappear
      // entirely the first time a user resized anything. Too quiet a failure to leave to one guard.
      const field = this._entityInfo.Fields.find(f => f.Name.toLowerCase() === col.colId?.toLowerCase());

      if (field) {
        const keyLower = field.Name.toLowerCase();
        const colConfig: ViewGridColumnSetting = {
          ID: field.ID,
          Name: field.Name,
          DisplayName: existingDisplayNames.get(keyLower) ?? field.DisplayNameOrName,
          hidden: col.hide ?? false,
          width: col.width ?? undefined,
          orderIndex: i,
          ...(col.pinned === 'left' || col.pinned === 'right' ? { pinned: col.pinned } : {})
        };

        // Preserve format from existing gridState if present
        const existingFormat = existingFormatsByName.get(keyLower);
        if (existingFormat) {
          colConfig.format = existingFormat;
        }

        // Preserve userDisplayName from existing gridState if present
        const existingUserDisplayName = existingUserDisplayNames.get(keyLower);
        if (existingUserDisplayName) {
          colConfig.userDisplayName = existingUserDisplayName;
        }

        columnSettings.push(colConfig);
      }

      if (col.sort) {
        sortedColumns.push({
          field: col.colId,
          dir: col.sort as 'asc' | 'desc',
          sortIndex: col.sortIndex ?? 0
        });
      }
    }

    // Carry forward the settings for columns FIELD SECURITY hid from this user.
    //
    // This state is captured from the rendered AG Grid, and a denied column is not rendered —
    // so without this it would be missing from the captured state, that state is persisted as
    // the user's column PREFERENCE, and the column is gone permanently. It would not come back
    // when the denial was lifted, because by then the saved preference genuinely no longer
    // lists it. A temporary restriction must never be recorded as a durable preference.
    //
    // Ordering is intentionally not recomputed: the retained entries keep their previous
    // orderIndex, so restoring access puts the column back roughly where it was rather than
    // appending it to the end.
    const deniedReadFields = this.deniedReadFieldsFor(this._entityInfo);
    if (deniedReadFields.size > 0) {
      const captured = new Set(columnSettings.map(c => c.Name.toLowerCase()));
      // Prefer the settings the user already had; fall back to the column MODEL, which still
      // lists denied fields, for the case where they are saving grid state for the first time
      // while the restriction is in force and there is no prior entry to preserve.
      const priorByName = new Map<string, ViewGridColumnSetting>();
      for (const prior of this._gridState?.columnSettings ?? []) {
        priorByName.set(prior.Name.trim().toLowerCase(), prior);
      }
      // Position is resolved against the column that preceded it in the PRIOR state, not by its
      // own old orderIndex: the captured entries were renumbered by render position, so the two
      // index spaces no longer line up once a hidden column has been removed from the middle.
      // A fractional index slots the retained column back between its old neighbours; the whole
      // list is renumbered to integers afterwards.
      const capturedIndexByName = new Map(columnSettings.map((c, i) => [c.Name.toLowerCase(), i]));
      const priorOrdered = [...(this._gridState?.columnSettings ?? [])]
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

      const positionFor = (name: string): number => {
        const priorIndex = priorOrdered.findIndex(c => c.Name.trim().toLowerCase() === name);
        for (let back = priorIndex - 1; back >= 0; back--) {
          const anchor = capturedIndexByName.get(priorOrdered[back].Name.toLowerCase());
          if (anchor !== undefined) {
            return anchor + 0.5;
          }
        }
        return priorIndex >= 0 ? -0.5 : columnSettings.length;
      };

      for (const denied of deniedReadFields) {
        if (captured.has(denied)) {
          continue;
        }
        const prior = priorByName.get(denied);
        if (prior) {
          columnSettings.push({ ...prior, orderIndex: positionFor(denied) });
          continue;
        }
        const modelled = this._columns.find(c => c.field.trim().toLowerCase() === denied);
        const field = this._entityInfo.Fields.find(f => f.Name.trim().toLowerCase() === denied);
        if (modelled && field) {
          columnSettings.push({
            ID: field.ID,
            Name: field.Name,
            DisplayName: existingDisplayNames.get(denied) ?? (modelled.title || field.DisplayNameOrName),
            hidden: false,
            orderIndex: columnSettings.length
          });
        }
      }
      columnSettings.sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
      columnSettings.forEach((c, i) => { c.orderIndex = i; });
    }

    // Sort by sortIndex to maintain correct multi-sort priority order
    sortedColumns.sort((a, b) => a.sortIndex - b.sortIndex);
    const sortSettings: ViewGridSortSetting[] = sortedColumns.length > 0
      ? sortedColumns.map(s => ({ field: s.field, dir: s.dir }))
      : this.unrenderedSortSettings(columnState.map(c => c.colId));

    // Include current aggregates config in the state
    return {
      columnSettings,
      sortSettings,
      // Via the getter, so a foreign state's aggregates are not captured into THIS entity's saved
      // view. Without it one column resize makes the wrong numbers durable.
      aggregates: this.capturableAggregatesConfig
    };
  }

  /**
   * The current sort keys that have no rendered column — a view sorting by a field the grid does
   * not show, or by an expression. AG Grid's sort model cannot hold them, so a state captured from
   * the grid alone would drop the view's sort on the first resize.
   */
  private unrenderedSortSettings(renderedColIds: string[]): ViewGridSortSetting[] {
    const rendered = new Set(renderedColIds.map(id => id.toLowerCase()));
    return [...this._sortState]
      .filter(s => !rendered.has(s.field.toLowerCase()))
      .sort((a, b) => a.index - b.index)
      .map(s => ({ field: s.field, dir: s.direction }));
  }

  private normalizeSortDirection(dir: string | number | null | undefined): 'asc' | 'desc' {
    if (typeof dir === 'number') {
      return dir === 2 ? 'desc' : 'asc';
    }
    return String(dir ?? 'asc').trim().toLowerCase() === 'desc' ? 'desc' : 'asc';
  }

  private parseOrderByToSortState(orderBy: string): DataGridSortState[] {
    if (!orderBy || !orderBy.trim()) {
      return [];
    }
    const parsed: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
    for (const part of orderBy.split(',')) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const tokens = cleaned.split(/\s+/);
      const rawField = tokens[0]?.replace(/^[\["`]|[\]"`]$/g, '') ?? '';
      if (!rawField) continue;
      const dir = this.normalizeSortDirection(tokens[1] ?? 'asc');
      parsed.push({ field: rawField, direction: dir });
    }
    const valid = this.filterToSortableFields(parsed, s => s.field);
    return valid.map((s, index) => {
      const canonical = this._entityInfo?.Fields.find(f => f.Name.toLowerCase() === s.field.toLowerCase())?.Name ?? s.field;
      return { field: canonical, direction: s.direction, index };
    });
  }

  private syncSortStateFromInputs(): void {
    if (!this._entityInfo) {
      return;
    }
    if (this._gridState?.sortSettings !== undefined) {
      if (this._gridState.sortSettings.length > 0) {
        const validSorts = this.filterToSortableFields(this._gridState.sortSettings, s => s.field);
        this._sortState = validSorts.map((sortSetting, index) => {
          const canonical = this._entityInfo?.Fields.find(
            f => f.Name.toLowerCase() === sortSetting.field.toLowerCase()
          )?.Name ?? sortSetting.field;
          return {
            field: canonical,
            direction: this.normalizeSortDirection(sortSetting.dir),
            index
          };
        });
        return;
      }
      // Explicitly empty sortSettings clears prior sort unless Params.OrderBy overrides
      const orderByRaw = this.resolveOrderByParam(this._params?.OrderBy);
      this._sortState = orderByRaw.trim() ? this.parseOrderByToSortState(orderByRaw) : [];
      return;
    }

    const orderByRaw = this.resolveOrderByParam(this._params?.OrderBy);
    if (orderByRaw.trim().length > 0) {
      this._sortState = this.parseOrderByToSortState(orderByRaw);
    }
  }

  private applySortStateToGrid(): void {
    if (!this.gridApi || this.gridApi.isDestroyed()) {
      return;
    }

    const currentColumnState = this.gridApi.getColumnState();
    if (!currentColumnState) {
      return;
    }

    // Suppress sort events while we programmatically apply sort state.
    // AG Grid fires sortChanged ASYNCHRONOUSLY (via setTimeout) after applyColumnState,
    // so we must keep the flag true across the async boundary and clear it with setTimeout(0).
    this.suppressSortEvents = true;
    const isMultiSort = this._sortState.length > 1;
    const columnState = currentColumnState.map(col => {
      const colIdLower = col.colId.toLowerCase();
      const sort = this._sortState.find(s => s.field.toLowerCase() === colIdLower);
      return {
        ...col,
        sort: sort ? this.normalizeSortDirection(sort.direction) : null,
        // Match AG Grid's native header-click behavior: single-column sort uses sortIndex: null
        // (no "1" badge), multi-column sort uses numeric sortIndex (0, 1, ...).
        sortIndex: sort && isMultiSort ? sort.index : null
      };
    });
    this.gridApi.applyColumnState({
      state: columnState,
      defaultState: { sort: null, sortIndex: null }
    });
    // Clear after AG Grid's async event queue drains
    setTimeout(() => { this.suppressSortEvents = false; }, 0);
  }

  private updateSelection(): void {
    if (!this.gridApi || this._selectedKeys.length === 0) {
      this.gridApi?.deselectAll();
      return;
    }

    for (const key of this._selectedKeys) {
      const node = this.gridApi.getRowNode(key);
      if (node) {
        node.setSelected(true);
      }
    }
  }

  private updateRowSelectionState(selected?: ReadonlySet<string>): void {
    if (!selected && this._selectedKeys.length > 1 && this._rowDataMap.size > 1) {
      selected = new Set(this._selectedKeys);
    }
    for (const rowData of this._rowDataMap.values()) {
      rowData.selected = selected ? selected.has(rowData.key) : this._selectedKeys.includes(rowData.key);
    }
    this.cdr.detectChanges();
  }

  // ========================================
  // Selection Public Methods
  // ========================================

  SelectRows(keys: string[], additive: boolean = false): void {
    if (!this.gridApi) return;

    if (!additive) {
      this.gridApi.deselectAll();
    }

    for (const key of keys) {
      const node = this.gridApi.getRowNode(key);
      if (node) {
        node.setSelected(true, !additive);
      }
    }
  }

  DeselectRows(keys: string[]): void {
    if (!this.gridApi) return;

    for (const key of keys) {
      const node = this.gridApi.getRowNode(key);
      if (node) {
        node.setSelected(false);
      }
    }
  }

  SelectAll(): void {
    this.gridApi?.selectAll();
  }

  ClearSelection(): void {
    this.gridApi?.deselectAll();
  }

  GetSelectedRows(): Record<string, unknown>[] {
    return this._selectedKeys
      .map(key => this._rowDataMap.get(key)?.entity)
      .filter((e): e is Record<string, unknown> => e !== undefined);
  }

  IsRowSelected(key: string): boolean {
    return this._selectedKeys.includes(key);
  }

  /**
   * Scrolls the grid to make the specified row visible.
   * @param key The primary key of the row to scroll to
   * @param position Where to position the row: 'top', 'middle', or 'bottom'
   */
  EnsureRowVisible(key: string, position: 'top' | 'middle' | 'bottom' = 'middle'): void {
    if (!this.gridApi) return;

    const node = this.gridApi.getRowNode(key);
    if (node) {
      this.gridApi.ensureNodeVisible(node, position);
    }
  }

  // ========================================
  // Public Methods
  // ========================================

  async Refresh(): Promise<void> {
    await this.loadData(false);
  }

  // ========================================
  // User Filter
  // ========================================

  @ViewChild('userFilterPopover') private userFilterPopover?: MJFilterPopoverComponent;

  /** The Filter button shows only when the host turned it on and the grid loads its own rows. */
  get CanShowFilterButton(): boolean {
    return this._showFilterButton && !this._useExternalData && !!this._entityInfo;
  }

  private _userFilterFieldsCache: { entity: EntityInfo; filter: CompositeFilterDescriptor | null; fields: FilterFieldInfo[]; chips: AppliedFilter[] } | null = null;

  /**
   * The fields the filter builder offers — the same list the view config panel offers. Cached per
   * entity and filter so change detection hands the builder the same array.
   */
  get UserFilterFields(): FilterFieldInfo[] {
    return this.userFilterView()?.fields ?? [];
  }

  /** One chip per top-level condition of the user filter. */
  get UserFilterChips(): AppliedFilter[] {
    return this.userFilterView()?.chips ?? [];
  }

  private userFilterView(): { fields: FilterFieldInfo[]; chips: AppliedFilter[] } | null {
    const entity = this._entityInfo;
    if (!entity) return null;
    const cache = this._userFilterFieldsCache;
    if (cache && cache.entity === entity && cache.filter === this._userFilter) return cache;
    const fields = BuildFilterFields(entity, CollectFilterFieldNames(this._userFilter));
    this._userFilterFieldsCache = {
      entity,
      filter: this._userFilter,
      fields,
      chips: UserFilterChips(this._userFilter, fields, entity),
    };
    return this._userFilterFieldsCache;
  }

  /** The builder shows its own Apply button; the popover closes on apply. */
  readonly UserFilterBuilderConfig: Partial<FilterBuilderConfig> = { showApplyButton: true };

  /** Active top-level conditions in the user filter, matching the rendered chips and compiled SQL. */
  get UserFilterCount(): number {
    return this.UserFilterChips.length;
  }

  /** The filter builder's Apply: set the filter, close the popover, reload. */
  OnUserFilterApply(filter: CompositeFilterDescriptor): void {
    this.userFilterPopover?.Close();
    this.setUserFilterFromUi(filter);
  }

  /** A chip's remove button: drop that top-level condition. */
  OnUserFilterChipRemove(chip: AppliedFilter): void {
    this.setUserFilterFromUi(RemoveTopLevelCondition(this._userFilter, Number(chip.key)));
  }

  /** Clear: back to the host's scope. */
  OnUserFilterClear(): void {
    this.userFilterPopover?.Close();
    this.setUserFilterFromUi(null);
  }

  private setUserFilterFromUi(filter: CompositeFilterDescriptor | null): void {
    const next = filter?.filters?.length ? filter : null;
    if (this.sameUserFilter(next)) return;
    this._userFilter = next;
    this.UserFilterChange.emit(next);
    void this.reloadForUserFilter();
  }

  private sameUserFilter(next: CompositeFilterDescriptor | null): boolean {
    return JSON.stringify(next) === JSON.stringify(this._userFilter);
  }

  /**
   * Reloads rows and totals for a changed user filter. A load already in flight was started with
   * the old filter, so it is awaited first and then a fresh load runs.
   */
  private async reloadForUserFilter(): Promise<void> {
    this.cdr.markForCheck();
    if (!this._entityInfo || this._useExternalData) return;
    if (this._loadDataPromise) {
      try {
        await this._loadDataPromise;
      } catch {
        // The fresh load below reports its own errors.
      }
    }
    await this.loadData(false);
    void this.RefreshAggregates();
  }

  Clear(): void {
    this._allData = [];
    this._data = [];
    this.agentRowsRevision++;
    this._rowDataMap.clear();
    this._selectedKeys = [];
    this.RowData = [];
    this.totalRowCount = 0;
    this.cdr.detectChanges();
  }

  GetData(): Record<string, unknown>[] {
    return this._useExternalData ? [...this._data] : [...this._allData];
  }

  GetRowByKey(key: string): Record<string, unknown> | undefined {
    return this._rowDataMap.get(key)?.entity;
  }

  GetRowByIndex(index: number): Record<string, unknown> | undefined {
    const dataSource = this._useExternalData ? this._data : this._allData;
    return dataSource[index];
  }

  GetState(): GridState {
    return {
      columns: this._columnStates.map(c => ({
        field: c.config.field,
        width: c.computedWidth,
        visible: c.visible,
        order: c.order
      })),
      sort: [...this._sortState],
      filters: [...this._filterState],
      selection: [...this._selectedKeys]
    };
  }

  SetState(state: GridState): void {
    for (const colState of state.columns) {
      const column = this._columnStates.find(c => c.config.field === colState.field);
      if (column) {
        column.computedWidth = colState.width;
        column.visible = colState.visible;
        column.order = colState.order;
      }
    }

    this._sortState = [...state.sort];
    for (const sort of this._sortState) {
      const column = this._columnStates.find(c => c.config.field === sort.field);
      if (column) {
        column.sortDirection = sort.direction;
        column.sortIndex = sort.index;
      }
    }

    this._filterState = [...state.filters];
    this._selectedKeys = [...state.selection];
    this.updateRowSelectionState();

    this.buildAgColumnDefs();
    this.cdr.detectChanges();
  }

  ResetState(): void {
    this.initializeColumnStates();
    this._sortState = [];
    this._filterState = [];
    this.ClearSelection();
    this.buildAgColumnDefs();
    this.cdr.detectChanges();
  }

  // ========================================
  // State Persistence
  // ========================================

  private scheduleStateSave(): void {
    if (!this._stateKey) return;
    this.statesSaveSubject.next();
  }

  private async loadPersistedState(): Promise<void> {
    // TODO: Load state from User Settings entity
  }

  // ========================================
  // Toolbar Click Handlers
  // ========================================

  OnAddClick(): void {
    // Emit legacy events for backward compatibility
    this.AddRequested.emit();
    this.NewButtonClick.emit();

    // Emit navigation events based on CreateRecordMode
    if (this._entityInfo) {
      if (this._createRecordMode === 'Dialog') {
        this.NewRecordDialogRequested.emit({
          entityInfo: this._entityInfo,
          defaultValues: this._newRecordValues
        });
      } else {
        this.NewRecordTabRequested.emit({
          entityInfo: this._entityInfo,
          defaultValues: this._newRecordValues
        });
      }
    }
  }

  /** @deprecated Use {@link OnAddClick}. */
  onAddClick(): void {
    return this.OnAddClick();
  }

  OnDeleteClick(): void {
    const selectedRows = this.GetSelectedRows();
    if (selectedRows.length > 0) {
      this.DeleteRequested.emit(selectedRows);
      this.DeleteButtonClick.emit(selectedRows);
    }
  }

  /** @deprecated Use {@link OnDeleteClick}. */
  onDeleteClick(): void {
    return this.OnDeleteClick();
  }

  OnExportClick(): void {
    this.ExportRequested.emit();
    this.ExportButtonClick.emit();
    // Show the export dialog
    void this.showExportDialogForCurrentData();
  }

  /** @deprecated Use {@link OnExportClick}. */
  onExportClick(): void {
    return this.OnExportClick();
  }

  /**
   * Shows the export dialog for the full result set (falling back to the loaded page when no
   * ExportDataProvider is supplied).
   */
  private async showExportDialogForCurrentData(): Promise<void> {
    this.IsPreparingExport = true;
    this.cdr.detectChanges();
    let data: ExportData;
    try {
      data = await this.resolveExportData();
    } finally {
      this.IsPreparingExport = false;
    }
    const columns = this.GetExportColumns();
    const fileName = this.getDefaultExportFileName();

    this.ExportDialogConfig = {
      data,
      columns,
      defaultFileName: fileName,
      availableFormats: ['excel', 'csv', 'json'],
      defaultFormat: 'excel',
      showSamplingOptions: true,
      defaultSamplingMode: 'all',
      dialogTitle: `Export ${this._entityInfo?.Name || 'Data'}`
    };
    this.ShowExportDialog = true;
    this.cdr.detectChanges();
  }

  /**
   * Handle export dialog close
   */
  OnExportDialogClosed(result: ExportDialogResult): void {
    this.ShowExportDialog = false;
    this.ExportDialogConfig = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnExportDialogClosed}. */
  onExportDialogClosed(result: ExportDialogResult): void {
    return this.OnExportDialogClosed(result);
  }

  /**
   * Export grid data directly without showing dialog.
   * Use this for programmatic export with specific options.
   * @param options Export options (format, sampling, etc.)
   * @param download If true, automatically downloads the file. Default true.
   * @returns Export result with data buffer and metadata
   */
  async Export(options?: Partial<ExportOptions>, download: boolean = true): Promise<ExportResult> {
    const data = await this.resolveExportData();
    const columns = this.GetExportColumns();
    const fileName = options?.fileName || this.getDefaultExportFileName();

    const exportOptions: Partial<ExportOptions> = {
      format: 'excel',
      fileName,
      columns,
      includeHeaders: true,
      ...options
    };

    const result = await this.exportService.export(data, exportOptions);

    if (result.success && download) {
      this.exportService.downloadResult(result);
    }

    return result;
  }

  /**
   * Export to Excel format directly (convenience method)
   * @param download If true, automatically downloads the file. Default true.
   */
  async ExportToExcel(download: boolean = true): Promise<ExportResult> {
    return this.Export({ format: 'excel' }, download);
  }

  /**
   * Export to CSV format directly (convenience method)
   * @param download If true, automatically downloads the file. Default true.
   */
  async ExportToCSV(download: boolean = true): Promise<ExportResult> {
    return this.Export({ format: 'csv' }, download);
  }

  /**
   * Export to JSON format directly (convenience method)
   * @param download If true, automatically downloads the file. Default true.
   */
  async ExportToJSON(download: boolean = true): Promise<ExportResult> {
    return this.Export({ format: 'json' }, download);
  }

  /**
   * Resolves the rows to export. An explicit row selection always wins — export exactly the rows the
   * user picked (matches the Query viewer's behavior). With NO selection, the FULL result set is
   * fetched via the host's ExportDataProvider so export isn't silently capped at the current page
   * (bug C1). So: "export these" = select rows first; "export everything" = export with nothing
   * selected. If no provider is supplied or the fetch yields nothing, falls back to the loaded page.
   */
  private async resolveExportData(): Promise<ExportData> {
    const selected = this.GetSelectedRows();
    if (selected.length > 0) {
      return selected.map(row => row as Record<string, unknown>);
    }
    if (this.ExportDataProvider) {
      try {
        const allRows = await this.ExportDataProvider();
        if (allRows && allRows.length > 0) {
          return allRows.map(row => row as Record<string, unknown>);
        }
      } catch {
        // Fall through to the loaded page on any fetch failure.
      }
    }
    // rowData is already plain Record<string, unknown>[] objects - return directly
    return this.RowData.map(row => row as Record<string, unknown>);
  }

  /**
   * The columns the grid is showing, in the order it shows them, with the headers it shows. This is the
   * single source for every export path — the toolbar's Export button, {@link Export}, and hosts such as
   * the view workspace — so an export always matches the screen. It reads the rendered AG Grid columns
   * rather than the host-declared `Columns` or a saved grid state, because either of those can differ
   * from the screen in order, visibility or header text. Before the grid has rendered, it falls back to
   * the column definitions it is about to render.
   */
  public GetExportColumns(): ExportColumn[] {
    const displayed = this.gridApi?.getAllDisplayedColumns() ?? [];
    const defs = displayed.length > 0
      ? displayed.map(c => c.getColDef())
      : this.AgColumnDefs.filter(d => !d.hide);

    // No `width`: ExportColumn.width is in characters, while grid widths are pixels, so passing them
    // made a 150px column 150 characters wide. Left unset, the Excel exporter auto-fits each column.
    return defs
      .filter(def => this.isExportableColumn(def))
      .map(def => {
        const colField = def.field as string;
        // Case-insensitive, matching how col defs and auto-width resolve a host's field name.
        const field = this._entityInfo?.Fields.find(f => f.Name.toLowerCase() === colField.toLowerCase());
        return {
          // The entity's spelling, because `name` is the KEY the export engine reads each row by
          // (`row[col.name]`) and rows are keyed from entity metadata. The host's spelling here
          // exported a correctly-headed column of blank cells.
          name: field?.Name ?? colField,
          displayName: def.headerName || field?.DisplayNameOrName || colField,
          dataType: ExportColumnTypeForSQLType(field?.Type)
        };
      });
  }

  /** A data column: not the layout filler, not the row-number column, and bound to a field. */
  private isExportableColumn(def: ColDef): boolean {
    return !!def.field && def.field !== ROW_NUMBER_FIELD && def.colId !== FILLER_COLUMN_ID;
  }

  /**
   * Generate default file name for export
   */
  private getDefaultExportFileName(): string {
    const entityName = this._entityInfo?.Name || 'export';
    const timestamp = new Date().toISOString().slice(0, 10);
    return `${entityName}_${timestamp}`;
  }

  OnRefreshClick(): void {
    this.RefreshButtonClick.emit();
    this.Refresh();
  }

  /** @deprecated Use {@link OnRefreshClick}. */
  onRefreshClick(): void {
    return this.OnRefreshClick();
  }

  OnCompareClick(): void {
    const selectedRows = this.GetSelectedRows();
    if (selectedRows.length >= 2) {
      // Emit legacy event for backward compatibility
      this.CompareButtonClick.emit(selectedRows);

      // Emit new structured event for Explorer dialogs
      if (this._entityInfo) {
        this.CompareRecordsRequested.emit({
          entityInfo: this._entityInfo,
          records: selectedRows
        });
      }
    }
  }

  /** @deprecated Use {@link OnCompareClick}. */
  onCompareClick(): void {
    return this.OnCompareClick();
  }

  OnMergeClick(): void {
    const selectedRows = this.GetSelectedRows();
    if (selectedRows.length >= 2) {
      // Emit legacy event for backward compatibility
      this.MergeButtonClick.emit(selectedRows);

      // Emit new structured event for Explorer dialogs
      if (this._entityInfo) {
        this.MergeRecordsRequested.emit({
          entityInfo: this._entityInfo,
          records: selectedRows
        });
      }
    }
  }

  /** @deprecated Use {@link OnMergeClick}. */
  onMergeClick(): void {
    return this.OnMergeClick();
  }

  async OnAddToListClick(): Promise<void> {
    if (this.IsPreparingAddToList) return;
    const selected = this.GetSelectedRows();
    // A selection that no longer resolves to loaded rows must never turn into Add All.
    if (!selected.length && this.HasSelection) return;
    const entity = this._entityInfo;
    // An explicit selection or either existing output requires complete rows. Only the built-in
    // dialog opts in to a narrow fetch, and it still waits for confirmation before writing.
    const dialogProvider = this.ListDialogRequested.observed && this.ListDataProvider;
    const useProjection = !selected.length && !!dialogProvider &&
      !this.AddToListButtonClick.observed && !this.AddToListRequested.observed;
    const fetchRows = dialogProvider ? () => dialogProvider(useProjection) : this.ExportDataProvider;
    const rows = selected.length || !fetchRows ? selected : await this.fetchRowsForList(fetchRows);
    if (this.destroyed || !rows.length || entity !== this._entityInfo) return;

    if (!useProjection) {
      this.AddToListButtonClick.emit(rows);
      if (entity) {
        this.AddToListRequested.emit({
          entityInfo: entity,
          records: rows,
          recordIds: rows.map(row => CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment()).filter(Boolean)
        });
      }
    }
    if (entity) {
      this.ListDialogRequested.emit({ Entity: entity, Records: rows, Projected: useProjection });
    }
  }

  private async fetchRowsForList(fetchRows: () => Promise<ViewingRecord[]>): Promise<ViewingRecord[]> {
    this.IsPreparingAddToList = true;
    this.cdr.detectChanges();
    try {
      return await fetchRows();
    } catch {
      if (!this.destroyed) {
        MJNotificationService.Instance?.CreateSimpleNotification(
          'Unable to load all matching records with their complete keys. No records were added.', 'error', 6000
        );
      }
      return [];
    } finally {
      this.IsPreparingAddToList = false;
      if (!this.destroyed) this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnAddToListClick}. */
  async onAddToListClick(): Promise<void> {
    return this.OnAddToListClick();
  }

  OnDuplicateSearchClick(): void {
    const selectedRows = this.GetSelectedRows();
    if (selectedRows.length >= 2) {
      // Emit legacy event for backward compatibility
      this.DuplicateSearchButtonClick.emit(selectedRows);

      // Emit new structured event for Explorer dialogs
      if (this._entityInfo) {
        this.DuplicateSearchRequested.emit({
          entityInfo: this._entityInfo,
          records: selectedRows
        });
      }
    }
  }

  /** @deprecated Use {@link OnDuplicateSearchClick}. */
  onDuplicateSearchClick(): void {
    return this.OnDuplicateSearchClick();
  }

  OnCommunicationClick(): void {
    const selectedRows = this.GetSelectedRows();
    if (selectedRows.length > 0) {
      // Emit legacy event for backward compatibility
      this.CommunicationButtonClick.emit(selectedRows);

      // Emit new structured event for Explorer dialogs
      if (this._entityInfo) {
        this.CommunicationRequested.emit({
          entityInfo: this._entityInfo,
          records: selectedRows,
          viewParams: this._params
        });
      }
    }
  }

  /** @deprecated Use {@link OnCommunicationClick}. */
  onCommunicationClick(): void {
    return this.OnCommunicationClick();
  }

  /**
   * "Manage Columns" / column-chooser toolbar affordance. The grid is generic and doesn't own a
   * column-management UI, so it raises {@link ManageColumnsRequested} for its host to handle —
   * in the entity-viewer/workspace this opens the view's config panel (Columns tab), the canonical
   * column editor backed by `UserView.GridState`. Hosts that embed the grid standalone can handle
   * this to surface their own column UI.
   */
  OnColumnChooserClick(): void {
    this.ManageColumnsRequested.emit();
  }

  /** @deprecated Use {@link OnColumnChooserClick}. */
  onColumnChooserClick(): void {
    return this.OnColumnChooserClick();
  }

  /**
   * The runtime-UX driver currently mounted over the grid (e.g. the Record Process bulk-update runner),
   * or null when none. Set when an action whose invocation names a `RuntimeUXDriverClass` is clicked.
   */
  public ActiveRuntimeDriver: { DriverClass: string; Context: EntityActionUXContext } | null = null;

  /**
   * Handles entity action click from the overflow menu. When the action names a runtime-UX driver, the
   * grid mounts that interactive driver in-place (no parent wiring required); otherwise it emits
   * `EntityActionRequested` for the host to invoke the action the classic way.
   */
  OnEntityActionClick(action: EntityActionConfig): void {
    if (!this._entityInfo) return;

    if (action.runtimeUXDriverClass) {
      this.mountRuntimeDriver(action);
      return;
    }

    this.EntityActionRequested.emit({
      entityInfo: this._entityInfo,
      action,
      selectedRecords: this.GetSelectedRows()
    });
  }

  /** @deprecated Use {@link OnEntityActionClick}. */
  onEntityActionClick(action: EntityActionConfig): void {
    return this.OnEntityActionClick(action);
  }

  /** Builds the driver context from the current entity + selection and mounts the named driver. */
  private mountRuntimeDriver(action: EntityActionConfig): void {
    const entity = this._entityInfo!;
    // The grid's entity is arbitrary (any key column name, possibly composite), so each selected row's
    // identity is its full primary key in the compact record-id form the record-process engine reads
    // back with CompositeKey.FromURLSegment — a bare value for single-column keys, `F1|v1||F2|v2` otherwise.
    const selectedRecordIDs = this.GetSelectedRows()
      .map(r => CompositeKey.FromEntityRecord(entity, r).ToCompactURLSegment())
      .filter(id => id.length > 0);
    this.ActiveRuntimeDriver = {
      DriverClass: action.runtimeUXDriverClass!,
      Context: {
        EntityInfo: entity,
        ScopeKind: 'records',
        SelectedRecordIDs: selectedRecordIDs,
        Config: action.metadata ?? {},
        Provider: this.ProviderToUse,
        ContextUser: this.ProviderToUse?.CurrentUser,
        ActionLabel: action.name
      }
    };
  }

  /** The mounted driver finished — refresh the grid when it changed data, then unmount. */
  async OnRuntimeDriverCompleted(result: EntityActionUXResult): Promise<void> {
    this.ActiveRuntimeDriver = null;
    if (result?.RefreshData) {
      await this.Refresh();
    }
  }

  /** The user dismissed the mounted driver without applying — just unmount. */
  OnRuntimeDriverCancelled(): void {
    this.ActiveRuntimeDriver = null;
  }

  /**
   * Checks if an entity action is currently enabled based on selection requirements
   */
  IsEntityActionEnabled(action: EntityActionConfig): boolean {
    if (!action.requiresSelection) return true;

    const selectedCount = this._selectedKeys.length;
    if (selectedCount === 0) return false;

    if (action.minSelectedRecords && selectedCount < action.minSelectedRecords) return false;
    if (action.maxSelectedRecords && selectedCount > action.maxSelectedRecords) return false;

    return true;
  }

  /** @deprecated Use {@link IsEntityActionEnabled}. */
  isEntityActionEnabled(action: EntityActionConfig): boolean {
    return this.IsEntityActionEnabled(action);
  }

  // ========================================
  // Overflow Menu Methods
  // ========================================

  ToggleOverflowMenu(): void {
    if (this.ShowExcelMenu) {
      this.CloseExcelMenu();
    }
    this.ShowOverflowMenu = !this.ShowOverflowMenu;
    this.cdr.detectChanges();

    // Add click outside listener when menu is open
    if (this.ShowOverflowMenu) {
      setTimeout(() => {
        document.addEventListener('click', this.handleOutsideClick);
      }, 0);
    } else {
      document.removeEventListener('click', this.handleOutsideClick);
    }
  }

  /** @deprecated Use {@link ToggleOverflowMenu}. */
  toggleOverflowMenu(): void {
    return this.ToggleOverflowMenu();
  }

  CloseOverflowMenu(): void {
    this.ShowOverflowMenu = false;
    document.removeEventListener('click', this.handleOutsideClick);
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link CloseOverflowMenu}. */
  closeOverflowMenu(): void {
    return this.CloseOverflowMenu();
  }

  private handleOutsideClick = (): void => {
    this.CloseOverflowMenu();
  };

  // Overflow menu visibility helpers
  get HasOverflowMenuItems(): boolean {
    return this.ShowExportInOverflow ||
           this.ShowColumnChooserInOverflow ||
           (this._showEntityActionButtons && this._entityActions.length > 0) ||
           this.HasSelectionDependentOverflowActions;
  }

  /** @deprecated Use {@link HasOverflowMenuItems}. */
  get hasOverflowMenuItems(): boolean {
    return this.HasOverflowMenuItems;
  }

  get ShowExportInOverflow(): boolean {
    // Export is in overflow when it's not shown as a primary button
    return !this.ShowExportButton && !!this.ToolbarConfig.showExport;
  }

  /** @deprecated Use {@link ShowExportInOverflow}. */
  get showExportInOverflow(): boolean {
    return this.ShowExportInOverflow;
  }

  get ShowColumnChooserInOverflow(): boolean {
    return this.AllowColumnToggle && !this.ToolbarConfig.showColumnChooser;
  }

  /** @deprecated Use {@link ShowColumnChooserInOverflow}. */
  get showColumnChooserInOverflow(): boolean {
    return this.ShowColumnChooserInOverflow;
  }

  get HasSelectionDependentOverflowActions(): boolean {
    return this.ShowCommunicationInOverflow;
  }

  /** @deprecated Use {@link HasSelectionDependentOverflowActions}. */
  get hasSelectionDependentOverflowActions(): boolean {
    return this.HasSelectionDependentOverflowActions;
  }

  get ShowCommunicationInOverflow(): boolean {
    // Communication is in overflow when it's not shown as a primary button
    return !this.ShowCommunicationButton && this.HasSelection && this.EntitySupportsCommunication;
  }

  /** @deprecated Use {@link ShowCommunicationInOverflow}. */
  get showCommunicationInOverflow(): boolean {
    return this.ShowCommunicationInOverflow;
  }

  // ========================================
  // Toolbar Button State Helpers
  // ========================================

  get HasSelection(): boolean {
    return this._selectedKeys.length > 0;
  }

  get HasMultipleSelection(): boolean {
    return this._selectedKeys.length >= 2;
  }

  // ========================================
  // CSS Helpers
  // ========================================

  get GridContainerClasses(): string[] {
    const classes = ['mj-grid-container'];
    classes.push(`grid-lines-${this._gridLines}`);
    if (this._striped) classes.push('grid-striped');

    // Add visual config classes
    const vc = this.EffectiveVisualConfig;
    classes.push(`header-style-${vc.headerStyle}`);
    if (vc.headerShadow) classes.push('header-shadow');
    if (vc.alternateRows) classes.push(`alternate-rows-${vc.alternateRowContrast}`);
    if (vc.hoverTransitions) classes.push('hover-transitions');
    classes.push(`cell-padding-${vc.cellPadding}`);
    if (vc.checkboxStyle !== 'default') classes.push(`checkbox-style-${vc.checkboxStyle}`);

    return classes;
  }

  /** @deprecated Use {@link GridContainerClasses}. */
  get gridContainerClasses(): string[] {
    return this.GridContainerClasses;
  }

  /**
   * Apply visual configuration by setting CSS custom properties
   */
  private applyVisualConfig(): void {
    const vc = this.EffectiveVisualConfig;
    const el = this.elementRef.nativeElement;

    // Set CSS custom properties for dynamic values
    if (vc.headerBackground) {
      el.style.setProperty('--grid-header-bg', vc.headerBackground);
    }
    if (vc.headerTextColor) {
      el.style.setProperty('--grid-header-text', vc.headerTextColor);
    }
    if (vc.selectionIndicatorColor) {
      el.style.setProperty('--grid-selection-indicator-color', vc.selectionIndicatorColor);
    }
    if (vc.selectionIndicatorWidth) {
      el.style.setProperty('--grid-selection-indicator-width', `${vc.selectionIndicatorWidth}px`);
    }
    if (vc.selectionBackground) {
      el.style.setProperty('--grid-row-selected-bg', vc.selectionBackground);
    }
    if (vc.checkboxColor) {
      el.style.setProperty('--grid-checkbox-color', vc.checkboxColor);
    }
    if (vc.borderRadius !== undefined) {
      el.style.setProperty('--grid-border-radius', `${vc.borderRadius}px`);
    }
    if (vc.accentColor) {
      el.style.setProperty('--grid-accent-color', vc.accentColor);
      el.style.setProperty('--grid-sort-indicator-color', vc.accentColor);
    }
    if (vc.hoverTransitionDuration) {
      el.style.setProperty('--grid-hover-transition', `${vc.hoverTransitionDuration}ms`);
    }

    // Rebuild column defs if formatting options changed
    if (this._entityInfo) {
      this.buildAgColumnDefs();
    }
  }

  get GridHeightStyle(): string {
    if (typeof this._height === 'number') {
      return `${this._height}px`;
    }
    return this._height === 'auto' ? '100%' : 'fit-content';
  }

  /** @deprecated Use {@link GridHeightStyle}. */
  get gridHeightStyle(): string {
    return this.GridHeightStyle;
  }

  // ========================================
  // Toolbar Button Helpers
  // ========================================

  IsButtonVisible(button: GridToolbarButton): boolean {
    if (button.visible === undefined) return true;
    if (typeof button.visible === 'boolean') return button.visible;
    if (typeof button.visible === 'function') return button.visible();
    return true;
  }

  /** @deprecated Use {@link IsButtonVisible}. */
  isButtonVisible(button: GridToolbarButton): boolean {
    return this.IsButtonVisible(button);
  }

  IsButtonDisabled(button: GridToolbarButton): boolean {
    if (button.disabled === undefined) return false;
    if (typeof button.disabled === 'boolean') return button.disabled;
    if (typeof button.disabled === 'function') return button.disabled();
    return false;
  }

  /** @deprecated Use {@link IsButtonDisabled}. */
  isButtonDisabled(button: GridToolbarButton): boolean {
    return this.IsButtonDisabled(button);
  }

  OnToolbarButtonClick(button: GridToolbarButton): void {
    if (button.onClick) {
      button.onClick();
    }
  }

  /** @deprecated Use {@link OnToolbarButtonClick}. */
  onToolbarButtonClick(button: GridToolbarButton): void {
    return this.OnToolbarButtonClick(button);
  }

  // ========================================
  // Public Getters
  // ========================================

  private _visibleRowsCache: GridRowData[] = [];
  private _visibleRowsKey = '';
  private _visibleColumnStatesCache: ColumnRuntimeState[] = [];
  private _visibleColumnStatesKey = '';

  /**
   * Returns the currently loaded grid rows.
   * Memoized on map size and boundary keys so repeated change-detection checks reuse the same array instance.
   */
  get VisibleRows(): GridRowData[] {
    const size = this._rowDataMap.size;
    if (size === 0) {
      return this._visibleRowsCache.length === 0 ? this._visibleRowsCache : (this._visibleRowsCache = []);
    }
    let firstKey = '';
    let lastKey = '';
    for (const k of this._rowDataMap.keys()) {
      if (!firstKey) firstKey = k;
      lastKey = k;
    }
    const key = `${size}:${firstKey}:${lastKey}`;
    if (key !== this._visibleRowsKey || this._visibleRowsCache.length !== size) {
      this._visibleRowsKey = key;
      this._visibleRowsCache = Array.from(this._rowDataMap.values());
    }
    return this._visibleRowsCache;
  }

  /**
   * Returns visible column runtime states sorted by display order.
   * Memoized on column visibility and order signature to prevent per-CD array allocation and sorting.
   */
  get VisibleColumnStates(): ColumnRuntimeState[] {
    const key = this._columnStates.map(c => `${c.config.field}:${c.visible ? 1 : 0}:${c.order}`).join('|');
    if (key !== this._visibleColumnStatesKey) {
      this._visibleColumnStatesKey = key;
      this._visibleColumnStatesCache = this._columnStates
        .filter(c => c.visible)
        .sort((a, b) => a.order - b.order);
    }
    return this._visibleColumnStatesCache;
  }

  // ========================================
  // Inline Edit, Keyboard Nav, Context Menu & Bulk Edit State
  // ========================================

  private fieldEditCache: EntityFieldEditEligibilityCache | null = null;
  private isApplyingConflictReload = false;

  public ContextMenuVisible = false;
  public ContextMenuMode: GridContextMenuMode = 'cell';
  public ContextMenuX = 0;
  public ContextMenuY = 0;
  public ContextMenuFieldName = '';
  public ContextMenuHeaderLabel = '';
  public ContextMenuCellValue: unknown = null;
  public ContextMenuDisplayValue = '';
  public ContextMenuCanEditCell = false;
  public ContextMenuEditDisabledReason = '';
  public ContextMenuCurrentPin: 'left' | 'right' | null = null;
  public ContextMenuRowIndex: number | null = null;
  public ContextMenuRowData: Record<string, unknown> | null = null;

  public ShowBulkEditDialog = false;
  public PendingConcurrencyConflict: {
    rowNode: IRowNode | null | undefined;
    rowSnapshot: Record<string, unknown>;
    conflictingFields: string[];
    message: string;
  } | null = null;

  public get IsInlineEditActive(): boolean {
    return this._enableInlineEdit || this._editMode !== 'none';
  }

  public get SelectedRowCount(): number {
    return this._selectedKeys.length;
  }

  public get SelectedRowDataForBulk(): Record<string, unknown>[] {
    return this.GetSelectedRows();
  }

  public get CanBulkEditRecords(): boolean {
    const user = this.ProviderToUse?.CurrentUser;
    if (!this._entityInfo || !user || !this._entityInfo.AllowUpdateAPI) {
      return false;
    }
    return Boolean(this._entityInfo.GetUserPermisions(user).CanUpdate);
  }

  public get CanBulkDeleteRecords(): boolean {
    const user = this.ProviderToUse?.CurrentUser;
    if (!this._entityInfo || !user || !this._entityInfo.AllowDeleteAPI) {
      return false;
    }
    return Boolean(this._entityInfo.GetUserPermisions(user).CanDelete);
  }

  public get MutationProvider(): (GridMutationProvider & IMetadataProvider) | null {
    return (this.ProviderToUse as (GridMutationProvider & IMetadataProvider) | null) ?? null;
  }

  public get CurrentGridUser() {
    return this.ProviderToUse?.CurrentUser ?? null;
  }

  private ensureFieldEditEligibilityCache(): EntityFieldEditEligibilityCache | null {
    const user = this.ProviderToUse?.CurrentUser;
    if (!this._entityInfo || !user) {
      return null;
    }
    if (!IsEligibilityCacheValidFor(this.fieldEditCache, this._entityInfo, user)) {
      this.fieldEditCache = BuildEntityFieldEditEligibilityCache(this._entityInfo, user);
    }
    return this.fieldEditCache;
  }

  /**
   * Evaluates in O(1) whether `fieldName` is editable for the cached `(entityInfo, user)` session.
   */
  public IsGridFieldEditable(fieldName: string): boolean {
    if (!this.IsInlineEditActive || !fieldName) {
      return false;
    }
    const cache = this.ensureFieldEditEligibilityCache();
    if (!cache) {
      return false;
    }
    return CanInlineEditField(cache, fieldName).editable;
  }

  private applyInlineEditToColumnDefs(colDefs: ColDef[]): void {
    if (!this._entityInfo) {
      return;
    }
    const fieldByLower = new Map<string, EntityFieldInfo>();
    for (const field of this._entityInfo.Fields) {
      fieldByLower.set(field.Name.trim().toLowerCase(), field);
    }

    for (const colDef of colDefs) {
      if (!colDef.field || colDef.field === ROW_NUMBER_FIELD || colDef.colId === FILLER_COLUMN_ID) {
        continue;
      }
      const fieldName = colDef.field;
      const fieldInfo = fieldByLower.get(fieldName.trim().toLowerCase());
      colDef.editable = () => this.IsGridFieldEditable(fieldName);

      if (fieldInfo && fieldInfo.RelatedEntity && !fieldInfo.IsVirtual) {
        colDef.cellEditor = MjGridFkCellEditorComponent;
        colDef.cellEditorPopup = true;
        colDef.cellEditorParams = {
          relatedEntityName: fieldInfo.RelatedEntity,
          provider: this.ProviderToUse,
        };
      }
    }
  }

  public OnAgCellKeyDown(event: CellKeyDownEvent | FullWidthCellKeyDownEvent): void {
    const keyboardEvent = event.event as KeyboardEvent | undefined;
    if (!keyboardEvent || !('column' in event)) {
      return;
    }

    const target = keyboardEvent.target as HTMLElement | null;
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
      if (keyboardEvent.key === 'Escape') {
        event.api.stopEditing(true);
      }
      return;
    }

    const colId = event.column.getColId();
    const rowIndex = event.rowIndex;

    if (keyboardEvent.key === 'Escape') {
      event.api.stopEditing(true);
      return;
    }

    if ((keyboardEvent.metaKey || keyboardEvent.ctrlKey) && keyboardEvent.key.toLowerCase() === 'c') {
      const valueText = event.value == null ? '' : String(event.value);
      if (valueText && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(valueText);
      }
      return;
    }

    if (keyboardEvent.key === 'Enter' || keyboardEvent.key === 'F2') {
      if (target?.closest('.cell-fk-link')) {
        return;
      }
      const fieldName = event.colDef.field ?? colId;
      if (rowIndex != null && this.IsGridFieldEditable(fieldName)) {
        keyboardEvent.preventDefault();
        event.api.startEditingCell({ rowIndex, colKey: colId });
      }
      return;
    }

    if (
      !keyboardEvent.metaKey &&
      !keyboardEvent.ctrlKey &&
      !keyboardEvent.altKey &&
      (keyboardEvent.key === 'j' || keyboardEvent.key === 'k') &&
      rowIndex != null
    ) {
      const totalRows = event.api.getDisplayedRowCount();
      if (totalRows <= 0) {
        return;
      }
      const nextRow = keyboardEvent.key === 'j'
        ? Math.min(totalRows - 1, rowIndex + 1)
        : Math.max(0, rowIndex - 1);
      keyboardEvent.preventDefault();
      event.api.setFocusedCell(nextRow, colId);
      event.api.ensureIndexVisible(nextRow);
    }
  }

  public async OnAgCellValueChanged(event: CellValueChangedEvent): Promise<void> {
    if (this.isApplyingConflictReload || !this._entityInfo) {
      return;
    }

    const user = this.ProviderToUse?.CurrentUser;
    const fieldName = event.colDef.field;
    if (!user || !fieldName || !event.data) {
      return;
    }

    const rowData = event.data as Record<string, unknown>;
    const result = await SaveInlineCellEdit({
      entityInfo: this._entityInfo,
      user,
      provider: this.MutationProvider,
      eligibilityCache: this.ensureFieldEditEligibilityCache(),
      rowSnapshot: rowData,
      fieldName,
      newValue: event.newValue,
      originalValue: event.oldValue,
    });

    if (result.code === 'NO_CHANGE') {
      return;
    }

    if (result.success) {
      if (result.updatedRowData) {
        Object.assign(rowData, result.updatedRowData);
      }
      if (event.node) {
        event.api.refreshCells({ rowNodes: [event.node], force: true });
      }
      MJNotificationService.Instance.CreateSimpleNotification(`Saved ${fieldName}`, 'success', 2500);
      return;
    }

    // Roll back failed cell change locally
    rowData[fieldName] = result.rollbackValue;
    if (event.node) {
      event.api.refreshCells({ rowNodes: [event.node], force: true });
    }

    if (result.code === 'CONCURRENCY_CONFLICT') {
      this.PendingConcurrencyConflict = {
        rowNode: event.node,
        rowSnapshot: rowData,
        conflictingFields: result.conflictingFields ?? [fieldName],
        message: result.errorMessage ?? 'This record was modified by another user.',
      };
      this.cdr.markForCheck();
      return;
    }

    MJNotificationService.Instance.CreateSimpleNotification(
      result.errorMessage || `Could not save "${fieldName}".`,
      'error',
      5000
    );
  }

  public async OnReloadConflictingRow(): Promise<void> {
    const conflict = this.PendingConcurrencyConflict;
    const user = this.ProviderToUse?.CurrentUser;
    if (!conflict || !this._entityInfo || !user) {
      return;
    }

    this.isApplyingConflictReload = true;
    try {
      const reloaded = await ReloadLatestEntityRow(
        this._entityInfo,
        this.MutationProvider,
        conflict.rowSnapshot,
        user
      );
      if (reloaded.success && reloaded.rowData) {
        Object.assign(conflict.rowSnapshot, reloaded.rowData);
        if (conflict.rowNode && this.gridApi) {
          this.gridApi.refreshCells({ rowNodes: [conflict.rowNode], force: true });
        }
        this.PendingConcurrencyConflict = null;
        MJNotificationService.Instance.CreateSimpleNotification('Reloaded latest record values.', 'info', 2500);
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          reloaded.errorMessage || 'Failed to reload latest record.',
          'error',
          4000
        );
      }
    } finally {
      this.isApplyingConflictReload = false;
      this.cdr.markForCheck();
    }
  }

  public OnDismissConcurrencyConflict(): void {
    this.PendingConcurrencyConflict = null;
    this.cdr.markForCheck();
  }

  public OnAgCellContextMenu(event: CellContextMenuEvent): void {
    const mouseEvent = event.event as MouseEvent | undefined;
    if (mouseEvent) {
      mouseEvent.preventDefault();
    }

    const fieldName = event.colDef.field ?? '';
    if (!fieldName || fieldName === ROW_NUMBER_FIELD || event.colDef.colId === FILLER_COLUMN_ID) {
      return;
    }

    const cache = this.ensureFieldEditEligibilityCache();
    let canEdit = false;
    let disabledReason = 'Inline editing disabled';
    if (this.IsInlineEditActive && cache) {
      const eligibility = CanInlineEditField(cache, fieldName);
      canEdit = eligibility.editable;
      disabledReason = eligibility.reason ? DescribeFieldReadonlyReason(fieldName, eligibility.reason) : '';
    }

    this.ContextMenuMode = 'cell';
    this.ContextMenuX = mouseEvent?.clientX ?? 0;
    this.ContextMenuY = mouseEvent?.clientY ?? 0;
    this.ContextMenuFieldName = fieldName;
    this.ContextMenuHeaderLabel = event.colDef.headerName ?? fieldName;
    this.ContextMenuCellValue = event.value;
    this.ContextMenuDisplayValue = event.value == null ? '' : String(event.value);
    this.ContextMenuCanEditCell = canEdit;
    this.ContextMenuEditDisabledReason = disabledReason;
    this.ContextMenuCurrentPin = null;
    this.ContextMenuRowIndex = event.rowIndex ?? null;
    this.ContextMenuRowData = (event.data as Record<string, unknown>) ?? null;
    this.ContextMenuVisible = true;
    this.cdr.markForCheck();
  }

  public OnGridContainerContextMenu(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    const headerCell = target?.closest('.ag-header-cell') as HTMLElement | null;
    if (!headerCell) {
      return;
    }

    const colId = headerCell.getAttribute('col-id');
    if (!colId || colId === ROW_NUMBER_FIELD || colId === FILLER_COLUMN_ID) {
      return;
    }

    event.preventDefault();
    const colState = this.gridApi?.getColumnState()?.find(c => c.colId === colId);
    const currentPin: 'left' | 'right' | null =
      colState?.pinned === 'left' || colState?.pinned === 'right'
        ? colState.pinned
        : this.resolvePinnedSideForField(colId, this.resolveFallbackPinForField(colId));

    this.ContextMenuMode = 'header';
    this.ContextMenuX = event.clientX;
    this.ContextMenuY = event.clientY;
    this.ContextMenuFieldName = colId;
    this.ContextMenuHeaderLabel = colId;
    this.ContextMenuCellValue = null;
    this.ContextMenuDisplayValue = '';
    this.ContextMenuCanEditCell = false;
    this.ContextMenuEditDisabledReason = '';
    this.ContextMenuCurrentPin = currentPin;
    this.ContextMenuRowIndex = null;
    this.ContextMenuRowData = null;
    this.ContextMenuVisible = true;
    this.cdr.markForCheck();
  }

  public OnContextMenuClosed(): void {
    this.ContextMenuVisible = false;
    this.cdr.markForCheck();
  }

  public OnContextMenuAction(e: GridContextMenuActionEvent): void {
    switch (e.action) {
      case 'edit-cell':
        if (this.ContextMenuRowIndex != null && e.fieldName) {
          this.gridApi?.startEditingCell({ rowIndex: this.ContextMenuRowIndex, colKey: e.fieldName });
        }
        break;
      case 'copy-value': {
        const textVal = e.displayValue || (e.cellValue == null ? '' : String(e.cellValue));
        if (textVal && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(textVal);
        }
        break;
      }
      case 'quick-filter':
        this.FilterText = e.cellValue == null ? '' : String(e.cellValue);
        this.cdr.markForCheck();
        break;
      case 'exclude-value':
        if (this.gridApi && e.fieldName) {
          const val = e.cellValue == null ? '' : String(e.cellValue);
          void this.gridApi.setColumnFilterModel(e.fieldName, {
            filterType: 'text',
            type: 'notEqual',
            filter: val,
          }).then(() => this.gridApi?.onFilterChanged());
        }
        break;
      case 'open-record':
        if (this.ContextMenuRowData && this._entityInfo) {
          const ck = CompositeKey.FromEntityRecord(this._entityInfo, this.ContextMenuRowData);
          this.NavigationRequested.emit({
            entityInfo: this._entityInfo,
            record: this.ContextMenuRowData,
            compositeKey: ck.ToConcatenatedString(),
          });
        }
        break;
      case 'sort-asc':
      case 'sort-desc':
      case 'clear-sort':
        if (this.gridApi && e.fieldName) {
          const sortDir = e.action === 'sort-asc' ? 'asc' : e.action === 'sort-desc' ? 'desc' : null;
          this.applyUserInitiatedSort(e.fieldName, sortDir);
        }
        break;
      case 'pin-left':
      case 'pin-right':
      case 'unpin':
        if (this.gridApi && e.fieldName) {
          const pinned = e.action === 'pin-left' ? 'left' : e.action === 'pin-right' ? 'right' : null;
          this.applyHeaderContextMenuPin(e.fieldName, pinned);
        }
        break;
      case 'autosize-column':
        if (this.gridApi && e.fieldName) {
          this.gridApi.autoSizeColumns([e.fieldName]);
        }
        break;
      case 'autosize-all':
        this.gridApi?.autoSizeAllColumns();
        break;
      case 'hide-column':
        if (this.gridApi && e.fieldName) {
          this.gridApi.setColumnsVisible([e.fieldName], false);
          this._isGridStateDirty = true;
          this.emitGridStateChanged('columns');
        }
        break;
    }
  }

  public OnOpenBulkEditDialog(): void {
    this.ShowBulkEditDialog = true;
    this.cdr.markForCheck();
  }

  public OnBulkEditCancelled(): void {
    this.ShowBulkEditDialog = false;
    this.cdr.markForCheck();
  }

  public async OnBulkEditCompleted(result: BulkExecuteFieldRulesOutput | BulkFieldEditResult): Promise<void> {
    this.ShowBulkEditDialog = false;
    this.cdr.markForCheck();
    const updatedCount = 'UpdatedCount' in result ? result.UpdatedCount : result.updatedCount;
    MJNotificationService.Instance?.CreateSimpleNotification(
      `Updated ${updatedCount} ${updatedCount === 1 ? 'record' : 'records'}.`,
      'success',
      3500
    );
    const hasPagination = Boolean(this.gridApi && !this.gridApi.isDestroyed() && this.gridApi.getGridOption('pagination'));
    const prevPage = hasPagination && this.gridApi ? this.gridApi.paginationGetCurrentPage() : null;
    const viewport = this.elementRef.nativeElement.querySelector('.ag-body-viewport') as HTMLElement | null;
    const prevScrollTop = viewport ? viewport.scrollTop : 0;

    await this.Refresh();

    if (this.gridApi && !this.gridApi.isDestroyed()) {
      if (prevPage !== null && prevPage > 0 && this.gridApi.getGridOption('pagination')) {
        const totalPages = Math.max(1, this.gridApi.paginationGetTotalPages());
        const clampedPage = Math.min(prevPage, totalPages - 1);
        if (clampedPage > 0) {
          this.gridApi.paginationGoToPage(clampedPage);
        }
      }
      if (prevScrollTop > 0) {
        const restoreScroll = (): void => {
          if (!this.gridApi || this.gridApi.isDestroyed()) {
            return;
          }
          const nextViewport = this.elementRef.nativeElement.querySelector('.ag-body-viewport') as HTMLElement | null;
          if (nextViewport) {
            nextViewport.scrollTop = prevScrollTop;
          }
        };
        restoreScroll();
        queueMicrotask(restoreScroll);
      }
    }
  }

  public OnClearBulkSelection(): void {
    this.gridApi?.deselectAll();
    this._selectedKeys = [];
    this.SelectionChange.emit([]);
    this.cdr.markForCheck();
  }

  // ========================================
  // Column Pinning Wiring
  // ========================================

  private computePinSignature(): string {
    const left = this._pinnedLeftFields.map(f => f.trim().toLowerCase()).join(',');
    const right = this._pinnedRightFields.map(f => f.trim().toLowerCase()).join(',');
    return `${left}|${right}`;
  }

  private syncPinningIfChanged(): void {
    const signature = this.computePinSignature();
    if (signature === this.lastAppliedPinSignature) {
      return;
    }
    this.lastAppliedPinSignature = signature;
    if (this.AgColumnDefs.length > 0) {
      this.applyPinningToColumnDefs(this.AgColumnDefs);
    }
    this.applyPinningToGrid();
    this.cdr.markForCheck();
  }

  private resolvePinnedSideForField(
    fieldName: string,
    fallbackPin?: 'left' | 'right' | null
  ): 'left' | 'right' | null {
    const lower = fieldName.trim().toLowerCase();
    if (this._pinnedLeftFields.some(f => f.trim().toLowerCase() === lower)) {
      return 'left';
    }
    if (this._pinnedRightFields.some(f => f.trim().toLowerCase() === lower)) {
      return 'right';
    }
    return fallbackPin ?? null;
  }

  private resolveFallbackPinForField(fieldName: string): 'left' | 'right' | null {
    const lower = fieldName.trim().toLowerCase();
    const stateCol = this._gridState?.columnSettings?.find(c => c.Name.toLowerCase() === lower);
    if (stateCol?.pinned === 'left' || stateCol?.pinned === 'right') {
      return stateCol.pinned;
    }
    const hostCol = this._columns.find(c => c.field.toLowerCase() === lower);
    if (hostCol?.pinned === 'left' || hostCol?.pinned === 'right') {
      return hostCol.pinned;
    }
    if (hostCol?.frozen === 'left' || hostCol?.frozen === 'right') {
      return hostCol.frozen;
    }
    return null;
  }

  private applyPinningToColumnDefs(colDefs: ColDef[]): void {
    for (const colDef of colDefs) {
      if (!colDef.field || colDef.field === ROW_NUMBER_FIELD || colDef.colId === FILLER_COLUMN_ID) {
        continue;
      }
      const fallback = this.resolveFallbackPinForField(colDef.field);
      const pinned = this.resolvePinnedSideForField(colDef.field, fallback);
      // Explicitly pass `null` (not `undefined`) so AG Grid clears any previously pinned column state.
      colDef.pinned = pinned ?? null;
    }
  }

  private applyPinningToGrid(): void {
    if (!this.gridApi || this.gridApi.isDestroyed?.() || typeof this.gridApi.applyColumnState !== 'function') {
      return;
    }
    const state: ColumnState[] = [];
    for (const colDef of this.AgColumnDefs) {
      if (!colDef.field || colDef.field === ROW_NUMBER_FIELD || colDef.colId === FILLER_COLUMN_ID) {
        continue;
      }
      const pinned = this.resolvePinnedSideForField(colDef.field, this.resolveFallbackPinForField(colDef.field));
      state.push({
        colId: colDef.colId ?? colDef.field,
        pinned,
      });
    }
    if (state.length === 0) {
      const existingCols =
        typeof this.gridApi.getColumnState === 'function' ? this.gridApi.getColumnState() : [];
      for (const col of existingCols) {
        if (!col.colId || col.colId === ROW_NUMBER_FIELD || col.colId === FILLER_COLUMN_ID) {
          continue;
        }
        state.push({
          colId: col.colId,
          pinned: this.resolvePinnedSideForField(col.colId, this.resolveFallbackPinForField(col.colId)),
        });
      }
    }
    if (state.length === 0) {
      for (const field of this._pinnedLeftFields) {
        state.push({ colId: field, pinned: 'left' });
      }
      for (const field of this._pinnedRightFields) {
        state.push({ colId: field, pinned: 'right' });
      }
    }
    if (state.length > 0) {
      this.gridApi.applyColumnState({ state });
    }
  }

  private applyHeaderContextMenuPin(fieldName: string, pinned: 'left' | 'right' | null): void {
    this.gridApi?.applyColumnState({ state: [{ colId: fieldName, pinned }] });
    const lower = fieldName.trim().toLowerCase();
    const nextLeft = this._pinnedLeftFields.filter(f => f.trim().toLowerCase() !== lower);
    const nextRight = this._pinnedRightFields.filter(f => f.trim().toLowerCase() !== lower);
    if (pinned === 'left') {
      nextLeft.push(fieldName);
    } else if (pinned === 'right') {
      nextRight.push(fieldName);
    }
    this._pinnedLeftFields = nextLeft;
    this._pinnedRightFields = nextRight;
    this.lastAppliedPinSignature = this.computePinSignature();
    const matchingCol = this.AgColumnDefs.find(c => c.field?.toLowerCase() === lower);
    if (matchingCol) {
      matchingCol.pinned = pinned ?? null;
    }
    this.ColumnPinChange.emit({
      FieldName: fieldName,
      Pinned: pinned,
      PinnedLeftFields: [...nextLeft],
      PinnedRightFields: [...nextRight],
    });
    this._isGridStateDirty = true;
    this.emitGridStateChanged('columns');
  }

  // ========================================
  // Conditional Formatting Wiring
  // ========================================

  private computeFormatRulesSignature(): string {
    return JSON.stringify(this._conditionalFormatRules);
  }

  private syncConditionalFormattingIfChanged(): void {
    const signature = this.computeFormatRulesSignature();
    if (signature === this.lastAppliedFormatRulesSignature) {
      return;
    }
    this.lastAppliedFormatRulesSignature = signature;
    this.recomputeConditionalFormatBounds();
    if (this._entityInfo || this._columns.length > 0 || this.AgColumnDefs.length > 0) {
      this.buildAgColumnDefs();
    }
    if (this.gridApi && !this.gridApi.isDestroyed?.()) {
      this.gridApi.setGridOption('columnDefs', this.AgColumnDefs);
      this.gridApi.refreshCells({ force: true });
      if (this._sortState.length > 0 && typeof this.gridApi.getColumnState === 'function') {
        this.applySortStateToGrid();
      }
    }
    this.cdr.markForCheck();
  }

  private recomputeConditionalFormatBounds(): void {
    if (this._conditionalFormatRules.length === 0) {
      this.conditionalFormatBounds = new Map();
      return;
    }
    const sourceRows = (
      this._useExternalData
        ? this._data
        : (this._allData.length > 0 ? this._allData : this.RowData)
    ) as ViewingRecord[];
    const bounds = GridConditionalFormatEngine.ComputeFieldBounds(sourceRows, this._conditionalFormatRules);
    if (this._entityInfo) {
      for (const rule of this._conditionalFormatRules) {
        if (rule.style !== 'heatmap' && rule.style !== 'progress_bar') continue;
        const exactField = this._entityInfo.Fields.find(f => f.Name.toLowerCase() === rule.field.toLowerCase());
        if (exactField && exactField.Name !== rule.field) {
          const canonical = GridConditionalFormatEngine.ComputeFieldBounds(sourceRows, [{ ...rule, field: exactField.Name }]);
          const resolved = canonical.get(exactField.Name);
          if (resolved) {
            bounds.set(rule.field, resolved);
          }
        }
      }
    }
    this.conditionalFormatBounds = bounds;
  }

  private applyConditionalFormattingToColumnDefs(colDefs: ColDef[]): void {
    if (this._conditionalFormatRules.length === 0) {
      return;
    }
    const ruleFields = new Set(this._conditionalFormatRules.map(r => r.field.trim().toLowerCase()));
    for (const colDef of colDefs) {
      if (!colDef.field || colDef.field === ROW_NUMBER_FIELD || colDef.colId === FILLER_COLUMN_ID) {
        continue;
      }
      if (ruleFields.has(colDef.field.toLowerCase())) {
        this.attachConditionalFormattingToColDef(colDef);
      }
    }
  }

  private attachConditionalFormattingToColDef(colDef: ColDef): void {
    const fieldName = colDef.field!;
    const baseCellClass = colDef.cellClass;
    const baseCellStyle = colDef.cellStyle;
    const baseCellRenderer = colDef.cellRenderer;
    const entityField = this._entityInfo?.Fields.find(f => f.Name.toLowerCase() === fieldName.toLowerCase());
    const customFormat = this._gridState?.columnSettings?.find(
      c => c.Name.toLowerCase() === fieldName.toLowerCase()
    )?.format;

    colDef.cellClass = (params: CellClassParams) =>
      this.resolveConditionalCellClass(params, fieldName, baseCellClass);
    colDef.cellStyle = (params: CellClassParams) =>
      this.resolveConditionalCellStyle(params, fieldName, baseCellStyle);
    colDef.cellRenderer = (params: ICellRendererParams) =>
      this.renderConditionalCell(params, fieldName, entityField, customFormat, baseCellRenderer);
  }

  private evaluateCellConditionalFormat(fieldName: string, rawValue: unknown): GridCellFormatEvaluation {
    return GridConditionalFormatEngine.EvaluateCell(
      fieldName,
      rawValue as ViewingFieldValue,
      this._conditionalFormatRules,
      this.conditionalFormatBounds
    );
  }

  private resolveConditionalCellClass(
    params: CellClassParams,
    fieldName: string,
    baseCellClass: ColDef['cellClass']
  ): string[] {
    const classes: string[] = [];
    const baseResult = typeof baseCellClass === 'function' ? baseCellClass(params) : baseCellClass;
    if (typeof baseResult === 'string' && baseResult.trim()) {
      classes.push(...baseResult.trim().split(/\s+/));
    } else if (Array.isArray(baseResult)) {
      classes.push(...baseResult.filter(c => typeof c === 'string' && c.trim().length > 0));
    }
    const evaluation = this.evaluateCellConditionalFormat(fieldName, params.value);
    if (evaluation.Matched && evaluation.Style) {
      const tone = this.normalizeConditionalTone(evaluation.Tone);
      classes.push('mj-cf-cell', `mj-cf-${evaluation.Style.replace('_', '-')}`, `mj-cf-tone-${tone}`);
    }
    return classes;
  }

  private resolveConditionalCellStyle(
    params: CellClassParams,
    fieldName: string,
    baseCellStyle: ColDef['cellStyle']
  ): CellStyle {
    const baseResult = typeof baseCellStyle === 'function' ? baseCellStyle(params) : baseCellStyle;
    const resolvedBase: CellStyle = baseResult ? { ...baseResult } : {};
    const evaluation = this.evaluateCellConditionalFormat(fieldName, params.value);
    if (evaluation.Matched && evaluation.Style === 'heatmap') {
      const tone = this.normalizeConditionalTone(evaluation.Tone);
      const ratio = Math.max(0, Math.min(1, evaluation.Ratio ?? 0.5));
      const intensityPct = Math.round(HEATMAP_MIN_INTENSITY_PCT + ratio * HEATMAP_INTENSITY_RANGE_PCT);
      return {
        ...resolvedBase,
        backgroundColor: `color-mix(in srgb, ${this.resolveToneCssVariable(tone)} ${intensityPct}%, transparent)`,
        '--mj-cf-intensity': `${intensityPct}%`,
      };
    }
    // Explicitly clear inline conditional-formatting styles so recycled AG Grid cells never keep stale backgrounds.
    return {
      backgroundColor: '',
      '--mj-cf-intensity': '',
      color: '',
      fontWeight: '',
      ...resolvedBase,
    };
  }

  private renderConditionalCell(
    params: ICellRendererParams,
    fieldName: string,
    entityField: EntityFieldInfo | undefined,
    customFormat: ColumnFormat | undefined,
    baseCellRenderer: ColDef['cellRenderer']
  ): HTMLElement | string {
    const evaluation = this.evaluateCellConditionalFormat(fieldName, params.value);
    if (!evaluation.Matched || !evaluation.Style || evaluation.Style === 'heatmap') {
      if (typeof baseCellRenderer === 'function') {
        return (baseCellRenderer as (p: ICellRendererParams) => HTMLElement | string)(params);
      }
      const fallback = document.createElement('span');
      fallback.textContent = this.formatConditionalCellText(params.value, entityField, customFormat);
      return fallback;
    }

    const displayText = this.formatConditionalCellText(params.value, entityField, customFormat);
    const tone = this.normalizeConditionalTone(evaluation.Tone);
    switch (evaluation.Style) {
      case 'badge':
        return this.buildConditionalBadgeElement(displayText, tone);
      case 'progress_bar':
        return this.buildConditionalProgressElement(displayText, evaluation.Ratio ?? 0, tone);
      case 'sparkline':
        return this.buildConditionalSparklineElement(displayText, evaluation.SparklinePoints ?? [], tone);
      default: {
        const fallback = document.createElement('span');
        fallback.textContent = displayText;
        return fallback;
      }
    }
  }

  private buildConditionalBadgeElement(displayText: string, tone: GridConditionalFormatTone): HTMLElement {
    const badge = document.createElement('span');
    badge.className = `mj-cf-badge mj-cf-tone-${tone}`;
    badge.textContent = displayText;
    return badge;
  }

  private buildConditionalProgressElement(
    displayText: string,
    ratio: number,
    tone: GridConditionalFormatTone
  ): HTMLElement {
    const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    const container = document.createElement('div');
    container.className = 'mj-cf-progress';

    const track = document.createElement('span');
    track.className = 'mj-cf-progress-track';

    const fill = document.createElement('span');
    fill.className = `mj-cf-progress-fill mj-cf-tone-${tone}`;
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const valEl = document.createElement('span');
    valEl.className = 'mj-cf-progress-val';
    valEl.textContent = displayText;

    container.appendChild(track);
    container.appendChild(valEl);
    return container;
  }

  private buildConditionalSparklineElement(
    displayText: string,
    points: number[],
    tone: GridConditionalFormatTone
  ): HTMLElement {
    const container = document.createElement('div');
    container.className = 'mj-cf-sparkline';
    if (points.length >= 2) {
      container.appendChild(this.buildSparklineSvg(points, tone));
      const latest = document.createElement('span');
      latest.className = 'mj-cf-sparkline-val';
      latest.textContent = points[points.length - 1].toLocaleString();
      container.appendChild(latest);
      return container;
    }
    const label = document.createElement('span');
    label.className = 'mj-cf-sparkline-val';
    label.textContent = displayText;
    container.appendChild(label);
    return container;
  }

  private buildSparklineSvg(points: number[], tone: GridConditionalFormatTone): SVGSVGElement {
    const svgNs = 'http://www.w3.org/2000/svg';
    const min = Math.min(...points);
    const max = Math.max(...points);
    const span = Math.max(1e-9, max - min);
    const usableW = SPARKLINE_SVG_WIDTH_PX - SPARKLINE_SVG_PAD_PX * 2;
    const usableH = SPARKLINE_SVG_HEIGHT_PX - SPARKLINE_SVG_PAD_PX * 2;
    const coords = points.map((val, idx) => {
      const x = SPARKLINE_SVG_PAD_PX + (idx / (points.length - 1)) * usableW;
      const y = SPARKLINE_SVG_HEIGHT_PX - SPARKLINE_SVG_PAD_PX - ((val - min) / span) * usableH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', `mj-cf-sparkline-svg mj-cf-tone-${tone}`);
    svg.setAttribute('viewBox', `0 0 ${SPARKLINE_SVG_WIDTH_PX} ${SPARKLINE_SVG_HEIGHT_PX}`);
    svg.setAttribute('width', String(SPARKLINE_SVG_WIDTH_PX));
    svg.setAttribute('height', String(SPARKLINE_SVG_HEIGHT_PX));
    svg.setAttribute('aria-hidden', 'true');

    const polyline = document.createElementNS(svgNs, 'polyline');
    polyline.setAttribute('fill', 'none');
    polyline.setAttribute('stroke-width', '1.75');
    polyline.setAttribute('stroke-linecap', 'round');
    polyline.setAttribute('stroke-linejoin', 'round');
    polyline.setAttribute('points', coords.join(' '));
    svg.appendChild(polyline);
    return svg;
  }

  private formatConditionalCellText(
    value: unknown,
    field: EntityFieldInfo | undefined,
    customFormat: ColumnFormat | undefined
  ): string {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    if (field && customFormat && customFormat.type && customFormat.type !== 'auto') {
      if (customFormat.type === 'boolean' && (customFormat.booleanDisplay === 'icon' || customFormat.booleanDisplay === 'checkbox')) {
        return value ? 'Yes' : 'No';
      }
      return this.formatValueWithCustomFormat(value, customFormat, field);
    }
    if (!field) {
      return String(value);
    }
    if (field.TSType === 'boolean') {
      return value ? 'Yes' : 'No';
    }
    if (field.TSType === 'Date') {
      return this.formatDefaultDate(value, field, !!this.EffectiveVisualConfig.friendlyDates);
    }
    if (field.TSType === 'number') {
      return this.formatConditionalNumberText(value, field, customFormat);
    }
    return String(value);
  }

  private formatConditionalNumberText(
    value: unknown,
    field: EntityFieldInfo,
    customFormat: ColumnFormat | undefined
  ): string {
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return String(value);
    }
    const lower = field.Name.toLowerCase();
    const isCurrency = customFormat?.type === 'currency' ||
      lower.includes('amount') ||
      lower.includes('price') ||
      lower.includes('cost') ||
      lower.includes('total');
    if (isCurrency) {
      return `$${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return field.IsPrimaryKey ? String(value) : num.toLocaleString();
  }

  private normalizeConditionalTone(tone?: GridConditionalFormatTone): GridConditionalFormatTone {
    return tone && VALID_CONDITIONAL_TONES.has(tone) ? tone : 'brand';
  }

  private resolveToneCssVariable(tone: GridConditionalFormatTone): string {
    switch (tone) {
      case 'success':
        return 'var(--mj-status-success)';
      case 'warning':
        return 'var(--mj-status-warning)';
      case 'error':
        return 'var(--mj-status-error)';
      case 'info':
        return 'var(--mj-status-info)';
      case 'brand':
      default:
        return 'var(--mj-brand-primary)';
    }
  }
}

