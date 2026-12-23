/**
 * Pure L1R `ClusterScatter` widget powered by `ClusterGeometryEngine`.
 * Renders convex hulls, 2-sigma outlier callouts, semantic cluster labels, k-NN neighbor
 * highlighting on select, legend filtering, custom card/tooltip slots (zero `<mj-entity-card>`),
 * synchronous cancelable events, and a screen-reader `<table>` alternative.
 */

import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ClusterGeometryEngine,
  type ClusterPoint2D,
  type ClusterViewConfigSpec,
  type DisplayRecord,
} from '@memberjunction/display-core';
import { DEFAULT_CLUSTER_CONFIG } from '../core/descriptor-registry.js';
import {
  AfterClusterPointSelectEventArgs,
  AfterExportEventArgs,
  BeforeClusterFilterEventArgs,
  BeforeClusterPointSelectEventArgs,
  BeforeExportEventArgs,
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

const CLUSTER_SOURCE = 'ClusterScatter';
const CANVAS_WIDTH = 640; // Canonical scatter SVG width
const CANVAS_HEIGHT = 360; // Canonical scatter SVG height
const PAD = 36; // Padding around projected points

/** Props for the pure L1R `ClusterScatter` widget. */
export interface ClusterScatterProps extends CommonDisplayWidgetProps {
  Config?: ClusterViewConfigSpec;
  XField?: string;
  YField?: string;
  ClusterIdField?: string;
  RenderCard?: (record: DisplayRecord, pointId: string, clusterId: number) => ReactNode;
  OnBeforeClusterPointSelect?: (args: BeforeClusterPointSelectEventArgs) => void;
  OnAfterClusterPointSelect?: (args: AfterClusterPointSelectEventArgs) => void;
  OnBeforeClusterFilter?: (args: BeforeClusterFilterEventArgs) => void;
}

/** Pure L1R `ClusterScatter` component powered by L0 `ClusterGeometryEngine`. */
export const ClusterScatter = forwardRef<DisplayWidgetHandle, ClusterScatterProps>(function ClusterScatter(props, ref) {
  const {
    Data,
    Schema,
    Config,
    SelectedKeys,
    XField = 'X',
    YField = 'Y',
    ClusterIdField = 'ClusterId',
    GetRecordKey,
    RenderCard,
    RenderEmpty,
    EmptyLabel = 'No clustered points to display.',
    AriaLabel = 'Cluster scatter plot',
    ClassName,
    Style,
    Id,
    TestId,
    OnBeforeClusterPointSelect,
    OnAfterClusterPointSelect,
    OnBeforeClusterFilter,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
    OnBeforeExport,
    OnAfterExport,
    OnStateChange,
    OnAnnouncement,
  } = props;

  const mergedConfig = useMemo<ClusterViewConfigSpec>(
    () => ({ ...DEFAULT_CLUSTER_CONFIG, ...(Config ?? {}) }),
    [Config],
  );
  const resolvedSchema = useMemo(() => ResolveDatasetSchema(Data, Schema), [Data, Schema]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const { Announcement, Announce } = UseLiveAnnouncement(OnAnnouncement);
  const { ActiveSelectedKeys, CommitSelection } = UseSelectionController(
    CLUSTER_SOURCE,
    SelectedKeys,
    OnBeforeSelectionChange,
    OnAfterSelectionChange,
  );

  const [activeClusterFilter, setActiveClusterFilter] = useState<number | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [, setRefreshTick] = useState(0);
  const selectedId = useMemo(() => Array.from(ActiveSelectedKeys)[0] ?? null, [ActiveSelectedKeys]);

  const rawPoints = useMemo<Array<ClusterPoint2D & { Label: string; Record: DisplayRecord }>>(() => {
    const out: Array<ClusterPoint2D & { Label: string; Record: DisplayRecord }> = [];
    const maxCount = mergedConfig.maxRecords && mergedConfig.maxRecords > 0 ? mergedConfig.maxRecords : Data.length;
    Data.slice(0, maxCount).forEach((rec, idx) => {
      const x = ToFiniteNumber(ReadFieldValue(rec, XField)) ?? idx;
      const y = ToFiniteNumber(ReadFieldValue(rec, YField)) ?? (idx % 3) * 10;
      const clusterRaw = ToFiniteNumber(ReadFieldValue(rec, ClusterIdField));
      const clusterId = clusterRaw !== null ? Math.floor(clusterRaw) : idx % Math.max(1, mergedConfig.k ?? 3);
      out.push({
        Id: ResolveRecordKey(rec, idx, resolvedSchema, GetRecordKey),
        X: x,
        Y: y,
        ClusterId: clusterId,
        Label: ReadFieldText(rec, resolvedSchema.TitleField ?? 'Name', `Point ${idx + 1}`),
        Record: rec,
      });
    });
    return out;
  }, [Data, XField, YField, ClusterIdField, mergedConfig.k, resolvedSchema, GetRecordKey]);

  const filteredPoints = useMemo(
    () => (activeClusterFilter === null ? rawPoints : rawPoints.filter((p) => p.ClusterId === activeClusterFilter)),
    [rawPoints, activeClusterFilter],
  );

  const hulls = useMemo(() => ClusterGeometryEngine.ComputeClusterHulls(filteredPoints), [filteredPoints]);
  const outlierSet = useMemo(() => new Set(hulls.flatMap((h) => h.OutlierIds)), [hulls]);
  const nearestNeighbors = useMemo(
    () => (selectedId ? ClusterGeometryEngine.FindNearestNeighbors(filteredPoints, selectedId, 5) : []),
    [filteredPoints, selectedId],
  );
  const neighborSet = useMemo(() => new Set(nearestNeighbors.map((n) => n.Id)), [nearestNeighbors]);

  const labelByCluster = useMemo(() => {
    const map = new Map<number, string>();
    for (const entry of mergedConfig.cachedLabels?.labels ?? []) {
      map.set(entry.clusterId, entry.label);
    }
    return map;
  }, [mergedConfig.cachedLabels]);

  const bounds = useMemo(() => {
    const xs = rawPoints.map((p) => p.X);
    const ys = rawPoints.map((p) => p.Y);
    return {
      MinX: Math.min(0, ...xs),
      MaxX: Math.max(1, ...xs),
      MinY: Math.min(0, ...ys),
      MaxY: Math.max(1, ...ys),
    };
  }, [rawPoints]);

  const sx = (x: number) => PAD + ((x - bounds.MinX) / Math.max(1e-9, bounds.MaxX - bounds.MinX)) * (CANVAS_WIDTH - PAD * 2);
  const sy = (y: number) => CANVAS_HEIGHT - PAD - ((y - bounds.MinY) / Math.max(1e-9, bounds.MaxY - bounds.MinY)) * (CANVAS_HEIGHT - PAD * 2);

  const selectPoint = useCallback(
    (pt: ClusterPoint2D & { Label: string; Record: DisplayRecord }) => {
      const before = new BeforeClusterPointSelectEventArgs(CLUSTER_SOURCE, pt.Id, pt.ClusterId, pt.Record);
      OnBeforeClusterPointSelect?.(before);
      if (before.Cancel) return;
      if (!CommitSelection([pt.Id])) return;
      const neighbors = ClusterGeometryEngine.FindNearestNeighbors(filteredPoints, pt.Id, 5).map((n) => n.Id);
      OnAfterClusterPointSelect?.(new AfterClusterPointSelectEventArgs(CLUSTER_SOURCE, pt.Id, pt.ClusterId, neighbors));
      Announce(`Selected ${pt.Label} in cluster ${pt.ClusterId}. ${neighbors.length} nearest neighbors highlighted.`);
    },
    [filteredPoints, OnBeforeClusterPointSelect, CommitSelection, OnAfterClusterPointSelect, Announce],
  );

  const toggleClusterFilter = useCallback(
    (clusterId: number | null) => {
      const next = activeClusterFilter === clusterId ? null : clusterId;
      const before = new BeforeClusterFilterEventArgs(CLUSTER_SOURCE, next);
      OnBeforeClusterFilter?.(before);
      if (before.Cancel) return;
      setActiveClusterFilter(next);
      Announce(next === null ? 'Showing all clusters' : `Filtered to cluster ${next}`);
    },
    [activeClusterFilter, OnBeforeClusterFilter, Announce],
  );

  const handleExport = useCallback(
    (format: DisplayExportFormat): string => {
      const before = new BeforeExportEventArgs(CLUSTER_SOURCE, format);
      OnBeforeExport?.(before);
      if (before.Cancel) return '';
      const payload = ExportDataset(format, Data, resolvedSchema.Fields.map((f) => f.Name), svgRef.current);
      OnAfterExport?.(new AfterExportEventArgs(CLUSTER_SOURCE, format, payload));
      return payload;
    },
    [Data, resolvedSchema.Fields, OnBeforeExport, OnAfterExport],
  );

  useImperativeHandle(
    ref,
    () => ({
      Refresh: () => setRefreshTick((t) => t + 1),
      FitToView: () => setZoomScale(1),
      ZoomIn: () => setZoomScale((z) => ClampNumber(Number((z + 0.2).toFixed(2)), 0.75, 3)),
      ZoomOut: () => setZoomScale((z) => ClampNumber(Number((z - 0.2).toFixed(2)), 0.75, 3)),
      SelectItems: (keys) => { CommitSelection(keys.slice(0, 1)); },
      ClearSelection: () => { CommitSelection([]); },
      ExpandAll: () => setActiveClusterFilter(null),
      CollapseAll: () => setActiveClusterFilter(hulls[0]?.ClusterId ?? null),
      Export: handleExport,
      GetState: () => ({ SelectedId: selectedId, ActiveClusterFilter: activeClusterFilter, ZoomScale: zoomScale }),
      ApplyState: (state) => {
        if (typeof state['ZoomScale'] === 'number') setZoomScale(ClampNumber(state['ZoomScale'], 0.75, 3));
        if (state['ActiveClusterFilter'] === null || typeof state['ActiveClusterFilter'] === 'number') {
          setActiveClusterFilter(state['ActiveClusterFilter']);
        }
        OnStateChange?.(new DisplayStateChangeEventArgs(CLUSTER_SOURCE, state));
      },
    }),
    [CommitSelection, hulls, handleExport, selectedId, activeClusterFilter, zoomScale, OnStateChange],
  );

  const selectedPoint = filteredPoints.find((p) => p.Id === selectedId) ?? null;

  return (
    <div id={Id} data-testid={TestId} className={`mj-display-root${ClassName ? ` ${ClassName}` : ''}`} style={Style}>
      <LiveRegion Message={Announcement} />
      {rawPoints.length === 0 ? (
        RenderEmpty ? RenderEmpty() : <div className="mj-display-empty">{EmptyLabel}</div>
      ) : (
        <>
          <div className="mj-display-svg-stage">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
              style={{ width: `${Math.round(zoomScale * 100)}%`, height: 'auto', display: 'block' }}
              role="group"
              aria-label={`${AriaLabel} with ${filteredPoints.length} points across ${hulls.length} clusters`}
            >
              {/* Convex hulls */}
              {mergedConfig.showConvexHulls !== false &&
                hulls.map((hull) => {
                  if (hull.HullVertices.length < 3) return null;
                  const pointsAttr = hull.HullVertices.map((v) => `${sx(v.X)},${sy(v.Y)}`).join(' ');
                  return (
                    <polygon
                      key={`hull-${hull.ClusterId}`}
                      points={pointsAttr}
                      fill="var(--mj-display-cluster-hull-fill)"
                      stroke={GetSeriesColorToken(hull.ClusterId)}
                      strokeWidth={1.5}
                      strokeOpacity={0.6}
                    />
                  );
                })}

              {/* Semantic cluster centroid labels */}
              {mergedConfig.nameClusters !== false &&
                mergedConfig.showSemanticLabels !== false &&
                hulls.map((hull) => (
                  <text
                    key={`clbl-${hull.ClusterId}`}
                    x={sx(hull.Centroid.X)}
                    y={sy(hull.Centroid.Y) - 10}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={600}
                    fill="var(--mj-display-text)"
                  >
                    {labelByCluster.get(hull.ClusterId) ?? `Cluster ${hull.ClusterId}`}
                  </text>
                ))}

              {/* Points */}
              {filteredPoints.map((pt, ptIdx) => {
                const isSelected = selectedId === pt.Id;
                const isNeighbor = neighborSet.has(pt.Id);
                const isOutlier = mergedConfig.showOutlierCallouts !== false && outlierSet.has(pt.Id);
                const pointFill =
                  mergedConfig.colorBy === 'entity'
                    ? GetSeriesColorToken(ptIdx)
                    : GetSeriesColorToken(pt.ClusterId);
                return (
                  <circle
                    key={pt.Id}
                    cx={sx(pt.X)}
                    cy={sy(pt.Y)}
                    r={isSelected ? 8 : isNeighbor ? 6.5 : 5}
                    fill={pointFill}
                    stroke={
                      isOutlier
                        ? 'var(--mj-status-warning)'
                        : isSelected
                          ? 'var(--mj-text-primary)'
                          : 'var(--mj-display-bg)'
                    }
                    strokeWidth={isOutlier || isSelected ? 2.5 : 1}
                    role="button"
                    tabIndex={0}
                    aria-label={`${pt.Label}, cluster ${pt.ClusterId}${isOutlier ? ', outlier' : ''}`}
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

          {selectedPoint && RenderCard && (
            <div style={{ padding: '8px 12px', borderTop: '1px solid var(--mj-display-border)' }}>
              {RenderCard(selectedPoint.Record, selectedPoint.Id, selectedPoint.ClusterId)}
            </div>
          )}

          <div className="mj-display-legend" role="group" aria-label="Cluster filter legend">
            {hulls.map((hull) => (
              <button
                key={`lg-${hull.ClusterId}`}
                type="button"
                className="mj-display-btn"
                aria-pressed={activeClusterFilter === hull.ClusterId}
                onClick={() => toggleClusterFilter(hull.ClusterId)}
              >
                {labelByCluster.get(hull.ClusterId) ?? `Cluster ${hull.ClusterId}`} ({hull.PointCount})
              </button>
            ))}
          </div>

          <ScreenReaderDataTable
            Caption={`${AriaLabel} points table`}
            Headers={['Label', 'Cluster', XField, YField, 'Outlier']}
            Rows={filteredPoints.map((p) => [p.Label, p.ClusterId, p.X, p.Y, outlierSet.has(p.Id) ? 'Yes' : 'No'])}
          />
        </>
      )}
    </div>
  );
});
