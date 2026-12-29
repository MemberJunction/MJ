import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    DiagramStudioComponent,
    type DiagramStudioOperationsEvent,
    type DiagramStudioReviewEvent,
} from './diagram-studio.component.js';

function createIcfStudioDoc(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-studio-doc',
        Title: 'ICF Standards Review Pipeline',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        GridSize: 20,
        Pages: [
            { ID: 'page-1', Name: 'Overview', Order: 0 },
            { ID: 'page-2', Name: 'Escalations', Order: 1 },
        ],
        Layers: [
            { ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-2', PageID: 'page-2', Name: 'Base', Order: 0, Visible: true, Locked: false },
        ],
        Groups: [
            {
                ID: 'group-intake',
                Kind: 'group',
                Label: 'Evidence Intake',
                Position: { X: 20, Y: 20 },
                Size: { Width: 320, Height: 180 },
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Nodes: [
            {
                ID: 'node-start',
                Kind: 'start-end',
                Label: 'Submit Evidence',
                Position: { X: 60, Y: 60 },
                Size: { Width: 180, Height: 64 },
                Ports: [{ ID: 'p-out', Direction: 'output', Side: 'bottom' }],
                GroupID: 'group-intake',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'node-card',
                Kind: 'card',
                Label: 'Aging Rule KPI',
                Position: { X: 60, Y: 200 },
                Size: { Width: 200, Height: 100 },
                Ports: [{ ID: 'p-in', Direction: 'input', Side: 'top' }],
                Card: { Kind: 'SavedQuery', QueryID: 'q-icf-1', Display: 'kpi' },
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-start',
                SourcePortID: 'p-out',
                TargetNodeID: 'node-card',
                TargetPortID: 'p-in',
                Label: 'Next',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Annotations: [
            {
                ID: 'note-1',
                Kind: 'sticky',
                Text: 'Claire Dubois checks provenance.',
                Position: { X: 300, Y: 80 },
                Size: { Width: 160, Height: 80 },
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
    };
}

describe('DiagramStudioComponent (PR1-S34 / §5.1)', () => {
    it('mounts controlled canvas, handles 480/680/900/1440 breakpoints, and enforces single overlay in drawer mode', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.ShowShareAction = true;
        comp.CanUndo = true;
        fixture.detectChanges();

        // Wide desktop: palette + right rail docked, minimap enabled
        comp.ApplyContainerWidth(1440);
        fixture.detectChanges();
        expect(comp.Breakpoint).toBe('wide');
        expect(comp.ShowDockedPalette).toBe(true);
        expect(comp.ShowDockedRail).toBe(true);
        expect(comp.ShowMinimap).toBe(true);

        // Medium (900px)
        comp.ApplyContainerWidth(900);
        fixture.detectChanges();
        expect(comp.Breakpoint).toBe('medium');

        // 680px Explorer Drawer: palette collapsed, minimap hidden by default, single overlay rule, Share/Export/Undo/Zoom reachable
        comp.ApplyContainerWidth(680);
        fixture.detectChanges();
        expect(comp.Breakpoint).toBe('drawer');
        expect(comp.ShowDockedPalette).toBe(false);
        expect(comp.ShowMinimap).toBe(false);
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="studio-undo-btn"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="studio-export-btn"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="studio-share-btn"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="studio-zoom-fit"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="studio-overflow-toggle"]')).not.toBeNull();

        // Opening palette then rail closes palette (at most one overlay)
        comp.ToggleOverlay('palette');
        expect(comp.ActiveOverlay).toBe('palette');
        comp.ToggleOverlay('rail');
        expect(comp.ActiveOverlay).toBe('rail');
        comp.CloseOverlay();
        expect(comp.ActiveOverlay).toBe('none');

        // Compact (480px)
        comp.ApplyContainerWidth(480);
        fixture.detectChanges();
        expect(comp.Breakpoint).toBe('compact');

        fixture.destroy();
    });

    it('emits controlled operations without mutating Document, enforces ReadOnly controls, and switches Brand Kit theme light/dark', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const doc = createIcfStudioDoc();
        comp.Document = doc;
        comp.Appearance = 'light';
        comp.BrandTheme = { PrimaryColor: '#264FAF', SurfaceColor: '#FFFFFF', BackgroundColor: '#F8FAFC' };
        fixture.detectChanges();

        expect(comp.ResolvedTheme.Appearance).toBe('light');
        comp.Appearance = 'dark';
        fixture.detectChanges();
        expect(comp.ResolvedTheme.Appearance).toBe('dark');

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((evt) => emitted.push(evt));

        comp.OnStencilAdd(comp.Stencils[0]);
        expect(emitted).toHaveLength(1);
        expect(emitted[0].Operations[0].Type).toBe('add_node');
        // Controlled: input doc is untouched!
        expect(doc.Nodes).toHaveLength(2);

        // ReadOnly blocks edits and disables mutation controls
        comp.ReadOnly = true;
        fixture.detectChanges();
        comp.OnStencilAdd(comp.Stencils[0]);
        comp.OnAddPage();
        expect(emitted).toHaveLength(1);
        const el = fixture.nativeElement as HTMLElement;
        const undoBtn = el.querySelector<HTMLButtonElement>('[data-testid="studio-undo-btn"]');
        expect(undoBtn?.disabled).toBe(true);

        fixture.destroy();
    });

    it('renders accessible outline, suggestion overlays with Clean Preview hiding, and disposes cleanly', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.Suggestions = [
            {
                SuggestionID: 'sug-1',
                Kind: 'modify',
                PageID: 'page-1',
                ElementID: 'node-start',
                Label: 'Rename intake step',
                OriginalSummary: 'Submit Evidence',
                ProposedSummary: 'Register Evidence Packet',
                AuthorName: 'Diagram Builder',
                Status: 'Pending',
            },
        ];
        fixture.detectChanges();

        // Accessible outline contains group, nodes, edge, annotation
        expect(comp.OutlineRows.length).toBe(5);
        comp.SelectRailTab('outline');
        fixture.detectChanges();
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="diagram-accessible-outline"]')).not.toBeNull();

        // Pending suggestion overlay visible in edit/suggest modes, hidden in Clean Preview
        expect(el.querySelector('[data-testid="diagram-suggestion-overlays"]')).not.toBeNull();
        const reviews: DiagramStudioReviewEvent[] = [];
        comp.ReviewRequested.subscribe((r) => reviews.push(r));
        comp.OnReviewDecision('sug-1', 'accept');
        expect(reviews).toEqual([{ SuggestionID: 'sug-1', Decision: 'accept' }]);

        comp.OnSetViewMode('clean-preview');
        fixture.detectChanges();
        expect(el.querySelector('[data-testid="diagram-suggestion-overlays"]')).toBeNull();

        fixture.destroy();
    });
});
