/**
 * Pure L1R `PivotTable` widget powered by `PivotAggregatorEngine`.
 * Supports multi-level collapsible row hierarchies, subtotals, grand totals,
 * `% of Row/Col/Total`, heatmap/data-bar cell shading, keyboard expand/collapse,
 * synchronous cancelable events, and CSV/JSON export.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useState, type ReactNode } from 'react';
import {
  NormalizePivotCellVisualization,
  PivotAggregatorEngine,
  type PivotViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_PIVOT_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterPivotCellClickEventArgs,
  BeforeExportEventArgs,
  BeforePivotCellClickEventArgs,
  BeforePivotRowToggleEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { EscapeCsvCell } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ResolveDatasetSchema } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, UseLiveAnnouncement } from '../core/sr-table.js';

const PIVOT_SOURCE = 'PivotTable';

/** Props for the pure L1R `PivotTable` widget. */
export interface PivotTableProps extends CommonDisplayWidgetProps {
  Config?: PivotViewConfigSpec;
  RenderCell?: (context: { RowKey: string; ColumnKey: string; MetricLabel: string; Value: number | null; Formatted: string }) => ReactNode;
  OnBeforePivotRowToggle?: (args: BeforePivotRowToggleEventArgs) => void;
  OnBeforePivotCellClick?: (args: BeforePivotCellClickEventArgs) => void;
  OnAfterPivotCellClick?: (args: AfterPivotCellClickEventArgs) => void;
}

/** Pure L1R `PivotTable` component powered by L0 `PivotAggregatorEngine`. */
export const PivotTable = forwardRef<DisplayWidgetHandle, PivotTableProps>(function PivotTable(props, ref) {
  const {
    Data,
    Schema,
    Config,
    SelectedKeys,
    RenderCell,
    RenderEmpty,
    EmptyLabel = 'No pivot data available.',
    AriaLabel = 'Pivot table',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforePivotRowToggle,
    OnBeforePivotCellClick,
    OnAfterPivotCellClick,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<PivotViewConfigSpec>(
    () => ({ ...DEFAULT_PIVOT_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    PIVOT_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [collapsedRowKeys, setCollapsedRowKeys] = useState<string[]>(() => [
    ...(mergedConfig.collapsedRowKeys ?? []),
  ]);
  const [, setRefreshTick] = useState(0);

  const cellViz = NormalizePivotCellVisualization(mergedConfig as Record<string, unknown>);
  const projection = useMemo(() => {
    const fallbackRow = resolvedSchema.Fields[0]?.Name;
    const rowFields =
      mergedConfig.rowFields && mergedConfig.rowFields.length > 0
        ? mergedConfig.rowFields
        : fallbackRow
          ? [fallbackRow]
          : [];
    const metricSpecs =
      mergedConfig.values && mergedConfig.values.length > 0
        ? mergedConfig.values.map((v) => ({
            Field: v.field,
            Op: v.op,
            Label: v.label,
            ShowAs: v.showAs,
            Format: v.format,
            CurrencyCode: v.currencyCode,
            Decimals: v.decimals,
          }))
        : [{ Field: '*', Op: 'count' as const, Label: 'Count' }];
    return PivotAggregatorEngine.Build(
      Data,
      {
        RowFields: rowFields,
        ColumnFields: mergedConfig.columnFields ?? [],
        Values: metricSpecs,
        BlankLabel: mergedConfig.blankLabel,
        ShowSubtotals: mergedConfig.showSubtotals,
        CollapsedRowKeys: collapsedRowKeys,
        DateBuckets: mergedConfig.dateBuckets,
        SortDirection: mergedConfig.sortDirection,
      },
      resolvedSchema,
    );
  }, [Data, mergedConfig, collapsedRowKeys, resolvedSchema]);

  const toggleRow = useCallback(
    (rowKey: string) => {
      const collapsing = !collapsedRowKeys.includes(rowKey);
      const before = new BeforePivotRowToggleEventArgs(PIVOT_SOURCE, rowKey, collapsing);
      OnBeforePivotRowToggle?.(before);
      if (before.Cancel) return;
      setCollapsedRowKeys((prev) =>
        collapsing ? [...prev, rowKey] : prev.filter((k) => k !== rowKey),
      );
      Announce(`Pivot row ${rowKey} ${collapsing ? 'collapsed' : 'expanded'}`);
    },
    [collapsedRowKeys, OnBeforePivotRowToggle, Announce],
  );

  const handleCellClick = useCallback(
    (rowKey: string, columnKey: string, metricLabel: string, value: number | null) => {
      const before = new BeforePivotCellClickEventArgs(PIVOT_SOURCE, rowKey, columnKey, metricLabel, value);
      OnBeforePivotCellClick?.(before);
      if (before.Cancel) return;
      const cellKey = `${rowKey}::${columnKey}::${metricLabel}`;
      if (!CommitSelection([cellKey])) return;
      OnAfterPivotCellClick?.(new AfterPivotCellClickEventArgs(PIVOT_SOURCE, rowKey, columnKey, metricLabel, value));
      Announce(`Selected ${metricLabel} at ${rowKey} / ${columnKey}: ${value ?? 'empty'}`);
    },
    [OnBeforePivotCellClick, CommitSelection, OnAfterPivotCellClick, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(PIVOT_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const matrix = PivotAggregatorEngine.FlattenToExportMatrix(projection, mergedConfig.showGrandTotals !== false);
      const payload =
        format === 'json'
          ? `${JSON.stringify(matrix, null, 2)}\n`
          : [matrix.Headers.map(EscapeCsvCell).join(','), ...matrix.Rows.map((r) => r.map(EscapeCsvCell).join(','))].join('\n');
      OnAfterExport?.(new AfterExportEventArgs(PIVOT_SOURCE, format, payload));
      return payload;
    },
    [projection, mergedConfig.showGrandTotals, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => undefined,
      ZoomIn: () => undefined,
      ZoomOut: () => undefined,
      SelectItems: (keys) => { CommitSelection(keys); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setCollapsedRowKeys([]),
      CollapseAll: () => setCollapsedRowKeys(projection.Rows.filter((r) => r.HasChildren).map((r) => r.Key)),
      Export: handleExport,
      GetState: () => ({ CollapsedRowKeys: collapsedRowKeys, SelectedKeys: Array.from(ActiveSelectedKeys) }),
      ApplyState: (state) => {
        if (Array.isArray(state['CollapsedRowKeys'])) {
          setCollapsedRowKeys(state['CollapsedRowKeys'] as string[]);
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(PIVOT_SOURCE, state));
      },
    }),
    [CommitSelection, projection.Rows, handleExport, collapsedRowKeys, ActiveSelectedKeys, OnStateChange],
  );

  const collapsedColSet = useMemo(
    () => new Set(mergedConfig.collapsedColumnKeys ?? []),
    [mergedConfig.collapsedColumnKeys],
  );
  const visibleColumnIndices = useMemo(
    () =>
      projection.ColumnKeys
        .map((key, idx) => ({ Key: key, Idx: idx }))
        .filter((entry) => !collapsedColSet.has(entry.Key)),
    [projection.ColumnKeys, collapsedColSet],
  );

  const getHeatmapRatio = (val: number | null | undefined, mIdx: number): number => {
    if (val === null || val === undefined || !Number.isFinite(val)) return 0;
    const bounds = projection.MetricBoundsByIndex[mIdx];
    if (!bounds || bounds.Max === bounds.Min) return 0;
    return Math.max(0, Math.min(1, (val - bounds.Min) / (bounds.Max - bounds.Min)));
  };

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <span className="mj-display-badge">{projection.TotalInputRecords} records</span>
        <button type="button" className="mj-display-btn" onClick={() => handleExport('csv')}>
          Export CSV
        </button>
      </div>

      {Data.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div className="mj-grid-scroll">
          <table className="mj-pivot-table" aria-label={AriaLabel} style={mergedConfig.compactCardMode ? { fontSize: '0.75rem' } : undefined}>
            <thead>
              <tr>
                <th className="mj-grid-th" scope="col">
                  {projection.RowFields.join(' / ') || 'Group'}
                </th>
                {visibleColumnIndices.map(({ Key: cKey, Idx: cIdx }) =>
                  projection.MetricLabels.map((mLabel, mIdx) => (
                    <th key={`${cKey}-${mIdx}`} className="mj-grid-th" scope="col">
                      {(projection.ColumnHeaders[cIdx] ?? [cKey]).join(' / ')}
                      {projection.MetricLabels.length > 1 ? ` · ${mLabel}` : ''}
                    </th>
                  )),
                )}
                {mergedConfig.showGrandTotals !== false &&
                  projection.MetricLabels.map((mLabel, mIdx) => (
                    <th key={`rt-${mIdx}`} className="mj-grid-th" scope="col">
                      Total{projection.MetricLabels.length > 1 ? ` · ${mLabel}` : ''}
                    </th>
                  ))}
              </tr>
            </thead>
            <tbody>
              {projection.Rows.map((row) => (
                <tr key={row.Key} className={`mj-grid-row${row.IsSubtotal ? ' mj-pivot-subtotal' : ''}`}>
                  <th
                    scope="row"
                    className="mj-grid-td"
                    style={{ textAlign: 'left', paddingLeft: `${10 + row.Depth * 16}px` }}
                  >
                    {row.HasChildren ? (
                      <button
                        type="button"
                        className="mj-display-btn"
                        aria-expanded={!row.IsCollapsed}
                        onClick={() => toggleRow(row.Key)}
                      >
                        {row.IsCollapsed ? '▸' : '▾'} {row.RowLabels[row.RowLabels.length - 1] ?? row.Key}
                      </button>
                    ) : (
                      row.RowLabels[row.RowLabels.length - 1] ?? row.Key
                    )}
                  </th>
                  {visibleColumnIndices.map(({ Key: cKey }) =>
                    projection.MetricLabels.map((mLabel, mIdx) => {
                      const val = row.DisplayCellValues.get(cKey)?.[mIdx] ?? null;
                      const formatted = PivotAggregatorEngine.FormatValue(val, projection.MetricConfigs[mIdx]);
                      const ratio = getHeatmapRatio(val, mIdx);
                      const cellKey = `${row.Key}::${cKey}::${mLabel}`;
                      const isSelected = ActiveSelectedKeys.has(cellKey);
                      const cellStyle =
                        cellViz === 'heatmap' && ratio > 0
                          ? {
                              background: `color-mix(in srgb, var(--mj-display-accent) ${Math.round(ratio * 35)}%, var(--mj-bg-surface))`,
                              cursor: 'pointer',
                            }
                          : { cursor: 'pointer' };
                      return (
                        <td
                          key={`${row.Key}-${cKey}-${mIdx}`}
                          role="gridcell"
                          className={`mj-grid-td${isSelected ? ' mj-grid-row--selected' : ''}`}
                          style={cellStyle}
                          tabIndex={0}
                          aria-label={`${row.Key}, ${cKey}, ${mLabel}: ${formatted}`}
                          aria-selected={isSelected}
                          onClick={() => handleCellClick(row.Key, cKey, mLabel, val)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleCellClick(row.Key, cKey, mLabel, val);
                            }
                          }}
                        >
                          {RenderCell ? (
                            RenderCell({ RowKey: row.Key, ColumnKey: cKey, MetricLabel: mLabel, Value: val, Formatted: formatted })
                          ) : cellViz === 'databars' ? (
                            <div>
                              <div>{formatted}</div>
                              <div className="mj-grid-progress-track">
                                <div className="mj-grid-progress-fill" style={{ width: `${Math.round(ratio * 100)}%` }} />
                              </div>
                            </div>
                          ) : (
                            formatted
                          )}
                        </td>
                      );
                    }),
                  )}
                  {mergedConfig.showGrandTotals !== false &&
                    projection.MetricLabels.map((_, mIdx) => (
                      <td key={`${row.Key}-rt-${mIdx}`} className="mj-grid-td" style={{ fontWeight: 600 }}>
                        {PivotAggregatorEngine.FormatValue(row.DisplayRowTotalValues[mIdx], projection.MetricConfigs[mIdx])}
                      </td>
                    ))}
                </tr>
              ))}
            </tbody>
            {mergedConfig.showGrandTotals !== false && (
              <tfoot className="mj-grid-footer">
                <tr>
                  <th scope="row" className="mj-grid-td" style={{ textAlign: 'left' }}>
                    Grand Total
                  </th>
                  {visibleColumnIndices.map(({ Key: cKey }) =>
                    projection.MetricLabels.map((_, mIdx) => (
                      <td key={`gt-${cKey}-${mIdx}`} className="mj-grid-td">
                        {PivotAggregatorEngine.FormatValue(
                          projection.DisplayColumnTotalValues.get(cKey)?.[mIdx],
                          projection.MetricConfigs[mIdx],
                        )}
                      </td>
                    )),
                  )}
                  {projection.MetricLabels.map((_, mIdx) => (
                    <td key={`gt-all-${mIdx}`} className="mj-grid-td">
                      {PivotAggregatorEngine.FormatValue(projection.DisplayGrandTotalValues[mIdx], projection.MetricConfigs[mIdx])}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
});
