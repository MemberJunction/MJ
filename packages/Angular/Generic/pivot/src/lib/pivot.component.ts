import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  TemplateRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  PivotAggregatorEngine,
  type DisplayRecord,
  type IDatasetSchema,
  type PivotCellVisualization,
  type PivotExportMatrix,
  type PivotRow,
  type PivotTableProjection,
  type PivotValueConfig,
} from '@memberjunction/display-core';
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
  PivotMetricColumnSlot,
} from './pivot.types';

const HEATMAP_MIN_ALPHA_PCT = 8; // Subtle floor so non-zero heatmap values remain distinct
const HEATMAP_MAX_ALPHA_PCT = 34; // Ceiling preserving WCAG contrast for primary text in light & dark modes
const INDENT_STEP_PX = 18; // Horizontal hierarchy indentation per nesting level

/**
 * Pure L1A standalone Angular pivot table wrapping {@link PivotAggregatorEngine}
 * from `@memberjunction/display-core`. Zero MemberJunction core dependencies.
 */
@Component({
  standalone: true,
  selector: 'mj-pivot',
  imports: [NgTemplateOutlet],
  templateUrl: './pivot.component.html',
  styleUrls: ['./pivot.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class MJPivotComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private records: DisplayRecord[] = [];
  private schema: IDatasetSchema | null = null;
  private rowFields: string[] = [];
  private columnFields: string[] = [];
  private values: PivotValueConfig[] = [];
  private blankLabel = '(Blank)';
  private showSubtotals = true;
  private showGrandTotals = true;
  private cellVisualization: PivotCellVisualization = 'heatmap';
  private collapsedRowKeys = new Set<string>();
  private dateBuckets: PivotDateBucketsMap = {};
  private sortDirection: 'asc' | 'desc' = 'asc';
  private deniedFields = new Set<string>();

  public Projection: PivotTableProjection = this.buildEmptyProjection();
  public ColumnSlots: PivotMetricColumnSlot[] = [];
  public TotalSlots: PivotMetricColumnSlot[] = [];
  public LiveAnnouncement = '';

  // ── Inputs (strict PascalCase) ─────────────────────────────────────────────

  @Input()
  public set Records(value: DisplayRecord[] | null | undefined) {
    this.records = value ? [...value] : [];
    this.recompute();
  }
  public get Records(): DisplayRecord[] {
    return this.records;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.recompute();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowFields(value: string[] | null | undefined) {
    this.rowFields = value ? [...value] : [];
    this.recompute();
  }
  public get RowFields(): string[] {
    return this.rowFields;
  }

  @Input()
  public set ColumnFields(value: string[] | null | undefined) {
    this.columnFields = value ? [...value] : [];
    this.recompute();
  }
  public get ColumnFields(): string[] {
    return this.columnFields;
  }

  @Input()
  public set Values(value: PivotValueConfig[] | null | undefined) {
    this.values = value ? [...value] : [];
    this.recompute();
  }
  public get Values(): PivotValueConfig[] {
    return this.values;
  }

  @Input()
  public set BlankLabel(value: string) {
    this.blankLabel = value || '(Blank)';
    this.recompute();
  }
  public get BlankLabel(): string {
    return this.blankLabel;
  }

  @Input()
  public set ShowSubtotals(value: boolean) {
    this.showSubtotals = value;
    this.recompute();
  }
  public get ShowSubtotals(): boolean {
    return this.showSubtotals;
  }

  @Input()
  public set ShowGrandTotals(value: boolean) {
    this.showGrandTotals = value;
    this.cdr.markForCheck();
  }
  public get ShowGrandTotals(): boolean {
    return this.showGrandTotals;
  }

  @Input()
  public set CellVisualization(value: PivotCellVisualization) {
    this.cellVisualization = value;
    this.cdr.markForCheck();
  }
  public get CellVisualization(): PivotCellVisualization {
    return this.cellVisualization;
  }

  @Input()
  public set CollapsedRowKeys(value: string[] | null | undefined) {
    this.collapsedRowKeys = new Set(value ?? []);
    this.recompute();
  }
  public get CollapsedRowKeys(): string[] {
    return Array.from(this.collapsedRowKeys);
  }

  @Input()
  public set DateBuckets(value: PivotDateBucketsMap | null | undefined) {
    this.dateBuckets = value ? { ...value } : {};
    this.recompute();
  }
  public get DateBuckets(): PivotDateBucketsMap {
    return this.dateBuckets;
  }

  @Input()
  public set SortDirection(value: 'asc' | 'desc') {
    this.sortDirection = value;
    this.recompute();
  }
  public get SortDirection(): 'asc' | 'desc' {
    return this.sortDirection;
  }

  @Input()
  public set DeniedFields(value: readonly string[] | null | undefined) {
    this.deniedFields = new Set(value ?? []);
    this.recompute();
  }
  public get DeniedFields(): string[] {
    return Array.from(this.deniedFields);
  }

  @Input() public ShowToolbar = true;
  @Input() public Loading = false;
  @Input() public AriaLabel = 'Pivot table';
  @Input() public EmptyMessage = 'Configure row, column, or value fields to compute a pivot table.';
  @Input() public ToolbarTemplate: TemplateRef<unknown> | null = null;
  @Input() public EmptyStateTemplate: TemplateRef<unknown> | null = null;
  @Input() public CellTemplate: TemplateRef<PivotCellTemplateContext> | null = null;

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

  public get AriaSortValue(): 'ascending' | 'descending' {
    return this.sortDirection === 'asc' ? 'ascending' : 'descending';
  }

  public get RowHeaderLabel(): string {
    return this.Projection.RowFields.length > 0 ? this.Projection.RowFields.join(' / ') : 'Group';
  }

  public ngOnInit(): void {
    this.recompute();
  }

  // ── Imperative Public API ──────────────────────────────────────────────────

  public Refresh(): void {
    this.recompute();
  }

  /** Collapses or expands a subtotal group row, honoring `BeforeToggleGroup` cancellation. */
  public ToggleGroup(groupKey: string): boolean {
    const nextCollapsed = !this.collapsedRowKeys.has(groupKey);
    const beforeArgs = new BeforePivotToggleGroupEventArgs(this, groupKey, nextCollapsed);
    this.BeforeToggleGroup.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Toggle canceled for ${groupKey}`);
      return false;
    }
    if (nextCollapsed) {
      this.collapsedRowKeys.add(groupKey);
    } else {
      this.collapsedRowKeys.delete(groupKey);
    }
    this.recompute();
    this.CollapsedRowKeysChange.emit(Array.from(this.collapsedRowKeys));
    this.AfterToggleGroup.emit(new AfterPivotToggleGroupEventArgs(this, groupKey, nextCollapsed));
    this.announce(`${nextCollapsed ? 'Collapsed' : 'Expanded'} group ${groupKey}`);
    return true;
  }

  public ExpandAll(): void {
    this.collapsedRowKeys.clear();
    this.recompute();
    this.CollapsedRowKeysChange.emit([]);
    this.announce('Expanded all pivot groups');
  }

  public CollapseAll(): void {
    const keys = this.Projection.Rows.filter((r) => r.HasChildren).map((r) => r.Key);
    this.collapsedRowKeys = new Set(keys);
    this.recompute();
    this.CollapsedRowKeysChange.emit(Array.from(this.collapsedRowKeys));
    this.announce('Collapsed all pivot groups');
  }

  public SetSortDirection(direction: 'asc' | 'desc'): boolean {
    if (direction === this.sortDirection) return false;
    const beforeArgs = new BeforePivotSortChangeEventArgs(this, direction);
    this.BeforeSortChange.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      return false;
    }
    this.sortDirection = direction;
    this.recompute();
    this.AfterSortChange.emit(new AfterPivotSortChangeEventArgs(this, direction));
    this.announce(`Sorted rows ${direction === 'asc' ? 'ascending' : 'descending'}`);
    return true;
  }

  public ToggleSort(): boolean {
    return this.SetSortDirection(this.sortDirection === 'asc' ? 'desc' : 'asc');
  }

  public SetCellVisualization(mode: PivotCellVisualization): boolean {
    if (mode === this.cellVisualization) return false;
    const beforeArgs = new BeforePivotVisualizationChangeEventArgs(this, mode);
    this.BeforeVisualizationChange.emit(beforeArgs);
    if (beforeArgs.Cancel) return false;
    this.cellVisualization = mode;
    this.AfterVisualizationChange.emit(new AfterPivotVisualizationChangeEventArgs(this, mode));
    this.announce(`Visualization changed to ${mode}`);
    this.cdr.markForCheck();
    return true;
  }

  public ExportMatrix(): PivotExportMatrix {
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(this.Projection, this.showGrandTotals);
    this.ExportRequested.emit(matrix);
    return matrix;
  }

  public ExportCsv(): string {
    const matrix = this.ExportMatrix();
    const escapeCsv = (cell: string | number | null): string => {
      if (cell === null || cell === undefined) return '';
      if (typeof cell === 'number') {
        return String(cell);
      }
      const neutralized = /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : cell;
      return /[",\n\r]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
    };
    const csv = [
      matrix.Headers.map(escapeCsv).join(','),
      ...matrix.Rows.map((row) => row.map(escapeCsv).join(',')),
    ].join('\n');
    this.CsvExportRequested.emit(csv);
    this.announce('CSV exported');
    return csv;
  }

  public GetState(): PivotComponentState {
    return {
      CollapsedRowKeys: Array.from(this.collapsedRowKeys),
      SortDirection: this.sortDirection,
      CellVisualization: this.cellVisualization,
    };
  }

  public ApplyState(state: PivotComponentState): void {
    this.collapsedRowKeys = new Set(state.CollapsedRowKeys ?? []);
    this.sortDirection = state.SortDirection ?? 'asc';
    this.cellVisualization = state.CellVisualization ?? 'heatmap';
    this.recompute();
  }

  // ── Template Helpers ───────────────────────────────────────────────────────

  public GetRowIndentPx(row: PivotRow): number {
    return row.Depth * INDENT_STEP_PX;
  }

  public GetRowLabelText(row: PivotRow): string {
    return row.RowLabels[row.RowLabels.length - 1] ?? row.Key;
  }

  public GetCellRawValue(row: PivotRow, slot: PivotMetricColumnSlot): number | null {
    return row.DisplayCellValues.get(slot.ColumnKey)?.[slot.MetricIndex] ?? null;
  }

  public GetCellFormatted(row: PivotRow, slot: PivotMetricColumnSlot): string {
    return PivotAggregatorEngine.FormatValue(this.GetCellRawValue(row, slot), slot.MetricConfig);
  }

  public GetRowTotalFormatted(row: PivotRow, metricIndex: number): string {
    return PivotAggregatorEngine.FormatValue(
      row.DisplayRowTotalValues[metricIndex] ?? null,
      this.Projection.MetricConfigs[metricIndex],
    );
  }

  public GetColumnTotalFormatted(slot: PivotMetricColumnSlot): string {
    const val = this.Projection.DisplayColumnTotalValues.get(slot.ColumnKey)?.[slot.MetricIndex] ?? null;
    return PivotAggregatorEngine.FormatValue(val, slot.MetricConfig);
  }

  public GetGrandTotalFormatted(metricIndex: number): string {
    return PivotAggregatorEngine.FormatValue(
      this.Projection.DisplayGrandTotalValues[metricIndex] ?? null,
      this.Projection.MetricConfigs[metricIndex],
    );
  }

  public GetHeatmapBackground(row: PivotRow, slot: PivotMetricColumnSlot): string | null {
    if (this.cellVisualization !== 'heatmap' || row.IsSubtotal) return null;
    const ratio = this.computeMetricRatio(this.GetCellRawValue(row, slot), slot.MetricIndex);
    if (ratio === null) return null;
    const alpha = Math.round(HEATMAP_MIN_ALPHA_PCT + ratio * (HEATMAP_MAX_ALPHA_PCT - HEATMAP_MIN_ALPHA_PCT));
    return `color-mix(in srgb, var(--mj-brand-primary) ${alpha}%, var(--mj-bg-surface))`;
  }

  public GetDataBarWidthPct(row: PivotRow, slot: PivotMetricColumnSlot): number {
    if (this.cellVisualization !== 'databars' || row.IsSubtotal) return 0;
    const ratio = this.computeMetricRatio(this.GetCellRawValue(row, slot), slot.MetricIndex);
    return ratio === null ? 0 : Math.round(ratio * 100);
  }

  public OnCellActivate(row: PivotRow, slot: PivotMetricColumnSlot): void {
    const rawVal = this.GetCellRawValue(row, slot);
    const beforeArgs = new BeforePivotCellDrillDownEventArgs(this, row, slot.ColumnKey, slot.MetricIndex, rawVal);
    this.BeforeCellDrillDown.emit(beforeArgs);
    if (beforeArgs.Cancel) return;
    this.AfterCellDrillDown.emit(new AfterPivotCellDrillDownEventArgs(this, row, slot.ColumnKey, slot.MetricIndex, rawVal));
    this.announce(`Selected ${this.GetRowLabelText(row)}, ${slot.ColumnLabel}: ${this.GetCellFormatted(row, slot)}`);
  }

  public OnCellKeyDown(event: KeyboardEvent, row: PivotRow, slot: PivotMetricColumnSlot): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.OnCellActivate(row, slot);
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private recompute(): void {
    if (this.values.length === 0) {
      this.Projection = this.buildEmptyProjection();
      this.ColumnSlots = [];
      this.TotalSlots = [];
      this.cdr.markForCheck();
      return;
    }

    this.Projection = PivotAggregatorEngine.Build(
      this.records,
      {
        RowFields: this.rowFields,
        ColumnFields: this.columnFields,
        Values: this.values,
        BlankLabel: this.blankLabel,
        ShowSubtotals: this.showSubtotals,
        CollapsedRowKeys: Array.from(this.collapsedRowKeys),
        DateBuckets: this.dateBuckets,
        SortDirection: this.sortDirection,
      },
      this.schema,
      this.deniedFields,
    );

    const multi = this.Projection.MetricLabels.length > 1;
    const slots: PivotMetricColumnSlot[] = [];
    this.Projection.ColumnKeys.forEach((colKey, colIdx) => {
      const colLabel = this.Projection.ColumnHeaders[colIdx]?.join(' / ') || colKey;
      this.Projection.MetricConfigs.forEach((metricCfg, mIdx) => {
        const metricLabel = this.Projection.MetricLabels[mIdx] ?? metricCfg.Field;
        slots.push({
          ColumnKey: colKey,
          ColumnLabel: multi ? `${colLabel} — ${metricLabel}` : colLabel,
          MetricIndex: mIdx,
          MetricLabel: metricLabel,
          MetricConfig: metricCfg,
        });
      });
    });
    this.ColumnSlots = slots;
    this.TotalSlots = this.Projection.MetricConfigs.map((metricCfg, mIdx) => ({
      ColumnKey: '__total__',
      ColumnLabel: multi ? `Total — ${this.Projection.MetricLabels[mIdx]}` : 'Total',
      MetricIndex: mIdx,
      MetricLabel: this.Projection.MetricLabels[mIdx] ?? metricCfg.Field,
      MetricConfig: metricCfg,
    }));
    this.cdr.markForCheck();
  }

  private computeMetricRatio(value: number | null, metricIndex: number): number | null {
    if (value === null || !Number.isFinite(value)) return null;
    const bounds = this.Projection.MetricBoundsByIndex[metricIndex];
    if (!bounds) return null;
    const span = bounds.Max - bounds.Min;
    if (span <= 0) return value > 0 ? 1 : 0;
    return Math.max(0, Math.min(1, (value - bounds.Min) / span));
  }

  private buildEmptyProjection(): PivotTableProjection {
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

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    this.cdr.markForCheck();
  }
}
