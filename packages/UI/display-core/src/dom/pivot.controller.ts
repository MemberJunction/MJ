/**
 * Pure L1 Vanilla DOM Pivot Controller (`MJPivotController`).
 * Wraps L0 `PivotAggregatorEngine` with collapsible multi-level rows,
 * subtotals, grand totals, heatmap/data-bar indicators, RFC-4180 CSV/TSV export,
 * and WCAG 2.1 AA `role="treegrid"` keyboard navigation.
 */

import { PivotAggregatorEngine, type PivotTableProjection } from '../engines/pivot-aggregator.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { PivotViewConfigSpec } from '../types/display-config.js';
import { NormalizePivotCellVisualization } from '../types/view-type-config-schemas.js';
import {
  CreateHtmlElement,
  EscapeCsvCell,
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

  constructor(options: BaseDisplayControllerOptions<PivotViewConfigSpec> = {}) {
    super(DEFAULT_PIVOT_CONFIG, options);
    this.collapsedRowKeys = new Set(this.config.collapsedRowKeys ?? []);
    this.MountIfProvided(options.Container);
  }

  public get Projection(): PivotTableProjection | null {
    return this.lastProjection;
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

  protected override SerializeExport(format: DisplayExportFormat, records: readonly DisplayRecord[]): string {
    if (format === 'svg') return super.SerializeExport(format, records);
    const projection = this.buildProjection(records);
    const matrix = PivotAggregatorEngine.FlattenToExportMatrix(projection);
    if (format === 'json') {
      return `${JSON.stringify({ Headers: matrix.Headers, Rows: matrix.Rows }, null, 2)}\n`;
    }
    if (format === 'tsv') {
      return [matrix.Headers.join('\t'), ...matrix.Rows.map((r) => r.map((v) => v ?? '').join('\t'))].join('\n');
    }
    return [matrix.Headers.map(EscapeCsvCell).join(','), ...matrix.Rows.map((r) => r.map(EscapeCsvCell).join(','))].join('\n');
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const projection = this.buildProjection(records);
    this.lastProjection = projection;
    const cellViz = NormalizePivotCellVisualization(this.config as Record<string, unknown>);

    const table = CreateHtmlElement(doc, 'table', {
      role: 'treegrid',
      'aria-label': this.ariaLabel,
      'aria-colcount': String(1 + projection.ColumnKeys.length * Math.max(1, projection.MetricLabels.length)),
      'data-mj-pivot': 'true',
      'data-cell-viz': cellViz,
    });

    table.appendChild(this.renderHead(doc, projection));
    const tbody = doc.createElement('tbody');
    const rowElements: HTMLElement[] = [];
    const dataCells: HTMLElement[] = [];

    for (const row of projection.Rows) {
      const tr = CreateHtmlElement(doc, 'tr', {
        role: 'row',
        'aria-level': String(row.Depth + 1),
        ...(row.HasChildren ? { 'aria-expanded': String(!row.IsCollapsed) } : {}),
        'data-pivot-row-key': row.Key,
        'data-subtotal': String(row.IsSubtotal),
      });
      this.RegisterItemElement(row.Key, tr);

      const labelTd = CreateHtmlElement(doc, 'th', { role: 'rowheader', scope: 'row' });
      const labelText = row.RowLabels[row.RowLabels.length - 1] ?? row.Key;
      if (row.HasChildren) {
        const toggleBtn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          'aria-expanded': String(!row.IsCollapsed),
          'aria-label': `${row.IsCollapsed ? 'Expand' : 'Collapse'} ${labelText}`,
        }, `${row.IsCollapsed ? '▸' : '▾'} ${labelText}`);
        this.Listen(toggleBtn, 'click', () => this.ToggleRow(row.Key));
        labelTd.appendChild(toggleBtn);
      } else {
        labelTd.textContent = labelText;
      }
      tr.appendChild(labelTd);

      for (const colKey of projection.ColumnKeys) {
        const vals = row.DisplayCellValues.get(colKey) ?? [];
        projection.MetricLabels.forEach((_, mIdx) => {
          const val = vals[mIdx] ?? null;
          const td = CreateHtmlElement(doc, 'td', {
            role: 'gridcell',
            'data-col-key': colKey,
            'data-metric-idx': String(mIdx),
            'data-mj-roving-group': 'pivot-cells',
          }, val === null ? '—' : String(val));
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
            }
          });
          dataCells.push(td);
          tr.appendChild(td);
        });
      }

      this.Listen(tr, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ShouldIgnoreItemKeydown(ke)) return;
        const key = ke.key;
        const idx = rowElements.indexOf(tr);
        if (key === 'ArrowDown') { ke.preventDefault(); MoveRovingFocus(rowElements, idx, 1); }
        else if (key === 'ArrowUp') { ke.preventDefault(); MoveRovingFocus(rowElements, idx, -1); }
        else if (key === 'ArrowRight' && row.HasChildren && row.IsCollapsed) { ke.preventDefault(); this.ToggleRow(row.Key); }
        else if (key === 'ArrowLeft' && row.HasChildren && !row.IsCollapsed) { ke.preventDefault(); this.ToggleRow(row.Key); }
      });

      rowElements.push(tr);
      tbody.appendChild(tr);
    }

    SetRovingTabIndex(rowElements, 0);
    SetRovingTabIndex(dataCells, 0);
    table.appendChild(tbody);
    content.appendChild(table);
  }

  private renderHead(doc: Document, projection: PivotTableProjection): HTMLTableSectionElement {
    const thead = doc.createElement('thead');
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
    tr.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col' }, projection.RowFields.join(' / ') || 'Row'));
    for (let c = 0; c < projection.ColumnKeys.length; c++) {
      const colLabel = (projection.ColumnHeaders[c] ?? [projection.ColumnKeys[c] ?? 'Total']).join(' / ');
      for (const mLabel of projection.MetricLabels) {
        tr.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col' }, `${colLabel} (${mLabel})`));
      }
    }
    thead.appendChild(tr);
    return thead;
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
        CollapsedRowKeys: Array.from(this.collapsedRowKeys),
        DateBuckets: this.config.dateBuckets,
        SortDirection: this.config.sortDirection,
      },
      this.schema,
      this.GetDeniedFieldSet(),
    );
  }
}
