import { describe, expect, it } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import { QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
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

function makeNode(id: string, category = 'person', label = id): GraphNode {
    return { ID: id, Label: label, Category: category };
}

function makeEdge(id: string, source: string, target: string, label = id): GraphEdge {
    return { ID: id, SourceID: source, TargetID: target, Label: label };
}

describe('GraphViewComponent (L1A pure containment over MJGraphController)', () => {
    it('mounts MJGraphController inside .mj-ng-l1-host, renders L1 graph DOM, and destroys cleanly', () => {
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Nodes: [makeNode('A', 'person', 'Alice'), makeNode('B', 'organization', 'Acme')],
                Edges: [makeEdge('e1', 'A', 'B', 'Works At')],
                LayoutMode: 'grid',
            },
        });
        const comp = fixture.componentInstance;
        expect(comp.Controller).not.toBeNull();
        expect(comp.Controller!.IsMounted).toBe(true);
        expect(fixture.nativeElement.querySelector('.mj-ng-l1-host [data-mj-graph="true"]')).not.toBeNull();
        expect(QueryAll(fixture, '.mj-node-group').length).toBe(2);
        expect(QueryAll(fixture, '.mj-edge-path').length).toBe(1);
        expect(comp.ConnectedComponentCount).toBe(1);
        expect(comp.HasCycles).toBe(false);

        const ctrl = comp.Controller!;
        fixture.destroy();
        expect(ctrl.IsDestroyed).toBe(true);
        expect(ctrl.ActiveDomListenerCount).toBe(0);
    });

    it('bridges cancelable BeforeNodeSelect and NodeSelected synchronously through MJGraphController', () => {
        const nodes = [makeNode('A', 'person', 'Alice'), makeNode('B', 'person', 'Bob')];
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: { Nodes: nodes, Edges: [makeEdge('e1', 'A', 'B')], LayoutMode: 'circular' },
        });
        const comp = fixture.componentInstance;
        const selected: NodeSelectedEventArgs[] = [];
        comp.NodeSelected.subscribe((e) => selected.push(e));

        let sawBefore: BeforeNodeSelectEventArgs | null = null;
        const vetoSub = comp.BeforeNodeSelect.subscribe((e) => {
            sawBefore = e;
            e.Cancel = true;
            e.CancelReason = 'locked';
        });
        comp.SelectNode('A');
        expect(sawBefore).toBeInstanceOf(MJCancellableEventArgs);
        expect(selected).toHaveLength(0);
        expect(comp.SelectedNode).toBeNull();

        vetoSub.unsubscribe();
        comp.SelectNode('A');
        expect(selected).toHaveLength(1);
        expect(selected[0]).toBeInstanceOf(MJEventArgs);
        expect(selected[0].Node.ID).toBe('A');
        expect(comp.SelectedNode?.ID).toBe('A');
    });

    it('bridges cancelable BeforeLayoutChange and LayoutChanged through MJGraphController', () => {
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Nodes: [makeNode('A'), makeNode('B'), makeNode('C')],
                Edges: [makeEdge('e1', 'A', 'B'), makeEdge('e2', 'B', 'C')],
                LayoutMode: 'force',
            },
        });
        const comp = fixture.componentInstance;
        const layoutEvents: LayoutChangedEventArgs[] = [];
        comp.LayoutChanged.subscribe((e) => layoutEvents.push(e));

        const veto = comp.BeforeLayoutChange.subscribe((e: BeforeLayoutChangeEventArgs) => {
            e.Cancel = true;
        });
        comp.SetLayoutMode('hierarchy');
        expect(comp.LayoutMode).toBe('force');
        expect(layoutEvents).toHaveLength(0);

        veto.unsubscribe();
        comp.SetLayoutMode('hierarchy');
        expect(comp.LayoutMode).toBe('hierarchy');
        expect(comp.Controller?.LayoutMode).toBe('hierarchy');
        expect(layoutEvents).toHaveLength(1);
        expect(layoutEvents[0].NewMode).toBe('hierarchy');
    });

    it('bridges cancelable BeforeHopExpand and neighborhood focus without mutating host HopDistance', () => {
        const nodes = [makeNode('A'), makeNode('B'), makeNode('C')];
        const edges = [makeEdge('e1', 'A', 'B'), makeEdge('e2', 'B', 'C')];
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: { Nodes: nodes, Edges: edges, LayoutMode: 'hierarchy' },
        });
        const comp = fixture.componentInstance;
        const veto = comp.BeforeHopExpand.subscribe((e: BeforeHopExpandEventArgs) => {
            e.Cancel = true;
        });
        comp.FilterByNeighborhood('A', 1);
        expect(comp.NeighborhoodFocusNodeId).toBeNull();

        veto.unsubscribe();
        comp.FilterByNeighborhood('A', 1);
        expect(comp.NeighborhoodFocusNodeId).toBe('A');
        expect(comp.NeighborhoodMaxHops).toBe(1);
        expect(nodes.every((n) => n.HopDistance === undefined)).toBe(true);

        comp.ClearNeighborhoodFilter();
        expect(comp.NeighborhoodFocusNodeId).toBeNull();
    });

    it('supports cancelable BeforeCategoryFilter, BeforeEdgeSelect, and BeforeNodeAction', () => {
        const nodes = [makeNode('A', 'Policy', 'Policy A'), makeNode('B', 'Metric', 'Metric B')];
        const edges = [makeEdge('e1', 'A', 'B', 'Governs')];
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: { Nodes: nodes, Edges: edges, LayoutMode: 'grid' },
        });
        const comp = fixture.componentInstance;

        const catChanges: Array<string | null> = [];
        comp.CategoryFilterChanged.subscribe((c) => catChanges.push(c));
        const catVeto = comp.BeforeCategoryFilter.subscribe((e: BeforeCategoryFilterEventArgs<GraphViewComponent>) => {
            e.Cancel = true;
        });
        comp.ToggleCategoryFilter('Policy');
        expect(catChanges).toEqual([]);
        catVeto.unsubscribe();
        comp.ToggleCategoryFilter('Policy');
        expect(catChanges).toEqual(['Policy']);

        const edgeSelected: string[] = [];
        comp.EdgeSelected.subscribe((e) => edgeSelected.push(e.Edge.ID));
        const edgeVeto = comp.BeforeEdgeSelect.subscribe((e: BeforeEdgeSelectEventArgs) => {
            e.Cancel = true;
        });
        comp.OnEdgeClick(edges[0]);
        expect(edgeSelected).toEqual([]);
        edgeVeto.unsubscribe();
        comp.OnEdgeClick(edges[0]);
        expect(edgeSelected).toEqual(['e1']);

        comp.CanApproveNodes = true;
        const actions: string[] = [];
        comp.NodeAction.subscribe((e) => actions.push(e.Action));
        const actionVeto = comp.BeforeNodeAction.subscribe((e: BeforeNodeActionEventArgs) => {
            e.Cancel = true;
        });
        comp.TriggerNodeAction(nodes[0], 'approve');
        expect(actions).toEqual([]);
        actionVeto.unsubscribe();
        comp.TriggerNodeAction(nodes[0], 'approve');
        expect(actions).toEqual(['approve']);
    });

    it('round-trips GetState/ApplyState, Export, and EmptyStateTemplate slot projection', () => {
        @Component({
            standalone: true,
            imports: [GraphViewComponent],
            template: `
                <mj-graph-view [Nodes]="[]" [Edges]="[]" [EmptyStateTemplate]="emptyTpl"></mj-graph-view>
                <ng-template #emptyTpl><div class="custom-graph-empty">No graph entities</div></ng-template>
            `,
        })
        class HostSlotComponent {}

        TestBed.configureTestingModule({ imports: [HostSlotComponent] });
        const slotFixture = TestBed.createComponent(HostSlotComponent);
        slotFixture.detectChanges();
        const emptyEl = slotFixture.nativeElement.querySelector('.custom-graph-empty') as HTMLElement | null;
        expect(emptyEl?.textContent).toContain('No graph entities');

        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Nodes: [makeNode('n1', 'person', 'One'), makeNode('n2', 'person', 'Two')],
                Edges: [makeEdge('e1', 'n1', 'n2', 'Links')],
                LayoutMode: 'grid',
            },
        });
        const comp = fixture.componentInstance;
        const json = comp.Export('json');
        expect(json.length).toBeGreaterThan(2);
        const state = comp.GetState();
        comp.SetLayoutMode('circular');
        comp.ApplyState(state);
        expect(comp.LayoutMode).toBe('grid');
    });
});
