/**
 * Pure L1R `DataGrid` widget powered by `@memberjunction/display-core`
 * (`ColumnLayoutEngine`, `FieldFormatterEngine`, `GridFormattingEngine`).
 *
 * Includes pure master-detail row-expansion slot (`RowExpandable`, `RenderDetailRow`,
 * `OnBeforeRowExpand`, `OnAfterRowExpand`), inline edit, quick-add row, sticky totals footer,
 * conditional formatting, sorting, pinning, keyboard navigation, and zero AG Grid Enterprise.
 */

import {
  forwardRef,
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ColumnLayoutEngine,
  FieldFormatterEngine,
  GridFormattingEngine,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridCellFormatEvaluation,
  type GridViewConfigSpec,
  type IDataFieldSchema,
  type SortState,
} from '@memberjunction/display-core';
import {
  AfterCellEditEventArgs,
  AfterExportEventArgs,
  AfterRowActivateEventArgs,
  AfterRowExpandEventArgs,
  AfterRowSelectEventArgs,
  AfterSelectionChangeEventArgs,
  BeforeCellEditEventArgs,
  BeforeExportEventArgs,
  BeforeQuickAddEventArgs,
  BeforeRowActivateEventArgs,
  BeforeRowExpandEventArgs,
  BeforeRowSelectEventArgs,
  BeforeSelectionChangeEventArgs,
  BeforeSortChangeEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import { DEFAULT_GRID_CONFIG } from '../core/descriptor-registry.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  ClampNumber,
  ReadFieldValue,
  ResolveDatasetSchema,
  ResolveRecordKey,
  SortRecords,
} from '../core/record-utils.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

const GRID_SOURCE = 'DataGrid';
const DEFAULT_OVERSCAN_ROWS = 8; // Virtualization buffer above and below viewport
const DEFAULT_VIEWPORT_HEIGHT_PX = 480; // Default scroll viewport height when unmeasured

/** Context passed to custom `RenderDetailRow` master-detail slots. */
export interface GridDetailRowContext {
  RowKey: string;
  Record: DisplayRecord;
  RowIndex: number;
  Collapse: () => void;
}

/** Context passed to custom `RenderCell` slots. */
export interface GridCellRenderContext {
  RowKey: string;
  Record: DisplayRecord;
  Field: IDataFieldSchema;
  Value: DisplayFieldValue;
  FormattedValue: string;
  FormatEvaluation: GridCellFormatEvaluation;
}

/** Props for the pure L1R `DataGrid` widget. */
export interface DataGridProps extends CommonDisplayWidgetProps {
  Config?: GridViewConfigSpec;
  RowExpandable?: boolean | ((record: DisplayRecord, rowKey: string) => boolean);
  RenderDetailRow?: (context: GridDetailRowContext) => ReactNode;
  RenderCell?: (context: GridCellRenderContext) => ReactNode;
  RenderToolbarActions?: () => ReactNode;
  Sort?: readonly SortState[];
  OnBeforeRowSelect?: (args: BeforeRowSelectEventArgs) => void;
  OnAfterRowSelect?: (args: AfterRowSelectEventArgs) => void;
  OnBeforeRowActivate?: (args: BeforeRowActivateEventArgs) => void;
  OnAfterRowActivate?: (args: AfterRowActivateEventArgs) => void;
  OnBeforeRowExpand?: (args: BeforeRowExpandEventArgs) => void;
  OnAfterRowExpand?: (args: AfterRowExpandEventArgs) => void;
  OnBeforeCellEdit?: (args: BeforeCellEditEventArgs) => void;
  OnAfterCellEdit?: (args: AfterCellEditEventArgs) => void;
  OnBeforeSortChange?: (args: BeforeSortChangeEventArgs) => void;
  OnBeforeQuickAdd?: (args: BeforeQuickAddEventArgs) => void;
}

/** Pure L1R `DataGrid` component with master-detail slot and synchronous cancelable events. */
export const DataGrid = forwardRef<DisplayWidgetHandle, DataGridProps>(function DataGrid(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
    SelectedKeys,
    RowExpandable,
    RenderDetailRow,
    RenderCell,
    RenderToolbarActions,
    RenderEmpty,
    EmptyLabel = 'No records to display.',
    AriaLabel = 'Data grid',
    ClassName,
    Style,
    Id,
    TestId,
    ReadOnly = false,
    Sort,
    OnBeforeRowSelect,
    OnAfterRowSelect,
    OnBeforeRowActivate,
    OnAfterRowActivate,
    OnBeforeRowExpand,
    OnAfterRowExpand,
    OnBeforeCellEdit,
    OnAfterCellEdit,
    OnBeforeSortChange,
    OnBeforeQuickAdd,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<GridViewConfigSpec>(
    () => ({ ...DEFAULT_GRID_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);

  const [internalSort, setInternalSort] = useState<SortState[]>(() => (Sort ? [...Sort] : []));
  const [density, setDensity] = useState<'compact' | 'comfortable' | 'spacious'>(
    mergedConfig.density ?? 'comfortable',
  );
  const [internalSelected, setInternalSelected] = useState<Set<string>>(() => new Set(SelectedKeys ?? []));
  const [mdState, setMdState] = useState(() =>
    GridFormattingEngine.CreateMasterDetailState(mergedConfig.masterDetail),
  );
  const [pageIndex, setPageIndex] = useState(0);
  const [editingCell, setEditingCell] = useState<{ RowKey: string; Field: string; Draft: string } | null>(null);
  const [quickAddDraft, setQuickAddDraft] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeightPx, setViewportHeightPx] = useState(DEFAULT_VIEWPORT_HEIGHT_PX);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);

  const activeSelected = SelectedKeys ? new Set(SelectedKeys) : internalSelected;
  const activeSort = Sort ?? internalSort;
  const canExpandRows = Boolean(
    RenderDetailRow && (RowExpandable === true || typeof RowExpandable === 'function' || mergedConfig.masterDetail?.enabled),
  );

  const columns = useMemo(() => {
    const visible = resolvedSchema.Fields.filter((f) => ColumnLayoutEngine.ShouldShowField(f));
    const ordered = ColumnLayoutEngine.SortFieldsByImportance(
      visible.length > 0 ? visible : ColumnLayoutEngine.GetDefaultFieldsFallback(resolvedSchema),
    );
    const leftSet = new Set((mergedConfig.pinnedLeftFields ?? []).map((f) => f.toLowerCase()));
    const rightSet = new Set((mergedConfig.pinnedRightFields ?? []).map((f) => f.toLowerCase()));
    const left = ordered.filter((f) => leftSet.has(f.Name.toLowerCase()));
    const mid = ordered.filter((f) => !leftSet.has(f.Name.toLowerCase()) && !rightSet.has(f.Name.toLowerCase()));
    const right = ordered.filter((f) => rightSet.has(f.Name.toLowerCase()));
    return [...left, ...mid, ...right];
  }, [resolvedSchema, mergedConfig.pinnedLeftFields, mergedConfig.pinnedRightFields]);

  const sortedRows = useMemo(() => SortRecords(Data, activeSort), [Data, activeSort]);
  const pageSize = Math.max(1, mergedConfig.pageSize ?? 50);
  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const safePage = ClampNumber(pageIndex, 0, totalPages - 1);

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [safePage, pageSize, mergedConfig.showPager]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setViewportHeightPx(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [sortedRows.length]);
  const pagedRows = useMemo(() => {
    if (mergedConfig.showPager === false) return sortedRows;
    const start = safePage * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, mergedConfig.showPager, safePage, pageSize]);

  const rowHeightPx = useMemo(() => {
    const base = mergedConfig.rowHeight ?? (density === 'compact' ? 30 : density === 'spacious' ? 52 : 40);
    return Math.round(base * zoomScale);
  }, [mergedConfig.rowHeight, density, zoomScale]);

  const condRules = mergedConfig.conditionalFormatRules ?? [];
  const fieldBounds = useMemo(
    () => GridFormattingEngine.ComputeFieldBounds(sortedRows, condRules),
    [sortedRows, condRules],
  );
  const footerSummaries = useMemo(
    () =>
      mergedConfig.showTotalsFooter && mergedConfig.columnSummaries
        ? GridFormattingEngine.ComputeFooterSummaries(sortedRows, mergedConfig.columnSummaries)
        : [],
    [mergedConfig.showTotalsFooter, mergedConfig.columnSummaries, sortedRows],
  );

  const visibleWindow = useMemo(() => {
    const safeRowH = Math.max(1, rowHeightPx);
    const startIdx = Math.max(0, Math.floor(scrollTop / safeRowH) - DEFAULT_OVERSCAN_ROWS);
    const visibleCount = Math.ceil(viewportHeightPx / safeRowH) + DEFAULT_OVERSCAN_ROWS * 2;
    const endIdx = Math.min(pagedRows.length, startIdx + visibleCount);
    const topSpacerPx = startIdx * safeRowH;
    const bottomSpacerPx = Math.max(0, (pagedRows.length - endIdx) * safeRowH);
    return { StartIdx: startIdx, EndIdx: endIdx, TopSpacerPx: topSpacerPx, BottomSpacerPx: bottomSpacerPx };
  }, [scrollTop, rowHeightPx, viewportHeightPx, pagedRows.length]);

  const commitSelection = useCallback(
    (nextKeys: readonly string[]) => {
      const prevKeys = Array.from(activeSelected);
      const before = new BeforeSelectionChangeEventArgs(GRID_SOURCE, prevKeys, nextKeys);
      OnBeforeSelectionChange?.(before);
      if (before.Cancel) return false;
      setInternalSelected(new Set(nextKeys));
      OnAfterSelectionChange?.(new AfterSelectionChangeEventArgs(GRID_SOURCE, nextKeys));
      return true;
    },
    [activeSelected, OnBeforeSelectionChange, OnAfterSelectionChange],
  );

  const toggleRowSelection = useCallback(
    (record: DisplayRecord, rowKey: string) => {
      const selecting = !activeSelected.has(rowKey);
      const before = new BeforeRowSelectEventArgs(GRID_SOURCE, rowKey, record, selecting);
      OnBeforeRowSelect?.(before);
      if (before.Cancel) {
        Announce(`Selection canceled for row ${rowKey}`);
        return;
      }
      const next = new Set(activeSelected);
      if (selecting) next.add(rowKey);
      else next.delete(rowKey);
      if (!commitSelection(Array.from(next))) return;
      OnAfterRowSelect?.(new AfterRowSelectEventArgs(GRID_SOURCE, rowKey, record, selecting));
      Announce(`Row ${rowKey} ${selecting ? 'selected' : 'deselected'}`);
    },
    [activeSelected, OnBeforeRowSelect, OnAfterRowSelect, commitSelection, Announce],
  );

  const activateRow = useCallback(
    (record: DisplayRecord, rowKey: string) => {
      const before = new BeforeRowActivateEventArgs(GRID_SOURCE, rowKey, record);
      OnBeforeRowActivate?.(before);
      if (before.Cancel) return;
      OnAfterRowActivate?.(new AfterRowActivateEventArgs(GRID_SOURCE, rowKey, record));
      Announce(`Opened row ${rowKey}`);
    },
    [OnBeforeRowActivate, OnAfterRowActivate, Announce],
  );

  const toggleRowExpand = useCallback(
    (record: DisplayRecord, rowKey: string) => {
      if (!canExpandRows) return;
      if (typeof RowExpandable === 'function' && !RowExpandable(record, rowKey)) return;
      const expanding = !mdState.ExpandedKeys.has(rowKey);
      const before = new BeforeRowExpandEventArgs(GRID_SOURCE, rowKey, record, expanding);
      OnBeforeRowExpand?.(before);
      if (before.Cancel) {
        Announce(`Row expansion canceled for ${rowKey}`);
        return;
      }
      setMdState((prev) => GridFormattingEngine.ToggleMasterDetailRow(prev, rowKey));
      OnAfterRowExpand?.(new AfterRowExpandEventArgs(GRID_SOURCE, rowKey, record, expanding));
      Announce(`Row ${rowKey} ${expanding ? 'expanded' : 'collapsed'}`);
    },
    [canExpandRows, RowExpandable, mdState.ExpandedKeys, OnBeforeRowExpand, OnAfterRowExpand, Announce],
  );

  const handleSort = useCallback(
    (fieldName: string) => {
      const existing = activeSort.find((s) => s.field === fieldName);
      const nextDir = existing?.direction === 'asc' ? 'desc' : existing?.direction === 'desc' ? null : 'asc';
      const nextSort: SortState[] = nextDir ? [{ field: fieldName, direction: nextDir }] : [];
      const before = new BeforeSortChangeEventArgs(GRID_SOURCE, fieldName, nextSort);
      OnBeforeSortChange?.(before);
      if (before.Cancel) return;
      setInternalSort(nextSort);
      Announce(`Sorted by ${fieldName} ${nextDir ?? 'none'}`);
    },
    [activeSort, OnBeforeSortChange, Announce],
  );

  const commitCellEdit = useCallback(
    (record: DisplayRecord, rowKey: string, fieldName: string, oldVal: DisplayFieldValue, nextText: string) => {
      const before = new BeforeCellEditEventArgs(GRID_SOURCE, rowKey, fieldName, oldVal, nextText, record);
      OnBeforeCellEdit?.(before);
      setEditingCell(null);
      if (before.Cancel) {
        Announce(`Edit canceled on ${fieldName}`);
        return;
      }
      OnAfterCellEdit?.(new AfterCellEditEventArgs(GRID_SOURCE, rowKey, fieldName, oldVal, before.NewValue));
      Announce(`Updated ${fieldName} for row ${rowKey}`);
    },
    [OnBeforeCellEdit, OnAfterCellEdit, Announce],
  );

  const handleQuickAdd = useCallback(() => {
    const trimmed = quickAddDraft.trim();
    if (!trimmed) return;
    const titleField = columns[0]?.Name ?? 'Name';
    const payload: Record<string, DisplayFieldValue> = { [titleField]: trimmed };
    const before = new BeforeQuickAddEventArgs(GRID_SOURCE, payload);
    OnBeforeQuickAdd?.(before);
    if (before.Cancel) return;
    setQuickAddDraft('');
    Announce(`Added row ${trimmed}`);
  }, [quickAddDraft, columns, OnBeforeQuickAdd, Announce]);

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(GRID_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const fieldNames = columns.map((c) => c.Name);
      const payload = ExportDataset(format, sortedRows, fieldNames);
      OnAfterExport?.(new AfterExportEventArgs(GRID_SOURCE, format, payload));
      return payload;
    },
    [columns, sortedRows, OnBeforeExport, OnAfterExport],
  );

  const getState = useCallback((): Record<string, unknown> => {
    return {
      Sort: activeSort,
      Density: density,
      PageIndex: safePage,
      SelectedKeys: Array.from(activeSelected),
      ExpandedKeys: Array.from(mdState.ExpandedKeys),
      ZoomScale: zoomScale,
    };
  }, [activeSort, density, safePage, activeSelected, mdState.ExpandedKeys, zoomScale]);

  const applyState = useCallback(
    (state: Record<string, unknown>) => {
      if (Array.isArray(state['Sort'])) setInternalSort(state['Sort'] as SortState[]);
      if (state['Density'] === 'compact' || state['Density'] === 'comfortable' || state['Density'] === 'spacious') {
        setDensity(state['Density']);
      }
      if (typeof state['PageIndex'] === 'number') setPageIndex(state['PageIndex']);
      if (Array.isArray(state['SelectedKeys'])) setInternalSelected(new Set(state['SelectedKeys'] as string[]));
      if (Array.isArray(state['ExpandedKeys'])) {
        setMdState((prev) => ({
          ExpandedKeys: new Set(state['ExpandedKeys'] as string[]),
          AllowMultipleExpanded: prev.AllowMultipleExpanded,
        }));
      }
      if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 1.5));
      OnStateChange?.(new DisplayStateChangeEventArgs(GRID_SOURCE, state));
    },
    [OnStateChange],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.1).toFixed(2)), 0.75, 1.5)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.1).toFixed(2)), 0.75, 1.5)),
      SelectItems: (keys) => {
        commitSelection(keys);
      },
      ClearSelection: () => {
        commitSelection([]);
      },
      ExpandAll: () => {
        const allKeys = sortedRows.map((rec, idx) => ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey));
        setMdState((prev) => ({ ExpandedKeys: new Set(allKeys), AllowMultipleExpanded: prev.AllowMultipleExpanded }));
        Announce('All rows expanded');
      },
      CollapseAll: () => {
        setMdState((prev) => ({ ExpandedKeys: new Set(), AllowMultipleExpanded: prev.AllowMultipleExpanded }));
        Announce('All rows collapsed');
      },
      Export: handleExport,
      GetState: getState,
      ApplyState: applyState,
    }),
    [commitSelection, sortedRows, resolvedSchema, GetRecordKey, handleExport, getState, applyState, Announce],
  );

  const startCellEdit = useCallback(
    (record: DisplayRecord, rowKey: string, field: IDataFieldSchema) => {
      if (!mergedConfig.enableInlineEdit || ReadOnly || field.IsEditable === false) return;
      const rawVal = ReadFieldValue(record, field.Name);
      setEditingCell({
        RowKey: rowKey,
        Field: field.Name,
        Draft: rawVal === null || rawVal === undefined ? '' : String(rawVal),
      });
    },
    [mergedConfig.enableInlineEdit, ReadOnly],
  );

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, record: DisplayRecord, rowKey: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'F2' && mergedConfig.enableInlineEdit && !ReadOnly && !editingCell) {
      const firstEditable = columns.find((col) => col.IsEditable !== false);
      if (firstEditable) {
        event.preventDefault();
        startCellEdit(record, rowKey, firstEditable);
      }
      return;
    }
    if (event.key === ' ' && !editingCell) {
      event.preventDefault();
      toggleRowSelection(record, rowKey);
    } else if (event.key === 'Enter' && !editingCell) {
      if (canExpandRows) {
        event.preventDefault();
        toggleRowExpand(record, rowKey);
      } else if (OnBeforeRowActivate || OnAfterRowActivate) {
        event.preventDefault();
        activateRow(record, rowKey);
      }
    } else if (event.key === 'ArrowRight' && canExpandRows && !mdState.ExpandedKeys.has(rowKey) && !editingCell) {
      event.preventDefault();
      toggleRowExpand(record, rowKey);
    } else if (event.key === 'ArrowLeft' && canExpandRows && mdState.ExpandedKeys.has(rowKey) && !editingCell) {
      event.preventDefault();
      toggleRowExpand(record, rowKey);
    }
  };

  const renderCellContent = (
    record: DisplayRecord,
    rowKey: string,
    field: IDataFieldSchema,
  ): ReactNode => {
    const rawValue = ReadFieldValue(record, field.Name);
    const formatted = FieldFormatterEngine.FormatDisplayValue(rawValue, field);
    const evaluation = GridFormattingEngine.EvaluateCell(field.Name, rawValue, condRules, fieldBounds);
    if (editingCell && editingCell.RowKey === rowKey && editingCell.Field === field.Name) {
      return (
        <input
          type="text"
          className="mj-display-input"
          aria-label={`Edit ${field.DisplayName}`}
          value={editingCell.Draft}
          autoFocus
          onChange={(e) => setEditingCell({ ...editingCell, Draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitCellEdit(record, rowKey, field.Name, rawValue, editingCell.Draft);
            } else if (e.key === 'Escape') {
              setEditingCell(null);
            }
          }}
          onBlur={() => commitCellEdit(record, rowKey, field.Name, rawValue, editingCell.Draft)}
        />
      );
    }
    if (RenderCell) {
      return RenderCell({ RowKey: rowKey, Record: record, Field: field, Value: rawValue, FormattedValue: formatted, FormatEvaluation: evaluation });
    }
    if (evaluation.Matched && evaluation.Style === 'progress_bar') {
      const pct = Math.round((evaluation.Ratio ?? 0) * 100);
      return (
        <div className="mj-grid-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="mj-grid-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      );
    }
    if (evaluation.Matched && evaluation.Style === 'badge') {
      return <span className={`mj-display-badge mj-display-badge--${evaluation.Tone ?? 'info'}`}>{formatted}</span>;
    }
    return formatted;
  };

  const renderedRows = pagedRows.slice(visibleWindow.StartIdx, visibleWindow.EndIdx);
  const colSpan = columns.length + 1 + (canExpandRows ? 1 : 0);

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      {mergedConfig.showToolbar !== false && (
        <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
          <div className="mj-display-toolbar-group">
            {mergedConfig.showDensitySelector !== false && (
              <select
                className="mj-display-input"
                aria-label="Row density"
                value={density}
                onChange={(e) => setDensity(e.target.value as 'compact' | 'comfortable' | 'spacious')}
              >
                <option value="compact">Compact</option>
                <option value="comfortable">Comfortable</option>
                <option value="spacious">Spacious</option>
              </select>
            )}
            <span className="mj-display-badge">{sortedRows.length} rows</span>
            {activeSelected.size > 0 && <span className="mj-display-badge mj-display-badge--info">{activeSelected.size} selected</span>}
          </div>
          <div className="mj-display-toolbar-group">
            {RenderToolbarActions?.()}
            <button type="button" className="mj-display-btn" onClick={() => handleExport('csv')}>
              Export CSV
            </button>
          </div>
        </div>
      )}

      {sortedRows.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div
          ref={scrollRef}
          className="mj-grid-scroll"
          style={{ maxHeight: `${DEFAULT_VIEWPORT_HEIGHT_PX}px` }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <table className="mj-grid-table" role="grid" aria-label={AriaLabel} aria-rowcount={sortedRows.length}>
            <thead>
              <tr>
                {canExpandRows && <th className="mj-grid-th" scope="col" aria-label="Expand row" />}
                <th className="mj-grid-th" scope="col" aria-label="Select row" />
                {columns.map((col) => {
                  const s = activeSort.find((x) => x.field === col.Name);
                  const ariaSort = s?.direction === 'asc' ? 'ascending' : s?.direction === 'desc' ? 'descending' : 'none';
                  return (
                    <th key={col.Name} className="mj-grid-th" scope="col" aria-sort={ariaSort}>
                      <button
                        type="button"
                        className="mj-display-btn"
                        aria-label={`Sort by ${col.DisplayName}`}
                        onClick={() => handleSort(col.Name)}
                      >
                        {col.DisplayName}
                        {s?.direction === 'asc' ? ' ↑' : s?.direction === 'desc' ? ' ↓' : ''}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visibleWindow.TopSpacerPx > 0 && (
                <tr
                  className="mj-grid-spacer-top"
                  data-testid="grid-spacer-top"
                  aria-hidden="true"
                  style={{ height: `${visibleWindow.TopSpacerPx}px` }}
                >
                  <td colSpan={colSpan} style={{ padding: 0, border: 0, height: `${visibleWindow.TopSpacerPx}px` }} />
                </tr>
              )}
              {renderedRows.map((record, offsetIdx) => {
                const absIdx = safePage * pageSize + visibleWindow.StartIdx + offsetIdx;
                const rowKey = ResolveRecordKey(record, absIdx, resolvedSchema, GetRecordKey);
                const isSelected = activeSelected.has(rowKey);
                const isExpanded = mdState.ExpandedKeys.has(rowKey);
                const rowCanExpand =
                  canExpandRows && (typeof RowExpandable === 'function' ? RowExpandable(record, rowKey) : true);
                return (
                  <Fragment key={rowKey}>
                    <tr
                      className={`mj-grid-row${isSelected ? ' mj-grid-row--selected' : ''}`}
                      style={{ height: `${rowHeightPx}px` }}
                      aria-selected={isSelected}
                      aria-expanded={rowCanExpand ? isExpanded : undefined}
                      tabIndex={0}
                      onClick={(e) => {
                        if (editingCell) return;
                        const target = e.target as HTMLElement | null;
                        if (target && target.closest('button, input, select, textarea, a')) return;
                        activateRow(record, rowKey);
                      }}
                      onKeyDown={(e) => handleRowKeyDown(e, record, rowKey)}
                    >
                      {canExpandRows && (
                        <td className="mj-grid-td">
                          {rowCanExpand && (
                            <button
                              type="button"
                              className="mj-display-btn"
                              aria-label={`${isExpanded ? 'Collapse' : 'Expand'} row ${rowKey}`}
                              aria-expanded={isExpanded}
                              onClick={() => toggleRowExpand(record, rowKey)}
                            >
                              {isExpanded ? '−' : '+'}
                            </button>
                          )}
                        </td>
                      )}
                      <td className="mj-grid-td">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          aria-label={`Select row ${rowKey}`}
                          onChange={() => toggleRowSelection(record, rowKey)}
                        />
                      </td>
                      {columns.map((col) => {
                        const canEdit = Boolean(mergedConfig.enableInlineEdit && !ReadOnly && col.IsEditable !== false);
                        return (
                          <td
                            key={`${rowKey}-${col.Name}`}
                            className="mj-grid-td"
                            tabIndex={canEdit ? 0 : undefined}
                            aria-label={canEdit ? `${col.DisplayName}: double-click or press Enter/F2 to edit` : undefined}
                            onDoubleClick={() => startCellEdit(record, rowKey, col)}
                            onKeyDown={(e) => {
                              if (!canEdit || editingCell) return;
                              if (e.key === 'Enter' || e.key === 'F2') {
                                e.preventDefault();
                                e.stopPropagation();
                                startCellEdit(record, rowKey, col);
                              }
                            }}
                          >
                            {renderCellContent(record, rowKey, col)}
                          </td>
                        );
                      })}
                    </tr>
                    {isExpanded && RenderDetailRow && (
                      <tr className="mj-grid-detail-row" data-testid={`grid-detail-${rowKey}`}>
                        <td colSpan={colSpan} className="mj-grid-detail-cell">
                          {RenderDetailRow({
                            RowKey: rowKey,
                            Record: record,
                            RowIndex: absIdx,
                            Collapse: () => toggleRowExpand(record, rowKey),
                          })}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {visibleWindow.BottomSpacerPx > 0 && (
                <tr
                  className="mj-grid-spacer-bottom"
                  data-testid="grid-spacer-bottom"
                  aria-hidden="true"
                  style={{ height: `${visibleWindow.BottomSpacerPx}px` }}
                >
                  <td colSpan={colSpan} style={{ padding: 0, border: 0, height: `${visibleWindow.BottomSpacerPx}px` }} />
                </tr>
              )}
              {mergedConfig.enableQuickAddRow && !ReadOnly && (
                <tr>
                  <td colSpan={colSpan} className="mj-grid-td">
                    <div className="mj-display-toolbar-group">
                      <input
                        type="text"
                        className="mj-display-input"
                        placeholder="Quick add row..."
                        aria-label="Quick add row"
                        value={quickAddDraft}
                        onChange={(e) => setQuickAddDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleQuickAdd();
                        }}
                      />
                      <button type="button" className="mj-display-btn" onClick={handleQuickAdd}>
                        + Add
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
            {footerSummaries.length > 0 && (
              <tfoot className="mj-grid-footer">
                <tr>
                  {canExpandRows && <td className="mj-grid-td" />}
                  <td className="mj-grid-td" />
                  {columns.map((col) => {
                    const summary = footerSummaries.find((s) => s.Field === col.Name);
                    return (
                      <td key={`foot-${col.Name}`} className="mj-grid-td">
                        {summary?.FormattedValue ?? ''}
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {mergedConfig.showPager !== false && totalPages > 1 && (
        <div className="mj-display-toolbar" role="navigation" aria-label="Grid pagination">
          <button
            type="button"
            className="mj-display-btn"
            disabled={safePage === 0}
            onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
          >
            Previous
          </button>
          <span>
            Page {safePage + 1} of {totalPages}
          </span>
          <button
            type="button"
            className="mj-display-btn"
            disabled={safePage >= totalPages - 1}
            onClick={() => setPageIndex((p) => Math.min(totalPages - 1, p + 1))}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
});
