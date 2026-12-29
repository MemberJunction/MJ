import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    ExecuteDiagramLayoutJob,
    type DiagramLayoutWorkerMessage,
    type DiagramLayoutWorkerResponse,
} from '@memberjunction/diagram-core/layout-job';
import type { DiagramLayoutWorkerLike } from '@memberjunction/diagram-core/dom';
import {
    DiagramStudioComponent,
    type DiagramStudioCommentEvent,
    type DiagramStudioOperationsEvent,
    type DiagramStudioPresenceEvent,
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

        // F-4: clean-preview and diff modes block controlled edits completely
        const blockedOps: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((evt) => blockedOps.push(evt));
        comp.OnStencilAdd(comp.Stencils[0]);
        comp.OnAddPage();
        comp.OnSetViewMode('diff');
        comp.OnStencilAdd(comp.Stencils[0]);
        expect(blockedOps).toHaveLength(0);

        fixture.destroy();
    });

    it('submits auto-layout jobs to LayoutWorkerFactory and discards stale worker results (F-7)', async () => {
        const posted: DiagramLayoutWorkerMessage[] = [];
        const listeners = new Set<(event: MessageEvent<DiagramLayoutWorkerResponse>) => void>();
        let holdReply: (() => void) | null = null;
        const mockWorker: DiagramLayoutWorkerLike = {
            postMessage(msg) {
                posted.push(msg);
                if (msg.Type === 'run') {
                    const computed = ExecuteDiagramLayoutJob(msg.Request, 'worker');
                    holdReply = () => {
                        for (const fn of listeners) {
                            fn({ data: { Type: 'result', Result: computed } } as MessageEvent<DiagramLayoutWorkerResponse>);
                        }
                    };
                }
            },
            terminate: vi.fn(),
            addEventListener(type, fn) { if (type === 'message') listeners.add(fn as (e: MessageEvent<DiagramLayoutWorkerResponse>) => void); },
            removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn as (e: MessageEvent<DiagramLayoutWorkerResponse>) => void); },
        };

        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.LayoutWorkerFactory = () => mockWorker;
        comp.Document = createIcfStudioDoc();
        fixture.detectChanges();

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((e) => emitted.push(e));

        // 1. Worker job runs and emits one controlled layout operation
        const run1 = comp.OnAutoLayout('vertical');
        expect(posted.some((m) => m.Type === 'run')).toBe(true);
        holdReply!();
        await run1;
        expect(emitted).toHaveLength(1);
        expect(emitted[0].Reason).toBe('auto-layout');
        expect(emitted[0].ProposedDocument).toBeDefined();

        // 2. Stale result after document edit/page switch is canceled and discarded
        const run2 = comp.OnAutoLayout('horizontal');
        const deliverStale = holdReply!;
        const mutatedDoc = { ...createIcfStudioDoc(), Title: 'Changed While Layout In Flight' };
        comp.Document = mutatedDoc;
        deliverStale();
        await run2;
        expect(posted.some((m) => m.Type === 'cancel')).toBe(true);
        expect(emitted).toHaveLength(1); // stale result NOT applied

        fixture.destroy();
    });

    it('nudges selected canvas node exactly once per Arrow key press (F-11) and observes data-theme (F-12)', async () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.Appearance = 'system';
        fixture.detectChanges();

        // Select node-start via outline row so controller selection is active
        comp.OnSelectOutlineRow(comp.OutlineRows.find((r) => r.ID === 'node-start')!);
        fixture.detectChanges();

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((e) => emitted.push(e));

        const stage = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.mj-diagram-stage');
        expect(stage).not.toBeNull();
        stage!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        expect(emitted).toHaveLength(1);
        // Canvas InteractionManager nudges by 4px (X: 60 -> 64), NOT doubled with host's 10px nudge
        expect(emitted[0].ProposedDocument?.Nodes.find((n) => n.ID === 'node-start')?.Position.X).toBe(64);

        // F-12: live data-theme mutation updates ResolvedTheme automatically
        document.documentElement.setAttribute('data-theme', 'dark');
        await Promise.resolve();
        expect(comp.ResolvedTheme.Appearance).toBe('dark');
        document.documentElement.removeAttribute('data-theme');
        await Promise.resolve();
        expect(comp.ResolvedTheme.Appearance).toBe('light');

        fixture.destroy();
    });

    it('emits presence activity, renders projected peer cursors & selection outlines (F-14), and passes canvas coordinates on comment (F-15)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.Collaborators = [
            {
                ClientID: 42,
                Name: 'Marc Laurent',
                Color: '#264FAF',
                PageID: 'page-1',
                SelectedIDs: ['node-start'],
                Cursor: { X: 140, Y: 90 },
                ViewportPoint: { X: 140, Y: 90 },
                InViewport: true,
                BadgeLabel: 'Marc Laurent',
            },
        ];
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="studio-presence-cursor"]')?.textContent).toContain('Marc Laurent');
        expect(el.querySelector('[data-testid="studio-presence-selection"]')).not.toBeNull();

        const presenceEvents: DiagramStudioPresenceEvent[] = [];
        comp.PresenceActivity.subscribe((e) => presenceEvents.push(e));
        const host = el.querySelector<HTMLElement>('[data-testid="diagram-canvas-host"]')!;
        host.dispatchEvent(new MouseEvent('pointermove', { clientX: 210, clientY: 160, bubbles: true }));
        expect(presenceEvents.length).toBeGreaterThanOrEqual(1);
        expect(presenceEvents[0].Cursor).toBeDefined();

        // F-15: canvas comment passes concrete finite Point coordinates
        const comments: DiagramStudioCommentEvent[] = [];
        comp.CommentRequested.subscribe((c) => comments.push(c));
        comp.Selection = { NodeIDs: [], EdgeIDs: [], GroupIDs: [], AnnotationIDs: [] };
        comp.OnCommentClick();
        expect(comments).toHaveLength(1);
        expect(comments[0].ElementKind).toBe('canvas');
        expect(comments[0].Point).toBeDefined();
        expect(Number.isFinite(comments[0].Point!.X)).toBe(true);
        expect(Number.isFinite(comments[0].Point!.Y)).toBe(true);

        // Async CardDisplays arrival must re-render canvas card slots (not stay stuck on Restricted card)
        const cardDoc = createIcfStudioDoc();
        cardDoc.Nodes.push({
            ID: 'n-kpi-1',
            Kind: 'card',
            Label: 'Active Gold Lots',
            Position: { X: 360, Y: 40 },
            Size: { Width: 220, Height: 140 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
            Card: { Kind: 'EntityView', ViewID: 'v-1', EntityName: 'ICF: Tasting Lots', ValueField: 'ScoreAvg', Display: 'kpi' },
        });
        comp.Document = cardDoc;
        comp.CardDisplays = {};
        fixture.detectChanges();
        const slotBefore = el.querySelector('[data-node-id="n-kpi-1"] [data-card-slot]')?.textContent ?? '';
        expect(slotBefore).toContain('Restricted card');

        comp.CardDisplays = {
            'n-kpi-1': {
                OwnerID: 'n-kpi-1',
                Title: 'Gold Medal Candidates',
                PrimaryValue: '94.8 pts',
                Subtitle: '14 records',
                Status: 'ready',
            },
        };
        fixture.detectChanges();
        const slotAfter = el.querySelector('[data-node-id="n-kpi-1"] [data-card-slot]')?.textContent ?? '';
        expect(slotAfter).toContain('Gold Medal Candidates');
        expect(slotAfter).toContain('94.8 pts');
        expect(slotAfter).not.toContain('Restricted card');

        fixture.destroy();
    });
});
