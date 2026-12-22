import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComponentFixture } from '@angular/core/testing';
import { ClusterScatterCanvasComponent } from '@memberjunction/ng-cluster-scatter';
import { MJEntityCardComponent } from '@memberjunction/ng-entity-card';
import { MJEmptyStateComponent, MJAccordionModule } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import { ClusterScatterComponent } from './cluster-scatter.component';
import { ClusterPoint, ClusterInfo, ClusterSelectedEvent } from './clustering.types';

/**
 * DOM-level spec for <mj-cluster-scatter>. The component renders a pure SVG scatter
 * plot — no media APIs (no getUserMedia/AudioContext/WebRTC), so the visual surface is
 * honestly unit-testable in jsdom. The tooltip/detail panel render a child
 * <mj-entity-card> (standalone) plus the "Cluster Members" <mj-accordion-panel>, so both
 * MJEntityCardComponent and MJAccordionModule are registered — clicking a point opens that
 * panel, and without the accordion registered its render throws NG0304 as an unhandled error.
 *
 * autoDetect is used because ngOnChanges recomputes centroids during init, which would
 * otherwise trip the dev-mode NG0100 check on a single detectChanges().
 */
function renderScatter(inputs: Record<string, unknown> = {}): ComponentFixture<ClusterScatterComponent> {
  return renderComponentFixture(ClusterScatterComponent, {
    imports: [CommonModule, FormsModule, ClusterScatterCanvasComponent, MJEntityCardComponent, MJEmptyStateComponent, MJAccordionModule],
    declarations: [ClusterScatterComponent],
    inputs,
    autoDetect: true,
  });
}

const CLUSTERS: ClusterInfo[] = [
  { Id: 0, Label: 'Alpha', Color: '#5b8def', MemberCount: 2 },
  { Id: 1, Label: 'Beta', Color: '#34d399', MemberCount: 1 },
];

const POINTS: ClusterPoint[] = [
  { X: 100, Y: 100, ClusterId: 0, Label: 'P1', VectorKey: 'k1', Metadata: { Name: 'P1' } },
  { X: 200, Y: 200, ClusterId: 0, Label: 'P2', VectorKey: 'k2', Metadata: { Name: 'P2' } },
  { X: 600, Y: 400, ClusterId: 1, Label: 'P3', VectorKey: 'k3', Metadata: { Name: 'P3' } },
];

describe('ClusterScatterComponent (DOM)', () => {
  it('shows the empty state when there are no points and not loading', () => {
    const fixture = renderScatter({ Points: [], IsLoading: false });
    expect(query(fixture, 'mj-empty-state')).not.toBeNull();
    expect(text(fixture, 'mj-empty-state .mj-empty-state__title')).toBe('No data to display');
    expect(query(fixture, 'svg.scatter-svg')).toBeNull();
  });

  it('shows the loading overlay when IsLoading is true', () => {
    const fixture = renderScatter({ Points: [], IsLoading: true });
    expect(query(fixture, '.loading-overlay')).not.toBeNull();
    // Empty state is gated by !IsLoading, so it must NOT render while loading.
    expect(query(fixture, 'mj-empty-state')).toBeNull();
  });

  it('renders the SVG with one data-point circle per point', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS });
    expect(query(fixture, 'svg.scatter-svg')).not.toBeNull();
    expect(queryAll(fixture, 'circle.data-point').length).toBe(3);
  });

  it('renders the cluster legend with a row per cluster (cluster color mode)', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS, ShowLegend: true });
    expect(text(fixture, '.legend .legend-title')).toBe('Clusters');
    const labels = queryAll(fixture, '.legend .legend-label').map((l) => l.textContent?.trim());
    expect(labels).toEqual(['Alpha', 'Beta']);
  });

  it('hides the legend when ShowLegend is false', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS, ShowLegend: false });
    expect(query(fixture, '.legend')).toBeNull();
  });

  it('renders <mj-cluster-scatter-canvas> and projects <mj-entity-card> into tooltip/detail slots with keyboard & table a11y (F-4)', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS, EntityName: 'Contacts' });
    expect(query(fixture, 'mj-cluster-scatter-canvas')).not.toBeNull();
    expect(query(fixture, 'table.scatter-data-table')).not.toBeNull();

    // Hover opens tooltip slot with <mj-entity-card>
    fixture.componentInstance.OnPointMouseEnter(POINTS[0], new MouseEvent('mouseenter'));
    fixture.detectChanges();
    expect(query(fixture, '.tooltip mj-entity-card')).not.toBeNull();
    fixture.componentInstance.OnPointMouseLeave();
    fixture.detectChanges();

    // Keyboard selection navigates & opens detail drawer slot with <mj-entity-card>
    const canvas = fixture.componentInstance.Canvas!;
    canvas.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    canvas.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(fixture.componentInstance.SelectedPoint?.VectorKey).toBe('k1');
    expect(query(fixture, '.detail-panel mj-entity-card')).not.toBeNull();

    canvas.OnKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(fixture.componentInstance.ShowDetailPanel).toBe(false);
  });

  it('emits ClusterSelected when a legend item is clicked', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS, ShowLegend: true });
    const selected = capture<ClusterSelectedEvent>(fixture.componentInstance.ClusterSelected);
    (queryAll(fixture, '.legend .legend-select-btn')[1] as HTMLElement).click();
    expect(selected.length).toBe(1);
    expect(selected[0].ClusterId).toBe(1);
    expect(selected[0].Label).toBe('Beta');
  });

  it('emits PointClicked and SelectionChanged when a point is clicked', () => {
    const fixture = renderScatter({ Points: POINTS, Clusters: CLUSTERS });
    const clicked = capture<ClusterPoint>(fixture.componentInstance.PointClicked);
    const selectionChanged = capture<Set<string>>(fixture.componentInstance.SelectionChanged);
    (queryAll(fixture, 'circle.data-point')[0] as unknown as SVGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(clicked.length).toBe(1);
    expect(clicked[0].VectorKey).toBe('k1');
    expect(selectionChanged.length).toBe(1);
    expect(selectionChanged[0].has('k1')).toBe(true);
  });

  it('renders the entity legend (not cluster legend) when ColorBy is entity', () => {
    const entityPoints: ClusterPoint[] = [
      { X: 1, Y: 1, ClusterId: 0, Label: 'A', VectorKey: 'a', Metadata: { EntityName: 'Companies' } },
      { X: 2, Y: 2, ClusterId: 0, Label: 'B', VectorKey: 'b', Metadata: { EntityName: 'Contacts' } },
    ];
    const fixture = renderScatter({ Points: entityPoints, Clusters: CLUSTERS, ColorBy: 'entity', ShowLegend: true });
    expect(text(fixture, '.legend .legend-title')).toBe('Entities');
    const names = queryAll(fixture, '.legend .legend-label').map((l) => l.textContent?.trim());
    expect(names).toContain('Companies');
    expect(names).toContain('Contacts');
  });

  it('applies 3D projection on the next check after points change in place and keeps ties stable', () => {
    const points: ClusterPoint[] = POINTS.map(point => ({ ...point }));
    const fixture = renderScatter({ Points: points, Clusters: CLUSTERS });
    const plot = fixture.componentInstance;
    const circles = () => queryAll(fixture, 'circle.data-point');
    const compare = (ordered: ClusterPoint[]) => {
      const dots = circles();
      expect(dots).toHaveLength(ordered.length);
      ordered.forEach((point, i) => {
        expect(Number(dots[i].getAttribute('cx'))).toBeCloseTo(plot.PX(point));
        expect(Number(dots[i].getAttribute('cy'))).toBeCloseTo(plot.PY(point));
        expect(Number(dots[i].getAttribute('r'))).toBeCloseTo(plot.GetPointRadius(point));
        expect(Number(dots[i].getAttribute('opacity'))).toBeCloseTo(plot.GetPointOpacity(point));
      });
    };

    compare(points);
    plot.Yaw = plot.Pitch = 0;
    points[2].Z = 0;
    points[1].Z = 0;
    fixture.componentInstance.Canvas!.Refresh();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    compare([points[1], points[2], points[0]]);
    expect(plot.RenderPoints[0]).toBe(points[1]);
    expect(points.map(point => point.VectorKey)).toEqual(['k1', 'k2', 'k3']);

    plot.Yaw = Math.PI / 2;
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    compare([points[2], points[1], points[0]]);
    delete points[2].Z;
    delete points[1].Z;
    points[1].X = 375;
    fixture.componentInstance.Canvas!.Refresh();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    compare(points);
  });

  it('does not rescan the full array for each dot or sort comparison', () => {
    const points: ClusterPoint[] = Array.from({ length: 64 }, (_, i) => ({
      ...POINTS[i % POINTS.length], VectorKey: 'p' + i, X: i,
    }));
    const fixture = renderScatter({ Points: points, Clusters: CLUSTERS });
    const canvas = fixture.componentInstance.Canvas!;
    const dimension = vi.spyOn(canvas, 'Is3D', 'get');
    try {
      for (const z of [undefined, 0]) {
        points[points.length - 1].Z = z;
        dimension.mockClear();
        canvas.Refresh();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(dimension).toHaveBeenCalled();
        expect(dimension.mock.calls.length).toBeLessThan(points.length);
        expect(queryAll(fixture, 'circle.data-point')).toHaveLength(points.length);
      }
    } finally {
      dimension.mockRestore();
    }
  });

  it('keeps unary point callbacks and custom radius calculations on the render path', () => {
    const points: ClusterPoint[] = POINTS.map((point, i) => ({ ...point, Z: i * 100 }));
    const fixture = renderScatter({ Points: points, Clusters: CLUSTERS });
    const plot = fixture.componentInstance;
    const canvas = plot.Canvas!;
    expect(points.map(plot.PX.bind(plot))).toEqual(points.map(p => plot.PX(p)));
    expect(points.map(plot.PY.bind(plot))).toEqual(points.map(p => plot.PY(p)));
    expect(points.map(plot.GetPointRadius.bind(plot))).toEqual(points.map(p => plot.GetPointRadius(p)));
    expect(points.map(plot.GetPointOpacity.bind(plot))).toEqual(points.map(p => plot.GetPointOpacity(p)));
    canvas.GetPointRadius = point => point.VectorKey === 'k1' ? 17 : 13;
    canvas.Refresh();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const radii = queryAll(fixture, 'circle.data-point').map(dot => dot.getAttribute('r'));
    expect(radii.sort()).toEqual(['13', '13', '17']);
  });

  it('renders selection rings for externally-selected points', () => {
    const fixture = renderScatter({
      Points: POINTS,
      Clusters: CLUSTERS,
      SelectedPointIds: new Set<string>(['k1']),
    });
    expect(queryAll(fixture, 'circle.selection-ring').length).toBe(1);
  });

  it('renders SVG convex hull polygons, floating semantic badges, 2-sigma outlier rings, and hover k-NN lines', () => {
    const densePoints: ClusterPoint[] = [
      { X: 100, Y: 100, ClusterId: 0, Label: 'C1', VectorKey: 'c1', Metadata: { Name: 'C1' } },
      { X: 110, Y: 105, ClusterId: 0, Label: 'C2', VectorKey: 'c2', Metadata: { Name: 'C2' } },
      { X: 105, Y: 115, ClusterId: 0, Label: 'C3', VectorKey: 'c3', Metadata: { Name: 'C3' } },
      { X: 98, Y: 108, ClusterId: 0, Label: 'C4', VectorKey: 'c4', Metadata: { Name: 'C4' } },
      { X: 102, Y: 102, ClusterId: 0, Label: 'C5', VectorKey: 'c5', Metadata: { Name: 'C5' } },
      { X: 108, Y: 110, ClusterId: 0, Label: 'C6', VectorKey: 'c6', Metadata: { Name: 'C6' } },
      { X: 450, Y: 450, ClusterId: 0, Label: 'Outlier', VectorKey: 'out1', Metadata: { Name: 'Outlier' } },
    ];
    const fixture = renderScatter({
      Points: densePoints,
      Clusters: [{ Id: 0, Label: 'Core Cluster', Color: '#5b8def', MemberCount: 7 }],
      ShowConvexHulls: true,
      ShowOutlierCallouts: true,
      ShowSemanticLabels: true,
      NeighborHighlightCount: 3,
    });

    expect(queryAll(fixture, '[data-testid="cluster-hull-polygon"]').length).toBe(1);
    expect(queryAll(fixture, '[data-testid="cluster-semantic-badge"]').length).toBe(1);
    expect(queryAll(fixture, '[data-testid="cluster-outlier-ring"]').length).toBe(1);

    // Hovering a point highlights k=3 nearest neighbors with connector lines
    fixture.componentInstance.OnPointMouseEnter(densePoints[0], new MouseEvent('mouseenter'));
    fixture.detectChanges();
    expect(queryAll(fixture, '[data-testid="cluster-knn-line"]').length).toBe(3);

    // Clicking the hull emits ClusterSelected
    const selected = capture<ClusterSelectedEvent>(fixture.componentInstance.ClusterSelected);
    fixture.componentInstance.OnHullClick(0, new MouseEvent('click'));
    expect(selected.length).toBe(1);
    expect(selected[0].Label).toBe('Core Cluster');
  });

  it('updates SVG hull badge text, truncates long labels cleanly within max pill width, and refreshes hulls on CommitLabelEdit', () => {
    const densePoints: ClusterPoint[] = [
      { X: 200, Y: 200, ClusterId: 0, Label: 'C1', VectorKey: 'c1', Metadata: { Name: 'C1' } },
      { X: 220, Y: 210, ClusterId: 0, Label: 'C2', VectorKey: 'c2', Metadata: { Name: 'C2' } },
      { X: 210, Y: 230, ClusterId: 0, Label: 'C3', VectorKey: 'c3', Metadata: { Name: 'C3' } },
    ];
    const fixture = renderScatter({
      Points: densePoints,
      Clusters: [{ Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 }],
      ShowConvexHulls: true,
      ShowSemanticLabels: true,
    });

    expect(text(fixture, '[data-testid="cluster-semantic-badge"] text')).toBe('Cluster 1 (3)');

    // Updating Clusters with a fresh immutable array reference refreshes SVG hull badges + truncates long labels
    const longLabel = 'Sales and Financial Performance Analytics Reporting Queries';
    fixture.componentRef.setInput('Clusters', [
      { Id: 0, Label: longLabel, Color: '#5b8def', MemberCount: 3 },
    ]);
    fixture.detectChanges();

    const badgeText = text(fixture, '[data-testid="cluster-semantic-badge"] text');
    const badgeTitle = query(fixture, '[data-testid="cluster-semantic-badge"] title')?.textContent?.trim();
    const badgeRectWidth = Number(
      query(fixture, '[data-testid="cluster-semantic-badge"] rect')?.getAttribute('width')
    );

    expect(badgeText).toContain('… (3)');
    expect(badgeTitle).toBe(`${longLabel} (3)`);
    expect(badgeRectWidth).toBeLessThanOrEqual(260);
    expect(badgeRectWidth).toBeGreaterThanOrEqual(80);

    // Inline CommitLabelEdit immediately refreshes the SVG hull badge and emits LabelEdited
    const edited = capture<{ ClusterId: number; OldLabel: string; NewLabel: string }>(
      fixture.componentInstance.LabelEdited
    );
    fixture.componentInstance.EditingClusterId = 0;
    fixture.componentInstance.EditingLabelDraft = 'Revenue Insights';
    fixture.componentInstance.CommitLabelEdit(fixture.componentInstance.Clusters[0]);
    fixture.detectChanges();

    expect(edited).toEqual([{ ClusterId: 0, OldLabel: longLabel, NewLabel: 'Revenue Insights' }]);
    expect(text(fixture, '[data-testid="cluster-semantic-badge"] text')).toBe('Revenue Insights (3)');
  });
});
