import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EmbeddedViewRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import {
  PivotAggregatorEngine,
  type DisplayRecord,
  type IDatasetSchema,
  type PivotCellVisualization,
  type PivotColorScalePreset,
  type PivotColumnFormatRule,
  type PivotExportMatrix,
  type PivotIconPosition,
  type PivotIconSetPreset,
  type PivotValueRangeRule,
  type PivotRow,
  type PivotTableProjection,
  type PivotValueConfig,
  type PivotViewConfigSpec,
} from '@memberjunction/display-core';
import {
  MJPivotController,
  type DisplayExportFormat,
  type DisplaySlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterPivotCellDrillDownEventArgs,
  AfterPivotSortChangeEventArgs,
  AfterPivotToggleGroupEventArgs,
  AfterPivotVisualizationChangeEventArgs,
  BeforePivotCellDrillDownEventArgs,
  BeforePivotSortChangeEventArgs,
  BeforePivotToggleGroupEventArgs,
  BeforePivotVisualizationChangeEventArgs,
} from './pivot.events';
import type {
  PivotCellTemplateContext,
  PivotComponentState,
  PivotDateBucketsMap,
} from './pivot.types';

function createEmptyProjection(): PivotTableProjection {
  return {
    RowFields: [],
    ColumnFields: [],
    MetricLabels: [],
    MetricConfigs: [],
    ColumnKeys: [],
    ColumnHeaders: [],
    Rows: [],
    ColumnTotalValues: new Map(),
    DisplayColumnTotalValues: new Map(),
    GrandTotalValues: [],
    DisplayGrandTotalValues: [],
    MetricBoundsByIndex: [],
    TotalInputRecords: 0,
    OmittedFlsFields: [],
  };
}

/**
 * Pure L1A standalone Angular pivot table — thin containment shell over
 * `@memberjunction/display-core/dom` {@link MJPivotController}.
 * Zero recreated table rendering, zero duplicated widget CSS, zero MJ runtime deps.
 */
@Component({
  standalone: true,
  selector: 'mj-pivot',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-pivot' },
  templateUrl: './pivot.component.html',
  styleUrls: ['./pivot.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJPivotComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJPivotController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;

  private records: DisplayRecord[] = [];
  private schema: IDatasetSchema | null = null;
  private rowFields: string[] = [];
  private columnFields: string[] = [];
  private values: PivotValueConfig[] = [];
  private blankLabel = '(Blank)';
  private showSubtotals = true;
  private showGrandTotals = true;
  private cellVisualization: PivotCellVisualization = 'heatmap';
  private colorScale: PivotColorScalePreset | undefined = undefined;
  private colorByColumn = false;
  private iconSet: PivotIconSetPreset = 'none';
  private iconPosition: PivotIconPosition = 'start';
  private valueRanges: readonly PivotValueRangeRule[] = [];
  private columnRules: readonly PivotColumnFormatRule[] = [];
  private collapsedRowKeys: string[] = [];
  private dateBuckets: PivotDateBucketsMap = {};
  private sortDirection: 'asc' | 'desc' = 'asc';
  private deniedFields: string[] = [];
  private showToolbar = true;
  private hideToolbarTitle = false;
  private hideEmptyRows = false;
  private loading = false;
  private ariaLabel = 'Pivot table';
  private emptyMessage = 'Configure row, column, or value fields to compute a pivot table.';

  private toolbarTemplate: TemplateRef<unknown> | null = null;
  private emptyStateTemplate: TemplateRef<unknown> | null = null;
  private cellTemplate: TemplateRef<PivotCellTemplateContext> | null = null;

  // ── Inputs (strict PascalCase, setter-driven) ───────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.syncController();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.syncController();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowFields(value: string[] | null | undefined) {
    this.rowFields = value ? [...value] : [];
    this.syncController();
  }
  public get RowFields(): string[] {
    return this.rowFields;
  }

  @Input()
  public set ColumnFields(value: string[] | null | undefined) {
    this.columnFields = value ? [...value] : [];
    this.syncController();
  }
  public get ColumnFields(): string[] {
    return this.columnFields;
  }

  @Input()
  public set Values(value: PivotValueConfig[] | null | undefined) {
    this.values = value ? [...value] : [];
    this.syncController();
  }
  public get Values(): PivotValueConfig[] {
    return this.values;
  }

  @Input()
  public set BlankLabel(value: string) {
    const next = value || '(Blank)';
    if (next === this.blankLabel) return;
    this.blankLabel = next;
    this.syncController();
  }
  public get BlankLabel(): string {
    return this.blankLabel;
  }

  @Input()
  public set ShowSubtotals(value: boolean) {
    if (value === this.showSubtotals) return;
    this.showSubtotals = value;
    this.syncController();
  }
  public get ShowSubtotals(): boolean {
    return this.showSubtotals;
  }

  @Input()
  public set ShowGrandTotals(value: boolean) {
    if (value === this.showGrandTotals) return;
    this.showGrandTotals = value;
    this.syncController();
  }
  public get ShowGrandTotals(): boolean {
    return this.showGrandTotals;
  }

  @Input()
  public set CellVisualization(value: PivotCellVisualization) {
    if (value === this.cellVisualization) return;
    this.cellVisualization = value;
    if (this.controller) {
      this.controller.SetCellVisualization(value);
    }
  }
  public get CellVisualization(): PivotCellVisualization {
    return this.controller?.CellVisualization ?? this.cellVisualization;
  }

  @Input()
  public set ColorScale(value: PivotColorScalePreset | undefined) {
    if (value === this.colorScale) return;
    this.colorScale = value;
    this.syncController();
  }
  public get ColorScale(): PivotColorScalePreset | undefined {
    return this.colorScale;
  }

  @Input()
  public set ColorByColumn(value: boolean) {
    const next = Boolean(value);
    if (next === this.colorByColumn) return;
    this.colorByColumn = next;
    this.syncController();
  }
  public get ColorByColumn(): boolean {
    return this.colorByColumn;
  }

  @Input()
  public set IconSet(value: PivotIconSetPreset | undefined) {
    const next: PivotIconSetPreset = value ?? 'none';
    if (next === this.iconSet) return;
    this.iconSet = next;
    this.syncController();
  }
  public get IconSet(): PivotIconSetPreset {
    return this.iconSet;
  }

  @Input()
  public set IconPosition(value: PivotIconPosition | undefined) {
    const next: PivotIconPosition = value === 'end' ? 'end' : 'start';
    if (next === this.iconPosition) return;
    this.iconPosition = next;
    this.syncController();
  }
  public get IconPosition(): PivotIconPosition {
    return this.iconPosition;
  }

  @Input()
  public set ValueRanges(value: readonly PivotValueRangeRule[] | null | undefined) {
    this.valueRanges = value ? [...value] : [];
    this.syncController();
  }
  public get ValueRanges(): readonly PivotValueRangeRule[] {
    return this.valueRanges;
  }

  @Input()
  public set ColumnRules(value: readonly PivotColumnFormatRule[] | null | undefined) {
    this.columnRules = value ? [...value] : [];
    this.syncController();
  }
  public get ColumnRules(): readonly PivotColumnFormatRule[] {
    return this.columnRules;
  }

  @Input()
  public set CollapsedRowKeys(value: string[] | null | undefined) {
    this.collapsedRowKeys = value ? [...value] : [];
    if (this.controller) {
      this.controller.ApplyState({ collapsedRowKeys: this.collapsedRowKeys });
    }
  }
  public get CollapsedRowKeys(): string[] {
    return this.controller ? [...this.controller.GetState().collapsedRowKeys] : [...this.collapsedRowKeys];
  }

  @Input()
  public set DateBuckets(value: PivotDateBucketsMap | null | undefined) {
    this.dateBuckets = value ? { ...value } : {};
    this.syncController();
  }
  public get DateBuckets(): PivotDateBucketsMap {
    return this.dateBuckets;
  }

  @Input()
  public set SortDirection(value: 'asc' | 'desc') {
    if (value === this.sortDirection) return;
    this.sortDirection = value;
    this.syncController();
  }
  public get SortDirection(): 'asc' | 'desc' {
    return this.sortDirection;
  }

  @Input()
  public set DeniedFields(value: readonly string[] | null | undefined) {
    this.deniedFields = value ? [...value] : [];
    this.controller?.SetDeniedFields(this.deniedFields);
  }
  public get DeniedFields(): string[] {
    return [...this.deniedFields];
  }

  @Input()
  public set ShowToolbar(value: boolean) {
    if (value === this.showToolbar) return;
    this.showToolbar = value;
    this.syncController();
  }
  public get ShowToolbar(): boolean {
    return this.showToolbar;
  }

  /** Suppress the duplicate title in a card while retaining the controls. */
  @Input()
  public set HideToolbarTitle(value: boolean) {
    if (this.hideToolbarTitle === value) return;
    this.hideToolbarTitle = value;
    this.syncController();
  }
  public get HideToolbarTitle(): boolean {
    return this.hideToolbarTitle;
  }

  /** Hide leaf rows without values, preserving rows with numeric zeroes. */
  @Input()
  public set HideEmptyRows(value: boolean) {
    if (this.hideEmptyRows === value) return;
    this.hideEmptyRows = value;
    this.syncController();
  }
  public get HideEmptyRows(): boolean {
    return this.hideEmptyRows;
  }

  @Input()
  public set Loading(value: boolean) {
    if (value === this.loading) return;
    this.loading = value;
    this.cdr.markForCheck();
  }
  public get Loading(): boolean {
    return this.loading;
  }

  
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
  public set AriaLabel(value: string) {
    const next = value ?? 'Pivot table';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.syncController();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set EmptyMessage(value: string) {
    const next = value ?? 'Configure row, column, or value fields to compute a pivot table.';
    if (next === this.emptyMessage) return;
    this.emptyMessage = next;
    this.syncController();
  }
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }

  @Input()
  public set ToolbarTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.toolbarTemplate);
    this.toolbarTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get ToolbarTemplate(): TemplateRef<unknown> | null {
    return this.toolbarTemplate;
  }

  @Input()
  public set EmptyStateTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.emptyStateTemplate);
    this.emptyStateTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get EmptyStateTemplate(): TemplateRef<unknown> | null {
    return this.emptyStateTemplate;
  }

  @Input()
  public set CellTemplate(value: TemplateRef<PivotCellTemplateContext> | null) {
    this.cellTemplate = value;
    this.controller?.Refresh();
  }
  public get CellTemplate(): TemplateRef<PivotCellTemplateContext> | null {
    return this.cellTemplate;
  }

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeToggleGroup = new EventEmitter<BeforePivotToggleGroupEventArgs>();
  @Output() public readonly AfterToggleGroup = new EventEmitter<AfterPivotToggleGroupEventArgs>();
  @Output() public readonly BeforeSortChange = new EventEmitter<BeforePivotSortChangeEventArgs>();
  @Output() public readonly AfterSortChange = new EventEmitter<AfterPivotSortChangeEventArgs>();
  @Output() public readonly BeforeCellDrillDown = new EventEmitter<BeforePivotCellDrillDownEventArgs>();
  @Output() public readonly AfterCellDrillDown = new EventEmitter<AfterPivotCellDrillDownEventArgs>();
  @Output() public readonly BeforeVisualizationChange = new EventEmitter<BeforePivotVisualizationChangeEventArgs>();
  @Output() public readonly AfterVisualizationChange = new EventEmitter<AfterPivotVisualizationChangeEventArgs>();
  @Output() public readonly CollapsedRowKeysChange = new EventEmitter<string[]>();
  @Output() public readonly ExportRequested = new EventEmitter<PivotExportMatrix>();
  @Output() public readonly CsvExportRequested = new EventEmitter<string>();

  // ── Public Getters ─────────────────────────────────────────────────────────

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJPivotController | null {
    return this.controller;
  }

  public get Projection(): PivotTableProjection {
    return this.controller?.Projection ?? createEmptyProjection();
  }

  public get AriaSortValue(): 'ascending' | 'descending' {
    return this.sortDirection === 'asc' ? 'ascending' : 'descending';
  }

  public get RowHeaderLabel(): string {
    return this.Projection.RowFields.length > 0 ? this.Projection.RowFields.join(' / ') : 'Group';
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyController();
  }

  // ── Imperative Public API (100% delegated to contained MJPivotController) ──

  public Refresh(): void {
    this.controller?.Refresh();
  }

  public ToggleGroup(groupKey: string): boolean {
    return this.controller?.ToggleRow(groupKey) ?? false;
  }

  public ExpandAll(): void {
    if (!this.controller) return;
    this.controller.ExpandAll();
    this.collapsedRowKeys = [];
    this.CollapsedRowKeysChange.emit([]);
  }

  public CollapseAll(): void {
    if (!this.controller) return;
    this.controller.CollapseAll();
    this.collapsedRowKeys = [...this.controller.GetState().collapsedRowKeys];
    this.CollapsedRowKeysChange.emit([...this.collapsedRowKeys]);
  }

  public SetSortDirection(direction: 'asc' | 'desc'): boolean {
    if (direction === this.sortDirection) return false;
    const beforeArgs = new BeforePivotSortChangeEventArgs(this, direction);
    this.BeforeSortChange.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.sortDirection = direction;
    this.syncController();
    this.AfterSortChange.emit(new AfterPivotSortChangeEventArgs(this, direction));
    return true;
  }

  public ToggleSort(): boolean {
    return this.SetSortDirection(this.sortDirection === 'asc' ? 'desc' : 'asc');
  }

  public SetCellVisualization(mode: PivotCellVisualization): boolean {
    if (mode === this.CellVisualization) return false;
    const beforeArgs = new BeforePivotVisualizationChangeEventArgs(this, mode);
    this.BeforeVisualizationChange.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.cellVisualization = mode;
    this.controller?.SetCellVisualization(mode);
    this.AfterVisualizationChange.emit(new AfterPivotVisualizationChangeEventArgs(this, mode));
    return true;
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    return this.controller?.Export(format) ?? '';
  }

  public ExportMatrix(): PivotExportMatrix {
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(this.Projection, this.showGrandTotals);
    this.ExportRequested.emit(matrix);
    return matrix;
  }

  public ExportCsv(): string {
    const csv = this.controller?.Export('csv') ?? '';
    this.CsvExportRequested.emit(csv);
    return csv;
  }

  public GetState(): PivotComponentState {
    const l1State = this.controller?.GetState();
    return {
      CollapsedRowKeys: l1State ? [...l1State.collapsedRowKeys] : [...this.collapsedRowKeys],
      SortDirection: this.sortDirection,
      CellVisualization: this.CellVisualization,
      HideEmptyRows: this.hideEmptyRows,
    };
  }

  public ApplyState(state: PivotComponentState): void {
    this.collapsedRowKeys = [...(state.CollapsedRowKeys ?? [])];
    this.sortDirection = state.SortDirection ?? 'asc';
    this.cellVisualization = state.CellVisualization ?? 'heatmap';
    this.hideEmptyRows = state.HideEmptyRows ?? this.hideEmptyRows;
    if (this.controller) {
      this.controller.Update({ Config: this.buildConfig() });
      this.controller.ApplyState({ collapsedRowKeys: this.collapsedRowKeys });
    }
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const ctrl = new MJPivotController({
      Records: this.records,
      Schema: this.schema,
      Config: this.buildConfig(),
      DeniedFields: this.deniedFields,
      AriaLabel: this.ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
      Slots: this.buildSlots(),
    });

    this.wireControllerEvents(ctrl);
    this.controller = ctrl;
    ctrl.Mount(host);
    this.isMounted = true;
  }

  private destroyController(): void {
    this.isMounted = false;
    this.destroyAllSlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  private handleSlotTemplateChange(presenceChanged: boolean): void {
    if (!this.isMounted || !this.controller) return;
    if (presenceChanged) {
      const snapshot = this.controller.GetState();
      this.mountController();
      this.controller?.ApplyState(snapshot);
      return;
    }
    this.controller.Refresh();
  }

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    this.controller.Update({
      Records: this.records,
      Schema: this.schema,
      Config: this.buildConfig(),
      DeniedFields: this.deniedFields,
      AriaLabel: this.ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      EmptyMessage: this.emptyMessage,
    });
  }

  private buildConfig(): PivotViewConfigSpec {
    return {
      rowFields: [...this.rowFields],
      columnFields: [...this.columnFields],
      values: this.values.map((v) => ({
        field: v.Field,
        op: v.Op,
        label: v.Label,
        showAs: v.ShowAs,
        format: v.Format,
        currencyCode: v.CurrencyCode,
        decimals: v.Decimals,
      })),
      blankLabel: this.blankLabel,
      hideToolbarTitle: this.hideToolbarTitle,
      hideEmptyRows: this.hideEmptyRows,
      showSubtotals: this.showSubtotals,
      showGrandTotals: this.showGrandTotals,
      cellVisualization: this.cellVisualization,
      ...(this.colorScale ? { colorScale: this.colorScale } : {}),
      colorByColumn: this.colorByColumn,
      iconSet: this.iconSet,
      iconPosition: this.iconPosition,
      ...(this.valueRanges.length > 0 ? { valueRanges: this.valueRanges } : {}),
      ...(this.columnRules.length > 0 ? { columnRules: this.columnRules } : {}),
      collapsedRowKeys: [...this.collapsedRowKeys],
      dateBuckets: { ...this.dateBuckets },
      sortDirection: this.sortDirection,
    };
  }

  private buildSlots(): Partial<DisplaySlotHooks> {
    const slots: Partial<DisplaySlotHooks> = {};
    if (this.toolbarTemplate) {
      slots.RenderToolbar = (container: HTMLElement) => {
        const tpl = this.toolbarTemplate;
        if (tpl) this.mountChromeSlot(container, tpl, {});
      };
    }
    if (this.emptyStateTemplate) {
      slots.RenderEmpty = (container: HTMLElement) => {
        const tpl = this.emptyStateTemplate;
        if (tpl) this.mountContentSlot(container, tpl, {});
      };
    }
    return slots;
  }

  private wireControllerEvents(ctrl: MJPivotController): void {
    ctrl.On('BeforePivotRowToggle', (ev) => {
      const args = new BeforePivotToggleGroupEventArgs(this, ev.RowKey, ev.Collapsing);
      this.BeforeToggleGroup.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterPivotRowToggle', (ev) => {
      this.collapsedRowKeys = [...ctrl.GetState().collapsedRowKeys];
      this.CollapsedRowKeysChange.emit([...this.collapsedRowKeys]);
      this.AfterToggleGroup.emit(new AfterPivotToggleGroupEventArgs(this, ev.RowKey, ev.Collapsed));
    });

    ctrl.On('BeforePivotCellSelect', (ev) => {
      const row = this.findProjectionRow(ev.RowKey);
      const args = new BeforePivotCellDrillDownEventArgs(this, row, ev.ColumnKey, ev.MetricIndex, ev.Value);
      this.BeforeCellDrillDown.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterPivotCellSelect', (ev) => {
      const row = this.findProjectionRow(ev.RowKey);
      this.AfterCellDrillDown.emit(new AfterPivotCellDrillDownEventArgs(this, row, ev.ColumnKey, ev.MetricIndex, ev.Value));
    });

    ctrl.On('AfterRefresh', () => {
      // Keep toolbar choices across subsequent changes to data and display inputs.
      this.hideEmptyRows = ctrl.Config.hideEmptyRows ?? false;
      this.cellVisualization = ctrl.CellVisualization;
      this.pruneDisconnectedSlotViews();
    });
  }

  private findProjectionRow(rowKey: string): PivotRow | null {
    return this.controller?.Projection?.Rows.find((r) => r.Key === rowKey) ?? null;
  }

  private mountChromeSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.chromeSlotViews.push(viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private mountContentSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const existing = this.contentSlotViews.get(container);
    if (existing && !existing.destroyed) {
      existing.destroy();
    }
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.contentSlotViews.set(container, viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private pruneDisconnectedSlotViews(): void {
    for (const [container, view] of Array.from(this.contentSlotViews.entries())) {
      if (!container.isConnected) {
        if (!view.destroyed) view.destroy();
        this.contentSlotViews.delete(container);
      }
    }
  }

  private destroyAllSlotViews(): void {
    while (this.chromeSlotViews.length > 0) {
      const view = this.chromeSlotViews.pop();
      if (view && !view.destroyed) view.destroy();
    }
    for (const view of this.contentSlotViews.values()) {
      if (!view.destroyed) view.destroy();
    }
    this.contentSlotViews.clear();
  }
}
