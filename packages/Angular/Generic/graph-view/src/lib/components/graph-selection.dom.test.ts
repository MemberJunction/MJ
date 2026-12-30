import { describe, expect, it } from 'vitest';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, MJEventArgs } from '@memberjunction/display-core';
import { QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { GraphEdge, GraphNode } from '../models/graph-models';
import {
    BeforeSendToDiagramEventArgs,
    SendToDiagramEventArgs,
} from '../events/graph-events';
import { ConvertAllowlistedGraphToDiagramJson } from '../utils/graph-diagram-projection.util';
import { GraphViewComponent } from './graph-view.component';

/** 100% fictional International Cheese Federation (ICF) fixture — zero real people or production IDs. */
function makeIcfGraph(): { Nodes: GraphNode[]; Edges: GraphEdge[] } {
    const nodes: GraphNode[] = [
        {
            ID: 'icf-domain-aging',
            Label: 'Raw-Milk Aging Standards',
            Category: 'Domain',
            Description: 'SECRET_DESCRIPTION_SENTINEL',
            Specification: 'SECRET_SPEC_SENTINEL',
            Data: { EntityName: 'MJ: Graph Concepts', RecordID: 'icf-domain-aging', SecretToken: 'TDATA_LEAK_SENTINEL' },
            ProvenanceChunks: [
                {
                    ChunkID: 'chunk-icf-1',
                    SourceName: 'ICF Standards Charter',
                    Snippet: 'PROVENANCE_CHUNK_SENTINEL',
                },
            ],
            Groundings: [
                {
                    EdgeLabel: 'Defines',
                    TargetEntityName: 'MJ: Queries',
                    TargetRecordID: 'q-icf-1',
                    TargetDisplayName: 'GROUNDING_SENTINEL',
                },
            ],
            Conflicts: [
                {
                    HigherAuthoritySummary: 'CONFLICT_SENTINEL',
                    ConflictingSummary: 'CONFLICT_LOWER_SENTINEL',
                },
            ],
        },
        {
            ID: 'icf-policy-60d',
            Label: '60-Day Cave Cure Rule',
            Category: 'Policy',
            ParentID: 'icf-domain-aging',
            Data: { SecretField: 'POLICY_SECRET_SENTINEL' },
        },
        {
            ID: 'icf-process-judging',
            Label: 'Cup Blind Flight Review',
            Category: 'Process',
            ParentID: 'icf-domain-aging',
        },
        {
            ID: 'icf-role-steward',
            Label: 'Claire Dubois Review Desk',
            Category: 'Role',
        },
        {
            ID: 'icf-metric-humidity',
            Label: 'Cave Humidity Compliance',
            Category: 'Metric',
        },
    ];

    const edges: GraphEdge[] = [
        { ID: 'e-domain-policy', SourceID: 'icf-domain-aging', TargetID: 'icf-policy-60d', Label: 'Governs', Direction: 'directed' },
        { ID: 'e-policy-process', SourceID: 'icf-policy-60d', TargetID: 'icf-process-judging', Label: 'Applies To', Direction: 'directed', Style: 'dashed' },
        { ID: 'e-process-role', SourceID: 'icf-process-judging', TargetID: 'icf-role-steward', Label: 'Reviewed By', Direction: 'directed' },
        { ID: 'e-role-metric', SourceID: 'icf-role-steward', TargetID: 'icf-metric-humidity', Label: 'Audits', Direction: 'directed', Style: 'dotted' },
    ];

    return { Nodes: nodes, Edges: edges };
}

describe('GraphViewComponent accessible multiselect & Send Subgraph to MJ Diagram (§5.8, PR3-S06)', () => {
    it('keeps Send Subgraph to MJ Diagram opt-in by default and preserves ToolbarActionsTemplate slot projection', () => {
        const icf = makeIcfGraph();
        const defaultFixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Title: 'ICF Standards Graph',
                Nodes: icf.Nodes,
                Edges: icf.Edges,
                LayoutMode: 'grid',
            },
        });
        expect(defaultFixture.componentInstance.EnableSendToDiagram).toBe(false);
        expect(defaultFixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]')).toBeNull();
        defaultFixture.destroy();
        TestBed.resetTestingModule();

        @Component({
            standalone: true,
            imports: [GraphViewComponent],
            template: `
                <mj-graph-view
                    [Title]="'ICF Custom Slot'"
                    [Nodes]="Nodes"
                    [Edges]="Edges"
                    [LayoutMode]="'grid'"
                    [EnableSendToDiagram]="true"
                    [ToolbarActionsTemplate]="toolbarTpl">
                </mj-graph-view>
                <ng-template #toolbarTpl>
                    <button type="button" class="custom-host-toolbar-action">Custom Host Action</button>
                </ng-template>
            `,
        })
        class HostToolbarSlotComponent {
            public Nodes = icf.Nodes;
            public Edges = icf.Edges;
        }

        TestBed.configureTestingModule({ imports: [HostToolbarSlotComponent] });
        const slotFixture = TestBed.createComponent(HostToolbarSlotComponent);
        slotFixture.detectChanges();
        expect(slotFixture.nativeElement.querySelector('.custom-host-toolbar-action')).not.toBeNull();
        expect(slotFixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]')).not.toBeNull();
        slotFixture.destroy();
    });

    it('supports keyboard Shift+Space & Ctrl+A multiselect, Shift+Click toggle, and Escape clear while preserving single select', () => {
        const icf = makeIcfGraph();
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Title: 'ICF Governance Canon',
                Nodes: icf.Nodes,
                Edges: icf.Edges,
                LayoutMode: 'grid',
                EnableSendToDiagram: true,
            },
        });
        const comp = fixture.componentInstance;

        const nodeEls = QueryAll(fixture, '.mj-node-group');
        expect(nodeEls.length).toBe(5);

        const domainEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-domain-aging"]') as Element;
        const policyEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-policy-60d"]') as Element;
        const processEl = fixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-process-judging"]') as Element;
        expect(domainEl).not.toBeNull();
        expect(policyEl).not.toBeNull();
        expect(processEl).not.toBeNull();

        // Plain click selects a single node
        domainEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedNodes.map((n) => n.ID)).toEqual(['icf-domain-aging']);
        expect(comp.SelectedNode?.ID).toBe('icf-domain-aging');

        // Keyboard Shift+Space toggles a second node into multi-selection
        policyEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedNodes.map((n) => n.ID)).toEqual(['icf-domain-aging', 'icf-policy-60d']);
        expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('2 nodes selected');
        expect(domainEl.getAttribute('aria-pressed')).toBe('true');
        expect(policyEl.getAttribute('aria-pressed')).toBe('true');

        // Shift+Click adds a third node
        processEl.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        fixture.detectChanges();
        expect(comp.SelectedNodes).toHaveLength(3);

        // Ctrl+A selects all visible nodes
        domainEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedNodes).toHaveLength(5);

        // Escape clears multi-selection cleanly
        domainEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedNodes).toHaveLength(0);
        expect(comp.SelectedNode).toBeNull();
        fixture.destroy();
    });

    it('computes accurate §5.8 scope preview for multi-selection, selected edge, 1-hop neighborhood, and visible filtered graph', () => {
        const icf = makeIcfGraph();
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Title: 'ICF Governance Canon',
                Nodes: icf.Nodes,
                Edges: icf.Edges,
                LayoutMode: 'grid',
                EnableSendToDiagram: true,
            },
        });
        const comp = fixture.componentInstance;

        // 1. No selection → visible filtered graph (5 nodes, 4 edges)
        const fullPreview = comp.BuildSendToDiagramPreview();
        expect(fullPreview.Scope).toBe('visible-graph');
        expect(fullPreview.NodeCount).toBe(5);
        expect(fullPreview.EdgeCount).toBe(4);
        expect(fullPreview.ClusterCount).toBeGreaterThanOrEqual(2);

        // 2. Single selected node → 1-hop neighborhood of icf-policy-60d (domain, policy, process; 2 edges)
        comp.SelectNode('icf-policy-60d');
        const singlePreview = comp.BuildSendToDiagramPreview();
        expect(singlePreview.Scope).toBe('single-node-neighborhood');
        expect(singlePreview.NodeCount).toBe(3);
        expect(singlePreview.EdgeCount).toBe(2);
        expect(singlePreview.Nodes.map((n) => n.ID).sort()).toEqual([
            'icf-domain-aging',
            'icf-policy-60d',
            'icf-process-judging',
        ]);

        // 3. Explicit multi-selection (2 nodes) → only those 2 nodes + visible induced edge
        comp.SelectNodes(['icf-policy-60d', 'icf-process-judging']);
        const multiPreview = comp.BuildSendToDiagramPreview();
        expect(multiPreview.Scope).toBe('multi-selection');
        expect(multiPreview.NodeCount).toBe(2);
        expect(multiPreview.EdgeCount).toBe(1);
        expect(multiPreview.Edges[0].ID).toBe('e-policy-process');

        // 4. Selected edge → both endpoints + that edge
        comp.OnEdgeClick(icf.Edges[3]); // icf-role-steward -> icf-metric-humidity
        fixture.detectChanges();
        const edgePreview = comp.BuildSendToDiagramPreview();
        expect(edgePreview.Scope).toBe('selected-edge');
        expect(edgePreview.NodeCount).toBe(2);
        expect(edgePreview.EdgeCount).toBe(1);
        expect(edgePreview.Nodes.map((n) => n.ID).sort()).toEqual(['icf-metric-humidity', 'icf-role-steward']);

        fixture.destroy();
    });

    it('opens accessible preview dialog, honors BeforeSendToDiagram cancelation, strips raw TData/provenance, and converts cleanly to Diagram v2 JSON', () => {
        const icf = makeIcfGraph();
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Title: 'ICF Standards Canon',
                Nodes: icf.Nodes,
                Edges: icf.Edges,
                LayoutMode: 'grid',
                EnableSendToDiagram: true,
            },
        });
        const comp = fixture.componentInstance;

        comp.SelectNodes(['icf-domain-aging', 'icf-policy-60d']);
        fixture.detectChanges();

        // Click "Send Subgraph to MJ Diagram" toolbar button
        const sendBtn = fixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]') as HTMLButtonElement;
        expect(sendBtn).not.toBeNull();
        sendBtn.click();
        fixture.detectChanges();

        const dialog = fixture.nativeElement.querySelector('[data-testid="graph-send-preview-dialog"]') as HTMLElement;
        expect(dialog).not.toBeNull();
        expect(dialog.getAttribute('role')).toBe('dialog');
        expect(dialog.querySelector('[data-testid="graph-send-node-count"]')?.textContent?.trim()).toBe('2');
        expect(dialog.querySelector('[data-testid="graph-send-edge-count"]')?.textContent?.trim()).toBe('1');

        // Edit the title in the preview dialog
        const titleInput = dialog.querySelector('[data-testid="graph-send-title-input"]') as HTMLInputElement;
        titleInput.value = 'ICF Aging Subgraph Diagram';
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();

        // Cancel via BeforeSendToDiagram
        const emitted: SendToDiagramEventArgs<GraphViewComponent>[] = [];
        comp.SendToDiagramRequested.subscribe((e) => emitted.push(e));
        const vetoSub = comp.BeforeSendToDiagram.subscribe((e: BeforeSendToDiagramEventArgs<GraphViewComponent>) => {
            expect(e).toBeInstanceOf(MJCancellableEventArgs);
            e.Cancel = true;
            e.CancelReason = 'Host blocked send';
        });

        const confirmBtn = dialog.querySelector('[data-testid="graph-send-confirm-btn"]') as HTMLButtonElement;
        confirmBtn.click();
        fixture.detectChanges();
        expect(emitted).toHaveLength(0);
        expect(comp.LiveAnnouncement).toContain('Host blocked send');
        expect(comp.IsSendPreviewOpen).toBe(true);

        // Allow through without veto
        vetoSub.unsubscribe();
        confirmBtn.click();
        fixture.detectChanges();
        expect(emitted).toHaveLength(1);
        expect(emitted[0]).toBeInstanceOf(MJEventArgs);
        expect(emitted[0].Title).toBe('ICF Aging Subgraph Diagram');
        expect(comp.IsSendPreviewOpen).toBe(false);

        // Zero raw TData, provenance, groundings, conflicts, spec, or description leakage
        const serializedEvent = JSON.stringify(emitted[0].Preview);
        expect(serializedEvent).not.toContain('TDATA_LEAK_SENTINEL');
        expect(serializedEvent).not.toContain('POLICY_SECRET_SENTINEL');
        expect(serializedEvent).not.toContain('PROVENANCE_CHUNK_SENTINEL');
        expect(serializedEvent).not.toContain('GROUNDING_SENTINEL');
        expect(serializedEvent).not.toContain('CONFLICT_SENTINEL');
        expect(serializedEvent).not.toContain('SECRET_SPEC_SENTINEL');
        expect(serializedEvent).not.toContain('SECRET_DESCRIPTION_SENTINEL');

        // Converts allowlisted DTOs cleanly into canonical Diagram v2 JSON
        const converted = ConvertAllowlistedGraphToDiagramJson(
            emitted[0].Preview.Nodes,
            emitted[0].Preview.Edges,
            { Title: emitted[0].Title, ScopeOverride: emitted[0].Preview.Scope },
        );
        expect(converted.NodeCount).toBe(2);
        expect(converted.EdgeCount).toBe(1);
        expect(converted.ClusterCount).toBe(1);
        const doc = JSON.parse(converted.DocumentJson) as { SchemaVersion: number; Title: string; Nodes: unknown[]; Edges: unknown[]; Groups: unknown[] };
        expect(doc.SchemaVersion).toBe(2);
        expect(doc.Title).toBe('ICF Aging Subgraph Diagram');
        expect(doc.Nodes).toHaveLength(2);
        expect(doc.Edges).toHaveLength(1);
        expect(doc.Groups).toHaveLength(1);

        // Existing hop focus, GetState/ApplyState, and JSON/CSV export remain intact
        comp.FilterByNeighborhood('icf-policy-60d', 1);
        expect(comp.NeighborhoodFocusNodeId).toBe('icf-policy-60d');
        expect(comp.Export('json').length).toBeGreaterThan(2);
        expect(typeof comp.Export('csv')).toBe('string');
        const state = comp.GetState();
        comp.ClearNeighborhoodFilter();
        comp.ApplyState(state);
        expect(comp.NeighborhoodFocusNodeId).toBe('icf-policy-60d');

        fixture.destroy();
    });

    it('F-1 & F-4: preserves multi-selection when host echoes NodeSelected back into [SelectedNodeId] and reports accurate PreviousNode on plain clicks', () => {
        const icf = makeIcfGraph();
        const nodeSelectedLog: Array<{ NodeId: string; PrevId: string | null }> = [];

        @Component({
            standalone: true,
            imports: [GraphViewComponent],
            template: `
                <mj-graph-view
                    [Title]="'ICF Echo Host'"
                    [Nodes]="Nodes"
                    [Edges]="Edges"
                    [LayoutMode]="'grid'"
                    [SelectedNodeId]="SelectedNodeId"
                    [EnableSendToDiagram]="true"
                    (NodeSelected)="OnNodeSelected($event)">
                </mj-graph-view>
            `,
        })
        class EchoSelectionHostComponent {
            public Nodes = icf.Nodes;
            public Edges = icf.Edges;
            public SelectedNodeId?: string;
            public OnNodeSelected(event: { Node: GraphNode; PreviousNode: GraphNode | null }): void {
                this.SelectedNodeId = event.Node.ID;
                nodeSelectedLog.push({ NodeId: event.Node.ID, PrevId: event.PreviousNode?.ID ?? null });
            }
        }

        TestBed.configureTestingModule({ imports: [EchoSelectionHostComponent] });
        const hostFixture = TestBed.createComponent(EchoSelectionHostComponent);
        hostFixture.detectChanges();

        const domainEl = hostFixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-domain-aging"]') as Element;
        const policyEl = hostFixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-policy-60d"]') as Element;
        const processEl = hostFixture.nativeElement.querySelector('.mj-node-group[data-node-id="icf-process-judging"]') as Element;

        // F-4: plain click a -> PreviousNode is null; plain click b -> PreviousNode is a
        domainEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        hostFixture.detectChanges();
        policyEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        hostFixture.detectChanges();
        expect(nodeSelectedLog).toEqual([
            { NodeId: 'icf-domain-aging', PrevId: null },
            { NodeId: 'icf-policy-60d', PrevId: 'icf-domain-aging' },
        ]);

        // F-1: Shift+Click and Shift+Space must NOT collapse when host writes SelectedNodeId back on CD
        domainEl.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        hostFixture.detectChanges();
        expect(hostFixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('2 nodes selected');

        processEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
        hostFixture.detectChanges();
        expect(hostFixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('3 nodes selected');

        const sendBtn = hostFixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]') as HTMLButtonElement;
        sendBtn.click();
        hostFixture.detectChanges();
        expect(hostFixture.nativeElement.querySelector('[data-testid="graph-send-scope"]')?.textContent).toContain('Selected subgraph');
        expect(hostFixture.nativeElement.querySelector('[data-testid="graph-send-node-count"]')?.textContent?.trim()).toBe('3');
        expect(hostFixture.nativeElement.querySelector('[data-testid="graph-send-edge-count"]')?.textContent?.trim()).toBe('2');

        hostFixture.destroy();
    });

    it('F-7: activates edge selection via keyboard Enter/Space, focuses title input on preview open, and restores trigger focus on Escape/Cancel', () => {
        const icf = makeIcfGraph();
        const fixture = RenderComponentFixture(GraphViewComponent, {
            inputs: {
                Title: 'ICF Keyboard Focus Canon',
                Nodes: icf.Nodes,
                Edges: icf.Edges,
                LayoutMode: 'grid',
                EnableSendToDiagram: true,
            },
        });
        const comp = fixture.componentInstance;

        // Keyboard focus & Enter/Space activation on rendered SVG edges
        const edgeEl = fixture.nativeElement.querySelector('.mj-edge-path[data-edge-id="e-role-metric"]') as SVGElement;
        expect(edgeEl).not.toBeNull();
        expect(edgeEl.getAttribute('tabindex')).not.toBeNull();
        edgeEl.focus();
        edgeEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedEdge?.ID).toBe('e-role-metric');
        expect(edgeEl.getAttribute('aria-pressed')).toBe('true');
        expect(comp.BuildSendToDiagramPreview().Scope).toBe('selected-edge');

        const otherEdgeEl = fixture.nativeElement.querySelector('.mj-edge-path[data-edge-id="e-domain-policy"]') as SVGElement;
        otherEdgeEl.focus();
        otherEdgeEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        fixture.detectChanges();
        expect(comp.SelectedEdge?.ID).toBe('e-domain-policy');

        // Focus moves into title input on open so immediate Escape closes dialog and restores focus to trigger
        const sendBtn = fixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]') as HTMLButtonElement;
        sendBtn.focus();
        sendBtn.click();
        fixture.detectChanges();

        const titleInput = fixture.nativeElement.querySelector('[data-testid="graph-send-title-input"]') as HTMLInputElement;
        expect(titleInput).not.toBeNull();
        expect(document.activeElement).toBe(titleInput);

        // Immediate Escape from focused input closes dialog and returns focus to trigger
        titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(comp.IsSendPreviewOpen).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="graph-send-preview-dialog"]')).toBeNull();
        expect(document.activeElement).toBe(sendBtn);

        // Re-open and close via Cancel button also restores focus to trigger
        sendBtn.click();
        fixture.detectChanges();
        expect(document.activeElement).toBe(
            fixture.nativeElement.querySelector('[data-testid="graph-send-title-input"]'),
        );
        const cancelBtn = fixture.nativeElement.querySelector('[data-testid="graph-send-cancel-btn"]') as HTMLButtonElement;
        cancelBtn.click();
        fixture.detectChanges();
        expect(comp.IsSendPreviewOpen).toBe(false);
        expect(document.activeElement).toBe(sendBtn);

        fixture.destroy();
    });
});
