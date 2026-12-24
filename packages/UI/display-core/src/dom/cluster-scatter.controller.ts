/**
 * Pure L1 Vanilla DOM Cluster Scatter Controller (`MJClusterScatterController`).
 * Wraps L0 `ClusterGeometryEngine` with real D3 (`scaleLinear`, `axisBottom`, `axisLeft`,
 * `polygonHull`, `zoom`, `select`) rendering crisp scatter plots with axes, gridlines,
 * translucent convex hull polygons, diamond centroid markers, semantic badges, 2-sigma
 * outlier callout rings, interactive hover k-NN similarity connectors, clickable cluster
 * legend pills (`data-category-toggle`), rich hover tooltips, zoom/pan controls,
 * click & multi-select points, custom cluster card slot, and sr-only `<table>` fallback.
 */

import * as d3 from 'd3';
import { CLUSTER_PALETTE_TOKENS } from '../utils/cluster-palette.util.js';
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
  FocusElementWithClearance,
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
  IsLoading?: boolean;
  ShowLegend?: boolean;
  NeighborHighlightCount?: number;
  Slots?: Partial<ClusterScatterSlotHooks>;
}

interface EnrichedScatterPoint extends ClusterPoint2D {
  Label: string;
  Record: DisplayRecord;
}

interface SemanticBadgePlacement {
  Hull: ClusterHullSummary;
  DisplayText: string;
  FullText: string;
  Width: number;
  X: number;
  Y: number;
}

const SCATTER_W = 860; // Default scatter SVG viewBox width
const SCATTER_H = 520; // Default scatter SVG viewBox height
const PAD_TOP = 32; // Top plot gutter for semantic badges
const PAD_RIGHT = 32; // Right plot gutter
const PAD_BOTTOM = 44; // Bottom X-axis gutter
const PAD_LEFT = 56; // Left Y-axis gutter
const HULL_EXPAND_PX = 14; // Outward pixel expansion around convex hull perimeter for breathing room
const POINT_RADIUS = 5.5; // Standard scatter dot radius
const OUTLIER_RADIUS = 7; // Highlighted 2-sigma outlier dot radius
const CENTROID_SIZE = 7; // Half-diagonal of diamond centroid marker
const AXIS_TICK_COUNT = 6; // Target gridline/axis tick count
const MIN_ZOOM_SCALE = 0.4; // Minimum D3 zoom scale
const MAX_ZOOM_SCALE = 6.0; // Maximum D3 zoom scale
const ZOOM_BTN_STEP = 1.3; // Multiplicative step for toolbar ZoomIn / ZoomOut buttons
const KNN_COUNT = 5; // Nearest neighbors highlighted on hover & emitted on selection
const BADGE_MIN_WIDTH = 80; // Minimum semantic cluster badge pill width in SVG user units
const BADGE_MAX_WIDTH = 260; // Maximum semantic cluster badge pill width preventing plot overflow
const BADGE_CHAR_WIDTH = 6.2; // Approximate 11px label character width for pill sizing
const BADGE_PAD_X = 18; // Horizontal inner padding for semantic cluster badge pills
const BADGE_HEIGHT = 20; // Semantic cluster badge pill height in SVG user units
const BADGE_GAP_X = 6; // Minimum horizontal separation before vertical collision resolution
const BADGE_GAP_Y = 4; // Minimum vertical gap between separated semantic badge pills
const BADGE_OFFSET_Y = 24; // Default vertical offset above cluster centroid for badge placement
const BADGE_EDGE_MARGIN = 4; // Inner plot gutter margin keeping badge pills inside the viewport
const BADGE_SEPARATION_PASSES = 16; // Maximum deterministic relaxation passes to eliminate badge overlap
const LEGEND_GLYPH_SIZE = 12; // Inline SVG legend marker viewBox size in px
const LEGEND_GLYPH_CENTER = 6; // Inline SVG legend marker center coordinate
const LEGEND_GLYPH_RADIUS = 4.5; // Inline SVG legend marker path radius matching scatter glyphs

const CLUSTER_TOKENS: readonly string[] = CLUSTER_PALETTE_TOKENS;

const DEFAULT_CLUSTER_CONFIG: ClusterViewConfigSpec = {
  algorithm: 'kmeans',
  k: 3,
  dimensions: 2,
  showConvexHulls: true,
  showOutlierCallouts: true,
  showSemanticLabels: true,
};

/** Pure L1 vanilla DOM Cluster Scatter controller powered by D3. */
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
  private isLoading = false;
  private showLegend = true;
  private neighborHighlightCount = KNN_COUNT;
  private selectedClusterId: number | null = null;
  private hiddenClusters: Set<number> = new Set();
  private lastHulls: ClusterHullSummary[] = [];
  private svgSelection: d3.Selection<SVGSVGElement, unknown, null, undefined> | null = null;
  private zoomLayerSelection: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown> | null = null;
  private currentTransform: d3.ZoomTransform = d3.zoomIdentity;
  private tooltipEl: HTMLElement | null = null;
  private tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;
  private containerEl: HTMLElement | null = null;

  constructor(options: MJClusterScatterControllerOptions = {}) {
    super(DEFAULT_CLUSTER_CONFIG, options);
    this.xField = options.XField ?? 'X';
    this.yField = options.YField ?? 'Y';
    this.clusterIdField = options.ClusterIdField ?? 'ClusterID';
    this.clusterSlots = { ...(options.Slots ?? {}) };
    this.isLoading = Boolean(options.IsLoading);
    this.showLegend = options.ShowLegend !== false;
    this.neighborHighlightCount = options.NeighborHighlightCount ?? KNN_COUNT;
    this.MountIfProvided(options.Container);
  }

  public override Update(options: Partial<Omit<MJClusterScatterControllerOptions, 'Container'>>): void {
    if (options.IsLoading !== undefined) this.isLoading = Boolean(options.IsLoading);
    if (options.ShowLegend !== undefined) this.showLegend = options.ShowLegend !== false;
    if (options.NeighborHighlightCount !== undefined) this.neighborHighlightCount = options.NeighborHighlightCount;
    super.Update(options);
  }

  protected override HasExternalData(): boolean {
    return this.isLoading;
  }

  public get Hulls(): readonly ClusterHullSummary[] {
    return this.lastHulls;
  }

  /** Selects a cluster or point and computes k-NN neighbors; cancelable via `BeforeClusterSelect`. */
  public SelectClusterPoint(clusterId: number, pointId: string | null, additive: boolean = false): boolean {
    if (this.destroyed) return false;
    const before = new BeforeClusterSelectEventArgs(this, clusterId, pointId);
    if (!this.EmitBefore('BeforeClusterSelect', before)) return false;

    this.selectedClusterId = clusterId;
    const pts = this.extractPoints(this.GetFilteredRecords());
    const neighbors = pointId ? ClusterGeometryEngine.FindNearestNeighbors(pts, pointId, KNN_COUNT).map((n) => n.Id) : [];
    if (pointId) {
      const nextKeys = additive
        ? this.IsKeySelected(pointId)
          ? this.SelectedKeys.filter((k) => k !== pointId)
          : [...this.SelectedKeys, pointId]
        : [pointId];
      this.SelectItems(nextKeys);
    } else if (this.SelectedKeys.length > 0) {
      const sameClusterKeys = pts
        .filter((p) => p.ClusterId === clusterId && this.IsKeySelected(p.Id))
        .map((p) => p.Id);
      if (sameClusterKeys.length !== this.SelectedKeys.length) {
        this.SelectItems(sameClusterKeys);
      }
    }
    this.syncClusterSelectionDom();
    this.EmitAfter('AfterClusterSelect', new AfterClusterSelectEventArgs(this, clusterId, pointId, neighbors));
    this.Announce(`Selected ${this.clusterLabel(clusterId)}${pointId ? `, point ${pointId}` : ''}.`);
    if (this.IsMounted && this.clusterSlots.RenderClusterCard) {
      this.Refresh();
    }
    return true;
  }

  /** Toggles visibility of a cluster via legend pills. */
  public ToggleCluster(clusterId: number): void {
    if (this.hiddenClusters.has(clusterId)) this.hiddenClusters.delete(clusterId);
    else this.hiddenClusters.add(clusterId);
    if (this.IsMounted) this.Refresh();
  }

  public override FitToView(): void {
    super.FitToView();
    this.applyTransform(d3.zoomIdentity);
  }

  public override ZoomIn(): void {
    super.ZoomIn();
    this.scaleCanvasBy(ZOOM_BTN_STEP);
  }

  public override ZoomOut(): void {
    super.ZoomOut();
    this.scaleCanvasBy(1 / ZOOM_BTN_STEP);
  }

  public override ResetViewport(): void {
    super.ResetViewport();
    this.applyTransform(d3.zoomIdentity);
  }

  public override GetState(): ClusterScatterControllerState {
    return {
      ...super.GetState(),
      selectedClusterId: this.selectedClusterId,
    };
  }

  protected override OnStateApply(state: Partial<ClusterScatterControllerState>): void {
    if (state.selectedClusterId !== undefined) this.selectedClusterId = state.selectedClusterId;
  }

  protected override CleanupBeforeRender(): void {
    this.cancelTooltipHide();
    if (this.svgSelection) {
      this.svgSelection.on('.zoom', null);
    }
    this.svgSelection = null;
    this.zoomLayerSelection = null;
    this.zoomBehavior = null;
    this.tooltipEl = null;
    this.containerEl = null;
  }

  protected override OnDestroyInstance(): void {
    this.CleanupBeforeRender();
  }

  protected override GetRootRole(): 'figure' {
    return 'figure';
  }

  private buildClusterMarkerPath(shapeIndex: number, cx: number, cy: number, r: number): string {
    switch (shapeIndex % 5) {
      case 1: // Square
        return `M ${(cx - r).toFixed(2)} ${(cy - r).toFixed(2)} H ${(cx + r).toFixed(2)} V ${(cy + r).toFixed(2)} H ${(cx - r).toFixed(2)} Z`;
      case 2: // Triangle
        return `M ${cx.toFixed(2)} ${(cy - r * 1.15).toFixed(2)} L ${(cx + r * 1.1).toFixed(2)} ${(cy + r).toFixed(2)} L ${(cx - r * 1.1).toFixed(2)} ${(cy + r).toFixed(2)} Z`;
      case 3: // Diamond
        return `M ${cx.toFixed(2)} ${(cy - r * 1.15).toFixed(2)} L ${(cx + r * 1.15).toFixed(2)} ${cy.toFixed(2)} L ${cx.toFixed(2)} ${(cy + r * 1.15).toFixed(2)} L ${(cx - r * 1.15).toFixed(2)} ${cy.toFixed(2)} Z`;
      case 4: // Cross
        return `M ${(cx - r).toFixed(2)} ${(cy - r * 0.35).toFixed(2)} H ${(cx - r * 0.35).toFixed(2)} V ${(cy - r).toFixed(2)} H ${(cx + r * 0.35).toFixed(2)} V ${(cy - r * 0.35).toFixed(2)} H ${(cx + r).toFixed(2)} V ${(cy + r * 0.35).toFixed(2)} H ${(cx + r * 0.35).toFixed(2)} V ${(cy + r).toFixed(2)} H ${(cx - r * 0.35).toFixed(2)} V ${(cy + r * 0.35).toFixed(2)} H ${(cx - r).toFixed(2)} Z`;
      default: // Circle approximated as path
        return `M ${(cx - r).toFixed(2)} ${cy.toFixed(2)} a ${r} ${r} 0 1 0 ${(r * 2).toFixed(2)} 0 a ${r} ${r} 0 1 0 ${(-r * 2).toFixed(2)} 0`;
    }
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    if (this.isLoading) {
      const overlay = CreateHtmlElement(doc, 'div', {
        class: 'mj-cluster-loading-overlay loading-overlay',
        role: 'status',
        'aria-live': 'polite',
      }, 'Loading cluster visualization…');
      content.appendChild(overlay);
      return;
    }
    const allPts = this.extractPoints(records);
    const allHulls = ClusterGeometryEngine.ComputeClusterHulls(allPts).sort((a, b) => a.ClusterId - b.ClusterId);
    const shapeIndexByClusterId = new Map<number, number>();
    allHulls.forEach((h, idx) => shapeIndexByClusterId.set(h.ClusterId, idx));
    const visiblePts = allPts.filter((p) => !this.hiddenClusters.has(p.ClusterId));
    const visibleHulls = ClusterGeometryEngine.ComputeClusterHulls(visiblePts).sort((a, b) => a.ClusterId - b.ClusterId);
    this.lastHulls = visibleHulls;
    const outlierIds = new Set(visibleHulls.flatMap((h) => h.OutlierIds));

    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-cluster-container',
      'data-mj-cluster': 'true',
    });
    this.containerEl = wrap;

    wrap.appendChild(this.renderZoomToolbar(doc));

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-cluster-svg scatter-svg',
      viewBox: `0 0 ${SCATTER_W} ${SCATTER_H}`,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'group',
      'aria-label': `${this.ariaLabel} (${visiblePts.length} points in ${visibleHulls.length} clusters)`,
    });

    const svgSel = d3.select(svg);
    this.svgSelection = svgSel;

    const plotW = SCATTER_W - PAD_LEFT - PAD_RIGHT;
    const plotH = SCATTER_H - PAD_TOP - PAD_BOTTOM;

    if (allPts.length > 0) {
      const xExtent = d3.extent(allPts, (p) => p.X);
      const yExtent = d3.extent(allPts, (p) => p.Y);
      const xMin = xExtent[0] ?? 0;
      const xMax = xExtent[1] ?? 1;
      const yMin = yExtent[0] ?? 0;
      const yMax = yExtent[1] ?? 1;
      const xPad = xMax === xMin ? 1 : (xMax - xMin) * 0.12;
      const yPad = yMax === yMin ? 1 : (yMax - yMin) * 0.12;

      const xScale = d3.scaleLinear().domain([xMin - xPad, xMax + xPad]).nice(AXIS_TICK_COUNT).range([0, plotW]);
      const yScale = d3.scaleLinear().domain([yMin - yPad, yMax + yPad]).nice(AXIS_TICK_COUNT).range([plotH, 0]);

      const plotGroup = svgSel.append('g').attr('transform', `translate(${PAD_LEFT},${PAD_TOP})`);

      // Gridlines
      plotGroup
        .append('g')
        .attr('class', 'mj-cluster-grid')
        .attr('aria-hidden', 'true')
        .call(
          d3
            .axisLeft(yScale)
            .ticks(AXIS_TICK_COUNT)
            .tickSize(-plotW)
            .tickFormat(() => ''),
        );
      plotGroup
        .append('g')
        .attr('class', 'mj-cluster-grid')
        .attr('aria-hidden', 'true')
        .call(
          d3
            .axisBottom(xScale)
            .ticks(AXIS_TICK_COUNT)
            .tickSize(plotH)
            .tickFormat(() => ''),
        );

      // Axes
      plotGroup
        .append('g')
        .attr('class', 'mj-cluster-axis')
        .call(d3.axisLeft(yScale).ticks(AXIS_TICK_COUNT));
      plotGroup
        .append('g')
        .attr('class', 'mj-cluster-axis')
        .attr('transform', `translate(0,${plotH})`)
        .call(d3.axisBottom(xScale).ticks(AXIS_TICK_COUNT));

      // Zoomable data layer
      const zoomLayer = plotGroup.append('g').attr('class', 'mj-cluster-zoom-layer');
      this.zoomLayerSelection = zoomLayer;

      // Convex hulls via D3 polygonHull (with centroid-outward expansion)
      if (this.config.showConvexHulls !== false) {
        const hullsGroup = zoomLayer.append('g').attr('class', 'mj-cluster-hulls');
        for (const hull of visibleHulls) {
          const clusterScreenPts: Array<[number, number]> = visiblePts
            .filter((p) => p.ClusterId === hull.ClusterId)
            .map((p) => [xScale(p.X), yScale(p.Y)]);
          const d3Hull = d3.polygonHull(clusterScreenPts);
          const rawVerts: Array<[number, number]> =
            d3Hull ?? hull.HullVertices.map((v) => [xScale(v.X), yScale(v.Y)]);
          if (rawVerts.length < 3) continue;

          const cx = xScale(hull.Centroid.X);
          const cy = yScale(hull.Centroid.Y);
          const expanded = rawVerts.map(([vx, vy]): [number, number] => {
            const dx = vx - cx;
            const dy = vy - cy;
            const dist = Math.hypot(dx, dy) || 1;
            return [vx + (dx / dist) * HULL_EXPAND_PX, vy + (dy / dist) * HULL_EXPAND_PX];
          });
          const color = this.clusterColor(hull.ClusterId);
          const polySel = hullsGroup
            .append('polygon')
            .attr('class', `cluster-hull-polygon${this.selectedClusterId === hull.ClusterId ? ' is-selected' : ''}`)
            .attr('points', expanded.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' '))
            .attr('fill', 'var(--mj-display-cluster-hull-fill)')
            .attr('stroke', color)
            .attr('data-cluster-hull', String(hull.ClusterId))
            .attr('data-testid', 'cluster-hull-polygon');

          const polyNode = polySel.node();
          if (polyNode) {
            this.Listen(polyNode, 'click', () => this.SelectClusterPoint(hull.ClusterId, null));
          }
        }
      }

      // Dynamic k-NN hover layer
      const knnGroup = zoomLayer.append('g').attr('class', 'mj-cluster-knn').attr('aria-hidden', 'true');

      // Centroid diamond markers (painted below scatter points)
      const centroidsGroup = zoomLayer.append('g').attr('class', 'mj-cluster-centroids');
      for (const hull of visibleHulls) {
        const cx = xScale(hull.Centroid.X);
        const cy = yScale(hull.Centroid.Y);
        const color = this.clusterColor(hull.ClusterId);
        const diamond = `M ${cx.toFixed(1)} ${(cy - CENTROID_SIZE).toFixed(1)} L ${(cx + CENTROID_SIZE).toFixed(1)} ${cy.toFixed(1)} L ${cx.toFixed(1)} ${(cy + CENTROID_SIZE).toFixed(1)} L ${(cx - CENTROID_SIZE).toFixed(1)} ${cy.toFixed(1)} Z`;
        centroidsGroup
          .append('path')
          .attr('class', 'cluster-centroid-marker')
          .attr('d', diamond)
          .attr('fill', color)
          .attr('data-cluster-centroid', String(hull.ClusterId));
<<<<<<< HEAD

        if (this.config.showSemanticLabels !== false) {
          const rawLabel = this.clusterLabel(hull.ClusterId);
          const fullBadgeLabel = `${rawLabel} (${hull.PointCount})`;
          const maxLabelChars = 36;
          const displayLabel = rawLabel.length > maxLabelChars
            ? `${rawLabel.slice(0, maxLabelChars - 1).trimEnd()}… (${hull.PointCount})`
            : fullBadgeLabel;
          const badgeW = Math.max(80, Math.min(260, displayLabel.length * 6.8 + 16));
          const badgeG = centroidsGroup
            .append('g')
            .attr('class', 'cluster-semantic-badge')
            .attr('data-testid', 'cluster-semantic-badge')
            .attr('transform', `translate(${cx.toFixed(1)}, ${Math.max(14, cy - 22).toFixed(1)})`);
          badgeG.append('title').text(fullBadgeLabel);
          badgeG
            .append('rect')
            .attr('class', 'cluster-semantic-badge-bg')
            .attr('x', String(-badgeW / 2))
            .attr('y', '-10')
            .attr('width', String(badgeW))
            .attr('height', '20')
            .attr('rx', '10')
            .attr('stroke', color);
          badgeG
            .append('text')
            .attr('class', 'cluster-semantic-badge-text')
            .attr('text-anchor', 'middle')
            .attr('dy', '0.35em')
            .text(displayLabel);
        }
=======
>>>>>>> origin/feat/ux-cluster-view-polish
      }

      // Scatter points grouped deterministically by cluster with distinct shapes per cluster (V3)
      const pointsGroup = zoomLayer.append('g').attr('class', 'mj-cluster-points');
      const focusEls: Array<HTMLElement | SVGElement> = [];
      const clusterOrder: number[] = [];
      const clusterIndexMap = new Map<number, number[]>();
      const groupedPts = [...visiblePts].sort((a, b) => a.ClusterId - b.ClusterId);
      const pointById = new Map(groupedPts.map((p) => [p.Id, p]));

      groupedPts.forEach((p, idx) => {
        if (!clusterIndexMap.has(p.ClusterId)) {
          clusterIndexMap.set(p.ClusterId, []);
          clusterOrder.push(p.ClusterId);
        }
        clusterIndexMap.get(p.ClusterId)!.push(idx);
        const clusterShapeIdx = shapeIndexByClusterId.get(p.ClusterId) ?? clusterOrder.indexOf(p.ClusterId);
        const isOutlier = outlierIds.has(p.Id);
        const sx = xScale(p.X);
        const sy = yScale(p.Y);
        const color = this.clusterColor(p.ClusterId);
        const r = isOutlier && this.config.showOutlierCallouts !== false ? OUTLIER_RADIUS : POINT_RADIUS;

        if (isOutlier && this.config.showOutlierCallouts !== false) {
          pointsGroup
            .append('circle')
            .attr('class', 'outlier-callout-ring')
            .attr('data-testid', 'cluster-outlier-ring')
            .attr('cx', sx.toFixed(2))
            .attr('cy', sy.toFixed(2))
            .attr('r', String(r + 4))
            .attr('aria-hidden', 'true');
        }

        if (this.IsKeySelected(p.Id)) {
          pointsGroup
            .append('circle')
            .attr('class', 'selection-ring')
            .attr('cx', sx.toFixed(2))
            .attr('cy', sy.toFixed(2))
            .attr('r', String(r + 5))
            .attr('aria-hidden', 'true');
        }

        const dotSel = pointsGroup
          .append('path')
          .attr('class', `data-point${this.IsKeySelected(p.Id) ? ' is-selected' : ''}`)
          .attr('d', this.buildClusterMarkerPath(clusterShapeIdx, sx, sy, r))
          .attr('fill', color)
          .attr('data-point-id', p.Id)
          .attr('data-cluster-id', String(p.ClusterId))
          .attr('data-cluster-shape', String(clusterShapeIdx % 5))
          .attr('data-outlier', String(isOutlier))
          .attr('role', 'button')
          .attr('aria-pressed', String(this.IsKeySelected(p.Id)))
          .attr('aria-label', `${p.Label}, ${this.clusterLabel(p.ClusterId)}, X ${p.X.toFixed(2)}, Y ${p.Y.toFixed(2)}${isOutlier ? ' (outlier)' : ''}`);

        const dotNode = dotSel.node();
        if (dotNode) {
          this.Listen(dotNode, 'click', (ev) => {
            const me = ev as MouseEvent;
            this.SelectClusterPoint(p.ClusterId, p.Id, me.metaKey || me.ctrlKey);
          });
          this.Listen(dotNode, 'mouseenter', (ev) => {
            this.renderKnnConnectors(knnGroup, p, groupedPts, pointById, xScale, yScale);
            this.showTooltip(p, isOutlier, ev as MouseEvent);
          });
          this.Listen(dotNode, 'mousemove', (ev) => this.positionTooltip(ev as MouseEvent));
          this.Listen(dotNode, 'mouseleave', () => {
            knnGroup.selectAll('*').remove();
            this.scheduleTooltipHide();
          });
          this.Listen(dotNode, 'focus', () => {
            this.renderKnnConnectors(knnGroup, p, groupedPts, pointById, xScale, yScale);
            this.showTooltip(p, isOutlier);
          });
          this.Listen(dotNode, 'blur', () => {
            knnGroup.selectAll('*').remove();
            this.hideTooltip();
          });
          this.Listen(dotNode, 'keydown', (ev) => {
            const ke = ev as KeyboardEvent;
            const clusterIndices = clusterIndexMap.get(p.ClusterId) ?? [idx];
            const posInCluster = clusterIndices.indexOf(idx);
            const cOrdIdx = clusterOrder.indexOf(p.ClusterId);
            if (ke.key === 'ArrowRight') {
              ke.preventDefault();
              const nextClusterIdx = clusterIndices[(posInCluster + 1) % clusterIndices.length]!;
              SetRovingTabIndex(focusEls, nextClusterIdx);
              FocusElementWithClearance(focusEls[nextClusterIdx]);
            } else if (ke.key === 'ArrowLeft') {
              ke.preventDefault();
              const prevClusterIdx = clusterIndices[(posInCluster - 1 + clusterIndices.length) % clusterIndices.length]!;
              SetRovingTabIndex(focusEls, prevClusterIdx);
              FocusElementWithClearance(focusEls[prevClusterIdx]);
            } else if (ke.key === 'ArrowDown' || ke.key === 'PageDown') {
              ke.preventDefault();
              const nextCId = clusterOrder[(cOrdIdx + 1) % clusterOrder.length]!;
              const targetIdx = clusterIndexMap.get(nextCId)?.[0] ?? 0;
              SetRovingTabIndex(focusEls, targetIdx);
              FocusElementWithClearance(focusEls[targetIdx]);
            } else if (ke.key === 'ArrowUp' || ke.key === 'PageUp') {
              ke.preventDefault();
              const prevCId = clusterOrder[(cOrdIdx - 1 + clusterOrder.length) % clusterOrder.length]!;
              const targetIdx = clusterIndexMap.get(prevCId)?.[0] ?? 0;
              SetRovingTabIndex(focusEls, targetIdx);
              FocusElementWithClearance(focusEls[targetIdx]);
            } else if (ke.key === 'Home') {
              ke.preventDefault();
              const firstInCluster = clusterIndices[0] ?? 0;
              SetRovingTabIndex(focusEls, firstInCluster);
              FocusElementWithClearance(focusEls[firstInCluster]);
            } else if (ke.key === 'End') {
              ke.preventDefault();
              const lastInCluster = clusterIndices[clusterIndices.length - 1] ?? focusEls.length - 1;
              SetRovingTabIndex(focusEls, lastInCluster);
              FocusElementWithClearance(focusEls[lastInCluster]);
            } else if (ke.key === 'Enter' || ke.key === ' ') {
              ke.preventDefault();
              this.SelectClusterPoint(p.ClusterId, p.Id, ke.metaKey || ke.ctrlKey);
            } else if (ke.key === 'Escape') {
              ke.preventDefault();
              ke.stopPropagation();
              this.hideTooltip();
            }
          });
          focusEls.push(dotNode);
        }
      });

      SetRovingTabIndex(focusEls, 0);

      // Semantic cluster label pills painted AFTER scatter points so markers never occlude labels
      if (this.config.showSemanticLabels !== false && visibleHulls.length > 0) {
        this.renderSemanticBadges(zoomLayer, visibleHulls, xScale, yScale, plotW, plotH);
      }

      // D3 Zoom & Pan
      const zoomBehavior = d3
        .zoom<SVGSVGElement, unknown>()
        .scaleExtent([MIN_ZOOM_SCALE, MAX_ZOOM_SCALE])
        .on('zoom', (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
          this.currentTransform = event.transform;
          zoomLayer.attr('transform', event.transform.toString());
        });
      this.zoomBehavior = zoomBehavior;
      svgSel.call(zoomBehavior);
    }

    wrap.appendChild(svg);

<<<<<<< HEAD
    if (this.showLegend && (allHulls.length > 0 || (this.config.colorBy === 'entity' && allPts.length > 0))) {
      wrap.appendChild(this.renderLegend(doc, allHulls, allPts));
=======
    if (allHulls.length > 0) {
      wrap.appendChild(this.renderLegend(doc, allHulls, shapeIndexByClusterId));
>>>>>>> origin/feat/ux-cluster-view-polish
    }

    const tooltip = CreateHtmlElement(doc, 'div', {
      class: 'mj-cluster-tooltip',
      role: 'tooltip',
      'aria-hidden': 'true',
    });
    this.tooltipEl = tooltip;
    wrap.appendChild(tooltip);

    if (this.clusterSlots.RenderClusterCard && this.selectedClusterId !== null) {
      const selectedPointRec =
        this.SelectedKeys.length > 0
          ? visiblePts.find((p) => p.ClusterId === this.selectedClusterId && this.IsKeySelected(p.Id))?.Record
          : undefined;
      const rec =
        selectedPointRec ??
        visiblePts.find((p) => p.ClusterId === this.selectedClusterId)?.Record ??
        allPts.find((p) => p.ClusterId === this.selectedClusterId)?.Record;
      if (rec) {
        const cardHost = CreateHtmlElement(doc, 'div', {
          class: 'mj-cluster-card-slot',
          'data-mj-slot': 'cluster-card',
        });
        this.clusterSlots.RenderClusterCard(cardHost, rec, this.selectedClusterId);
        wrap.appendChild(cardHost);
      }
    }

    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} cluster points`,
        ['Point ID', 'Cluster', 'X', 'Y', 'Outlier'],
        visiblePts.map((p) => [p.Id, String(p.ClusterId), String(p.X), String(p.Y), outlierIds.has(p.Id) ? 'Yes' : 'No']),
      ),
    );
    const clusterBreakdown = visibleHulls
      .map((h) => `${this.clusterLabel(h.ClusterId)} (${h.PointCount})`)
      .join(', ');
    const summaryText = `${this.ariaLabel}: ${visibleHulls.length} cluster(s) across ${visiblePts.length} point(s)${clusterBreakdown ? `: ${clusterBreakdown}` : ''}.`;

    this.RenderVisualA11yHost(doc, content, {
      SummaryText: summaryText,
      HideSummaryVisually: true,
      TableCaption: `${this.ariaLabel} cluster assignments`,
      Headers: ['Point', 'Cluster', 'X', 'Y', 'Outlier'],
      Rows: visiblePts.map((p) => [
        p.Label,
        this.clusterLabel(p.ClusterId),
        p.X.toFixed(2),
        p.Y.toFixed(2),
        outlierIds.has(p.Id) ? 'Yes' : 'No',
      ]),
      RenderVisual: (visualHost) => {
        visualHost.appendChild(wrap);
      },
    });
  }

  private renderZoomToolbar(doc: Document): HTMLElement {
    const bar = CreateHtmlElement(doc, 'div', {
      class: 'mj-cluster-toolbar',
      role: 'toolbar',
      'aria-label': 'Cluster zoom controls',
    });
    const actions: ReadonlyArray<{ Text: string; Aria: string; Fn: () => void }> = [
      { Text: '+', Aria: 'Zoom in', Fn: () => this.ZoomIn() },
      { Text: '−', Aria: 'Zoom out', Fn: () => this.ZoomOut() },
      { Text: 'Reset', Aria: 'Reset zoom', Fn: () => this.ResetViewport() },
    ];
    for (const a of actions) {
      const btn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-cluster-tool-btn', 'aria-label': a.Aria }, a.Text);
      this.Listen(btn, 'click', a.Fn);
      bar.appendChild(btn);
    }
    return bar;
  }

<<<<<<< HEAD
  private renderLegend(
    doc: Document,
    hulls: readonly ClusterHullSummary[],
    allPts: readonly EnrichedScatterPoint[],
=======
  private renderSemanticBadges(
    zoomLayer: d3.Selection<SVGGElement, unknown, null, undefined>,
    hulls: readonly ClusterHullSummary[],
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
    plotW: number,
    plotH: number,
  ): void {
    const badgesGroup = zoomLayer.append('g').attr('class', 'mj-cluster-badges');
    const placements = this.computeBadgePlacements(hulls, xScale, yScale, plotW, plotH);
    const halfH = BADGE_HEIGHT / 2;

    for (const item of placements) {
      const color = this.clusterColor(item.Hull.ClusterId);
      const badgeG = badgesGroup
        .append('g')
        .attr('class', 'cluster-semantic-badge')
        .attr('aria-hidden', 'true')
        .attr('data-testid', 'cluster-semantic-badge')
        .attr('data-cluster-badge', String(item.Hull.ClusterId))
        .attr('transform', `translate(${item.X.toFixed(1)}, ${item.Y.toFixed(1)})`);
      badgeG.append('title').text(item.FullText);
      badgeG
        .append('rect')
        .attr('class', 'cluster-semantic-badge-bg')
        .attr('x', String(-item.Width / 2))
        .attr('y', String(-halfH))
        .attr('width', String(item.Width))
        .attr('height', String(BADGE_HEIGHT))
        .attr('rx', String(halfH))
        .attr('stroke', color);
      badgeG
        .append('text')
        .attr('class', 'cluster-semantic-badge-text')
        .attr('text-anchor', 'middle')
        .attr('dy', '0.35em')
        .text(item.DisplayText);

      const badgeNode = badgeG.node();
      if (badgeNode) {
        this.Listen(badgeNode, 'click', () => this.SelectClusterPoint(item.Hull.ClusterId, null));
      }
    }
  }

  private formatBadgeLabel(rawLabel: string, pointCount: number): { DisplayText: string; FullText: string; Width: number } {
    const suffix = ` (${pointCount})`;
    const fullText = `${rawLabel}${suffix}`;
    const maxChars = Math.floor((BADGE_MAX_WIDTH - BADGE_PAD_X) / BADGE_CHAR_WIDTH);
    let displayText = fullText;
    if (fullText.length > maxChars) {
      const allowedPrefix = Math.max(1, maxChars - suffix.length - 1);
      displayText = `${rawLabel.slice(0, allowedPrefix).trimEnd()}…${suffix}`;
    }
    const width = Math.max(
      BADGE_MIN_WIDTH,
      Math.min(BADGE_MAX_WIDTH, Math.round(displayText.length * BADGE_CHAR_WIDTH + BADGE_PAD_X)),
    );
    return { DisplayText: displayText, FullText: fullText, Width: width };
  }

  private computeBadgePlacements(
    hulls: readonly ClusterHullSummary[],
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
    plotW: number,
    plotH: number,
  ): SemanticBadgePlacement[] {
    const halfH = BADGE_HEIGHT / 2;
    const minY = halfH + BADGE_EDGE_MARGIN;
    const maxY = Math.max(minY, plotH - halfH - BADGE_EDGE_MARGIN);

    const placements: SemanticBadgePlacement[] = hulls.map((hull) => {
      const formatted = this.formatBadgeLabel(this.clusterLabel(hull.ClusterId), hull.PointCount);
      const minX = formatted.Width / 2 + BADGE_EDGE_MARGIN;
      const maxX = Math.max(minX, plotW - formatted.Width / 2 - BADGE_EDGE_MARGIN);
      const rawX = xScale(hull.Centroid.X);
      const rawY = yScale(hull.Centroid.Y) - BADGE_OFFSET_Y;
      return {
        Hull: hull,
        DisplayText: formatted.DisplayText,
        FullText: formatted.FullText,
        Width: formatted.Width,
        X: Math.max(minX, Math.min(maxX, rawX)),
        Y: Math.max(minY, Math.min(maxY, rawY)),
      };
    });

    this.separateOverlappingBadges(placements, minY, maxY);
    return placements;
  }

  private separateOverlappingBadges(placements: SemanticBadgePlacement[], minY: number, maxY: number): void {
    const minDy = BADGE_HEIGHT + BADGE_GAP_Y;
    for (let pass = 0; pass < BADGE_SEPARATION_PASSES; pass++) {
      let moved = false;
      const order = placements
        .map((_, idx) => idx)
        .sort(
          (i, j) =>
            placements[i]!.Y - placements[j]!.Y ||
            placements[i]!.X - placements[j]!.X ||
            placements[i]!.Hull.ClusterId - placements[j]!.Hull.ClusterId,
        );
      for (let aIdx = 0; aIdx < order.length; aIdx++) {
        const upper = placements[order[aIdx]!]!;
        for (let bIdx = aIdx + 1; bIdx < order.length; bIdx++) {
          const lower = placements[order[bIdx]!]!;
          const minDx = (upper.Width + lower.Width) / 2 + BADGE_GAP_X;
          if (Math.abs(upper.X - lower.X) >= minDx) continue;
          const dy = lower.Y - upper.Y;
          if (dy >= minDy) continue;
          const overlap = minDy - dy;
          const halfPush = overlap / 2;
          const nextUpper = Math.max(minY, upper.Y - halfPush);
          const upperActualShift = upper.Y - nextUpper;
          const nextLower = Math.min(maxY, lower.Y + (overlap - upperActualShift));
          const lowerActualShift = nextLower - lower.Y;
          upper.Y = Math.max(minY, nextUpper - (overlap - upperActualShift - lowerActualShift));
          lower.Y = nextLower;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  private syncClusterSelectionDom(): void {
    if (!this.containerEl) return;
    const legendBtns = this.containerEl.querySelectorAll<HTMLElement>('[data-mj-select-cluster]');
    for (const btn of Array.from(legendBtns)) {
      const cid = Number(btn.getAttribute('data-mj-select-cluster'));
      btn.setAttribute('aria-pressed', String(this.selectedClusterId === cid));
    }
    const hulls = this.containerEl.querySelectorAll<SVGElement>('[data-cluster-hull]');
    for (const poly of Array.from(hulls)) {
      const cid = Number(poly.getAttribute('data-cluster-hull'));
      poly.classList.toggle('is-selected', this.selectedClusterId === cid);
    }
    const dots = this.containerEl.querySelectorAll<SVGElement>('.data-point[data-point-id]');
    for (const dot of Array.from(dots)) {
      const pid = dot.getAttribute('data-point-id') ?? '';
      const isSelected = this.IsKeySelected(pid);
      dot.classList.toggle('is-selected', isSelected);
      dot.setAttribute('aria-pressed', String(isSelected));
    }
  }

  private renderLegend(
    doc: Document,
    hulls: readonly ClusterHullSummary[],
    shapeIndexByClusterId: ReadonlyMap<number, number>,
>>>>>>> origin/feat/ux-cluster-view-polish
  ): HTMLElement {
    const legend = CreateHtmlElement(doc, 'div', {
      class: 'mj-cluster-legend legend',
      role: 'group',
      'aria-label': 'Cluster legend',
      'data-mj-cluster-legend': 'true',
    });
    const isEntityMode = this.config.colorBy === 'entity';
    const legendTitle = isEntityMode ? 'Entities' : 'Clusters';
    legend.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cluster-legend-title legend-title' }, legendTitle));

    if (isEntityMode) {
      const entityCounts = new Map<string, number>();
      for (const pt of allPts) {
        const entityName = String(pt.Record['EntityName'] ?? pt.Record['__mj_entity'] ?? 'Unknown');
        entityCounts.set(entityName, (entityCounts.get(entityName) ?? 0) + 1);
      }
      let idx = 0;
      for (const [entityName, count] of entityCounts.entries()) {
        const item = CreateHtmlElement(doc, 'div', { class: 'mj-cluster-legend-btn' });
        const dot = CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-dot', 'aria-hidden': 'true' });
        dot.style.backgroundColor = this.clusterColor(idx++);
        item.appendChild(dot);
        item.appendChild(CreateHtmlElement(doc, 'span', { class: 'legend-label' }, entityName));
        item.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-count' }, String(count)));
        legend.appendChild(item);
      }
      return legend;
    }

    for (const hull of hulls) {
      const isHidden = this.hiddenClusters.has(hull.ClusterId);
      const isSelected = this.selectedClusterId === hull.ClusterId;
      const label = this.clusterLabel(hull.ClusterId);
      const shapeIdx = shapeIndexByClusterId.get(hull.ClusterId) ?? 0;
      const color = this.clusterColor(hull.ClusterId);

      const row = CreateHtmlElement(doc, 'div', { class: 'mj-cluster-legend-row' });
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
<<<<<<< HEAD
        class: 'mj-cluster-legend-btn legend-select-btn',
        'aria-pressed': String(visible),
        'data-category-toggle': String(hull.ClusterId),
      });
      const dot = CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-dot', 'aria-hidden': 'true' });
      dot.style.backgroundColor = this.clusterColor(hull.ClusterId);
      btn.appendChild(dot);
      btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'legend-label' }, label));
      btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-count' }, String(hull.PointCount)));
      this.Listen(btn, 'click', () => {
        this.SelectClusterPoint(hull.ClusterId, null);
        this.ToggleCluster(hull.ClusterId);
      });
      legend.appendChild(btn);
=======
        class: isHidden ? 'mj-cluster-legend-btn is-hidden' : 'mj-cluster-legend-btn',
        'aria-pressed': String(isSelected),
        'aria-label': `Select ${label} (${hull.PointCount})`,
        'data-mj-select-cluster': String(hull.ClusterId),
      });
      const glyphSvg = CreateSvgElement(doc, 'svg', {
        class: 'mj-cluster-legend-shape',
        viewBox: `0 0 ${LEGEND_GLYPH_SIZE} ${LEGEND_GLYPH_SIZE}`,
        width: String(LEGEND_GLYPH_SIZE),
        height: String(LEGEND_GLYPH_SIZE),
        'aria-hidden': 'true',
      });
      glyphSvg.appendChild(
        CreateSvgElement(doc, 'path', {
          d: this.buildClusterMarkerPath(shapeIdx, LEGEND_GLYPH_CENTER, LEGEND_GLYPH_CENTER, LEGEND_GLYPH_RADIUS),
          fill: color,
          'data-cluster-shape': String(shapeIdx % 5),
        }),
      );
      btn.appendChild(glyphSvg);
      btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-label' }, label));
      btn.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-cluster-legend-count' }, String(hull.PointCount)));
      this.Listen(btn, 'click', () => this.SelectClusterPoint(hull.ClusterId, null));

      const visBtn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: isHidden ? 'mj-cluster-legend-vis-btn is-hidden' : 'mj-cluster-legend-vis-btn',
        'aria-pressed': String(!isHidden),
        'aria-label': `Show ${label}`,
        title: `Toggle visibility of ${label}`,
        'data-category-toggle': String(hull.ClusterId),
      });
      visBtn.appendChild(this.buildVisibilityIconSvg(doc, !isHidden));
      this.Listen(visBtn, 'click', () => this.ToggleCluster(hull.ClusterId));

      row.appendChild(btn);
      row.appendChild(visBtn);
      legend.appendChild(row);
>>>>>>> origin/feat/ux-cluster-view-polish
    }
    return legend;
  }

  private buildVisibilityIconSvg(doc: Document, visible: boolean): SVGSVGElement {
    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-cluster-legend-vis-icon',
      viewBox: '0 0 16 16',
      width: '12',
      height: '12',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.5',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    svg.appendChild(
      CreateSvgElement(doc, 'path', {
        d: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8Z',
      }),
    );
    svg.appendChild(CreateSvgElement(doc, 'circle', { cx: '8', cy: '8', r: '1.8' }));
    if (!visible) {
      svg.appendChild(CreateSvgElement(doc, 'line', { x1: '2.5', y1: '13.5', x2: '13.5', y2: '2.5' }));
    }
    return svg;
  }

  private renderKnnConnectors(
    knnGroup: d3.Selection<SVGGElement, unknown, null, undefined>,
    point: EnrichedScatterPoint,
    visiblePts: readonly EnrichedScatterPoint[],
    pointById: ReadonlyMap<string, EnrichedScatterPoint>,
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
  ): void {
    knnGroup.selectAll('*').remove();
    const neighbors = ClusterGeometryEngine.FindNearestNeighbors(visiblePts, point.Id, this.neighborHighlightCount);
    const x1 = xScale(point.X);
    const y1 = yScale(point.Y);
    for (const n of neighbors) {
      const target = pointById.get(n.Id);
      if (!target) continue;
      const x2 = xScale(target.X);
      const y2 = yScale(target.Y);
      knnGroup
        .append('line')
        .attr('class', 'knn-connector-line')
        .attr('data-testid', 'cluster-knn-line')
        .attr('x1', x1.toFixed(1))
        .attr('y1', y1.toFixed(1))
        .attr('x2', x2.toFixed(1))
        .attr('y2', y2.toFixed(1));
      knnGroup
        .append('circle')
        .attr('class', 'knn-neighbor-ring')
        .attr('cx', x2.toFixed(1))
        .attr('cy', y2.toFixed(1))
        .attr('r', String(POINT_RADIUS + 4));
    }
  }

  private showTooltip(point: EnrichedScatterPoint, isOutlier: boolean, ev?: MouseEvent): void {
    this.cancelTooltipHide();
    const tt = this.tooltipEl;
    if (!tt) return;
    const doc = tt.ownerDocument;
    tt.textContent = '';
    tt.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cluster-tt-name' }, point.Label));
    tt.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cluster-tt-cluster' }, this.clusterLabel(point.ClusterId)));
    tt.appendChild(
      CreateHtmlElement(
        doc,
        'div',
        { class: 'mj-cluster-tt-coords' },
        `${this.xField}: ${Number(point.X.toFixed(2))} • ${this.yField}: ${Number(point.Y.toFixed(2))}`,
      ),
    );
    if (isOutlier) {
      tt.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-cluster-tt-outlier' }, 'Outlier (> 2σ from centroid)'));
    }
    tt.classList.add('visible');
    tt.setAttribute('aria-hidden', 'false');
    if (ev) this.positionTooltip(ev);
  }

  private positionTooltip(ev: MouseEvent): void {
    const tt = this.tooltipEl;
    const host = this.containerEl;
    if (!tt || !host) return;
    const rect = host.getBoundingClientRect();
    const x = Math.max(8, Math.min((rect.width || SCATTER_W) - 240, ev.clientX - rect.left + 14));
    const y = Math.max(8, Math.min((rect.height || SCATTER_H) - 100, ev.clientY - rect.top - 16));
    tt.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  private cancelTooltipHide(): void {
    if (this.tooltipHideTimer !== null) {
      clearTimeout(this.tooltipHideTimer);
      this.tooltipHideTimer = null;
    }
  }

  private scheduleTooltipHide(): void {
    this.cancelTooltipHide();
    this.tooltipHideTimer = setTimeout(() => {
      this.tooltipHideTimer = null;
      this.hideTooltip();
    }, 120); // Grace window allowing pointer to travel from point into hoverable tooltip (WCAG 1.4.13)
  }

  private hideTooltip(): void {
    this.cancelTooltipHide();
    if (!this.tooltipEl) return;
    this.tooltipEl.classList.remove('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'true');
  }

  private scaleCanvasBy(factor: number): void {
    const nextK = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, this.currentTransform.k * factor));
    this.applyTransform(d3.zoomIdentity.translate(this.currentTransform.x, this.currentTransform.y).scale(nextK));
  }

  private applyTransform(transform: d3.ZoomTransform): void {
    this.currentTransform = transform;
    if (this.zoomLayerSelection) {
      this.zoomLayerSelection.attr('transform', transform.toString());
    }
    if (this.svgSelection && this.zoomBehavior) {
      this.svgSelection.property('__zoom', transform);
    }
  }

  private clusterColor(clusterId: number): string {
    return CLUSTER_TOKENS[Math.abs(clusterId) % CLUSTER_TOKENS.length]!;
  }

  private clusterLabel(clusterId: number): string {
    const cached = this.config.cachedLabels?.labels?.find((entry) => entry.clusterId === clusterId);
    if (cached?.label) return cached.label;
    return `Cluster ${clusterId + 1}`;
  }

  private resolveNumericFields(records: readonly DisplayRecord[]): { XField: string; YField: string } {
    const cfg = this.config as Record<string, unknown>;
    const cfgX = typeof cfg["xField"] === "string" && cfg["xField"] ? cfg["xField"] : null;
    const cfgY = typeof cfg["yField"] === "string" && cfg["yField"] ? cfg["yField"] : null;
    const hasFieldValue = (field: string): boolean =>
      records.some((r) => {
        const v = this.GetAllowedFieldValue(r, field);
        return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
      });
    if (cfgX && cfgY && !this.IsFieldDenied(cfgX) && !this.IsFieldDenied(cfgY) && hasFieldValue(cfgX) && hasFieldValue(cfgY)) {
      return { XField: cfgX, YField: cfgY };
    }
    if (!this.IsFieldDenied(this.xField) && !this.IsFieldDenied(this.yField) && hasFieldValue(this.xField) && hasFieldValue(this.yField)) {
      return { XField: this.xField, YField: this.yField };
    }
    const numericCandidates: string[] = [];
    for (const f of this.GetVisibleFields()) {
      if (f.DataType === "number") {
        if (hasFieldValue(f.Name)) numericCandidates.push(f.Name);
      }
    }
    if (numericCandidates.length < 2 && records[0]) {
      for (const key of Object.keys(records[0])) {
        if (this.IsFieldDenied(key) || numericCandidates.includes(key)) continue;
        if (hasFieldValue(key)) numericCandidates.push(key);
      }
    }
    return {
      XField: numericCandidates[0] ?? this.xField,
      YField: numericCandidates[1] ?? numericCandidates[0] ?? this.yField,
    };
  }

  private extractPoints(records: readonly DisplayRecord[]): EnrichedScatterPoint[] {
    const out: EnrichedScatterPoint[] = [];
    const cfg = this.config as Record<string, unknown>;
    const titleField = (typeof cfg["labelField"] === "string" && cfg["labelField"]) || this.schema?.TitleField || "Name";
    const { XField: resolvedX, YField: resolvedY } = this.resolveNumericFields(records);
    if (this.IsFieldDenied(resolvedX) || this.IsFieldDenied(resolvedY)) {
      return out;
    }
    const rawPts: Array<{ Id: string; X: number; Y: number; ExplicitCluster: number | null; Label: string; Record: DisplayRecord }> = [];
    records.forEach((rec, i) => {
      const xv = this.GetAllowedFieldValue(rec, resolvedX);
      const yv = this.GetAllowedFieldValue(rec, resolvedY);
      if (xv === null || xv === undefined || xv === "" || yv === null || yv === undefined || yv === "") return;
      const x = Number(xv);
      const y = Number(yv);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const clusterRaw = this.GetAllowedFieldValue(rec, this.clusterIdField);
      const parsedCluster = clusterRaw !== null && clusterRaw !== undefined && clusterRaw !== "" ? Number(clusterRaw) : NaN;
      const id = ResolveRecordKey(rec, this.keyField, i);
      rawPts.push({
        Id: id,
        X: x,
        Y: y,
        ExplicitCluster: Number.isFinite(parsedCluster) ? parsedCluster : null,
        Label: this.GetAllowedFieldText(rec, titleField, id),
        Record: rec,
      });
    });
    const hasExplicitClusters = rawPts.some((p) => p.ExplicitCluster !== null);
    const k = Math.max(1, Math.min(Number(this.config.k ?? 3) || 3, rawPts.length || 1));
    if (hasExplicitClusters || k <= 1 || rawPts.length < 3) {
      for (const p of rawPts) {
        out.push({ Id: p.Id, X: p.X, Y: p.Y, ClusterId: p.ExplicitCluster ?? 0, Label: p.Label, Record: p.Record });
      }
      return out;
    }
    // Deterministic quantile-seeded 2D k-means for real numeric datasets without precomputed ClusterID
    const sorted = [...rawPts].sort((a, b) => a.X - b.X || a.Y - b.Y);
    const centroids = Array.from({ length: k }, (_, c) => {
      const sample = sorted[Math.min(sorted.length - 1, Math.floor(((c + 0.5) * sorted.length) / k))]!;
      return { X: sample.X, Y: sample.Y };
    });
    const xVals = rawPts.map((p) => p.X);
    const yVals = rawPts.map((p) => p.Y);
    const xSpan = Math.max(1e-6, Math.max(...xVals) - Math.min(...xVals));
    const ySpan = Math.max(1e-6, Math.max(...yVals) - Math.min(...yVals));
    const assignments = new Array<number>(rawPts.length).fill(0);
    for (let iter = 0; iter < 8; iter++) {
      for (let i = 0; i < rawPts.length; i++) {
        const pt = rawPts[i]!;
        let bestC = 0;
        let bestDist = Infinity;
        for (let c = 0; c < k; c++) {
          const dx = (pt.X - centroids[c]!.X) / xSpan;
          const dy = (pt.Y - centroids[c]!.Y) / ySpan;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDist) { bestDist = d2; bestC = c; }
        }
        assignments[i] = bestC;
      }
      for (let c = 0; c < k; c++) {
        let sx = 0; let sy = 0; let cnt = 0;
        for (let i = 0; i < rawPts.length; i++) {
          if (assignments[i] === c) { sx += rawPts[i]!.X; sy += rawPts[i]!.Y; cnt++; }
        }
        if (cnt > 0) { centroids[c] = { X: sx / cnt, Y: sy / cnt }; }
      }
    }
    for (let i = 0; i < rawPts.length; i++) {
      const p = rawPts[i]!;
      out.push({ Id: p.Id, X: p.X, Y: p.Y, ClusterId: assignments[i]!, Label: p.Label, Record: p.Record });
    }
    return out;
  }
}
