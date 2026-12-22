import { describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import { ExpectNoAxeViolations, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { GraphEdge, GraphNode } from '../models/graph-models';
import { GraphViewComponent } from './graph-view.component';
import {
    BeforeCategoryFilterEventArgs,
    BeforeEdgeSelectEventArgs,
    BeforeHopExpandEventArgs,
    BeforeLayoutChangeEventArgs,
    BeforeNodeActionEventArgs,
    BeforeNodeSelectEventArgs,
    LayoutChangedEventArgs,
    NodeSelectedEventArgs,
} from '../events/graph-events';

function node(id: string, category = 'person', label = id): GraphNode {
    return { ID: id, Label: label, Category: category };
}

function edge(id: string, source: string, target: string, label = id): GraphEdge {
    return { ID: id, SourceID: source, TargetID: target, Label: label };
}

function graph(nodes: GraphNode[], edges: GraphEdge[]) {
    const fixture = RenderComponentFixture(GraphViewComponent, {
        inputs: { Nodes: nodes, Edges: edges, LayoutMode: 'grid', AutoFitOnLoad: false },
    });
    const coordinates = (selector: string, attributes: string[]) => QueryAll(fixture, selector).map(
        element => attributes.map(name => Number(element.getAttribute(name)))
    );
    return {
        fixture,
        view: fixture.componentInstance,
        refresh: () => {
            fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
            fixture.detectChanges();
        },
        lines: () => coordinates('line.mj-edge-path', ['x1', 'y1', 'x2', 'y2']),
        labels: () => coordinates('text.mj-edge-text', ['x', 'y']),
    };
}

describe('GraphViewComponent edge geometry', () => {
    it('uses the first normalized endpoint, including zero, fallback and dangling coordinates', () => {
        const nodes = [node('A'), node(' a '), node('B')];
        const chart = graph(nodes, [edge('ab', ' a', 'b'), edge('ac', 'A', 'missing')]);
        Object.assign(nodes[0], { X: 0, x: 45, Y: 16 });
        Object.assign(nodes[1], { X: 99, Y: 98 });
        Object.assign(nodes[2], { X: undefined, x: 20, Y: undefined, y: 44 });
        chart.refresh();
        expect(chart.lines()).toEqual([[0, 16, 20, 44], [0, 16, 0, 0]]);
        expect(chart.labels()).toEqual([[10, 26], [0, 4]]);

        nodes.reverse();
        nodes[0].Y = 12;
        chart.refresh();
        expect(chart.lines()).toEqual([[99, 98, 20, 12], [99, 98, 0, 0]]);
    });

    it('rebuilds after a missing node appears and after a category filter removes an edge', () => {
        const nodes = [node('A'), node('B'), node('C', 'group')];
        const edges = [edge('ab', 'A', 'B'), edge('ad', 'A', 'D')];
        const chart = graph(nodes, edges);
        expect(chart.lines()[1].slice(2)).toEqual([0, 0]);
        nodes[2].ID = 'D';
        nodes[2].X = 19;
        chart.refresh();
        expect(chart.lines()[1][2]).toBe(19);
        chart.view.ActiveCategoryFilter = 'person';
        chart.view.ApplyFilters();
        chart.refresh();
        expect(chart.lines()).toHaveLength(1);
        edges[0].TargetID = 'A';
        chart.refresh();
        expect(chart.lines()[0].slice(2)).toEqual(chart.lines()[0].slice(0, 2));
    });

    it('preserves unary custom axis callbacks, their receiver and the label calls', () => {
        const chart = graph([node('A'), node('B')], [edge('ab', 'A', 'B'), edge('ba', 'B', 'A')]);
        const calls: string[] = [];
        chart.view.GetNodeX = function(id) {
            expect(this).toBe(chart.view);
            expect(arguments).toHaveLength(1);
            calls.push(id);
            return id === 'A' ? 3 : 7;
        };
        chart.refresh();
        expect(chart.lines().map(line => line[0])).toEqual([3, 7]);
        expect(chart.labels().map(label => label[0])).toEqual([5, 5]);
        expect(calls.slice(0, 8)).toEqual(['A', 'B', 'A', 'B', 'B', 'A', 'B', 'A']);
    });

    it('stops at the last requested endpoint and leaves distant IDs untouched by edge lookup', () => {
        let reads = 0;
        const tail = { ...node('Tail'), get ID() { reads++; return 'Tail'; } };
        const edges: GraphEdge[] = [];
        const chart = graph([node('A'), node('B'), tail], edges);
        reads = 0;
        chart.refresh();
        const withoutEdges = reads;
        edges.push(edge('ab', 'A', 'B'), edge('ba', 'B', 'A'));
        reads = 0;
        chart.refresh();
        expect(chart.lines()).toHaveLength(2);
        expect(reads).toBe(withoutEdges);
    });

    it('delegates both labels and lines when only Y is customized', () => {
        const chart = graph([node('A'), node('B')], [edge('ab', 'A', 'B')]);
        chart.view.GetNodeY = id => id === 'A' ? 14 : 22;
        chart.refresh();
        expect(chart.lines().map(line => [line[1], line[3]])).toEqual([[14, 22]]);
        expect(chart.labels()[0][1]).toBe(14);
    });

    it('shares node visits across endpoints and labels within a check', () => {
        let reads = 0;
        const nodes = Array.from({ length: 64 }, (_, i) => {
            const id = 'n' + i;
            return { ...node(id), get ID() { reads++; return id; } };
        });
        const edges = nodes.map((item, i) => edge('e' + i, item.ID, 'n63'));
        const chart = graph(nodes, edges);
        reads = 0;
        chart.refresh();
        expect(chart.lines()).toHaveLength(edges.length);
        expect(reads).toBeGreaterThan(0);
        expect(reads).toBeLessThan(nodes.length * edges.length);
    });
});

describe('GraphViewComponent pure L1A engine, events & WCAG 2.1 AA', () => {
    it('wires L0 GraphLayoutEngine across all 4 layouts and populates graph stats', () => {
        const nodes = [node('n1', 'person', 'Alice'), node('n2', 'organization', 'Acme'), node('n3', 'group', 'Board')];
        const edges = [edge('e1', 'n1', 'n2', 'WorksAt'), edge('e2', 'n2', 'n3', 'ReportsTo'), edge('e3', 'n3', 'n1', 'Chairs')];
        const chart = graph(nodes, edges);
        for (const mode of ['force', 'circular', 'hierarchy', 'grid'] as const) {
            chart.view.SetLayoutMode(mode);
            expect(chart.view.LayoutMode).toBe(mode);
            expect(nodes.every((n) => Number.isFinite(n.X) && Number.isFinite(n.Y))).toBe(true);
        }
        expect(chart.view.ConnectedComponentCount).toBe(1);
        expect(chart.view.HasCycles).toBe(true);
    });

    it('filters N-hop neighborhood via L0 GraphLayoutEngine and clears cleanly', () => {
        const nodes = [node('a'), node('b'), node('c'), node('d')];
        const edges = [edge('e1', 'a', 'b'), edge('e2', 'b', 'c'), edge('e3', 'c', 'd')];
        const chart = graph(nodes, edges);
        chart.view.FilterByNeighborhood('a', 1);
        expect(chart.view.FilteredNodes.map((n) => n.ID)).toEqual(['a', 'b']);
        expect(chart.view.NeighborhoodFocusNodeId).toBe('a');
        chart.view.ClearNeighborhoodFilter();
        expect(chart.view.FilteredNodes).toHaveLength(4);
        expect(chart.view.NeighborhoodFocusNodeId).toBeNull();
    });

    it('emits canonical L0 MJCancellableEventArgs subclasses and supports synchronous veto', () => {
        const nodes = [node('n1', 'person', 'Alice'), node('n2', 'group', 'Core')];
        const edges = [edge('e1', 'n1', 'n2', 'MemberOf')];
        const chart = graph(nodes, edges);

        const selected = vi.fn();
        chart.view.NodeSelected.subscribe(selected);
        chart.view.BeforeNodeSelect.subscribe((e: BeforeNodeSelectEventArgs) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
            e.CancelReason = 'locked';
        });
        chart.view.OnNodeClick(nodes[0], new MouseEvent('click'));
        expect(selected).not.toHaveBeenCalled();

        const layoutAfter: LayoutChangedEventArgs[] = [];
        chart.view.LayoutChanged.subscribe((e) => {
            expect(e).toBeInstanceOf(MJEventArgs);
            layoutAfter.push(e);
        });
        chart.view.BeforeLayoutChange.subscribe((e: BeforeLayoutChangeEventArgs) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
        });
        chart.view.SetLayoutMode('circular');
        expect(layoutAfter).toHaveLength(0);
        expect(chart.view.LayoutMode).toBe('grid');

        expect(new BeforeEdgeSelectEventArgs(edges[0])).toBeInstanceOf(MJCancellableEventArgs);
        expect(new BeforeHopExpandEventArgs(nodes[0], 2, 1)).toBeInstanceOf(MJCancellableEventArgs);
        expect(new BeforeNodeActionEventArgs(nodes[0], 'approve')).toBeInstanceOf(MJCancellableEventArgs);
        expect(new BeforeCategoryFilterEventArgs('person', null)).toBeInstanceOf(MJCancellableEventArgs);
        expect(new NodeSelectedEventArgs(nodes[0])).toBeInstanceOf(MJEventArgs);
    });

    it('supports keyboard interaction, screen-reader tables, and state export/restore', () => {
        const nodes = [node('n1', 'person', 'Alice'), node('n2', 'group', 'Core')];
        const edges = [edge('e1', 'n1', 'n2', 'MemberOf')];
        const chart = graph(nodes, edges);
        chart.refresh();

        const srTables = QueryAll(chart.fixture, '.mj-sr-only table');
        expect(srTables.length).toBe(2);

        const selected = vi.fn();
        chart.view.NodeSelected.subscribe(selected);
        chart.view.OnNodeKeyDown(nodes[0], new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(selected).toHaveBeenCalledTimes(1);
        expect(chart.view.LiveAnnouncement).toContain('Alice');

        chart.view.OnNodeKeyDown(nodes[0], new KeyboardEvent('keydown', { key: 'f' }));
        expect(chart.view.NeighborhoodFocusNodeId).toBe('n1');

        const state = chart.view.GetState();
        chart.view.ClearNeighborhoodFilter();
        chart.view.ClearSelection();
        chart.view.ApplyState(state);
        expect(chart.view.SelectedNode?.ID).toBe('n1');
        expect(chart.view.NeighborhoodFocusNodeId).toBe('n1');

        const csv = chart.view.Export('csv');
        expect(csv).toContain('Type,ID,Label,CategoryOrSource,StatusOrTarget');
        const json = JSON.parse(chart.view.Export('json')) as { Nodes: unknown[]; Edges: unknown[] };
        expect(json.Nodes).toHaveLength(2);
        expect(json.Edges).toHaveLength(1);
    });

    it('uses role="group" for interactive SVGs, role="img" when empty, and passes axe checks', async () => {
        const nodes = [node('n1', 'person', 'Alice'), node('n2', 'group', 'Core')];
        const edges = [edge('e1', 'n1', 'n2', 'MemberOf')];
        const interactive = graph(nodes, edges);
        const svg = interactive.fixture.nativeElement.querySelector('svg.mj-graph-svg-canvas') as SVGSVGElement;
        expect(svg.getAttribute('role')).toBe('group');
        expect(svg.getAttribute('aria-label')).toBeTruthy();
        await ExpectNoAxeViolations(interactive.fixture);

        const empty = graph([], []);
        const emptySvg = empty.fixture.nativeElement.querySelector('svg.mj-graph-svg-canvas') as SVGSVGElement;
        expect(emptySvg.getAttribute('role')).toBe('img');
        await ExpectNoAxeViolations(empty.fixture);
    });

    it('tiers hierarchy layout by ParentID, HopDistance, and keeps real-edge stats clean', () => {
        const parentOnly: GraphNode[] = [
            { ID: 'root', Label: 'Root', Category: 'Domain' },
            { ID: 'child', Label: 'Child', Category: 'Policy', ParentID: 'ROOT' },
            { ID: 'grandchild', Label: 'Grandchild', Category: 'Metric', ParentID: 'child' },
        ];
        const chart = graph(parentOnly, []);
        chart.view.SetLayoutMode('hierarchy');

        expect(parentOnly[0].Y).toBeLessThan(parentOnly[1].Y!);
        expect(parentOnly[1].Y).toBeLessThan(parentOnly[2].Y!);
        expect(parentOnly[1].Y! - parentOnly[0].Y!).toBeGreaterThanOrEqual(140);
        expect(parentOnly[2].Y! - parentOnly[1].Y!).toBeGreaterThanOrEqual(140);
        // Synthetic layout-only parent edges must not distort real graph metrics.
        expect(chart.view.ConnectedComponentCount).toBe(3);
        expect(chart.view.HasCycles).toBe(false);

        // Shortcut edge must not collapse ParentID depth.
        const shortcut = graph(parentOnly, [edge('shortcut', 'root', 'grandchild')]);
        shortcut.view.SetLayoutMode('hierarchy');
        expect(parentOnly[1].Y!).toBeGreaterThan(parentOnly[0].Y!);
        expect(parentOnly[2].Y!).toBeGreaterThan(parentOnly[1].Y!);

        // Explicit HopDistance tiers nodes with no edges or ParentID.
        const hopNodes: GraphNode[] = [
            { ID: 'h0', Label: 'H0', Category: 'person', HopDistance: 0 },
            { ID: 'h1', Label: 'H1', Category: 'person', HopDistance: 1 },
            { ID: 'h2', Label: 'H2', Category: 'person', HopDistance: 2 },
        ];
        const hopChart = graph(hopNodes, []);
        hopChart.view.SetLayoutMode('hierarchy');
        expect(hopNodes[0].Y).toBeLessThan(hopNodes[1].Y!);
        expect(hopNodes[1].Y).toBeLessThan(hopNodes[2].Y!);

        // ParentID cycles terminate cleanly.
        const cyclic: GraphNode[] = [
            { ID: 'c1', Label: 'C1', Category: 'person', ParentID: 'c2' },
            { ID: 'c2', Label: 'C2', Category: 'person', ParentID: 'c1' },
        ];
        const cyclicChart = graph(cyclic, []);
        cyclicChart.view.SetLayoutMode('hierarchy');
        expect(cyclic.every((n) => Number.isFinite(n.X) && Number.isFinite(n.Y))).toBe(true);
    });

    it('keeps ParentID root at depth 0 when non-parent edges point into the root', () => {
        const nodes: GraphNode[] = [
            { ID: 'root', Label: 'Root', Category: 'Domain' },
            { ID: 'child', Label: 'Child', Category: 'Policy', ParentID: 'ROOT' },
            { ID: 'grandchild', Label: 'Grandchild', Category: 'Metric', ParentID: 'child' },
            { ID: 'external', Label: 'External', Category: 'person' },
        ];
        const chart = graph(nodes, [
            edge('ext-to-root', 'external', 'root'),
            edge('grandchild-to-root', 'grandchild', 'root'),
        ]);
        chart.view.SetLayoutMode('hierarchy');

        expect(nodes[0].Y).toBeLessThan(nodes[1].Y!);
        expect(nodes[1].Y).toBeLessThan(nodes[2].Y!);
        expect(nodes[1].Y! - nodes[0].Y!).toBeGreaterThanOrEqual(140);
        expect(nodes[2].Y! - nodes[1].Y!).toBeGreaterThanOrEqual(140);
    });

    it('does not mutate host HopDistance during neighborhood focus, clear, or ApplyState(null)', () => {
        const nodes: GraphNode[] = [
            { ID: 'root', Label: 'Root', Category: 'Domain' },
            { ID: 'child', Label: 'Child', Category: 'Policy', ParentID: 'root' },
            { ID: 'grandchild', Label: 'Grandchild', Category: 'Metric', ParentID: 'child' },
        ];
        const edges = [edge('e1', 'root', 'child'), edge('e2', 'child', 'grandchild')];
        const chart = graph(nodes, edges);

        chart.view.FilterByNeighborhood('grandchild', 2);
        expect(nodes[0].HopDistance).toBeUndefined();
        expect(nodes[1].HopDistance).toBeUndefined();
        expect(nodes[2].HopDistance).toBeUndefined();

        // While focused around grandchild, hierarchy honors the focus hop distance.
        chart.view.SetLayoutMode('hierarchy');
        expect(nodes[2].Y).toBeLessThan(nodes[1].Y!);
        expect(nodes[1].Y).toBeLessThan(nodes[0].Y!);

        // Clearing the neighborhood restores ParentID hierarchy ordering.
        chart.view.ClearNeighborhoodFilter();
        chart.view.SetLayoutMode('hierarchy');
        expect(nodes[0].Y).toBeLessThan(nodes[1].Y!);
        expect(nodes[1].Y).toBeLessThan(nodes[2].Y!);
        expect(nodes.every((n) => n.HopDistance === undefined)).toBe(true);

        // ApplyState({ NeighborhoodFocusNodeId: null }) also clears internal focus hops.
        chart.view.FilterByNeighborhood('grandchild', 2);
        chart.view.ApplyState({ NeighborhoodFocusNodeId: null, LayoutMode: 'hierarchy' });
        expect(nodes[0].Y).toBeLessThan(nodes[1].Y!);
        expect(nodes[1].Y).toBeLessThan(nodes[2].Y!);
        expect(nodes.every((n) => n.HopDistance === undefined)).toBe(true);
    });

    it('keeps non-overlapping minimum cell spacing in grid layout for 100 nodes', () => {
        const nodes = Array.from({ length: 100 }, (_, i) => node(`n${i}`, 'person', `Node ${i}`));
        const chart = graph(nodes, []);
        chart.view.SetLayoutMode('grid');
        const xs = Array.from(new Set(nodes.map((n) => n.X!))).sort((a, b) => a - b);
        const ys = Array.from(new Set(nodes.map((n) => n.Y!))).sort((a, b) => a - b);
        expect(xs.length).toBe(10);
        expect(ys.length).toBe(10);
        expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(160);
        expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(130);
    });
});
