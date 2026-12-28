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
        expect(JSON.parse(ctrl.ExportJson())).toHaveProperty('SchemaVersion', 1);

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
});
