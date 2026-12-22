import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { ClusterScatterCanvasComponent } from '../lib/cluster-scatter.component';
import {
  BeforePointClickEventArgs,
  BeforeViewportZoomEventArgs,
} from '../lib/cluster-scatter.events';
import type { ClusterScatterCluster, ClusterScatterPoint } from '../lib/cluster-scatter.types';

const SAMPLE_POINTS: ClusterScatterPoint[] = [
  { X: 100, Y: 100, ClusterId: 0, Label: 'Alpha', VectorKey: 'a', Metadata: { Group: 'Core' } },
  { X: 140, Y: 120, ClusterId: 0, Label: 'Beta', VectorKey: 'b', Metadata: { Group: 'Core' } },
  { X: 120, Y: 160, ClusterId: 0, Label: 'Gamma', VectorKey: 'c', Metadata: { Group: 'Core' } },
  { X: 500, Y: 500, ClusterId: 1, Label: 'Delta', VectorKey: 'd', Metadata: { Group: 'Edge' } },
];

const SAMPLE_CLUSTERS: ClusterScatterCluster[] = [
  { Id: 0, Label: 'Core', Color: '#5b8def', MemberCount: 3 },
  { Id: 1, Label: 'Edge', Color: '#34d399', MemberCount: 1 },
];

describe('ClusterScatterCanvasComponent (L1A standalone)', () => {
  it('computes convex hulls and exposes accessible data table without MJ deps', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    expect(comp.ClusterHulls.length).toBe(2);
    expect(query(fixture, 'table.scatter-data-table')).not.toBeNull();
    expect(query(fixture, 'svg[role="img"]')).not.toBeNull();
  });

  it('supports cancelable BeforePointClick and BeforeZoom via MJCancellableEventArgs', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    let clicked = 0;
    comp.AfterPointClick.subscribe(() => clicked++);
    comp.BeforePointClick.subscribe((e: BeforePointClickEventArgs<ClusterScatterCanvasComponent>) => {
      e.Cancel = true;
    });
    comp.OnPointClick(SAMPLE_POINTS[0]);
    expect(clicked).toBe(0);

    const beforeViewBox = comp.ViewBoxString;
    comp.BeforeZoom.subscribe((e: BeforeViewportZoomEventArgs<ClusterScatterCanvasComponent>) => {
      e.Cancel = true;
    });
    comp.ZoomIn();
    expect(comp.ViewBoxString).toBe(beforeViewBox);
  });

  it('supports keyboard navigation, selection, and table toggle', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.HighlightedKey).toBe('a');
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(comp.IsSelected(SAMPLE_POINTS[0])).toBe(true);
    expect(comp.ShowDetailPanel).toBe(true);

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(comp.ShowDetailPanel).toBe(false);

    comp.ToggleAccessibleTable();
    fixture.detectChanges();
    expect(comp.ShowAccessibleTable).toBe(true);
  });

  it('does not preventDefault on Enter dispatched from the Open Record button after arrow navigation (F-6)', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;

    // Arrow navigate to first point and select it with Enter to open the detail panel
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(comp.ShowDetailPanel).toBe(true);
    expect(comp.SelectedPoint?.VectorKey).toBe('a');

    // Move focus index to second point so a hijacked Enter would overwrite SelectedPoint
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.HighlightedKey).toBe('b');

    const openBtn = query(fixture, 'button.detail-open-btn');
    expect(openBtn).not.toBeNull();

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    openBtn!.dispatchEvent(enterEvent);

    expect(enterEvent.defaultPrevented).toBe(false);
    expect(comp.SelectedPoint?.VectorKey).toBe('a');
  });
});
