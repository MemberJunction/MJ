import { Component, TemplateRef, ViewChild } from '@angular/core';
import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { HierarchyCanvasComponent } from './hierarchy-canvas.component';
import { HierarchyCanvasModule } from './hierarchy-canvas.module';
import type {
    AfterFocusChangeEventArgs,
    AfterHierarchyNodeCollapseEventArgs,
    AfterHierarchyNodeExpandEventArgs,
    AfterHierarchyNodeSelectEventArgs,
    AfterNodeReparentEventArgs,
    BeforeFocusChangeEventArgs,
    BeforeHierarchyNodeCollapseEventArgs,
    BeforeHierarchyNodeExpandEventArgs,
    BeforeHierarchyNodeSelectEventArgs,
    BeforeNodeReparentEventArgs,
    HierarchyOrientationChangeEventArgs,
} from './hierarchy-canvas.events';
import type {
    HierarchyCanvasNode,
    HierarchyNodeSlotContext,
    HierarchyToolbarSlotContext,
} from './hierarchy-canvas.types';

/**
 * PR2-S01: Pins `<mj-hierarchy-canvas>` caller contracts (§5.6):
 * module export, forest/radial orientations, custom TemplateRef slots,
 * and every cancelable Before* / After* event sequence.
 */

const ICF_ORG_NODES: HierarchyCanvasNode<{ department: string }>[] = [
    { ID: 'icf-hq', Name: 'ICF Federation HQ', ParentID: null, Data: { department: 'Governance' } },
    { ID: 'icf-judging', Name: 'Cup Judging', ParentID: 'icf-hq', Data: { department: 'Competitions' } },
    { ID: 'icf-policy', Name: 'Standards Policy', ParentID: 'icf-hq', Data: { department: 'Advocacy' } },
    { ID: 'icf-flights', Name: 'Flight Operations', ParentID: 'icf-judging', Data: { department: 'Competitions' } },
];

@Component({
    standalone: true,
    imports: [HierarchyCanvasComponent],
    template: `
        <mj-hierarchy-canvas
            [Nodes]="Nodes"
            [Orientation]="Orientation"
            [AllowDragDropReparent]="true"
            [NodeTemplate]="nodeTpl"
            [ToolbarActionsTemplate]="toolbarTpl">
        </mj-hierarchy-canvas>
        <ng-template #nodeTpl let-node>
            <div class="icf-custom-node" [attr.data-icf-node]="node.ID">{{ node.Name }}</div>
        </ng-template>
        <ng-template #toolbarTpl let-count="NodeCount">
            <span class="icf-toolbar-badge">Count: {{ count }}</span>
        </ng-template>
    `,
})
class HierarchyHostHarnessComponent {
    @ViewChild(HierarchyCanvasComponent, { static: true })
    public Canvas!: HierarchyCanvasComponent<{ department: string }>;
    @ViewChild('nodeTpl', { static: true })
    public NodeTpl!: TemplateRef<HierarchyNodeSlotContext<{ department: string }>>;
    @ViewChild('toolbarTpl', { static: true })
    public ToolbarTpl!: TemplateRef<HierarchyToolbarSlotContext>;

    public Nodes = ICF_ORG_NODES;
    public Orientation: 'top-to-bottom' | 'left-to-right' | 'radial' = 'top-to-bottom';
}

describe('HierarchyCanvasComponent Compatibility & Event Sequences (PR2-S01)', () => {
    it('exports HierarchyCanvasModule and renders custom node and toolbar TemplateRef slots', () => {
        expect(HierarchyCanvasModule).toBeDefined();
        const fixture = renderComponentFixture(HierarchyHostHarnessComponent, {
            imports: [HierarchyHostHarnessComponent],
        });
        fixture.detectChanges();

        const host = fixture.componentInstance;
        expect(host.Canvas.RenderedNodes).toHaveLength(4);
        expect(host.Canvas.EffectiveNodeTemplate != null).toBe(true);
        expect(host.Canvas.EffectiveToolbarActionsTemplate != null).toBe(true);
        expect(host.Canvas.ToolbarContext.NodeCount).toBe(4);
        expect(fixture.nativeElement.querySelectorAll('.icf-custom-node').length).toBe(4);
    });

    it('enforces cancelable Before* -> After* sequences for select, expand, collapse, focus, and reparent', () => {
        const fixture = renderComponentFixture(HierarchyCanvasComponent, {
            imports: [HierarchyCanvasComponent],
            inputs: { Nodes: ICF_ORG_NODES, AllowDragDropReparent: true },
        });
        const comp = fixture.componentInstance;
        const trace: string[] = [];

        // 1. Focus: cancel suppresses AfterFocusChange; allow fires Before then After
        const cancelFocus = comp.BeforeFocusChange.subscribe((e: BeforeFocusChangeEventArgs<HierarchyCanvasComponent>) => {
            trace.push(`before-focus:${e.NextFocusID}`);
            e.Cancel = true;
        });
        comp.AfterFocusChange.subscribe((e: AfterFocusChangeEventArgs<HierarchyCanvasComponent>) => {
            trace.push(`after-focus:${e.NextFocusID}`);
        });
        expect(comp.SetFocusRoot('icf-judging')).toBe(false);
        expect(comp.FocusNodeId).toBeNull();
        expect(trace).toEqual(['before-focus:icf-judging']);

        cancelFocus.unsubscribe();
        comp.BeforeFocusChange.subscribe((e: BeforeFocusChangeEventArgs<HierarchyCanvasComponent>) => {
            trace.push(`before-focus-ok:${e.NextFocusID}`);
        });
        expect(comp.SetFocusRoot('icf-judging')).toBe(true);
        expect(comp.FocusNodeId).toBe('icf-judging');
        expect(trace).toEqual([
            'before-focus:icf-judging',
            'before-focus-ok:icf-judging',
            'after-focus:icf-judging',
        ]);
        comp.ResetFocus();

        // 2. Collapse & Expand: cancelable before events gate after events
        const collapseTrace: string[] = [];
        const cancelCollapse = comp.BeforeNodeCollapse.subscribe(
            (e: BeforeHierarchyNodeCollapseEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                collapseTrace.push(`before-collapse:${e.Node.ID}`);
                e.Cancel = true;
            },
        );
        comp.AfterNodeCollapse.subscribe(
            (e: AfterHierarchyNodeCollapseEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                collapseTrace.push(`after-collapse:${e.Node.ID}`);
            },
        );
        expect(comp.CollapseNode('icf-judging')).toBe(false);
        expect(collapseTrace).toEqual(['before-collapse:icf-judging']);

        cancelCollapse.unsubscribe();
        expect(comp.CollapseNode('icf-judging')).toBe(true);
        expect(collapseTrace).toEqual(['before-collapse:icf-judging', 'after-collapse:icf-judging']);

        const expandTrace: string[] = [];
        const cancelExpand = comp.BeforeNodeExpand.subscribe(
            (e: BeforeHierarchyNodeExpandEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                expandTrace.push(`before-expand:${e.Node.ID}`);
                e.Cancel = true;
            },
        );
        comp.AfterNodeExpand.subscribe(
            (e: AfterHierarchyNodeExpandEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                expandTrace.push(`after-expand:${e.Node.ID}`);
            },
        );
        expect(comp.ExpandNode('icf-judging')).toBe(false);
        expect(expandTrace).toEqual(['before-expand:icf-judging']);
        cancelExpand.unsubscribe();
        expect(comp.ExpandNode('icf-judging')).toBe(true);
        expect(expandTrace).toEqual(['before-expand:icf-judging', 'after-expand:icf-judging']);

        // 3. Selection: cancel suppresses AfterNodeSelect
        const selectTrace: string[] = [];
        const cancelSelect = comp.BeforeNodeSelect.subscribe(
            (e: BeforeHierarchyNodeSelectEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                selectTrace.push(`before-select:${e.Node.ID}`);
                e.Cancel = true;
            },
        );
        comp.AfterNodeSelect.subscribe(
            (e: AfterHierarchyNodeSelectEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                selectTrace.push(`after-select:${e.Node.ID}`);
            },
        );
        comp.SelectItems(['icf-policy']);
        expect(selectTrace).toEqual(['before-select:icf-policy']);
        cancelSelect.unsubscribe();
        comp.SelectItems(['icf-policy']);
        expect(selectTrace).toEqual(['before-select:icf-policy', 'after-select:icf-policy']);

        // 4. Reparent: cancel keeps parent unchanged; allow commits and emits AfterNodeReparent
        const reparentTrace: string[] = [];
        const cancelReparent = comp.BeforeNodeReparent.subscribe(
            (e: BeforeNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                reparentTrace.push(`before-reparent:${e.Node.ID}->${e.NewParentID}`);
                e.Cancel = true;
            },
        );
        comp.AfterNodeReparent.subscribe(
            (e: AfterNodeReparentEventArgs<Record<string, unknown>, HierarchyCanvasComponent>) => {
                reparentTrace.push(`after-reparent:${e.Node.ID}->${e.NewParentID}`);
            },
        );
        expect(comp.ReparentNode('icf-flights', 'icf-policy')).toBe(false);
        expect(reparentTrace).toEqual(['before-reparent:icf-flights->icf-policy']);
        cancelReparent.unsubscribe();
        expect(comp.ReparentNode('icf-flights', 'icf-policy')).toBe(true);
        expect(reparentTrace).toEqual([
            'before-reparent:icf-flights->icf-policy',
            'after-reparent:icf-flights->icf-policy',
        ]);

        // 5. Orientation, Zoom, Refresh outputs
        const orientations: string[] = [];
        const zooms: number[] = [];
        let refreshes = 0;
        comp.OrientationChange.subscribe((e: HierarchyOrientationChangeEventArgs<HierarchyCanvasComponent>) => {
            orientations.push(`${e.PreviousOrientation}->${e.NextOrientation}`);
        });
        comp.ZoomChange.subscribe((z: number) => zooms.push(z));
        comp.RefreshRequested.subscribe(() => { refreshes++; });

        comp.SetOrientation('radial');
        comp.SetZoomLevel(1.25, true);
        comp.Refresh();

        expect(orientations).toEqual(['top-to-bottom->radial']);
        expect(zooms).toEqual([1.25]);
        expect(refreshes).toBe(1);
    });
});
