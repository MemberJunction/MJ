// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { DiagramDocument } from '../../types.js';
import { MJDiagramCanvasController } from '../index.js';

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

        ctrl.Destroy();
    });
});
