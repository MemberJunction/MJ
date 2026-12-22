/**
 * Pure L1R `MapDisplay` widget powered by `SpatialFilterEngine`.
 * Renders an offline-safe, SSR/Next.js-safe interactive equirectangular SVG map
 * supporting `point`, `cluster`, `choropleth`, and `heatmap` modes, geocoding health badge,
 * bounding-box spatial filter, zoom/fit, synchronous cancelable events, and a screen-reader table.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  SpatialFilterEngine,
  type DisplayRecord,
  type MapBoundingBoxFilter,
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
  ReadFieldText,
  ReadFieldValue,
  ResolveDatasetSchema,
  ResolveRecordKey,
  ToFiniteNumber,
} from '../core/record-utils.js';
import { LiveRegion, ScreenReaderDataTable, UseLiveAnnouncement } from '../core/sr-table.js';

const MAP_SOURCE = 'MapDisplay';
const MAP_WIDTH = 720; // Canonical equirectangular SVG width (2:1 aspect ratio)
const MAP_HEIGHT = 360; // Canonical equirectangular SVG height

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
  Record: DisplayRecord;
}

/** Pure L1R `MapDisplay` component powered by L0 `SpatialFilterEngine`. */
export const MapDisplay = forwardRef<DisplayWidgetHandle, MapDisplayProps>(function MapDisplay(props, ref) {
  const {
    Data,
    Schema,
    Config,
    GetRecordKey,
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

  const [zoomScale, setZoomScale] = useState(1);
  const [boundsFilter, setBoundsFilter] = useState<MapBoundingBoxFilter | null>(
    mergedConfig.spatialBoundsFilter ?? null,
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [, setRefreshTick] = useState(0);

  const latField = mergedConfig.latitudeField || resolvedSchema.Fields.find((f) => f.SemanticRole === 'latitude')?.Name || 'Latitude';
  const lngField = mergedConfig.longitudeField || resolvedSchema.Fields.find((f) => f.SemanticRole === 'longitude')?.Name || 'Longitude';
  const labelField = mergedConfig.labelField || resolvedSchema.TitleField || 'Name';

  const mappedPoints = useMemo<MappedPoint[]>(() => {
    const out: MappedPoint[] = [];
    Data.forEach((rec, idx) => {
      const lat = ToFiniteNumber(ReadFieldValue(rec, latField));
      const lng = ToFiniteNumber(ReadFieldValue(rec, lngField));
      if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
      if (boundsFilter && !SpatialFilterEngine.PointInBoundingBox({ Lat: lat, Lng: lng }, boundsFilter)) return;
      out.push({
        Key: ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
        Label: ReadFieldText(rec, labelField, `Point ${idx + 1}`),
        Lat: lat,
        Lng: lng,
        X: ((lng + 180) / 360) * MAP_WIDTH,
        Y: ((90 - lat) / 180) * MAP_HEIGHT,
        Record: rec,
      });
    });
    return out;
  }, [Data, latField, lngField, labelField, boundsFilter, resolvedSchema, GetRecordKey]);

  const health = useMemo(
    () => SpatialFilterEngine.ComputeSpatialHealth(Data.length, mappedPoints.length),
    [Data.length, mappedPoints.length],
  );

  const selectPoint = useCallback(
    (pt: MappedPoint) => {
      const before = new BeforeMapPointSelectEventArgs(MAP_SOURCE, pt.Key, pt.Lat, pt.Lng, pt.Record);
      OnBeforeMapPointSelect?.(before);
      if (before.Cancel) return;
      setSelectedKey(pt.Key);
      OnAfterMapPointSelect?.(new AfterMapPointSelectEventArgs(MAP_SOURCE, pt.Key, pt.Record));
      Announce(`Selected ${pt.Label} at ${pt.Lat.toFixed(2)}, ${pt.Lng.toFixed(2)}`);
    },
    [OnBeforeMapPointSelect, OnAfterMapPointSelect, Announce],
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
      SelectItems: (keys) => setSelectedKey(keys[0] ?? null),
      ClearSelection: () => setSelectedKey(null),
      ExpandAll: () => undefined,
      CollapseAll: () => undefined,
      Export: handleExport,
      GetState: () => ({ ZoomScale: zoomScale, BoundsFilter: boundsFilter, SelectedKey: selectedKey }),
      ApplyState: (state) => {
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 1, 4));
        if (state['BoundsFilter'] !== undefined) setBoundsFilter(state['BoundsFilter'] as MapBoundingBoxFilter | null);
        OnStateChange?.(new DisplayStateChangeEventArgs(MAP_SOURCE, state));
      },
    }),
    [updateBounds, handleExport, zoomScale, boundsFilter, selectedKey, OnStateChange],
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
          <span className="mj-display-badge">{mergedConfig.renderMode ?? 'point'}</span>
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
              role="img"
              aria-label={`${AriaLabel} with ${mappedPoints.length} points`}
            >
              {/* Subtle graticule grid lines */}
              {[-60, -30, 0, 30, 60].map((lat) => {
                const y = ((90 - lat) / 180) * MAP_HEIGHT;
                return <line key={`lat-${lat}`} x1={0} y1={y} x2={MAP_WIDTH} y2={y} stroke="var(--mj-display-border)" strokeDasharray="3 3" />;
              })}
              {[-120, -60, 0, 60, 120].map((lng) => {
                const x = ((lng + 180) / 360) * MAP_WIDTH;
                return <line key={`lng-${lng}`} x1={x} y1={0} x2={x} y2={MAP_HEIGHT} stroke="var(--mj-display-border)" strokeDasharray="3 3" />;
              })}

              {mappedPoints.map((pt) => {
                const isSelected = selectedKey === pt.Key;
                const radius = mergedConfig.renderMode === 'heatmap' ? 14 : mergedConfig.clusterEnabled ? 9 : isSelected ? 8 : 6;
                return (
                  <circle
                    key={pt.Key}
                    cx={pt.X}
                    cy={pt.Y}
                    r={radius}
                    fill="var(--mj-display-map-pin-bg)"
                    fillOpacity={mergedConfig.renderMode === 'heatmap' ? 0.45 : 0.9}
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
            Headers={['Label', 'Latitude', 'Longitude']}
            Rows={mappedPoints.map((p) => [p.Label, p.Lat.toFixed(4), p.Lng.toFixed(4)])}
          />
        </>
      )}
    </div>
  );
});
