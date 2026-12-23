/**
 * Pure L1R `ChartDisplay` widget supporting all **9 chart variants** powered by
 * `ChartSeriesEngine`: vertical bar, stacked bar, horizontal bar, line, area, pie,
 * donut, combo (bar + line), and scatter with OLS trendline.
 *
 * Pure semantic SVG with `--mj-*` tokens, interactive legend toggles, full keyboard activation
 * across every mark, synchronous cancelable events, and a screen-reader `<table>` alternative.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  ChartSeriesEngine,
  type ChartProjection,
  type ChartViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_CHART_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterChartSegmentClickEventArgs,
  AfterExportEventArgs,
  BeforeChartSegmentClickEventArgs,
  BeforeExportEventArgs,
  BeforeSeriesToggleEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import { ClampNumber, GetSeriesColorToken, ResolveDatasetSchema } from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const CHART_SOURCE = 'ChartDisplay';
const SVG_WIDTH = 640; // Canonical responsive viewBox width
const SVG_HEIGHT = 320; // Canonical responsive viewBox height
const PAD_LEFT = 56; // Left margin for Y-axis labels
const PAD_RIGHT = 24; // Right margin padding
const PAD_TOP = 24; // Top margin padding
const PAD_BOTTOM = 44; // Bottom margin for X-axis labels

function formatChartValue(value: number | null, format: ChartViewConfigSpec['valueFormat']): string {
  if (value === null || !Number.isFinite(value)) return 'N/A';
  switch (format) {
    case 'currency':
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
    case 'percent':
      return `${value.toFixed(1)}%`;
    case 'compact':
      return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
    case 'integer':
      return Math.round(value).toLocaleString('en-US');
    default:
      return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
  }
}

/** Props for the pure L1R `ChartDisplay` widget. */
export interface ChartDisplayProps extends CommonDisplayWidgetProps {
  Config?: ChartViewConfigSpec;
  OnBeforeSeriesToggle?: (args: BeforeSeriesToggleEventArgs) => void;
  OnBeforeChartSegmentClick?: (args: BeforeChartSegmentClickEventArgs) => void;
  OnAfterChartSegmentClick?: (args: AfterChartSegmentClickEventArgs) => void;
}

/** Pure L1R `ChartDisplay` supporting all 9 chart types with accessible table alternative. */
export const ChartDisplay = forwardRef<DisplayWidgetHandle, ChartDisplayProps>(function ChartDisplay(props, ref) {
  const {
    Data,
    Schema,
    Config,
    SelectedKeys,
    RenderTooltip,
    RenderEmpty,
    EmptyLabel = 'No chart data available.',
    AriaLabel = 'Chart display',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeSeriesToggle,
    OnBeforeChartSegmentClick,
    OnAfterChartSegmentClick,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<ChartViewConfigSpec>(
    () => ({ ...DEFAULT_CHART_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    CHART_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [hiddenSeries, setHiddenSeries] = useState<string[]>(() => [...(mergedConfig.hiddenSeries ?? [])]);
  const [hoveredTip, setHoveredTip] = useState<{ Title: string; Value: number | null } | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);

  const categoryField = mergedConfig.categoryField || resolvedSchema.Fields[0]?.Name || '';
  const projection = useMemo<ChartProjection>(
    () =>
      ChartSeriesEngine.Build(
        Data,
        {
          ChartType: mergedConfig.chartType ?? 'bar',
          CategoryField: categoryField,
          ValueField: mergedConfig.valueField || undefined,
          SecondaryValueField: mergedConfig.secondaryValueField || undefined,
          SecondaryOp: mergedConfig.secondaryOp,
          SecondarySeriesLabel: mergedConfig.secondarySeriesLabel || mergedConfig.secondaryLabel || undefined,
          SeriesField: mergedConfig.seriesField || undefined,
          Op: mergedConfig.op,
          DateBucket: mergedConfig.dateBucket,
          SortBy: mergedConfig.sortBy,
          MaxCategories: mergedConfig.maxCategories ?? mergedConfig.topN ?? undefined,
          GroupOverflowLabel: mergedConfig.groupOverflowLabel,
          HiddenSeries: hiddenSeries,
          ComputeTrendline: mergedConfig.showTrendline,
        },
        resolvedSchema,
      ),
    [Data, mergedConfig, categoryField, hiddenSeries, resolvedSchema],
  );

  const toggleSeries = useCallback(
    (seriesName: string) => {
      const nextHidden = !hiddenSeries.includes(seriesName);
      const before = new BeforeSeriesToggleEventArgs(CHART_SOURCE, seriesName, nextHidden);
      OnBeforeSeriesToggle?.(before);
      if (before.Cancel) return;
      setHiddenSeries((prev) =>
        nextHidden ? [...prev, seriesName] : prev.filter((s) => s !== seriesName),
      );
      Announce(`Series ${seriesName} ${nextHidden ? 'hidden' : 'shown'}`);
    },
    [hiddenSeries, OnBeforeSeriesToggle, Announce],
  );

  const handleSegmentClick = useCallback(
    (category: string, seriesName: string, value: number | null) => {
      const before = new BeforeChartSegmentClickEventArgs(CHART_SOURCE, category, seriesName, value);
      OnBeforeChartSegmentClick?.(before);
      if (before.Cancel) return;
      const segKey = `${seriesName}::${category}`;
      if (!CommitSelection([segKey])) return;
      OnAfterChartSegmentClick?.(new AfterChartSegmentClickEventArgs(CHART_SOURCE, category, seriesName, value));
      Announce(`Selected ${seriesName} for ${category}: ${formatChartValue(value, mergedConfig.valueFormat)}`);
    },
    [OnBeforeChartSegmentClick, CommitSelection, OnAfterChartSegmentClick, Announce, mergedConfig.valueFormat],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(CHART_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(
        format,
        Data,
        resolvedSchema.Fields.map((f) => f.Name),
        svgRef.current,
      );
      OnAfterExport?.(new AfterExportEventArgs(CHART_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.15).toFixed(2)), 0.75, 2)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.15).toFixed(2)), 0.75, 2)),
      SelectItems: (keys) => { CommitSelection(keys); },
      ClearSelection: () => { CommitSelection([]); setHoveredTip(null); },
      ExpandAll: () => setHiddenSeries([]),
      CollapseAll: () => setHiddenSeries([...projection.AllSeriesNames]),
      Export: handleExport,
      GetState: () => ({
        HiddenSeries: hiddenSeries,
        SelectedKeys: Array.from(ActiveSelectedKeys),
        ZoomScale: zoomScale,
        ChartType: mergedConfig.chartType,
      }),
      ApplyState: (state) => {
        if (Array.isArray(state['HiddenSeries'])) setHiddenSeries(state['HiddenSeries'] as string[]);
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 2));
        OnStateChange?.(new DisplayStateChangeEventArgs(CHART_SOURCE, state));
      },
    }),
    [CommitSelection, projection.AllSeriesNames, handleExport, hiddenSeries, ActiveSelectedKeys, zoomScale, mergedConfig.chartType, OnStateChange],
  );

  const chartType = mergedConfig.chartType ?? 'bar';
  const showLabels = Boolean(mergedConfig.showDataLabels);
  const plotW = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotH = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const activateOnKey = (e: React.KeyboardEvent, cat: string, seriesName: string, val: number | null) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleSegmentClick(cat, seriesName, val);
    }
  };

  const renderChartBody = () => {
    if (chartType === 'pie' || chartType === 'donut') {
      const series = projection.Series[0];
      const vals = (series?.Data ?? []).map((v) => Math.max(0, v ?? 0));
      const total = Math.max(1e-9, vals.reduce((a, b) => a + b, 0));
      const cx = SVG_WIDTH / 2;
      const cy = SVG_HEIGHT / 2;
      const outerR = Math.min(plotW, plotH) * 0.44;
      const innerR = chartType === 'donut' ? outerR * 0.56 : 0;
      let startAngle = -Math.PI / 2;
      return vals.map((val, idx) => {
        const angle = (val / total) * Math.PI * 2;
        const endAngle = startAngle + angle;
        const midAngle = (startAngle + endAngle) / 2;
        const large = angle > Math.PI ? 1 : 0;
        const x1 = cx + outerR * Math.cos(startAngle);
        const y1 = cy + outerR * Math.sin(startAngle);
        const x2 = cx + outerR * Math.cos(endAngle);
        const y2 = cy + outerR * Math.sin(endAngle);
        const d =
          innerR > 0
            ? `M ${cx + innerR * Math.cos(startAngle)} ${cy + innerR * Math.sin(startAngle)} L ${x1} ${y1} A ${outerR} ${outerR} 0 ${large} 1 ${x2} ${y2} L ${cx + innerR * Math.cos(endAngle)} ${cy + innerR * Math.sin(endAngle)} A ${innerR} ${innerR} 0 ${large} 0 ${cx + innerR * Math.cos(startAngle)} ${cy + innerR * Math.sin(startAngle)} Z`
            : `M ${cx} ${cy} L ${x1} ${y1} A ${outerR} ${outerR} 0 ${large} 1 ${x2} ${y2} Z`;
        startAngle = endAngle;
        const cat = projection.Categories[idx] ?? `Slice ${idx + 1}`;
        const labelR = innerR > 0 ? (outerR + innerR) / 2 : outerR * 0.65;
        return (
          <g key={cat}>
            <path
              d={d}
              fill={GetSeriesColorToken(idx)}
              stroke="var(--mj-display-bg)"
              strokeWidth={1.5}
              role="button"
              tabIndex={0}
              aria-label={`${cat}: ${formatChartValue(val, mergedConfig.valueFormat)}`}
              aria-pressed={ActiveSelectedKeys.has(`${series?.Name ?? 'Value'}::${cat}`)}
              onMouseEnter={() => setHoveredTip({ Title: cat, Value: val })}
              onMouseLeave={() => setHoveredTip(null)}
              onClick={() => handleSegmentClick(cat, series?.Name ?? 'Value', val)}
              onKeyDown={(e) => activateOnKey(e, cat, series?.Name ?? 'Value', val)}
            />
            {showLabels && (
              <text
                x={cx + labelR * Math.cos(midAngle)}
                y={cy + labelR * Math.sin(midAngle)}
                textAnchor="middle"
                fontSize={10}
                fill="var(--mj-text-inverse)"
                pointerEvents="none"
              >
                {formatChartValue(val, mergedConfig.valueFormat)}
              </text>
            )}
          </g>
        );
      });
    }

    if (chartType === 'scatter') {
      const pts = projection.ScatterPoints ?? [];
      const xs = pts.map((p) => p.X);
      const ys = pts.map((p) => p.Y);
      const minX = Math.min(0, ...xs);
      const maxX = Math.max(1, ...xs);
      const minY = Math.min(0, ...ys);
      const maxY = Math.max(1, ...ys);
      const sx = (x: number) => PAD_LEFT + ((x - minX) / Math.max(1e-9, maxX - minX)) * plotW;
      const sy = (y: number) => PAD_TOP + plotH - ((y - minY) / Math.max(1e-9, maxY - minY)) * plotH;
      return (
        <g>
          {pts.map((pt, idx) => (
            <g key={`pt-${idx}`}>
              <circle
                cx={sx(pt.X)}
                cy={sy(pt.Y)}
                r={5}
                fill={GetSeriesColorToken(idx)}
                role="button"
                tabIndex={0}
                aria-label={`${pt.Series}: (${pt.X}, ${pt.Y})`}
                aria-pressed={ActiveSelectedKeys.has(`${pt.Series}::${pt.X}`)}
                onClick={() => handleSegmentClick(`${pt.X}`, pt.Series, pt.Y)}
                onKeyDown={(e) => activateOnKey(e, `${pt.X}`, pt.Series, pt.Y)}
              />
              {showLabels && (
                <text x={sx(pt.X) + 7} y={sy(pt.Y) + 3} fontSize={9} fill="var(--mj-display-text-muted)" pointerEvents="none">
                  {formatChartValue(pt.Y, mergedConfig.valueFormat)}
                </text>
              )}
            </g>
          ))}
          {projection.Trendline && (
            <line
              x1={sx(projection.Trendline.StartX)}
              y1={sy(projection.Trendline.StartY)}
              x2={sx(projection.Trendline.EndX)}
              y2={sy(projection.Trendline.EndY)}
              stroke="var(--mj-status-warning)"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          )}
        </g>
      );
    }

    const cats = projection.Categories;
    const allNums = projection.Series.flatMap((s) => s.Data.map((v) => v ?? 0));
    const maxVal = Math.max(
      1,
      mergedConfig.stacked
        ? Math.max(
            0,
            ...cats.map((_, cIdx) => projection.Series.reduce((acc, s) => acc + (s.Data[cIdx] ?? 0), 0)),
          )
        : Math.max(0, ...allNums),
    );
    const step = plotW / Math.max(1, cats.length);

    if (chartType === 'bar' && mergedConfig.orientation === 'horizontal') {
      const rowH = plotH / Math.max(1, cats.length);
      return projection.Series.map((s, sIdx) =>
        s.Data.map((val, cIdx) => {
          const v = val ?? 0;
          const w = (v / maxVal) * plotW;
          const y = PAD_TOP + cIdx * rowH + sIdx * (rowH / Math.max(1, projection.Series.length));
          const cat = cats[cIdx] ?? '';
          const h = Math.max(4, rowH / Math.max(1, projection.Series.length) - 4);
          return (
            <g key={`${s.Name}-${cIdx}`}>
              <rect
                x={PAD_LEFT}
                y={y + 2}
                width={Math.max(1, w)}
                height={h}
                fill={GetSeriesColorToken(sIdx)}
                role="button"
                tabIndex={0}
                aria-label={`${cat} ${s.Name}: ${formatChartValue(v, mergedConfig.valueFormat)}`}
                aria-pressed={ActiveSelectedKeys.has(`${s.Name}::${cat}`)}
                onClick={() => handleSegmentClick(cat, s.Name, v)}
                onKeyDown={(e) => activateOnKey(e, cat, s.Name, v)}
              />
              {showLabels && (
                <text x={PAD_LEFT + Math.max(1, w) + 4} y={y + 2 + h / 2 + 3} fontSize={9} fill="var(--mj-display-text-muted)" pointerEvents="none">
                  {formatChartValue(v, mergedConfig.valueFormat)}
                </text>
              )}
            </g>
          );
        }),
      );
    }

    if (chartType === 'line' || chartType === 'area') {
      return projection.Series.map((s, sIdx) => {
        const pts = s.Data.map((v, cIdx) => ({
          X: PAD_LEFT + cIdx * step + step / 2,
          Y: PAD_TOP + plotH - ((v ?? 0) / maxVal) * plotH,
          V: v ?? 0,
        }));
        const linePath = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.X} ${p.Y}`).join(' ');
        const areaPath =
          pts.length > 0
            ? `${linePath} L ${pts[pts.length - 1]!.X} ${PAD_TOP + plotH} L ${pts[0]!.X} ${PAD_TOP + plotH} Z`
            : '';
        return (
          <g key={s.Name}>
            {chartType === 'area' && areaPath && (
              <path d={areaPath} fill={GetSeriesColorToken(sIdx)} fillOpacity={0.2} />
            )}
            <path d={linePath} fill="none" stroke={GetSeriesColorToken(sIdx)} strokeWidth={2.5} />
            {pts.map((p, cIdx) => {
              const cat = cats[cIdx] ?? '';
              return (
                <g key={`${s.Name}-dot-${cIdx}`}>
                  <circle
                    cx={p.X}
                    cy={p.Y}
                    r={4}
                    fill={GetSeriesColorToken(sIdx)}
                    role="button"
                    tabIndex={0}
                    aria-label={`${cat} ${s.Name}: ${formatChartValue(p.V, mergedConfig.valueFormat)}`}
                    aria-pressed={ActiveSelectedKeys.has(`${s.Name}::${cat}`)}
                    onClick={() => handleSegmentClick(cat, s.Name, p.V)}
                    onKeyDown={(e) => activateOnKey(e, cat, s.Name, p.V)}
                  />
                  {showLabels && (
                    <text x={p.X} y={p.Y - 7} textAnchor="middle" fontSize={9} fill="var(--mj-display-text-muted)" pointerEvents="none">
                      {formatChartValue(p.V, mergedConfig.valueFormat)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      });
    }

    return (
      <g>
        {cats.map((cat, cIdx) => {
          let stackY = PAD_TOP + plotH;
          const barSeries = projection.Series.filter((s) => s.SeriesRenderType !== 'line');
          const barW = Math.max(4, (step * 0.72) / (mergedConfig.stacked ? 1 : Math.max(1, barSeries.length)));
          return barSeries.map((s, sIdx) => {
            const v = s.Data[cIdx] ?? 0;
            const h = (v / maxVal) * plotH;
            const x = mergedConfig.stacked
              ? PAD_LEFT + cIdx * step + step * 0.14
              : PAD_LEFT + cIdx * step + step * 0.14 + sIdx * barW;
            const y = mergedConfig.stacked ? stackY - h : PAD_TOP + plotH - h;
            if (mergedConfig.stacked) stackY = y;
            return (
              <g key={`${s.Name}-${cIdx}`}>
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={Math.max(1, h)}
                  fill={GetSeriesColorToken(sIdx)}
                  role="button"
                  tabIndex={0}
                  aria-label={`${cat} ${s.Name}: ${formatChartValue(v, mergedConfig.valueFormat)}`}
                  aria-pressed={ActiveSelectedKeys.has(`${s.Name}::${cat}`)}
                  onMouseEnter={() => setHoveredTip({ Title: `${cat} (${s.Name})`, Value: v })}
                  onMouseLeave={() => setHoveredTip(null)}
                  onClick={() => handleSegmentClick(cat, s.Name, v)}
                  onKeyDown={(e) => activateOnKey(e, cat, s.Name, v)}
                />
                {showLabels && (
                  <text x={x + barW / 2} y={Math.max(12, y - 4)} textAnchor="middle" fontSize={9} fill="var(--mj-display-text-muted)" pointerEvents="none">
                    {formatChartValue(v, mergedConfig.valueFormat)}
                  </text>
                )}
              </g>
            );
          });
        })}
        {projection.Series.filter((s) => s.SeriesRenderType === 'line').map((s) => {
          const linePath = s.Data.map((v, cIdx) => {
            const x = PAD_LEFT + cIdx * step + step / 2;
            const y = PAD_TOP + plotH - ((v ?? 0) / maxVal) * plotH;
            return `${cIdx === 0 ? 'M' : 'L'} ${x} ${y}`;
          }).join(' ');
          return (
            <path key={`combo-${s.Name}`} d={linePath} fill="none" stroke="var(--mj-status-warning)" strokeWidth={2.5} />
          );
        })}
      </g>
    );
  };

  const legendPos = mergedConfig.legendPosition ?? 'bottom';
  const showLegend = legendPos !== 'hidden' && projection.AllSeriesNames.length > 0;
  const isSideLegend = legendPos === 'right';
  const legendNode = showLegend ? (
    <div
      className={`mj-display-legend${isSideLegend ? ' mj-display-legend--side' : ''}`}
      role="group"
      aria-label="Chart legend"
    >
      {projection.AllSeriesNames.map((name, idx) => {
        const isHidden = hiddenSeries.includes(name);
        return (
          <button
            key={name}
            type="button"
            className="mj-display-btn"
            aria-pressed={!isHidden}
            onClick={() => toggleSeries(name)}
            style={{ opacity: isHidden ? 0.45 : 1 }}
          >
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: 2,
                background: GetSeriesColorToken(idx),
              }}
              aria-hidden="true"
            />
            {name}
          </button>
        );
      })}
    </div>
  ) : null;

  const srHeaders = ['Category', ...projection.Series.map((s) => s.Name)];
  const srRows = projection.Categories.map((cat, idx) => [
    cat,
    ...projection.Series.map((s) => s.Data[idx] ?? ''),
  ]);

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      {Data.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <div className={`mj-display-chart-layout${isSideLegend ? ' mj-display-chart-layout--row' : ''}`}>
          <div className="mj-display-svg-stage" style={{ flex: 1, padding: mergedConfig.compactCardMode ? '4px' : undefined }}>
            <svg
              ref={svgRef}
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              style={{ width: `${Math.round(zoomScale * 100)}%`, height: 'auto', display: 'block' }}
              role="group"
              aria-label={`${AriaLabel} (${chartType})`}
            >
              {chartType !== 'pie' && chartType !== 'donut' && (
                <>
                  <line x1={PAD_LEFT} y1={PAD_TOP + plotH} x2={PAD_LEFT + plotW} y2={PAD_TOP + plotH} stroke="var(--mj-display-border-strong)" />
                  <line x1={PAD_LEFT} y1={PAD_TOP} x2={PAD_LEFT} y2={PAD_TOP + plotH} stroke="var(--mj-display-border-strong)" />
                </>
              )}
              {renderChartBody()}
              {chartType !== 'pie' &&
                chartType !== 'donut' &&
                chartType !== 'scatter' &&
                projection.Categories.map((cat, idx) => (
                  <text
                    key={`lbl-${idx}`}
                    x={PAD_LEFT + (plotW / Math.max(1, projection.Categories.length)) * idx + plotW / Math.max(1, projection.Categories.length) / 2}
                    y={SVG_HEIGHT - 16}
                    textAnchor="middle"
                    fontSize={10}
                    fill="var(--mj-display-text-muted)"
                  >
                    {cat.length > 10 ? `${cat.slice(0, 9)}…` : cat}
                  </text>
                ))}
            </svg>
            {hoveredTip && RenderTooltip && (
              <div style={{ position: 'absolute', top: 8, right: 8 }}>
                {RenderTooltip({ Title: hoveredTip.Title, Value: hoveredTip.Value })}
              </div>
            )}
          </div>
          {legendNode}
          <ScreenReaderDataTable Caption={`${AriaLabel} data table`} Headers={srHeaders} Rows={srRows} />
        </div>
      )}
    </div>
  );
});
