/**
 * Pure L1 Vanilla DOM Pivot Controller (`MJPivotController`).
 *
 * Lifted from production `PivotViewRendererComponent`:
 * - Wraps L0 `PivotAggregatorEngine` with multi-level collapsible row hierarchies,
 *   bold parent subtotals, sticky left row-label columns, sticky single-metric Row Total column,
 *   and sticky bottom Grand Total footer row.
 * - Full production toolbar: summary stats pill (`N rows × M cols · Total`),
 *   Visualization Mode Segmented Switcher (`Plain` | `Heatmap` | `Data Bars`),
 *   Expand All / Collapse All buttons, and Compact Card Mode toggle.
 * - Token-based Heatmap cell tinting (`color-mix(in srgb, var(--mj-brand-primary) <pct>%, var(--mj-bg-surface))`)
 *   and proportional horizontal Data Bars behind numeric values.
 * - Clickable cell drilldown affordance (`SelectCell` -> `BeforePivotCellSelect`/`AfterPivotCellSelect`)
 *   plus RFC-4180 CSV/TSV/JSON export and WCAG 2.1 AA `role="treegrid"` keyboard navigation.
 */

import { PivotAggregatorEngine, type PivotTableProjection } from '../engines/pivot-aggregator.engine.js';
import {
  ResolvePivotCellFormat,
  ResolvePivotColumnTone,
  type ResolvedPivotCellFormat,
} from '../engines/pivot-conditional-format.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ExportColumnSpec, TabularExportSnapshot } from '../utils/export-workbook.util.js';
import type {
  PivotCellVisualization,
  PivotColorScalePreset,
  PivotIconSetPreset,
  PivotViewConfigSpec,
} from '../types/display-config.js';
import { NormalizePivotCellVisualization } from '../types/view-type-config-schemas.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  NextA11yId,
  OpenAccessibleModalDialog,
  EscapeCsvCell,
  EscapeTsvCell,
  MoveRovingFocus,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterPivotCellSelectEventArgs,
  AfterPivotRowToggleEventArgs,
  BeforePivotCellSelectEventArgs,
  BeforePivotRowToggleEventArgs,
  type BaseDisplayEventMap,
  type DisplayExportFormat,
} from './dom-events.js';

/** Persisted Pivot controller state. */
export interface PivotControllerState extends BaseDisplayControllerState<PivotViewConfigSpec> {
  collapsedRowKeys: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Pivot controller event map. */
export interface PivotEventMap extends BaseDisplayEventMap<PivotControllerState> {
  BeforePivotRowToggle: BeforePivotRowToggleEventArgs;
  AfterPivotRowToggle: AfterPivotRowToggleEventArgs;
  BeforePivotCellSelect: BeforePivotCellSelectEventArgs;
  AfterPivotCellSelect: AfterPivotCellSelectEventArgs;
}

const HEATMAP_MIN_ALPHA_PCT = 5; // Keep the faintest tint distinct from an empty cell.
const HEATMAP_MAX_ALPHA_PCT = 16; // Preserve contrast for negative figures on the darkest light-mode tints.
const HEATMAP_INTENSITY_DIVISOR = 100; // Normalizes 0..100 intensity percentage to 0..1 scalar
const HIERARCHY_BASE_INDENT_PX = 12; // Base left padding for depth-0 hierarchical row headers
const HIERARCHY_STEP_INDENT_PX = 20; // Per-level indentation increment for nested row hierarchy groups

const DEFAULT_PIVOT_CONFIG: PivotViewConfigSpec = {
  rowFields: [],
  columnFields: [],
  values: [{ field: '*', op: 'count', label: 'Count' }],
  showGrandTotals: true,
  showSubtotals: true,
  cellVisualization: 'none',
};

/** Pure L1 vanilla DOM Pivot table controller. */
export class MJPivotController extends BaseDisplayController<
  PivotViewConfigSpec,
  PivotControllerState,
  PivotEventMap
> {
  public readonly Modality = 'Pivot';
  private collapsedRowKeys: Set<string>;
  private lastProjection: PivotTableProjection | null = null;
  private selectedCellKey: string | null = null;
  private headerObserver?: ResizeObserver;

  constructor(options: BaseDisplayControllerOptions<PivotViewConfigSpec> = {}) {
    super(DEFAULT_PIVOT_CONFIG, options);
    this.collapsedRowKeys = new Set(this.config.collapsedRowKeys ?? []);
    this.MountIfProvided(options.Container);
  }

  public get Projection(): PivotTableProjection | null {
    return this.lastProjection;
  }

  public get CellVisualization(): PivotCellVisualization {
    return NormalizePivotCellVisualization(this.config as Record<string, unknown>);
  }

  public get CompactCardMode(): boolean {
    return Boolean(this.config.compactCardMode);
  }

  /** Filters empty leaf rows while preserving the full source dataset and aggregation. */
  public SetHideEmptyRows(hide: boolean): void {
    if (this.destroyed) return;
    this.config = { ...this.config, hideEmptyRows: hide };
    if (this.IsMounted) this.Refresh();
    this.Announce(hide ? 'Empty pivot rows hidden.' : 'Empty pivot rows shown.');
  }

  /** Switches conditional cell visualization (`none` | `heatmap` | `databars`). */
  public SetCellVisualization(mode: PivotCellVisualization): void {
    if (this.destroyed) return;
    this.config = { ...this.config, cellVisualization: mode };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Pivot cell visualization set to ${mode === 'none' ? 'plain' : mode}.`);
  }

  /** Switches the active semantic color scale preset. */
  public SetColorScale(scale: PivotColorScalePreset): void {
    if (this.destroyed) return;
    this.config = {
      ...this.config,
      colorScale: scale,
      colorByColumn: scale === 'distinct-columns' ? true : false,
    };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Pivot color scale set to ${scale}.`);
  }

  /** Toggles automatic distinct semantic colors per pivot column group. */
  public SetColorByColumn(enabled: boolean): void {
    if (this.destroyed) return;
    this.config = {
      ...this.config,
      colorByColumn: enabled,
      ...(enabled ? { colorScale: 'distinct-columns' } : this.config.colorScale === 'distinct-columns' ? { colorScale: 'brand' } : {}),
    };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Pivot color by column ${enabled ? 'enabled' : 'disabled'}.`);
  }

  /** Switches the built-in semantic icon set rendered alongside cell values. */
  public SetIconSet(iconSet: PivotIconSetPreset): void {
    if (this.destroyed) return;
    this.config = { ...this.config, iconSet };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Pivot icon set changed to ${iconSet}.`);
  }

  /** Toggles compact dashboard card layout mode. */
  public SetCompactCardMode(compact: boolean): void {
    if (this.destroyed) return;
    this.config = { ...this.config, compactCardMode: compact };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Pivot compact mode ${compact ? 'enabled' : 'disabled'}.`);
  }

  /** Collapses or expands a pivot parent row; cancelable via `BeforePivotRowToggle`. */
  public ToggleRow(rowKey: string): boolean {
    if (this.destroyed) return false;
    const collapsing = !this.collapsedRowKeys.has(rowKey);
    const before = new BeforePivotRowToggleEventArgs(this, rowKey, collapsing);
    if (!this.EmitBefore('BeforePivotRowToggle', before)) return false;

    if (collapsing) this.collapsedRowKeys.add(rowKey);
    else this.collapsedRowKeys.delete(rowKey);
    this.config = { ...this.config, collapsedRowKeys: Array.from(this.collapsedRowKeys) };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterPivotRowToggle', new AfterPivotRowToggleEventArgs(this, rowKey, collapsing));
    this.Announce(`Pivot row ${rowKey} ${collapsing ? 'collapsed' : 'expanded'}.`);
    return true;
  }

  /** Selects a pivot cell for drill-down inspection; cancelable via `BeforePivotCellSelect`. */
  public SelectCell(rowKey: string, columnKey: string, metricIndex: number, value: number | null): boolean {
    if (this.destroyed) return false;
    const before = new BeforePivotCellSelectEventArgs(this, rowKey, columnKey, metricIndex, value);
    if (!this.EmitBefore('BeforePivotCellSelect', before)) return false;
    this.selectedCellKey = `${rowKey}::${columnKey}::${metricIndex}`;
    this.syncSelectedCellHighlight();
    this.EmitAfter('AfterPivotCellSelect', new AfterPivotCellSelectEventArgs(this, rowKey, columnKey, metricIndex, value));
    this.Announce(`Selected cell ${rowKey} / ${columnKey}: ${value ?? 'empty'}.`);
    return true;
  }

  public override ExpandAll(): void {
    this.collapsedRowKeys.clear();
    this.config = { ...this.config, collapsedRowKeys: [] };
    super.ExpandAll();
  }

  public override CollapseAll(): void {
    if (this.lastProjection) {
      this.collapsedRowKeys = new Set(this.lastProjection.Rows.filter((r) => r.HasChildren).map((r) => r.Key));
      this.config = { ...this.config, collapsedRowKeys: Array.from(this.collapsedRowKeys) };
    }
    super.CollapseAll();
  }

  public override GetState(): PivotControllerState {
    return {
      ...super.GetState(),
      collapsedRowKeys: Array.from(this.collapsedRowKeys),
    };
  }

  protected override OnConfigChange(): void {
    this.collapsedRowKeys = new Set(this.config.collapsedRowKeys ?? []);
  }

  protected override OnStateApply(state: Partial<PivotControllerState>): void {
    if (state.collapsedRowKeys) {
      this.collapsedRowKeys = new Set(state.collapsedRowKeys);
    }
  }

  public override GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  public override GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    const projection = this.buildProjection(this.FilterRecords(records));
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(projection);
    const rowFieldCount = Math.max(1, (this.config.rowFields ?? []).length);
    const columns: ExportColumnSpec[] = matrix.Headers.map((header, idx) => ({
      Name: header,
      Header: header,
      Type: idx < rowFieldCount ? 'string' : 'number',
    }));
    const rows: DisplayRecord[] = matrix.Rows.map((rowArr) => {
      const rec: DisplayRecord = {};
      for (let i = 0; i < matrix.Headers.length; i++) {
        const raw = rowArr[i];
        rec[matrix.Headers[i]!] = raw === undefined ? null : raw;
      }
      return rec;
    });
    return { Columns: columns, Rows: rows };
  }

  protected override SerializeExport(format: DisplayExportFormat, records: readonly DisplayRecord[]): string {
    if (format === 'svg') return super.SerializeExport(format, records);
    const projection = this.buildProjection(records);
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(projection);
    if (format === 'json') {
      return `${JSON.stringify({ Headers: matrix.Headers, Rows: matrix.Rows }, null, 2)}\n`;
    }
    if (format === 'tsv') {
      return [matrix.Headers.map((h) => EscapeTsvCell(h)).join('\t'), ...matrix.Rows.map((r) => r.map((v) => EscapeTsvCell(v)).join('\t'))].join('\n');
    }
    return [matrix.Headers.map((h) => EscapeCsvCell(h)).join(','), ...matrix.Rows.map((r) => r.map((v) => EscapeCsvCell(v)).join(','))].join('\n');
  }

  /** Moves a field to rows, columns, or values for keyboard pivot reconfiguration (K4/K5). */
  public MoveFieldToZone(fieldName: string, zone: 'rows' | 'columns' | 'values'): void {
    const nextRowFields = (this.config.rowFields ?? []).filter((f) => f !== fieldName);
    const nextColFields = (this.config.columnFields ?? []).filter((f) => f !== fieldName);
    const nextValueFields = (this.config.values ?? []).filter((v) => v.field !== fieldName);
    if (zone === 'rows') {
      nextRowFields.push(fieldName);
    } else if (zone === 'columns') {
      nextColFields.push(fieldName);
    } else {
      const schemaField = this.GetVisibleFields().find((f) => f.Name === fieldName);
      const isNumeric = schemaField?.DataType === 'number';
      nextValueFields.push({ field: fieldName, op: isNumeric ? 'sum' : 'count' });
    }
    this.config = {
      ...this.config,
      rowFields: nextRowFields,
      columnFields: nextColFields,
      values: nextValueFields,
    };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Moved field ${fieldName} to ${zone}.`);
  }

  /** Opens an accessible dialog to move fields between Rows, Columns, and Values (K4/K5). */
  public OpenFieldReorderDialog(opener?: HTMLElement | null): void {
    if (!this.rootElement) return;
    const doc = this.rootElement.ownerDocument;
    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: 'Reorder pivot fields',
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => { untrackOverlay?.(); untrackOverlay = null; },
      RestoreFocus: () => {
        const reorderBtn = this.rootElement?.querySelector<HTMLElement>('[data-mj-pivot-reorder="true"]');
        if (reorderBtn) { FocusElementWithClearance(reorderBtn); return; }
        this.FocusItemOrContainer();
      },
      RenderBody: (body, dismiss) => {
        const renderFields = (): void => {
          body.textContent = '';
          const visibleFields = this.GetVisibleFields();
          const rowSet = new Set(this.config.rowFields ?? []);
          const colSet = new Set(this.config.columnFields ?? []);
          const valSet = new Set((this.config.values ?? []).map((v) => v.field));

          for (const field of visibleFields) {
            const currentZone = rowSet.has(field.Name)
              ? 'rows'
              : colSet.has(field.Name)
                ? 'columns'
                : valSet.has(field.Name)
                  ? 'values'
                  : 'rows';
            const row = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-field' });
            const selectId = NextA11yId('pivot-zone');
            row.appendChild(CreateHtmlElement(doc, 'label', { for: selectId }, field.DisplayName));
            const sel = CreateHtmlElement(doc, 'select', {
              id: selectId,
              'data-mj-pivot-field-zone': field.Name,
            });
            for (const z of ['rows', 'columns', 'values'] as const) {
              const opt = CreateHtmlElement(doc, 'option', { value: z }, z[0]!.toUpperCase() + z.slice(1));
              if (z === currentZone) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => {
              this.MoveFieldToZone(field.Name, sel.value as 'rows' | 'columns' | 'values');
              renderFields();
            });
            row.appendChild(sel);
            body.appendChild(row);
          }

          const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
          const done = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-a11y-action-btn' }, 'Done');
          done.addEventListener('click', dismiss);
          footer.appendChild(done);
          body.appendChild(footer);
        };
        renderFields();
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = this.buildProjection(records);
    this.lastProjection = projection;
    const cellViz = NormalizePivotCellVisualization(this.config as Record<string, unknown>);
    const isCompact = Boolean(this.config.compactCardMode);
    const useHierarchy = projection.RowFields.length > 1 && this.config.showSubtotals !== false;
    const hasHierarchyControls = projection.Rows.some((r) => r.HasChildren) || this.collapsedRowKeys.size > 0;

    const shell = CreateHtmlElement(doc, 'div', {
      class: `mj-pivot-shell${isCompact ? ' mj-pivot-shell--compact' : ''}`,
      'data-mj-pivot-shell': 'true',
    });

    shell.appendChild(this.renderToolbar(doc, projection, cellViz, isCompact, hasHierarchyControls));

    if (projection.OmittedFlsFields.length > 0) {
      shell.appendChild(
        CreateHtmlElement(
          doc,
          'div',
          { class: 'mj-pivot-fls-notice' },
          `Omitted restricted fields: ${projection.OmittedFlsFields.join(', ')}`,
        ),
      );
    }

    const scrollWrap = CreateHtmlElement(doc, 'div', { class: 'mj-pivot-scroll' });
    const rowHeaderSpan = useHierarchy ? 1 : Math.max(1, projection.RowFields.length);
    const metricCount = Math.max(1, projection.MetricLabels.length);
    const totalColCount = rowHeaderSpan + (projection.ColumnKeys.length + 1) * metricCount;

    const table = CreateHtmlElement(doc, 'table', {
      class: 'mj-pivot-table',
      role: 'treegrid',
      'aria-label': this.ariaLabel,
      'aria-colcount': String(totalColCount),
      'data-mj-pivot': 'true',
      'data-cell-viz': cellViz,
    });

    table.appendChild(this.renderHead(doc, projection, useHierarchy));
    const tbody = doc.createElement('tbody');
    const rowElements: HTMLElement[] = [];
    const dataCells: HTMLElement[] = [];

    for (const row of projection.Rows) {
      const tr = CreateHtmlElement(doc, 'tr', {
        class: `mj-pivot-row${row.IsSubtotal ? ' mj-pivot-subtotal-row' : ''}`,
        role: 'row',
        'aria-level': String(row.Depth + 1),
        ...(row.HasChildren ? { 'aria-expanded': String(!row.IsCollapsed) } : {}),
        'data-pivot-row-key': row.Key,
        'data-depth': String(row.Depth),
        'data-subtotal': String(row.IsSubtotal),
      });
      this.RegisterItemElement(row.Key, tr);

      if (useHierarchy) {
        const labelTh = CreateHtmlElement(doc, 'th', {
          class: `mj-pivot-row-label mj-pivot-sticky-left${row.IsSubtotal ? ' mj-pivot-row-label--subtotal' : ''}`,
          role: 'rowheader',
          scope: 'row',
        });
        labelTh.style.paddingLeft = `${HIERARCHY_BASE_INDENT_PX + row.Depth * HIERARCHY_STEP_INDENT_PX}px`;
        const inner = CreateHtmlElement(doc, 'span', { class: 'mj-pivot-hierarchy-cell' });
        const labelText = row.RowLabels[row.RowLabels.length - 1] ?? row.Key;
        if (row.HasChildren) {
          const toggleBtn = CreateHtmlElement(
            doc,
            'button',
            {
              type: 'button',
              class: 'mj-pivot-collapse-btn',
              'aria-expanded': String(!row.IsCollapsed),
              'aria-label': `${row.IsCollapsed ? 'Expand' : 'Collapse'} ${labelText}`,
            },
            row.IsCollapsed ? '▸' : '▾',
          );
          this.Listen(toggleBtn, 'click', (e) => {
            e.stopPropagation();
            this.ToggleRow(row.Key);
          });
          inner.appendChild(toggleBtn);
        }
        inner.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-row-label-text' }, labelText));
        if (row.IsCollapsed) {
          inner.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-collapsed-badge' }, '(collapsed)'));
        }
        labelTh.appendChild(inner);
        tr.appendChild(labelTh);
      } else {
        const labels = row.RowLabels.length > 0 ? row.RowLabels : ['All Records'];
        labels.forEach((lbl, lIdx) => {
          const labelTh = CreateHtmlElement(
            doc,
            'th',
            {
              class: `mj-pivot-row-label${lIdx === 0 ? ' mj-pivot-sticky-left' : ''}`,
              role: 'rowheader',
              scope: 'row',
            },
            lbl,
          );
          tr.appendChild(labelTh);
        });
      }

      for (let cIdx = 0; cIdx < projection.ColumnKeys.length; cIdx++) {
        const colKey = projection.ColumnKeys[cIdx] ?? '';
        const colLabel = (projection.ColumnHeaders[cIdx] ?? [colKey]).join(' / ');
        const vals = row.DisplayCellValues.get(colKey) ?? [];
        projection.MetricLabels.forEach((metricLabel, mIdx) => {
          const val = vals[mIdx] ?? null;
          const metricCfg = projection.MetricConfigs[mIdx];
          const formatted = PivotAggregatorEngine.FormatValue(val, metricCfg);
          const cellId = `${row.Key}::${colKey}::${mIdx}`;
          const isSelected = this.selectedCellKey === cellId;
          const fmt: ResolvedPivotCellFormat | null = !row.IsSubtotal
            ? ResolvePivotCellFormat({
                Value: val,
                Bounds: projection.MetricBoundsByIndex[mIdx],
                ColumnKey: colKey,
                ColumnLabel: colLabel,
                ColumnIndex: cIdx,
                MetricField: metricCfg?.Field ?? null,
                MetricLabel: metricLabel ?? metricCfg?.Label ?? null,
                Config: this.config,
              })
            : null;
          const applyHeatmap =
            cellViz === 'heatmap' && fmt !== null && val !== null && Number.isFinite(val) && fmt.IntensityPct > 0;

          const td = CreateHtmlElement(doc, 'td', {
            class: `mj-pivot-cell${row.IsSubtotal ? ' mj-pivot-cell--subtotal' : ''}${applyHeatmap ? ' mj-pivot-cell--heatmap' : ''}${isSelected ? ' selected' : ''}`,
            role: 'gridcell',
            'data-col-key': colKey,
            'data-metric-idx': String(mIdx),
            'data-pivot-cell-id': cellId,
            'data-mj-roving-group': 'pivot-cells',
            'aria-selected': String(isSelected),
            ...(fmt && cellViz !== 'none' ? { 'data-mj-pivot-tone': fmt.CellTone } : {}),
          });
          this.styleMetric(td, mIdx, val);

          if (fmt?.AriaLabel) {
            td.title = `${formatted} · ${fmt.AriaLabel}`;
          }

          if (applyHeatmap && fmt) {
            const alphaPct = this.computeHeatmapAlphaPct(fmt.IntensityPct);
            td.style.setProperty('--mj-pivot-heat-pct', `${alphaPct}%`);
          }

          if (cellViz === 'databars' && !row.IsSubtotal && fmt) {
            const pct = this.computeDataBarPct(val, projection.MetricBoundsByIndex[mIdx]);
            if (pct > 0) {
              const barBg = CreateHtmlElement(doc, 'span', {
                class: 'mj-pivot-databar-bg',
                'aria-hidden': 'true',
                'data-mj-pivot-databar': 'true',
                'data-mj-pivot-tone': fmt.BarTone,
              });
              barBg.style.width = `${pct}%`;
              td.appendChild(barBg);
            }
          }

          const cellContent = CreateHtmlElement(doc, 'span', { class: 'mj-pivot-cell-content' });
          const valueEl = CreateHtmlElement(doc, 'span', { class: 'mj-pivot-cell-value' }, formatted);
          const iconEl = fmt?.IconClass
            ? CreateHtmlElement(doc, 'i', {
                class: `mj-pivot-cell-icon ${fmt.IconClass}`,
                'data-mj-pivot-icon': 'true',
                'data-mj-pivot-tone': fmt.IconTone,
                'aria-hidden': 'true',
              })
            : null;

          if (iconEl && fmt?.IconPosition !== 'end') {
            cellContent.appendChild(iconEl);
          }
          cellContent.appendChild(valueEl);
          if (iconEl && fmt?.IconPosition === 'end') {
            cellContent.appendChild(iconEl);
          }
          if (fmt?.AriaLabel) {
            cellContent.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-sr-only' }, ` (${fmt.AriaLabel})`));
          }
          td.appendChild(cellContent);

          this.Listen(td, 'click', () => this.SelectCell(row.Key, colKey, mIdx, val));
          this.Listen(td, 'keydown', (ev) => {
            if (!this.keyboardNavigation) return;
            const ke = ev as KeyboardEvent;
            const cIdx = dataCells.indexOf(td);
            if (ke.key === 'Enter' || ke.key === ' ') {
              ke.preventDefault();
              this.SelectCell(row.Key, colKey, mIdx, val);
            } else if (ke.key === 'ArrowRight') {
              ke.preventDefault();
              MoveRovingFocus(dataCells, cIdx, 1);
            } else if (ke.key === 'ArrowLeft') {
              ke.preventDefault();
              MoveRovingFocus(dataCells, cIdx, -1);
            } else if (ke.key === 'ArrowDown' || ke.key === 'ArrowUp') {
              ke.preventDefault();
              const cellsPerRow = Math.max(1, projection.ColumnKeys.length * projection.MetricLabels.length);
              const nextIdx = cIdx + (ke.key === 'ArrowDown' ? cellsPerRow : -cellsPerRow);
              if (nextIdx >= 0 && nextIdx < dataCells.length) {
                SetRovingTabIndex(dataCells, nextIdx);
                FocusElementWithClearance(dataCells[nextIdx]);
              }
            } else if (ke.key === 'Home') {
              ke.preventDefault();
              const cellsPerRow = Math.max(1, projection.ColumnKeys.length * projection.MetricLabels.length);
              const rowStart = Math.floor(cIdx / cellsPerRow) * cellsPerRow;
              SetRovingTabIndex(dataCells, rowStart);
              FocusElementWithClearance(dataCells[rowStart]);
            } else if (ke.key === 'End') {
              ke.preventDefault();
              const cellsPerRow = Math.max(1, projection.ColumnKeys.length * projection.MetricLabels.length);
              const rowEnd = Math.min(dataCells.length - 1, Math.floor(cIdx / cellsPerRow) * cellsPerRow + cellsPerRow - 1);
              SetRovingTabIndex(dataCells, rowEnd);
              FocusElementWithClearance(dataCells[rowEnd]);
            }
          });
          dataCells.push(td);
          tr.appendChild(td);
        });
      }

      // Multi-metric total groups scroll together to avoid stacking at right: 0.
      projection.MetricLabels.forEach((_, mIdx) => {
        const totalVal = row.DisplayRowTotalValues[mIdx] ?? null;
        const formatted = PivotAggregatorEngine.FormatValue(totalVal, projection.MetricConfigs[mIdx]);
        const totalTd = CreateHtmlElement(doc, 'td', {
          class: `mj-pivot-row-total${row.IsSubtotal ? ' mj-pivot-cell--subtotal' : ''}`,
          role: 'gridcell',
          'data-pivot-row-total': 'true',
          'aria-label': `${row.IsSubtotal ? 'Subtotal' : 'Row total'} for ${row.RowLabels.join(' / ') || row.Key}: ${formatted}`,
        });
        this.styleMetric(totalTd, mIdx, totalVal, metricCount);
        totalTd.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-cell-value' }, formatted));
        tr.appendChild(totalTd);
      });

      this.Listen(tr, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ShouldIgnoreItemKeydown(ke)) return;
        const key = ke.key;
        const idx = rowElements.indexOf(tr);
        if (key === 'ArrowDown') {
          ke.preventDefault();
          MoveRovingFocus(rowElements, idx, 1);
        } else if (key === 'ArrowUp') {
          ke.preventDefault();
          MoveRovingFocus(rowElements, idx, -1);
        } else if (key === 'ArrowRight' && row.HasChildren && row.IsCollapsed) {
          ke.preventDefault();
          this.ToggleRow(row.Key);
        } else if (key === 'ArrowLeft' && row.HasChildren && !row.IsCollapsed) {
          ke.preventDefault();
          this.ToggleRow(row.Key);
        }
      });

      rowElements.push(tr);
      tbody.appendChild(tr);
    }

    if (dataCells.length > 0) {
      for (const r of rowElements) r.setAttribute('tabindex', '-1');
      SetRovingTabIndex(dataCells, 0);
    } else {
      SetRovingTabIndex(rowElements, 0);
    }
    table.appendChild(tbody);

    if (this.config.showGrandTotals !== false && projection.Rows.length > 0) {
      table.appendChild(this.renderGrandTotalFooter(doc, projection, rowHeaderSpan));
    }

    scrollWrap.appendChild(table);
    shell.appendChild(scrollWrap);
    content.appendChild(shell);
    if (metricCount > 1) this.observeHeader(table);
  }

  protected override CleanupBeforeRender(): void {
    this.headerObserver?.disconnect();
    this.headerObserver = undefined;
  }

  /** Keep the second sticky header aligned after font loading, zoom, and container changes. */
  private observeHeader(table: HTMLTableElement): void {
    const firstRow = table.tHead?.rows[0];
    if (!firstRow) return;
    const measure = (): void => {
      const height = firstRow.getBoundingClientRect().height;
      if (height > 0) table.style.setProperty('--mj-pivot-head-row1-h', `${height}px`);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      this.headerObserver = new ResizeObserver(measure);
      this.headerObserver.observe(firstRow);
    }
  }

  /** Apply the same group boundary and sign treatment to header, body and footer. */
  private styleMetric(cell: HTMLTableCellElement, index: number, value: number | null, totalMetricCount?: number): void {
    if (index === 0) {
      cell.classList.add('mj-pivot-group-start');
      if (totalMetricCount) cell.classList.add('mj-pivot-total-group-start');
      if (totalMetricCount === 1) cell.classList.add('mj-pivot-sticky-right');
    }
    if (value !== null && value < 0) cell.classList.add('mj-pivot-cell--negative');
  }

  private renderToolbar(
    doc: Document,
    projection: PivotTableProjection,
    cellViz: PivotCellVisualization,
    isCompact: boolean,
    hasHierarchyControls: boolean,
  ): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-pivot-toolbar',
      role: 'toolbar',
      'aria-label': `${this.ariaLabel} controls`,
      'data-mj-pivot-toolbar': 'true',
    });

    const left = CreateHtmlElement(doc, 'div', { class: 'mj-pivot-toolbar-left' });
    if (!this.config.hideToolbarTitle) {
      left.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-title' }, this.ariaLabel));
    }
    const leafRows = projection.Rows.filter((r) => !r.IsSubtotal).length;
    const grandVal = projection.DisplayGrandTotalValues[0];
    const grandLabel =
      grandVal !== null && grandVal !== undefined
        ? PivotAggregatorEngine.FormatValue(grandVal, projection.MetricConfigs[0])
        : String(projection.TotalInputRecords);
    const statsText = `${leafRows} ${leafRows === 1 ? 'row' : 'rows'} × ${projection.ColumnKeys.length} ${projection.ColumnKeys.length === 1 ? 'col' : 'cols'} · Total ${grandLabel}`;
    left.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-summary-pill', 'data-mj-pivot-stats': 'true' }, statsText));

    const right = CreateHtmlElement(doc, 'div', { class: 'mj-pivot-toolbar-right' });

    const vizGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-pivot-viz-toggle',
      role: 'group',
      'aria-label': 'Cell visualization mode',
      'data-mj-pivot-viz-switcher': 'true',
    });
    const vizModes: ReadonlyArray<{ Key: PivotCellVisualization; Label: string }> = [
      { Key: 'none', Label: 'Plain' },
      { Key: 'heatmap', Label: 'Heatmap' },
      { Key: 'databars', Label: 'Data Bars' },
    ];
    for (const m of vizModes) {
      const btn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-pivot-viz-btn${cellViz === m.Key ? ' active' : ''}`,
          'aria-pressed': String(cellViz === m.Key),
          'data-pivot-viz': m.Key,
        },
        m.Label,
      );
      this.Listen(btn, 'click', () => this.SetCellVisualization(m.Key));
      vizGroup.appendChild(btn);
    }
    right.appendChild(vizGroup);
    if (projection.HasEmptyRows) right.appendChild(this.renderEmptyRowsToggle(doc));

    const reorderBtn = CreateHtmlElement(
      doc,
      'button',
      {
        type: 'button',
        class: 'mj-pivot-action-btn',
        'aria-label': 'Reorder pivot fields between rows, columns, and values',
        'data-mj-pivot-reorder': 'true',
      },
      'Reorder fields',
    );
    this.Listen(reorderBtn, 'click', () => this.OpenFieldReorderDialog(reorderBtn));
    right.appendChild(reorderBtn);

    if (hasHierarchyControls) {
      const expandBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: 'mj-pivot-action-btn',
          'data-mj-pivot-expand-all': 'true',
          title: 'Expand all groups',
        },
        'Expand All',
      );
      this.Listen(expandBtn, 'click', () => this.ExpandAll());
      right.appendChild(expandBtn);

      const collapseBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: 'mj-pivot-action-btn',
          'data-mj-pivot-collapse-all': 'true',
          title: 'Collapse all groups',
        },
        'Collapse All',
      );
      this.Listen(collapseBtn, 'click', () => this.CollapseAll());
      right.appendChild(collapseBtn);
    }

    const compactBtn = CreateHtmlElement(
      doc,
      'button',
      {
        type: 'button',
        class: `mj-pivot-action-btn${isCompact ? ' active' : ''}`,
        'aria-pressed': String(isCompact),
        'data-mj-pivot-compact-toggle': 'true',
        title: 'Toggle compact card density',
      },
      isCompact ? 'Standard' : 'Compact',
    );
    this.Listen(compactBtn, 'click', () => this.SetCompactCardMode(!isCompact));
    right.appendChild(compactBtn);

    toolbar.appendChild(left);
    toolbar.appendChild(right);
    return toolbar;
  }

  private renderEmptyRowsToggle(doc: Document): HTMLButtonElement {
    const hidden = Boolean(this.config.hideEmptyRows);
    const button = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-pivot-action-btn',
      'data-mj-pivot-empty-toggle': 'true',
      title: hidden ? 'Show empty rows' : 'Hide empty rows',
    }, hidden ? 'Show empty' : 'Hide empty');
    this.Listen(button, 'click', () => {
      this.SetHideEmptyRows(!hidden);
      const replacement = this.contentElement?.querySelector<HTMLButtonElement>('[data-mj-pivot-empty-toggle]');
      if (replacement) FocusElementWithClearance(replacement);
    });
    return button;
  }

  private renderHead(doc: Document, projection: PivotTableProjection, useHierarchy: boolean): HTMLTableSectionElement {
    const thead = doc.createElement('thead');
    const metricCount = Math.max(1, projection.MetricLabels.length);
    const hasMultiMetrics = projection.MetricLabels.length > 1;
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });

    if (useHierarchy) {
      tr.appendChild(
        CreateHtmlElement(
          doc,
          'th',
          { class: 'mj-pivot-row-header mj-pivot-sticky-left mj-pivot-sticky-corner', role: 'columnheader', scope: 'col' },
          projection.RowFields.join(' / ') || 'Row',
        ),
      );
    } else if (projection.RowFields.length > 0) {
      projection.RowFields.forEach((rf, idx) => {
        tr.appendChild(
          CreateHtmlElement(
            doc,
            'th',
            {
              class: `mj-pivot-row-header${idx === 0 ? ' mj-pivot-sticky-left mj-pivot-sticky-corner' : ''}`,
              role: 'columnheader',
              scope: 'col',
            },
            rf,
          ),
        );
      });
    } else {
      tr.appendChild(
        CreateHtmlElement(
          doc,
          'th',
          { class: 'mj-pivot-row-header mj-pivot-sticky-left mj-pivot-sticky-corner', role: 'columnheader', scope: 'col' },
          'Summary',
        ),
      );
    }

    if (hasMultiMetrics) {
      for (const label of Array.from(tr.cells)) label.rowSpan = 2;
    }

    for (let c = 0; c < projection.ColumnKeys.length; c++) {
      const colKey = projection.ColumnKeys[c] ?? 'Total';
      const colLabel = (projection.ColumnHeaders[c] ?? [colKey]).join(' / ');
      const headerText = hasMultiMetrics ? colLabel : `${colLabel} (${projection.MetricLabels[0] ?? 'Value'})`;
      const colTone = ResolvePivotColumnTone({
        ColumnKey: colKey,
        ColumnLabel: colLabel,
        ColumnIndex: c,
        MetricField: hasMultiMetrics ? null : (projection.MetricConfigs[0]?.Field ?? null),
        MetricLabel: hasMultiMetrics ? null : (projection.MetricLabels[0] ?? null),
        Config: this.config,
      });
      const th = CreateHtmlElement(doc, 'th', {
        class: 'mj-pivot-col-header mj-pivot-group-start',
        role: 'columnheader',
        scope: 'col',
        ...(hasMultiMetrics ? { colspan: String(metricCount) } : {}),
        ...(colTone ? { 'data-mj-pivot-tone': colTone, 'data-mj-pivot-col-tone': colTone } : {}),
      });
      if (colTone) {
        const wrap = CreateHtmlElement(doc, 'span', { class: 'mj-pivot-col-header-inner' });
        wrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-pivot-col-swatch', 'aria-hidden': 'true' }));
        wrap.appendChild(CreateHtmlElement(doc, 'span', {}, headerText));
        th.appendChild(wrap);
      } else {
        th.textContent = headerText;
      }
      tr.appendChild(th);
    }

    const totalHeader = CreateHtmlElement(doc, 'th', {
      class: 'mj-pivot-col-header mj-pivot-total-header',
      role: 'columnheader',
      scope: 'col',
      ...(hasMultiMetrics ? { colspan: String(metricCount) } : {}),
    }, 'Total');
    this.styleMetric(totalHeader, 0, null, metricCount);
    tr.appendChild(totalHeader);
    thead.appendChild(tr);

    if (hasMultiMetrics) {
      const subTr = CreateHtmlElement(doc, 'tr', { role: 'row' });
      for (let c = 0; c <= projection.ColumnKeys.length; c++) {
        const total = c === projection.ColumnKeys.length;
        projection.MetricLabels.forEach((label, index) => {
          const th = CreateHtmlElement(doc, 'th', {
            class: `mj-pivot-metric-sub${total ? ' mj-pivot-total-header' : ''}`,
            scope: 'col',
          }, label);
          this.styleMetric(th, index, null, total ? metricCount : undefined);
          subTr.appendChild(th);
        });
      }
      thead.appendChild(subTr);
    }

    return thead;
  }

  private renderGrandTotalFooter(
    doc: Document,
    projection: PivotTableProjection,
    rowHeaderSpan: number,
  ): HTMLTableSectionElement {
    const tfoot = CreateHtmlElement(doc, 'tfoot', { class: 'mj-pivot-sticky-footer', 'data-mj-pivot-grand-total': 'true' });
    const tr = CreateHtmlElement(doc, 'tr', { class: 'mj-pivot-grand-total-row', role: 'row' });
    tr.appendChild(
      CreateHtmlElement(
        doc,
        'th',
        {
          class: 'mj-pivot-row-label mj-pivot-sticky-left mj-pivot-grand-total-label',
          scope: 'row',
          ...(rowHeaderSpan > 1 ? { colspan: String(rowHeaderSpan) } : {}),
        },
        'Grand Total',
      ),
    );

    for (const colKey of projection.ColumnKeys) {
      const colTotals = projection.DisplayColumnTotalValues.get(colKey) ?? [];
      projection.MetricLabels.forEach((_, mIdx) => {
        const val = colTotals[mIdx] ?? null;
        const formatted = PivotAggregatorEngine.FormatValue(val, projection.MetricConfigs[mIdx]);
        const td = CreateHtmlElement(doc, 'td', { class: 'mj-pivot-col-total', role: 'gridcell' }, formatted);
        this.styleMetric(td, mIdx, val);
        tr.appendChild(td);
      });
    }

    projection.MetricLabels.forEach((_, mIdx) => {
      const val = projection.DisplayGrandTotalValues[mIdx] ?? null;
      const formatted = PivotAggregatorEngine.FormatValue(val, projection.MetricConfigs[mIdx]);
      const td = CreateHtmlElement(doc, 'td', { class: 'mj-pivot-grand-total-cell', role: 'gridcell' }, formatted);
      this.styleMetric(td, mIdx, val, projection.MetricLabels.length);
      tr.appendChild(td);
    });

    tfoot.appendChild(tr);
    return tfoot;
  }

  private computeHeatmapAlphaPct(intensityPct: number): number {
    const ratio = Math.max(0, Math.min(1, intensityPct / HEATMAP_INTENSITY_DIVISOR));
    return Math.round(HEATMAP_MIN_ALPHA_PCT + ratio * (HEATMAP_MAX_ALPHA_PCT - HEATMAP_MIN_ALPHA_PCT));
  }

  private computeDataBarPct(val: number | null, bounds?: { Min: number; Max: number }): number {
    if (val === null || !Number.isFinite(val) || !bounds) return 0;
    const maxAbs = Math.max(Math.abs(bounds.Max), Math.abs(bounds.Min));
    if (maxAbs <= 0) return 0;
    return Math.round(Math.max(0, Math.min(100, (Math.abs(val) / maxAbs) * 100)));
  }

  private syncSelectedCellHighlight(): void {
    if (!this.contentElement) return;
    this.contentElement.querySelectorAll('td[data-pivot-cell-id]').forEach((el) => {
      const match = el.getAttribute('data-pivot-cell-id') === this.selectedCellKey;
      el.classList.toggle('selected', match);
      el.setAttribute('aria-selected', String(match));
    });
  }

  private buildProjection(records: readonly DisplayRecord[]): PivotTableProjection {
    return PivotAggregatorEngine.Build(
      records,
      {
        RowFields: this.config.rowFields ?? [],
        ColumnFields: this.config.columnFields ?? [],
        Values: (this.config.values ?? [{ field: '*', op: 'count', label: 'Count' }]).map((v) => ({
          Field: v.field,
          Op: v.op,
          Label: v.label,
          ShowAs: v.showAs,
          Format: v.format,
          CurrencyCode: v.currencyCode,
          Decimals: v.decimals,
        })),
        BlankLabel: this.config.blankLabel,
        ShowSubtotals: this.config.showSubtotals,
        HideEmptyRows: this.config.hideEmptyRows,
        CollapsedRowKeys: Array.from(this.collapsedRowKeys),
        DateBuckets: this.config.dateBuckets,
        SortDirection: this.config.sortDirection,
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
  }
}
