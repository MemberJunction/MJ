/**
 * Pure L1 Vanilla DOM Cluster Scatter Controller (`MJClusterScatterController`).
 * Wraps L0 `ClusterGeometryEngine` rendering SVG scatter plots with convex hulls,
 * cluster centroids, 2-sigma outlier callouts, k-NN similarity highlights,
 * custom cluster card slot, and mandatory screen-reader `<table>` fallback.
 */

import {
  ClusterGeometryEngine,
  type ClusterHullSummary,
  type ClusterPoint2D,
} from '../engines/cluster-geometry.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { ClusterViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
  type DisplaySlotHooks,
} from './dom-controller-base.js';
import {
  AfterClusterSelectEventArgs,
  BeforeClusterSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Optional cluster scatter DOM mount slots. */
export interface ClusterScatterSlotHooks extends DisplaySlotHooks {
  RenderClusterCard?: (container: HTMLElement, record: DisplayRecord, clusterId: number) => void;
}

/** Persisted cluster scatter state. */
export interface ClusterScatterControllerState extends BaseDisplayControllerState<ClusterViewConfigSpec> {
  selectedClusterId: number | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Cluster scatter event map. */
export interface ClusterScatterEventMap extends BaseDisplayEventMap<ClusterScatterControllerState> {
  BeforeClusterSelect: BeforeClusterSelectEventArgs;
  AfterClusterSelect: AfterClusterSelectEventArgs;
}

/** Construction options for {@link MJClusterScatterController}. */
export interface MJClusterScatterControllerOptions extends BaseDisplayControllerOptions<ClusterViewConfigSpec> {
  XField?: string;
  YField?: string;
  ClusterIdField?: string;
  Slots?: Partial<ClusterScatterSlotHooks>;
}

const SCATTER_W = 640; // Default scatter SVG viewBox width
const SCATTER_H = 380; // Default scatter SVG viewBox height
const SCATTER_PAD = 36; // Breathing margin around hulls and outlier labels
const CLUSTER_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
];

const DEFAULT_CLUSTER_CONFIG: ClusterViewConfigSpec = {
  algorithm: 'kmeans',
  k: 3,
  dimensions: 2,
  showConvexHulls: true,
  showOutlierCallouts: true,
  showSemanticLabels: true,
};

/** Pure L1 vanilla DOM Cluster Scatter controller. */
export class MJClusterScatterController extends BaseDisplayController<
  ClusterViewConfigSpec,
  ClusterScatterControllerState,
  ClusterScatterEventMap
> {
  public readonly Modality = 'Cluster';
  private readonly xField: string;
  private readonly yField: string;
  private readonly clusterIdField: string;
  private readonly clusterSlots: Partial<ClusterScatterSlotHooks>;
  private selectedClusterId: number | null = null;
  private lastHulls: ClusterHullSummary[] = [];

  constructor(options: MJClusterScatterControllerOptions = {}) {
    super(DEFAULT_CLUSTER_CONFIG, options);
    this.xField = options.XField ?? 'X';
    this.yField = options.YField ?? 'Y';
    this.clusterIdField = options.ClusterIdField ?? 'ClusterID';
    this.clusterSlots = { ...(options.Slots ?? {}) };
    this.MountIfProvided(options.Container);
  }

  public get Hulls(): readonly ClusterHullSummary[] {
    return this.lastHulls;
  }

  /** Selects a cluster or point and computes k-NN neighbors; cancelable via `BeforeClusterSelect`. */
  public SelectClusterPoint(clusterId: number, pointId: string | null): boolean {
    if (this.destroyed) return false;
    const before = new BeforeClusterSelectEventArgs(this, clusterId, pointId);
    if (!this.EmitBefore('BeforeClusterSelect', before)) return false;

    this.selectedClusterId = clusterId;
    const pts = this.extractPoints(this.GetFilteredRecords());
    const neighbors = pointId ? ClusterGeometryEngine.FindNearestNeighbors(pts, pointId, 5).map((n) => n.Id) : [];
    if (pointId) this.SelectItems([pointId]);
    this.EmitAfter('AfterClusterSelect', new AfterClusterSelectEventArgs(this, clusterId, pointId, neighbors));
    this.Announce(`Selected cluster ${clusterId}${pointId ? `, point ${pointId}` : ''}.`);
    return true;
  }

  public override GetState(): ClusterScatterControllerState {
    return {
      ...super.GetState(),
      selectedClusterId: this.selectedClusterId,
    };
  }

  public override ApplyState(state: Partial<ClusterScatterControllerState>): boolean {
    if (state.selectedClusterId !== undefined) this.selectedClusterId = state.selectedClusterId;
    return super.ApplyState(state);
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const pts = this.extractPoints(records);
    const hulls = ClusterGeometryEngine.ComputeClusterHulls(pts);
    this.lastHulls = hulls;
    const outlierIds = new Set(hulls.flatMap((h) => h.OutlierIds));

    const wrap = CreateHtmlElement(doc, 'div', { 'data-mj-cluster': 'true' });
    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: `0 0 ${SCATTER_W} ${SCATTER_H}`,
      role: 'img',
      'aria-label': `${this.ariaLabel} (${pts.length} points in ${hulls.length} clusters)`,
    });

    if (pts.length > 0) {
      const minX = Math.min(...pts.map((p) => p.X));
      const maxX = Math.max(...pts.map((p) => p.X));
      const minY = Math.min(...pts.map((p) => p.Y));
      const maxY = Math.max(...pts.map((p) => p.Y));
      const mapX = (x: number) => SCATTER_PAD + ((x - minX) / Math.max(1e-9, maxX - minX)) * (SCATTER_W - SCATTER_PAD * 2);
      const mapY = (y: number) => SCATTER_H - SCATTER_PAD - ((y - minY) / Math.max(1e-9, maxY - minY)) * (SCATTER_H - SCATTER_PAD * 2);

      if (this.config.showConvexHulls) {
        for (const hull of hulls) {
          if (hull.HullVertices.length < 3) continue;
          const polyPts = hull.HullVertices.map((v) => `${mapX(v.X).toFixed(1)},${mapY(v.Y).toFixed(1)}`).join(' ');
          svg.appendChild(CreateSvgElement(doc, 'polygon', {
            points: polyPts,
            fill: 'var(--mj-display-cluster-hull-fill)',
            stroke: CLUSTER_TOKENS[hull.ClusterId % CLUSTER_TOKENS.length]!,
            'data-cluster-hull': String(hull.ClusterId),
          }));
        }
      }

      const focusEls: Array<HTMLElement | SVGElement> = [];
      pts.forEach((p, idx) => {
        const isOutlier = outlierIds.has(p.Id);
        const dot = CreateSvgElement(doc, 'circle', {
          cx: String(Number(mapX(p.X).toFixed(2))),
          cy: String(Number(mapY(p.Y).toFixed(2))),
          r: isOutlier && this.config.showOutlierCallouts ? '7' : '5',
          fill: CLUSTER_TOKENS[Math.max(0, p.ClusterId) % CLUSTER_TOKENS.length]!,
          'data-point-id': p.Id,
          'data-cluster-id': String(p.ClusterId),
          'data-outlier': String(isOutlier),
          role: 'button',
          'aria-label': `Point ${p.Id}, cluster ${p.ClusterId}${isOutlier ? ' (outlier)' : ''}`,
        });
        this.Listen(dot, 'click', () => this.SelectClusterPoint(p.ClusterId, p.Id));
        this.Listen(dot, 'keydown', (ev) => {
          const ke = ev as KeyboardEvent;
          if (ke.key === 'ArrowRight') { ke.preventDefault(); MoveRovingFocus(focusEls, idx, 1); }
          else if (ke.key === 'ArrowLeft') { ke.preventDefault(); MoveRovingFocus(focusEls, idx, -1); }
          else if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); this.SelectClusterPoint(p.ClusterId, p.Id); }
        });
        focusEls.push(dot);
        svg.appendChild(dot);
      });
      SetRovingTabIndex(focusEls, 0);
    }

    wrap.appendChild(svg);
    if (this.clusterSlots.RenderClusterCard && this.selectedClusterId !== null) {
      const cardHost = CreateHtmlElement(doc, 'div', { 'data-mj-slot': 'cluster-card' });
      const rec = records[0];
      if (rec) this.clusterSlots.RenderClusterCard(cardHost, rec, this.selectedClusterId);
      wrap.appendChild(cardHost);
    }

    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} cluster points`,
        ['Point ID', 'Cluster', 'X', 'Y', 'Outlier'],
        pts.map((p) => [p.Id, String(p.ClusterId), String(p.X), String(p.Y), outlierIds.has(p.Id) ? 'Yes' : 'No']),
      ),
    );
    content.appendChild(wrap);
  }

  private extractPoints(records: readonly DisplayRecord[]): ClusterPoint2D[] {
    const out: ClusterPoint2D[] = [];
    records.forEach((rec, i) => {
      const x = Number(rec[this.xField]);
      const y = Number(rec[this.yField]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const clusterId = Number(rec[this.clusterIdField] ?? 0);
      out.push({
        Id: ResolveRecordKey(rec, this.keyField, i),
        X: x,
        Y: y,
        ClusterId: Number.isFinite(clusterId) ? clusterId : 0,
      });
    });
    return out;
  }
}
