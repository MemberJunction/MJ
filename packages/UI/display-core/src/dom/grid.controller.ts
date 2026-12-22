/**
 * Pure L1 Vanilla DOM Grid Controller (`MJGridController`).
 *
 * - MIT `ag-grid-community`-compatible config/state builder (`BuildAgGridCompatibleOptions`)
 *   using `isFullWidthRow` + `fullWidthCellRenderer` + dynamic `getRowHeight` hooks
 *   — ZERO AG Grid Enterprise dependency!
 * - Master-detail row-expansion slot hook (`Slots.RenderDetailRow`)
 * - Conditional formatting, sticky column totals footer, sorting, inline editing
 * - Full WCAG 2.1 AA keyboard nav (`ArrowUp`/`ArrowDown`/`Home`/`End` row roving,
 *   `ArrowRight`/`ArrowLeft` expand/collapse detail row or cell-level roving between cells,
 *   `Escape` cell→row or clear selection, `Enter`/`Space` select, `F2`/`Enter` inline edit)
 */

import { GridFormattingEngine } from '../engines/grid-formatting.engine.js';
import type { DisplayFieldValue, DisplayRecord, IDataFieldSchema, SortDirection } from '../types/dataset-schema.js';
import type { GridViewConfigSpec } from '../types/display-config.js';
import { ColumnLayoutEngine } from '../utils/column-layout.engine.js';
import { FieldFormatterEngine } from '../utils/field-formatter.engine.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
  ShouldIgnoreItemKeydown,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterCellEditEventArgs,
  AfterRowExpandEventArgs,
  AfterRowSelectEventArgs,
  AfterSortChangeEventArgs,
  BeforeCellEditEventArgs,
  BeforeRowExpandEventArgs,
  BeforeRowSelectEventArgs,
  BeforeSortChangeEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** MIT `ag-grid-community`-compatible column definition snapshot. */
export interface AgGridCompatibleColumnDef {
  field: string; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  headerName: string; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  width: number; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  sortable: boolean; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  filter: boolean; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  pinned?: 'left' | 'right'; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  editable: boolean; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  headerTooltip: string; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
}

/** MIT `ag-grid-community`-compatible options snapshot (zero AG Grid Enterprise props). */
export interface AgGridCompatibleOptions {
  columnDefs: AgGridCompatibleColumnDef[]; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  rowData: DisplayRecord[]; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  rowHeight: number; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  isFullWidthRow: (params: { rowNode: { data?: { __mjDetailForKey?: string } } }) => boolean; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  getRowHeight: (params: { data?: { __mjDetailForKey?: string } }) => number; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
  fullWidthCellRenderer: string; // case-violation-ok-legacy-back-compat: ag-grid-community API shape
}

/** Grid-specific DOM mount slot hooks including master-detail expansion row. */
export interface GridSlotHooks extends DisplaySlotHooks {
  RenderDetailRow?: (container: HTMLElement, record: DisplayRecord, rowKey: string) => void;
  RenderCell?: (container: HTMLElement, value: DisplayFieldValue, field: IDataFieldSchema, record: DisplayRecord) => void;
}

/** Persisted Grid state snapshot. */
export interface GridControllerState extends BaseDisplayControllerState<GridViewConfigSpec> {
  sortField: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  sortDirection: SortDirection; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Grid controller event map. */
export interface GridEventMap extends BaseDisplayEventMap<GridControllerState> {
  BeforeRowExpand: BeforeRowExpandEventArgs;
  AfterRowExpand: AfterRowExpandEventArgs;
  BeforeRowSelect: BeforeRowSelectEventArgs;
  AfterRowSelect: AfterRowSelectEventArgs;
  BeforeCellEdit: BeforeCellEditEventArgs;
  AfterCellEdit: AfterCellEditEventArgs;
  BeforeSortChange: BeforeSortChangeEventArgs;
  AfterSortChange: AfterSortChangeEventArgs;
}

/** Construction options for {@link MJGridController}. */
export interface MJGridControllerOptions extends BaseDisplayControllerOptions<GridViewConfigSpec> {
  RowExpandable?: boolean;
  SortField?: string | null;
  SortDirection?: SortDirection;
  Slots?: Partial<GridSlotHooks>;
}

const DEFAULT_ROW_HEIGHT_BY_DENSITY: Readonly<Record<'compact' | 'comfortable' | 'spacious', number>> = {
  compact: 32, // Compact tabular density
  comfortable: 42, // Default balanced row height
  spacious: 54, // Spacious touch-friendly row height
};
const DEFAULT_DETAIL_ROW_HEIGHT_PX = 240; // Default master-detail panel height when unspecified

const DEFAULT_GRID_CONFIG: GridViewConfigSpec = {
  density: 'comfortable',
  showToolbar: true,
  showPager: false,
  showTotalsFooter: false,
  allowCellFocus: true,
  enableInlineEdit: false,
};

/** Pure L1 vanilla DOM Grid controller with MIT ag-grid-community compatibility and master-detail slot. */
export class MJGridController extends BaseDisplayController<GridViewConfigSpec, GridControllerState, GridEventMap> {
  public readonly Modality = 'Grid';

  private rowExpandable: boolean;
  private sortField: string | null;
  private sortDirection: SortDirection;
  private gridSlots: Partial<GridSlotHooks>;

  constructor(options: MJGridControllerOptions = {}) {
    super(DEFAULT_GRID_CONFIG, options);
    this.rowExpandable = options.RowExpandable ?? Boolean(options.Config?.masterDetail?.enabled);
    this.sortField = options.SortField ?? null;
    this.sortDirection = options.SortDirection ?? null;
    this.gridSlots = { ...(options.Slots ?? {}) };
    if (options.Config?.masterDetail?.defaultExpandedKeys) {
      this.expandedKeys = new Set(options.Config.masterDetail.defaultExpandedKeys);
    }
    this.MountIfProvided(options.Container);
  }

  public get RowExpandable(): boolean {
    return this.rowExpandable;
  }

  public set RowExpandable(value: boolean) {
    this.rowExpandable = value;
    if (this.IsMounted) this.Refresh();
  }

  public get SortField(): string | null {
    return this.sortField;
  }

  public get SortDirection(): SortDirection {
    return this.sortDirection;
  }

  /** Builds a MIT `ag-grid-community`-compatible options snapshot (zero AG Grid Enterprise). */
  public BuildAgGridCompatibleOptions(): AgGridCompatibleOptions {
    const density = this.config.density ?? 'comfortable';
    const baseRowHeight = this.config.rowHeight ?? DEFAULT_ROW_HEIGHT_BY_DENSITY[density];
    const detailHeight = this.config.masterDetail?.detailHeightPx ?? DEFAULT_DETAIL_ROW_HEIGHT_PX;
    const pinnedLeft = new Set((this.config.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const pinnedRight = new Set((this.config.pinnedRightFields ?? []).map((f) => f.toLowerCase()));

    const columnDefs: AgGridCompatibleColumnDef[] = this.resolveOrderedFields().map((f) => ({
      field: f.Name,
      headerName: f.DisplayName,
      width: ColumnLayoutEngine.EstimateColumnWidth(f),
      sortable: f.Capabilities?.Sortable !== false,
      filter: f.Capabilities?.Filterable !== false,
      ...(pinnedLeft.has(f.Name.toLowerCase()) ? { pinned: 'left' as const } : {}),
      ...(pinnedRight.has(f.Name.toLowerCase()) ? { pinned: 'right' as const } : {}),
      editable: Boolean(this.config.enableInlineEdit && f.IsEditable !== false),
      headerTooltip: ColumnLayoutEngine.BuildHeaderTooltip(f),
    }));

    return {
      columnDefs,
      rowData: this.buildSortedRecords(this.GetFilteredRecords()).map((rec) => this.StripDeniedFields(rec)),
      rowHeight: baseRowHeight,
      isFullWidthRow: (params) => Boolean(params.rowNode.data?.__mjDetailForKey),
      getRowHeight: (params) => (params.data?.__mjDetailForKey ? detailHeight : baseRowHeight),
      fullWidthCellRenderer: 'mjDetailRowSlot',
    };
  }

  /** Toggles master-detail expansion for `rowKey`; cancelable via `BeforeRowExpand`. */
  public ToggleRowExpand(rowKey: string): boolean {
    if (this.destroyed || !this.rowExpandable) return false;
    const currentlyExpanded = this.IsKeyExpanded(rowKey);
    return currentlyExpanded ? this.CollapseRow(rowKey) : this.ExpandRow(rowKey);
  }

  /** Expands a single master-detail row; cancelable via `BeforeRowExpand`. */
  public ExpandRow(rowKey: string): boolean {
    if (this.destroyed || !this.rowExpandable) return false;
    const record = this.FindRecordByKey(rowKey);
    const before = new BeforeRowExpandEventArgs(this, rowKey, true, record);
    if (!this.EmitBefore('BeforeRowExpand', before)) return false;

    const mdState = GridFormattingEngine.CreateMasterDetailState({
      ...this.config.masterDetail,
      defaultExpandedKeys: Array.from(this.expandedKeys),
    });
    if (!this.IsKeyExpanded(rowKey)) {
      this.expandedKeys = new Set(GridFormattingEngine.ToggleMasterDetailRow(mdState, rowKey).ExpandedKeys);
    }
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterRowExpand', new AfterRowExpandEventArgs(this, rowKey, true, Array.from(this.expandedKeys)));
    this.Announce(`Row ${rowKey} expanded.`);
    return true;
  }

  /** Collapses a single master-detail row; cancelable via `BeforeRowExpand`. */
  public CollapseRow(rowKey: string): boolean {
    if (this.destroyed) return false;
    if (!this.IsKeyExpanded(rowKey)) return true;
    const record = this.FindRecordByKey(rowKey);
    const before = new BeforeRowExpandEventArgs(this, rowKey, false, record);
    if (!this.EmitBefore('BeforeRowExpand', before)) return false;

    this.expandedKeys = new Set(Array.from(this.expandedKeys).filter((k) => !IdsEqual(k, rowKey)));
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterRowExpand', new AfterRowExpandEventArgs(this, rowKey, false, Array.from(this.expandedKeys)));
    this.Announce(`Row ${rowKey} collapsed.`);
    return true;
  }

  /** Updates sort field/direction; cancelable via `BeforeSortChange`. */
  public SetSort(field: string | null, direction: SortDirection): boolean {
    if (this.destroyed) return false;
    const targetField = field ?? '';
    const before = new BeforeSortChangeEventArgs(this, targetField, direction);
    if (!this.EmitBefore('BeforeSortChange', before)) return false;
    this.sortField = direction ? field : null;
    this.sortDirection = direction;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterSortChange', new AfterSortChangeEventArgs(this, targetField, direction));
    this.Announce(direction ? `Sorted by ${targetField} ${direction === 'asc' ? 'ascending' : 'descending'}.` : 'Sort cleared.');
    return true;
  }

  /** Edits a single cell value; cancelable via `BeforeCellEdit`. */
  public EditCell(rowKey: string, field: string, nextValue: DisplayFieldValue): boolean {
    if (this.destroyed || this.GetDeniedFieldSet().has(field.toLowerCase())) return false;
    const idx = this.records.findIndex((r, i) => IdsEqual(ResolveRecordKey(r, this.keyField, i), rowKey));
    if (idx < 0) return false;
    const target = this.records[idx]!;
    const prevValue = target[field];
    const before = new BeforeCellEditEventArgs(this, rowKey, field, prevValue, nextValue);
    if (!this.EmitBefore('BeforeCellEdit', before)) return false;

    this.records[idx] = { ...target, [field]: before.NextValue };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterCellEdit', new AfterCellEditEventArgs(this, rowKey, field, prevValue, before.NextValue));
    this.Announce(`Updated ${field} on row ${rowKey}.`);
    return true;
  }

  public override GetState(): GridControllerState {
    return {
      ...super.GetState(),
      sortField: this.sortField,
      sortDirection: this.sortDirection,
    };
  }

  protected override OnStateApply(state: Partial<GridControllerState>): void {
    if (state.sortField !== undefined) this.sortField = state.sortField;
    if (state.sortDirection !== undefined) this.sortDirection = state.sortDirection;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const fields = this.resolveOrderedFields();
    const sorted = this.buildSortedRecords(records);
    const rules = this.config.conditionalFormatRules ?? [];
    const bounds = rules.length > 0 ? GridFormattingEngine.ComputeFieldBounds(sorted, rules) : undefined;
    const colCount = fields.length + (this.rowExpandable ? 1 : 0);

    const table = CreateHtmlElement(doc, 'table', {
      role: 'grid',
      'aria-label': this.ariaLabel,
      'aria-rowcount': String(sorted.length + 1),
      'aria-colcount': String(colCount),
      'data-density': this.config.density ?? 'comfortable',
      'data-mj-grid': 'true',
    });

    table.appendChild(this.renderHeaderRow(doc, fields));
    const rowElements: HTMLTableRowElement[] = [];
    const tbody = doc.createElement('tbody');

    sorted.forEach((rec, rowIdx) => {
      const rowKey = ResolveRecordKey(rec, this.keyField, rowIdx);
      const tr = this.renderDataRow(doc, rec, rowKey, rowIdx, fields, rules, bounds, rowElements);
      rowElements.push(tr);
      tbody.appendChild(tr);

      if (this.rowExpandable && this.IsKeyExpanded(rowKey)) {
        tbody.appendChild(this.renderDetailExpansionRow(doc, rec, rowKey, colCount));
      }
    });

    SetRovingTabIndex(rowElements, Math.max(0, rowElements.findIndex((el) => el.getAttribute('aria-selected') === 'true')));
    table.appendChild(tbody);

    if (this.config.showTotalsFooter && this.config.columnSummaries) {
      table.appendChild(this.renderFooterRow(doc, sorted, fields));
    }

    content.appendChild(table);
  }

  private renderHeaderRow(doc: Document, fields: readonly IDataFieldSchema[]): HTMLTableSectionElement {
    const thead = doc.createElement('thead');
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
    if (this.rowExpandable) {
      tr.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col', 'aria-label': 'Expand row' }));
    }
    const headerEls: HTMLElement[] = [];
    for (const field of fields) {
      const isSorted = this.sortField !== null && this.sortField.toLowerCase() === field.Name.toLowerCase();
      const ariaSort = isSorted ? (this.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none';
      const sortable = field.Capabilities?.Sortable !== false;
      const th = CreateHtmlElement(doc, 'th', {
        role: 'columnheader',
        scope: 'col',
        'aria-sort': ariaSort,
        'data-field': field.Name,
        ...(sortable ? { 'data-mj-sort-header': field.Name, 'data-mj-roving-group': 'grid-headers' } : {}),
        title: ColumnLayoutEngine.BuildHeaderTooltip(field),
      }, field.DisplayName);
      if (sortable) {
        const cycleSort = (): void => {
          const nextDir: SortDirection = !isSorted ? 'asc' : this.sortDirection === 'asc' ? 'desc' : null;
          this.SetSort(nextDir ? field.Name : null, nextDir);
        };
        this.Listen(th, 'click', cycleSort);
        this.Listen(th, 'keydown', (ev) => {
          if (!this.keyboardNavigation) return;
          const ke = ev as KeyboardEvent;
          const pos = headerEls.indexOf(th);
          if (ke.key === 'Enter' || ke.key === ' ') {
            ke.preventDefault();
            cycleSort();
          } else if (ke.key === 'ArrowRight') {
            ke.preventDefault();
            MoveRovingFocus(headerEls, pos, 1);
          } else if (ke.key === 'ArrowLeft') {
            ke.preventDefault();
            MoveRovingFocus(headerEls, pos, -1);
          }
        });
        headerEls.push(th);
      }
      tr.appendChild(th);
    }
    SetRovingTabIndex(headerEls, 0);
    thead.appendChild(tr);
    return thead;
  }

  private renderDataRow(
    doc: Document,
    rec: DisplayRecord,
    rowKey: string,
    rowIdx: number,
    fields: readonly IDataFieldSchema[],
    rules: NonNullable<GridViewConfigSpec['conditionalFormatRules']>,
    bounds: Map<string, { Min: number; Max: number }> | undefined,
    rowElements: HTMLTableRowElement[],
  ): HTMLTableRowElement {
    const isSelected = this.IsKeySelected(rowKey);
    const isExpanded = this.IsKeyExpanded(rowKey);
    const tr = CreateHtmlElement(doc, 'tr', {
      role: 'row',
      'aria-rowindex': String(rowIdx + 2),
      'aria-selected': String(isSelected),
      ...(this.rowExpandable ? { 'aria-expanded': String(isExpanded) } : {}),
      'data-row-key': rowKey,
      'data-selected': String(isSelected),
    });
    this.RegisterItemElement(rowKey, tr);

    if (this.rowExpandable) {
      const td = CreateHtmlElement(doc, 'td', { role: 'gridcell' });
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        'aria-expanded': String(isExpanded),
        'aria-label': `${isExpanded ? 'Collapse' : 'Expand'} details for row ${rowKey}`,
        'data-mj-expand-btn': rowKey,
      }, isExpanded ? '−' : '+');
      this.Listen(btn, 'click', (e) => {
        e.stopPropagation();
        this.ToggleRowExpand(rowKey);
      });
      td.appendChild(btn);
      tr.appendChild(td);
    }

    for (const field of fields) {
      const val = this.GetAllowedFieldValue(rec, field.Name);
      const editable = Boolean(this.config.enableInlineEdit && field.IsEditable !== false && !this.IsFieldDenied(field.Name));
      const cellKey = `${rowKey}:${field.Name}`;
      const td = CreateHtmlElement(doc, 'td', {
        role: 'gridcell',
        'data-field': field.Name,
        'data-mj-cell-key': cellKey,
        'data-mj-roving-group': 'grid-cells',
        tabindex: '-1',
        ...(editable ? { 'data-editable': 'true' } : {}),
      });
      if (rules.length > 0) {
        const evalResult = GridFormattingEngine.EvaluateCell(field.Name, val, rules, bounds);
        if (evalResult.Matched && evalResult.Style) {
          td.setAttribute('data-mj-format-style', evalResult.Style);
          td.setAttribute('data-mj-tone', evalResult.Tone ?? 'info');
        }
      }
      const displayVal = FieldFormatterEngine.FormatDisplayValue(val, field);
      if (this.gridSlots.RenderCell) {
        this.gridSlots.RenderCell(td, val, field, this.StripDeniedFields(rec));
      } else {
        td.textContent = displayVal;
      }
      if (editable) {
        this.Listen(td, 'dblclick', (e) => {
          e.stopPropagation();
          this.openInlineEditor(doc, td, rowKey, field, val, displayVal);
        });
      }
      this.Listen(td, 'keydown', (ev) => {
        this.handleCellKeydown(
          ev as KeyboardEvent,
          rowKey,
          field,
          val,
          displayVal,
          editable,
          rowElements,
          tr,
          td,
        );
      });
      tr.appendChild(td);
    }

    this.Listen(tr, 'click', () => this.selectRowWithBefore(rowKey, rec));
    this.Listen(tr, 'keydown', (ev) => this.handleRowKeydown(ev as KeyboardEvent, rowKey, rec, fields, rowElements, tr));
    return tr;
  }

  private openInlineEditor(
    doc: Document,
    td: HTMLTableCellElement,
    rowKey: string,
    field: IDataFieldSchema,
    currentValue: DisplayFieldValue,
    fallbackText: string,
  ): void {
    if (td.querySelector('[data-mj-inline-editor="true"]')) return;
    const cellKey = `${rowKey}:${field.Name}`;
    const input = CreateHtmlElement(doc, 'input', {
      type: field.DataType === 'number' ? 'number' : 'text',
      'data-mj-inline-editor': 'true',
      'aria-label': `Edit ${field.DisplayName}`,
    });
    input.value = currentValue === null || currentValue === undefined ? '' : String(currentValue);
    td.textContent = '';
    td.appendChild(input);
    input.focus();

    let closed = false;
    const restore = (): void => {
      if (closed) return;
      closed = true;
      td.textContent = fallbackText;
      td.focus();
    };

    this.Listen(input, 'click', (e) => e.stopPropagation());
    this.Listen(input, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      ke.stopPropagation();
      if (ke.key === 'Escape') {
        ke.preventDefault();
        restore();
      } else if (ke.key === 'Enter') {
        ke.preventDefault();
        closed = true;
        const parsed: DisplayFieldValue = field.DataType === 'number'
          ? (input.value.trim() === '' ? null : Number(input.value))
          : input.value;
        this.RequestFocusKey(rowKey, 'data-mj-cell-key', cellKey);
        const applied = this.EditCell(rowKey, field.Name, parsed);
        if (!applied) {
          td.textContent = fallbackText;
          td.focus();
        }
      }
    });
  }

  private renderDetailExpansionRow(
    doc: Document,
    rec: DisplayRecord,
    rowKey: string,
    colSpan: number,
  ): HTMLTableRowElement {
    const detailTr = CreateHtmlElement(doc, 'tr', {
      role: 'row',
      'data-mj-detail-for': rowKey,
    });
    const detailTd = CreateHtmlElement(doc, 'td', {
      role: 'gridcell',
      colspan: String(colSpan),
      'data-mj-slot': 'detail-row',
    });
    if (this.gridSlots.RenderDetailRow) {
      this.gridSlots.RenderDetailRow(detailTd, rec, rowKey);
    } else {
      detailTd.textContent = `Details for ${rowKey}`;
    }
    detailTr.appendChild(detailTd);
    return detailTr;
  }

  private renderFooterRow(
    doc: Document,
    records: readonly DisplayRecord[],
    fields: readonly IDataFieldSchema[],
  ): HTMLTableSectionElement {
    const tfoot = CreateHtmlElement(doc, 'tfoot', { 'data-mj-grid-footer': 'true' });
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
    const summaries = GridFormattingEngine.ComputeFooterSummaries(records, this.config.columnSummaries ?? {});
    const summaryMap = new Map(summaries.map((s) => [s.Field.toLowerCase(), s]));
    if (this.rowExpandable) tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }));
    for (const f of fields) {
      const sum = summaryMap.get(f.Name.toLowerCase());
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell', 'data-field': f.Name }, sum?.FormattedValue ?? ''));
    }
    tfoot.appendChild(tr);
    return tfoot;
  }

  private selectRowWithBefore(rowKey: string, rec: DisplayRecord): void {
    const before = new BeforeRowSelectEventArgs(this, rowKey, rec);
    if (!this.EmitBefore('BeforeRowSelect', before)) return;
    if (this.SelectItems([rowKey])) {
      this.EmitAfter('AfterRowSelect', new AfterRowSelectEventArgs(this, rowKey, this.SelectedKeys));
    }
  }

  private handleRowKeydown(
    ev: KeyboardEvent,
    rowKey: string,
    rec: DisplayRecord,
    fields: readonly IDataFieldSchema[],
    rowElements: HTMLTableRowElement[],
    currentRow: HTMLTableRowElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    const idx = rowElements.indexOf(currentRow);
    switch (ev.key) {
      case 'F2':
        if (this.config.enableInlineEdit) {
          const firstEditable = fields.find((f) => f.IsEditable !== false && !this.IsFieldDenied(f.Name));
          const cell = firstEditable
            ? (currentRow.querySelector(`td[data-field="${firstEditable.Name}"]`) as HTMLTableCellElement | null)
            : null;
          if (firstEditable && cell) {
            ev.preventDefault();
            const rawVal = this.GetAllowedFieldValue(rec, firstEditable.Name);
            this.openInlineEditor(
              currentRow.ownerDocument,
              cell,
              rowKey,
              firstEditable,
              rawVal,
              FieldFormatterEngine.FormatDisplayValue(rawVal, firstEditable),
            );
          }
        }
        return;
      case 'ArrowDown':
        ev.preventDefault();
        this.clearGridCellTabIndex(currentRow.closest('table'));
        MoveRovingFocus(rowElements, idx, 1);
        return;
      case 'ArrowUp':
        ev.preventDefault();
        this.clearGridCellTabIndex(currentRow.closest('table'));
        MoveRovingFocus(rowElements, idx, -1);
        return;
      case 'Home':
        ev.preventDefault();
        this.clearGridCellTabIndex(currentRow.closest('table'));
        SetRovingTabIndex(rowElements, 0);
        rowElements[0]?.focus();
        return;
      case 'End':
        ev.preventDefault();
        this.clearGridCellTabIndex(currentRow.closest('table'));
        SetRovingTabIndex(rowElements, rowElements.length - 1);
        rowElements[rowElements.length - 1]?.focus();
        return;
      case 'ArrowRight':
        if (this.rowExpandable && !this.IsKeyExpanded(rowKey)) {
          ev.preventDefault();
          this.ExpandRow(rowKey);
          return;
        }
        if (this.config.allowCellFocus !== false) {
          const firstCell = currentRow.querySelector('td[data-mj-cell-key]') as HTMLTableCellElement | null;
          if (firstCell) {
            ev.preventDefault();
            this.focusGridCell(rowElements, firstCell);
          }
        }
        return;
      case 'ArrowLeft':
        if (this.rowExpandable && this.IsKeyExpanded(rowKey)) {
          ev.preventDefault();
          this.CollapseRow(rowKey);
        }
        return;
      case 'Enter':
      case ' ':
        ev.preventDefault();
        this.selectRowWithBefore(rowKey, rec);
        return;
      case 'Escape':
        ev.preventDefault();
        this.ClearSelection();
        return;
    }
  }

  private handleCellKeydown(
    ev: KeyboardEvent,
    rowKey: string,
    field: IDataFieldSchema,
    val: DisplayFieldValue,
    displayVal: string,
    editable: boolean,
    rowElements: HTMLTableRowElement[],
    currentRow: HTMLTableRowElement,
    currentCell: HTMLTableCellElement,
  ): void {
    if (!this.keyboardNavigation || ShouldIgnoreItemKeydown(ev)) return;
    if (editable && (ev.key === 'F2' || ev.key === 'Enter')) {
      ev.preventDefault();
      ev.stopPropagation();
      this.openInlineEditor(currentRow.ownerDocument, currentCell, rowKey, field, val, displayVal);
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      this.focusGridRow(rowElements, currentRow);
      return;
    }
    if (this.config.allowCellFocus === false) return;
    this.moveGridCellFocus(ev, rowElements, currentRow, currentCell, field.Name);
  }

  private moveGridCellFocus(
    ev: KeyboardEvent,
    rowElements: HTMLTableRowElement[],
    currentRow: HTMLTableRowElement,
    currentCell: HTMLTableCellElement,
    fieldName: string,
  ): void {
    const rowCells = Array.from(currentRow.querySelectorAll('td[data-mj-cell-key]')) as HTMLTableCellElement[];
    const colIdx = rowCells.indexOf(currentCell);
    const rowIdx = rowElements.indexOf(currentRow);
    if (colIdx < 0 || rowIdx < 0) return;

    switch (ev.key) {
      case 'ArrowRight':
        ev.preventDefault();
        ev.stopPropagation();
        if (colIdx < rowCells.length - 1) {
          this.focusGridCell(rowElements, rowCells[colIdx + 1]!);
        }
        return;
      case 'ArrowLeft':
        ev.preventDefault();
        ev.stopPropagation();
        if (colIdx > 0) {
          this.focusGridCell(rowElements, rowCells[colIdx - 1]!);
        } else {
          this.focusGridRow(rowElements, currentRow);
        }
        return;
      case 'ArrowDown':
      case 'ArrowUp': {
        ev.preventDefault();
        ev.stopPropagation();
        const nextRowIdx = ev.key === 'ArrowDown' ? rowIdx + 1 : rowIdx - 1;
        const targetRow = rowElements[nextRowIdx];
        const targetCell = targetRow?.querySelector(`td[data-field="${fieldName}"]`) as HTMLTableCellElement | null;
        if (targetCell) {
          this.focusGridCell(rowElements, targetCell);
        }
        return;
      }
      case 'Home':
        ev.preventDefault();
        ev.stopPropagation();
        if (rowCells[0]) this.focusGridCell(rowElements, rowCells[0]);
        return;
      case 'End':
        ev.preventDefault();
        ev.stopPropagation();
        if (rowCells[rowCells.length - 1]) this.focusGridCell(rowElements, rowCells[rowCells.length - 1]!);
        return;
    }
  }

  private focusGridCell(rowElements: HTMLTableRowElement[], targetCell: HTMLTableCellElement): void {
    rowElements.forEach((row) => row.setAttribute('tabindex', '-1'));
    this.clearGridCellTabIndex(targetCell.closest('table'));
    targetCell.setAttribute('tabindex', '0');
    targetCell.focus();
  }

  private focusGridRow(rowElements: HTMLTableRowElement[], targetRow: HTMLTableRowElement): void {
    this.clearGridCellTabIndex(targetRow.closest('table'));
    SetRovingTabIndex(rowElements, rowElements.indexOf(targetRow));
    targetRow.focus();
  }

  private clearGridCellTabIndex(table: Element | null): void {
    if (!table) return;
    table.querySelectorAll('td[data-mj-roving-group="grid-cells"]').forEach((cell) => {
      cell.setAttribute('tabindex', '-1');
    });
  }

  private resolveOrderedFields(): IDataFieldSchema[] {
    const visible = this.GetVisibleFields().filter((f) => ColumnLayoutEngine.ShouldShowField(f));
    const list = visible.length > 0 ? visible : this.GetVisibleFields();
    return ColumnLayoutEngine.SortFieldsByImportance(list);
  }

  private buildSortedRecords(records: readonly DisplayRecord[]): DisplayRecord[] {
    if (!this.sortField || !this.sortDirection) return [...records];
    const field = this.sortField;
    const mult = this.sortDirection === 'asc' ? 1 : -1;
    return [...records].sort((a, b) => {
      const av = a[field];
      const bv = b[field];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
      return String(av).localeCompare(String(bv)) * mult;
    });
  }
}
