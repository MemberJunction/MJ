/**
 * Pure L1 Vanilla DOM Grid Controller (`MJGridController`).
 *
 * - Powered by real MIT `ag-grid-community` (`^35.0.1`) in browser environments
 *   (`createGrid`, `AllCommunityModule`, `themeQuartz` + `colorSchemeVariable`),
 *   updating in place via `PreserveDomOnRefresh()` without DOM flicker!
 * - MIT Full-Width Master-Detail row expansion via `isFullWidthRow` +
 *   `fullWidthCellRenderer` (`ICellRendererComp`) + dynamic `getRowHeight`
 *   — ZERO AG Grid Enterprise dependency!
 * - Built-in responsive toolbar: quick-filter search, record/selection count pill,
 *   segmented density switcher (`compact` 32px / `comfortable` 40px / `spacious` 48px),
 *   optional bulk action bar, and custom context menu slot hooks.
 * - Rich typed cell formatting (dates, currency, percentages, numbers, boolean badges,
 *   clickable email/URL links, conditional formatting rules, inline SVG sparklines).
 * - Deterministic semantic `<table>` path in jsdom test environments preserving 100%
 *   of WCAG 2.1 AA keyboard navigation & roving focus contracts.
 */

import {
  AllCommunityModule,
  ModuleRegistry,
  colorSchemeVariable,
  createGrid,
  themeQuartz,
  type CellContextMenuEvent,
  type CellValueChangedEvent,
  type ColDef,
  type FilterChangedEvent,
  type GridApi,
  type GridOptions,
  type ICellEditorComp,
  type ICellRendererComp,
  type ICellRendererParams,
  type IsFullWidthRowParams,
  type RowDoubleClickedEvent,
  type RowHeightParams,
  type RowSelectionOptions,
  type SelectionChangedEvent,
  type SortChangedEvent,
} from 'ag-grid-community';
import { GridFormattingEngine } from '../engines/grid-formatting.engine.js';
import { ClampMasterDetailMaxDepth, ResolveStableRowKeys } from '../engines/master-detail.engine.js';
import type {
  DisplayFieldValue,
  DisplayRecord,
  IDataFieldSchema,
  SortDirection,
} from '../types/dataset-schema.js';
import type {
  GridConditionalFormatRule,
  GridConditionalFormatTone,
  GridViewConfigSpec,
} from '../types/display-config.js';
import { ColumnLayoutEngine } from '../utils/column-layout.engine.js';
import {
  SchemaFieldsToExportColumns,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';
import { FieldFormatterEngine } from '../utils/field-formatter.engine.js';
import { IdsEqual } from '../utils/id-compare.util.js';
import {
  CreateHtmlElement,
  FocusElementWithClearance,
  OpenAccessibleModalDialog,
  CreateSvgElement,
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
  AfterItemActivateEventArgs,
  AfterRowExpandEventArgs,
  AfterRowSelectEventArgs,
  AfterSelectionChangeEventArgs,
  AfterSortChangeEventArgs,
  BeforeCellEditEventArgs,
  BeforeItemActivateEventArgs,
  BeforeRowExpandEventArgs,
  BeforeRowSelectEventArgs,
  BeforeSortChangeEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Grid density presets mapping directly to row heights in pixels. */
export type GridDensity = 'compact' | 'comfortable' | 'spacious';

/** Synthetic row envelope enabling MIT full-width master-detail rows in AG Grid Community. */
export interface GridRowEnvelope extends DisplayRecord {
  __mjRowKey?: string; // case-violation-ok-legacy-back-compat: internal AG Grid synthetic key
  __mjDetailForKey?: string; // case-violation-ok-legacy-back-compat: ag-grid-community full-width detail marker
  __mjIsFooterSummary?: boolean; // case-violation-ok-legacy-back-compat: pinned bottom summary row marker
}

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

/** Grid-specific DOM mount slot hooks enabling L3A/L1R hosts to customize without duplicating AG Grid. */
export interface GridSlotHooks extends DisplaySlotHooks {
  RenderDetailRow?: (container: HTMLElement, record: DisplayRecord, rowKey: string) => void | (() => void);
  RenderCell?: (
    container: HTMLElement,
    value: DisplayFieldValue,
    field: IDataFieldSchema,
    record: DisplayRecord,
  ) => void;
  RenderToolbarLeft?: (container: HTMLElement) => void;
  RenderToolbarRight?: (container: HTMLElement) => void;
  RenderContextMenu?: (
    container: HTMLElement,
    record: DisplayRecord,
    rowKey: string,
    close: () => void,
  ) => void;
  RenderBulkActionBar?: (
    container: HTMLElement,
    selectedRecords: readonly DisplayRecord[],
    selectedKeys: readonly string[],
  ) => void;
  CreateCellEditor?: (
    field: IDataFieldSchema,
    record: DisplayRecord,
    rowKey: string,
  ) => (new () => ICellEditorComp) | null;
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
  AfterColumnResize: { readonly Source: unknown; readonly Timestamp: Date; readonly Field: string; readonly Width: number };
  AfterColumnMove: { readonly Source: unknown; readonly Timestamp: Date; readonly Field: string; readonly ToIndex: number; readonly ColumnOrder: readonly string[] };
  AfterDetailHeightChange: { readonly Source: unknown; readonly Timestamp: Date; readonly HeightPx: number | null };
  AfterMultiSelectModeChange: { readonly Source: unknown; readonly Timestamp: Date; readonly Active: boolean };
  AfterPageChange: { readonly Source: unknown; readonly Timestamp: Date; readonly Page: number; readonly PageSize: number };
}

/** Construction options for {@link MJGridController}. */
export interface MJGridControllerOptions extends BaseDisplayControllerOptions<GridViewConfigSpec> {
  RowExpandable?: boolean;
  /** Zero-based nesting depth for recursive master-detail grids (0 = root grid). */
  Depth?: number;
  /** Optional user-preferred expanded detail row height in pixels (null = auto-fit). */
  DetailRowHeightPx?: number | null;
  /** Invoked when the user commits a detail splitter resize or double-clicks to reset (null). */
  OnDetailHeightChanged?: (heightPx: number | null) => void;
  /**
   * Enables multi-row selection mode toggle (checkboxes stay hidden at rest until active).
   * Defaults to `true` for root grids (`Depth === 0`) and `false` for nested Master-Detail sub-grids (`Depth > 0`).
   */
  AllowMultiSelect?: boolean;
  /** Initial active state for multi-row checkbox selection mode (defaults to `false` at rest unless `selectionMode === 'checkbox'`). */
  MultiSelectActive?: boolean;
  /** Invoked when the user toggles multi-row selection mode via the grid toolbar or `SetMultiSelectActive(active, true)`. */
  OnMultiSelectActiveChanged?: (active: boolean) => void;
  SortField?: string | null;
  SortDirection?: SortDirection;
  /** Controlled 1-based current page index. Enables the pagination bar when provided. */
  Page?: number;
  /** Controlled rows per page (falls back to `Config.pageSize` or 25). */
  PageSize?: number;
  /** Total matching row count across all pages (e.g. SQL `TotalRowCount`). Enables the pagination bar when provided. */
  TotalRowCount?: number;
  /** When true, `Records` already contains only the active page's rows and is not sliced client-side. */
  ExternalPagination?: boolean;
  /** When true, `Records` is already sorted externally (e.g. SQL `ORDER BY`); column headers emit sort events without client re-sorting. */
  ExternalSort?: boolean;
  /** Invoked when the user changes page or page size from the grid pagination bar. */
  OnPageChange?: (page: number, pageSize: number) => void;
  /** True when the host component attached a page-change callback (controls automatic pager visibility). */
  HasPageChangeHandler?: boolean;
  QuickFilterText?: string;
  Slots?: Partial<GridSlotHooks>;
  /** Forces semantic table fallback even in browser environments (auto-enabled in jsdom). */
  UseSemanticTable?: boolean;
}

const DEFAULT_ROW_HEIGHT_BY_DENSITY: Readonly<Record<GridDensity, number>> = {
  compact: 32, // Compact high-density tabular row height (32px)
  comfortable: 40, // Balanced default grid row height (40px)
  spacious: 48, // Touch-friendly spacious row height (48px)
};
const DEFAULT_HEADER_HEIGHT_PX = 40; // Standard Quartz grid header row height
const DEFAULT_DETAIL_ROW_HEIGHT_PX = 240; // Default master-detail panel height when unspecified
const MIN_DETAIL_ROW_HEIGHT_PX = 72; // Minimum auto-measured detail row height preventing collapsed panels
const MIN_USER_DETAIL_HEIGHT_PX = 180; // Minimum draggable detail panel height keeping tabs, header, and scrollbars usable
const MAX_USER_DETAIL_HEIGHT_PX = 900; // Maximum draggable detail panel height preventing runaway viewport takeover
const DETAIL_RESIZE_KEY_STEP_PX = 24; // Keyboard ArrowUp/ArrowDown splitter increment for WCAG 2.1 AA accessibility
const DETAIL_HEIGHT_BUFFER_PX = 32; // .mj-detail-content top padding (10px) + scroll body bottom pad (4px) + resize handle (14px) + 4px safety margin
const MAX_NESTED_GRID_HEIGHT_PX = 340; // Caps collapsed nested child grids (~7 rows) before scrolling cleanly inside a detail card
const MAX_NESTED_EXPANDED_GRID_HEIGHT_PX = 560; // Caps nested child grids with open Depth 2+ detail rows while shrinking short trees snugly
const NESTED_GRID_TOOLBAR_HEIGHT_PX = 46; // Matches .mj-grid-toolbar min-height when toolbar is visible inside a nested grid
const NESTED_GRID_CHROME_ALLOWANCE_PX = 14; // Border + horizontal scrollbar breathing room for snug nested AG Grid shells
const DETAIL_HEIGHT_CHANGE_THRESHOLD_PX = 4; // Minimum height delta before notifying AG Grid to avoid resize thrash
const DETAIL_RESIZE_DEBOUNCE_MS = 24; // Short debounce coalescing rapid nested detail ResizeObserver bursts
const MAX_AUTO_EXPANDED_ROWS = 10; // Caps defaultExpandedDepth auto-expansion to prevent initial query storms
const MAX_AUTO_EXPAND_DEPTH = 1; // Limits defaultExpandedDepth to 1 level to avoid multiplicative query fan-out
const EXPANDER_COLUMN_WIDTH_PX = 44; // Compact pinned-left chevron expander column width
const EXPANDER_COLUMN_ID = '__mjExpand';
const DEFAULT_DETAIL_GUTTER_WIDTH_PX = 88; // Fallback gutter offset (expander + checkbox columns) before AG Grid column widths settle
const DEFAULT_DETAIL_EXPANDER_CENTER_PX = 22; // Half of EXPANDER_COLUMN_WIDTH_PX (44px) centering the vertical tree-branch stem under ▼
/** Minimum column width (px) ensuring AG Grid column header label, sort icon, and focus outline remain legible. */
const MIN_COLUMN_WIDTH_PX = 80;
const COLUMN_WIDTH_STEP_PX = 24; // Accessible column width stepper increment (K4/K5)
const DEFAULT_PAGER_PAGE_SIZE = 25; // Default rows per page when pagination is enabled without an explicit PageSize
const DEFAULT_PAGE_SIZE_CHOICES: readonly number[] = [10, 25, 50, 100]; // Standard grid pagination size options

let gridDetailInstanceSeq = 0;

function buildDetailRegionId(instancePrefix: string, rowKey: string): string {
  const safe = encodeURIComponent(rowKey).replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mj-grid-detail-${instancePrefix}-${safe}`;
}
const SPARKLINE_WIDTH_PX = 64; // Inline SVG sparkline viewport width inside grid cells
const SPARKLINE_HEIGHT_PX = 18; // Inline SVG sparkline viewport height fitting compact 32px rows
const SPARKLINE_PAD_PX = 2; // Vertical padding preventing sparkline stroke clipping
const HEATMAP_MIN_ALPHA_PCT = 10; // Subtle tint floor so low values stay visually distinct
const HEATMAP_ALPHA_RANGE_PCT = 30; // Upper tint span keeping text readable in light and dark modes
function isLikelyEmail(value: string): boolean {
  if (value.length === 0 || value.length > 254) return false;
  if (/[\s?&#]/.test(value)) return false;
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@')) return false;
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function clampUserDetailHeight(heightPx: number | null | undefined): number | null {
  if (heightPx === null || heightPx === undefined || !Number.isFinite(heightPx) || heightPx <= 0) {
    return null;
  }
  return Math.max(MIN_USER_DETAIL_HEIGHT_PX, Math.min(MAX_USER_DETAIL_HEIGHT_PX, Math.round(heightPx)));
}
const URL_PATTERN = /^https?:\/\/\S+$/i;

const VALID_TONES: ReadonlySet<GridConditionalFormatTone> = new Set([
  'brand',
  'success',
  'warning',
  'error',
  'info',
  'neutral',
]);

const DEFAULT_GRID_CONFIG: GridViewConfigSpec = {
  density: 'comfortable',
  showToolbar: true,
  showDensitySelector: true,
  showPager: false,
  showTotalsFooter: false,
  showBulkActionBar: true,
  allowCellFocus: true,
  enableInlineEdit: false,
};

let agGridCommunityRegistered = false;

function ensureAgGridRegistered(): void {
  if (!agGridCommunityRegistered) {
    ModuleRegistry.registerModules([AllCommunityModule]);
    agGridCommunityRegistered = true;
  }
}

function detectJsdomEnvironment(doc: Document | null): boolean {
  const ua = doc?.defaultView?.navigator?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /jsdom|happy-dom/i.test(ua);
}

interface AgSimpleFilterCondition {
  readonly filterType?: string;
  readonly type?: string;
  readonly filter?: unknown;
  readonly filterTo?: unknown;
  readonly dateFrom?: string | null;
  readonly dateTo?: string | null;
  readonly values?: readonly (string | null)[];
}

interface AgCompoundFilterEntry extends AgSimpleFilterCondition {
  readonly operator?: 'AND' | 'OR' | string;
  readonly conditions?: readonly AgSimpleFilterCondition[];
  readonly condition1?: AgSimpleFilterCondition;
  readonly condition2?: AgSimpleFilterCondition;
}

/**
 * Parses a date/datetime value into epoch milliseconds using the exact local date/time semantics
 * of AG Grid Community's `_parseDateTimeFromString` and `defaultDateComparator`, while preserving
 * explicit timezone offsets (e.g. `Z` or `±HH:MM`) on ISO instants.
 */
function parseAgFilterDateMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime();
  }
  const str = String(value).trim();
  if (!str) return null;

  // Explicit timezone designator (Z or ±HH:MM / ±HHMM): parse as an exact instant
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(str)) {
    const parsedInstant = Date.parse(str);
    return Number.isNaN(parsedInstant) ? null : parsedInstant;
  }

  // Local YYYY-MM-DD[T| HH:mm[:ss[.sss]]] matching AG Grid's _parseDateTimeFromString
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(str);
  if (localMatch) {
    const year = Number(localMatch[1]);
    const month = Number(localMatch[2]);
    const day = Number(localMatch[3]);
    const hours = localMatch[4] !== undefined ? Number(localMatch[4]) : 0;
    const minutes = localMatch[5] !== undefined ? Number(localMatch[5]) : 0;
    const seconds = localMatch[6] !== undefined ? Number(localMatch[6]) : 0;
    const msRaw = localMatch[7] ?? '';
    const ms = msRaw ? Number(msRaw.slice(0, 3).padEnd(3, '0')) : 0;
    if (
      month < 1 || month > 12 ||
      day < 1 || day > 31 ||
      hours < 0 || hours >= 24 ||
      minutes < 0 || minutes >= 60 ||
      seconds < 0 || seconds >= 60
    ) {
      return null;
    }
    const localDate = new Date(year, month - 1, day, hours, minutes, seconds, ms);
    if (
      localDate.getFullYear() !== year ||
      localDate.getMonth() !== month - 1 ||
      localDate.getDate() !== day
    ) {
      return null;
    }
    return localDate.getTime();
  }

  const fallback = new Date(str);
  return Number.isNaN(fallback.getTime()) ? null : fallback.getTime();
}

function parseAgFilterNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function evaluateSimpleAgCondition(rawValue: unknown, cond: AgSimpleFilterCondition): boolean {
  const filterType = (cond.filterType ?? '').toLowerCase();
  const op = cond.type ?? '';

  if (filterType === 'set' || Array.isArray(cond.values)) {
    const values = cond.values ?? [];
    const normalized = rawValue === null || rawValue === undefined ? null : String(rawValue);
    return values.some((v) => (v === null || v === undefined ? normalized === null : String(v) === normalized));
  }

  if (filterType === 'number') {
    const num = parseAgFilterNumber(rawValue);
    if (op === 'blank') return num === null;
    if (op === 'notBlank') return num !== null;
    if (num === null) return false;
    const target = parseAgFilterNumber(cond.filter);
    if (op === 'inRange') {
      const targetTo = parseAgFilterNumber(cond.filterTo);
      if (target === null || targetTo === null) return true;
      const low = Math.min(target, targetTo);
      const high = Math.max(target, targetTo);
      return num > low && num < high;
    }
    if (target === null) return true;
    switch (op) {
      case 'equals':
        return num === target;
      case 'notEqual':
        return num !== target;
      case 'lessThan':
        return num < target;
      case 'lessThanOrEqual':
        return num <= target;
      case 'greaterThan':
        return num > target;
      case 'greaterThanOrEqual':
        return num >= target;
      default:
        return true;
    }
  }

  if (filterType === 'date') {
    const cellMs = parseAgFilterDateMs(rawValue);
    if (op === 'blank') return cellMs === null;
    if (op === 'notBlank') return cellMs !== null;
    if (cellMs === null) return false;
    const fromMs = parseAgFilterDateMs(cond.dateFrom);
    if (op === 'inRange') {
      const toMs = parseAgFilterDateMs(cond.dateTo);
      if (fromMs === null || toMs === null) return true;
      const low = Math.min(fromMs, toMs);
      const high = Math.max(fromMs, toMs);
      return cellMs > low && cellMs < high;
    }
    if (fromMs === null) return true;
    switch (op) {
      case 'equals':
        return cellMs === fromMs;
      case 'notEqual':
        return cellMs !== fromMs;
      case 'lessThan':
        return cellMs < fromMs;
      case 'lessThanOrEqual':
        return cellMs <= fromMs;
      case 'greaterThan':
        return cellMs > fromMs;
      case 'greaterThanOrEqual':
        return cellMs >= fromMs;
      default:
        return true;
    }
  }

  // Default: AG Grid text / boolean column filter semantics (case-insensitive)
  if (op === 'true') return Boolean(rawValue);
  if (op === 'false') return rawValue === false;
  const isBlank = rawValue === null || rawValue === undefined || String(rawValue).trim() === '';
  if (op === 'blank') return isBlank;
  if (op === 'notBlank') return !isBlank;
  const needle = cond.filter === null || cond.filter === undefined ? '' : String(cond.filter).toLowerCase();
  if (!needle && op !== 'equals' && op !== 'notEqual') return true;
  if (rawValue === null || rawValue === undefined) {
    return op === 'notEqual' || op === 'notContains';
  }
  const cellText = String(rawValue).toLowerCase();
  switch (op) {
    case 'contains':
      return cellText.includes(needle);
    case 'notContains':
      return !cellText.includes(needle);
    case 'equals':
      return cellText === needle;
    case 'notEqual':
      return cellText !== needle;
    case 'startsWith':
      return cellText.startsWith(needle);
    case 'endsWith':
      return cellText.endsWith(needle);
    default:
      return true;
  }
}

function evaluateColumnAgFilter(rawValue: unknown, entry: AgCompoundFilterEntry): boolean {
  const op = typeof entry.operator === 'string' ? entry.operator.toUpperCase() : '';
  if (op === 'AND' || op === 'OR') {
    const conditions: AgSimpleFilterCondition[] = Array.isArray(entry.conditions)
      ? entry.conditions.filter((c): c is AgSimpleFilterCondition => Boolean(c && typeof c === 'object'))
      : [entry.condition1, entry.condition2].filter((c): c is AgSimpleFilterCondition => Boolean(c && typeof c === 'object'));
    if (conditions.length === 0) return true;
    return op === 'OR'
      ? conditions.some((c) => evaluateSimpleAgCondition(rawValue, c))
      : conditions.every((c) => evaluateSimpleAgCondition(rawValue, c));
  }
  return evaluateSimpleAgCondition(rawValue, entry);
}

/**
 * Evaluates an AG Grid Community column filter model (`gridApi.getFilterModel()`) against a
 * single record so paginated grids holding all rows in memory can filter across every page
 * before computing totals and slicing the active page.
 */
export function MatchesAgColumnFilterModel(
  record: DisplayRecord,
  filterModel: Readonly<Record<string, unknown>> | null | undefined,
  fieldsByName?: ReadonlyMap<string, IDataFieldSchema>,
  isFieldDenied?: (fieldName: string) => boolean,
): boolean {
  if (!filterModel) return true;
  for (const [colId, rawEntry] of Object.entries(filterModel)) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const fieldName = fieldsByName?.get(colId.toLowerCase())?.Name ?? colId;
    const rawValue = isFieldDenied?.(fieldName) ? undefined : (record[fieldName] ?? record[colId]);
    if (!evaluateColumnAgFilter(rawValue, rawEntry as AgCompoundFilterEntry)) {
      return false;
    }
  }
  return true;
}

/** Shared context passed into pure-DOM AG Grid cell renderers. */
interface GridRendererContext {
  Controller: MJGridController;
  DetailIdPrefix: string;
  FieldsByName: ReadonlyMap<string, IDataFieldSchema>;
  Rules: readonly GridConditionalFormatRule[];
  Bounds?: ReadonlyMap<string, { Min: number; Max: number }>;
  Slots: Partial<GridSlotHooks>;
  VisibleFields: readonly IDataFieldSchema[];
  DetailRecords: ReadonlyMap<string, DisplayRecord>;
  Depth: number;
  OnDetailHeightMeasured: (rowKey: string, heightPx: number) => void;
  SyncDetailGutterMetrics: () => void;
  GetUserDetailHeightPx: () => number | null;
  PreviewDetailRowHeight: (heightPx: number) => void;
  CommitDetailRowHeight: (heightPx: number | null) => void;
  RegisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => void;
  UnregisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => void;
}

interface ExpanderRendererParams extends ICellRendererParams<GridRowEnvelope> {
  GridContext: GridRendererContext;
}

interface TypedCellRendererParams extends ICellRendererParams<GridRowEnvelope> {
  GridContext: GridRendererContext;
  FieldSchema: IDataFieldSchema;
}

interface DetailFullWidthParams extends ICellRendererParams<GridRowEnvelope> {
  GridContext: GridRendererContext;
}

/** Pure-DOM AG Grid Community expander chevron cell renderer (`▶` / `▼`). */
class MjExpanderCellRenderer implements ICellRendererComp<GridRowEnvelope> {
  private gui!: HTMLElement;
  private button!: HTMLButtonElement;
  private currentRowKey = '';
  private ctx!: GridRendererContext;
  private clickHandler: ((ev: Event) => void) | null = null;

  public init(params: ExpanderRendererParams): void {
    this.ctx = params.GridContext;
    const doc = params.eGridCell?.ownerDocument ?? document;
    this.gui = CreateHtmlElement(doc, 'div', { class: 'mj-grid-expand-cell' });
    this.button = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-grid-expand-btn',
    });
    this.clickHandler = (ev: Event) => {
      ev.stopPropagation();
      if (this.currentRowKey) {
        this.ctx.Controller.ToggleRowExpand(this.currentRowKey);
      }
    };
    this.button.addEventListener('click', this.clickHandler);
    this.gui.appendChild(this.button);
    this.refresh(params);
  }

  public getGui(): HTMLElement { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    return this.gui;
  }

  public refresh(params: ExpanderRendererParams): boolean { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    if (params.data?.__mjIsFooterSummary || params.data?.__mjDetailForKey) {
      this.button.style.display = 'none';
      return true;
    }
    this.button.style.display = '';
    const rowKey = params.data?.__mjRowKey ?? '';
    this.currentRowKey = rowKey;
    const expanded = this.ctx.Controller.ExpandedKeys.some((k) => IdsEqual(k, rowKey));
    this.button.setAttribute('data-mj-expand-btn', rowKey);
    this.button.setAttribute('aria-expanded', String(expanded));
    this.button.setAttribute('aria-controls', buildDetailRegionId(this.ctx.DetailIdPrefix, rowKey));
    this.button.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} details for row ${rowKey}`);
    this.button.classList.toggle('is-expanded', expanded);
    this.button.textContent = expanded ? '▼' : '▶';
    return true;
  }

  public destroy(): void { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    if (this.clickHandler) {
      this.button.removeEventListener('click', this.clickHandler);
      this.clickHandler = null;
    }
  }
}

/** Pure-DOM AG Grid Community full-width master-detail row renderer (MIT — zero Enterprise) with dynamic ResizeObserver auto-height. */
class MjDetailFullWidthRenderer implements ICellRendererComp<GridRowEnvelope> {
  private gui!: HTMLElement;
  private innerEl: HTMLElement | null = null;
  private gutterBtn: HTMLButtonElement | null = null;
  private gutterClickHandler: ((ev: Event) => void) | null = null;
  private resizeHandleEl: HTMLElement | null = null;
  private resizeCleanup: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private currentParams: DetailFullWidthParams | null = null;
  private currentRowKey = '';
  private lastMeasuredHeight = 0;
  private updatingRowHeight = false;
  private isDestroyed = false;
  private slotDisposer: (() => void) | null = null;

  public init(params: DetailFullWidthParams): void {
    const doc = params.eGridCell?.ownerDocument ?? document;
    this.gui = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-panel' });
    this.render(doc, params);
  }

  public getGui(): HTMLElement { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    return this.gui;
  }

  public refresh(params: DetailFullWidthParams): boolean { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    const doc = this.gui.ownerDocument;
    this.currentParams?.GridContext.UnregisterDetailRenderer(this);
    this.disposeSlot();
    this.detachObserver();
    this.detachGutterListener();
    this.detachResizeHandle();
    this.gui.textContent = '';
    this.render(doc, params);
    return true;
  }

  public destroy(): void { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    this.isDestroyed = true;
    this.currentParams?.GridContext.UnregisterDetailRenderer(this);
    this.disposeSlot();
    this.detachObserver();
    this.detachGutterListener();
    this.detachResizeHandle();
    this.currentParams = null;
    this.innerEl = null;
  }

  public ApplyUserHeight(heightPx: number | null, notifyGrid: boolean): void {
    if (this.isDestroyed || !this.currentParams) return;
    this.syncUserHeightDomState(heightPx);
    if (heightPx !== null) {
      this.updatingRowHeight = true;
      try {
        this.lastMeasuredHeight = heightPx;
        this.currentParams.node?.setRowHeight(heightPx);
        if (notifyGrid) {
          this.currentParams.api?.onRowHeightChanged();
        }
      } finally {
        this.updatingRowHeight = false;
      }
      return;
    }
    // Resetting to auto-fit: clear cached measurement and re-measure immediately.
    this.lastMeasuredHeight = 0;
    this.measureAndApplyHeight();
  }

  private syncUserHeightDomState(heightPx: number | null): void {
    const isUserSized = heightPx !== null;
    this.gui.classList.toggle('is-user-sized', isUserSized);
    if (isUserSized) {
      this.gui.style.setProperty('--mj-detail-user-height', `${heightPx}px`);
      this.resizeHandleEl?.setAttribute('aria-valuenow', String(heightPx));
    } else {
      this.gui.style.removeProperty('--mj-detail-user-height');
      const currentVal = this.lastMeasuredHeight > 0 ? this.lastMeasuredHeight : DEFAULT_DETAIL_ROW_HEIGHT_PX;
      this.resizeHandleEl?.setAttribute('aria-valuenow', String(Math.round(currentVal)));
    }
  }

  private disposeSlot(): void {
    if (this.slotDisposer) {
      try {
        this.slotDisposer();
      } catch {
        // Ignore slot cleanup failures during AG Grid row virtualization teardown
      }
      this.slotDisposer = null;
    }
  }

  private detachGutterListener(): void {
    if (this.gutterBtn && this.gutterClickHandler) {
      this.gutterBtn.removeEventListener('click', this.gutterClickHandler);
    }
    this.gutterBtn = null;
    this.gutterClickHandler = null;
  }

  private detachResizeHandle(): void {
    if (this.resizeCleanup) {
      this.resizeCleanup();
      this.resizeCleanup = null;
    }
    this.resizeHandleEl = null;
  }

  private render(doc: Document, params: DetailFullWidthParams): void {
    const rowKey = params.data?.__mjDetailForKey ?? '';
    const ctx = params.GridContext;
    const record = ctx.DetailRecords.get(rowKey) ?? {};
    const panelDepth = Math.min(ctx.Depth + 1, 3);
    this.currentParams = params;
    this.currentRowKey = rowKey;
    this.lastMeasuredHeight = 0;
    ctx.RegisterDetailRenderer(this);

    this.gui.id = buildDetailRegionId(ctx.DetailIdPrefix, rowKey);
    this.gui.setAttribute('role', 'region');
    this.gui.setAttribute('aria-label', `Details for row ${rowKey}`);
    this.gui.setAttribute('data-mj-detail-for', rowKey);
    this.gui.setAttribute('data-mj-detail-row', rowKey);
    this.gui.setAttribute('data-mj-depth', String(panelDepth));
    this.gui.setAttribute('data-mj-slot', 'detail-row');

    // Interactive tree-branch gutter aligned to exact first-data-column left edge; clicking collapses the expanded row.
    const gutterBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-detail-gutter',
      'aria-label': `Collapse details for row ${rowKey}`,
      title: 'Click to collapse row details',
      'data-mj-detail-gutter': 'true',
      'data-mj-depth': String(panelDepth),
    });
    gutterBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-rail-line', 'aria-hidden': 'true' }));
    gutterBtn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-branch-elbow', 'aria-hidden': 'true' }));
    const railNode = CreateHtmlElement(doc, 'span', { class: 'mj-detail-rail-node', 'aria-hidden': 'true' });
    railNode.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-rail-dot' }));
    railNode.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-rail-chevron' }, '⌃'));
    gutterBtn.appendChild(railNode);
    this.gutterClickHandler = (ev: Event) => {
      ev.stopPropagation();
      ctx.Controller.CollapseRow(rowKey);
    };
    gutterBtn.addEventListener('click', this.gutterClickHandler);
    this.gutterBtn = gutterBtn;
    this.gui.appendChild(gutterBtn);

    // Content container aligns its leftmost pixel to the first real data column's left edge.
    // Scrollable body wraps inner content so user-resized panels scroll cleanly without clipping.
    const contentWrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-content',
      'data-mj-detail-content': 'true',
    });
    const scrollBody = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-scroll-body',
      'data-mj-detail-scroll-body': 'true',
    });
    const inner = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-inner' });
    scrollBody.appendChild(inner);
    contentWrap.appendChild(scrollBody);

    const resizeHandle = this.buildResizeHandle(doc, ctx);
    contentWrap.appendChild(resizeHandle);
    this.resizeHandleEl = resizeHandle;

    this.gui.appendChild(contentWrap);
    this.innerEl = inner;

    const initialUserHeight = ctx.GetUserDetailHeightPx();
    this.syncUserHeightDomState(initialUserHeight);

    if (ctx.Slots.RenderDetailRow) {
      const maybeDispose = ctx.Slots.RenderDetailRow(inner, record, rowKey);
      if (typeof maybeDispose === 'function') {
        this.slotDisposer = maybeDispose;
      }
    } else {
      renderDefaultDetailCard(doc, inner, record, rowKey, ctx.VisibleFields);
    }

    ctx.SyncDetailGutterMetrics();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!this.isDestroyed) {
          ctx.SyncDetailGutterMetrics();
        }
      });
    }
    this.attachObserver(inner);
    if (initialUserHeight !== null) {
      this.ApplyUserHeight(initialUserHeight, false);
    } else {
      this.scheduleHeightMeasure();
    }
  }

  private buildResizeHandle(doc: Document, ctx: GridRendererContext): HTMLElement {
    const currentH = ctx.GetUserDetailHeightPx() ?? (this.lastMeasuredHeight || DEFAULT_DETAIL_ROW_HEIGHT_PX);
    const handle = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-resize-handle',
      role: 'separator',
      tabindex: '0',
      'aria-orientation': 'horizontal',
      'aria-label': 'Resize expanded row detail height',
      'aria-valuemin': String(MIN_USER_DETAIL_HEIGHT_PX),
      'aria-valuemax': String(MAX_USER_DETAIL_HEIGHT_PX),
      'aria-valuenow': String(Math.round(currentH)),
      title: 'Drag to resize · Double-click to reset',
      'data-mj-detail-resize-handle': 'true',
    });
    handle.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-resize-grip', 'aria-hidden': 'true' }));

    let activeDragCleanup: (() => void) | null = null;
    const stopActiveDrag = (): void => {
      if (activeDragCleanup) {
        activeDragCleanup();
        activeDragCleanup = null;
      }
    };

    const startDrag = (startY: number, pointerId: number | null): void => {
      stopActiveDrag();
      const win = doc.defaultView ?? window;
      const measuredRectH = this.gui.getBoundingClientRect?.().height ?? 0;
      const startHeight =
        ctx.GetUserDetailHeightPx() ??
        (measuredRectH >= MIN_DETAIL_ROW_HEIGHT_PX ? Math.round(measuredRectH) : this.lastMeasuredHeight || DEFAULT_DETAIL_ROW_HEIGHT_PX);
      let latestHeight = clampUserDetailHeight(startHeight) ?? MIN_USER_DETAIL_HEIGHT_PX;
      handle.classList.add('is-dragging');
      const prevUserSelect = doc.body?.style.userSelect ?? '';
      if (doc.body) {
        doc.body.style.userSelect = 'none';
      }
      if (pointerId !== null && typeof handle.setPointerCapture === 'function') {
        try {
          handle.setPointerCapture(pointerId);
        } catch {
          // Ignore synthetic PointerEvent capture errors in headless/jsdom tests
        }
      }

      const onMove = (ev: Event): void => {
        const clientY = (ev as PointerEvent | MouseEvent).clientY;
        if (!Number.isFinite(clientY)) return;
        const clamped = clampUserDetailHeight(startHeight + (clientY - startY));
        if (clamped !== null && clamped !== latestHeight) {
          latestHeight = clamped;
          ctx.PreviewDetailRowHeight(clamped);
        }
      };

      const onEnd = (): void => {
        stopActiveDrag();
        ctx.CommitDetailRowHeight(latestHeight);
      };

      win.addEventListener('pointermove', onMove);
      win.addEventListener('mousemove', onMove);
      win.addEventListener('pointerup', onEnd);
      win.addEventListener('pointercancel', onEnd);
      win.addEventListener('mouseup', onEnd);

      activeDragCleanup = () => {
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('mousemove', onMove);
        win.removeEventListener('pointerup', onEnd);
        win.removeEventListener('pointercancel', onEnd);
        win.removeEventListener('mouseup', onEnd);
        handle.classList.remove('is-dragging');
        if (doc.body) {
          doc.body.style.userSelect = prevUserSelect;
        }
      };
    };

    const onPointerDown = (ev: Event): void => {
      const pe = ev as PointerEvent;
      if (pe.button !== undefined && pe.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      startDrag(pe.clientY, typeof pe.pointerId === 'number' ? pe.pointerId : null);
    };

    const onMouseDown = (ev: Event): void => {
      // Only handle mousedown if PointerEvent drag wasn't already started
      if (activeDragCleanup) return;
      const me = ev as MouseEvent;
      if (me.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      startDrag(me.clientY, null);
    };

    const onDoubleClick = (ev: Event): void => {
      ev.preventDefault();
      ev.stopPropagation();
      stopActiveDrag();
      ctx.CommitDetailRowHeight(null);
    };

    const onKeyDown = (ev: Event): void => {
      const ke = ev as KeyboardEvent;
      if (ke.key !== 'ArrowDown' && ke.key !== 'ArrowUp' && ke.key !== 'Home') return;
      ke.preventDefault();
      ke.stopPropagation();
      if (ke.key === 'Home') {
        ctx.CommitDetailRowHeight(null);
        return;
      }
      const rectH = this.gui.getBoundingClientRect?.().height ?? 0;
      const base =
        ctx.GetUserDetailHeightPx() ??
        (rectH >= MIN_DETAIL_ROW_HEIGHT_PX ? Math.round(rectH) : this.lastMeasuredHeight || DEFAULT_DETAIL_ROW_HEIGHT_PX);
      const delta = ke.key === 'ArrowDown' ? DETAIL_RESIZE_KEY_STEP_PX : -DETAIL_RESIZE_KEY_STEP_PX;
      const next = clampUserDetailHeight(base + delta);
      if (next !== null) {
        ctx.CommitDetailRowHeight(next);
      }
    };

    handle.addEventListener('pointerdown', onPointerDown);
    handle.addEventListener('mousedown', onMouseDown);
    handle.addEventListener('dblclick', onDoubleClick);
    handle.addEventListener('keydown', onKeyDown);

    this.resizeCleanup = () => {
      stopActiveDrag();
      handle.removeEventListener('pointerdown', onPointerDown);
      handle.removeEventListener('mousedown', onMouseDown);
      handle.removeEventListener('dblclick', onDoubleClick);
      handle.removeEventListener('keydown', onKeyDown);
    };

    return handle;
  }

  private attachObserver(target: HTMLElement): void {
    this.detachObserver();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    this.resizeObserver = new ResizeObserver(() => {
      this.scheduleHeightMeasure();
    });
    this.resizeObserver.observe(target);
  }

  private detachObserver(): void {
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private scheduleHeightMeasure(): void {
    if (this.isDestroyed || this.updatingRowHeight) {
      return;
    }
    if (this.currentParams?.GridContext.GetUserDetailHeightPx() !== null) {
      return;
    }
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer);
    }
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      this.measureAndApplyHeight();
    }, DETAIL_RESIZE_DEBOUNCE_MS);
  }

  private measureAndApplyHeight(): void {
    if (this.isDestroyed || this.updatingRowHeight || !this.innerEl || !this.currentParams) {
      return;
    }
    // Never let ResizeObserver override an explicit user-dragged detail height.
    if (this.currentParams.GridContext.GetUserDetailHeightPx() !== null) {
      return;
    }
    const rectHeight = this.innerEl.getBoundingClientRect().height;
    const contentHeight = Math.max(rectHeight, this.innerEl.scrollHeight);
    if (!Number.isFinite(contentHeight) || contentHeight <= 0) {
      return;
    }
    const nextHeight = Math.max(MIN_DETAIL_ROW_HEIGHT_PX, Math.ceil(contentHeight + DETAIL_HEIGHT_BUFFER_PX));
    if (Math.abs(nextHeight - this.lastMeasuredHeight) < DETAIL_HEIGHT_CHANGE_THRESHOLD_PX) {
      return;
    }
    this.updatingRowHeight = true;
    try {
      this.lastMeasuredHeight = nextHeight;
      this.resizeHandleEl?.setAttribute('aria-valuenow', String(nextHeight));
      this.currentParams.GridContext.OnDetailHeightMeasured(this.currentRowKey, nextHeight);
      this.currentParams.node?.setRowHeight(nextHeight);
      this.currentParams.api?.onRowHeightChanged();
    } finally {
      this.updatingRowHeight = false;
    }
  }
}

/** Pure-DOM AG Grid Community typed cell renderer with conditional formatting and semantic links/badges. */
class MjTypedCellRenderer implements ICellRendererComp<GridRowEnvelope> {
  private gui!: HTMLElement;

  public init(params: TypedCellRendererParams): void {
    const doc = params.eGridCell?.ownerDocument ?? document;
    this.gui = CreateHtmlElement(doc, 'div', { class: 'mj-grid-cell-inner' });
    this.render(doc, params);
  }

  public getGui(): HTMLElement { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    return this.gui;
  }

  public refresh(params: TypedCellRendererParams): boolean { // case-violation-ok-legacy-back-compat: ag-grid-community ICellRendererComp interface contract
    const doc = this.gui.ownerDocument;
    this.gui.textContent = '';
    this.gui.removeAttribute('style');
    this.gui.className = 'mj-grid-cell-inner';
    this.render(doc, params);
    return true;
  }

  private render(doc: Document, params: TypedCellRendererParams): void {
    const field = params.FieldSchema;
    const data = params.data;
    if (!data) return;

    if (data.__mjIsFooterSummary) {
      const summaryVal = data[field.Name];
      this.gui.classList.add('mj-grid-footer-cell');
      if (field.DataType === 'number') this.gui.classList.add('mj-grid-cell-num');
      this.gui.textContent = summaryVal !== null && summaryVal !== undefined ? String(summaryVal) : '';
      return;
    }

    const rowKey = data.__mjRowKey ?? '';
    this.gui.setAttribute('data-mj-cell-key', `${rowKey}:${field.Name}`);
    const val = data[field.Name] as DisplayFieldValue;
    const ctx = params.GridContext;

    if (ctx.Slots.RenderCell) {
      ctx.Slots.RenderCell(this.gui, val, field, data);
      return;
    }

    renderFormattedCellContent(doc, this.gui, val, field, ctx.Rules, ctx.Bounds);
  }
}

function renderDefaultDetailCard(
  doc: Document,
  container: HTMLElement,
  record: DisplayRecord,
  rowKey: string,
  fields: readonly IDataFieldSchema[],
): void {
  const card = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-card' });
  const header = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-header' });
  header.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-grid-detail-title' }, `Record Details (${rowKey})`));
  card.appendChild(header);

  const grid = CreateHtmlElement(doc, 'dl', { class: 'mj-grid-detail-grid' });
  for (const field of fields) {
    const val = record[field.Name];
    const formatted = FieldFormatterEngine.FormatDisplayValue(val, field, { EmptyPlaceholder: '—', MaxTextLength: 0 });
    const item = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-item' });
    item.appendChild(CreateHtmlElement(doc, 'dt', { class: 'mj-grid-detail-label' }, field.DisplayName));
    item.appendChild(CreateHtmlElement(doc, 'dd', { class: 'mj-grid-detail-value', title: formatted }, formatted));
    grid.appendChild(item);
  }
  card.appendChild(grid);
  container.appendChild(card);
}

function renderFormattedCellContent(
  doc: Document,
  target: HTMLElement,
  val: DisplayFieldValue,
  field: IDataFieldSchema,
  rules: readonly GridConditionalFormatRule[],
  bounds?: ReadonlyMap<string, { Min: number; Max: number }>,
): void {
  if (rules.length > 0) {
    const evalResult = GridFormattingEngine.EvaluateCell(field.Name, val, rules, bounds);
    if (evalResult.Matched && evalResult.Style) {
      const tone: GridConditionalFormatTone =
        evalResult.Tone && VALID_TONES.has(evalResult.Tone) ? evalResult.Tone : 'info';
      target.setAttribute('data-mj-format-style', evalResult.Style);
      target.setAttribute('data-mj-tone', tone);

      if (evalResult.Style === 'sparkline' && evalResult.SparklinePoints && evalResult.SparklinePoints.length >= 2) {
        target.appendChild(buildSparklineSvg(doc, evalResult.SparklinePoints, tone));
        return;
      }
      if (evalResult.Style === 'progress_bar' && typeof evalResult.Ratio === 'number') {
        const pct = Math.round(evalResult.Ratio * 100);
        const formatted = FieldFormatterEngine.FormatDisplayValue(val, field, { EmptyPlaceholder: '—' });
        const wrap = CreateHtmlElement(doc, 'div', { class: 'mj-grid-cell-progress' });
        const track = CreateHtmlElement(doc, 'div', { class: 'mj-grid-progress-track' });
        const fill = CreateHtmlElement(doc, 'div', { class: `mj-grid-progress-fill mj-tone-${tone}` });
        fill.style.width = `${pct}%`;
        track.appendChild(fill);
        wrap.appendChild(track);
        wrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-grid-progress-label' }, formatted));
        target.appendChild(wrap);
        return;
      }
      if (evalResult.Style === 'heatmap' && typeof evalResult.Ratio === 'number') {
        const alphaPct = Math.round(HEATMAP_MIN_ALPHA_PCT + evalResult.Ratio * HEATMAP_ALPHA_RANGE_PCT);
        target.classList.add('mj-grid-cell-heatmap', `mj-tone-${tone}`);
        target.style.setProperty('--mj-grid-heat-pct', `${alphaPct}%`);
      } else if (evalResult.Style === 'badge') {
        const formatted = FieldFormatterEngine.FormatDisplayValue(val, field, { EmptyPlaceholder: '—' });
        target.appendChild(
          CreateHtmlElement(doc, 'span', { class: `mj-grid-cell-badge mj-tone-${tone}`, title: formatted }, formatted),
        );
        return;
      } else if (evalResult.Style === 'text_color') {
        target.classList.add(`mj-grid-cell-text-${tone}`);
      }
    }
  }

  if (val === null || val === undefined || val === '') {
    target.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-grid-cell-empty' }, '—'));
    return;
  }

  if (typeof val === 'boolean' || field.DataType === 'boolean') {
    const truthy = Boolean(val);
    const badge = CreateHtmlElement(
      doc,
      'span',
      {
        class: `mj-grid-bool-badge ${truthy ? 'mj-grid-bool-true' : 'mj-grid-bool-false'}`,
        'aria-label': truthy ? 'Yes' : 'No',
        title: truthy ? 'Yes' : 'No',
      },
      truthy ? '✓' : '×',
    );
    target.appendChild(badge);
    return;
  }

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (isLikelyEmail(trimmed)) {
      const link = CreateHtmlElement(
        doc,
        'a',
        {
          href: `mailto:${trimmed}`,
          class: 'mj-grid-cell-link mj-grid-cell-email',
          title: trimmed,
        },
        trimmed,
      );
      link.addEventListener('click', (ev) => ev.stopPropagation());
      target.appendChild(link);
      return;
    }
    if (URL_PATTERN.test(trimmed)) {
      const link = CreateHtmlElement(
        doc,
        'a',
        {
          href: trimmed,
          target: '_blank',
          rel: 'noopener noreferrer',
          class: 'mj-grid-cell-link mj-grid-cell-url',
          title: trimmed,
        },
        trimmed,
      );
      link.addEventListener('click', (ev) => ev.stopPropagation());
      target.appendChild(link);
      return;
    }
  }

  const formatted = FieldFormatterEngine.FormatDisplayValue(val, field, { EmptyPlaceholder: '—' });
  const rawFull = typeof val === 'string' ? val : formatted;
  const span = CreateHtmlElement(
    doc,
    'span',
    {
      class: field.DataType === 'number' ? 'mj-grid-cell-text mj-grid-cell-num' : 'mj-grid-cell-text',
      title: rawFull,
    },
    formatted,
  );
  if (field.DataType === 'number') {
    target.classList.add('mj-grid-cell-align-right');
  }
  target.appendChild(span);
}

function buildSparklineSvg(doc: Document, points: readonly number[], tone: GridConditionalFormatTone): SVGSVGElement {
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(1e-9, max - min);
  const usableH = SPARKLINE_HEIGHT_PX - SPARKLINE_PAD_PX * 2;
  const stepX = points.length > 1 ? SPARKLINE_WIDTH_PX / (points.length - 1) : SPARKLINE_WIDTH_PX;
  const coords = points
    .map((p, i) => {
      const x = Number((i * stepX).toFixed(1));
      const y = Number((SPARKLINE_HEIGHT_PX - SPARKLINE_PAD_PX - ((p - min) / span) * usableH).toFixed(1));
      return `${x},${y}`;
    })
    .join(' ');
  const svg = CreateSvgElement(doc, 'svg', {
    class: `mj-grid-cell-sparkline mj-tone-${tone}`,
    width: String(SPARKLINE_WIDTH_PX),
    height: String(SPARKLINE_HEIGHT_PX),
    viewBox: `0 0 ${SPARKLINE_WIDTH_PX} ${SPARKLINE_HEIGHT_PX}`,
    'aria-hidden': 'true',
  });
  svg.appendChild(
    CreateSvgElement(doc, 'polyline', {
      fill: 'none',
      'stroke-width': '1.75',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      points: coords,
    }),
  );
  return svg;
}

/** Pure L1 vanilla DOM Grid controller powered by MIT `ag-grid-community` with master-detail slot. */
export class MJGridController extends BaseDisplayController<GridViewConfigSpec, GridControllerState, GridEventMap> {
  public readonly Modality = 'Grid';

  private rowExpandable: boolean;
  private depth: number;
  private sortField: string | null;
  private sortDirection: SortDirection;
  private quickFilterText: string;
  private gridSlots: Partial<GridSlotHooks>;
  private readonly explicitUseSemanticTable: boolean | undefined;
  private readonly measuredDetailHeights = new Map<string, number>();
  private userDetailHeightPx: number | null = null;
  private onDetailHeightChanged: ((heightPx: number | null) => void) | null = null;
  private readonly activeDetailRenderers = new Set<MjDetailFullWidthRenderer>();
  private hasAutoExpanded = false;
  private stableKeyCacheRecords: readonly DisplayRecord[] | null = null;
  private stableKeyCacheSchema: unknown = null;
  private stableKeyCacheKeyField = '';
  private stableKeyCacheDeniedSize = -1;
  private stableKeyByRecord = new Map<DisplayRecord, string>();

  private gridApi: GridApi<GridRowEnvelope> | null = null;
  private fallbackDetailCleanups: Array<() => void> = [];

  private flushFallbackDetailCleanups(): void {
    while (this.fallbackDetailCleanups.length > 0) {
      const fn = this.fallbackDetailCleanups.pop();
      try {
        fn?.();
      } catch {
        // Ignore host slot cleanup errors during table rebuild
      }
    }
  }
  private agShellEl: HTMLElement | null = null;
  private agHostEl: HTMLElement | null = null;
  private agToolbarCountEl: HTMLElement | null = null;
  private agSearchInputEl: HTMLInputElement | null = null;
  private agSearchClearEl: HTMLButtonElement | null = null;
  private agBulkBarEl: HTMLElement | null = null;
  private agPagerEl: HTMLElement | null = null;
  private agSelectToggleBtn: HTMLButtonElement | null = null;
  private agDensityButtons: Map<GridDensity, HTMLButtonElement> = new Map();
  private explicitAllowMultiSelect: boolean | undefined;
  private multiSelectActive = false;
  private onMultiSelectActiveChanged: ((active: boolean) => void) | null = null;
  private controlledPage: number | undefined;
  private internalPage = 1;
  private controlledPageSize: number | undefined;
  private internalPageSize: number | undefined;
  private totalRowCount: number | undefined;
  private externalPagination = false;
  private externalSort = false;
  private onPageChange: ((page: number, pageSize: number) => void) | null = null;
  private hasPageChangeHandler = false;
  private lastColumnSignature = '';
  private lastShowColumnFilters = false;
  private lastAppliedSortKey = '';
  private lastAppliedQuickFilter = '';
  private lastAppliedAgFilterSig = '';
  private lastAppliedSchemaName = '';
  private pendingSemanticScrollTop = 0;
  private pendingPagerFocusAttr: string | null = null;
  private lastRowSelectionSig = '';
  private syncingAgSelection = false;
  private syncingAgSort = false;
  private syncingAgFilter = false;
  private agColumnFilterModel: Record<string, unknown> | null = null;
  private agColumnFilterSignature = '';
  private activeContextMenuEl: HTMLElement | null = null;
  private contextMenuDismissHandler: ((ev: Event) => void) | null = null;
  private agRendererContext: GridRendererContext;
  private customColumnOrder: string[] | null = null;
  private readonly detailIdPrefix = String(++gridDetailInstanceSeq);
  private customColumnWidths = new Map<string, number>();

  constructor(options: MJGridControllerOptions = {}) {
    super(DEFAULT_GRID_CONFIG, options);
    this.rowExpandable = options.RowExpandable ?? Boolean(options.Config?.masterDetail?.enabled);
    this.depth = Math.max(0, Math.floor(options.Depth ?? 0));
    this.explicitAllowMultiSelect = options.AllowMultiSelect;
    this.onMultiSelectActiveChanged = options.OnMultiSelectActiveChanged ?? null;
    this.multiSelectActive = this.AllowMultiSelect
      ? Boolean(options.MultiSelectActive ?? (options.Config?.selectionMode === 'checkbox'))
      : false;
    this.userDetailHeightPx = clampUserDetailHeight(options.DetailRowHeightPx);
    this.onDetailHeightChanged = options.OnDetailHeightChanged ?? null;
    this.sortField = options.SortField ?? null;
    this.sortDirection = options.SortDirection ?? null;
    this.controlledPage = options.Page !== undefined && options.Page >= 1 ? Math.floor(options.Page) : undefined;
    this.internalPage = this.controlledPage ?? 1;
    this.controlledPageSize = options.PageSize !== undefined && options.PageSize >= 1 ? Math.floor(options.PageSize) : undefined;
    this.totalRowCount = options.TotalRowCount !== undefined && options.TotalRowCount >= 0 ? Math.floor(options.TotalRowCount) : undefined;
    this.externalPagination = Boolean(options.ExternalPagination);
    this.externalSort = Boolean(options.ExternalSort);
    this.onPageChange = options.OnPageChange ?? null;
    this.hasPageChangeHandler = options.HasPageChangeHandler ?? (options.OnPageChange !== undefined);
    this.quickFilterText = options.QuickFilterText ?? '';
    this.gridSlots = { ...(options.Slots ?? {}) };
    this.explicitUseSemanticTable = options.UseSemanticTable;
    this.agRendererContext = {
      Controller: this,
      DetailIdPrefix: this.detailIdPrefix,
      FieldsByName: new Map(),
      Rules: [],
      Slots: this.gridSlots,
      VisibleFields: [],
      DetailRecords: new Map(),
      Depth: this.depth,
      OnDetailHeightMeasured: (rowKey: string, heightPx: number) => this.recordMeasuredDetailHeight(rowKey, heightPx),
      SyncDetailGutterMetrics: () => this.syncDetailGutterMetrics(),
      GetUserDetailHeightPx: () => this.userDetailHeightPx,
      PreviewDetailRowHeight: (heightPx: number) => this.applyDetailRowHeight(heightPx, false),
      CommitDetailRowHeight: (heightPx: number | null) => this.SetDetailRowHeight(heightPx, true),
      RegisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => this.activeDetailRenderers.add(renderer),
      UnregisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => this.activeDetailRenderers.delete(renderer),
    };
    if (options.Config?.masterDetail?.defaultExpandedKeys && options.Config.masterDetail.defaultExpandedKeys.length > 0) {
      this.expandedKeys = new Set(options.Config.masterDetail.defaultExpandedKeys);
      this.hasAutoExpanded = true;
    } else {
      this.applyAutoExpandIfNeeded();
    }
    this.MountIfProvided(options.Container);
  }

  public get Depth(): number {
    return this.depth;
  }

  public set Depth(value: number) {
    const next = Math.max(0, Math.floor(value));
    if (next === this.depth) return;
    this.depth = next;
    if (!this.AllowMultiSelect && this.multiSelectActive) {
      this.multiSelectActive = false;
      this.ClearSelection();
    }
    if (this.IsMounted) this.Refresh();
  }

  /**
   * Whether multi-row selection mode is permitted on this grid.
   * Defaults to `true` on root grids (`Depth === 0`) and `false` on nested Master-Detail sub-grids (`Depth > 0`).
   */
  public get AllowMultiSelect(): boolean {
    const selMode = this.config.selectionMode;
    if (selMode === 'none' || selMode === 'single') return false;
    if (this.explicitAllowMultiSelect !== undefined) return this.explicitAllowMultiSelect;
    if (this.config.allowMultiSelect !== undefined) return this.config.allowMultiSelect;
    return this.depth === 0;
  }

  public set AllowMultiSelect(value: boolean | undefined) {
    if (value === this.explicitAllowMultiSelect) return;
    this.explicitAllowMultiSelect = value;
    if (!this.AllowMultiSelect && this.multiSelectActive) {
      this.SetMultiSelectActive(false, true);
      return;
    }
    if (this.gridApi) {
      this.applyAgRowSelectionIfChanged();
      this.updateAgToolbarChrome(this.GetFilteredRecords());
      this.syncDetailGutterMetrics();
    } else if (this.IsMounted) {
      this.Refresh();
    }
  }

  /** Whether checkbox multi-row selection mode is currently active (always `false` at rest unless toggled on). */
  public get MultiSelectActive(): boolean {
    return this.AllowMultiSelect && this.multiSelectActive;
  }

  /**
   * Enters or exits multi-row checkbox selection mode.
   * Exiting selection mode clears the active selection and hides row/header checkboxes cleanly.
   */
  public SetMultiSelectActive(active: boolean, emitChange = false): void {
    if (this.destroyed) return;
    const next = this.AllowMultiSelect ? Boolean(active) : false;
    const changed = next !== this.multiSelectActive;
    this.multiSelectActive = next;

    if (!next && this.selectedKeys.size > 0) {
      this.ClearSelection();
    }

    if (this.gridApi) {
      this.applyAgRowSelectionIfChanged();
      this.syncAgSelectionFromController();
      this.updateAgToolbarChrome(this.GetFilteredRecords());
      this.syncDetailGutterMetrics();
    } else if (this.IsMounted && changed) {
      this.Refresh();
    }

    if (changed && emitChange) {
      this.onMultiSelectActiveChanged?.(next);
      this.EmitAfter('AfterMultiSelectModeChange', {
        Source: this,
        Timestamp: new Date(),
        Active: next,
      });
    }
  }

  public override SelectItems(keys: readonly string[]): boolean {
    const ok = super.SelectItems(keys);
    if (ok && !this.destroyed) {
      if (this.gridApi && !this.syncingAgSelection) {
        this.syncAgSelectionFromController();
      }
      if (this.IsMounted) {
        this.updateAgToolbarChrome(this.GetFilteredRecords());
      }
    }
    return ok;
  }

  public get RowExpandable(): boolean {
    return this.rowExpandable;
  }

  public set RowExpandable(value: boolean) {
    this.rowExpandable = value;
    if (this.IsMounted) this.Refresh();
  }

  /** User-preferred expanded detail row height in pixels, or null when auto-fit is active. */
  public get DetailRowHeightPx(): number | null {
    return this.userDetailHeightPx;
  }

  /**
   * Sets or resets (null = snug auto-fit) the expanded detail row height for all expanded rows.
   * When `emitChange` is true (splitter drag commit, keyboard step, or double-click reset), notifies
   * `OnDetailHeightChanged` and emits `AfterDetailHeightChange`.
   */
  public SetDetailRowHeight(heightPx: number | null, emitChange = false): void {
    if (this.destroyed) return;
    this.applyDetailRowHeight(heightPx, emitChange);
  }

  private applyDetailRowHeight(heightPx: number | null, emitChange: boolean): void {
    const next = clampUserDetailHeight(heightPx);
    const changed = next !== this.userDetailHeightPx;
    this.userDetailHeightPx = next;

    // Update all mounted AG Grid full-width detail renderers in place
    if (this.activeDetailRenderers.size > 0) {
      for (const renderer of this.activeDetailRenderers) {
        renderer.ApplyUserHeight(next, false);
      }
      this.gridApi?.onRowHeightChanged();
    } else if (this.gridApi && this.expandedKeys.size > 0) {
      this.gridApi.resetRowHeights();
    }

    // Update any semantic-table detail panels (jsdom / forced-semantic path)
    if (this.contentElement) {
      const panels = this.contentElement.querySelectorAll<HTMLElement>('.mj-grid-semantic-table .mj-grid-detail-panel');
      for (const panel of Array.from(panels)) {
        panel.classList.toggle('is-user-sized', next !== null);
        const scrollBody = panel.querySelector<HTMLElement>('[data-mj-detail-scroll-body="true"]');
        const handle = panel.querySelector<HTMLElement>('[data-mj-detail-resize-handle="true"]');
        if (next !== null) {
          panel.style.setProperty('--mj-detail-user-height', `${next}px`);
          panel.style.height = `${next}px`;
          if (scrollBody) scrollBody.style.maxHeight = `${Math.max(MIN_DETAIL_ROW_HEIGHT_PX, next - DETAIL_HEIGHT_BUFFER_PX)}px`;
          handle?.setAttribute('aria-valuenow', String(next));
        } else {
          panel.style.removeProperty('--mj-detail-user-height');
          panel.style.removeProperty('height');
          if (scrollBody) scrollBody.style.removeProperty('max-height');
          handle?.setAttribute('aria-valuenow', String(DEFAULT_DETAIL_ROW_HEIGHT_PX));
        }
      }
    }

    if (this.depth > 0) {
      this.syncNestedGridHeight();
    }

    if (emitChange) {
      this.onDetailHeightChanged?.(next);
      this.EmitAfter('AfterDetailHeightChange', {
        Source: this,
        Timestamp: new Date(),
        HeightPx: next,
      });
      if (changed) {
        this.Announce(next !== null ? `Expanded detail height set to ${next} pixels.` : 'Expanded detail height reset to auto-fit.');
      }
    }
  }

  public get SortField(): string | null {
    return this.sortField;
  }

  public get SortDirection(): SortDirection {
    return this.sortDirection;
  }

  public get QuickFilterText(): string {
    return this.quickFilterText;
  }

  /** Exposes the live MIT `ag-grid-community` `GridApi` for host interoperability (null in jsdom/unmounted). */
  public GetGridApi(): GridApi<GridRowEnvelope> | null {
    return this.gridApi;
  }

  /** Switches row density (`compact` 32px / `comfortable` 40px / `spacious` 48px). */
  public SetDensity(density: GridDensity): void {
    if (this.destroyed) return;
    this.config = { ...this.config, density };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Grid density set to ${density}.`);
  }

  /** Updates the built-in quick-filter search text. */
  public SetQuickFilter(text: string): void {
    if (this.destroyed) return;
    this.quickFilterText = text;
    if (this.gridApi && !this.isPagerVisible()) {
      this.gridApi.setGridOption('quickFilterText', text);
      this.updateAgToolbarChrome(this.GetFilteredRecords());
      return;
    }
    if (this.isPagerVisible()) {
      if (this.controlledPage === undefined) {
        this.internalPage = 1;
      } else if (this.controlledPage > 1 && !this.externalPagination) {
        this.requestPageChange(1, this.resolveEffectivePageSize());
      }
    }
    if (this.IsMounted) this.Refresh();
  }

  /** Builds a MIT `ag-grid-community`-compatible options snapshot (zero AG Grid Enterprise). */
  /** Moves a visible column left (-1) or right (+1) for keyboard column reordering (K4/K5). */
  public MoveColumn(fieldName: string, delta: -1 | 1): boolean {
    if (this.destroyed) return false;
    const ordered = this.resolveOrderedFields().map((f) => f.Name);
    const idx = ordered.findIndex((n) => n.toLowerCase() === fieldName.toLowerCase());
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) return false;
    const nextOrder = [...ordered];
    const [moved] = nextOrder.splice(idx, 1);
    if (!moved) return false;
    nextOrder.splice(targetIdx, 0, moved);
    this.customColumnOrder = nextOrder;
    if (this.IsMounted) this.Refresh();
    this.Announce(`Moved column ${moved} ${delta < 0 ? 'left' : 'right'} to position ${targetIdx + 1} of ${nextOrder.length}.`);
    return true;
  }

  /** Adjusts a column's pixel width by `deltaPx` for keyboard column resizing (K4/K5). */
  public StepColumnWidth(fieldName: string, deltaPx: number): number {
    const field = this.resolveOrderedFields().find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    const key = (field?.Name ?? fieldName).toLowerCase();
    const baseWidth = this.customColumnWidths.get(key) ?? (field ? ColumnLayoutEngine.EstimateColumnWidth(field) : 160);
    const nextWidth = Math.max(MIN_COLUMN_WIDTH_PX, Math.round(baseWidth + deltaPx));
    this.customColumnWidths.set(key, nextWidth);
    if (this.IsMounted) this.Refresh();
    this.Announce(`Resized column ${field?.DisplayName ?? fieldName} to ${nextWidth} pixels.`);
    return nextWidth;
  }

  /** Opens an accessible column menu dialog with Move left / Move right / Width stepper controls (K4/K5). */
  public OpenColumnMenu(focusField?: string | null, opener?: HTMLElement | null): void {
    if (!this.rootElement) return;
    const doc = this.rootElement.ownerDocument;
    let untrackOverlay: (() => void) | null = null;
    const close = OpenAccessibleModalDialog(doc, {
      Title: 'Column order and width',
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      OnClose: () => { untrackOverlay?.(); untrackOverlay = null; },
      RestoreFocus: () => {
        if (opener && opener.isConnected) {
          FocusElementWithClearance(opener);
          return;
        }
        if (focusField && this.rootElement) {
          const btn = this.rootElement.querySelector<HTMLElement>(`[data-mj-col-menu="${escapeCssAttrValue(focusField)}"]`);
          if (btn) { FocusElementWithClearance(btn); return; }
        }
        this.FocusItemOrContainer();
      },
      RenderBody: (body, dismiss) => {
        const renderList = (): void => {
          body.textContent = '';
          const fields = this.resolveOrderedFields();
          const list = CreateHtmlElement(doc, 'div', { role: 'list', 'aria-label': 'Grid columns' });
          fields.forEach((f, idx) => {
            const row = CreateHtmlElement(doc, 'div', {
              role: 'listitem',
              class: 'mj-a11y-dialog-field',
              'data-mj-col-menu-item': f.Name,
            });
            const width = this.customColumnWidths.get(f.Name.toLowerCase()) ?? ColumnLayoutEngine.EstimateColumnWidth(f);
            row.appendChild(CreateHtmlElement(doc, 'span', undefined, `${f.DisplayName} (${width}px)`));
            const controls = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-bar-actions' });

            const leftBtn = CreateHtmlElement(doc, 'button', {
              type: 'button',
              class: 'mj-a11y-action-btn',
              'aria-label': `Move ${f.DisplayName} left`,
              'data-mj-col-move-left': f.Name,
              ...(idx === 0 ? { disabled: 'true' } : {}),
            }, 'Move left');
            leftBtn.addEventListener('click', () => {
              this.MoveColumn(f.Name, -1);
              renderList();
            });

            const rightBtn = CreateHtmlElement(doc, 'button', {
              type: 'button',
              class: 'mj-a11y-action-btn',
              'aria-label': `Move ${f.DisplayName} right`,
              'data-mj-col-move-right': f.Name,
              ...(idx === fields.length - 1 ? { disabled: 'true' } : {}),
            }, 'Move right');
            rightBtn.addEventListener('click', () => {
              this.MoveColumn(f.Name, 1);
              renderList();
            });

            const narrowBtn = CreateHtmlElement(doc, 'button', {
              type: 'button',
              class: 'mj-a11y-action-btn',
              'aria-label': `Narrow ${f.DisplayName} column`,
              'data-mj-col-narrow': f.Name,
            }, 'Narrow');
            narrowBtn.addEventListener('click', () => {
              this.StepColumnWidth(f.Name, -COLUMN_WIDTH_STEP_PX);
              renderList();
            });

            const widenBtn = CreateHtmlElement(doc, 'button', {
              type: 'button',
              class: 'mj-a11y-action-btn',
              'aria-label': `Widen ${f.DisplayName} column`,
              'data-mj-col-widen': f.Name,
            }, 'Widen');
            widenBtn.addEventListener('click', () => {
              this.StepColumnWidth(f.Name, COLUMN_WIDTH_STEP_PX);
              renderList();
            });

            controls.appendChild(leftBtn);
            controls.appendChild(rightBtn);
            controls.appendChild(narrowBtn);
            controls.appendChild(widenBtn);
            row.appendChild(controls);
            list.appendChild(row);
          });
          body.appendChild(list);

          const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
          const doneBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-a11y-action-btn' }, 'Done');
          doneBtn.addEventListener('click', dismiss);
          footer.appendChild(doneBtn);
          body.appendChild(footer);

          if (focusField) {
            const target = body.querySelector<HTMLElement>(`[data-mj-col-menu-item="${escapeCssAttrValue(focusField)}"] button:not([disabled])`);
            if (target) FocusElementWithClearance(target);
          }
        };
        renderList();
      },
    });
    untrackOverlay = this.TrackOverlayCleanup(close);
  }

  public BuildAgGridCompatibleOptions(): AgGridCompatibleOptions {
    const density = this.config.density ?? 'comfortable';
    const baseRowHeight = this.config.rowHeight ?? DEFAULT_ROW_HEIGHT_BY_DENSITY[density];
    const detailHeight = this.resolveDefaultDetailHeight();
    const allowColumnFilters = this.config.showColumnFilters === true;
    const pinnedLeft = new Set((this.config.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const pinnedRight = new Set((this.config.pinnedRightFields ?? []).map((f) => f.toLowerCase()));

    const columnDefs: AgGridCompatibleColumnDef[] = this.resolveOrderedFields().map((f) => ({
      field: f.Name,
      headerName: f.DisplayName,
      width: this.customColumnWidths.get(f.Name.toLowerCase()) ?? ColumnLayoutEngine.EstimateColumnWidth(f),
      sortable: f.Capabilities?.Sortable !== false,
      filter: allowColumnFilters && f.Capabilities?.Filterable !== false,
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
      getRowHeight: (params) =>
        params.data?.__mjDetailForKey
          ? (this.measuredDetailHeights.get(params.data.__mjDetailForKey) ?? detailHeight)
          : baseRowHeight,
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

  public override set Records(value: readonly DisplayRecord[]) {
    const pruned = this.pruneStaleSelections(value, this.schema, this.keyField, this.externalPagination);
    super.Records = value;
    this.pruneMeasuredDetailHeights(value);
    this.applyAutoExpandIfNeeded();
    if (pruned) {
      this.EmitAfter('AfterSelectionChange', new AfterSelectionChangeEventArgs(this, this.SelectedKeys));
    }
  }

  public override get Records(): readonly DisplayRecord[] {
    return super.Records;
  }

  public override Update(patch: Partial<MJGridControllerOptions>): void {
    let pruned = false;
    if (patch.Records !== undefined) {
      pruned = this.pruneStaleSelections(
        patch.Records,
        patch.Schema !== undefined ? patch.Schema : this.schema,
        patch.KeyField !== undefined ? patch.KeyField : this.keyField,
        patch.ExternalPagination !== undefined ? Boolean(patch.ExternalPagination) : this.externalPagination,
      );
    }
    super.Update(patch);
    if (patch.Records !== undefined) {
      this.pruneMeasuredDetailHeights(patch.Records);
    }
    if (patch.Records !== undefined || patch.Config !== undefined) {
      this.applyAutoExpandIfNeeded();
    }
    if (pruned) {
      this.EmitAfter('AfterSelectionChange', new AfterSelectionChangeEventArgs(this, this.SelectedKeys));
    }
  }

  /** Collapses a single master-detail row; cancelable via `BeforeRowExpand`. */
  public CollapseRow(rowKey: string): boolean {
    if (this.destroyed) return false;
    if (!this.IsKeyExpanded(rowKey)) return true;
    const record = this.FindRecordByKey(rowKey);
    const before = new BeforeRowExpandEventArgs(this, rowKey, false, record);
    if (!this.EmitBefore('BeforeRowExpand', before)) return false;

    this.measuredDetailHeights.delete(rowKey);
    this.expandedKeys = new Set(Array.from(this.expandedKeys).filter((k) => !IdsEqual(k, rowKey)));
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterRowExpand', new AfterRowExpandEventArgs(this, rowKey, false, Array.from(this.expandedKeys)));
    this.Announce(`Row ${rowKey} collapsed.`);
    return true;
  }

  /** Updates sort field/direction; cancelable via `BeforeSortChange`. No-ops if unchanged. */
  public SetSort(field: string | null, direction: SortDirection): boolean {
    if (this.destroyed) return false;
    const normalizedField = direction ? (field && field.trim().length > 0 ? field : null) : null;
    const normalizedDir: SortDirection = normalizedField ? direction : null;
    if (this.sortField === normalizedField && this.sortDirection === normalizedDir) {
      return true;
    }
    const targetField = normalizedField ?? '';
    const before = new BeforeSortChangeEventArgs(this, targetField, normalizedDir);
    if (!this.EmitBefore('BeforeSortChange', before)) return false;
    this.sortField = normalizedField;
    this.sortDirection = normalizedDir;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterSortChange', new AfterSortChangeEventArgs(this, targetField, normalizedDir));
    this.Announce(normalizedDir ? `Sorted by ${targetField} ${normalizedDir === 'asc' ? 'ascending' : 'descending'}.` : 'Sort cleared.');
    return true;
  }

  /**
   * Programmatically synchronizes sort state from an external host binding (e.g. Angular `@Input()`
   * or React prop) without emitting `BeforeSortChange` or `AfterSortChange`, preventing feedback loops.
   */
  public SyncSortState(field: string | null, direction: SortDirection): void {
    if (this.destroyed) return;
    const normalizedField = direction ? (field && field.trim().length > 0 ? field : null) : null;
    const normalizedDir: SortDirection = normalizedField ? direction : null;
    if (this.sortField === normalizedField && this.sortDirection === normalizedDir) {
      return;
    }
    this.sortField = normalizedField;
    this.sortDirection = normalizedDir;
    if (this.IsMounted) this.Refresh();
  }

  /**
   * Synchronizes controlled pagination & external-sort settings from a host component (React/Angular)
   * without emitting `AfterPageChange`, refreshing only when any value changed.
   */
  public SyncPaginationState(params: {
    Page?: number;
    PageSize?: number;
    TotalRowCount?: number;
    ExternalPagination?: boolean;
    ExternalSort?: boolean;
    HasPageChangeHandler?: boolean;
  }): void {
    if (this.destroyed) return;
    const nextPage = params.Page !== undefined && params.Page >= 1 ? Math.floor(params.Page) : undefined;
    const nextPageSize = params.PageSize !== undefined && params.PageSize >= 1 ? Math.floor(params.PageSize) : undefined;
    const nextTotal =
      params.TotalRowCount !== undefined && params.TotalRowCount >= 0 ? Math.floor(params.TotalRowCount) : undefined;
    const nextExtPagination = Boolean(params.ExternalPagination);
    const nextExtSort = Boolean(params.ExternalSort);
    const nextHasHandler = params.HasPageChangeHandler ?? this.hasPageChangeHandler;

    const changed =
      this.controlledPage !== nextPage ||
      this.controlledPageSize !== nextPageSize ||
      this.totalRowCount !== nextTotal ||
      this.externalPagination !== nextExtPagination ||
      this.externalSort !== nextExtSort ||
      this.hasPageChangeHandler !== nextHasHandler;

    if (!changed) return;

    this.controlledPage = nextPage;
    if (nextPage !== undefined) {
      this.internalPage = nextPage;
    }
    this.controlledPageSize = nextPageSize;
    this.totalRowCount = nextTotal;
    this.externalPagination = nextExtPagination;
    this.externalSort = nextExtSort;
    this.hasPageChangeHandler = nextHasHandler;
    if (this.IsMounted) this.Refresh();
  }

  /** True when the pagination bar should be shown below the grid. */
  private isPagerVisible(): boolean {
    return (
      this.config.showPager === true ||
      this.totalRowCount !== undefined ||
      this.controlledPage !== undefined ||
      this.hasPageChangeHandler
    );
  }

  private resolveEffectivePageSize(): number {
    const candidate = this.controlledPageSize ?? this.internalPageSize ?? this.config.pageSize ?? DEFAULT_PAGER_PAGE_SIZE;
    return Math.max(1, Math.floor(candidate));
  }

  private resolveTotalRowCount(fallbackCount: number): number {
    return this.totalRowCount !== undefined ? this.totalRowCount : fallbackCount;
  }

  private resolveEffectivePage(totalRows: number, pageSize: number): number {
    const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
    const raw = this.controlledPage ?? this.internalPage;
    return Math.min(Math.max(1, raw), totalPages);
  }

  private resolveVisiblePageRecords(records: readonly DisplayRecord[]): readonly DisplayRecord[] {
    if (this.externalPagination || !this.isPagerVisible()) {
      return records;
    }
    const pageSize = this.resolveEffectivePageSize();
    const page = this.resolveEffectivePage(records.length, pageSize);
    const startIdx = (page - 1) * pageSize;
    return records.slice(startIdx, startIdx + pageSize);
  }

  private requestPageChange(nextPage: number, nextPageSize: number): void {
    const safePage = Math.max(1, Math.floor(nextPage));
    const safeSize = Math.max(1, Math.floor(nextPageSize));
    if (this.controlledPage === undefined) {
      this.internalPage = safePage;
    }
    if (this.controlledPageSize === undefined) {
      this.internalPageSize = safeSize;
    }
    this.EmitAfter('AfterPageChange', {
      Source: this,
      Timestamp: new Date(),
      Page: safePage,
      PageSize: safeSize,
    });
    this.onPageChange?.(safePage, safeSize);
    if ((this.controlledPage === undefined || this.controlledPageSize === undefined) && this.IsMounted) {
      this.Refresh();
    }
  }

  /** Ensures the sort-invariant record -> rowKey cache matches the current `records` + `schema`. */
  private ensureStableRowKeyCache(): void {
    const denied = this.GetDeniedFieldSet();
    if (
      this.stableKeyCacheRecords === this.records &&
      this.stableKeyCacheSchema === this.schema &&
      this.stableKeyCacheKeyField === this.keyField &&
      this.stableKeyCacheDeniedSize === denied.size
    ) {
      return;
    }
    this.stableKeyCacheRecords = this.records;
    this.stableKeyCacheSchema = this.schema;
    this.stableKeyCacheKeyField = this.keyField;
    this.stableKeyCacheDeniedSize = denied.size;
    this.stableKeyByRecord = new Map<DisplayRecord, string>();
    const stableKeys = ResolveStableRowKeys(this.records, this.schema, this.keyField, denied);
    for (let i = 0; i < this.records.length; i++) {
      this.stableKeyByRecord.set(this.records[i]!, stableKeys[i]!);
    }
  }

  /** Resolves the sort-invariant row key for a record belonging to this grid. */
  private resolveStableKeyForRecord(record: DisplayRecord, fallbackIndex: number): string {
    this.ensureStableRowKeyCache();
    return this.stableKeyByRecord.get(record) ?? ResolveRecordKey(record, this.keyField, fallbackIndex);
  }

  /** Resolves a record using the grid's sort-invariant row keys (Query `qk:<hash>` or Entity PK). */
  protected override FindRecordByKey(key: string): DisplayRecord | null {
    this.ensureStableRowKeyCache();
    for (let i = 0; i < this.records.length; i++) {
      const rec = this.records[i]!;
      const rowKey = this.stableKeyByRecord.get(rec) ?? ResolveRecordKey(rec, this.keyField, i);
      if (IdsEqual(rowKey, key)) return rec;
    }
    return null;
  }

  /** Expands all currently visible rows using sort-invariant row keys. */
  public override ExpandAll(): void {
    if (this.destroyed) return;
    this.expandedKeys = new Set(
      this.GetFilteredRecords().map((r, i) => this.resolveStableKeyForRecord(r, i)),
    );
    if (this.IsMounted) this.Refresh();
    this.Announce('Expanded all items.');
  }

  /** Edits a single cell value; cancelable via `BeforeCellEdit`. */
  public EditCell(rowKey: string, field: string, nextValue: DisplayFieldValue): boolean {
    if (this.destroyed || this.GetDeniedFieldSet().has(field.toLowerCase())) return false;
    const idx = this.records.findIndex((r, i) => IdsEqual(this.resolveStableKeyForRecord(r, i), rowKey));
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

  protected override PreserveDomOnRefresh(): boolean {
    return !this.useSemanticMode();
  }

  protected override CleanupBeforeRender(): void {
    const scrollEl = this.contentElement?.querySelector<HTMLElement>('.mj-grid-table-scroll');
    this.pendingSemanticScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    const doc = this.contentElement?.ownerDocument;
    const active = doc?.activeElement as HTMLElement | null;
    this.pendingPagerFocusAttr = null;
    if (active && this.contentElement?.contains(active)) {
      for (const attr of [
        'data-mj-grid-page-first',
        'data-mj-grid-page-prev',
        'data-mj-grid-page-next',
        'data-mj-grid-page-last',
        'data-mj-grid-page-size',
      ]) {
        if (active.hasAttribute(attr)) {
          this.pendingPagerFocusAttr = attr;
          break;
        }
      }
    }
  }

  protected override OnDestroyInstance(): void {
    this.closeContextMenu();
    this.flushFallbackDetailCleanups();
    if (this.gridApi) {
      this.gridApi.destroy();
      this.gridApi = null;
    }
    this.agShellEl = null;
    this.agHostEl = null;
    this.agToolbarCountEl = null;
    this.agSearchInputEl = null;
    this.agSearchClearEl = null;
    this.agBulkBarEl = null;
    this.agDensityButtons.clear();
    this.measuredDetailHeights.clear();
    this.lastColumnSignature = '';
    this.agColumnFilterModel = null;
    this.agColumnFilterSignature = '';
  }

  protected override OnConfigChange(): void {
    if (this.config.masterDetail?.enabled !== undefined) {
      this.rowExpandable = Boolean(this.config.masterDetail.enabled);
    }
  }

  protected override OnStateApply(state: Partial<GridControllerState>): void {
    if (state.sortField !== undefined) this.sortField = state.sortField;
    if (state.sortDirection !== undefined) this.sortDirection = state.sortDirection;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    this.flushFallbackDetailCleanups();
    if (this.useSemanticMode()) {
      this.renderSemanticGrid(doc, content, records);
      return;
    }
    this.renderAgGrid(doc, content, records);
  }

  private useSemanticMode(): boolean {
    if (this.explicitUseSemanticTable !== undefined) return this.explicitUseSemanticTable;
    return detectJsdomEnvironment(this.contentElement?.ownerDocument ?? this.container?.ownerDocument ?? null);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Real MIT `ag-grid-community` (`^35.0.1`) Browser Implementation
  // ─────────────────────────────────────────────────────────────────────────

  private renderAgGrid(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    ensureAgGridRegistered();
    this.pendingSemanticScrollTop = 0;
    const fields = this.resolveOrderedFields();
    const fieldsByName = new Map<string, IDataFieldSchema>();
    for (const f of fields) fieldsByName.set(f.Name.toLowerCase(), f);
    if (this.config.showColumnFilters !== true && this.agColumnFilterModel !== null) {
      this.agColumnFilterModel = null;
      this.agColumnFilterSignature = '';
    }
    const preFilterAllRows = this.isPagerVisible() && !this.externalPagination;
    const quickFiltered = preFilterAllRows ? this.applyQuickFilter(records, fields) : records;
    const filtered = preFilterAllRows ? this.applyAgColumnFilters(quickFiltered, fieldsByName) : quickFiltered;
    const sorted = this.buildSortedRecords(filtered);
    const visiblePageRecords = this.resolveVisiblePageRecords(sorted);
    const totalsScopeRecords = this.externalPagination ? visiblePageRecords : sorted;
    const effectiveAgQuickFilter = preFilterAllRows ? '' : this.quickFilterText;
    const rules = this.config.conditionalFormatRules ?? [];
    const bounds = rules.length > 0 ? GridFormattingEngine.ComputeFieldBounds(visiblePageRecords, rules) : undefined;
    const density = this.config.density ?? 'comfortable';
    const baseRowHeight = this.config.rowHeight ?? DEFAULT_ROW_HEIGHT_BY_DENSITY[density];
    const detailHeight = this.resolveDefaultDetailHeight();

    const detailRecords = new Map<string, DisplayRecord>();
    const rowData = this.buildFlattenedAgRows(visiblePageRecords, detailRecords);
    this.agRendererContext = {
      Controller: this,
      DetailIdPrefix: this.detailIdPrefix,
      FieldsByName: fieldsByName,
      Rules: rules,
      Bounds: bounds,
      Slots: this.gridSlots,
      VisibleFields: fields,
      DetailRecords: detailRecords,
      Depth: this.depth,
      OnDetailHeightMeasured: (rowKey: string, heightPx: number) => this.recordMeasuredDetailHeight(rowKey, heightPx),
      SyncDetailGutterMetrics: () => this.syncDetailGutterMetrics(),
      GetUserDetailHeightPx: () => this.userDetailHeightPx,
      PreviewDetailRowHeight: (heightPx: number) => this.applyDetailRowHeight(heightPx, false),
      CommitDetailRowHeight: (heightPx: number | null) => this.SetDetailRowHeight(heightPx, true),
      RegisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => this.activeDetailRenderers.add(renderer),
      UnregisterDetailRenderer: (renderer: MjDetailFullWidthRenderer) => this.activeDetailRenderers.delete(renderer),
    };
    const pinnedBottomRowData = this.buildPinnedFooterRows(totalsScopeRecords, fields);
    const colSignature = this.buildColumnSignature(fields);

    if (!this.agShellEl || !this.agHostEl || !content.contains(this.agShellEl)) {
      content.textContent = '';
      this.buildAgShellDom(doc, content, density);
    }

    this.agShellEl!.setAttribute('data-density', density);
    this.agShellEl!.setAttribute('data-mj-depth', String(this.depth));
    this.agShellEl!.setAttribute('data-master-detail', String(this.rowExpandable));
    this.updateAgToolbarChrome(sorted);
    this.updateAgPagerChrome(doc, visiblePageRecords.length, sorted.length);
    this.syncNestedGridHeight(visiblePageRecords.length, baseRowHeight, pinnedBottomRowData.length > 0);

    if (!this.gridApi) {
      const gridTheme = themeQuartz.withPart(colorSchemeVariable).withParams({
        backgroundColor: 'var(--mj-bg-surface)',
        foregroundColor: 'var(--mj-text-primary)',
        headerBackgroundColor: 'var(--mj-bg-surface-card)',
        headerTextColor: 'var(--mj-text-secondary)',
        borderColor: 'var(--mj-border-default)',
        rowBorder: true,
        oddRowBackgroundColor: 'color-mix(in srgb, var(--mj-bg-surface-sunken) 45%, var(--mj-bg-surface))',
        rowHoverColor: 'var(--mj-bg-surface-hover)',
        selectedRowBackgroundColor: 'color-mix(in srgb, var(--mj-status-warning) 10%, var(--mj-bg-surface))',
        accentColor: 'var(--mj-brand-primary)',
        fontFamily: 'inherit',
        fontSize: 13,
        headerFontSize: 12,
        headerFontWeight: 600,
        headerHeight: DEFAULT_HEADER_HEIGHT_PX,
        rowHeight: baseRowHeight,
      });

      const gridOptions: GridOptions<GridRowEnvelope> = {
        theme: gridTheme,
        columnDefs: this.buildAgColumnDefs(fields),
        rowData,
        pinnedBottomRowData,
        rowHeight: baseRowHeight,
        headerHeight: DEFAULT_HEADER_HEIGHT_PX,
        quickFilterText: effectiveAgQuickFilter,
        animateRows: !this.reducedMotion && !this.rowExpandable,
        defaultColDef: {
          resizable: true,
          sortable: true,
          filter: false,
          minWidth: MIN_COLUMN_WIDTH_PX,
        },
        rowSelection: this.buildAgRowSelection(),
        postSortRows: (params) => {
          const nodes = params.nodes;
          if (!nodes || nodes.length === 0) return;
          const detailByParent = new Map<string, (typeof nodes)[number]>();
          const parentNodes: Array<(typeof nodes)[number]> = [];
          for (const node of nodes) {
            const detailFor = node.data?.__mjDetailForKey;
            if (detailFor) {
              detailByParent.set(detailFor, node);
            } else {
              parentNodes.push(node);
            }
          }
          if (detailByParent.size === 0) return;
          const reordered: Array<(typeof nodes)[number]> = [];
          for (const parent of parentNodes) {
            reordered.push(parent);
            const rowKey = parent.data?.__mjRowKey;
            if (rowKey && detailByParent.has(rowKey)) {
              reordered.push(detailByParent.get(rowKey)!);
              detailByParent.delete(rowKey);
            }
          }
          for (const leftover of detailByParent.values()) {
            reordered.push(leftover);
          }
          nodes.length = 0;
          nodes.push(...reordered);
        },
        getRowId: (params) => {
          if (params.data.__mjDetailForKey) return `__detail__:${params.data.__mjDetailForKey}`;
          if (params.data.__mjIsFooterSummary) return '__mj_footer_summary__';
          return params.data.__mjRowKey ?? '';
        },
        isFullWidthRow: (params: IsFullWidthRowParams<GridRowEnvelope>) =>
          Boolean(params.rowNode.data?.__mjDetailForKey),
        fullWidthCellRenderer: MjDetailFullWidthRenderer,
        fullWidthCellRendererParams: () => ({ GridContext: this.agRendererContext }),
        getRowHeight: (params: RowHeightParams<GridRowEnvelope>) => {
          const detailKey = params.data?.__mjDetailForKey;
          if (detailKey) {
            if (this.userDetailHeightPx !== null) {
              return this.userDetailHeightPx;
            }
            return this.measuredDetailHeights.get(detailKey) ?? this.resolveDefaultDetailHeight();
          }
          const currentDensity = this.config.density ?? 'comfortable';
          return this.config.rowHeight ?? DEFAULT_ROW_HEIGHT_BY_DENSITY[currentDensity];
        },
        onSelectionChanged: (ev: SelectionChangedEvent<GridRowEnvelope>) => this.handleAgSelectionChanged(ev),
        onSortChanged: (ev: SortChangedEvent<GridRowEnvelope>) => this.handleAgSortChanged(ev),
        onFilterChanged: (ev: FilterChangedEvent<GridRowEnvelope>) => this.handleAgFilterChanged(ev),
        onCellValueChanged: (ev: CellValueChangedEvent<GridRowEnvelope>) => this.handleAgCellValueChanged(ev),
        onRowDoubleClicked: (ev: RowDoubleClickedEvent<GridRowEnvelope>) => this.handleAgRowDoubleClicked(ev),
        onCellContextMenu: (ev: CellContextMenuEvent<GridRowEnvelope>) => this.handleAgCellContextMenu(ev),
        onGridReady: () => this.syncDetailGutterMetrics(),
        onFirstDataRendered: () => this.syncDetailGutterMetrics(),
        onDisplayedColumnsChanged: () => this.syncDetailGutterMetrics(),
        onColumnResized: (ev) => {
          this.syncDetailGutterMetrics();
          if (ev.finished && ev.column) {
            const field = ev.column.getColId();
            if (field && field !== EXPANDER_COLUMN_ID && !field.startsWith('ag-Grid-')) {
              this.EmitAfter('AfterColumnResize', { Source: this, Timestamp: new Date(), Field: field, Width: Math.round(ev.column.getActualWidth()) });
            }
          }
        },
        onColumnVisible: () => this.syncDetailGutterMetrics(),
        onColumnMoved: (ev) => {
          this.syncDetailGutterMetrics();
          if (ev.finished && ev.column) {
            const field = ev.column.getColId();
            if (field && field !== EXPANDER_COLUMN_ID && !field.startsWith('ag-Grid-')) {
              const allCols = ev.api
                .getAllDisplayedColumns()
                .map((c) => c.getColId())
                .filter((id) => id !== EXPANDER_COLUMN_ID && !id.startsWith('ag-Grid-'));
              this.EmitAfter('AfterColumnMove', {
                Source: this,
                Timestamp: new Date(),
                Field: field,
                ToIndex: Math.max(0, allCols.indexOf(field)),
                ColumnOrder: allCols,
              });
            }
          }
        },
      };

      this.syncingAgSort = true;
      this.syncingAgSelection = true;
      try {
        this.gridApi = createGrid(this.agHostEl!, gridOptions);
        this.lastColumnSignature = colSignature;
        this.lastShowColumnFilters = this.config.showColumnFilters === true;
        this.lastRowSelectionSig = this.computeAgRowSelectionSignature();
        this.syncAgSelectionFromController();
        this.syncDetailGutterMetrics();
      } finally {
        this.lastAppliedSortKey = this.currentSortKey();
        this.lastAppliedQuickFilter = this.quickFilterText;
        this.lastAppliedAgFilterSig = this.agColumnFilterSignature;
        this.lastAppliedSchemaName = this.schema?.Name ?? '';
        this.syncingAgSort = false;
        this.syncingAgSelection = false;
      }
      return;
    }

    const isInPlaceDataRefresh = this.isInPlaceDataRefresh(colSignature);
    const viewportSnapshot = isInPlaceDataRefresh ? this.captureAgViewportPosition() : null;

    this.syncingAgSort = true;
    this.syncingAgSelection = true;
    this.syncingAgFilter = true;
    try {
      if (colSignature !== this.lastColumnSignature) {
        const showFiltersNow = this.config.showColumnFilters === true;
        this.gridApi.setGridOption('columnDefs', this.buildAgColumnDefs(fields));
        if (this.lastShowColumnFilters && !showFiltersNow) {
          this.agColumnFilterModel = null;
          this.agColumnFilterSignature = '';
          this.gridApi.setFilterModel(null);
        }
        this.lastColumnSignature = colSignature;
        this.lastShowColumnFilters = showFiltersNow;
      }
      this.gridApi.applyColumnState({
        state: this.sortField && this.sortDirection
          ? [{ colId: this.sortField, sort: this.sortDirection }]
          : [],
        defaultState: { sort: null },
      });
      if (!this.AllowMultiSelect && this.multiSelectActive) {
        this.multiSelectActive = false;
        if (this.selectedKeys.size > 0) {
          this.ClearSelection();
        }
      }
      this.applyAgRowSelectionIfChanged();
      this.gridApi.setGridOption('animateRows', !this.reducedMotion && !this.rowExpandable);
      this.gridApi.setGridOption('rowHeight', baseRowHeight);
      this.gridApi.setGridOption('rowData', rowData);
      this.gridApi.setGridOption('pinnedBottomRowData', pinnedBottomRowData);
      this.gridApi.setGridOption('quickFilterText', effectiveAgQuickFilter);
      this.gridApi.resetRowHeights();
      this.recordAppliedViewSignature(colSignature);
      if (viewportSnapshot) {
        this.restoreAgViewportPosition(viewportSnapshot);
      }
      this.syncAgSelectionFromController();
      this.syncDetailGutterMetrics();
    } finally {
      this.syncingAgSort = false;
      this.syncingAgSelection = false;
      this.syncingAgFilter = false;
    }
  }

  private currentSortKey(): string {
    return `${this.sortField ?? ''}:${this.sortDirection ?? ''}`;
  }

  private isInPlaceDataRefresh(colSignature: string): boolean {
    return (
      this.lastColumnSignature.length > 0 &&
      colSignature === this.lastColumnSignature &&
      this.currentSortKey() === this.lastAppliedSortKey &&
      this.quickFilterText === this.lastAppliedQuickFilter &&
      this.agColumnFilterSignature === this.lastAppliedAgFilterSig &&
      (this.schema?.Name ?? '') === this.lastAppliedSchemaName
    );
  }

  private recordAppliedViewSignature(colSignature: string): void {
    this.lastColumnSignature = colSignature;
    this.lastAppliedSortKey = this.currentSortKey();
    this.lastAppliedQuickFilter = this.quickFilterText;
    this.lastAppliedAgFilterSig = this.agColumnFilterSignature;
    this.lastAppliedSchemaName = this.schema?.Name ?? '';
  }

  private captureAgViewportPosition(): { Page: number | null; ScrollTop: number } {
    const paginationEnabled = Boolean(this.gridApi?.getGridOption('pagination'));
    const page = paginationEnabled && this.gridApi ? this.gridApi.paginationGetCurrentPage() : null;
    const bodyViewport = this.agHostEl?.querySelector<HTMLElement>('.ag-body-viewport');
    return {
      Page: page,
      ScrollTop: bodyViewport ? bodyViewport.scrollTop : 0,
    };
  }

  private restoreAgViewportPosition(snapshot: { Page: number | null; ScrollTop: number }): void {
    if (snapshot.Page !== null && snapshot.Page > 0 && this.gridApi && this.gridApi.getGridOption('pagination')) {
      const totalPages = Math.max(1, this.gridApi.paginationGetTotalPages());
      const clampedPage = Math.min(snapshot.Page, totalPages - 1);
      if (clampedPage > 0) {
        this.gridApi.paginationGoToPage(clampedPage);
      }
    }
    if (snapshot.ScrollTop > 0) {
      const applyScroll = (): void => {
        if (this.destroyed || !this.agHostEl) return;
        const bodyViewport = this.agHostEl.querySelector<HTMLElement>('.ag-body-viewport');
        if (bodyViewport) {
          bodyViewport.scrollTop = snapshot.ScrollTop;
        }
      };
      applyScroll();
      queueMicrotask(applyScroll);
    }
  }

  private buildAgShellDom(doc: Document, content: HTMLElement, density: GridDensity): void {
    const shell = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-shell',
      'data-mj-grid': 'true',
      'data-density': density,
    });

    if (this.config.showToolbar !== false) {
      shell.appendChild(this.buildToolbarDom(doc, density));
    }

    const bulkBar = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-bulk-bar',
      'data-mj-slot': 'bulk-action-bar',
      hidden: 'true',
    });
    this.agBulkBarEl = bulkBar;
    shell.appendChild(bulkBar);

    const agHost = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-ag-host',
      'aria-label': this.ariaLabel,
      'data-mj-ag-grid-host': 'true',
    });
    shell.appendChild(agHost);

    const pager = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-pager',
      role: 'navigation',
      'aria-label': 'Pagination',
      'data-mj-grid-pager': 'true',
      hidden: 'true',
    });
    shell.appendChild(pager);

    content.appendChild(shell);
    this.agShellEl = shell;
    this.agHostEl = agHost;
    this.agPagerEl = pager;
  }

  private renderPagerContents(
    doc: Document,
    pagerEl: HTMLElement,
    displayedCount: number,
    fallbackTotalCount: number,
    useManagedListen: boolean,
  ): void {
    const total = this.resolveTotalRowCount(fallbackTotalCount);
    const pageSize = this.resolveEffectivePageSize();
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = this.resolveEffectivePage(total, pageSize);

    let summaryText: string;
    if (total === 0 || displayedCount === 0) {
      summaryText = `Showing 0 of ${total.toLocaleString('en-US')}`;
    } else {
      const startRow = (page - 1) * pageSize + 1;
      const endRow = Math.min(startRow + displayedCount - 1, total);
      summaryText = `Showing ${startRow.toLocaleString('en-US')}–${endRow.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
    }

    const indicatorText = `Page ${page.toLocaleString('en-US')} of ${totalPages.toLocaleString('en-US')}`;
    const sizeChoices = Array.from(new Set([...DEFAULT_PAGE_SIZE_CHOICES, pageSize])).sort((a, b) => a - b);
    pagerEl.setAttribute('data-mj-current-page-size', String(pageSize));

    const bindEvent = (el: HTMLElement, eventName: string, fn: () => void) => {
      if (useManagedListen) {
        this.Listen(el, eventName, fn);
      } else {
        el.addEventListener(eventName, fn);
      }
    };

    // Update existing pager controls in place so keyboard focus stays on Next/Previous across page changes
    let summaryEl = pagerEl.querySelector<HTMLElement>('[data-mj-grid-pager-summary="true"]');
    let firstBtn = pagerEl.querySelector<HTMLButtonElement>('[data-mj-grid-page-first="true"]');
    let prevBtn = pagerEl.querySelector<HTMLButtonElement>('[data-mj-grid-page-prev="true"]');
    let indicatorEl = pagerEl.querySelector<HTMLElement>('[data-mj-grid-page-indicator="true"]');
    let nextBtn = pagerEl.querySelector<HTMLButtonElement>('[data-mj-grid-page-next="true"]');
    let lastBtn = pagerEl.querySelector<HTMLButtonElement>('[data-mj-grid-page-last="true"]');
    let sizeSelect = pagerEl.querySelector<HTMLSelectElement>('[data-mj-grid-page-size="true"]');

    if (!summaryEl || !firstBtn || !prevBtn || !indicatorEl || !nextBtn || !lastBtn || !sizeSelect) {
      pagerEl.textContent = '';

      summaryEl = CreateHtmlElement(
        doc,
        'span',
        {
          class: 'mj-grid-pager-summary',
          'data-mj-grid-pager-summary': 'true',
        },
        summaryText,
      );
      pagerEl.appendChild(summaryEl);

      const controls = CreateHtmlElement(doc, 'div', { class: 'mj-grid-pager-controls' });

      const createNavBtn = (label: string, text: string, attrName: string): HTMLButtonElement => {
        const btn = CreateHtmlElement(
          doc,
          'button',
          {
            type: 'button',
            class: 'mj-grid-pager-btn',
            'aria-label': label,
            [attrName]: 'true',
          },
          text,
        );
        bindEvent(btn, 'click', () => {
          if (btn.disabled) return;
          const targetPage = Number(btn.getAttribute('data-mj-target-page') ?? '1');
          const activePageSize = Number(pagerEl.getAttribute('data-mj-current-page-size') ?? String(pageSize));
          this.requestPageChange(targetPage, activePageSize);
        });
        return btn;
      };

      firstBtn = createNavBtn('First page', '«', 'data-mj-grid-page-first');
      prevBtn = createNavBtn('Previous page', '‹', 'data-mj-grid-page-prev');
      indicatorEl = CreateHtmlElement(
        doc,
        'span',
        {
          class: 'mj-grid-pager-indicator',
          'data-mj-grid-page-indicator': 'true',
        },
        indicatorText,
      );
      nextBtn = createNavBtn('Next page', '›', 'data-mj-grid-page-next');
      lastBtn = createNavBtn('Last page', '»', 'data-mj-grid-page-last');

      sizeSelect = CreateHtmlElement(doc, 'select', {
        class: 'mj-grid-pager-size',
        'aria-label': 'Rows per page',
        'data-mj-grid-page-size': 'true',
      });
      bindEvent(sizeSelect, 'change', () => {
        const parsed = Number(sizeSelect!.value);
        const currentSz = Number(pagerEl.getAttribute('data-mj-current-page-size') ?? String(pageSize));
        if (Number.isFinite(parsed) && parsed >= 1 && parsed !== currentSz) {
          this.requestPageChange(1, parsed);
        }
      });

      controls.appendChild(firstBtn);
      controls.appendChild(prevBtn);
      controls.appendChild(indicatorEl);
      controls.appendChild(nextBtn);
      controls.appendChild(lastBtn);
      controls.appendChild(sizeSelect);
      pagerEl.appendChild(controls);
    }

    summaryEl.textContent = summaryText;
    indicatorEl.textContent = indicatorText;

    const activeBefore = doc.activeElement as HTMLElement | null;

    firstBtn.setAttribute('data-mj-target-page', '1');
    firstBtn.disabled = page <= 1;
    prevBtn.setAttribute('data-mj-target-page', String(Math.max(1, page - 1)));
    prevBtn.disabled = page <= 1;
    nextBtn.setAttribute('data-mj-target-page', String(Math.min(totalPages, page + 1)));
    nextBtn.disabled = page >= totalPages;
    lastBtn.setAttribute('data-mj-target-page', String(totalPages));
    lastBtn.disabled = page >= totalPages;

    const existingValues = Array.from(sizeSelect.options).map((o) => Number(o.value));
    const choicesChanged =
      existingValues.length !== sizeChoices.length || existingValues.some((v, idx) => v !== sizeChoices[idx]);
    if (choicesChanged) {
      sizeSelect.textContent = '';
      for (const size of sizeChoices) {
        const opt = CreateHtmlElement(doc, 'option', { value: String(size) }, `${size} / page`);
        if (size === pageSize) {
          opt.selected = true;
        }
        sizeSelect.appendChild(opt);
      }
    } else {
      sizeSelect.value = String(pageSize);
    }

    // If the currently focused nav button became disabled (e.g. pressing Enter on Next reached the last page),
    // shift focus smoothly to the enabled opposite button or page-size selector instead of dropping to body.
    if (activeBefore && (activeBefore as HTMLButtonElement).disabled) {
      if ((activeBefore === nextBtn || activeBefore === lastBtn) && !prevBtn.disabled) {
        prevBtn.focus();
      } else if ((activeBefore === prevBtn || activeBefore === firstBtn) && !nextBtn.disabled) {
        nextBtn.focus();
      } else if (pagerEl.contains(activeBefore)) {
        sizeSelect.focus();
      }
    }
  }

  private updateAgPagerChrome(doc: Document, displayedCount: number, fallbackTotalCount: number): void {
    if (!this.agPagerEl) return;
    if (!this.isPagerVisible()) {
      this.agPagerEl.hidden = true;
      this.agPagerEl.textContent = '';
      return;
    }
    this.agPagerEl.hidden = false;
    this.renderPagerContents(doc, this.agPagerEl, displayedCount, fallbackTotalCount, false);
  }

  private buildToolbarDom(doc: Document, activeDensity: GridDensity): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-toolbar',
      role: 'toolbar',
      'aria-label': `${this.ariaLabel} controls`,
      'data-mj-grid-toolbar': 'true',
    });

    const left = CreateHtmlElement(doc, 'div', { class: 'mj-grid-toolbar-left' });
    if (this.gridSlots.RenderToolbarLeft) {
      const leftSlot = CreateHtmlElement(doc, 'div', { class: 'mj-grid-toolbar-slot', 'data-mj-slot': 'toolbar-left' });
      this.gridSlots.RenderToolbarLeft(leftSlot);
      left.appendChild(leftSlot);
    }

    const searchWrap = CreateHtmlElement(doc, 'div', { class: 'mj-grid-search-wrap' });
    const isPageScopedFilter = this.externalPagination;
    const searchInput = CreateHtmlElement(doc, 'input', {
      type: 'search',
      class: 'mj-grid-search-input',
      placeholder: isPageScopedFilter ? 'Filter this page…' : 'Filter rows…',
      'aria-label': isPageScopedFilter ? 'Filter rows on this page' : 'Quick filter grid rows',
      'data-mj-grid-search': 'true',
    });
    searchInput.value = this.quickFilterText;
    const clearBtn = CreateHtmlElement(
      doc,
      'button',
      {
        type: 'button',
        class: 'mj-grid-search-clear',
        'aria-label': 'Clear quick filter',
        ...(this.quickFilterText ? {} : { hidden: 'true' }),
      },
      '×',
    );
    this.Listen(searchInput, 'input', () => {
      const next = searchInput.value;
      clearBtn.hidden = next.length === 0;
      this.SetQuickFilter(next);
    });
    this.Listen(clearBtn, 'click', () => {
      searchInput.value = '';
      clearBtn.hidden = true;
      this.SetQuickFilter('');
      searchInput.focus();
    });
    searchWrap.appendChild(searchInput);
    searchWrap.appendChild(clearBtn);
    left.appendChild(searchWrap);
    this.agSearchInputEl = searchInput;
    this.agSearchClearEl = clearBtn;

    const center = CreateHtmlElement(doc, 'div', { class: 'mj-grid-toolbar-center' });
    const countPill = CreateHtmlElement(doc, 'span', {
      class: 'mj-grid-count-pill',
      'data-mj-grid-count': 'true',
    });
    center.appendChild(countPill);
    this.agToolbarCountEl = countPill;

    const right = CreateHtmlElement(doc, 'div', { class: 'mj-grid-toolbar-right' });
    this.agSelectToggleBtn = null;
    if (this.AllowMultiSelect) {
      const active = this.MultiSelectActive;
      const selectBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-grid-select-toggle${active ? ' is-active' : ''}`,
          'aria-pressed': String(active),
          'aria-label': active ? 'Exit row selection mode' : 'Enter row selection mode',
          'data-mj-grid-select-toggle': 'true',
        },
        active ? 'Done' : 'Select',
      );
      this.Listen(selectBtn, 'click', () => {
        this.SetMultiSelectActive(!this.MultiSelectActive, true);
      });
      right.appendChild(selectBtn);
      this.agSelectToggleBtn = selectBtn;
    }
    if (this.config.showDensitySelector !== false) {
      const seg = CreateHtmlElement(doc, 'div', {
        class: 'mj-grid-density-segmented',
        role: 'group',
        'aria-label': 'Row density',
        'data-mj-density-switcher': 'true',
      });
      this.agDensityButtons.clear();
      const densities: ReadonlyArray<{ Key: GridDensity; Label: string; Short: string }> = [
        { Key: 'compact', Label: 'Compact', Short: 'S' },
        { Key: 'comfortable', Label: 'Comfortable', Short: 'M' },
        { Key: 'spacious', Label: 'Spacious', Short: 'L' },
      ];
      for (const item of densities) {
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: `mj-grid-density-btn${activeDensity === item.Key ? ' active' : ''}`,
          'aria-pressed': String(activeDensity === item.Key),
          'data-density-option': item.Key,
          title: `${item.Label} (${DEFAULT_ROW_HEIGHT_BY_DENSITY[item.Key]}px rows)`,
        });
        btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-density-label-full' }, item.Label));
        btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-density-label-short', 'aria-hidden': 'true' }, item.Short));
        this.Listen(btn, 'click', () => this.SetDensity(item.Key));
        this.agDensityButtons.set(item.Key, btn);
        seg.appendChild(btn);
      }
      right.appendChild(seg);
    }

    const colMenuBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-label': 'Column order and width options',
      'data-mj-columns-menu': 'true',
    }, 'Columns');
    this.Listen(colMenuBtn, 'click', () => this.OpenColumnMenu(null, colMenuBtn));
    right.appendChild(colMenuBtn);

    if (this.gridSlots.RenderToolbarRight) {
      const rightSlot = CreateHtmlElement(doc, 'div', { class: 'mj-grid-toolbar-slot', 'data-mj-slot': 'toolbar-right' });
      this.gridSlots.RenderToolbarRight(rightSlot);
      right.appendChild(rightSlot);
    }

    toolbar.appendChild(left);
    toolbar.appendChild(center);
    toolbar.appendChild(right);
    return toolbar;
  }

  private updateAgToolbarChrome(records: readonly DisplayRecord[]): void {
    if (this.agSelectToggleBtn) {
      const allowed = this.AllowMultiSelect;
      const active = this.MultiSelectActive;
      this.agSelectToggleBtn.hidden = !allowed;
      this.agSelectToggleBtn.classList.toggle('is-active', active);
      this.agSelectToggleBtn.setAttribute('aria-pressed', String(active));
      this.agSelectToggleBtn.setAttribute('aria-label', active ? 'Exit row selection mode' : 'Enter row selection mode');
      this.agSelectToggleBtn.textContent = active ? 'Done' : 'Select';
    }
    const activeDensity = this.config.density ?? 'comfortable';
    for (const [key, btn] of this.agDensityButtons.entries()) {
      const isActive = key === activeDensity;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
    if (this.agSearchInputEl) {
      if (this.agSearchInputEl.value !== this.quickFilterText) {
        this.agSearchInputEl.value = this.quickFilterText;
      }
      const nextPlaceholder = this.externalPagination ? 'Filter this page…' : 'Filter rows…';
      if (this.agSearchInputEl.placeholder !== nextPlaceholder) {
        this.agSearchInputEl.placeholder = nextPlaceholder;
        this.agSearchInputEl.setAttribute(
          'aria-label',
          this.externalPagination ? 'Filter rows on this page' : 'Quick filter grid rows',
        );
      }
    }
    if (this.agSearchClearEl) {
      this.agSearchClearEl.hidden = this.quickFilterText.length === 0;
    }
    if (this.agToolbarCountEl) {
      const total = this.resolveTotalRowCount(records.length);
      const selCount = this.selectedKeys.size;
      const base = `${total.toLocaleString('en-US')} ${total === 1 ? 'record' : 'records'}`;
      this.agToolbarCountEl.textContent = selCount > 0 ? `${selCount} selected · ${base}` : base;
    }
    if (this.agBulkBarEl) {
      const showBulk = this.selectedKeys.size > 0 && this.config.showBulkActionBar !== false;
      this.agBulkBarEl.hidden = !showBulk;
      if (showBulk) {
        this.agBulkBarEl.textContent = '';
        const selectedKeys = this.SelectedKeys;
        const selectedRecords = records.filter((rec, i) => this.IsKeySelected(this.resolveStableKeyForRecord(rec, i)));
        if (this.gridSlots.RenderBulkActionBar) {
          this.gridSlots.RenderBulkActionBar(this.agBulkBarEl, selectedRecords, selectedKeys);
        } else {
          const doc = this.agBulkBarEl.ownerDocument;
          this.agBulkBarEl.appendChild(
            CreateHtmlElement(
              doc,
              'span',
              { class: 'mj-grid-bulk-summary' },
              `${selectedKeys.length} ${selectedKeys.length === 1 ? 'row' : 'rows'} selected`,
            ),
          );
          const clearBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-grid-bulk-clear-btn' }, 'Clear selection');
          clearBtn.addEventListener('click', () => this.ClearSelection());
          this.agBulkBarEl.appendChild(clearBtn);
        }
      }
    }
  }

  private buildAgColumnDefs(fields: readonly IDataFieldSchema[]): ColDef<GridRowEnvelope>[] {
    const pinnedLeft = new Set((this.config.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const pinnedRight = new Set((this.config.pinnedRightFields ?? []).map((f) => f.toLowerCase()));
    const colDefs: ColDef<GridRowEnvelope>[] = [];

    if (this.rowExpandable) {
      colDefs.push({
        colId: EXPANDER_COLUMN_ID,
        headerName: '',
        width: EXPANDER_COLUMN_WIDTH_PX,
        minWidth: EXPANDER_COLUMN_WIDTH_PX,
        maxWidth: EXPANDER_COLUMN_WIDTH_PX,
        pinned: 'left',
        sortable: false,
        filter: false,
        resizable: false,
        editable: false,
        suppressHeaderMenuButton: true,
        cellClass: 'mj-grid-expander-col',
        cellRenderer: MjExpanderCellRenderer,
        cellRendererParams: () => ({ GridContext: this.agRendererContext }),
      });
    }

    const allowColumnFilters = this.config.showColumnFilters === true;
    for (const f of fields) {
      const isNumeric = f.DataType === 'number';
      const isSorted = this.sortField !== null && this.sortField.toLowerCase() === f.Name.toLowerCase();
      const isColFilterable = allowColumnFilters && f.Capabilities?.Filterable !== false;
      const colDef: ColDef<GridRowEnvelope> = {
        field: f.Name,
        colId: f.Name,
        headerName: f.DisplayName,
        width: ColumnLayoutEngine.EstimateColumnWidth(f),
        sortable: f.Capabilities?.Sortable !== false,
        ...((this.externalSort || this.isPagerVisible()) && f.Capabilities?.Sortable !== false ? { comparator: () => 0 } : {}),
        filter: isColFilterable,
        ...(isColFilterable && this.externalPagination
          ? { filterParams: { filterPlaceholder: 'Filter this page…' } }
          : {}),
        resizable: true,
        ...(isSorted && this.sortDirection ? { sort: this.sortDirection } : {}),
        ...(pinnedLeft.has(f.Name.toLowerCase()) ? { pinned: 'left' as const } : {}),
        ...(pinnedRight.has(f.Name.toLowerCase()) ? { pinned: 'right' as const } : {}),
        editable: (params) =>
          Boolean(
            this.config.enableInlineEdit &&
              f.IsEditable !== false &&
              !this.IsFieldDenied(f.Name) &&
              !params.data?.__mjDetailForKey &&
              !params.data?.__mjIsFooterSummary,
          ),
        headerTooltip: ColumnLayoutEngine.BuildHeaderTooltip(f),
        headerClass: isNumeric ? 'mj-grid-header-right' : undefined,
        cellClass: isNumeric ? 'mj-grid-cell-right' : undefined,
        cellRenderer: MjTypedCellRenderer,
        cellRendererParams: () => ({ GridContext: this.agRendererContext, FieldSchema: f }),
      };

      if (this.gridSlots.CreateCellEditor) {
        const createEditor = this.gridSlots.CreateCellEditor;
        colDef.cellEditorSelector = (params) => {
          const rec = params.data;
          if (!rec || rec.__mjDetailForKey || rec.__mjIsFooterSummary) return undefined;
          const comp = createEditor(f, rec, rec.__mjRowKey ?? '');
          return comp ? { component: comp } : undefined;
        };
      }

      colDefs.push(colDef);
    }

    return colDefs;
  }

  private buildFlattenedAgRows(sortedRecords: readonly DisplayRecord[], detailRecords: Map<string, DisplayRecord>): GridRowEnvelope[] {
    const out: GridRowEnvelope[] = [];
    sortedRecords.forEach((rec, idx) => {
      const rowKey = this.resolveStableKeyForRecord(rec, idx);
      const clean = this.StripDeniedFields(rec);
      out.push({ ...clean, __mjRowKey: rowKey });
      if (this.rowExpandable && this.IsKeyExpanded(rowKey)) {
        detailRecords.set(rowKey, clean);
        out.push({ __mjDetailForKey: rowKey });
      }
    });
    return out;
  }

  private buildPinnedFooterRows(
    records: readonly DisplayRecord[],
    fields: readonly IDataFieldSchema[],
  ): GridRowEnvelope[] {
    if (!this.config.showTotalsFooter || !this.config.columnSummaries) return [];
    const summaries = GridFormattingEngine.ComputeFooterSummaries(records, this.config.columnSummaries);
    if (summaries.length === 0) return [];
    const summaryMap = new Map(summaries.map((s) => [s.Field.toLowerCase(), s]));
    const isPageOnlyTotals = this.externalPagination && this.resolveTotalRowCount(records.length) > records.length;
    const footerRow: GridRowEnvelope = { __mjIsFooterSummary: true };
    let placedPageLabel = false;
    for (const f of fields) {
      const sum = summaryMap.get(f.Name.toLowerCase());
      if (sum) {
        footerRow[f.Name] = sum.FormattedValue;
      } else if (isPageOnlyTotals && !placedPageLabel) {
        footerRow[f.Name] = 'Page total';
        placedPageLabel = true;
      }
    }
    if (isPageOnlyTotals && !placedPageLabel && fields.length > 0) {
      const firstKey = fields[0]!.Name;
      footerRow[firstKey] = `Page: ${String(footerRow[firstKey] ?? '')}`;
    }
    return [footerRow];
  }

  private applyAutoExpandIfNeeded(): void {
    if (this.hasAutoExpanded || !this.rowExpandable || this.records.length === 0) {
      return;
    }
    const configuredDepth = this.config.masterDetail?.defaultExpandedDepth;
    if (typeof configuredDepth !== 'number' || configuredDepth <= 0) {
      return;
    }
    const maxAllowedDepth = Math.min(
      Math.floor(configuredDepth),
      ClampMasterDetailMaxDepth(this.config.masterDetail?.maxDepth),
      MAX_AUTO_EXPAND_DEPTH,
    );
    if (this.depth >= maxAllowedDepth) {
      return;
    }
    this.hasAutoExpanded = true;
    const rowLimit = this.config.masterDetail?.allowMultipleExpanded === false ? 1 : MAX_AUTO_EXPANDED_ROWS;
    const autoKeys = this.records
      .slice(0, rowLimit)
      .map((rec, idx) => this.resolveStableKeyForRecord(rec, idx));
    this.expandedKeys = new Set(autoKeys);
    if (this.IsMounted) {
      this.Refresh();
    }
  }

  private resolveDefaultDetailHeight(): number {
    return this.config.masterDetail?.detailHeightPx ?? this.config.masterDetail?.detailHeight ?? DEFAULT_DETAIL_ROW_HEIGHT_PX;
  }

  /**
   * Computes the exact left pixel offset of the first real data column (skipping the expander
   * and AG Grid checkbox columns) and the horizontal center of the expander chevron column,
   * publishing `--mj-detail-gutter-width` and `--mj-detail-expander-center` onto this grid's host.
   */
  private syncDetailGutterMetrics(): void {
    const hostEl = this.agHostEl;
    if (!hostEl || !this.gridApi || this.destroyed) {
      return;
    }

    const displayedCols = this.gridApi.getAllDisplayedColumns?.() ?? [];
    let runningLeft = 0;
    let fallbackGutterWidth = DEFAULT_DETAIL_GUTTER_WIDTH_PX;
    let fallbackExpanderCenter = DEFAULT_DETAIL_EXPANDER_CENTER_PX;
    let firstDataColId: string | null = null;
    let foundFirstData = false;

    for (const col of displayedCols) {
      const colId = col.getColId();
      const width = col.getActualWidth();
      if (colId === EXPANDER_COLUMN_ID) {
        fallbackExpanderCenter = Math.round(runningLeft + width / 2);
      }
      const isSystemCol =
        colId === EXPANDER_COLUMN_ID ||
        colId.startsWith('ag-Grid-') ||
        colId.startsWith('__mj');
      if (!foundFirstData && !isSystemCol) {
        firstDataColId = colId;
        fallbackGutterWidth = Math.round(runningLeft);
        foundFirstData = true;
      }
      runningLeft += width;
    }

    let gutterWidth = fallbackGutterWidth;
    let expanderCenter = fallbackExpanderCenter;

    // Prefer exact DOM bounding rects strictly scoped to THIS grid host (never a nested child grid)
    if (typeof hostEl.getBoundingClientRect === 'function') {
      const findOwn = (selector: string): HTMLElement | null => {
        const candidates = hostEl.querySelectorAll<HTMLElement>(selector);
        for (const el of Array.from(candidates)) {
          if (el.closest('.mj-grid-ag-host') === hostEl) {
            return el;
          }
        }
        return null;
      };

      const fullWidthRef = findOwn('.ag-full-width-container') ?? findOwn('.ag-body-viewport') ?? hostEl;
      const baseLeft = fullWidthRef.getBoundingClientRect().left;

      if (firstDataColId) {
        const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(firstDataColId)
          : escapeCssAttrValue(firstDataColId);
        const firstHeader = findOwn(`.ag-header-cell[col-id="${escapedId}"]`);
        if (firstHeader) {
          const rect = firstHeader.getBoundingClientRect();
          const measuredLeft = Math.round(rect.left - baseLeft);
          if (rect.width > 0 && measuredLeft > 0) {
            gutterWidth = measuredLeft;
          }
        }
      }

      const expHeader = findOwn(`.ag-header-cell[col-id="${EXPANDER_COLUMN_ID}"]`);
      if (expHeader) {
        const rect = expHeader.getBoundingClientRect();
        const measuredCenter = Math.round((rect.left - baseLeft) + rect.width / 2);
        if (rect.width > 0 && measuredCenter > 0) {
          expanderCenter = measuredCenter;
        }
      }
    }

    hostEl.style.setProperty('--mj-detail-gutter-width', `${gutterWidth}px`);
    hostEl.style.setProperty('--mj-detail-expander-center', `${expanderCenter}px`);
  }

  private recordMeasuredDetailHeight(rowKey: string, heightPx: number): void {
    if (!rowKey || !Number.isFinite(heightPx) || heightPx <= 0) return;
    this.measuredDetailHeights.set(rowKey, heightPx);
    if (this.depth > 0) {
      this.syncNestedGridHeight();
    }
  }

  /**
   * Sizes nested Master-Detail grids (Depth > 0) snugly to their actual row + expanded-detail height
   * up to a clean scroll cap so 1-3 row child tables never leave 200px+ of empty whitespace below them.
   */
  private syncNestedGridHeight(dataRowCount?: number, baseRowHeight?: number, hasFooter?: boolean): void {
    if (!this.agShellEl || !this.agHostEl) return;
    if (this.depth <= 0) {
      this.agShellEl.style.removeProperty('height');
      this.agShellEl.style.removeProperty('min-height');
      this.agHostEl.style.removeProperty('min-height');
      return;
    }
    const density = this.config.density ?? 'comfortable';
    const rowH = baseRowHeight ?? this.config.rowHeight ?? DEFAULT_ROW_HEIGHT_BY_DENSITY[density];
    const count = Math.max(1, dataRowCount ?? this.GetFilteredRecords().length);
    const toolbarH = this.config.showToolbar !== false ? NESTED_GRID_TOOLBAR_HEIGHT_PX : 0;
    let expandedDetailH = 0;
    let hasExpanded = false;
    for (const key of this.expandedKeys) {
      hasExpanded = true;
      expandedDetailH += this.userDetailHeightPx ?? this.measuredDetailHeights.get(key) ?? this.resolveDefaultDetailHeight();
    }
    const footerH = (hasFooter ?? Boolean(this.config.showTotalsFooter)) ? rowH : 0;
    const naturalH =
      toolbarH +
      DEFAULT_HEADER_HEIGHT_PX +
      count * rowH +
      expandedDetailH +
      footerH +
      NESTED_GRID_CHROME_ALLOWANCE_PX;
    const maxH = hasExpanded ? MAX_NESTED_EXPANDED_GRID_HEIGHT_PX : MAX_NESTED_GRID_HEIGHT_PX;
    const clampedH = Math.min(maxH, Math.max(MIN_DETAIL_ROW_HEIGHT_PX, Math.ceil(naturalH)));
    this.agShellEl.style.height = `${clampedH}px`;
    this.agShellEl.style.minHeight = '0';
    this.agHostEl.style.minHeight = '0';
  }

  /**
   * Drops selected keys that no longer exist when a full local dataset is replaced (preserving
   * cross-page selections in externalPagination mode). Returns `true` when any selected key was removed
   * so callers can notify hosts via `AfterSelectionChange`.
   */
  private pruneStaleSelections(
    nextRecords: readonly DisplayRecord[],
    nextSchema: typeof this.schema,
    nextKeyField: string,
    isExternalPagination: boolean,
  ): boolean {
    if (isExternalPagination || this.selectedKeys.size === 0) return false;
    const validKeys = new Set<string>();
    const stableKeys = ResolveStableRowKeys(nextRecords, nextSchema, nextKeyField, this.GetDeniedFieldSet());
    for (let i = 0; i < stableKeys.length; i++) {
      const key = stableKeys[i];
      if (key) validKeys.add(key.toLowerCase());
    }
    let removed = false;
    for (const key of Array.from(this.selectedKeys)) {
      if (!validKeys.has(key.toLowerCase())) {
        this.selectedKeys.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  /** Retain measured heights for rows still present so refreshes avoid collapsing expanded rows back to the default height. */
  private pruneMeasuredDetailHeights(nextRecords: readonly DisplayRecord[]): void {
    if (this.measuredDetailHeights.size === 0) return;
    const activeKeys = new Set<string>();
    const stableKeys = ResolveStableRowKeys(nextRecords, this.schema, this.keyField, this.GetDeniedFieldSet());
    for (let i = 0; i < stableKeys.length; i++) {
      const key = stableKeys[i];
      if (key) activeKeys.add(key.toLowerCase());
    }
    for (const key of Array.from(this.measuredDetailHeights.keys())) {
      if (!activeKeys.has(key.toLowerCase())) {
        this.measuredDetailHeights.delete(key);
      }
    }
  }

  private buildColumnSignature(fields: readonly IDataFieldSchema[]): string {
    return [
      this.rowExpandable ? 'exp' : 'noexp',
      this.externalSort ? 'extsort' : 'localsort',
      this.externalPagination ? 'extpage' : 'localpage',
      this.isPagerVisible() ? 'paged' : 'unpaged',
      this.config.showColumnFilters === true ? 'flt' : 'noflt',
      this.config.enableInlineEdit ? 'edit' : 'ro',
      (this.config.pinnedLeftFields ?? []).join(','),
      (this.config.pinnedRightFields ?? []).join(','),
      fields.map((f) => `${f.Name}:${f.DisplayName}:${f.DataType}`).join('|'),
    ].join('::');
  }

  private computeAgRowSelectionSignature(): string {
    return `${this.config.selectionMode ?? 'multi'}:${this.AllowMultiSelect}:${this.MultiSelectActive}`;
  }

  private buildAgRowSelection(): RowSelectionOptions<GridRowEnvelope> {
    if (this.config.selectionMode === 'none') {
      return {
        mode: 'singleRow',
        checkboxes: false,
        enableClickSelection: false,
        isRowSelectable: () => false,
      };
    }
    if (this.MultiSelectActive) {
      return {
        mode: 'multiRow',
        checkboxes: (params) => !params.data?.__mjDetailForKey && !params.data?.__mjIsFooterSummary,
        headerCheckbox: true,
        enableClickSelection: true,
        enableSelectionWithoutKeys: true,
        isRowSelectable: (node) => !node.data?.__mjDetailForKey && !node.data?.__mjIsFooterSummary,
      };
    }
    return {
      mode: 'singleRow',
      checkboxes: false,
      enableClickSelection: true,
      isRowSelectable: (node) => !node.data?.__mjDetailForKey && !node.data?.__mjIsFooterSummary,
    };
  }

  private applyAgRowSelectionIfChanged(): void {
    if (!this.gridApi) return;
    const sig = this.computeAgRowSelectionSignature();
    if (sig === this.lastRowSelectionSig) return;
    this.lastRowSelectionSig = sig;
    this.gridApi.setGridOption('rowSelection', this.buildAgRowSelection());
  }

  private syncAgSelectionFromController(): void {
    if (!this.gridApi) return;
    this.syncingAgSelection = true;
    try {
      this.gridApi.forEachNode((node) => {
        const key = node.data?.__mjRowKey;
        if (!key || node.data?.__mjDetailForKey || node.data?.__mjIsFooterSummary) return;
        const want = this.IsKeySelected(key);
        if (Boolean(node.isSelected()) !== want) {
          node.setSelected(want);
        }
      });
    } finally {
      this.syncingAgSelection = false;
    }
  }

  private handleAgSelectionChanged(ev: SelectionChangedEvent<GridRowEnvelope>): void {
    if (this.syncingAgSelection || this.destroyed) return;
    const rows = ev.api.getSelectedRows().filter((r) => Boolean(r.__mjRowKey) && !r.__mjDetailForKey);
    const pageSelectedKeys = rows.map((r) => r.__mjRowKey!);
    let nextKeys = pageSelectedKeys;
    if (this.isPagerVisible() && this.MultiSelectActive) {
      // Preserve selections from other pages when selecting/deselecting rows on the active page
      const currentPageKeys = new Set<string>();
      ev.api.forEachNode((node) => {
        if (node.data?.__mjRowKey && !node.data.__mjDetailForKey && !node.data.__mjIsFooterSummary) {
          currentPageKeys.add(node.data.__mjRowKey);
        }
      });
      const preservedOtherPageKeys = this.SelectedKeys.filter((k) => !currentPageKeys.has(k));
      nextKeys = [...preservedOtherPageKeys, ...pageSelectedKeys];
    }
    if (pageSelectedKeys.length === 1 && nextKeys.length === 1) {
      const firstKey = pageSelectedKeys[0]!;
      const before = new BeforeRowSelectEventArgs(this, firstKey, rows[0]!);
      if (!this.EmitBefore('BeforeRowSelect', before)) {
        this.syncAgSelectionFromController();
        return;
      }
    }
    if (this.SelectItems(nextKeys)) {
      if (nextKeys.length > 0) {
        this.EmitAfter('AfterRowSelect', new AfterRowSelectEventArgs(this, nextKeys[nextKeys.length - 1]!, this.SelectedKeys));
      }
      this.updateAgToolbarChrome(this.GetFilteredRecords());
    } else {
      this.syncAgSelectionFromController();
    }
  }

  private handleAgSortChanged(ev: SortChangedEvent<GridRowEnvelope>): void {
    if (this.syncingAgSort || this.destroyed) return;
    const colState = ev.api.getColumnState();
    const sortedCol = colState.find((c) => c.sort === 'asc' || c.sort === 'desc');
    const nextField = sortedCol?.colId ?? null;
    const nextDir: SortDirection = sortedCol?.sort === 'asc' || sortedCol?.sort === 'desc' ? sortedCol.sort : null;
    if (nextField === this.sortField && nextDir === this.sortDirection) return;

    const before = new BeforeSortChangeEventArgs(this, nextField ?? '', nextDir);
    if (!this.EmitBefore('BeforeSortChange', before)) {
      this.syncingAgSort = true;
      try {
        ev.api.applyColumnState({
          state: this.sortField && this.sortDirection
            ? [{ colId: this.sortField, sort: this.sortDirection }]
            : [],
          defaultState: { sort: null },
        });
      } finally {
        this.syncingAgSort = false;
      }
      return;
    }
    this.sortField = nextField;
    this.sortDirection = nextDir;
    this.EmitAfter('AfterSortChange', new AfterSortChangeEventArgs(this, nextField ?? '', nextDir));
    if (!this.externalSort && this.isPagerVisible() && this.IsMounted) {
      if (this.controlledPage === undefined) {
        this.internalPage = 1;
      }
      this.Refresh();
    }
  }

  private handleAgFilterChanged(ev: FilterChangedEvent<GridRowEnvelope>): void {
    if (this.syncingAgFilter || this.destroyed) return;
    const rawModel = ev.api.getFilterModel() as Record<string, unknown> | null;
    const hasEntries = Boolean(rawModel && Object.keys(rawModel).length > 0);
    const nextModel = hasEntries ? rawModel : null;
    const nextSig = nextModel ? JSON.stringify(nextModel) : '';
    if (nextSig === this.agColumnFilterSignature) return;
    this.agColumnFilterModel = nextModel;
    this.agColumnFilterSignature = nextSig;
    if (this.isPagerVisible() && !this.externalPagination && this.IsMounted) {
      if (this.controlledPage === undefined) {
        this.internalPage = 1;
      } else if (this.controlledPage > 1) {
        this.requestPageChange(1, this.resolveEffectivePageSize());
      }
      this.Refresh();
    }
  }

  private handleAgCellValueChanged(ev: CellValueChangedEvent<GridRowEnvelope>): void {
    if (this.destroyed || !ev.data?.__mjRowKey || !ev.colDef.field) return;
    const rowKey = ev.data.__mjRowKey;
    const field = ev.colDef.field;
    const applied = this.EditCell(rowKey, field, ev.newValue as DisplayFieldValue);
    if (!applied && ev.node) {
      ev.node.setDataValue(field, ev.oldValue);
    }
  }

  private handleAgRowDoubleClicked(ev: RowDoubleClickedEvent<GridRowEnvelope>): void {
    if (this.destroyed || !ev.data?.__mjRowKey || ev.data.__mjDetailForKey || ev.data.__mjIsFooterSummary) return;
    const rowKey = ev.data.__mjRowKey;
    const rec = this.FindRecordByKey(rowKey);
    const before = new BeforeItemActivateEventArgs(this, rowKey, rec);
    if (!this.EmitBefore('BeforeItemActivate', before)) return;
    this.EmitAfter('AfterItemActivate', new AfterItemActivateEventArgs(this, rowKey, rec));
  }

  private handleAgCellContextMenu(ev: CellContextMenuEvent<GridRowEnvelope>): void {
    if (!this.gridSlots.RenderContextMenu || !ev.data?.__mjRowKey || ev.data.__mjDetailForKey) return;
    const mouseEv = ev.event as MouseEvent | null;
    if (!mouseEv) return;
    mouseEv.preventDefault();
    this.closeContextMenu();

    const doc = this.rootElement?.ownerDocument;
    if (!doc || !this.rootElement) return;
    const menu = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-context-menu',
      role: 'menu',
      'data-mj-slot': 'context-menu',
    });
    const hostRect = this.rootElement.getBoundingClientRect();
    menu.style.left = `${Math.max(0, mouseEv.clientX - hostRect.left)}px`;
    menu.style.top = `${Math.max(0, mouseEv.clientY - hostRect.top)}px`;

    const close = (): void => this.closeContextMenu();
    this.gridSlots.RenderContextMenu(menu, this.StripDeniedFields(ev.data), ev.data.__mjRowKey, close);
    this.rootElement.appendChild(menu);
    this.activeContextMenuEl = menu;

    this.contextMenuDismissHandler = (dismissEv: Event) => {
      if (dismissEv.type === 'keydown' && (dismissEv as KeyboardEvent).key !== 'Escape') return;
      if (dismissEv.type === 'mousedown' && menu.contains(dismissEv.target as Node | null)) return;
      this.closeContextMenu();
    };
    doc.addEventListener('mousedown', this.contextMenuDismissHandler);
    doc.addEventListener('keydown', this.contextMenuDismissHandler);
  }

  private closeContextMenu(): void {
    if (this.activeContextMenuEl) {
      const doc = this.activeContextMenuEl.ownerDocument;
      if (this.contextMenuDismissHandler) {
        doc.removeEventListener('mousedown', this.contextMenuDismissHandler);
        doc.removeEventListener('keydown', this.contextMenuDismissHandler);
        this.contextMenuDismissHandler = null;
      }
      this.activeContextMenuEl.remove();
      this.activeContextMenuEl = null;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Semantic Table Path (jsdom / forced-semantic WCAG 2.1 AA deterministic DOM)
  // ─────────────────────────────────────────────────────────────────────────

  private renderSemanticGrid(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const fields = this.resolveOrderedFields();
    const colSignature = this.buildColumnSignature(fields);
    const shouldRestoreScroll = this.isInPlaceDataRefresh(colSignature);
    const prevScrollTop = shouldRestoreScroll ? this.pendingSemanticScrollTop : 0;
    this.pendingSemanticScrollTop = 0;
    this.recordAppliedViewSignature(colSignature);
    const filtered = this.applyQuickFilter(records, fields);
    const sorted = this.buildSortedRecords(filtered);
    const visibleRows = this.resolveVisiblePageRecords(sorted);
    const rules = this.config.conditionalFormatRules ?? [];
    const bounds = rules.length > 0 ? GridFormattingEngine.ComputeFieldBounds(visibleRows, rules) : undefined;
    if (!this.AllowMultiSelect && this.multiSelectActive) {
      this.multiSelectActive = false;
    }
    const showSelectCol = this.MultiSelectActive;
    const colCount = fields.length + (this.rowExpandable ? 1 : 0) + (showSelectCol ? 1 : 0);
    const density = this.config.density ?? 'comfortable';

    const shell = CreateHtmlElement(doc, 'div', {
      class: 'mj-grid-shell mj-grid-semantic-shell',
      'data-density': density,
      'data-master-detail': String(this.rowExpandable),
    });

    if (this.config.showToolbar !== false) {
      shell.appendChild(this.buildToolbarDom(doc, density));
      this.updateAgToolbarChrome(sorted);
    }

    const totalRows = this.resolveTotalRowCount(sorted.length);
    const scrollWrap = CreateHtmlElement(doc, 'div', { class: 'mj-grid-table-scroll' });
    const table = CreateHtmlElement(doc, 'table', {
      class: 'mj-grid-semantic-table',
      role: 'grid',
      'aria-label': this.ariaLabel,
      'aria-rowcount': String(totalRows + 1),
      'aria-colcount': String(colCount),
      'data-density': density,
      'data-mj-grid': 'true',
    });

    table.appendChild(this.renderHeaderRow(doc, fields, visibleRows, showSelectCol));
    const rowElements: HTMLTableRowElement[] = [];
    const tbody = doc.createElement('tbody');

    visibleRows.forEach((rec, rowIdx) => {
      const rowKey = this.resolveStableKeyForRecord(rec, rowIdx);
      const tr = this.renderDataRow(doc, rec, rowKey, rowIdx, fields, rules, bounds, rowElements, showSelectCol);
      rowElements.push(tr);
      tbody.appendChild(tr);

      if (this.rowExpandable && this.IsKeyExpanded(rowKey)) {
        tbody.appendChild(this.renderDetailExpansionRow(doc, rec, rowKey, colCount, fields));
      }
    });

    SetRovingTabIndex(rowElements, Math.max(0, rowElements.findIndex((el) => el.getAttribute('aria-selected') === 'true')));
    table.appendChild(tbody);

    if (this.config.showTotalsFooter && this.config.columnSummaries) {
      table.appendChild(this.renderFooterRow(doc, this.externalPagination ? visibleRows : sorted, fields));
    }

    scrollWrap.appendChild(table);
    shell.appendChild(scrollWrap);
    let renderedPagerEl: HTMLElement | null = null;
    if (this.isPagerVisible()) {
      const pagerEl = CreateHtmlElement(doc, 'div', {
        class: 'mj-grid-pager',
        role: 'navigation',
        'aria-label': 'Pagination',
        'data-mj-grid-pager': 'true',
      });
      this.renderPagerContents(doc, pagerEl, visibleRows.length, sorted.length, true);
      shell.appendChild(pagerEl);
      renderedPagerEl = pagerEl;
    }
    content.appendChild(shell);
    if (prevScrollTop > 0) {
      scrollWrap.scrollTop = prevScrollTop;
    }
    if (this.pendingPagerFocusAttr && renderedPagerEl) {
      const attr = this.pendingPagerFocusAttr;
      this.pendingPagerFocusAttr = null;
      const target = renderedPagerEl.querySelector<HTMLButtonElement | HTMLSelectElement>(`[${attr}="true"]`);
      if (target && !target.disabled) {
        target.focus();
      } else {
        const fallbackAttr =
          attr === 'data-mj-grid-page-next' || attr === 'data-mj-grid-page-last'
            ? 'data-mj-grid-page-prev'
            : attr === 'data-mj-grid-page-prev' || attr === 'data-mj-grid-page-first'
              ? 'data-mj-grid-page-next'
              : 'data-mj-grid-page-size';
        const fallback =
          renderedPagerEl.querySelector<HTMLButtonElement | HTMLSelectElement>(`[${fallbackAttr}="true"]`) ??
          renderedPagerEl.querySelector<HTMLSelectElement>('[data-mj-grid-page-size="true"]');
        if (fallback && !fallback.disabled) {
          fallback.focus();
        }
      }
    } else {
      this.pendingPagerFocusAttr = null;
    }
  }

  private renderHeaderRow(
    doc: Document,
    fields: readonly IDataFieldSchema[],
    sortedRecords: readonly DisplayRecord[] = [],
    showSelectCol: boolean = false,
  ): HTMLTableSectionElement {
    const thead = doc.createElement('thead');
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
    if (showSelectCol) {
      const selTh = CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col', class: 'mj-grid-select-col' });
      const allKeys = sortedRecords.map((r, i) => this.resolveStableKeyForRecord(r, i));
      const allSelected = allKeys.length > 0 && allKeys.every((k) => this.IsKeySelected(k));
      const selectAll = CreateHtmlElement(doc, 'input', {
        type: 'checkbox',
        'aria-label': `Select all ${allKeys.length} rows`,
        'data-mj-select-all': 'true',
      });
      selectAll.checked = allSelected;
      this.Listen(selectAll, 'change', () => {
        if (selectAll.checked) {
          this.SelectItems(allKeys);
          this.Announce(`Selected all ${allKeys.length} rows.`);
        } else {
          this.ClearSelection();
        }
      });
      selTh.appendChild(selectAll);
      tr.appendChild(selTh);
    }
    if (this.rowExpandable) {
      tr.appendChild(CreateHtmlElement(doc, 'th', { role: 'columnheader', scope: 'col', 'aria-label': 'Expand row' }));
    }
    const headerEls: HTMLElement[] = [];
    for (const field of fields) {
      const isSorted = this.sortField !== null && this.sortField.toLowerCase() === field.Name.toLowerCase();
      const ariaSort = isSorted ? (this.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none';
      const sortable = field.Capabilities?.Sortable !== false;
      const th = CreateHtmlElement(
        doc,
        'th',
        {
          role: 'columnheader',
          scope: 'col',
          'aria-sort': ariaSort,
          'data-field': field.Name,
          ...(sortable ? { 'data-mj-sort-header': field.Name, 'data-mj-roving-group': 'grid-headers' } : {}),
          title: ColumnLayoutEngine.BuildHeaderTooltip(field),
        },
      );
      th.appendChild(CreateHtmlElement(doc, 'span', undefined, field.DisplayName));
      const colBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: 'mj-a11y-grab-btn',
        tabindex: '-1',
        'aria-label': `Column options for ${field.DisplayName}`,
        'data-mj-col-menu': field.Name,
      }, '⋮');
      this.Listen(colBtn, 'click', (e) => {
        e.stopPropagation();
        this.OpenColumnMenu(field.Name, colBtn);
      });
      this.Listen(colBtn, 'keydown', (e) => {
        const ke = e as KeyboardEvent;
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          ke.stopPropagation();
          this.OpenColumnMenu(field.Name, colBtn);
        }
      });
      th.appendChild(colBtn);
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
          if (ke.key === 'm' || ke.key === 'M' || (ke.shiftKey && ke.key === 'F10')) {
            ke.preventDefault();
            this.OpenColumnMenu(field.Name, th);
          } else if (ke.key === 'Enter' || ke.key === ' ') {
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
    showSelectCol: boolean = false,
  ): HTMLTableRowElement {
    const isSelected = this.IsKeySelected(rowKey);
    const isExpanded = this.IsKeyExpanded(rowKey);
    const tr = CreateHtmlElement(doc, 'tr', {
      role: 'row',
      'aria-rowindex': String(rowIdx + 2),
      'aria-selected': String(isSelected),
      ...(this.rowExpandable ? { 'aria-expanded': String(isExpanded) } : {}),
      'data-row-key': rowKey,
      'data-mj-row-key': rowKey,
      'data-selected': String(isSelected),
    });
    this.RegisterItemElement(rowKey, tr);

    if (showSelectCol) {
      const selTd = CreateHtmlElement(doc, 'td', { role: 'gridcell', class: 'mj-grid-select-col' });
      const cb = CreateHtmlElement(doc, 'input', {
        type: 'checkbox',
        tabindex: '-1',
        'aria-label': `Select row ${rowKey}`,
        'data-mj-row-checkbox': rowKey,
      });
      cb.checked = isSelected;
      this.Listen(cb, 'click', (e) => e.stopPropagation());
      this.Listen(cb, 'change', () => {
        const next = cb.checked
          ? Array.from(new Set([...this.SelectedKeys, rowKey]))
          : this.SelectedKeys.filter((k) => !IdsEqual(k, rowKey));
        this.SelectItems(next);
      });
      selTd.appendChild(cb);
      tr.appendChild(selTd);
    }

    if (this.rowExpandable) {
      const td = CreateHtmlElement(doc, 'td', { role: 'gridcell', class: 'mj-grid-expander-col' });
      const btn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-grid-expand-btn${isExpanded ? ' is-expanded' : ''}`,
          'aria-expanded': String(isExpanded),
          'aria-controls': buildDetailRegionId(this.detailIdPrefix, rowKey),
          'aria-label': `${isExpanded ? 'Collapse' : 'Expand'} details for row ${rowKey}`,
          'data-mj-expand-btn': rowKey,
        },
        isExpanded ? '▼' : '▶',
      );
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
      const displayVal = FieldFormatterEngine.FormatDisplayValue(val, field);
      if (this.gridSlots.RenderCell) {
        this.gridSlots.RenderCell(td, val, field, this.StripDeniedFields(rec));
      } else {
        renderFormattedCellContent(doc, td, val, field, rules, bounds);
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
      class: 'mj-grid-inline-input',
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
        const parsed: DisplayFieldValue =
          field.DataType === 'number' ? (input.value.trim() === '' ? null : Number(input.value)) : input.value;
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
    fields: readonly IDataFieldSchema[],
  ): HTMLTableRowElement {
    const detailTr = CreateHtmlElement(doc, 'tr', {
      role: 'row',
      class: 'mj-grid-detail-row',
      'data-mj-detail-for': rowKey,
      'data-mj-detail-row': rowKey,
    });
    const detailTd = CreateHtmlElement(doc, 'td', {
      role: 'gridcell',
      colspan: String(colSpan),
      class: `mj-grid-detail-panel${this.userDetailHeightPx !== null ? ' is-user-sized' : ''}`,
      'data-mj-depth': String(Math.min(this.depth + 1, 3)),
      'data-mj-slot': 'detail-row',
      id: buildDetailRegionId(this.detailIdPrefix, rowKey),
      'aria-label': `Details for row ${rowKey}`,
    });
    if (this.userDetailHeightPx !== null) {
      detailTd.style.setProperty('--mj-detail-user-height', `${this.userDetailHeightPx}px`);
      detailTd.style.height = `${this.userDetailHeightPx}px`;
    }
    const contentWrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-content',
      'data-mj-detail-content': 'true',
    });
    const scrollBody = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-scroll-body',
      'data-mj-detail-scroll-body': 'true',
    });
    if (this.userDetailHeightPx !== null) {
      scrollBody.style.maxHeight = `${Math.max(MIN_DETAIL_ROW_HEIGHT_PX, this.userDetailHeightPx - DETAIL_HEIGHT_BUFFER_PX)}px`;
    }
    const inner = CreateHtmlElement(doc, 'div', { class: 'mj-grid-detail-inner' });
    const clean = this.StripDeniedFields(rec);
    if (this.gridSlots.RenderDetailRow) {
      const cleanup = this.gridSlots.RenderDetailRow(inner, clean, rowKey);
      if (typeof cleanup === 'function') {
        this.fallbackDetailCleanups.push(cleanup);
      }
    } else {
      renderDefaultDetailCard(doc, inner, clean, rowKey, fields);
    }
    scrollBody.appendChild(inner);
    contentWrap.appendChild(scrollBody);

    const handle = CreateHtmlElement(doc, 'div', {
      class: 'mj-detail-resize-handle',
      role: 'separator',
      tabindex: '0',
      'aria-orientation': 'horizontal',
      'aria-label': 'Resize expanded row detail height',
      'aria-valuemin': String(MIN_USER_DETAIL_HEIGHT_PX),
      'aria-valuemax': String(MAX_USER_DETAIL_HEIGHT_PX),
      'aria-valuenow': String(this.userDetailHeightPx ?? DEFAULT_DETAIL_ROW_HEIGHT_PX),
      title: 'Drag to resize · Double-click to reset',
      'data-mj-detail-resize-handle': 'true',
    });
    handle.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-detail-resize-grip', 'aria-hidden': 'true' }));
    this.Listen(handle, 'dblclick', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.SetDetailRowHeight(null, true);
    });
    this.Listen(handle, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key !== 'ArrowDown' && ke.key !== 'ArrowUp' && ke.key !== 'Home') return;
      ke.preventDefault();
      ke.stopPropagation();
      if (ke.key === 'Home') {
        this.SetDetailRowHeight(null, true);
        return;
      }
      const base = this.userDetailHeightPx ?? DEFAULT_DETAIL_ROW_HEIGHT_PX;
      const delta = ke.key === 'ArrowDown' ? DETAIL_RESIZE_KEY_STEP_PX : -DETAIL_RESIZE_KEY_STEP_PX;
      const next = clampUserDetailHeight(base + delta);
      if (next !== null) {
        this.SetDetailRowHeight(next, true);
      }
    });
    this.Listen(handle, 'mousedown', (ev) => {
      const me = ev as MouseEvent;
      if (me.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const win = doc.defaultView ?? window;
      const startY = me.clientY;
      const startH = this.userDetailHeightPx ?? DEFAULT_DETAIL_ROW_HEIGHT_PX;
      let latestH = clampUserDetailHeight(startH) ?? MIN_USER_DETAIL_HEIGHT_PX;
      const onMove = (moveEv: Event): void => {
        const y = (moveEv as MouseEvent).clientY;
        const clamped = clampUserDetailHeight(startH + (y - startY));
        if (clamped !== null) {
          latestH = clamped;
          this.applyDetailRowHeight(clamped, false);
        }
      };
      const onUp = (): void => {
        win.removeEventListener('mousemove', onMove);
        win.removeEventListener('mouseup', onUp);
        this.SetDetailRowHeight(latestH, true);
      };
      win.addEventListener('mousemove', onMove);
      win.addEventListener('mouseup', onUp);
    });
    contentWrap.appendChild(handle);
    detailTd.appendChild(contentWrap);
    detailTr.appendChild(detailTd);
    return detailTr;
  }

  private renderFooterRow(
    doc: Document,
    records: readonly DisplayRecord[],
    fields: readonly IDataFieldSchema[],
  ): HTMLTableSectionElement {
    const isPageOnlyTotals = this.externalPagination && this.resolveTotalRowCount(records.length) > records.length;
    const tfoot = CreateHtmlElement(doc, 'tfoot', {
      'data-mj-grid-footer': 'true',
      ...(isPageOnlyTotals
        ? { 'data-mj-footer-scope': 'page', 'aria-label': 'Page totals (current page only)' }
        : { 'data-mj-footer-scope': 'all' }),
    });
    const tr = CreateHtmlElement(doc, 'tr', { role: 'row' });
    const summaries = GridFormattingEngine.ComputeFooterSummaries(records, this.config.columnSummaries ?? {});
    const summaryMap = new Map(summaries.map((s) => [s.Field.toLowerCase(), s]));
    if (this.MultiSelectActive) tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }));
    if (this.rowExpandable) tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell' }));
    let placedPageLabel = false;
    const hasUnsummarizedField = fields.some((f) => !summaryMap.has(f.Name.toLowerCase()));
    for (let idx = 0; idx < fields.length; idx++) {
      const f = fields[idx]!;
      const sum = summaryMap.get(f.Name.toLowerCase());
      let text = sum?.FormattedValue ?? '';
      if (isPageOnlyTotals && !placedPageLabel) {
        if (!sum) {
          text = 'Page total';
          placedPageLabel = true;
        } else if (!hasUnsummarizedField && idx === 0) {
          text = `Page: ${text}`;
          placedPageLabel = true;
        }
      }
      tr.appendChild(CreateHtmlElement(doc, 'td', { role: 'gridcell', 'data-field': f.Name }, text));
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

  private applyAgColumnFilters(
    records: readonly DisplayRecord[],
    fieldsByName: ReadonlyMap<string, IDataFieldSchema>,
  ): DisplayRecord[] {
    if (!this.agColumnFilterModel) return [...records];
    const model = this.agColumnFilterModel;
    return records.filter((rec) =>
      MatchesAgColumnFilterModel(rec, model, fieldsByName, (name) => this.IsFieldDenied(name)),
    );
  }

  private applyQuickFilter(records: readonly DisplayRecord[], fields: readonly IDataFieldSchema[]): DisplayRecord[] {
    const query = this.quickFilterText.trim().toLowerCase();
    if (!query) return [...records];
    return records.filter((rec) =>
      fields.some((f) => {
        const val = this.GetAllowedFieldValue(rec, f.Name);
        return val !== null && val !== undefined && String(val).toLowerCase().includes(query);
      }),
    );
  }

  private resolveOrderedFields(): IDataFieldSchema[] {
    const visible = ColumnLayoutEngine.ResolveDefaultVisibleFields(this.GetVisibleFields());
    const list = visible.length > 0 ? visible : this.GetVisibleFields();
    const sorted = ColumnLayoutEngine.SortFieldsByImportance(list);
    if (!this.customColumnOrder || this.customColumnOrder.length === 0) {
      return sorted;
    }
    const orderIndex = new Map<string, number>();
    this.customColumnOrder.forEach((name, idx) => orderIndex.set(name.toLowerCase(), idx));
    return [...sorted].sort((a, b) => {
      const ai = orderIndex.get(a.Name.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
      const bi = orderIndex.get(b.Name.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
      return ai - bi;
    });
  }

  /**
   * Returns visible columns in their active display order and rows reflecting the grid's active
   * sort, quick filter, AG Grid column filters, and predicate filter across all in-memory records
   * (never truncated to the active page and never including expanded detail or footer rows).
   */
  public override GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  public override GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    const visibleFields = this.GetVisibleFields();
    const orderedFields = this.resolveOrderedFields();
    let exportFields = orderedFields;

    // When AG Grid is mounted in a browser, mirror its displayed column visibility and order.
    if (this.gridApi && typeof this.gridApi.getAllDisplayedColumns === 'function') {
      const byName = new Map<string, IDataFieldSchema>();
      for (const f of visibleFields) {
        byName.set(f.Name.toLowerCase(), f);
      }
      const agFields: IDataFieldSchema[] = [];
      for (const col of this.gridApi.getAllDisplayedColumns()) {
        const colId = typeof col.getColId === 'function' ? col.getColId() : '';
        if (!colId || colId.startsWith('__mj_') || colId.startsWith('ag-Grid-')) continue;
        const matched = byName.get(colId.toLowerCase());
        if (matched) agFields.push(matched);
      }
      if (agFields.length > 0) {
        exportFields = agFields;
      }
    }

    const fieldsByName = new Map<string, IDataFieldSchema>();
    for (const f of visibleFields) {
      fieldsByName.set(f.Name.toLowerCase(), f);
    }

    const activeFilterModel = this.resolveActiveAgFilterModel();
    const predicateFiltered = this.FilterRecords(records);
    const quickFiltered = this.applyQuickFilter(predicateFiltered, exportFields);
    const colFiltered = activeFilterModel
      ? quickFiltered.filter((rec) =>
          MatchesAgColumnFilterModel(rec, activeFilterModel, fieldsByName, (name) => this.IsFieldDenied(name)),
        )
      : quickFiltered;
    const sorted = this.buildSortedRecords(colFiltered);
    const exportRows = sorted.map((r) => this.StripDeniedFields(r));

    return {
      Columns: SchemaFieldsToExportColumns(exportFields),
      Rows: exportRows,
    };
  }

  private resolveActiveAgFilterModel(): Record<string, unknown> | null {
    if (this.agColumnFilterModel && Object.keys(this.agColumnFilterModel).length > 0) {
      return this.agColumnFilterModel;
    }
    if (this.gridApi && typeof this.gridApi.getFilterModel === 'function') {
      const live = this.gridApi.getFilterModel() as Record<string, unknown> | null;
      if (live && Object.keys(live).length > 0) {
        return live;
      }
    }
    return null;
  }

  private buildSortedRecords(records: readonly DisplayRecord[]): DisplayRecord[] {
    if (this.externalSort || !this.sortField || !this.sortDirection) return [...records];
    const field = this.sortField;
    const mult = this.sortDirection === 'asc' ? 1 : -1;
    return [...records].sort((a, b) => {
      const av = a[field];
      const bv = b[field];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mult;
      if (av instanceof Date && bv instanceof Date) return (av.getTime() - bv.getTime()) * mult;
      return String(av).localeCompare(String(bv)) * mult;
    });
  }
}
