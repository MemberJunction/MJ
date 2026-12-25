import { describe, it, expect, beforeEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ClusterScatterCanvasComponent } from '@memberjunction/ng-cluster-scatter';
import { MJEntityCardComponent } from '@memberjunction/ng-entity-card';
import { MJEmptyStateComponent, MJAccordionModule } from '@memberjunction/ng-ui-components';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ClusterPoint, ClusterInfo, CLUSTER_COLORS, ViewportTransform } from './clustering.types';
import { ClusterScatterComponent } from './cluster-scatter.component';

// ================================================================
// Helpers
// ================================================================

function makePoints(count: number, clusterId: number = 0): ClusterPoint[] {
    return Array.from({ length: count }, (_, i) => ({
        X: 100 + i * 50,
        Y: 200 + i * 30,
        ClusterId: clusterId,
        Label: `Point ${i}`,
        VectorKey: `vec-${i}`,
        Metadata: { index: i },
    }));
}

function makeClusters(count: number): ClusterInfo[] {
    return Array.from({ length: count }, (_, i) => ({
        Id: i,
        Label: `Cluster ${i + 1}`,
        Color: CLUSTER_COLORS[i % CLUSTER_COLORS.length],
        MemberCount: 5,
    }));
}

function createComponent(): { comp: ClusterScatterComponent; sync: () => void } {
    const fixture = renderComponentFixture(ClusterScatterComponent, {
        imports: [CommonModule, FormsModule, ClusterScatterCanvasComponent, MJEntityCardComponent, MJEmptyStateComponent, MJAccordionModule],
        declarations: [ClusterScatterComponent],
        autoDetect: true,
    });
    return {
        comp: fixture.componentInstance,
        sync: () => {
            fixture.changeDetectorRef.markForCheck();
            fixture.detectChanges();
        },
    };
}

// ================================================================
// Tests
// ================================================================

describe('ClusterScatterComponent (thin L2A wrapper delegation)', () => {
    let comp: ClusterScatterComponent;
    let sync: () => void;

    beforeEach(() => {
        const ctx = createComponent();
        comp = ctx.comp;
        sync = ctx.sync;
    });

    it('exposes the expected defaults and delegates ViewBox to the L1A canvas', () => {
        expect(comp.Points).toEqual([]);
        expect(comp.Clusters).toEqual([]);
        expect(comp.IsLoading).toBe(false);
        expect(comp.DotRadius).toBe(5);
        expect(comp.DotOpacity).toBe(0.75);
        expect(comp.HighlightRadius).toBe(8);
        expect(comp.ShowLegend).toBe(true);
        expect(comp.ShowTooltip).toBe(true);
        expect(comp.TooltipFields).toEqual([]);
        expect(comp.ColorPalette).toEqual([]);
        expect(comp.EnableZoom).toBe(true);
        expect(comp.EnablePan).toBe(true);
        expect(comp.AnimateTransitions).toBe(true);
        expect(comp.MinZoom).toBe(0.5);
        expect(comp.MaxZoom).toBe(10);
        expect(comp.ViewBox).toEqual([0, 0, 1000, 700]);
        expect(comp.GetViewBoxString()).toBe('0 0 1000 700');

        comp.ViewBox = [50, 100, 800, 600];
        expect(comp.GetViewBoxString()).toBe('50 100 800 600');
        expect(comp.Canvas?.ViewBox).toEqual([50, 100, 800, 600]);
    });

    it('delegates point color, radius, opacity, and cluster labels to the L1A canvas', () => {
        const outlier: ClusterPoint = { X: 0, Y: 0, ClusterId: -1, Label: '', VectorKey: 'o', Metadata: {} };
        expect(comp.GetPointColor(outlier)).toBe('var(--mj-text-muted)');
        expect(comp.GetClusterColor(-1)).toBe('var(--mj-text-muted)');
        expect(comp.GetClusterLabel(outlier)).toBe('Outlier');

        comp.Clusters = makeClusters(3);
        sync();
        const point: ClusterPoint = { X: 0, Y: 0, ClusterId: 1, Label: '', VectorKey: 'p', Metadata: {} };
        expect(comp.GetPointColor(point)).toBe(CLUSTER_COLORS[1]);
        expect(comp.GetClusterLabelById(0)).toBe('Cluster 1');
        expect(comp.GetClusterLabelById(99)).toBe('');

        comp.DotRadius = 10;
        comp.HighlightRadius = 15;
        comp.SelectedPointIds = new Set(['p']);
        sync();
        expect(comp.GetPointRadius(point)).toBe(15);
        expect(comp.GetPointOpacity(point)).toBe(0.75);
    });

    it('round-trips viewport transforms, zoom-to-cluster, and reset zoom through the canvas', () => {
        const saved: ViewportTransform = { TranslateX: 75, TranslateY: -30, Scale: 1.5 };
        comp.SetViewportTransform(saved);
        const restored = comp.GetViewportTransform();
        expect(restored.TranslateX).toBeCloseTo(75);
        expect(restored.TranslateY).toBeCloseTo(-30);
        expect(restored.Scale).toBeCloseTo(1.5);

        comp.Points = [
            { X: 200, Y: 300, ClusterId: 1, Label: '', VectorKey: 'a', Metadata: {} },
            { X: 400, Y: 500, ClusterId: 1, Label: '', VectorKey: 'b', Metadata: {} },
        ];
        sync();
        comp.ZoomToCluster(1);
        expect(comp.ViewBox[0]).toBe(120);
        expect(comp.ViewBox[1]).toBe(220);
        expect(comp.ViewBox[2]).toBe(360);
        expect(comp.ViewBox[3]).toBe(360);

        comp.ResetZoom();
        expect(comp.ViewBox).toEqual([0, 0, 1000, 700]);
    });

    it('delegates selection, highlight cluster, visible points, and detail panel controls', () => {
        comp.Points = makePoints(3, 0);
        comp.Clusters = makeClusters(1);
        sync();
        expect(comp.GetVisiblePoints()).toHaveLength(3);

        comp.SelectPoints(['vec-0', 'vec-1']);
        expect(comp.SelectedPointIds.has('vec-0')).toBe(true);
        expect(comp.SelectedPointIds.has('vec-1')).toBe(true);

        comp.HighlightCluster(0);
        expect(comp.SelectedPointIds.size).toBe(3);

        comp.OnPointClick(comp.Points[0]);
        expect(comp.ShowDetailPanel).toBe(true);
        expect(comp.SelectedPoint?.VectorKey).toBe('vec-0');

        expect(comp.ClusterMembersExpanded).toBe(true);
        comp.ToggleClusterMembers();
        expect(comp.ClusterMembersExpanded).toBe(false);

        comp.CloseDetailPanel();
        expect(comp.ShowDetailPanel).toBe(false);
        expect(comp.SelectedPoint).toBeNull();

        comp.ClearSelection();
        expect(comp.SelectedPointIds.size).toBe(0);
        expect(comp.HighlightedKey).toBeNull();
    });

    it('bridges cancelable BeforePointClick events from L1A canvas', () => {
        comp.Points = makePoints(2, 0);
        comp.Clusters = makeClusters(1);
        sync();

        let clicked = 0;
        comp.PointClicked.subscribe(() => clicked++);
        comp.BeforePointClick.subscribe((e) => {
            e.Cancel = true;
        });

        comp.OnPointClick(comp.Points[0]);
        expect(clicked).toBe(0);
    });
});
