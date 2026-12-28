import { describe, it, expect } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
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

describe('ClusterScatterCanvasComponent (L1A pure containment over MJClusterScatterController)', () => {
  it('mounts MJClusterScatterController inside .mj-ng-l1-host, computes L1 hulls, and destroys cleanly', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    expect(comp.Controller).not.toBeNull();
    expect(comp.Controller!.IsMounted).toBe(true);
    expect(comp.ClusterHulls.length).toBe(2);
    expect(query(fixture, '.mj-ng-l1-host [data-mj-cluster="true"]')).not.toBeNull();
    expect(query(fixture, '[role="figure"]')).not.toBeNull();
    expect(query(fixture, 'svg[role="group"]')).not.toBeNull();
    expect(query(fixture, 'table')).not.toBeNull();
    expect(queryAll(fixture, '[data-point-id]').length).toBe(4);

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('bridges synchronous cancelable BeforePointClick through MJClusterScatterController and BeforeZoom', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    let clicked = 0;
    comp.AfterPointClick.subscribe(() => clicked++);
    const vetoSub = comp.BeforePointClick.subscribe((e: BeforePointClickEventArgs<ClusterScatterCanvasComponent>) => {
      e.Cancel = true;
      e.CancelReason = 'locked';
    });
    comp.OnPointClick(SAMPLE_POINTS[0]);
    expect(clicked).toBe(0);

    vetoSub.unsubscribe();
    comp.OnPointClick(SAMPLE_POINTS[0]);
    expect(clicked).toBe(1);
    expect(comp.SelectedPoint?.VectorKey).toBe('a');

    const beforeViewBox = comp.ViewBoxString;
    comp.BeforeZoom.subscribe((e: BeforeViewportZoomEventArgs<ClusterScatterCanvasComponent>) => {
      e.Cancel = true;
    });
    comp.ZoomIn();
    expect(comp.ViewBoxString).toBe(beforeViewBox);
  });

  it('supports keyboard navigation, selection, detail panel toggle, and accessible table toggle', () => {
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

  it('does not hijack Enter dispatched from a child button element (F-6)', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(comp.SelectedPoint?.VectorKey).toBe('a');

    comp.OnKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(comp.HighlightedKey).toBe('b');

    const btn = fixture.nativeElement.querySelector('button') as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    btn!.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(false);
    expect(comp.SelectedPoint?.VectorKey).toBe('a');
  });

  it('projects EmptyTemplate into MJClusterScatterController RenderEmpty slot via ViewContainerRef', () => {
    @Component({
      standalone: true,
      imports: [ClusterScatterCanvasComponent],
      template: `
        <mj-cluster-scatter-canvas [Points]="[]" [EmptyTemplate]="emptyTpl"></mj-cluster-scatter-canvas>
        <ng-template #emptyTpl><div class="custom-cluster-empty">No clusters yet</div></ng-template>
      `,
    })
    class HostComponent {}

    TestBed.configureTestingModule({ imports: [HostComponent] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();

    const emptyEl = fixture.nativeElement.querySelector('.custom-cluster-empty') as HTMLElement | null;
    expect(emptyEl?.textContent).toContain('No clusters yet');
  });

  it('round-trips viewport transforms, zoom-to-cluster, and state API', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS },
    });
    const comp = fixture.componentInstance;
    comp.SetViewportTransform({ TranslateX: 50, TranslateY: -25, Scale: 2 });
    const vt = comp.GetViewportTransform();
    expect(vt.TranslateX).toBeCloseTo(50);
    expect(vt.TranslateY).toBeCloseTo(-25);
    expect(vt.Scale).toBeCloseTo(2);

    comp.ZoomToCluster(0);
    expect(comp.ViewBox[0]).toBe(20);
    expect(comp.ViewBox[1]).toBe(20);

    const state = comp.GetState();
    comp.ResetViewport();
    expect(comp.ViewBox).toEqual([0, 0, 1000, 700]);
    comp.ApplyState(state);
    expect(comp.ViewBox[0]).toBeCloseTo(20);
  });

  it('forwards HideTableToggle to L1 controller and emits ClusterSelected when legend or semantic badge is clicked', () => {
    const fixture = renderComponentFixture(ClusterScatterCanvasComponent, {
      imports: [ClusterScatterCanvasComponent],
      inputs: { Points: SAMPLE_POINTS, Clusters: SAMPLE_CLUSTERS, HideTableToggle: true },
    });
    const comp = fixture.componentInstance;

    expect(query(fixture, '[data-mj-table-toggle="true"]')).toBeNull();
    expect(query(fixture, '[data-mj-a11y-bar="true"]')?.classList.contains('mj-a11y-sr-only')).toBe(true);

    const selectedClusters: Array<{ ClusterId: number; Label: string; MemberCount: number }> = [];
    comp.ClusterSelected.subscribe((e) => {
      selectedClusters.push({ ClusterId: e.ClusterId, Label: e.Label, MemberCount: e.MemberCount });
    });

    const legendBtn = query(fixture, '[data-mj-cluster-legend] [data-mj-select-cluster="0"]') as HTMLButtonElement | null;
    expect(legendBtn).not.toBeNull();
    legendBtn!.click();
    expect(selectedClusters).toEqual([{ ClusterId: 0, Label: 'Core', MemberCount: 3 }]);

    const badge = query(fixture, '[data-cluster-badge="1"]') as SVGGElement | null;
    expect(badge).not.toBeNull();
    badge!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(selectedClusters[1]).toEqual({ ClusterId: 1, Label: 'Edge', MemberCount: 1 });
  });
});
