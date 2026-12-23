/**
 * Pure L1R `MapDisplay` widget powered by `SpatialFilterEngine`.
 * Renders an offline-safe, SSR/Next.js-safe interactive equirectangular SVG map
 * supporting distinct `point`, `cluster`, `choropleth`, and `heatmap` render modes,
 * `colorByField`, `metricField`, `regionField`, geocoding health badge, bounding-box
 * spatial filter, zoom/fit, synchronous cancelable events, and a screen-reader table.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  SpatialFilterEngine,
  type DisplayRecord,
  type MapBoundingBoxFilter,
  type MapViewRenderMode,
  type MapViewConfigSpec,
} from '@memberjunction/display-core';
import { DEFAULT_MAP_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterExportEventArgs,
  AfterMapPointSelectEventArgs,
  BeforeBoundsChangeEventArgs,
  BeforeExportEventArgs,
  BeforeMapPointSelectEventArgs,
  DisplayStateChangeEventArgs,
  type DisplayExportFormat,
} from '../core/events.js';
import { ExportDataset } from '../core/export-utils.js';
import type { CommonDisplayWidgetProps, DisplayWidgetHandle } from '../core/handle.js';
import {
  ClampNumber,
  GetSeriesColorToken,
  ReadFieldText,
  ReadFieldValue,
  ResolveDatasetSchema,
  ResolveRecordKey,
  ToFiniteNumber,
} from '../core/record-utils.js';
import { UseSelectionController } from '../core/selection.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const MAP_SOURCE = 'MapDisplay';
const MAP_WIDTH = 720; // Canonical equirectangular SVG width (2:1 aspect ratio)
const MAP_HEIGHT = 360; // Canonical equirectangular SVG height
const CLUSTER_GRID_PX = 48; // Spatial grid cell size for clustering nearby points

/** Props for the pure L1R `MapDisplay` widget. */
export interface MapDisplayProps extends CommonDisplayWidgetProps {
  Config?: MapViewConfigSpec;
  OnBeforeMapPointSelect?: (args: BeforeMapPointSelectEventArgs) => void;
  OnAfterMapPointSelect?: (args: AfterMapPointSelectEventArgs) => void;
  OnBeforeBoundsChange?: (args: BeforeBoundsChangeEventArgs) => void;
}

interface MappedPoint {
  Key: string;
  Label: string;
  Lat: number;
  Lng: number;
  X: number;
  Y: number;
  Metric: number;
  ColorKey: string;
  Region: string;
  Record: DisplayRecord;
}

interface MapClusterBucket {
  Key: string;
  X: number;
  Y: number;
  Lat: number;
  Lng: number;
  Points: MappedPoint[];
  MetricSum: number;
}

interface MapRegionBucket {
  Region: string;
  X: number;
  Y: number;
  Count: number;
  MetricSum: number;
  Points: MappedPoint[];
}

/** Pure L1R `MapDisplay` component powered by L0 `SpatialFilterEngine`. */
export const MapDisplay = forwardRef<DisplayWidgetHandle, MapDisplayProps>(function MapDisplay(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
    SelectedKeys,
    RenderEmpty,
    EmptyLabel = 'No mappable coordinates found.',
    AriaLabel = 'Map display',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeMapPointSelect,
    OnAfterMapPointSelect,
    OnBeforeBoundsChange,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<MapViewConfigSpec>(
    () => ({ ...DEFAULT_MAP_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    MAP_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const initialZoom =
    typeof mergedConfig.displayState?.['ZoomScale'] === 'number'
      ? ClampNumber(mergedConfig.displayState['ZoomScale'], 1, 4)
      : 1;
  const [renderMode, setRenderMode] = useState<MapViewRenderMode>(
    mergedConfig.clusterEnabled && mergedConfig.renderMode === 'point'
      ? 'cluster'
      : (mergedConfig.renderMode ?? 'point'),
  );
  const [zoomScale, setZoomScale] = useState(initialZoom);
  const [boundsFilter, setBoundsFilter] = useState<MapBoundingBoxFilter | null>(
    mergedConfig.spatialBoundsFilter ?? null,
  );
  const [, setRefreshTick] = useState(0);

  const selectedKey = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);

  const latField = mergedConfig.latitudeField || resolvedSchema.Fields.find((f) => f.SemanticRole === 'latitude')?.Name || 'Latitude';
  const lngField = mergedConfig.longitudeField || resolvedSchema.Fields.find((f) => f.SemanticRole === 'longitude')?.Name || 'Longitude';
  const labelField = mergedConfig.labelField || resolvedSchema.TitleField || 'Name';
  const regionField = mergedConfig.regionField || resolvedSchema.Fields.find((f) => f.SemanticRole === 'region')?.Name || 'Region';
  const metricField = mergedConfig.metricField || '';
  const colorByField = mergedConfig.colorByField || '';

  const mappedPoints = useMemo<MappedPoint[]>(() => {
    const out: MappedPoint[] = [];
    Data.forEach((rec, idx) => {
      const lat = ToFiniteNumber(ReadFieldValue(rec, latField));
      const lng = ToFiniteNumber(ReadFieldValue(rec, lngField));
      if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
      if (boundsFilter && !SpatialFilterEngine.PointInBoundingBox({ Lat: lat, Lng: lng }, boundsFilter)) return;
      const metric = metricField ? (ToFiniteNumber(ReadFieldValue(rec, metricField)) ?? 1) : 1;
      out.push({
        Key: ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
        Label: ReadFieldText(rec, labelField, `Point ${idx + 1}`),
        Lat: lat,
        Lng: lng,
        X: ((lng + 180) / 360) * MAP_WIDTH,
        Y: ((90 - lat) / 180) * MAP_HEIGHT,
        Metric: Math.max(0, metric),
        ColorKey: colorByField ? ReadFieldText(rec, colorByField, 'Default') : 'Default',
        Region: ReadFieldText(rec, regionField, 'Global'),
        Record: rec,
      });
    });
    return out;
  }, [Data, latField, lngField, labelField, regionField, metricField, colorByField, boundsFilter, resolvedSchema, GetRecordKey]);

  const colorKeyIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (const pt of mappedPoints) {
      if (!map.has(pt.ColorKey)) map.set(pt.ColorKey, map.size);
    }
    return map;
  }, [mappedPoints]);

  const maxMetric = useMemo(
    () => Math.max(1, ...mappedPoints.map((p) => p.Metric)),
    [mappedPoints],
  );

  const clusters = useMemo<MapClusterBucket[]>(() => {
    if (renderMode !== 'cluster') return [];
    const cellSize = CLUSTER_GRID_PX / Math.max(1, zoomScale);
    const buckets = new Map<string, MappedPoint[]>();
    for (const pt of mappedPoints) {
      const gx = Math.floor(pt.X / cellSize);
      const gy = Math.floor(pt.Y / cellSize);
      const key = `${gx}:${gy}`;
      const list = buckets.get(key) ?? [];
      list.push(pt);
      buckets.set(key, list);
    }
    return Array.from(buckets.entries()).map(([key, pts]) => {
      const avgX = pts.reduce((a, p) => a + p.X, 0) / pts.length;
      const avgY = pts.reduce((a, p) => a + p.Y, 0) / pts.length;
      const avgLat = pts.reduce((a, p) => a + p.Lat, 0) / pts.length;
      const avgLng = pts.reduce((a, p) => a + p.Lng, 0) / pts.length;
      const metricSum = pts.reduce((a, p) => a + p.Metric, 0);
      return { Key: `cluster-${key}`, X: avgX, Y: avgY, Lat: avgLat, Lng: avgLng, Points: pts, MetricSum: metricSum };
    });
  }, [renderMode, mappedPoints, zoomScale]);

  const regions = useMemo<MapRegionBucket[]>(() => {
    if (renderMode !== 'choropleth') return [];
    const buckets = new Map<string, MappedPoint[]>();
    for (const pt of mappedPoints) {
      const list = buckets.get(pt.Region) ?? [];
      list.push(pt);
      buckets.set(pt.Region, list);
    }
    return Array.from(buckets.entries()).map(([region, pts]) => ({
      Region: region,
      X: pts.reduce((a, p) => a + p.X, 0) / pts.length,
      Y: pts.reduce((a, p) => a + p.Y, 0) / pts.length,
      Count: pts.length,
      MetricSum: pts.reduce((a, p) => a + p.Metric, 0),
      Points: pts,
    }));
  }, [renderMode, mappedPoints]);

  const maxRegionMetric = useMemo(
    () => Math.max(1, ...regions.map((r) => r.MetricSum)),
    [regions],
  );

  const health = useMemo(
    () => SpatialFilterEngine.ComputeSpatialHealth(Data.length, mappedPoints.length),
    [Data.length, mappedPoints.length],
  );

  const selectPoint = useCallback(
    (pt: MappedPoint) => {
      const before = new BeforeMapPointSelectEventArgs(MAP_SOURCE, pt.Key, pt.Lat, pt.Lng, pt.Record);
      OnBeforeMapPointSelect?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([pt.Key])) return;
      OnAfterMapPointSelect?.(new AfterMapPointSelectEventArgs(MAP_SOURCE, pt.Key, pt.Record));
      Announce(`Selected ${pt.Label} at ${pt.Lat.toFixed(2)}, ${pt.Lng.toFixed(2)}`);
    },
    [OnBeforeMapPointSelect, CommitSelection, OnAfterMapPointSelect, Announce],
  );

  const updateBounds = useCallback(
    (nextBounds: MapBoundingBoxFilter | null) => {
      const before = new BeforeBoundsChangeEventArgs(MAP_SOURCE, nextBounds);
      OnBeforeBoundsChange?.(before);
      if (before.Cancel) return;
      setBoundsFilter(nextBounds);
      Announce(nextBounds ? 'Applied spatial bounding box filter' : 'Cleared spatial filter');
    },
    [OnBeforeBoundsChange, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(MAP_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name), svgRef.current);
      OnAfterExport?.(new AfterExportEventArgs(MAP_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => { setZoomScale(1); updateBounds(null); },
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.25).toFixed(2)), 1, 4)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.25).toFixed(2)), 1, 4)),
      SelectItems: (keys) => { CommitSelection(keys.slice(0, 1)); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setRenderMode('point'),
      CollapseAll: () => setRenderMode('cluster'),
      Export: handleExport,
      GetState: () => ({ ZoomScale: zoomScale, BoundsFilter: boundsFilter, SelectedKey: selectedKey, RenderMode: renderMode }),
      ApplyState: (state) => {
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 1, 4));
        if (state['BoundsFilter'] !== undefined) setBoundsFilter(state['BoundsFilter'] as MapBoundingBoxFilter | null);
        if (state['RenderMode'] === 'point' || state['RenderMode'] === 'cluster' || state['RenderMode'] === 'choropleth' || state['RenderMode'] === 'heatmap') {
          setRenderMode(state['RenderMode']);
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(MAP_SOURCE, state));
      },
    }),
    [updateBounds, CommitSelection, handleExport, zoomScale, boundsFilter, selectedKey, renderMode, OnStateChange],
  );

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      <div className="mj-display-toolbar" role="toolbar" aria-label={`${AriaLabel} controls`}>
        <div className="mj-display-toolbar-group">
          {mergedConfig.showUnmappedIndicator !== false && (
            <span className="mj-display-badge">
              {health.MappedCount}/{health.TotalRecords} mapped ({health.MappedPercent}%)
            </span>
          )}
          <span className="mj-display-badge">{renderMode}</span>
        </div>
        <div className="mj-display-toolbar-group">
          <button type="button" className="mj-display-btn" onClick={() => setZoomScale((z) => ClampNumber(z + 0.25, 1, 4))}>
            +
          </button>
          <button type="button" className="mj-display-btn" onClick={() => setZoomScale((z) => ClampNumber(z - 0.25, 1, 4))}>
            −
          </button>
          {boundsFilter && (
            <button type="button" className="mj-display-btn" onClick={() => updateBounds(null)}>
              Reset Bounds
            </button>
          )}
        </div>
      </div>

      {mappedPoints.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-display-svg-stage">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
              style={{
                width: `${Math.round(zoomScale * 100)}%`,
                height: 'auto',
                display: 'block',
                background: 'var(--mj-display-bg-subtle)',
              }}
              role="group"
              aria-label={`${AriaLabel} (${renderMode}) with ${mappedPoints.length} points`}
            >
              {[-60, -30, 0, 30, 60].map((lat) => {
                const y = ((90 - lat) / 180) * MAP_HEIGHT;
                return <line key={`lat-${lat}`} x1={0} y1={y} x2={MAP_WIDTH} y2={y} stroke="var(--mj-display-border)" strokeDasharray="3 3" />;
              })}
              {[-120, -60, 0, 60, 120].map((lng) => {
                const x = ((lng + 180) / 360) * MAP_WIDTH;
                return <line key={`lng-${lng}`} x1={x} y1={0} x2={x} y2={MAP_HEIGHT} stroke="var(--mj-display-border)" strokeDasharray="3 3" />;
              })}

              {renderMode === 'cluster' &&
                clusters.map((cluster) => {
                  const firstPt = cluster.Points[0]!;
                  const isMulti = cluster.Points.length > 1;
                  const radius = isMulti ? ClampNumber(11 + Math.sqrt(cluster.Points.length) * 4, 12, 30) : 6;
                  const isSelected = selectedKey === firstPt.Key;
                  return (
                    <g
                      key={cluster.Key}
                      data-map-cluster={isMulti ? 'true' : 'false'}
                      role="button"
                      tabIndex={0}
                      aria-label={
                        isMulti
                          ? `Cluster of ${cluster.Points.length} points near ${cluster.Lat.toFixed(1)}, ${cluster.Lng.toFixed(1)}`
                          : `${firstPt.Label} (${firstPt.Lat.toFixed(2)}, ${firstPt.Lng.toFixed(2)})`
                      }
                      onClick={() => selectPoint(firstPt)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectPoint(firstPt);
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <circle
                        cx={cluster.X}
                        cy={cluster.Y}
                        r={radius}
                        fill={isMulti ? 'var(--mj-display-accent)' : 'var(--mj-display-map-pin-bg)'}
                        fillOpacity={isMulti ? 0.85 : 0.9}
                        stroke={isSelected ? 'var(--mj-text-primary)' : 'var(--mj-display-bg)'}
                        strokeWidth={isSelected ? 2.5 : 1.5}
                      />
                      {isMulti && (
                        <text x={cluster.X} y={cluster.Y + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="var(--mj-text-inverse)">
                          {cluster.Points.length}
                        </text>
                      )}
                    </g>
                  );
                })}

              {renderMode === 'choropleth' &&
                regions.map((reg) => {
                  const intensity = Math.round(25 + (reg.MetricSum / maxRegionMetric) * 65);
                  const w = 72;
                  const h = 42;
                  const firstPt = reg.Points[0]!;
                  const isSelected = selectedKey === firstPt.Key;
                  return (
                    <g
                      key={`reg-${reg.Region}`}
                      data-map-region={reg.Region}
                      role="button"
                      tabIndex={0}
                      aria-label={`Region ${reg.Region}: ${reg.Count} records, total ${reg.MetricSum}`}
                      onClick={() => selectPoint(firstPt)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectPoint(firstPt);
                        }
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={reg.X - w / 2}
                        y={reg.Y - h / 2}
                        width={w}
                        height={h}
                        rx={8}
                        fill={`color-mix(in srgb, var(--mj-display-map-pin-bg) ${intensity}%, var(--mj-bg-surface))`}
                        stroke={isSelected ? 'var(--mj-text-primary)' : 'var(--mj-display-border-strong)'}
                        strokeWidth={isSelected ? 2.5 : 1.5}
                      />
                      <text x={reg.X} y={reg.Y - 2} textAnchor="middle" fontSize={10} fontWeight={600} fill="var(--mj-display-text)">
                        {reg.Region}
                      </text>
                      <text x={reg.X} y={reg.Y + 12} textAnchor="middle" fontSize={9} fill="var(--mj-display-text-muted)">
                        {reg.Count} ({reg.MetricSum})
                      </text>
                    </g>
                  );
                })}

              {(renderMode === 'point' || renderMode === 'heatmap') &&
                mappedPoints.map((pt) => {
                  const isSelected = selectedKey === pt.Key;
                  const metricScale = metricField ? pt.Metric / maxMetric : 0.5;
                  const radius =
                    renderMode === 'heatmap'
                      ? Math.round(12 + metricScale * 18)
                      : metricField
                        ? Math.round(5 + metricScale * 7)
                        : isSelected
                          ? 8
                          : 6;
                  const colorIdx = colorKeyIndex.get(pt.ColorKey) ?? 0;
                  const fill = colorByField ? GetSeriesColorToken(colorIdx) : 'var(--mj-display-map-pin-bg)';
                  return (
                    <circle
                      key={pt.Key}
                      cx={pt.X}
                      cy={pt.Y}
                      r={radius}
                      fill={fill}
                      fillOpacity={renderMode === 'heatmap' ? 0.35 + metricScale * 0.35 : 0.9}
                      stroke={isSelected ? 'var(--mj-text-primary)' : 'var(--mj-display-bg)'}
                      strokeWidth={isSelected ? 2.5 : 1.5}
                      role="button"
                      tabIndex={0}
                      aria-label={`${pt.Label} (${pt.Lat.toFixed(2)}, ${pt.Lng.toFixed(2)})`}
                      onClick={() => selectPoint(pt)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectPoint(pt);
                        }
                      }}
                    />
                  );
                })}
            </svg>
          </div>
          <ScreenReaderDataTable
            Caption={`${AriaLabel} coordinates table`}
            Headers={['Label', 'Region', 'Latitude', 'Longitude']}
            Rows={mappedPoints.map((p) => [p.Label, p.Region, p.Lat.toFixed(4), p.Lng.toFixed(4)])}
          />
        </>
      )}
    </div>
  );
});
