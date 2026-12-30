// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
    DiagramDocumentStore,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramDocument,
} from '../../index.js';
import { MJDiagramCanvasController, MinimapClientPointToCanvasCenter } from '../index.js';

function createFixtureDocument(): DiagramDocument {
    return {
        ID: 'dom-test-diagram',
        Title: 'Service Architecture',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Groups: [
            {
                ID: 'lane-1',
                Kind: 'swimlane',
                Label: 'API Tier',
                Position: { X: 20, Y: 20 },
                Size: { Width: 620, Height: 240 },
            },
        ],
        Nodes: [
            {
                ID: 'n1',
                Kind: 'start-end',
                Label: 'Gateway',
                Position: { X: 60, Y: 100 },
                Size: { Width: 170, Height: 64 },
                GroupID: 'lane-1',
                Ports: [{ ID: 'n1-out', Direction: 'output', Side: 'right' }],
            },
            {
                ID: 'n2',
                Kind: 'decision',
                Label: 'Authorized?',
                Position: { X: 360, Y: 80 },
                Size: { Width: 180, Height: 104 },
                GroupID: 'lane-1',
                Ports: [
                    { ID: 'n2-in', Direction: 'input', Side: 'left' },
                    { ID: 'n2-out', Direction: 'output', Side: 'right' },
                ],
            },
            {
                ID: 'n3',
                Kind: 'database',
                Label: 'Primary DB',
                Subtitle: 'SQL',
                Position: { X: 720, Y: 80 },
                Size: { Width: 184, Height: 108 },
                Ports: [{ ID: 'n3-in', Direction: 'input', Side: 'left' }],
            },
        ],
        Edges: [
            { ID: 'e1', SourceNodeID: 'n1', SourcePortID: 'n1-out', TargetNodeID: 'n2', TargetPortID: 'n2-in', Label: 'Verify JWT' },
            { ID: 'e2', SourceNodeID: 'n2', SourcePortID: 'n2-out', TargetNodeID: 'n3', TargetPortID: 'n3-in', Label: 'Allowed' },
        ],
    };
}

describe('MJDiagramCanvasController (L1 Vanilla DOM/SVG)', () => {
    it('accepts a host-provided layout preview in controlled mode without moving a locked layer', () => {
        const doc = createFixtureDocument();
        doc.Pages = [{ ID: 'p', Name: 'Main', Order: 0 }];
        doc.Layers = ['fixed', 'open'].map((ID, Order) => ({
            ID, Order, PageID: 'p', Name: ID, Locked: ID === 'fixed', Visible: true,
        }));
        doc.Groups[0]!.LayerID = 'fixed';
        const store = new DiagramDocumentStore(doc);
        const ctrl = new MJDiagramCanvasController(document.createElement('div'), { Controlled: true, Document: doc });
        try {
            const original = ctrl.ExportJson();
            const preview = store.PreviewAutoLayout({ Direction: 'vertical' });
            expect(ctrl.CanUndo).toBe(false);
            ctrl.SetDocument(ImportDiagramFromJson(ExportDiagramToJson(preview)), { PreserveHistory: true });
            expect(ctrl.Document.Groups).toEqual(store.Document.Groups);
            expect(ctrl.Document.Nodes.slice(0, 2)).toEqual(store.Document.Nodes.slice(0, 2));
            expect(ctrl.Document.Nodes[2]!.Position).not.toEqual(store.Document.Nodes[2]!.Position);
            expect(ctrl.CanUndo).toBe(true);
            ctrl.On('BeforeDocumentMutation', e => ctrl.SetDocument(e.ProposedDocument, { PreserveHistory: true }));
            expect(ctrl.Undo()).toBe(true);
            expect(ctrl.Document).toEqual(store.Document);
            expect(ctrl.ExportJson()).toBe(original);
            expect(ctrl.CanUndo).toBe(false);
        } finally {
            ctrl.Destroy();
        }
    });

    it('keeps hidden and locked layers intact on Ctrl+A followed by Delete', () => {
        const doc = createFixtureDocument();
        doc.Pages = [{ ID: 'p', Name: 'Main', Order: 0 }];
        doc.Layers = ['locked', 'hidden', 'open'].map((ID, Order) => ({
            ID, Order, PageID: 'p', Name: ID, Locked: ID === 'locked', Visible: ID !== 'hidden',
        }));
        doc.Groups[0]!.LayerID = 'locked';
        doc.Nodes[2]!.LayerID = 'hidden';
        doc.Nodes.push({ ...doc.Nodes[2]!, ID: 'editable', LayerID: 'open' });
        doc.Edges[0]!.LayerID = 'locked';
        doc.Edges[1]!.LayerID = 'hidden';
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, { Document: doc });
        try {
            const root = host.querySelector<HTMLElement>('.mj-diagram-root')!;
            root.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
            expect(ctrl.Selection).toMatchObject({ NodeIDs: ['editable'], GroupIDs: [], EdgeIDs: [] });
            root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
            expect(ctrl.Document.Nodes.map(n => n.ID)).toEqual(['n1', 'n2', 'n3']);
            expect(ctrl.Document.Edges).toHaveLength(2);
            expect(ctrl.Undo()).toBe(true);
            expect(ctrl.Document.Nodes).toHaveLength(4);
        } finally {
            ctrl.Destroy();
        }
    });

    it('renders swimlanes, stencils, routed SVG paths, label pills, toolbar, palette, and minimap', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: createFixtureDocument() });

        expect(host.querySelectorAll('.mj-diagram-group').length).toBe(1);
        expect(host.querySelectorAll('.mj-diagram-node').length).toBe(3);
        expect(host.querySelectorAll('.mj-diagram-edge-path').length).toBe(2);
        expect(host.querySelectorAll('.mj-diagram-edge-label').length).toBe(2);
        expect(host.querySelector('.mj-diagram-toolbar')).toBeTruthy();
        expect(host.querySelectorAll('.mj-diagram-palette-item').length).toBeGreaterThanOrEqual(5);
        expect(host.querySelector('.mj-diagram-minimap-svg')).toBeTruthy();
        expect(host.querySelector('.mj-diagram-statusbar')?.textContent).toContain('3 shapes');

        ctrl.Destroy();
        expect(host.childElementCount).toBe(0);
        // Second Destroy call must be safely idempotent
        expect(() => ctrl.Destroy()).not.toThrow();
        host.remove();
    });

    it('enforces synchronous Before*/After* cancellation contracts without mutating state', () => {
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, { Document: createFixtureDocument() });
        const afterSelect = vi.fn();
        const afterDelete = vi.fn();
        const afterAdd = vi.fn();

        ctrl.On('BeforeSelectionChange', (e) => {
            if (e.NextSelection.NodeIDs.includes('n3')) e.Cancel = true;
        });
        ctrl.On('AfterSelectionChange', afterSelect);
        expect(ctrl.Select({ NodeIDs: ['n3'] })).toBe(false);
        expect(afterSelect).not.toHaveBeenCalled();
        expect(ctrl.Selection.NodeIDs).toEqual([]);

        expect(ctrl.Select({ NodeIDs: ['n1'] })).toBe(true);
        expect(afterSelect).toHaveBeenCalledTimes(1);

        ctrl.On('BeforeDelete', (e) => {
            e.Cancel = true;
        });
        ctrl.On('AfterDelete', afterDelete);
        expect(ctrl.DeleteSelected()).toBe(false);
        expect(afterDelete).not.toHaveBeenCalled();
        expect(ctrl.Document.Nodes.length).toBe(3);
        expect(ctrl.CanUndo).toBe(false);

        ctrl.On('BeforeNodeAdd', (e) => {
            e.Cancel = true;
        });
        ctrl.On('AfterNodeAdd', afterAdd);
        const processBtn = host.querySelector<HTMLButtonElement>('[data-stencil-kind="process"]')!;
        processBtn.click();
        expect(afterAdd).not.toHaveBeenCalled();
        expect(ctrl.Document.Nodes.length).toBe(3);

        ctrl.Destroy();
    });

    it('adds shapes from palette, runs undo/redo, auto-layout, align/distribute, and exports SVG/Mermaid', () => {
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, { Document: createFixtureDocument() });

        const noteBtn = host.querySelector<HTMLButtonElement>('[data-stencil-kind="note"]')!;
        noteBtn.click();
        expect(ctrl.Document.Nodes.length).toBe(4);
        expect(ctrl.CanUndo).toBe(true);

        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.Document.Nodes.length).toBe(3);
        expect(ctrl.CanRedo).toBe(true);

        expect(ctrl.Redo()).toBe(true);
        expect(ctrl.Document.Nodes.length).toBe(4);

        ctrl.Select({ NodeIDs: ['n1', 'n2', 'n3'] });
        expect(host.textContent).toContain('Align L');
        expect(host.textContent).toContain('Dist H');
        ctrl.AlignSelected('top');
        const ys = ctrl.Document.Nodes.filter((n) => ['n1', 'n2', 'n3'].includes(n.ID)).map((n) => n.Position.Y);
        expect(new Set(ys).size).toBe(1);

        ctrl.AutoLayout('vertical');
        expect(ctrl.Document.Direction).toBe('vertical');
        expect(ctrl.ExportSvg()).toContain('<svg ');
        expect(ctrl.ExportMermaid()).toContain('flowchart TD');
        expect(JSON.parse(ctrl.ExportJson())).toHaveProperty('SchemaVersion', 2);

        ctrl.Destroy();
    });

    it('supports keyboard-only connection creation and ignores shortcuts inside editable inputs', () => {
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, { Document: createFixtureDocument() });
        const root = host.querySelector<HTMLElement>('.mj-diagram-root')!;
        const n1El = host.querySelector<HTMLElement>('[data-node-id="n1"]')!;
        const n3El = host.querySelector<HTMLElement>('[data-node-id="n3"]')!;

        // Start keyboard connect on n1 ('c') and finish on n3 ('Enter')
        n1El.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
        expect(host.querySelector('.mj-diagram-statusbar-hint')?.textContent).toContain('Connect mode');
        n3El.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(ctrl.Document.Edges.length).toBe(3);

        // Editable input inside root must not trigger Delete shortcut
        ctrl.Select({ NodeIDs: ['n1'] });
        const input = document.createElement('input');
        root.appendChild(input);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        expect(ctrl.Document.Nodes.length).toBe(3);

        // Delete on canvas root deletes selected node
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        expect(ctrl.Document.Nodes.length).toBe(2);

        ctrl.Destroy();
    });

    it('isolates SVG marker IDs across multiple concurrent controller instances and honors Controlled mode', () => {
        const hostA = document.createElement('div');
        const hostB = document.createElement('div');
        const ctrlA = new MJDiagramCanvasController(hostA, { Document: createFixtureDocument() });
        const ctrlB = new MJDiagramCanvasController(hostB, { Document: createFixtureDocument(), Controlled: true });

        const markerA = hostA.querySelector('marker')?.getAttribute('id');
        const markerB = hostB.querySelector('marker')?.getAttribute('id');
        expect(markerA).toBeTruthy();
        expect(markerB).toBeTruthy();
        expect(markerA).not.toBe(markerB);

        const afterDelete = vi.fn();
        ctrlB.On('AfterDelete', afterDelete);
        ctrlB.Select({ NodeIDs: ['n1'] });
        ctrlB.DeleteSelected();
        expect(afterDelete).toHaveBeenCalledTimes(1);
        // Controlled mode delegates actual document mutation to host
        expect(ctrlB.Document.Nodes.length).toBe(3);

        ctrlA.Destroy();
        ctrlB.Destroy();
    });

    it('never steals pointerdown or pointer capture when clicking floating toolbar buttons', () => {
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, { Document: createFixtureDocument() });
        const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;
        let captured = false;
        stage.setPointerCapture = () => {
            captured = true;
        };

        const routingBtn = host.querySelector<HTMLButtonElement>('button[aria-label^="Edge routing:"]')!;
        expect(routingBtn).toBeTruthy();
        routingBtn.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
        expect(captured).toBe(false);
        routingBtn.click();
        expect(host.querySelector('.mj-diagram-statusbar')?.textContent).toContain('Routing: curved');
        // Cycling routing to curved must reflect in ExportSvg() (M16)
        expect(ctrl.ExportSvg()).toContain(' C ');

        ctrl.Destroy();
    });

    it('pasted nodes after group deletion can be saved and reloaded cleanly (H5)', () => {
        const store = new DiagramDocumentStore(createFixtureDocument());
        store.Select({ NodeIDs: ['n1'] });
        store.CopySelection();
        store.RemoveElements({ GroupIDs: ['lane-1'] });
        store.PasteClipboard();

        expect(() => ImportDiagramFromJson(ExportDiagramToJson(store.Document))).not.toThrow();
    });

    it.each(['replace', 'readonly', 'cancel', 'undo', 'controlled'] as const)(
        'preserves document integrity during %s (H1-H4)',
        (mode) => {
            vi.stubGlobal('requestAnimationFrame', undefined);

            const host = document.createElement('div');
            const model = createFixtureDocument();
            const controller = new MJDiagramCanvasController(host, {
                Document: model,
                AutoFitOnMount: false,
                ShowGrid: false,
                Controlled: mode === 'controlled' || mode === 'replace',
            });

            try {
                if (mode === 'controlled') {
                    host.querySelector<HTMLButtonElement>('[data-stencil-kind="swimlane"]')!.click();
                    expect(controller.Document.Groups).toHaveLength(1);
                    controller.AutoLayout('vertical');
                    expect(controller.Document.Direction).toBe('horizontal');
                    return;
                }

                const fire = (element: EventTarget, type: string, clientX: number) =>
                    element.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }));

                fire(host.querySelector('.mj-diagram-node')!, 'pointerdown', 0);
                fire(window, 'pointermove', 80);

                if (mode === 'replace') controller.SetDocument({ ...model, ID: 'other' });
                if (mode === 'readonly') controller.UpdateOptions({ ReadOnly: true });
                if (mode === 'undo') controller.Undo();

                fire(window, 'pointermove', 100);
                fire(window, mode === 'cancel' ? 'pointercancel' : 'pointerup', 100);

                if (mode === 'undo' && controller.CanUndo) controller.Undo();

                expect(controller.Document.Nodes[0]!.Position.X).toBe(60);
            } finally {
                controller.Destroy();
                vi.unstubAllGlobals();
            }
        },
    );

    it('cancels active drag on Escape, respects selection veto, and preserves focus & custom input state (H3, M3, M15, M20, M21)', () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        const host = document.createElement('div');
        const customDoc = createFixtureDocument();
        customDoc.Nodes[0]!.Kind = 'custom';
        const ctrl = new MJDiagramCanvasController(host, {
            Document: customDoc,
            AutoFitOnMount: false,
            ShowGrid: false,
            RenderCustomNode: (_node, container) => {
                const input = document.createElement('input');
                input.className = 'custom-title-input';
                input.value = 'Draft value';
                container.appendChild(input);
            },
        });

        try {
            const firstNode = host.querySelector<HTMLElement>('[data-node-id="n1"]')!;
            expect(firstNode.getAttribute('aria-pressed')).toBe('false');
            expect(firstNode.hasAttribute('aria-selected')).toBe(false);

            const input = host.querySelector<HTMLInputElement>('.custom-title-input')!;
            input.value = 'Edited live';
            input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
            ctrl.Select({ NodeIDs: ['n2'] });
            expect(host.querySelector<HTMLInputElement>('.custom-title-input')).toBe(input);
            expect(input.value).toBe('Edited live');

            const zoomInBtn = host.querySelector<HTMLButtonElement>('[data-tool-id="zoom-in"]')!;
            zoomInBtn.click();
            expect(host.querySelector<HTMLButtonElement>('[data-tool-id="zoom-in"]')).toBe(zoomInBtn);

            const root = host.querySelector<HTMLElement>('.mj-diagram-root')!;
            const n2El = host.querySelector<HTMLElement>('[data-node-id="n2"]')!;
            const origX = ctrl.Document.Nodes[1]!.Position.X;
            n2El.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 120 }));
            root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(ctrl.Document.Nodes[1]!.Position.X).toBe(origX);

            const unsub = ctrl.On('BeforeSelectionChange', (args) => {
                args.Cancel = true;
            });
            ctrl.Select({ NodeIDs: ['n1'] });
            root.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
            expect(ctrl.Selection.NodeIDs).not.toContain('n3');
            unsub();

            const n1El = host.querySelector<HTMLElement>('[data-node-id="n1"]')!;
            n1El.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
            ctrl.Select({ NodeIDs: ['n1'] });
            ctrl.DeleteSelected();
            const n3El = host.querySelector<HTMLElement>('[data-node-id="n3"]')!;
            expect(() => n3El.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))).not.toThrow();
        } finally {
            ctrl.Destroy();
            vi.unstubAllGlobals();
        }

        const addSpy = vi.spyOn(window, 'addEventListener');
        const hostBad = document.createElement('div');
        const badDoc = createFixtureDocument();
        badDoc.Nodes[0]!.Kind = 'custom';
        expect(
            () =>
                new MJDiagramCanvasController(hostBad, {
                    Document: badDoc,
                    RenderCustomNode: () => {
                        throw new Error('boom');
                    },
                }),
        ).toThrow('boom');
        expect(addSpy).not.toHaveBeenCalledWith('pointermove', expect.any(Function));
        addSpy.mockRestore();
    });

    it('preserves multi-node spacing on grid snap, ignores text/plain drops, and maps letterboxed minimap clicks (M4, M22, L2, L3)', () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        const host = document.createElement('div');
        const doc = createFixtureDocument();
        doc.Nodes[0]!.Position = { X: 3, Y: 40 };
        doc.Nodes[1]!.Position = { X: 412, Y: 40 };
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false, ShowGrid: true, GridSize: 20 });
        try {
            ctrl.Select({ NodeIDs: ['n1', 'n2'] });
            const n1El = host.querySelector<HTMLElement>('[data-node-id="n1"]')!;
            n1El.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 20 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20 }));
            const gap = ctrl.Document.Nodes[1]!.Position.X - ctrl.Document.Nodes[0]!.Position.X;
            expect(gap).toBe(409);

            const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const dropEv = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
            Object.defineProperty(dropEv, 'dataTransfer', {
                value: {
                    types: ['text/plain'],
                    getData: (mime: string) => (mime === 'text/plain' ? 'Hello world prose' : ''),
                },
            });
            stage.dispatchEvent(dropEv);
            expect(ctrl.Document.Nodes).toHaveLength(3);
        } finally {
            ctrl.Destroy();
            vi.unstubAllGlobals();
        }

        const mapped = MinimapClientPointToCanvasCenter(
            86,
            50.5,
            { left: 0, top: 0, width: 172, height: 118, right: 172, bottom: 118, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
            { MinX: 0, MinY: 0, Width: 1720, Height: 170 },
        );
        expect(Math.abs(mapped.Y - 0)).toBeLessThan(0.5);

        const here = dirname(fileURLToPath(import.meta.url));
        const css = readFileSync(resolve(here, '..', '..', '..', 'styles', 'diagram-canvas.css'), 'utf8');
        expect(css).toContain('.mj-diagram-root [hidden]');
    });

    it('emits BeforeGroupMove/AfterGroupMove for empty Controlled group drags and moves nested descendants (H1, M4)', () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        const host = document.createElement('div');
        const doc = createFixtureDocument();
        doc.Groups.push({
            ID: 'sub-lane',
            Kind: 'group',
            Label: 'Nested',
            ParentGroupID: 'lane-1',
            Position: { X: 40, Y: 70 },
            Size: { Width: 240, Height: 120 },
        });
        doc.Nodes[0]!.GroupID = 'sub-lane';

        // Uncontrolled: dragging parent group moves nested child group and grandchild node
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false, ShowGrid: false });
        try {
            const handle = host.querySelector<HTMLElement>('[data-group-drag-handle="lane-1"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 50, clientY: 30 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 50, clientY: 30 }));

            expect(ctrl.Document.Groups.find((g) => g.ID === 'lane-1')!.Position).toEqual({ X: 70, Y: 50 });
            expect(ctrl.Document.Groups.find((g) => g.ID === 'sub-lane')!.Position).toEqual({ X: 90, Y: 100 });
            expect(ctrl.Document.Nodes[0]!.Position).toEqual({ X: 110, Y: 130 });
        } finally {
            ctrl.Destroy();
        }

        // Controlled empty group drag rolls back internal state AND emits BeforeGroupMove/AfterGroupMove
        const emptyHost = document.createElement('div');
        const emptyDoc: DiagramDocument = {
            ID: 'empty-grp-doc',
            Nodes: [],
            Edges: [],
            Groups: [{ ID: 'g-empty', Kind: 'swimlane', Label: 'Empty Lane', Position: { X: 20, Y: 20 }, Size: { Width: 300, Height: 200 } }],
        };
        const ctrlEmpty = new MJDiagramCanvasController(emptyHost, { Document: emptyDoc, Controlled: true, AutoFitOnMount: false, ShowGrid: false });
        try {
            const groupMovesSpy = vi.fn();
            ctrlEmpty.On('AfterGroupMove', (args) => groupMovesSpy(args.GroupMoves));
            const handle = emptyHost.querySelector<HTMLElement>('[data-group-drag-handle="g-empty"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 20 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 20 }));

            expect(ctrlEmpty.Document.Groups[0]!.Position).toEqual({ X: 20, Y: 20 });
            expect(groupMovesSpy).toHaveBeenCalledWith([{ GroupID: 'g-empty', From: { X: 20, Y: 20 }, To: { X: 60, Y: 40 } }]);
        } finally {
            ctrlEmpty.Destroy();
            vi.unstubAllGlobals();
        }
    });

    it('supports Controlled undo/redo transitions and multi-step history after switching to Controlled mode (H1)', () => {
        const host = document.createElement('div');
        const c = new MJDiagramCanvasController(host, {
            Document: createFixtureDocument(),
            Controlled: true,
            AutoFitOnMount: false,
        });
        try {
            c.On('BeforeDocumentMutation', (e) => {
                c.SetDocument(e.ProposedDocument, { PreserveHistory: true });
            });
            c.AutoLayout('vertical');
            expect(c.Document.Direction).toBe('vertical');
            expect(c.CanUndo).toBe(true);

            expect(c.Undo()).toBe(true);
            expect(c.Document.Direction).toBe('horizontal');
            expect(c.CanRedo).toBe(true);

            expect(c.Redo()).toBe(true);
            expect(c.Document.Direction).toBe('vertical');
        } finally {
            c.Destroy();
        }

        // Switching from uncontrolled with existing history -> Controlled: two sequential Undos propose distinct snapshots + Redo works
        const host2 = document.createElement('div');
        const c2 = new MJDiagramCanvasController(host2, {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
        });
        try {
            const paletteBtns = host2.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette-item');
            paletteBtns[0]!.click(); // 4 nodes
            paletteBtns[0]!.click(); // 5 nodes
            expect(c2.Document.Nodes).toHaveLength(5);

            c2.UpdateOptions({ Controlled: true });
            const proposedCounts: number[] = [];
            c2.On('BeforeDocumentMutation', (e) => {
                proposedCounts.push(e.ProposedDocument.Nodes.length);
                c2.SetDocument(e.ProposedDocument, { PreserveHistory: true });
            });

            expect(c2.Undo()).toBe(true);
            expect(c2.Undo()).toBe(true);
            expect(proposedCounts).toEqual([4, 3]);
            expect(c2.Document.Nodes).toHaveLength(3);
            expect(c2.CanRedo).toBe(true);

            expect(c2.Redo()).toBe(true);
            expect(c2.Document.Nodes).toHaveLength(4);
        } finally {
            c2.Destroy();
        }
    });

    it('aborts active drags before paste, aligns paste proposal/committed IDs, honors selection veto, and cascades controlled pastes (H2, M3)', () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        const host = document.createElement('div');
        const c = new MJDiagramCanvasController(host, {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        try {
            const n = host.querySelector<HTMLElement>('.mj-diagram-node')!;
            const key = (k: string) =>
                n.dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: k !== 'Escape', bubbles: true }));
            let publishedCount = c.Document.Nodes.length;
            let proposedNodeIds: string[] = [];
            c.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'paste') proposedNodeIds = e.ProposedDocument.Nodes.map((node) => node.ID);
            });
            c.On('DocumentChanged', (e) => {
                publishedCount = e.Document.Nodes.length;
            });

            c.Select({ NodeIDs: ['n1'] });
            key('c');
            n.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80 }));
            key('v');
            key('Escape');

            expect(c.Document.Nodes).toHaveLength(publishedCount);
            expect(c.Document.Nodes).toHaveLength(4);
            expect(c.Document.Nodes.map((node) => node.ID)).toEqual(proposedNodeIds);
            expect(c.Document.Nodes[0]!.Position.X).toBe(60);
            expect(c.CanUndo).toBe(true);

            // Selection veto prevents selection change while still committing and rendering the paste
            c.Select({ NodeIDs: ['n1'] });
            c.On('BeforeSelectionChange', (e) => {
                e.Cancel = true;
            });
            key('v');
            expect(c.Document.Nodes).toHaveLength(5);
            expect(c.Selection.NodeIDs).toEqual(['n1']);
        } finally {
            c.Destroy();
        }

        // Controlled repeated pastes advance cascade offsets cleanly
        const ctrlHost = document.createElement('div');
        const cc = new MJDiagramCanvasController(ctrlHost, {
            Document: createFixtureDocument(),
            Controlled: true,
            AutoFitOnMount: false,
        });
        try {
            const pastedX: number[] = [];
            cc.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'paste') {
                    const last = e.ProposedDocument.Nodes[e.ProposedDocument.Nodes.length - 1]!;
                    pastedX.push(last.Position.X);
                    cc.SetDocument(e.ProposedDocument, { PreserveHistory: true });
                }
            });
            cc.Select({ NodeIDs: ['n1'] });
            const nEl = ctrlHost.querySelector<HTMLElement>('.mj-diagram-node')!;
            nEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
            nEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
            nEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
            expect(pastedX).toEqual([96, 132]);
        } finally {
            cc.Destroy();
            vi.unstubAllGlobals();
        }
    });

    it('connects generated cardinal handles on bare nodes and keeps wires attached after direction switches (H3, M7)', () => {
        const doc = createFixtureDocument();
        doc.Edges = [];
        for (const n of doc.Nodes) n.Ports = [];
        const host = document.createElement('div');
        const c = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });
        const oldEfp = document.elementFromPoint;
        try {
            document.elementFromPoint = () => host.querySelector('[data-port-id="n2-left"]');
            host.querySelector('[data-port-id="n1-right"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            window.dispatchEvent(new MouseEvent('pointerup'));
            expect(c.Document.Edges).toHaveLength(1);
            expect(c.Document.Edges[0]!.SourcePortID).toBe('n1-right');
            expect(c.Document.Edges[0]!.TargetPortID).toBe('n2-left');
        } finally {
            document.elementFromPoint = oldEfp;
            c.Destroy();
        }

        // M7: Nodes with declared ports keep wire start aligned with normalized vertical handles after AutoLayout('vertical')
        const host2 = document.createElement('div');
        const doc2 = createFixtureDocument();
        doc2.Edges = [];
        const c2 = new MJDiagramCanvasController(host2, { Document: doc2, AutoFitOnMount: false });
        try {
            document.elementFromPoint = () => host2.querySelector('[data-port-id="n2-in"]');
            host2.querySelector('[data-port-id="n1-out"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            window.dispatchEvent(new MouseEvent('pointerup'));
            expect(c2.Document.Edges).toHaveLength(1);

            c2.AutoLayout('vertical');
            const n1 = c2.Document.Nodes.find((n) => n.ID === 'n1')!;
            const expectedBottomStartX = Math.round(n1.Position.X + n1.Size.Width / 2);
            const expectedBottomStartY = Math.round(n1.Position.Y + n1.Size.Height);
            const pathD = host2.querySelector<SVGPathElement>('.mj-diagram-edge-path')!.getAttribute('d') ?? '';
            const m = /^M\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/.exec(pathD);
            expect(m).not.toBeNull();
            expect(Math.abs(Number(m![1]) - expectedBottomStartX)).toBeLessThan(2);
            expect(Math.abs(Number(m![2]) - expectedBottomStartY)).toBeLessThan(2);
        } finally {
            document.elementFromPoint = oldEfp;
            c2.Destroy();
        }
    });

    it('preserves synchronous SetDocument inside BeforeNodeMove and rolls back active drag transactions on Destroy (M1)', () => {
        vi.stubGlobal('requestAnimationFrame', undefined);
        const host = document.createElement('div');
        const c = new MJDiagramCanvasController(host, {
            Document: createFixtureDocument(),
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        try {
            c.On('BeforeNodeMove', (e) => {
                const next = JSON.parse(c.ExportJson(false)) as DiagramDocument;
                for (const m of e.Moves) {
                    const node = next.Nodes.find((n) => n.ID === m.NodeID);
                    if (node) node.Position = { ...m.To };
                }
                c.SetDocument(next, { PreserveHistory: true });
            });
            const n1 = host.querySelector<HTMLElement>('[data-node-id="n1"]')!;
            n1.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 90, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 90, clientY: 0 }));
            expect(c.Document.Nodes[0]!.Position.X).toBe(150);
            expect(c.CanUndo).toBe(true);
        } finally {
            c.Destroy();
        }

        // Destroy() mid-drag rolls back tentative coordinates in controller.Document
        const host2 = document.createElement('div');
        const c2 = new MJDiagramCanvasController(host2, {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        const n1b = host2.querySelector<HTMLElement>('[data-node-id="n1"]')!;
        n1b.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
        window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 0 }));
        expect(c2.Document.Nodes[0]!.Position.X).toBe(160);
        c2.Destroy();
        expect(c2.Document.Nodes[0]!.Position.X).toBe(60);
        vi.unstubAllGlobals();
    });

    it('preserves explicit LayoutDirection overrides across AutoLayout, Undo, and SetDocument (M11)', () => {
        const host = document.createElement('div');
        const c = new MJDiagramCanvasController(host, {
            Document: createFixtureDocument(), // Direction: 'horizontal'
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
        });
        try {
            expect(c.ExportMermaid()).toContain('flowchart TD');
            c.AutoLayout();
            expect(c.ExportMermaid()).toContain('flowchart TD');
            c.Undo();
            expect(c.ExportMermaid()).toContain('flowchart TD');
            c.SetDocument(createFixtureDocument());
            expect(c.ExportMermaid()).toContain('flowchart TD');
        } finally {
            c.Destroy();
        }
    });

    it('preserves keyboard focus across edge Space selection -> Delete, respects native button Enter, and re-renders swapped RenderCustomNode (M13, M14, M15)', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const doc = createFixtureDocument();
        doc.Nodes[0]!.Kind = 'custom';
        const c = new MJDiagramCanvasController(host, {
            Document: doc,
            AutoFitOnMount: false,
            RenderCustomNode: (_node, container) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'custom-inner-btn';
                btn.textContent = 'Renderer One';
                container.appendChild(btn);
            },
        });
        try {
            // M13: Focus edge -> Space selects without losing focus -> Delete removes the edge
            const edgeGroup = host.querySelector<SVGGElement>('.mj-diagram-edge-group[data-edge-id="e1"]')!;
            edgeGroup.focus();
            expect(document.activeElement).toBe(edgeGroup);
            edgeGroup.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
            expect(c.Selection.EdgeIDs).toEqual(['e1']);
            expect(document.activeElement).toBe(edgeGroup);
            edgeGroup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
            expect(c.Document.Edges.some((e) => e.ID === 'e1')).toBe(false);

            // M14: Enter on native button inside custom node is NOT prevented and does not activate the diagram node
            const activated = vi.fn();
            c.On('ElementActivated', activated);
            const innerBtn = host.querySelector<HTMLButtonElement>('.custom-inner-btn')!;
            const enterEv = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
            innerBtn.dispatchEvent(enterEv);
            expect(enterEv.defaultPrevented).toBe(false);
            expect(activated).not.toHaveBeenCalled();

            // M15: Swapping RenderCustomNode via UpdateOptions immediately updates rendered custom node DOM
            expect(host.querySelector('.custom-inner-btn')?.textContent).toBe('Renderer One');
            c.UpdateOptions({
                RenderCustomNode: (_node, container) => {
                    const span = document.createElement('span');
                    span.className = 'custom-inner-two';
                    span.textContent = 'Renderer Two';
                    container.appendChild(span);
                },
            });
            expect(host.querySelector('.custom-inner-two')?.textContent).toBe('Renderer Two');
            expect(host.querySelector('.custom-inner-btn')).toBeNull();
        } finally {
            c.Destroy();
            host.remove();
        }
    });

    it('isolates reentrant mutations and SetDocument inside Before* hooks, rolls back throwing move listeners, and supports key-order-independent async controlled Undo (R3-H3, R3-H4, R3-M1, R3-M2)', () => {
        // R3-H3: Vetoed keyboard nudge running DeleteSelected() keeps 2 nodes and never resurrects deleted node
        const h1 = document.createElement('div');
        const c1 = new MJDiagramCanvasController(h1, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            c1.Select({ NodeIDs: ['n1'] });
            c1.On('BeforeNodeMove', (e) => {
                e.Cancel = true;
                c1.DeleteSelected();
            });
            h1.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            expect(c1.Document.Nodes).toHaveLength(2);
        } finally {
            c1.Destroy();
        }

        // R3-H4: Synchronous SetDocument inside BeforeDelete & paste BeforeDocumentMutation never mutates replacement diagram B
        const c2 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
        });
        try {
            c2.Select({ NodeIDs: ['n1'] });
            c2.On('BeforeDelete', () => c2.SetDocument({ ...createFixtureDocument(), ID: 'B' }));
            c2.DeleteSelected();
            expect(c2.Document.ID).toBe('B');
            expect(c2.Document.Nodes).toHaveLength(3);
        } finally {
            c2.Destroy();
        }

        const c3 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
        });
        try {
            c3.Select({ NodeIDs: ['n1'] });
            const nEl = c3['nodesLayerEl' as never] as HTMLElement;
            c3.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'paste') c3.SetDocument({ ...createFixtureDocument(), ID: 'REPLACEMENT' });
            });
            nEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
            nEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
            expect(c3.Document.ID).toBe('REPLACEMENT');
            expect(c3.Document.Nodes).toHaveLength(3);
        } finally {
            c3.Destroy();
        }

        // R3-M1: Async controlled Undo acknowledgement with differently ordered object keys preserves redo stack
        const c4 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            Controlled: true,
            AutoFitOnMount: false,
        });
        try {
            let queuedUndoDoc: DiagramDocument | null = null;
            c4.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'auto-layout') {
                    c4.SetDocument(e.ProposedDocument, { PreserveHistory: true });
                } else if (e.Reason === 'undo') {
                    const p = e.ProposedDocument;
                    // Reorder top-level keys deliberately while preserving every property
                    queuedUndoDoc = Object.fromEntries(Object.entries(p).reverse()) as DiagramDocument;
                }
            });
            c4.AutoLayout('vertical');
            expect(c4.Undo()).toBe(true);
            expect(queuedUndoDoc).not.toBeNull();
            c4.SetDocument(queuedUndoDoc!, { PreserveHistory: true });
            expect(c4.Document.Direction).toBe('horizontal');
            expect(c4.CanRedo).toBe(true);
        } finally {
            c4.Destroy();
        }

        // R3-M2: Throwing BeforeNodeMove listener rolls back transaction so subsequent palette additions persist
        const h5 = document.createElement('div');
        const c5 = new MJDiagramCanvasController(h5, { Document: createFixtureDocument(), AutoFitOnMount: false });
        let caughtError: unknown = null;
        const onWindowError = (ev: ErrorEvent) => {
            ev.preventDefault();
            caughtError = ev.error;
        };
        window.addEventListener('error', onWindowError);
        try {
            c5.Select({ NodeIDs: ['n1'] });
            c5.On('BeforeNodeMove', () => {
                throw new Error('listener boom');
            });
            h5.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            expect(caughtError).toBeInstanceOf(Error);
            expect(c5.Document.Nodes[0]!.Position.X).toBe(60);
            h5.querySelector<HTMLButtonElement>('.mj-diagram-palette-item')!.click();
            expect(c5.Document.Nodes).toHaveLength(4);
            h5.querySelector<HTMLElement>('[data-node-id="n1"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
            expect(c5.Document.Nodes).toHaveLength(4);
        } finally {
            window.removeEventListener('error', onWindowError);
            c5.Destroy();
        }
    });

    it('keeps duplicate-kind custom stencils distinct, re-renders on StatusMessage/Badges change, ignores button pointerdown, and keeps explicit AutoLayout direction consistent (R3-M12..M14, R3-L2)', () => {
        const host = document.createElement('div');
        const doc = createFixtureDocument();
        doc.Nodes[0]!.Kind = 'custom';
        doc.Nodes[0]!.StatusMessage = 'Idle';
        const c = new MJDiagramCanvasController(host, {
            Document: doc,
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
            Stencils: [
                { Kind: 'custom', Label: 'Alpha', DefaultLabel: 'Alpha Node', DefaultSize: { Width: 160, Height: 70 } },
                { Kind: 'custom', Label: 'Beta', DefaultLabel: 'Beta Node', DefaultSize: { Width: 160, Height: 70 } },
            ],
            RenderCustomNode: (node, container) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'inner-action';
                btn.textContent = node.StatusMessage ?? 'None';
                container.appendChild(btn);
            },
        });
        try {
            // R3-M12: Two custom stencils survive re-render and dropping the second creates Beta Node
            c.Render();
            const items = host.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette-item');
            expect(items).toHaveLength(2);
            const secondKey = items[1]!.dataset['stencilKey']!;
            const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const dropEv = new MouseEvent('drop', { bubbles: true, cancelable: true }) as DragEvent;
            Object.defineProperty(dropEv, 'dataTransfer', {
                value: { types: ['application/x-mj-diagram-stencil'], getData: () => secondKey },
            });
            stage.dispatchEvent(dropEv);
            expect(c.Document.Nodes[c.Document.Nodes.length - 1]!.Label).toBe('Beta Node');

            // R3-M13: Updating StatusMessage re-renders custom node body
            const updatedDoc = JSON.parse(c.ExportJson(false)) as DiagramDocument;
            updatedDoc.Nodes[0]!.StatusMessage = 'Running';
            c.SetDocument(updatedDoc, { PreserveHistory: true });
            expect(host.querySelector('.inner-action')?.textContent).toBe('Running');

            // R3-M14: Pointerdown on native button inside custom node does not start a drag or complete keyboard connect
            const n2El = host.querySelector<HTMLElement>('[data-node-id="n2"]')!;
            n2El.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
            const edgesBefore = c.Document.Edges.length;
            host.querySelector<HTMLButtonElement>('.inner-action')!.dispatchEvent(
                new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }),
            );
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 80, clientY: 0 }));
            expect(c.Document.Edges).toHaveLength(edgesBefore);
            expect(c.Document.Nodes[0]!.Position.X).toBe(60);

            // R3-L2: Explicit AutoLayout('horizontal') stays LR across unrelated UpdateOptions and Undo/Redo
            c.AutoLayout('horizontal');
            expect(c.ExportMermaid()).toContain('flowchart LR');
            c.UpdateOptions({ ShowGrid: false });
            expect(c.ExportMermaid()).toContain('flowchart LR');
            c.Undo();
            c.Redo();
            expect(c.ExportMermaid()).toContain('flowchart LR');
        } finally {
            c.Destroy();
        }
    });

    it('blocks cross-document drags on BeforeSelectionChange, re-renders empty-undo rollback, freezes align targets, normalizes JSON-roundtripped Undo & __proto__ metadata, honors ReadOnly in hooks, and avoids stencil key collisions (R4-H1, M1..M8, L1..L2)', () => {
        // R4-H1: Synchronous SetDocument(B) inside BeforeSelectionChange aborts node drag on A
        const h1 = document.createElement('div');
        const c1 = new MJDiagramCanvasController(h1, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            const b = { ...createFixtureDocument(), ID: 'B' };
            c1.On('BeforeSelectionChange', () => c1.SetDocument(b));
            h1.querySelector<HTMLElement>('[data-node-id="n1"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            window.dispatchEvent(new MouseEvent('pointerup', { clientX: 60 }));
            expect(c1.Document.ID).toBe('B');
            expect(c1.Document.Nodes[0]!.Position.X).toBe(60);
        } finally {
            c1.Destroy();
        }

        // R4-M1: Vetoed nudge invoking empty Undo restores BOTH model and rendered DOM left coordinate
        const h2 = document.createElement('div');
        const c2 = new MJDiagramCanvasController(h2, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            c2.Select({ NodeIDs: ['n1'] });
            c2.On('BeforeNodeMove', (e) => {
                e.Cancel = true;
                c2.Undo();
            });
            h2.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            expect(c2.Document.Nodes[0]!.Position.X).toBe(60);
            expect(h2.querySelector<HTMLElement>('[data-node-id="n1"]')!.style.left).toBe('60px');
        } finally {
            c2.Destroy();
        }

        // R4-M2: Changing selection inside BeforeNodeMove during AlignSelected commits only proposed moves
        const c3 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
        });
        try {
            const origN3X = c3.Document.Nodes.find((n) => n.ID === 'n3')!.Position.X;
            c3.Select({ NodeIDs: ['n1', 'n2'] });
            c3.On('BeforeNodeMove', () => c3.Select({ NodeIDs: ['n2', 'n3'] }));
            c3.AlignSelected('left');
            expect(c3.Document.Nodes.find((n) => n.ID === 'n2')!.Position.X).toBe(60);
            expect(c3.Document.Nodes.find((n) => n.ID === 'n3')!.Position.X).toBe(origN3X);
        } finally {
            c3.Destroy();
        }

        // R4-M3 & R4-M4 & R4-L1: Async controlled Undo via ExportDiagramToJson/ImportDiagramFromJson, __proto__ metadata diff, and Controlled explicit AutoLayout('horizontal')
        const baseNoDefaults: DiagramDocument = {
            ID: 'roundtrip-ctrl',
            Nodes: createFixtureDocument().Nodes,
            Edges: createFixtureDocument().Edges,
            Groups: createFixtureDocument().Groups,
        };
        const c4 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: baseNoDefaults,
            Controlled: true,
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
        });
        try {
            let pendingAsyncUndo: DiagramDocument | null = null;
            c4.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'auto-layout') {
                    c4.SetDocument(e.ProposedDocument, { PreserveHistory: true });
                } else if (e.Reason === 'undo') {
                    pendingAsyncUndo = ImportDiagramFromJson(ExportDiagramToJson(e.ProposedDocument));
                }
            });
            c4.AutoLayout('horizontal');
            expect(c4.ExportMermaid()).toContain('flowchart LR');
            expect(c4.Undo()).toBe(true);
            c4.SetDocument(pendingAsyncUndo!, { PreserveHistory: true });
            expect(c4.CanRedo).toBe(true);

            // R4-M4: __proto__ metadata changes are detected and recorded in controlled history
            const protoDoc1: DiagramDocument = {
                ...baseNoDefaults,
                Metadata: JSON.parse('{"__proto__":{"rev":1}}') as Record<string, unknown>,
            };
            const protoDoc2: DiagramDocument = {
                ...baseNoDefaults,
                Metadata: JSON.parse('{"__proto__":{"rev":2}}') as Record<string, unknown>,
            };
            // Schema 2 rejects prototype keys before changing the current document or history.
            expect(() => c4.SetDocument(protoDoc1, { PreserveHistory: false })).toThrow(/unsafe/);
            expect(() => c4.SetDocument(protoDoc2, { PreserveHistory: true })).toThrow(/unsafe/);
            expect(c4.CanRedo).toBe(true);
            // Continue exercising changes to own properties shadowing Object.prototype.
            protoDoc1.Metadata = { toString: { rev: 1 } };
            protoDoc2.Metadata = { toString: { rev: 2 } };
            c4.SetDocument(protoDoc1, { PreserveHistory: false });
            expect(c4.CanUndo).toBe(false);
            c4.SetDocument(protoDoc2, { PreserveHistory: true });
            expect(c4.CanUndo).toBe(true);
        } finally {
            c4.Destroy();
        }

        // R4-M5 & R4-M6: Reentrant replacement suppresses stale AfterNodeMove & DocumentChanged; ReadOnly inside BeforeDelete blocks deletion
        const h5 = document.createElement('div');
        const c5 = new MJDiagramCanvasController(h5, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            const afterMoves = vi.fn();
            const docChanges: string[] = [];
            c5.On('AfterNodeMove', afterMoves);
            c5.On('DocumentChanged', (e) => docChanges.push(`${e.Reason}:${e.Document.ID}`));
            c5.Select({ NodeIDs: ['n1'] });
            const unsub = c5.On('BeforeNodeMove', () => c5.SetDocument({ ...createFixtureDocument(), ID: 'B' }));
            h5.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            unsub();
            expect(afterMoves).not.toHaveBeenCalled();

            c5.Select({ NodeIDs: ['n1'] });
            c5.On('BeforeDelete', () => c5.UpdateOptions({ ReadOnly: true }));
            expect(c5.DeleteSelected()).toBe(false);
            expect(c5.Document.Nodes).toHaveLength(3);
            expect(docChanges).toEqual([]);
        } finally {
            c5.Destroy();
        }

        // R4-M8 & R4-L2: Custom button with data-node-id never drags/activates; explicit ID 'custom::1' never collides with generated stencil key
        const h6 = document.createElement('div');
        const d6 = createFixtureDocument();
        d6.Nodes[0]!.Kind = 'custom';
        const c6 = new MJDiagramCanvasController(h6, {
            Document: d6,
            AutoFitOnMount: false,
            Stencils: [
                { ID: 'custom::1', Kind: 'custom', Label: 'Explicit', DefaultLabel: 'Explicit', DefaultSize: { Width: 140, Height: 60 } },
                { Kind: 'custom', Label: 'Second', DefaultLabel: 'Second', DefaultSize: { Width: 140, Height: 60 } },
            ],
            RenderCustomNode: (node, container) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'inner-id-btn';
                btn.dataset['nodeId'] = node.ID;
                container.appendChild(btn);
            },
        });
        try {
            c6.Render();
            expect(h6.querySelectorAll('.mj-diagram-palette-item')).toHaveLength(2);
            const activated = vi.fn();
            c6.On('ElementActivated', activated);
            const innerBtn = h6.querySelector<HTMLButtonElement>('.inner-id-btn')!;
            innerBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 60 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 60 }));
            innerBtn.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            expect(c6.Document.Nodes[0]!.Position.X).toBe(60);
            expect(activated).not.toHaveBeenCalled();
        } finally {
            c6.Destroy();
        }
    });

    it('protects canceled controlled undo/layout echoes, no-op clears, After* replacement, marquee/Enter isolation, cross-doc DOM/selection reset, throwing selection hooks, delimiter-safe signatures, and Shift-deselect group drags (R5-M1..M6, L1..L2)', () => {
        // R5-M1 & R5-M2: Canceled controlled Undo echoing unchanged doc does NOT consume snapshot; no-op DeleteSelected does NOT clear pending async Undo
        const c1 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            Controlled: true,
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
        });
        try {
            let cancelNext = false;
            let asyncUndoDoc: DiagramDocument | null = null;
            c1.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'auto-layout') {
                    if (cancelNext) {
                        e.Cancel = true;
                        c1.SetDocument(c1.Document, { PreserveHistory: true });
                    } else {
                        c1.SetDocument(e.ProposedDocument, { PreserveHistory: true });
                    }
                } else if (e.Reason === 'undo') {
                    if (cancelNext) {
                        e.Cancel = true;
                        c1.SetDocument(c1.Document, { PreserveHistory: true });
                    } else {
                        asyncUndoDoc = e.ProposedDocument;
                    }
                }
            });
            c1.AutoLayout('vertical');
            expect(c1.CanUndo).toBe(true);
            cancelNext = true;
            expect(c1.Undo()).toBe(false);
            expect(c1.CanUndo).toBe(true);
            expect(c1.CanRedo).toBe(false);
            c1.AutoLayout('horizontal');
            expect(c1.ExportMermaid()).toContain('flowchart TD');

            // R5-M2: No-op DeleteSelected while async controlled Undo is pending preserves pending Undo -> Redo
            cancelNext = false;
            expect(c1.Undo()).toBe(true);
            expect(c1.DeleteSelected()).toBe(false);
            c1.SetDocument(asyncUndoDoc!, { PreserveHistory: true });
            expect(c1.CanRedo).toBe(true);
        } finally {
            c1.Destroy();
        }

        // R5-M3: SetDocument(B) inside AfterNodeMove suppresses stale DocumentChanged for B
        const h2 = document.createElement('div');
        const c2 = new MJDiagramCanvasController(h2, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            const seenChanges: Array<[string, string]> = [];
            c2.On('AfterNodeMove', () => c2.SetDocument({ ID: 'B', Nodes: [], Edges: [], Groups: [] }));
            c2.On('DocumentChanged', (e) => seenChanges.push([e.Reason, e.Document.ID]));
            c2.Select({ NodeIDs: ['n1'] });
            h2.firstElementChild!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            expect(seenChanges).toEqual([['move-nodes', 'dom-test-diagram']]);
        } finally {
            c2.Destroy();
        }

        // R5-M4: Marquee stops if BeforeSelectionChange switches documents; Enter stops activating A's ID against B
        const h3 = document.createElement('div');
        const c3 = new MJDiagramCanvasController(h3, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            const activated: string[] = [];
            c3.On('ElementActivated', (e) => activated.push(e.ElementID));
            c3.On('BeforeSelectionChange', () => c3.SetDocument({ ...createFixtureDocument(), ID: 'B' }));
            const stage = h3.querySelector<HTMLElement>('.mj-diagram-stage')!;
            stage.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 400 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 400, clientY: 400 }));
            expect(c3.Selection.NodeIDs).toEqual([]);

            const n1 = h3.querySelector<HTMLElement>('[data-node-id="n1"]')!;
            n1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            expect(activated).toEqual([]);
        } finally {
            c3.Destroy();
        }

        // R5-M5 & R5-L1: Switching documents clears selection and custom input DOM; pipe-delimited Label/Subtitle change re-renders
        const h4 = document.createElement('div');
        const d4a = createFixtureDocument();
        d4a.Nodes[0]!.Kind = 'custom';
        d4a.Nodes[1]!.Label = 'A|B';
        d4a.Nodes[1]!.Subtitle = 'C';
        const c4 = new MJDiagramCanvasController(h4, {
            Document: d4a,
            AutoFitOnMount: false,
            RenderCustomNode: (_n, container) => {
                const input = document.createElement('input');
                input.className = 'draft-input';
                container.appendChild(input);
            },
        });
        try {
            c4.Select({ NodeIDs: ['n1'] });
            const draftInput = h4.querySelector<HTMLInputElement>('.draft-input')!;
            draftInput.value = 'unsaved A draft';
            // Same-doc pipe-swap must re-render subtitle cleanly (R5-L1)
            const d4aSwap = JSON.parse(c4.ExportJson(false)) as DiagramDocument;
            d4aSwap.Nodes[1]!.Label = 'A';
            d4aSwap.Nodes[1]!.Subtitle = 'B|C';
            c4.SetDocument(d4aSwap, { PreserveHistory: true });
            const n2El = h4.querySelector<HTMLElement>('[data-node-id="n2"]')!;
            expect(n2El.querySelector('.mj-diagram-node-title')?.textContent).toBe('A');
            expect(n2El.querySelector('.mj-diagram-node-subtitle')?.textContent).toBe('B|C');

            // Switching to document B clears selection and discards A's stateful DOM input (R5-M5)
            const d4b = { ...createFixtureDocument(), ID: 'DOC-B' };
            d4b.Nodes[0]!.Kind = 'custom';
            c4.SetDocument(d4b);
            expect(c4.Selection.NodeIDs).toEqual([]);
            expect(h4.querySelector<HTMLInputElement>('.draft-input')!.value).toBe('');
        } finally {
            c4.Destroy();
        }

        // R5-M6: Throwing BeforeSelectionChange during stencil add still renders the committed node and emits DocumentChanged
        const h5 = document.createElement('div');
        const c5 = new MJDiagramCanvasController(h5, { Document: createFixtureDocument(), AutoFitOnMount: false });
        let selErr: unknown = null;
        const onWinErr = (ev: ErrorEvent) => {
            ev.preventDefault();
            selErr = ev.error;
        };
        window.addEventListener('error', onWinErr);
        try {
            const changedCounts: number[] = [];
            c5.On('DocumentChanged', (e) => changedCounts.push(e.Document.Nodes.length));
            c5.On('BeforeSelectionChange', () => {
                throw new Error('selection listener boom');
            });
            h5.querySelector<HTMLButtonElement>('.mj-diagram-palette-item')!.click();
            expect(selErr).toBeInstanceOf(Error);
            expect(c5.Document.Nodes).toHaveLength(4);
            expect(h5.querySelectorAll('.mj-diagram-node')).toHaveLength(4);
            expect(changedCounts).toEqual([4]);
        } finally {
            window.removeEventListener('error', onWinErr);
            c5.Destroy();
        }

        // R5-L2: Shift-click deselecting a selected group does NOT start a group drag
        const h6 = document.createElement('div');
        const c6 = new MJDiagramCanvasController(h6, { Document: createFixtureDocument(), AutoFitOnMount: false, ShowGrid: false });
        try {
            c6.Select({ GroupIDs: ['lane-1'] });
            const handle = h6.querySelector<HTMLElement>('[data-group-drag-handle="lane-1"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, shiftKey: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 80, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 80, clientY: 0 }));
            expect(c6.Selection.GroupIDs).toEqual([]);
            expect(c6.Document.Groups[0]!.Position.X).toBe(20);
        } finally {
            c6.Destroy();
        }
    });

    it('guards against unrelated layout arrivals, sync-echo-then-cancel, marquee veto, controlled AfterGroupMove replacement, and cross-document history DOM/selection carry-over (R6-M1, M3, M5, L1)', () => {
        // R6-M1a: Pending or throwing controlled AutoLayout('horizontal') must NOT let unrelated document B overwrite vertical override
        const c1 = new MJDiagramCanvasController(document.createElement('div'), {
            Document: createFixtureDocument(),
            Controlled: true,
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
        });
        try {
            c1.AutoLayout('horizontal'); // pending, no sync SetDocument
            c1.SetDocument({ ...createFixtureDocument(), ID: 'UNRELATED-B', Direction: 'horizontal' });
            expect(c1.ExportMermaid()).toContain('flowchart TD');

            // R6-M1b: Synchronous SetDocument(proposed) followed by e.Cancel = true restores vertical override
            c1.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'auto-layout') {
                    c1.SetDocument(e.ProposedDocument, { PreserveHistory: true });
                    e.Cancel = true;
                }
            });
            c1.AutoLayout('horizontal');
            expect(c1.ExportMermaid()).toContain('flowchart TD');
        } finally {
            c1.Destroy();
        }

        // R6-L1 marquee guard: one-shot switch on pointerdown clears listener so reverting startMarquee guard WOULD select B's nodes on pointerup
        const h2 = document.createElement('div');
        const c2 = new MJDiagramCanvasController(h2, { Document: createFixtureDocument(), AutoFitOnMount: false });
        try {
            let switched = false;
            c2.On('BeforeSelectionChange', () => {
                if (!switched) {
                    switched = true;
                    c2.SetDocument({ ...createFixtureDocument(), ID: 'B-MARQUEE' });
                }
            });
            const stage = h2.querySelector<HTMLElement>('.mj-diagram-stage')!;
            stage.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 400 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 400, clientY: 400 }));
            expect(c2.Document.ID).toBe('B-MARQUEE');
            expect(c2.Selection.NodeIDs).toEqual([]);
        } finally {
            c2.Destroy();
        }

        // R6-M3: Controlled & uncontrolled group drag where AfterGroupMove switches to B suppresses AfterNodeMove & stale DocumentChanged
        vi.stubGlobal('requestAnimationFrame', undefined);
        const h3 = document.createElement('div');
        const c3 = new MJDiagramCanvasController(h3, {
            Document: createFixtureDocument(),
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        try {
            const afterNodes = vi.fn();
            c3.On('BeforeGroupMove', (e) => {
                const next = JSON.parse(c3.ExportJson(false)) as DiagramDocument;
                for (const gm of e.GroupMoves) {
                    const g = next.Groups.find((x) => x.ID === gm.GroupID);
                    if (g) g.Position = { ...gm.To };
                }
                for (const mm of e.MemberMoves) {
                    const n = next.Nodes.find((x) => x.ID === mm.NodeID);
                    if (n) n.Position = { ...mm.To };
                }
                c3.SetDocument(next, { PreserveHistory: true });
            });
            c3.On('AfterGroupMove', () => c3.SetDocument({ ID: 'B-GRP', Nodes: [], Edges: [], Groups: [] }));
            c3.On('AfterNodeMove', afterNodes);
            const handle = h3.querySelector<HTMLElement>('[data-group-drag-handle="lane-1"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 0 }));
            expect(c3.Document.ID).toBe('B-GRP');
            expect(afterNodes).not.toHaveBeenCalled();
        } finally {
            c3.Destroy();
        }

        const h3u = document.createElement('div');
        const c3u = new MJDiagramCanvasController(h3u, {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        try {
            const changes: Array<[string, string]> = [];
            c3u.On('DocumentChanged', (e) => changes.push([e.Reason, e.Document.ID]));
            c3u.On('AfterGroupMove', () => c3u.SetDocument({ ID: 'B-GRP-U', Nodes: [], Edges: [], Groups: [] }));
            const handle = h3u.querySelector<HTMLElement>('[data-group-drag-handle="lane-1"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 0 }));
            expect(changes).toEqual([['move-group', 'dom-test-diagram']]);
        } finally {
            c3u.Destroy();
            vi.unstubAllGlobals();
        }

        // R6-M5: Cross-document Undo/Redo clears selection and resets stateful custom node DOM inputs
        const h4 = document.createElement('div');
        const dA = createFixtureDocument();
        dA.ID = 'HIST-A';
        dA.Nodes[0]!.Kind = 'custom';
        const dB = createFixtureDocument();
        dB.ID = 'HIST-B';
        dB.Nodes[0]!.Kind = 'custom';
        const c4 = new MJDiagramCanvasController(h4, {
            Document: dA,
            AutoFitOnMount: false,
            RenderCustomNode: (_n, container) => {
                const input = document.createElement('input');
                input.className = 'hist-draft';
                container.appendChild(input);
            },
        });
        try {
            c4.SetDocument(dB, { PreserveHistory: true, HistoryAction: 'record' });
            c4.Select({ NodeIDs: ['n1'] });
            h4.querySelector<HTMLInputElement>('.hist-draft')!.value = 'draft on B';

            expect(c4.Undo()).toBe(true);
            expect(c4.Document.ID).toBe('HIST-A');
            expect(c4.Selection.NodeIDs).toEqual([]);
            expect(h4.querySelector<HTMLInputElement>('.hist-draft')!.value).toBe('');

            c4.Select({ NodeIDs: ['n1'] });
            h4.querySelector<HTMLInputElement>('.hist-draft')!.value = 'draft on A';
            expect(c4.Redo()).toBe(true);
            expect(c4.Document.ID).toBe('HIST-B');
            expect(c4.Selection.NodeIDs).toEqual([]);
            expect(h4.querySelector<HTMLInputElement>('.hist-draft')!.value).toBe('');
        } finally {
            c4.Destroy();
        }
    });

    it('handles Date metadata parity, same-ID layout mismatch, throwing history cleanup, uncontrolled AfterNodeMove suppression, and controlled cross-doc selection reset (R7-M1, L1)', () => {
        // R7-M1: Date metadata changes are tracked in controlled history and match JSON-round-tripped Undo
        const d1: DiagramDocument = {
            ...createFixtureDocument(),
            Metadata: { updatedAt: new Date('2026-01-01T00:00:00.000Z') },
        };
        const d2: DiagramDocument = {
            ...createFixtureDocument(),
            Metadata: { updatedAt: new Date('2026-06-15T12:30:00.000Z') },
        };
        const cDate = new MJDiagramCanvasController(document.createElement('div'), {
            Document: d1,
            Controlled: true,
            LayoutDirection: 'vertical',
            AutoFitOnMount: false,
        });
        try {
            cDate.SetDocument(d2, { PreserveHistory: true });
            expect(cDate.CanUndo).toBe(true);

            let queuedUndo: DiagramDocument | null = null;
            const unsubUndo = cDate.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'undo') {
                    queuedUndo = ImportDiagramFromJson(ExportDiagramToJson(e.ProposedDocument));
                }
            });
            expect(cDate.Undo()).toBe(true);
            unsubUndo();
            // Wrong date must NOT match pending undo
            const wrongDate: DiagramDocument = {
                ...createFixtureDocument(),
                Metadata: { updatedAt: new Date('2027-02-02T00:00:00.000Z') },
            };
            cDate.SetDocument(wrongDate, { PreserveHistory: true });
            expect(cDate.CanRedo).toBe(false);

            // Reset to d1 -> d2 and acknowledge with exact JSON-round-tripped d1
            cDate.SetDocument(d1, { PreserveHistory: false });
            cDate.SetDocument(d2, { PreserveHistory: true });
            const unsubUndo2 = cDate.On('BeforeDocumentMutation', (e) => {
                if (e.Reason === 'undo') {
                    queuedUndo = ImportDiagramFromJson(ExportDiagramToJson(e.ProposedDocument));
                }
            });
            expect(cDate.Undo()).toBe(true);
            unsubUndo2();
            cDate.SetDocument(queuedUndo!, { PreserveHistory: true });
            expect(cDate.CanRedo).toBe(true);

            // Custom toJSON() class metadata retains Redo when host acknowledges Undo with original document
            class CustomTimestamp {
                public constructor(public readonly Iso: string) {}
                public toJSON(): string {
                    return this.Iso;
                }
            }
            const tsOrig: DiagramDocument = {
                ...createFixtureDocument(),
                Title: 'Original',
                Metadata: { ts: new CustomTimestamp('2026-03-10T00:00:00.000Z') },
            };
            const tsEdited: DiagramDocument = {
                ...tsOrig,
                Title: 'Edited',
            };
            cDate.SetDocument(tsOrig, { PreserveHistory: false });
            cDate.SetDocument(tsEdited, { PreserveHistory: true });
            expect(cDate.Undo()).toBe(true);
            cDate.SetDocument(tsOrig, { PreserveHistory: true });
            expect(cDate.CanRedo).toBe(true);

            // Proxy-backed Nodes array + custom toJSON() metadata keeps identical clone path and preserves Redo
            const tsProxiedOrig: DiagramDocument = {
                ...tsOrig,
                Nodes: new Proxy(tsOrig.Nodes, {}),
            };
            const tsProxiedEdited: DiagramDocument = {
                ...tsProxiedOrig,
                Title: 'Edited Proxied',
            };
            cDate.SetDocument(tsProxiedOrig, { PreserveHistory: false });
            cDate.SetDocument(tsProxiedEdited, { PreserveHistory: true });
            expect(cDate.Undo()).toBe(true);
            cDate.SetDocument(tsProxiedOrig, { PreserveHistory: true });
            expect(cDate.CanRedo).toBe(true);

            // Same-ID document with Direction:'horizontal' but different node layout does NOT accept pending explicit AutoLayout('horizontal')
            cDate.AutoLayout('horizontal');
            const sameIdDifferentLayout: DiagramDocument = {
                ...createFixtureDocument(),
                Direction: 'horizontal',
                Nodes: createFixtureDocument().Nodes.map((n) => ({ ...n, Position: { X: n.Position.X + 123, Y: n.Position.Y } })),
            };
            cDate.SetDocument(sameIdDifferentLayout, { PreserveHistory: true });
            expect(cDate.ExportMermaid()).toContain('flowchart TD');

            // Throwing BeforeDocumentMutation during AutoLayout cleans up pending explicit layout state
            let proposedFromThrow: DiagramDocument | null = null;
            const unsubThrow = cDate.On('BeforeDocumentMutation', (e) => {
                proposedFromThrow = e.ProposedDocument;
                throw new Error('layout hook boom');
            });
            expect(() => cDate.AutoLayout('horizontal')).toThrow('layout hook boom');
            unsubThrow();
            cDate.SetDocument(proposedFromThrow!, { PreserveHistory: true });
            expect(cDate.ExportMermaid()).toContain('flowchart TD');

            // Throwing BeforeDocumentMutation during Undo cleans up pending history transition
            cDate.SetDocument(d1, { PreserveHistory: false });
            cDate.SetDocument(d2, { PreserveHistory: true });
            let proposedUndoThrow: DiagramDocument | null = null;
            const unsubUndoThrow = cDate.On('BeforeDocumentMutation', (e) => {
                proposedUndoThrow = e.ProposedDocument;
                throw new Error('undo hook boom');
            });
            expect(() => cDate.Undo()).toThrow('undo hook boom');
            unsubUndoThrow();
            cDate.SetDocument(proposedUndoThrow!, { PreserveHistory: true });
            expect(cDate.CanRedo).toBe(false);
        } finally {
            cDate.Destroy();
        }

        // Uncontrolled group drag switching doc in AfterGroupMove suppresses AfterNodeMove too
        vi.stubGlobal('requestAnimationFrame', undefined);
        const hGrp = document.createElement('div');
        const cGrp = new MJDiagramCanvasController(hGrp, {
            Document: createFixtureDocument(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        try {
            const afterNodeMoves = vi.fn();
            cGrp.On('AfterGroupMove', () => cGrp.SetDocument({ ID: 'B-GRP-STOP', Nodes: [], Edges: [], Groups: [] }));
            cGrp.On('AfterNodeMove', afterNodeMoves);
            const handle = hGrp.querySelector<HTMLElement>('[data-group-drag-handle="lane-1"]')!;
            handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 0 }));
            window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 0 }));
            expect(afterNodeMoves).not.toHaveBeenCalled();
        } finally {
            cGrp.Destroy();
            vi.unstubAllGlobals();
        }

        // Controlled cross-document Undo clears NodeIDs, EdgeIDs, and GroupIDs in Selection (explicit & PreserveHistory)
        for (const useExplicit of [true, false]) {
            const hCtrl = document.createElement('div');
            const docA = { ...createFixtureDocument(), ID: 'CTRL-A' };
            const docB = { ...createFixtureDocument(), ID: 'CTRL-B' };
            const cCtrl = new MJDiagramCanvasController(hCtrl, {
                Document: docA,
                Controlled: true,
                AutoFitOnMount: false,
            });
            try {
                cCtrl.SetDocument(docB, { PreserveHistory: true });
                cCtrl.Select({ NodeIDs: ['n1'], EdgeIDs: ['e1'], GroupIDs: ['lane-1'] });
                cCtrl.On('BeforeDocumentMutation', (e) => {
                    if (e.Reason === 'undo') {
                        cCtrl.SetDocument(
                            e.ProposedDocument,
                            useExplicit ? { HistoryAction: 'undo' } : { PreserveHistory: true },
                        );
                    }
                });
                expect(cCtrl.Undo()).toBe(true);
                expect(cCtrl.Document.ID).toBe('CTRL-A');
                expect(cCtrl.Selection).toEqual({ NodeIDs: [], EdgeIDs: [], GroupIDs: [] });
            } finally {
                cCtrl.Destroy();
            }
        }
    });
});

it.each([undefined, 1, 2])('keeps controlled history on an unchanged schema %s echo', SchemaVersion => {
    const doc = { ...createFixtureDocument(), SchemaVersion };
    if (SchemaVersion !== 2) Object.assign(doc.Nodes[0]!, { AccentColor: 'invalid!', Extra: true });
    const controller = new MJDiagramCanvasController(document.createElement('div'), { Document: doc, Controlled: true });
    try {
        const echo = () => controller.SetDocument(structuredClone(doc), { PreserveHistory: true });
        echo();
        expect([controller.CanUndo, controller.CanRedo]).toEqual([false, false]);
        controller.On('BeforeDocumentMutation', e => controller.SetDocument(e.ProposedDocument, { PreserveHistory: true }));
        controller.AutoLayout('vertical');
        expect(controller.Undo()).toBe(true);
        echo();
        expect([controller.CanUndo, controller.CanRedo]).toEqual([false, true]);
    } finally {
        controller.Destroy();
    }
});

describe('controlled paint order and JSON history', () => {
    function controlled() {
        const doc = createFixtureDocument();
        doc.Nodes.pop();
        doc.Edges.pop();
        const controller = new MJDiagramCanvasController(document.createElement('div'), { Document: doc, Controlled: true });
        controller.On('BeforeDocumentMutation', e => {
            controller.SetDocument(ImportDiagramFromJson(ExportDiagramToJson(e.ProposedDocument)), { PreserveHistory: true });
        });
        return controller;
    }

    function addNode(controller: MJDiagramCanvasController) {
        const doc = controller.Document;
        const added = { ...doc.Nodes[0]!, ID: 'm3', Label: 'Added', Ports: [] };
        controller.SetDocument({ ...doc, Nodes: [...doc.Nodes, added] }, { PreserveHistory: true });
    }

    it('keeps a host addition above its peers in the live document, SVG and JSON', () => {
        const controller = controlled();
        try {
            addNode(controller);
            const order = ['n1', 'n2', 'm3'];
            expect(controller.Document.Nodes.map(n => n.ID)).toEqual(order);
            expect(Array.from(controller.ExportSvg().matchAll(/data-node-id="([^"]+)"/g), m => m[1])).toEqual(order);
            expect(ImportDiagramFromJson(controller.ExportJson()).Nodes.map(n => n.ID)).toEqual(order);
        } finally {
            controller.Destroy();
        }
    });

    it('keeps a palette addition on top when the host echoes its own unranked copy', () => {
        const root = document.createElement('div');
        const template = createFixtureDocument().Nodes[0]!;
        let host = ImportDiagramFromJson(JSON.stringify({
            ID: 'legacy', Nodes: ['z', 'a'].map(ID => ({ ...template, ID, GroupID: null, Ports: [] })), Edges: [], Groups: [],
        }));
        const ctrl = new MJDiagramCanvasController(root, { Document: host, Controlled: true });
        const accept = (doc: DiagramDocument) => {
            host = doc;
            ctrl.SetDocument(host, { PreserveHistory: true });
        };
        ctrl.On('BeforeNodeAdd', e => accept({ ...host, Nodes: [...host.Nodes, e.Node] }));
        ctrl.On('BeforeDocumentMutation', e => accept(ImportDiagramFromJson(ExportDiagramToJson(e.ProposedDocument))));
        try {
            root.querySelector<HTMLButtonElement>('[data-stencil-kind="process"]')!.click();
            const order = ['z', 'a', host.Nodes[2]!.ID];
            const rank = ctrl.Document.Nodes[2]!.ZIndex;
            expect(rank).toBeGreaterThanOrEqual(ctrl.Document.Nodes[1]!.ZIndex!);
            const checkOrder = () => {
                expect(ctrl.Document.Nodes.map(n => n.ID)).toEqual(order);
                const rendered = root.querySelectorAll<HTMLElement>('.mj-diagram-node');
                expect(Array.from(rendered, n => n.dataset.nodeId)).toEqual(order);
                expect(rendered[2]!.style.zIndex).toBe(String(rank));
                expect(Array.from(ctrl.ExportSvg().matchAll(/data-node-id="([^"]+)"/g), m => m[1])).toEqual(order);
                expect(ImportDiagramFromJson(ctrl.ExportJson()).Nodes.map(n => n.ID)).toEqual(order);
            };
            checkOrder();
            accept({ ...host, Title: 'Renamed' });
            checkOrder();
            expect(ctrl.Undo()).toBe(true);
            checkOrder();
            expect(ctrl.Undo()).toBe(true);
            expect(ctrl.Document.Nodes.map(n => n.ID)).toEqual(['z', 'a']);
            expect(ctrl.Redo()).toBe(true);
            checkOrder();
            expect(ctrl.Redo()).toBe(true);
            expect(ctrl.Document.Title).toBe('Renamed');
            checkOrder();
        } finally {
            ctrl.Destroy();
        }
    });

    it('undoes a rename and an addition through JSON acknowledgements without looping', () => {
        const controller = controlled();
        try {
            addNode(controller);
            const doc = controller.Document;
            controller.SetDocument({ ...doc, Nodes: doc.Nodes.map(n => n.ID === 'm3' ? { ...n, Label: 'Edited' } : n) },
                { PreserveHistory: true });
            expect(controller.Undo()).toBe(true);
            expect(controller.Document.Nodes.find(n => n.ID === 'm3')?.Label).toBe('Added');
            expect(controller.Undo()).toBe(true);
            expect(controller.Document.Nodes.map(n => n.ID)).toEqual(['n1', 'n2']);
            expect(controller.CanUndo).toBe(false);
            expect(controller.Redo()).toBe(true);
            expect(controller.Redo()).toBe(true);
            expect(controller.Document.Nodes.at(-1)?.Label).toBe('Edited');
        } finally {
            controller.Destroy();
        }
    });

    it('recognizes additions in a same-length replacement and restores original implicit order on undo', () => {
        const controller = controlled();
        try {
            const doc = controller.Document;
            const added = { ...doc.Nodes[0]!, ID: 'm3' };
            controller.SetDocument({ ...doc, Nodes: [doc.Nodes[1]!, added], Edges: [] }, { PreserveHistory: true });
            expect(ImportDiagramFromJson(controller.ExportJson()).Nodes.map(n => n.ID)).toEqual(['n2', 'm3']);
            expect(controller.Undo()).toBe(true);
            expect(controller.Document).toEqual(doc);
        } finally {
            controller.Destroy();
        }
    });

    it('does not record a wire reorder after an explicit z-index edit', () => {
        const controller = controlled();
        try {
            const doc = controller.Document;
            controller.SetDocument({ ...doc, Nodes: [{ ...doc.Nodes[0]!, ZIndex: 5 }, doc.Nodes[1]!] }, { PreserveHistory: true });
            const saved = ImportDiagramFromJson(ExportDiagramToJson(controller.Document));
            expect(saved.Nodes.map(n => n.ID)).toEqual(['n2', 'n1']);
            controller.SetDocument(saved, { PreserveHistory: true });
            expect(controller.Undo()).toBe(true);
            expect(controller.Document).toEqual(doc);
            expect(controller.CanUndo).toBe(false);
        } finally {
            controller.Destroy();
        }
    });

    it('acknowledges undo and redo of snapshots with explicit z-indices', () => {
        const controller = controlled();
        try {
            const doc = controller.Document;
            controller.SetDocument({ ...doc, Nodes: [{ ...doc.Nodes[0]!, ZIndex: 5 }, doc.Nodes[1]!] }, { PreserveHistory: true });
            const edited = controller.Document;
            controller.SetDocument({ ...edited, Title: 'New' }, { PreserveHistory: true });
            expect(controller.Undo()).toBe(true);
            expect(controller.CanRedo).toBe(true);
            controller.SetDocument(ImportDiagramFromJson(ExportDiagramToJson(edited)), { PreserveHistory: true });
            expect(controller.CanRedo).toBe(true);
            expect(controller.Undo()).toBe(true);
            expect(controller.CanUndo).toBe(false);
            expect(controller.Redo()).toBe(true);
            expect(controller.Document.Nodes.map(n => n.ID)).toEqual(['n2', 'n1']);
            expect(controller.Redo()).toBe(true);
            expect(controller.Document.Title).toBe('New');
        } finally {
            controller.Destroy();
        }
    });
});
