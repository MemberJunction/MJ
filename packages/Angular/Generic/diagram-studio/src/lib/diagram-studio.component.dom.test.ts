import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import {
    BuildBindingKey,
    BuildErdDiagramDocumentFromCapture,
    ComputeErdFieldSignatureHash,
    DIAGRAM_SCHEMA_VERSION,
    type DiagramDocument,
    type ErdFieldDescriptor,
} from '@memberjunction/diagram-core';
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

        // ReadOnly with CanSuggest=true unlocks Suggest-mode proposals while keeping Edit and Import blocked (F-1)
        comp.CanSuggest = true;
        fixture.detectChanges();
        comp.OnStencilAdd(comp.Stencils[0]);
        expect(emitted).toHaveLength(1); // Still blocked in edit mode
        comp.OnSetViewMode('suggest');
        fixture.detectChanges();
        comp.OnStencilAdd(comp.Stencils[0]);
        expect(emitted).toHaveLength(2);
        expect(emitted[1].ViewMode).toBe('suggest');
        const importBtn = el.querySelector<HTMLButtonElement>('[data-testid="studio-import-btn"]');
        expect(importBtn?.disabled).toBe(true);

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

    it('routes Ctrl/Cmd+Z, Shift+Z, and Ctrl+Y from inside the focused canvas to UndoRequested/RedoRequested exactly once (F-3)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.CanUndo = true;
        comp.CanRedo = true;
        fixture.detectChanges();

        let undoCount = 0;
        let redoCount = 0;
        comp.UndoRequested.subscribe(() => undoCount++);
        comp.RedoRequested.subscribe(() => redoCount++);

        const el = fixture.nativeElement as HTMLElement;
        const nodeEl = el.querySelector<HTMLElement>('[data-node-id="node-start"]')!;
        expect(nodeEl).not.toBeNull();

        nodeEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(undoCount).toBe(1);
        expect(redoCount).toBe(0);

        nodeEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        expect(undoCount).toBe(1);
        expect(redoCount).toBe(1);

        const stage = el.querySelector<HTMLElement>('.mj-diagram-stage')!;
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(undoCount).toBe(1);
        expect(redoCount).toBe(2);

        // Editable input inside inspector must not trigger canvas undo/redo
        const input = el.querySelector<HTMLInputElement>('[data-testid="inspector-doc-title"]');
        expect(input).not.toBeNull();
        input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(undoCount).toBe(1);

        // Suggest mode blocks Ctrl+Z undo emission
        comp.OnSetViewMode('suggest');
        nodeEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(undoCount).toBe(1);

        fixture.destroy();
    });

    it('supports Ctrl+C/V paste, Ctrl+D duplicate, and Duplicate/Align/Distribute controls in edit and suggest modes (F-4)', () => {
        const doc = createIcfStudioDoc();
        doc.Nodes.push({
            ID: 'node-third',
            Kind: 'process',
            Label: 'Third Step',
            Position: { X: 260, Y: 340 },
            Size: { Width: 180, Height: 70 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });

        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = doc;
        fixture.detectChanges();

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((e) => emitted.push(e));

        // 1. Ctrl+D inside canvas emits paste with duplicated shape in edit mode
        comp.OnSelectOutlineRow(comp.OutlineRows.find((r) => r.ID === 'node-start')!);
        const stage = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.mj-diagram-stage')!;
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(emitted).toHaveLength(1);
        expect(emitted[0].Reason).toBe('paste');
        expect(emitted[0].ProposedDocument?.Nodes.length).toBe(4);
        expect(emitted[0].ViewMode).toBe('edit');

        // 2. Ctrl+C then Ctrl+V in suggest mode emits once with ViewMode='suggest'
        comp.OnSetViewMode('suggest');
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
        expect(emitted).toHaveLength(2);
        expect(emitted[1].Reason).toBe('paste');
        expect(emitted[1].ViewMode).toBe('suggest');

        // 3. Toolbar Duplicate button works in suggest mode
        comp.OnDuplicateSelected();
        expect(emitted).toHaveLength(3);
        expect(emitted[2].Reason).toBe('duplicate');
        expect(emitted[2].ProposedDocument?.Nodes.length).toBe(4);

        // 4. Multi-select Align & Distribute emit exactly once each (never doubled with BeforeDocumentMutation)
        comp.OnSetViewMode('edit');
        const ctrl = Reflect.get(comp, 'controller') as { Select: (sel: { NodeIDs: string[]; EdgeIDs: string[]; GroupIDs: string[] }) => void };
        ctrl.Select({ NodeIDs: ['node-start', 'node-card', 'node-third'], EdgeIDs: [], GroupIDs: [] });
        fixture.detectChanges();

        comp.OnAlignSelected('left');
        expect(emitted).toHaveLength(4);
        expect(emitted[3].ProposedDocument?.Nodes.find((n) => n.ID === 'node-third')?.Position.X).toBe(60);

        comp.OnDistributeSelected('vertical');
        expect(emitted).toHaveLength(5);
        expect(emitted[4].Operations[0].Type).toBe('move_elements');

        // Suggest mode Align emits with ViewMode='suggest'
        comp.OnSetViewMode('suggest');
        comp.OnAlignSelected('right');
        expect(emitted).toHaveLength(6);
        expect(emitted[5].ViewMode).toBe('suggest');

        fixture.destroy();
    });

    it('renders per-operation add/move/delete/reroute visual overlays on canvas and hides them in Clean Preview (F-5)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.Suggestions = [
            {
                SuggestionID: 'sug-add',
                Kind: 'add',
                PageID: 'page-1',
                Label: 'Add audit step',
                OriginalSummary: 'None (new shape)',
                ProposedSummary: 'Add process "Audit" at (320, 120)',
                AuthorName: 'Claire Dubois',
                Status: 'Pending',
                VisualOps: [
                    {
                        Key: 'add-0',
                        Kind: 'add',
                        ElementKind: 'node',
                        ElementID: 'node-audit',
                        Label: 'Audit',
                        BeforeText: 'None (new shape)',
                        AfterText: 'Add process "Audit" at (320, 120)',
                        ProposedBounds: { X: 320, Y: 120, Width: 180, Height: 70 },
                    },
                ],
            },
            {
                SuggestionID: 'sug-move',
                Kind: 'move',
                PageID: 'page-1',
                Label: 'Shift Submit Evidence',
                OriginalSummary: 'Submit Evidence: (60, 60)',
                ProposedSummary: 'Submit Evidence: (200, 100)',
                AuthorName: 'Claire Dubois',
                Status: 'Pending',
                VisualOps: [
                    {
                        Key: 'move-0',
                        Kind: 'move',
                        ElementKind: 'node',
                        ElementID: 'node-start',
                        Label: 'Submit Evidence',
                        BeforeText: 'Submit Evidence: (60, 60)',
                        AfterText: 'Submit Evidence: (200, 100)',
                        OriginalBounds: { X: 60, Y: 60, Width: 180, Height: 64 },
                        ProposedBounds: { X: 200, Y: 100, Width: 180, Height: 64 },
                    },
                ],
            },
            {
                SuggestionID: 'sug-del',
                Kind: 'delete',
                PageID: 'page-1',
                Label: 'Delete KPI card',
                OriginalSummary: 'card "Aging Rule KPI" at (60, 200)',
                ProposedSummary: 'Removed',
                AuthorName: 'Claire Dubois',
                Status: 'Pending',
                VisualOps: [
                    {
                        Key: 'del-0',
                        Kind: 'delete',
                        ElementKind: 'node',
                        ElementID: 'node-card',
                        Label: 'Aging Rule KPI',
                        BeforeText: 'card "Aging Rule KPI" at (60, 200)',
                        AfterText: 'Removed',
                        OriginalBounds: { X: 60, Y: 200, Width: 200, Height: 100 },
                    },
                ],
            },
            {
                SuggestionID: 'sug-reroute',
                Kind: 'reroute',
                PageID: 'page-1',
                Label: 'Reroute Next edge',
                OriginalSummary: 'Connector "Next" (orthogonal, 0 waypoints)',
                ProposedSummary: 'Connector "Next" (curved, 1 waypoints)',
                AuthorName: 'Claire Dubois',
                Status: 'Pending',
                VisualOps: [
                    {
                        Key: 'reroute-0',
                        Kind: 'reroute',
                        ElementKind: 'edge',
                        ElementID: 'edge-1',
                        Label: 'Next',
                        BeforeText: 'Connector "Next" (orthogonal, 0 waypoints)',
                        AfterText: 'Connector "Next" (curved, 1 waypoints)',
                        OriginalEdgePoints: [{ X: 150, Y: 92 }, { X: 160, Y: 250 }],
                        ProposedEdgePoints: [{ X: 150, Y: 92 }, { X: 260, Y: 170 }, { X: 160, Y: 250 }],
                    },
                ],
            },
        ];
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="diagram-suggestion-canvas-layer"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="suggestion-ghost-box"]')?.getAttribute('aria-label')).toContain('Add process "Audit"');
        expect(el.querySelector('[data-testid="suggestion-move-origin"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="suggestion-move-target"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="suggestion-move-arrow"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="suggestion-delete-outline"]')?.getAttribute('aria-label')).toContain('Removed');
        expect(el.querySelector('[data-testid="suggestion-edge-old"]')).not.toBeNull();
        expect(el.querySelector('[data-testid="suggestion-edge-new"]')).not.toBeNull();

        // Clean Preview hides both canvas visual overlays and floating cards
        comp.OnSetViewMode('clean-preview');
        fixture.detectChanges();
        expect(el.querySelector('[data-testid="diagram-suggestion-canvas-layer"]')).toBeNull();
        expect(el.querySelector('[data-testid="diagram-suggestion-overlays"]')).toBeNull();

        fixture.destroy();
    });

    it('emits exactly one combined move_elements operation for mixed node + annotation drag/nudge (F-7)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        fixture.detectChanges();

        const ctrl = Reflect.get(comp, 'controller') as {
            Select: (sel: { NodeIDs: string[]; EdgeIDs: string[]; GroupIDs: string[]; AnnotationIDs: string[] }) => void;
        };
        ctrl.Select({ NodeIDs: ['node-start'], EdgeIDs: [], GroupIDs: [], AnnotationIDs: ['note-1'] });
        fixture.detectChanges();

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((e) => emitted.push(e));

        const stage = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.mj-diagram-stage')!;
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));

        expect(emitted).toHaveLength(1);
        const op = emitted[0].Operations[0];
        expect(op.Type).toBe('move_elements');
        if (op.Type === 'move_elements') {
            expect(op.NodePositions?.['node-start']?.X).toBe(64);
            expect(op.AnnotationPositions?.['note-1']?.X).toBe(304);
        }

        fixture.destroy();
    });

    it('emits add_group for swimlane and group stencils and preserves DefaultCard / DefaultTargetPageID (F-8)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        fixture.detectChanges();

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((e) => emitted.push(e));

        const swimlaneStencil = comp.Stencils.find((s) => s.Kind === 'swimlane')!;
        const groupStencil = comp.Stencils.find((s) => s.Kind === 'group')!;
        expect(swimlaneStencil).toBeDefined();
        expect(groupStencil).toBeDefined();

        comp.OnStencilAdd(swimlaneStencil);
        comp.OnStencilAdd(groupStencil);

        expect(emitted).toHaveLength(2);
        expect(emitted[0].Operations[0].Type).toBe('add_group');
        expect(emitted[0].ProposedDocument?.Groups).toHaveLength(2);
        expect(emitted[0].ProposedDocument?.Nodes).toHaveLength(2);
        expect(emitted[0].ProposedDocument?.Groups[1].Kind).toBe('swimlane');

        expect(emitted[1].Operations[0].Type).toBe('add_group');
        expect(emitted[1].ProposedDocument?.Groups).toHaveLength(2);
        expect(emitted[1].ProposedDocument?.Groups[1].Kind).toBe('group');

        // Card and page-reference stencils preserve DefaultCard and DefaultTargetPageID
        comp.OnStencilAdd({
            Kind: 'card',
            Label: 'KPI Card',
            DefaultLabel: 'Lot KPI',
            DefaultSize: { Width: 220, Height: 120 },
            DefaultCard: { Kind: 'EntityView', ViewID: 'v-icf-1', EntityName: 'ICF: Tasting Lots', Display: 'kpi' },
        });
        comp.OnStencilAdd({
            Kind: 'page-reference',
            Label: 'Page Link',
            DefaultLabel: 'Go to Escalations',
            DefaultSize: { Width: 180, Height: 64 },
            DefaultTargetPageID: 'page-2',
        });

        expect(emitted).toHaveLength(4);
        const addedCardNode = emitted[2].ProposedDocument?.Nodes.find((n) => n.Label === 'Lot KPI');
        expect(addedCardNode?.Card).toEqual({ Kind: 'EntityView', ViewID: 'v-icf-1', EntityName: 'ICF: Tasting Lots', Display: 'kpi' });
        const addedPageRef = emitted[3].ProposedDocument?.Nodes.find((n) => n.Label === 'Go to Escalations');
        expect(addedPageRef?.TargetPageID).toBe('page-2');

        fixture.destroy();
    });

    it('resolves light and dark Brand Kit canvas theme tokens independently of the host data-theme (F-9)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createIcfStudioDoc();
        comp.BrandTheme = { PrimaryColor: '#264FAF', HeadingFont: 'Georgia, serif', BodyFont: 'Inter, sans-serif' };

        // Light host + explicit dark canvas appearance
        document.documentElement.setAttribute('data-theme', 'light');
        comp.Appearance = 'dark';
        fixture.detectChanges();
        const darkVars = comp.ThemeCssVars;
        expect(comp.ResolvedTheme.Appearance).toBe('dark');
        expect(darkVars['--mj-diagram-surface']).toBe(comp.ResolvedTheme.Surface);
        expect(darkVars['--mj-diagram-text-primary']).toBe(comp.ResolvedTheme.TextPrimary);
        expect(darkVars['--mj-diagram-edge']).toBe(comp.ResolvedTheme.EdgeStroke);
        expect(darkVars['--mj-diagram-heading-font']).toContain('Georgia');

        // Dark host + explicit light canvas appearance
        document.documentElement.setAttribute('data-theme', 'dark');
        comp.Appearance = 'light';
        fixture.detectChanges();
        const lightVars = comp.ThemeCssVars;
        expect(comp.ResolvedTheme.Appearance).toBe('light');
        expect(lightVars['--mj-diagram-surface']).not.toBe(darkVars['--mj-diagram-surface']);
        expect(lightVars['--mj-diagram-text-primary']).not.toBe(darkVars['--mj-diagram-text-primary']);

        document.documentElement.removeAttribute('data-theme');
        fixture.destroy();
    });

    it('renders accessible table rows inside safe card slots using textContent only (F-10)', () => {
        const doc = createIcfStudioDoc();
        doc.Nodes.push({
            ID: 'n-table-card',
            Kind: 'card',
            Label: 'Finalist Lots',
            Position: { X: 360, Y: 40 },
            Size: { Width: 260, Height: 180 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
            Card: { Kind: 'EntityView', ViewID: 'v-icf-tbl', EntityName: 'ICF: Tasting Lots', ValueField: 'Score', Display: 'table' },
        });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = doc;
        comp.CardDisplays = {
            'n-table-card': {
                OwnerID: 'n-table-card',
                Title: 'Finalist Lots',
                PrimaryValue: '12 records',
                Subtitle: 'Top 2 of 12 rows',
                Status: 'ready',
                Columns: ['EntryCode', 'Score'],
                Rows: [
                    ['ICF-001', '96.4'],
                    ['<img src=x onerror=1>', '95.1'],
                ],
                ActionLabel: 'Open Entity',
                TargetEntityName: 'ICF: Tasting Lots',
            },
        };
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        const table = el.querySelector<HTMLTableElement>('[data-node-id="n-table-card"] [data-testid="studio-card-table"]');
        expect(table).not.toBeNull();
        expect(Array.from(table!.querySelectorAll('th')).map((th) => th.textContent)).toEqual(['EntryCode', 'Score']);
        expect(Array.from(table!.querySelectorAll('tbody td')).map((td) => td.textContent)).toEqual([
            'ICF-001',
            '96.4',
            '<img src=x onerror=1>',
            '95.1',
        ]);
        // Must use textContent only — zero injected HTML elements
        expect(table!.querySelector('img')).toBeNull();

        fixture.destroy();
    });

    it('clears selection when switching pages or pressing Escape with no open overlay', () => {
        const doc = createIcfStudioDoc();
        const firstNode = doc.Nodes[0];
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = doc;
        fixture.detectChanges();

        comp.OnSelectOutlineRow({ ID: firstNode.ID, Kind: 'node', Label: firstNode.Label, Detail: firstNode.Kind, Locked: false, PageID: 'page-1' });
        expect(comp.Selection.NodeIDs).toEqual([firstNode.ID]);

        comp.OnSelectPage('page-2');
        expect(comp.EffectiveActivePageID).toBe('page-2');
        expect(comp.Selection.NodeIDs).toEqual([]);

        comp.OnSelectPage('page-1');
        comp.OnSelectOutlineRow({ ID: firstNode.ID, Kind: 'node', Label: firstNode.Label, Detail: firstNode.Kind, Locked: false, PageID: 'page-1' });
        expect(comp.Selection.NodeIDs).toEqual([firstNode.ID]);

        const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        comp.OnHostKeyDown(escEvent);
        expect(comp.Selection.NodeIDs).toEqual([]);

        fixture.destroy();
    });
});

const PERSON_ID = '22222222-2222-4222-8222-222222222222';
const PROFILE_ID = '33333333-3333-4333-8333-333333333333';

function createSampleErd() {
    const fields: ErdFieldDescriptor[] = [
        { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
        { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    return BuildErdDiagramDocumentFromCapture({
        DocumentID: 'ng-erd-1',
        Title: 'ICF Core Domain ERD',
        CapturedAt: '2026-12-29T12:00:00.000Z',
        SourceOrigin: 'EntityAdmin',
        Nodes: [
            {
                EntityID: PERSON_ID,
                EntityName: 'Common: People',
                SchemaName: '__mj_BizAppsCommon',
                Position: { X: 48, Y: 96 },
                Fields: fields,
            },
        ],
        ForeignKeys: [],
    });
}

describe('DiagramStudioComponent (L2A Angular)', () => {
    it('renders ERD picker, honors BeforeAddSchemaEntities veto, and emits AfterAddSchemaEntities when accepted', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;

        comp.Document = createSampleErd();
        comp.Schemas = [
            {
                SchemaName: '__mj_BizAppsCommon',
                Entities: [
                    { EntityID: PERSON_ID, EntityName: 'Common: People', SchemaName: '__mj_BizAppsCommon' },
                    { EntityID: PROFILE_ID, EntityName: 'Member Profiles', SchemaName: '__mj_BizAppsCommon' },
                ],
            },
        ];
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('Already on page');
        expect(comp.IsEntityOnPage(PERSON_ID)).toBe(true);
        expect(comp.IsEntityOnPage(PROFILE_ID)).toBe(false);

        // Veto path: AfterAddSchemaEntities must NOT fire
        const afterSpy = vi.fn();
        comp.AfterAddSchemaEntities.subscribe(afterSpy);
        const vetoSub = comp.BeforeAddSchemaEntities.subscribe((e) => {
            e.Cancel = true;
        });
        comp.TogglePickerEntity(PROFILE_ID);
        comp.ConfirmAddSelectedEntities();
        expect(afterSpy).not.toHaveBeenCalled();

        // Accepted path: AfterAddSchemaEntities fires once
        vetoSub.unsubscribe();
        comp.ConfirmAddSelectedEntities();
        expect(afterSpy).toHaveBeenCalledTimes(1);
        expect(afterSpy.mock.calls[0]?.[0]?.EntityIDs).toEqual([PROFILE_ID]);
        fixture.destroy();
    });

    it('renders non-blocking Schema Drift banner and emits ApplyErdSchemaRefresh operation', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const doc = createSampleErd();
        const nextFields: ErdFieldDescriptor[] = [
            { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
            { FieldID: 'p-name', Name: 'Name', Type: 'nvarchar(100)', Ordinal: 2, Nullable: false, PrimaryKey: false },
            { FieldID: 'p-reg', Name: 'PreferredRegion', Type: 'nvarchar(60)', Ordinal: 3, Nullable: true, PrimaryKey: false },
        ];
        comp.Document = doc;
        comp.SchemaDrift = {
            PageID: 'page_erd_1',
            Columns: [{ EntityID: PERSON_ID, Delta: { Kind: 'added', After: nextFields[2]! } }],
            ForeignKeys: [],
            UnavailableEntityIDs: [],
        };
        comp.LiveMetadataSnapshot = {
            ComparableEntityIDs: [PERSON_ID],
            Entities: [
                {
                    EntityID: PERSON_ID,
                    EntityName: 'Common: People',
                    SchemaName: '__mj_BizAppsCommon',
                    CapturedAt: '2026-12-29T13:00:00.000Z',
                    FieldSignatureHash: ComputeErdFieldSignatureHash(nextFields),
                    Fields: nextFields,
                },
            ],
            ForeignKeys: [],
        };
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('1 new column in Common: People');

        const opSpy = vi.fn();
        comp.OperationsRequested.subscribe(opSpy);
        comp.TriggerSchemaRefresh();
        expect(opSpy).toHaveBeenCalledTimes(1);
        expect(opSpy.mock.calls[0]?.[0]?.Operation?.Kind).toBe('ApplyErdSchemaRefresh');
        fixture.destroy();
    });

    it('renders Live Record Preview drawer with FLS restricted masks', () => {
        TestBed.configureTestingModule({ imports: [DiagramStudioComponent] });
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        comp.Document = createSampleErd();
        comp.InspectedRecord = {
            EntityName: 'Common: People',
            RecordID: PERSON_ID,
            BindingKey: BuildBindingKey('Common: People', PERSON_ID),
            Title: 'Claire Dubois',
            Subtitle: 'Executive Director, ICF',
            Cells: {
                Location: { Kind: 'value', Text: 'Geneva HQ' },
                CompensationBand: { Kind: 'restricted' },
            },
            Pinned: true,
            ZoneName: 'Alpine Standards Leadership',
            ManualLinks: ['Executive Sponsor'],
        };
        fixture.detectChanges();

        expect(fixture.nativeElement.textContent).toContain('Claire Dubois');
        expect(fixture.nativeElement.textContent).toContain('[Restricted by FLS]');
        fixture.destroy();
    });

    it('renders unique 16x16 SVG shape icons for every palette stencil & annotation with zero Sticky Note/Callout duplicates', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const baseDoc = createIcfStudioDoc();
        comp.Document = {
            ...baseDoc,
            Nodes: baseDoc.Nodes.filter((n) => !n.Card),
            Edges: [],
        };
        comp.ApplyContainerWidth(1440);
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        const palette = el.querySelector<HTMLElement>('[data-testid="diagram-stencil-palette"]')!;
        expect(palette).not.toBeNull();

        // Zero generic fa-shapes fallback icons remain inside the palette
        expect(palette.querySelectorAll('.fa-shapes')).toHaveLength(0);

        const stencilButtons = Array.from(palette.querySelectorAll<HTMLButtonElement>('button[data-stencil-kind]'));
        const annotationButtons = Array.from(palette.querySelectorAll<HTMLButtonElement>('button[data-annotation-kind]'));
        expect(stencilButtons.length).toBeGreaterThanOrEqual(14);
        expect(annotationButtons.map((b) => b.dataset['annotationKind'])).toEqual(['sticky', 'callout', 'label']);

        // Sticky Note & Callout must NOT be duplicated under Stencils
        const stencilKinds = stencilButtons.map((b) => b.dataset['stencilKind']);
        expect(stencilKinds).not.toContain('sticky');
        expect(stencilKinds).not.toContain('callout');

        const allLabels = [...stencilButtons, ...annotationButtons].map((b) => b.textContent?.trim() ?? '');
        expect(allLabels.filter((l) => l === 'Sticky Note')).toHaveLength(1);
        expect(allLabels.filter((l) => l === 'Callout')).toHaveLength(1);

        // Every single stencil + annotation renders its own unique 16x16 SVG silhouette
        const svgSignatures = new Set<string>();
        for (const btn of [...stencilButtons, ...annotationButtons]) {
            const svg = btn.querySelector<SVGSVGElement>('svg.mj-ds__stencil-icon');
            expect(svg).not.toBeNull();
            expect(svg!.getAttribute('viewBox')).toBe('0 0 16 16');
            const sig = Array.from(svg!.children)
                .map((child) =>
                    `${child.tagName.toLowerCase()}:${Array.from(child.attributes)
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map((a) => `${a.name}=${a.value}`)
                        .join(',')}`,
                )
                .join('|');
            expect(sig.length).toBeGreaterThan(0);
            svgSignatures.add(sig);
        }
        expect(svgSignatures.size).toBe(stencilButtons.length + annotationButtons.length);

        fixture.destroy();
    });

    it('toggles per-document canvas grid from toolbar & inspector, emits update_document, and stays independent across documents', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const docA = createIcfStudioDoc();
        comp.Document = docA;
        comp.ApplyContainerWidth(1440);
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        const stage = el.querySelector<HTMLElement>('.mj-diagram-stage')!;
        const toggleBtn = el.querySelector<HTMLButtonElement>('[data-testid="studio-grid-toggle"]')!;
        expect(toggleBtn).not.toBeNull();
        expect(comp.ShowGrid).toBe(true);
        expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
        expect(toggleBtn.title).toBe('Hide grid');
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);

        const emitted: DiagramStudioOperationsEvent[] = [];
        comp.OperationsRequested.subscribe((evt) => {
            emitted.push(evt);
            if (evt.ProposedDocument) {
                comp.Document = evt.ProposedDocument;
                fixture.detectChanges();
            }
        });

        // Clicking toolbar Grid toggle persists ShowGrid: false via update_document and hides grid immediately
        toggleBtn.click();
        fixture.detectChanges();
        expect(emitted).toHaveLength(1);
        expect(emitted[0].Operations).toEqual([{ Type: 'update_document', Changes: { ShowGrid: false } }]);
        expect(comp.ShowGrid).toBe(false);
        expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
        expect(toggleBtn.title).toBe('Show grid');
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

        const savedDocA = emitted[0].ProposedDocument!;
        expect(savedDocA.ShowGrid).toBe(false);

        // Switching to a second document with legacy omitted ShowGrid restores grid ON independently
        const docB: DiagramDocument = { ...createIcfStudioDoc(), ID: 'icf-studio-doc-b', Title: 'Second Diagram' };
        comp.Document = docB;
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(true);
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);

        // Reloading Doc A restores its persisted ShowGrid: false state
        comp.Document = savedDocA;
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(false);
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

        // Inspector Canvas Grid dropdown also emits update_document to turn grid back ON
        const gridSelect = el.querySelector<HTMLSelectElement>('[data-testid="inspector-doc-show-grid"]')!;
        expect(gridSelect).not.toBeNull();
        expect(gridSelect.value).toBe('off');
        gridSelect.value = 'on';
        gridSelect.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(emitted).toHaveLength(2);
        expect(emitted[1].Operations).toEqual([{ Type: 'update_document', Changes: { ShowGrid: true } }]);
        expect(comp.ShowGrid).toBe(true);
        expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);

        fixture.destroy();
    });

    it('handles controlled doc switch/null clear (H2), double toggle without listener (M1), read-only/edit mode sync (M2), custom sticky stencil (M8), and compact aria-pressed (L2/L3)', () => {
        const fixture = TestBed.createComponent(DiagramStudioComponent);
        const comp = fixture.componentInstance;
        const baseDoc = createIcfStudioDoc();
        const plainDoc: DiagramDocument = { ...baseDoc, Nodes: baseDoc.Nodes.filter((n) => !n.Card), Edges: [] };
        comp.Document = plainDoc;
        comp.ApplyContainerWidth(1440);
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        const toggleBtn = el.querySelector<HTMLButtonElement>('[data-testid="studio-grid-toggle"]')!;
        expect(toggleBtn.getAttribute('aria-label')).toBe('Grid');

        // M1: Without OperationsRequested subscriber, clicking Grid twice toggles OFF then back ON cleanly
        toggleBtn.click();
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(false);
        toggleBtn.click();
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(true);

        // M2: ReadOnly hides grid locally (inspector agrees) and returning to edit mode restores persisted state
        comp.ReadOnly = true;
        fixture.detectChanges();
        toggleBtn.click();
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(false);
        const inspectorGrid = el.querySelector<HTMLSelectElement>('[data-testid="inspector-doc-show-grid"]')!;
        expect(inspectorGrid.value).toBe('off');
        comp.ReadOnly = false;
        fixture.detectChanges();
        expect(comp.ShowGrid).toBe(true);
        expect(inspectorGrid.value).toBe('on');

        // M8 & Round 2 M4: Custom sticky stencils (without ID or with custom ID/size) are preserved in PaletteStencils
        comp.Stencils = [
            { Kind: 'sticky', Label: 'Risk', DefaultLabel: 'Risk Note', DefaultSize: { Width: 180, Height: 100 } },
            { ID: 'special', Kind: 'sticky', Label: 'Sticky Note', DefaultLabel: 'Review Note', DefaultSize: { Width: 400, Height: 200 } },
        ];
        fixture.detectChanges();
        expect(comp.PaletteStencils).toHaveLength(2);

        // Round 2 L1: Inspector select resets to authoritative state when a controlled host declines the operation
        const declineSub = comp.OperationsRequested.subscribe(() => {
            /* intentionally decline by not updating comp.Document */
        });
        inspectorGrid.value = 'off';
        inspectorGrid.dispatchEvent(new Event('change'));
        fixture.detectChanges();
        expect(inspectorGrid.value).toBe('on');
        declineSub.unsubscribe();

        // L2: Compact width overflow menu grid button exposes aria-pressed cleanly
        comp.ApplyContainerWidth(460);
        comp.ToggleOverlay('overflow');
        fixture.detectChanges();
        const compactGridBtn = el.querySelector<HTMLButtonElement>('[data-testid="studio-overflow-grid-toggle"]')!;
        expect(compactGridBtn).not.toBeNull();
        expect(compactGridBtn.getAttribute('aria-pressed')).toBe('true');

        // H2: Listener synchronously clearing Document to null does not throw
        comp.ApplyContainerWidth(1440);
        fixture.detectChanges();
        const sub = comp.OperationsRequested.subscribe(() => {
            comp.Document = null;
        });
        expect(() => comp.ToggleGrid()).not.toThrow();
        sub.unsubscribe();

        fixture.destroy();
    });
});
