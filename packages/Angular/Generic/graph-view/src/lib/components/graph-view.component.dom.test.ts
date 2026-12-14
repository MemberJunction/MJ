import { describe, expect, it } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import { QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { GraphEdge, GraphNode } from '../models/graph-models';
import { GraphViewComponent } from './graph-view.component';

function node(id: string, category = 'person'): GraphNode {
    return { ID: id, Label: id, Category: category };
}

function edge(id: string, source: string, target: string): GraphEdge {
    return { ID: id, SourceID: source, TargetID: target, Label: id };
}

function graph(nodes: GraphNode[], edges: GraphEdge[]) {
    const fixture = RenderComponentFixture(GraphViewComponent, {
        inputs: { Nodes: nodes, Edges: edges, LayoutMode: 'grid', AutoFitOnLoad: false },
    });
    const coordinates = (selector: string, attributes: string[]) => QueryAll(fixture, selector).map(
        element => attributes.map(name => Number(element.getAttribute(name)))
    );
    return {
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

        // A new check must reflect both coordinate updates and an in-place reorder.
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
