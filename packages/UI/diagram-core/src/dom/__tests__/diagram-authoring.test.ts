// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    BuildDiagramScene,
    ComputeDiagramRoutes,
    ComputeShapeContentBoxes,
    ComputeTableBodyBox,
    ExportDiagramSceneToSvg,
    LIGHT_DIAGRAM_THEME,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramOperation,
    type DiagramShapeKind,
} from '../../index.js';
import { DeclarativeSpecToDiagramDocument, ValidateDeclarativeDiagramSpec } from '../../presets/index.js';
import { MJDiagramCanvasController } from '../diagram-canvas-controller.js';
import { DEFAULT_DIAGRAM_STENCILS, type DiagramStencilDefinition } from '../toolbar-palette-renderer.js';

function createPointerEvent(type: string, init: Partial<PointerEventInit> = {}): PointerEvent {
    const EvCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
    return new EvCtor(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 0,
        clientY: 0,
        ...init,
    }) as PointerEvent;
}

function createIcfAuthoringDocument(): DiagramDocument {
    return {
        ID: 'icf-authoring-doc',
        Title: 'ICF Artisan Heritage — Multi-Page Review',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Pages: [
            { ID: 'page-1', Name: 'Intake & Triage', Order: 0 },
            { ID: 'page-2', Name: 'Jury Escalation', Order: 1 },
        ],
        Layers: [
            { ID: 'layer-p1-main', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-p1-locked', PageID: 'page-1', Name: 'Locked Reference', Order: 1, Visible: true, Locked: true },
            { ID: 'layer-p1-hidden', PageID: 'page-1', Name: 'Hidden Notes', Order: 2, Visible: false, Locked: false },
            { ID: 'layer-p2-main', PageID: 'page-2', Name: 'Jury Main', Order: 0, Visible: true, Locked: false },
        ],
        Groups: [
            {
                ID: 'grp-outer',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'swimlane',
                Label: 'Phase 1 — Claire Intake',
                Position: { X: 20, Y: 20 },
                Size: { Width: 620, Height: 300 },
                AccentColor: 'var(--mj-brand-primary)',
            },
            {
                ID: 'grp-inner',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'group',
                Label: 'Sub-phase: Scoring',
                ParentGroupID: 'grp-outer',
                Position: { X: 40, Y: 72 },
                Size: { Width: 320, Height: 200 },
                AccentColor: 'var(--mj-status-info)',
            },
        ],
        Nodes: [
            {
                ID: 'n-editable-1',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'subprocess',
                Label: 'Verify Provenance',
                Position: { X: 60, Y: 120 },
                Size: { Width: 180, Height: 84 },
                GroupID: 'grp-inner',
                Ports: [{ ID: 'n1-out', Direction: 'output', Side: 'right', Multiple: true }],
            },
            {
                ID: 'n-editable-2',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'card',
                Label: 'ICF Retention KPI',
                Position: { X: 400, Y: 120 },
                Size: { Width: 210, Height: 128 },
                GroupID: 'grp-outer',
                Card: {
                    Kind: 'EntityView',
                    ViewID: 'secret-icf-view-id',
                    EntityName: 'ICF: Member Dues',
                    ValueField: 'AnnualContribution',
                    Display: 'kpi',
                },
                Ports: [{ ID: 'n2-in', Direction: 'input', Side: 'left', Multiple: true }],
            },
            {
                ID: 'n-page-ref',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'page-reference',
                Label: 'Open Jury Page',
                TargetPageID: 'page-2',
                Position: { X: 680, Y: 120 },
                Size: { Width: 164, Height: 84 },
                Ports: [],
            },
            {
                ID: 'n-locked',
                PageID: 'page-1',
                LayerID: 'layer-p1-locked',
                Kind: 'database',
                Label: 'Locked Archive DB',
                Position: { X: 60, Y: 360 },
                Size: { Width: 180, Height: 96 },
                Ports: [{ ID: 'nlocked-out', Direction: 'output', Side: 'right', Multiple: true }],
            },
            {
                ID: 'n-hidden',
                PageID: 'page-1',
                LayerID: 'layer-p1-hidden',
                Kind: 'process',
                Label: 'Hidden Layer Draft',
                Position: { X: 300, Y: 360 },
                Size: { Width: 160, Height: 72 },
                Ports: [],
            },
            {
                ID: 'n-p2-a',
                PageID: 'page-2',
                LayerID: 'layer-p2-main',
                Kind: 'start-end',
                Label: 'Jury Start',
                Position: { X: 40, Y: 40 },
                Size: { Width: 160, Height: 64 },
                Ports: [{ ID: 'p2a-out', Direction: 'output', Side: 'right', Multiple: true }],
            },
            {
                ID: 'n-p2-b',
                PageID: 'page-2',
                LayerID: 'layer-p2-main',
                Kind: 'decision',
                Label: 'Award Medal?',
                Position: { X: 40, Y: 40 },
                Size: { Width: 180, Height: 100 },
                Ports: [{ ID: 'p2b-in', Direction: 'input', Side: 'left', Multiple: true }],
            },
        ],
        Edges: [
            {
                ID: 'e-p1',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                SourceNodeID: 'n-editable-1',
                SourcePortID: 'n1-out',
                TargetNodeID: 'n-editable-2',
                TargetPortID: 'n2-in',
                Label: 'Approved batch',
                SourceCardinality: 'one',
                TargetCardinality: 'zero-or-many',
            },
            {
                ID: 'e-p2',
                PageID: 'page-2',
                LayerID: 'layer-p2-main',
                SourceNodeID: 'n-p2-a',
                SourcePortID: 'p2a-out',
                TargetNodeID: 'n-p2-b',
                TargetPortID: 'p2b-in',
                Label: 'Escalate',
            },
        ],
        Annotations: [
            {
                ID: 'ann-sticky',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'sticky',
                Text: 'Claire note: confirm anonymized producer code',
                Position: { X: 400, Y: 340 },
                Size: { Width: 190, Height: 100 },
                Tone: 'warning',
            },
            {
                ID: 'ann-hidden',
                PageID: 'page-1',
                LayerID: 'layer-p1-hidden',
                Kind: 'label',
                Text: 'Hidden annotation',
                Position: { X: 620, Y: 340 },
                Size: { Width: 140, Height: 40 },
            },
        ],
    };
}

describe('PR1-S07: complete stencils, layers, multi-page isolation, annotations, and PR1-S03 AutoLayout handoff', () => {
    it('renders all 19 DiagramShapeKind values using shared scene geometry paths and safe card slots', () => {
        const allKinds: DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        const doc: DiagramDocument = {
            ID: 'all-stencils-doc',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Main', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Edges: [],
            Nodes: allKinds.map((Kind, idx) => ({
                ID: `shape-${idx}`,
                PageID: 'p1',
                LayerID: 'l1',
                Kind,
                Label: `ICF ${Kind}`,
                Position: { X: (idx % 5) * 220, Y: Math.floor(idx / 5) * 140 },
                Size: { Width: 180, Height: 100 },
                Ports: [],
                TargetPageID: Kind === 'page-reference' ? 'p2' : undefined,
                Card: Kind === 'card'
                    ? { Kind: 'SavedQuery', QueryID: 'icf-query-77', Parameters: { Region: 'Normandy' }, Display: 'summary' }
                    : undefined,
            })),
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });
        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);

        for (let i = 0; i < allKinds.length; i++) {
            const kind = allKinds[i]!;
            const el = host.querySelector<HTMLElement>(`[data-node-id="shape-${i}"]`);
            expect(el, `missing rendered node for ${kind}`).not.toBeNull();
            expect(el!.classList.contains(`mj-diagram-node--kind-${kind}`)).toBe(true);
        }

        // Verify scene-backed stencil SVG paths match BuildDiagramScene geometry cleanly
        const subEl = host.querySelector<HTMLElement>('[data-node-id="shape-7"]')!; // subprocess
        const subPaths = Array.from(subEl.querySelectorAll('svg path')).map((p) => p.getAttribute('d'));
        const sceneSub = scene.Nodes.find((n) => n.ID === 'shape-7')!;
        expect(subPaths.length).toBe(sceneSub.Paths.length);
        expect(subPaths[0]).toMatch(/^M /);

        // Card slot renders safe placeholder and leaks zero QueryID or Parameters
        const cardSlot = host.querySelector<HTMLElement>('[data-card-slot="shape-17"]');
        expect(cardSlot).not.toBeNull();
        expect(cardSlot!.textContent).toBe(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        expect(host.innerHTML).not.toContain('icf-query-77');
        expect(host.innerHTML).not.toContain('Normandy');

        ctrl.Destroy();
        host.remove();
    });

    it('renders cardinality markers, shaded nested groups, collapse toggles, annotations, and page tabs', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const doc = createIcfAuthoringDocument();
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });

        // Edge cardinality markers
        const edgePath = host.querySelector<SVGPathElement>('[data-edge-id="e-p1"] path.mj-diagram-edge-path')!;
        expect(edgePath.getAttribute('marker-start')).toContain('-one');
        expect(edgePath.getAttribute('marker-end')).toContain('-zero-or-many');

        // Shaded nested group depth
        const outerGrp = host.querySelector<HTMLElement>('[data-group-id="grp-outer"]')!;
        const innerGrp = host.querySelector<HTMLElement>('[data-group-id="grp-inner"]')!;
        expect(outerGrp.dataset['groupDepth']).toBe('0');
        expect(innerGrp.dataset['groupDepth']).toBe('1');
        expect(innerGrp.classList.contains('mj-diagram-group--nested')).toBe(true);

        // Hidden layer elements omitted; locked layer elements have no editable ports
        expect(host.querySelector('[data-node-id="n-hidden"]')).toBeNull();
        expect(host.querySelector('[data-annotation-id="ann-hidden"]')).toBeNull();
        const lockedNode = host.querySelector<HTMLElement>('[data-node-id="n-locked"]')!;
        expect(lockedNode.classList.contains('mj-diagram-node--locked')).toBe(true);
        expect(lockedNode.querySelectorAll('.mj-diagram-port')).toHaveLength(0);

        // Collapse inner group via collapse button (real pointerdown+pointerup+click) hides member node n-editable-1
        const collapseBtn = innerGrp.querySelector<HTMLButtonElement>('[data-group-collapse="grp-inner"]')!;
        collapseBtn.dispatchEvent(createPointerEvent('pointerdown'));
        collapseBtn.dispatchEvent(createPointerEvent('pointerup'));
        collapseBtn.click();
        expect(host.querySelector('[data-node-id="n-editable-1"]')).toBeNull();
        expect(host.querySelector<HTMLElement>('[data-group-id="grp-inner"]')?.dataset['groupCollapsed']).toBe('true');

        // Page tabs switch active page cleanly; page-2 elements appear, page-1 elements disappear
        const tabs = host.querySelectorAll<HTMLButtonElement>('[data-page-tab-id]');
        expect(tabs).toHaveLength(2);
        tabs[1]!.click();
        expect(ctrl.ActivePageID).toBe('page-2');
        expect(host.querySelector('[data-node-id="n-p2-a"]')).not.toBeNull();
        expect(host.querySelector('[data-node-id="n-editable-2"]')).toBeNull();

        // Double-clicking page-reference node on page-1 navigates to page-2
        ctrl.SetActivePage('page-1');
        const pageRefEl = host.querySelector<HTMLElement>('[data-node-id="n-page-ref"]')!;
        pageRefEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(ctrl.ActivePageID).toBe('page-2');

        ctrl.Destroy();
        host.remove();
    });

    it('supports pointer drag, keyboard nudge, Escape cancellation, and clean teardown on annotations', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const doc = createIcfAuthoringDocument();
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });
        const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;

        const annEl = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;
        expect(annEl).not.toBeNull();

        // Focus + Space selects annotation; ArrowRight nudges it
        annEl.focus();
        annEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        expect(ctrl.Selection.AnnotationIDs).toEqual(['ann-sticky']);
        const xBefore = ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position.X;
        annEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        const xAfterNudge = ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position.X;
        expect(xAfterNudge).toBeGreaterThan(xBefore);

        // Pointer drag + pointercancel reverts without committing
        const posBeforeDrag = { ...ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position };
        annEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 11, clientX: 410, clientY: 350 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 11, clientX: 510, clientY: 420 }));
        window.dispatchEvent(createPointerEvent('pointercancel', { pointerId: 11, clientX: 510, clientY: 420 }));
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(posBeforeDrag);

        // Pointer drag + pointerup commits moved annotation position
        annEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 12, clientX: 410, clientY: 350 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 12, clientX: 470, clientY: 390 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 12, clientX: 470, clientY: 390 }));
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position.X).toBeGreaterThan(posBeforeDrag.X);

        // Teardown removes DOM and ignores subsequent events safely
        const changedSpy = vi.fn();
        ctrl.On('DocumentChanged', changedSpy);
        ctrl.Destroy();
        expect(ctrl.IsDestroyed).toBe(true);
        expect(host.children).toHaveLength(0);
        stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
        expect(changedSpy).not.toHaveBeenCalled();

        host.remove();
    });

    it('PR1-S03 handoff: AutoLayout uses PreviewAutoLayout in both controlled and uncontrolled modes with locked/hidden layers and multi-page isolation', () => {
        // 1. Controlled mode
        const hostCtrl = document.createElement('div');
        document.body.appendChild(hostCtrl);
        const doc = createIcfAuthoringDocument();
        const lockedPosBefore = { ...doc.Nodes.find((n) => n.ID === 'n-locked')!.Position };
        const hiddenPosBefore = { ...doc.Nodes.find((n) => n.ID === 'n-hidden')!.Position };

        const ctrlControlled = new MJDiagramCanvasController(hostCtrl, {
            Document: doc,
            Controlled: true,
            AutoFitOnMount: false,
        });
        let proposedDoc: DiagramDocument | null = null;
        ctrlControlled.On('BeforeDocumentMutation', (e) => {
            if (e.Reason === 'auto-layout') proposedDoc = e.ProposedDocument;
        });

        ctrlControlled.AutoLayout('vertical');
        expect(proposedDoc).not.toBeNull();
        // Locked and hidden layer nodes keep their exact positions in the controlled proposal
        expect(proposedDoc!.Nodes.find((n) => n.ID === 'n-locked')!.Position).toEqual(lockedPosBefore);
        expect(proposedDoc!.Nodes.find((n) => n.ID === 'n-hidden')!.Position).toEqual(hiddenPosBefore);
        // Page-2 nodes were laid out vertically relative to page-2 (no overlap, independent of page-1)
        const p2a = proposedDoc!.Nodes.find((n) => n.ID === 'n-p2-a')!;
        const p2b = proposedDoc!.Nodes.find((n) => n.ID === 'n-p2-b')!;
        expect(p2b.Position.Y).toBeGreaterThan(p2a.Position.Y);
        // Controlled store did NOT mutate until host calls SetDocument
        expect(ctrlControlled.Document.Nodes.find((n) => n.ID === 'n-p2-b')!.Position).toEqual({ X: 40, Y: 40 });
        ctrlControlled.Destroy();
        hostCtrl.remove();

        // 2. Uncontrolled mode
        const hostUnctrl = document.createElement('div');
        document.body.appendChild(hostUnctrl);
        const ctrlUncontrolled = new MJDiagramCanvasController(hostUnctrl, {
            Document: createIcfAuthoringDocument(),
            Controlled: false,
            AutoFitOnMount: false,
        });
        ctrlUncontrolled.AutoLayout('vertical');
        expect(ctrlUncontrolled.Document.Nodes.find((n) => n.ID === 'n-locked')!.Position).toEqual(lockedPosBefore);
        expect(ctrlUncontrolled.Document.Nodes.find((n) => n.ID === 'n-hidden')!.Position).toEqual(hiddenPosBefore);
        const unctrlP2a = ctrlUncontrolled.Document.Nodes.find((n) => n.ID === 'n-p2-a')!;
        const unctrlP2b = ctrlUncontrolled.Document.Nodes.find((n) => n.ID === 'n-p2-b')!;
        expect(unctrlP2b.Position.Y).toBeGreaterThan(unctrlP2a.Position.Y);

        // Undo restores original multi-page positions cleanly
        expect(ctrlUncontrolled.Undo()).toBe(true);
        expect(ctrlUncontrolled.Document.Nodes.find((n) => n.ID === 'n-p2-b')!.Position).toEqual({ X: 40, Y: 40 });
        ctrlUncontrolled.Destroy();
        hostUnctrl.remove();
    });

    it('dispatches controlled and uncontrolled unified operations while enforcing locked layer rules', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            Controlled: true,
            AutoFitOnMount: false,
        });
        const opsSpy = vi.fn();
        ctrl.On('OperationsRequested', opsSpy);

        // Attempting to move a node on a locked layer fails cleanly without emitting OperationsRequested
        const lockedFail = ctrl.DispatchOperations([
            { Type: 'move_elements', NodePositions: { 'n-locked': { X: 500, Y: 500 } } },
        ]);
        expect(lockedFail.Success).toBe(false);
        expect(opsSpy).not.toHaveBeenCalled();

        // Controlled valid operation emits OperationsRequested without mutating internal state
        const validControlled = ctrl.DispatchOperations([
            { Type: 'update_document', Changes: { Title: 'Controlled Title' } },
        ]);
        expect(validControlled.Success).toBe(true);
        expect(opsSpy).toHaveBeenCalledTimes(1);
        expect(ctrl.Document.Title).toBe('ICF Artisan Heritage — Multi-Page Review');

        // Switching to uncontrolled mode commits directly and supports layer visibility toggle
        ctrl.UpdateOptions({ Controlled: false });
        const toggleHidden = ctrl.SetLayerVisibility('layer-p1-hidden', true);
        expect(toggleHidden.Success).toBe(true);
        expect(host.querySelector('[data-node-id="n-hidden"]')).not.toBeNull();

        ctrl.Destroy();
        host.remove();
    });

    it('F-3: activates every default palette stencil without errors, exports cleanly, and pre-validates unconfigured host stencils', () => {
        const singlePageDoc: DiagramDocument = {
            ID: 'icf-all-default-stencils',
            Title: 'ICF Palette Test',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [],
            Edges: [],
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: singlePageDoc, AutoFitOnMount: false });

        const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette button[data-stencil-key]'));
        expect(buttons).toHaveLength(DEFAULT_DIAGRAM_STENCILS.length);

        let expectedNodes = 0;
        let expectedGroups = 0;
        for (const btn of buttons) {
            const kind = btn.dataset['stencilKind'];
            if (kind === 'swimlane' || kind === 'group') expectedGroups++;
            else expectedNodes++;
            expect(() => btn.click()).not.toThrow();
        }

        expect(ctrl.Document.Nodes).toHaveLength(expectedNodes);
        expect(ctrl.Document.Groups).toHaveLength(expectedGroups);
        expect(ValidateDiagramDocument(ctrl.Document)).toEqual([]);

        // Export paths succeed on the full palette result
        expect(ctrl.ExportJson()).toContain('icf-all-default-stencils');
        expect(ctrl.ExportSvg()).toContain('<svg');
        expect(ExportDiagramSceneToSvg(ctrl.Document, { PageID: 'p1', Theme: LIGHT_DIAGRAM_THEME })).toContain('<svg');
        ctrl.Destroy();

        // Unconfigured host-dependent stencils (page-reference on 1-page doc, card without card config)
        // must fail pre-validation cleanly without throwing or emitting BeforeNodeAdd in Controlled or Uncontrolled mode.
        const hostDependentStencils: DiagramStencilDefinition[] = [
            { Kind: 'page-reference', Label: 'Page Link', DefaultLabel: 'Go to Page', DefaultSize: { Width: 164, Height: 84 } },
            { Kind: 'card', Label: 'Data Card', DefaultLabel: 'Metric Card', DefaultSize: { Width: 220, Height: 132 } },
        ];
        for (const controlled of [false, true]) {
            const beforeAddSpy = vi.fn();
            const customCtrl = new MJDiagramCanvasController(host, {
                Document: singlePageDoc,
                Controlled: controlled,
                Stencils: hostDependentStencils,
                AutoFitOnMount: false,
            });
            customCtrl.On('BeforeNodeAdd', beforeAddSpy);
            const customBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette button[data-stencil-key]'));
            expect(customBtns).toHaveLength(2);
            for (const btn of customBtns) {
                expect(() => btn.click()).not.toThrow();
            }
            expect(beforeAddSpy).not.toHaveBeenCalled();
            expect(customCtrl.Document.Nodes).toHaveLength(0);
            customCtrl.Destroy();
        }

        // Configured page-reference (2-page doc) and card (DefaultCard) succeed cleanly and validate
        const configuredStencils: DiagramStencilDefinition[] = [
            { Kind: 'page-reference', Label: 'Page Link', DefaultLabel: 'To Jury', DefaultSize: { Width: 164, Height: 84 } },
            {
                Kind: 'card',
                Label: 'Data Card',
                DefaultLabel: 'ICF Retention',
                DefaultSize: { Width: 220, Height: 132 },
                DefaultCard: { Kind: 'EntityView', ViewID: 'icf-view-1', EntityName: 'ICF: Members', Display: 'kpi' },
            },
        ];
        const multiCtrl = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            Stencils: configuredStencils,
            AutoFitOnMount: false,
        });
        const startCount = multiCtrl.Document.Nodes.length;
        for (const btn of Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette button[data-stencil-key]'))) {
            btn.click();
        }
        expect(multiCtrl.Document.Nodes).toHaveLength(startCount + 2);
        expect(ValidateDiagramDocument(multiCtrl.Document)).toEqual([]);
        const exportedSvg = ExportDiagramSceneToSvg(multiCtrl.Document, { PageID: 'page-1', Theme: LIGHT_DIAGRAM_THEME });
        expect(exportedSvg).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
        expect(exportedSvg).not.toContain('icf-view-1');
        multiCtrl.Destroy();
        host.remove();
    });

    it('F-4: revalidates ActivePageID and emits PageChanged on undo of add_page and redo of delete_page', () => {
        const onePageDoc: DiagramDocument = {
            ID: 'icf-page-history-doc',
            Title: 'ICF Page History',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Page 1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-p1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Page 1 Shape',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 180, Height: 80 },
                    Ports: [],
                },
            ],
            Edges: [],
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: onePageDoc, AutoFitOnMount: false });
        const pageChanges: Array<{ PageID: string; PreviousPageID: string }> = [];
        ctrl.On('PageChanged', (e) => pageChanges.push({ PageID: e.PageID, PreviousPageID: e.PreviousPageID }));

        // 1. Undo of add_page while viewing the newly added page
        const addRes = ctrl.DispatchOperations([
            {
                Type: 'add_page',
                Page: { ID: 'p2', Name: 'Page 2', Order: 1 },
                DefaultLayer: { ID: 'l2', Name: 'Main', Order: 0, Visible: true, Locked: false },
            },
        ]);
        expect(addRes.Success).toBe(true);
        expect(ctrl.SetActivePage('p2')).toBe(true);
        expect(ctrl.ActivePageID).toBe('p2');
        pageChanges.length = 0;

        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.GetPages().map((p) => p.ID)).toEqual(['p1']);
        expect(ctrl.ActivePageID).toBe('p1');
        expect(pageChanges).toEqual([{ PageID: 'p1', PreviousPageID: 'p2' }]);
        expect(host.querySelector('[data-node-id="n-p1"]')).not.toBeNull();

        // Palette click works immediately on restored p1
        const processBtn = host.querySelector<HTMLButtonElement>('.mj-diagram-palette button[data-stencil-kind="process"]')!;
        processBtn.click();
        expect(ctrl.Document.Nodes.filter((n) => n.PageID === 'p1')).toHaveLength(2);

        // 2. Redo of delete_page while viewing the page about to be deleted again
        const addRes2 = ctrl.DispatchOperations([
            {
                Type: 'add_page',
                Page: { ID: 'p3', Name: 'Page 3', Order: 1 },
                DefaultLayer: { ID: 'l3', Name: 'Main', Order: 0, Visible: true, Locked: false },
            },
        ]);
        expect(addRes2.Success).toBe(true);
        const delRes = ctrl.DispatchOperations([{ Type: 'delete_page', PageID: 'p3' }]);
        expect(delRes.Success).toBe(true);
        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.SetActivePage('p3')).toBe(true);
        expect(ctrl.ActivePageID).toBe('p3');
        pageChanges.length = 0;

        expect(ctrl.Redo()).toBe(true);
        expect(ctrl.GetPages().map((p) => p.ID)).toEqual(['p1']);
        expect(ctrl.ActivePageID).toBe('p1');
        expect(pageChanges).toEqual([{ PageID: 'p1', PreviousPageID: 'p3' }]);
        expect(host.querySelector('[data-node-id="n-p1"]')).not.toBeNull();

        // Palette click still works after redo of delete_page
        const beforeClickCount = ctrl.Document.Nodes.length;
        processBtn.click();
        expect(ctrl.Document.Nodes).toHaveLength(beforeClickCount + 1);

        ctrl.Destroy();
        host.remove();
    });

    it('F-5: UpdateOptions({ ActivePageID }) clears selection, aborts gestures, emits PageChanged, and protects hidden page shapes from Delete', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            AutoFitOnMount: false,
        });
        const pageChanges: Array<{ PageID: string; PreviousPageID: string }> = [];
        ctrl.On('PageChanged', (e) => pageChanges.push({ PageID: e.PageID, PreviousPageID: e.PreviousPageID }));

        expect(ctrl.Select({ NodeIDs: ['n-editable-1'] })).toBe(true);
        expect(ctrl.Selection.NodeIDs).toEqual(['n-editable-1']);

        ctrl.UpdateOptions({ ActivePageID: 'page-2' });

        expect(ctrl.ActivePageID).toBe('page-2');
        expect(ctrl.Selection.NodeIDs).toEqual([]);
        expect(pageChanges).toEqual([{ PageID: 'page-2', PreviousPageID: 'page-1' }]);
        expect(host.querySelector('[data-node-id="n-p2-a"]')).not.toBeNull();
        expect(host.querySelector('[data-node-id="n-editable-1"]')).toBeNull();

        // DeleteSelected must NOT delete n-editable-1 on the hidden page
        expect(ctrl.DeleteSelected()).toBe(false);
        expect(ctrl.Document.Nodes.some((n) => n.ID === 'n-editable-1')).toBe(true);
        expect(ctrl.Document.Nodes.some((n) => n.ID === 'n-p2-a')).toBe(true);

        ctrl.Destroy();
        host.remove();
    });

    it('F-6: remaps pasted elements to the active page after switching pages and rejects paste when active page has no editable layer', () => {
        const doc = createIcfAuthoringDocument();
        doc.Pages!.push({ ID: 'page-locked', Name: 'Locked Only', Order: 2 });
        doc.Layers!.push({ ID: 'layer-locked-only', PageID: 'page-locked', Name: 'ReadOnly', Order: 0, Visible: true, Locked: true });

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });
        const root = host.querySelector<HTMLElement>('.mj-diagram-root')!;

        // Select and copy n-editable-1 on page-1
        expect(ctrl.Select({ NodeIDs: ['n-editable-1'] })).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));

        // Switch to page-2 and paste
        const p1CountBefore = ctrl.Document.Nodes.filter((n) => n.PageID === 'page-1').length;
        const p2CountBefore = ctrl.Document.Nodes.filter((n) => n.PageID === 'page-2').length;
        expect(ctrl.SetActivePage('page-2')).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));

        // New copy lands on page-2's editable layer, renders visibly, and is selected
        expect(ctrl.Document.Nodes.filter((n) => n.PageID === 'page-1')).toHaveLength(p1CountBefore);
        const p2NodesAfter = ctrl.Document.Nodes.filter((n) => n.PageID === 'page-2');
        expect(p2NodesAfter).toHaveLength(p2CountBefore + 1);
        expect(ctrl.Selection.NodeIDs).toHaveLength(1);
        const pastedID = ctrl.Selection.NodeIDs[0]!;
        const pastedNode = ctrl.Document.Nodes.find((n) => n.ID === pastedID)!;
        expect(pastedNode.PageID).toBe('page-2');
        expect(pastedNode.LayerID).toBe('layer-p2-main');
        expect(host.querySelector(`[data-node-id="${pastedID}"]`)).not.toBeNull();

        // Switch to page-locked (no editable layer) and attempt paste -> rejected with announcement
        const totalBeforeLockedPaste = ctrl.Document.Nodes.length;
        expect(ctrl.SetActivePage('page-locked')).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
        expect(ctrl.Document.Nodes).toHaveLength(totalBeforeLockedPaste);
        const liveRegion = host.querySelector<HTMLElement>('.mj-diagram-sr-only')!;
        expect(liveRegion.textContent).toMatch(/cannot paste/i);

        // Cross-page paste of a page-reference targeting page-2, a grouped node, and an anchored annotation
        doc.Annotations!.push({
            ID: 'ann-anchored-p1',
            PageID: 'page-1',
            LayerID: 'layer-p1-main',
            Kind: 'callout',
            Text: 'Anchored to editable-1',
            Position: { X: 260, Y: 120 },
            Size: { Width: 150, Height: 60 },
            Anchor: { Kind: 'node', PageID: 'page-1', ElementID: 'n-editable-1' },
        });
        ctrl.SetDocument(doc);
        expect(ctrl.SetActivePage('page-1')).toBe(true);
        expect(ctrl.Select({ NodeIDs: ['n-page-ref', 'n-editable-1'], AnnotationIDs: ['ann-anchored-p1'] })).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
        expect(ctrl.SetActivePage('page-2')).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));

        expect(ValidateDiagramDocument(ctrl.Document)).toEqual([]);
        const pastedRefAndNode = ctrl.Selection.NodeIDs.map((id) => ctrl.Document.Nodes.find((n) => n.ID === id)!);
        expect(pastedRefAndNode).toHaveLength(2);
        for (const node of pastedRefAndNode) {
            expect(node.PageID).toBe('page-2');
            expect(node.LayerID).toBe('layer-p2-main');
            expect(node.GroupID ?? null).toBeNull();
        }
        // page-reference targeting page-2 downgrades to process when pasted onto page-2
        const downgraded = pastedRefAndNode.find((n) => n.Label === 'Open Jury Page')!;
        expect(downgraded.Kind).toBe('process');
        expect(downgraded.TargetPageID).toBeUndefined();
        const pastedAnn = ctrl.Document.Annotations!.find((a) => a.ID === ctrl.Selection.AnnotationIDs?.[0])!;
        expect(pastedAnn.PageID).toBe('page-2');
        expect(pastedAnn.LayerID).toBe('layer-p2-main');
        expect(pastedAnn.Anchor?.PageID).toBe('page-2');
        expect(pastedAnn.Anchor?.Kind).toBe('node');
        if (pastedAnn.Anchor?.Kind === 'node') {
            expect(ctrl.Selection.NodeIDs).toContain(pastedAnn.Anchor.ElementID);
        }

        // Cross-page paste of a group AND its child node together preserves internal GroupID while stripping external ParentGroupID
        expect(ctrl.SetActivePage('page-1')).toBe(true);
        expect(ctrl.Select({ GroupIDs: ['grp-inner'], NodeIDs: ['n-editable-1'] })).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
        expect(ctrl.SetActivePage('page-2')).toBe(true);
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));

        expect(ValidateDiagramDocument(ctrl.Document)).toEqual([]);
        const pastedGroup = ctrl.Document.Groups.find((g) => g.ID === ctrl.Selection.GroupIDs[0])!;
        const pastedChild = ctrl.Document.Nodes.find((n) => n.ID === ctrl.Selection.NodeIDs[0])!;
        expect(pastedGroup.PageID).toBe('page-2');
        expect(pastedGroup.LayerID).toBe('layer-p2-main');
        expect(pastedGroup.ParentGroupID).toBeNull();
        expect(pastedChild.PageID).toBe('page-2');
        expect(pastedChild.LayerID).toBe('layer-p2-main');
        expect(pastedChild.GroupID).toBe(pastedGroup.ID);

        ctrl.Destroy();

        // Controlled mode cross-page paste emits BeforeDocumentMutation with elements already relocated to page-2
        const ctrlControlled = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            Controlled: true,
            AutoFitOnMount: false,
        });
        const proposedDocs: DiagramDocument[] = [];
        ctrlControlled.On('BeforeDocumentMutation', (e) => {
            if (e.Reason === 'paste') proposedDocs.push(e.ProposedDocument);
        });
        const controlledRoot = host.querySelector<HTMLElement>('.mj-diagram-root')!;
        expect(ctrlControlled.Select({ NodeIDs: ['n-editable-1'] })).toBe(true);
        controlledRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
        expect(ctrlControlled.SetActivePage('page-2')).toBe(true);
        controlledRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
        expect(proposedDocs).toHaveLength(1);
        expect(ValidateDiagramDocument(proposedDocs[0]!)).toEqual([]);
        const p2ProposedNodes = proposedDocs[0]!.Nodes.filter((n) => n.PageID === 'page-2');
        expect(p2ProposedNodes).toHaveLength(3);
        expect(p2ProposedNodes.every((n) => n.LayerID === 'layer-p2-main')).toBe(true);

        ctrlControlled.Destroy();
        host.remove();
    });

    it('F-7: DOM canvas matches BuildDiagramScene edge parity for collapsed, nested, and cross-group collapsed connectors', () => {
        const collapsedDoc: DiagramDocument = {
            ID: 'icf-collapsed-parity',
            Title: 'ICF Collapsed Group Parity',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g-outer',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'swimlane',
                    Label: 'Outer Collapsed',
                    Collapsed: true,
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 300, Height: 220 },
                },
                {
                    ID: 'g-inner',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'Nested Inner',
                    ParentGroupID: 'g-outer',
                    Position: { X: 60, Y: 90 },
                    Size: { Width: 220, Height: 140 },
                },
                {
                    ID: 'g-other',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'Other Collapsed',
                    Collapsed: true,
                    Position: { X: 460, Y: 220 },
                    Size: { Width: 220, Height: 140 },
                },
            ],
            Nodes: [
                {
                    ID: 'a',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Nested Node A',
                    GroupID: 'g-inner',
                    Position: { X: 80, Y: 130 },
                    Size: { Width: 160, Height: 70 },
                    Ports: [{ ID: 'a-out', Direction: 'output', Side: 'right', Multiple: true }],
                },
                {
                    ID: 'a2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Sibling Inside Outer',
                    GroupID: 'g-outer',
                    Position: { X: 80, Y: 210 },
                    Size: { Width: 160, Height: 60 },
                    Ports: [{ ID: 'a2-in', Direction: 'input', Side: 'left', Multiple: true }],
                },
                {
                    ID: 'b',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Visible External B',
                    Position: { X: 460, Y: 40 },
                    Size: { Width: 180, Height: 76 },
                    Ports: [{ ID: 'b-in', Direction: 'input', Side: 'left', Multiple: true }],
                },
                {
                    ID: 'c',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Collapsed Other C',
                    GroupID: 'g-other',
                    Position: { X: 480, Y: 260 },
                    Size: { Width: 160, Height: 70 },
                    Ports: [{ ID: 'c-in', Direction: 'input', Side: 'left', Multiple: true }],
                },
            ],
            Edges: [
                {
                    ID: 'e-internal',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'a',
                    SourcePortID: 'a-out',
                    TargetNodeID: 'a2',
                    TargetPortID: 'a2-in',
                },
                {
                    ID: 'e-nested-to-external',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'a',
                    SourcePortID: 'a-out',
                    TargetNodeID: 'b',
                    TargetPortID: 'b-in',
                },
                {
                    ID: 'e-cross-collapsed',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'a',
                    SourcePortID: 'a-out',
                    TargetNodeID: 'c',
                    TargetPortID: 'c-in',
                },
            ],
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: collapsedDoc, AutoFitOnMount: false });
        const scene = BuildDiagramScene(collapsedDoc, 'p1', LIGHT_DIAGRAM_THEME);

        const domEdgeGroups = Array.from(host.querySelectorAll<SVGGElement>('.mj-diagram-edge-group[data-edge-id]'));
        const domEdgeIDs = domEdgeGroups.map((g) => g.getAttribute('data-edge-id')).sort();
        const sceneEdgeIDs = scene.Edges.map((e) => e.ID).sort();

        // Internal edge hidden in both; nested->external and cross-collapsed edges rendered in both
        expect(sceneEdgeIDs).toEqual(['e-cross-collapsed', 'e-nested-to-external']);
        expect(domEdgeIDs).toEqual(sceneEdgeIDs);

        // Exact PathD geometry parity between DOM and BuildDiagramScene
        for (const sceneEdge of scene.Edges) {
            const pathEl = host.querySelector<SVGPathElement>(
                `.mj-diagram-edge-group[data-edge-id="${sceneEdge.ID}"] path.mj-diagram-edge-path`,
            );
            expect(pathEl, `missing DOM path for ${sceneEdge.ID}`).not.toBeNull();
            expect(pathEl!.getAttribute('d')).toBe(sceneEdge.PathD);
        }

        // Expanding g-outer restores internal edge and re-anchors nested edge to node a in both DOM and scene
        expect(ctrl.ToggleGroupCollapse('g-outer')).toBe(true);
        const expandedScene = BuildDiagramScene(ctrl.Document, 'p1', LIGHT_DIAGRAM_THEME);
        const expandedDomIDs = Array.from(host.querySelectorAll<SVGGElement>('.mj-diagram-edge-group[data-edge-id]'))
            .map((g) => g.getAttribute('data-edge-id'))
            .sort();
        expect(expandedDomIDs).toEqual(expandedScene.Edges.map((e) => e.ID).sort());
        for (const sceneEdge of expandedScene.Edges) {
            const pathEl = host.querySelector<SVGPathElement>(
                `.mj-diagram-edge-group[data-edge-id="${sceneEdge.ID}"] path.mj-diagram-edge-path`,
            );
            expect(pathEl!.getAttribute('d')).toBe(sceneEdge.PathD);
        }

        ctrl.Destroy();
        host.remove();
    });

    it('Cycle 4 F-1: dragging a collapsed group moves hidden nested groups and member nodes together in uncontrolled and controlled modes with one-step undo', () => {
        const buildCollapsedDragDoc = (): DiagramDocument => ({
            ID: 'icf-collapsed-drag',
            Title: 'ICF Collapsed Group Drag',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            GridSize: 20,
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Main', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                {
                    ID: 'g1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'swimlane',
                    Label: 'Outer ICF Phase',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 360, Height: 300 },
                },
                {
                    ID: 'g2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'Nested ICF Group',
                    ParentGroupID: 'g1',
                    Position: { X: 20, Y: 50 },
                    Size: { Width: 260, Height: 140 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Nested Member 1',
                    GroupID: 'g2',
                    Position: { X: 40, Y: 100 },
                    Size: { Width: 160, Height: 60 },
                    Ports: [],
                },
                {
                    ID: 'n2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Direct Member 2',
                    GroupID: 'g1',
                    Position: { X: 20, Y: 220 },
                    Size: { Width: 160, Height: 60 },
                    Ports: [],
                },
                {
                    ID: 'n-locked-member',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'process',
                    Label: 'Locked Member',
                    GroupID: 'g1',
                    Locked: true,
                    Position: { X: 200, Y: 220 },
                    Size: { Width: 120, Height: 60 },
                    Ports: [],
                },
                {
                    ID: 'n-p2',
                    PageID: 'p2',
                    LayerID: 'l2',
                    Kind: 'process',
                    Label: 'Other Page Node',
                    Position: { X: 60, Y: 60 },
                    Size: { Width: 140, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [],
        });

        // 1. Uncontrolled mode
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: buildCollapsedDragDoc(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        expect(ctrl.ToggleGroupCollapse('g1')).toBe(true);
        expect(host.querySelector('[data-group-id="g2"]')).toBeNull();
        expect(host.querySelector('[data-node-id="n1"]')).toBeNull();
        expect(host.querySelector('[data-node-id="n2"]')).toBeNull();

        const handle = host.querySelector<HTMLElement>('[data-group-drag-handle="g1"]')!;
        handle.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 31, clientX: 50, clientY: 15 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 31, clientX: 550, clientY: 315 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 31, clientX: 550, clientY: 315 }));

        expect(ctrl.Document.Groups.find((g) => g.ID === 'g1')!.Position).toEqual({ X: 500, Y: 300 });
        expect(ctrl.Document.Groups.find((g) => g.ID === 'g2')!.Position).toEqual({ X: 520, Y: 350 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n1')!.Position).toEqual({ X: 540, Y: 400 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n2')!.Position).toEqual({ X: 520, Y: 520 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-locked-member')!.Position).toEqual({ X: 200, Y: 220 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-p2')!.Position).toEqual({ X: 60, Y: 60 });

        // Expanding g1 renders every moved descendant at its shifted coordinates
        expect(ctrl.ToggleGroupCollapse('g1')).toBe(true);
        expect(host.querySelector<HTMLElement>('[data-group-id="g2"]')!.style.left).toBe('520px');
        expect(host.querySelector<HTMLElement>('[data-group-id="g2"]')!.style.top).toBe('350px');
        expect(host.querySelector<HTMLElement>('[data-node-id="n1"]')!.style.left).toBe('540px');
        expect(host.querySelector<HTMLElement>('[data-node-id="n1"]')!.style.top).toBe('400px');
        expect(host.querySelector<HTMLElement>('[data-node-id="n2"]')!.style.left).toBe('520px');
        expect(host.querySelector<HTMLElement>('[data-node-id="n2"]')!.style.top).toBe('520px');

        // Undo expand, then single-step undo of the collapsed drag restores g1, g2, n1, and n2 together
        expect(ctrl.Undo()).toBe(true); // re-collapses g1
        expect(ctrl.Undo()).toBe(true); // single-step undo of collapsed drag
        expect(ctrl.Document.Groups.find((g) => g.ID === 'g1')!.Position).toEqual({ X: 0, Y: 0 });
        expect(ctrl.Document.Groups.find((g) => g.ID === 'g2')!.Position).toEqual({ X: 20, Y: 50 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n1')!.Position).toEqual({ X: 40, Y: 100 });
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n2')!.Position).toEqual({ X: 20, Y: 220 });
        ctrl.Destroy();

        // 2. Controlled mode: AfterGroupMove reports both nested GroupMoves and hidden MemberMoves
        const collapsedDoc = buildCollapsedDragDoc();
        collapsedDoc.Groups[0]!.Collapsed = true;
        const controlled = new MJDiagramCanvasController(host, {
            Document: collapsedDoc,
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        const afterGroupEvents: Array<{
            GroupMoves: Array<{ GroupID: string; To: { X: number; Y: number } }>;
            MemberMoves: Array<{ NodeID: string; To: { X: number; Y: number } }>;
        }> = [];
        controlled.On('AfterGroupMove', (e) => {
            afterGroupEvents.push({
                GroupMoves: e.GroupMoves.map((m) => ({ GroupID: m.GroupID, To: m.To })),
                MemberMoves: e.MemberMoves.map((m) => ({ NodeID: m.NodeID, To: m.To })),
            });
        });

        const cHandle = host.querySelector<HTMLElement>('[data-group-drag-handle="g1"]')!;
        cHandle.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 32, clientX: 50, clientY: 15 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 32, clientX: 550, clientY: 315 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 32, clientX: 550, clientY: 315 }));

        expect(afterGroupEvents).toHaveLength(1);
        expect(afterGroupEvents[0]!.GroupMoves).toEqual([
            { GroupID: 'g1', To: { X: 500, Y: 300 } },
            { GroupID: 'g2', To: { X: 520, Y: 350 } },
        ]);
        expect(afterGroupEvents[0]!.MemberMoves).toEqual([
            { NodeID: 'n1', To: { X: 540, Y: 400 } },
            { NodeID: 'n2', To: { X: 520, Y: 520 } },
        ]);
        // Controlled store did not mutate without host echo
        expect(controlled.Document.Groups.find((g) => g.ID === 'g1')!.Position).toEqual({ X: 0, Y: 0 });
        expect(controlled.Document.Nodes.find((n) => n.ID === 'n1')!.Position).toEqual({ X: 40, Y: 100 });

        controlled.Destroy();
        host.remove();
    });

    it('Cycle 4 F-2: toggles group collapse on click with focus restoration, toggles once on pointerdown+click, and supports Space/Enter group selection', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            AutoFitOnMount: false,
        });
        const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;
        const groupMoveSpy = vi.fn();
        const activatedEvents: Array<{ Kind: string; ID: string }> = [];
        ctrl.On('BeforeGroupMove', groupMoveSpy);
        ctrl.On('ElementActivated', (e) => activatedEvents.push({ Kind: e.Kind, ID: e.ElementID }));

        // 1. Keyboard / screen-reader click on focused collapse button toggles and restores focus
        const btn = host.querySelector<HTMLButtonElement>('[data-group-collapse="grp-inner"]')!;
        btn.focus();
        expect(document.activeElement).toBe(btn);
        btn.click();

        expect(ctrl.Document.Groups.find((g) => g.ID === 'grp-inner')!.Collapsed).toBe(true);
        expect(host.querySelector('[data-node-id="n-editable-1"]')).toBeNull();
        const refreshedBtn = host.querySelector<HTMLButtonElement>('[data-group-collapse="grp-inner"]')!;
        expect(refreshedBtn.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(refreshedBtn);

        // 2. Real pointerdown + pointerup + click sequence toggles exactly once (expands back) without starting a drag
        refreshedBtn.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 41, clientX: 100, clientY: 80 }));
        refreshedBtn.dispatchEvent(createPointerEvent('pointerup', { pointerId: 41, clientX: 100, clientY: 80 }));
        refreshedBtn.click();

        expect(ctrl.Document.Groups.find((g) => g.ID === 'grp-inner')!.Collapsed).toBe(false);
        expect(host.querySelector('[data-node-id="n-editable-1"]')).not.toBeNull();
        expect(groupMoveSpy).not.toHaveBeenCalled();
        const expandedBtn = host.querySelector<HTMLButtonElement>('[data-group-collapse="grp-inner"]')!;
        expect(expandedBtn.getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(expandedBtn);

        // 3. Space on focused group selects the group instead of activating pan mode
        const outerEl = host.querySelector<HTMLElement>('[data-group-id="grp-outer"]')!;
        outerEl.focus();
        outerEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        expect(ctrl.Selection.GroupIDs).toEqual(['grp-outer']);
        expect(outerEl.getAttribute('aria-pressed')).toBe('true');
        expect(stage.classList.contains('mj-diagram-stage--pan')).toBe(false);

        // 4. Shift+Space on a second focused group adds to group selection
        const innerEl = host.querySelector<HTMLElement>('[data-group-id="grp-inner"]')!;
        innerEl.focus();
        innerEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
        expect(ctrl.Selection.GroupIDs).toEqual(['grp-outer', 'grp-inner']);

        // 5. Enter on focused group selects and activates the group
        outerEl.focus();
        outerEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(ctrl.Selection.GroupIDs).toEqual(['grp-outer']);
        expect(activatedEvents).toEqual([{ Kind: 'group', ID: 'grp-outer' }]);

        ctrl.Destroy();
        host.remove();
    });

    it('Cycle 4 F-4: restores annotation DOM position when drag is not committed in controlled mode or when canceled', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);

        // 1. Controlled mode with no host echo
        const controlled = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        const opsSpy = vi.fn();
        controlled.On('OperationsRequested', opsSpy);
        const annModelPos = { ...controlled.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position };
        const annEl = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;

        annEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 51, clientX: 410, clientY: 350 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 51, clientX: 610, clientY: 450 }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        // Live drag moved the DOM element ahead of release
        expect(annEl.style.left).toBe(`${annModelPos.X + 200}px`);
        expect(annEl.style.top).toBe(`${annModelPos.Y + 100}px`);
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 51, clientX: 610, clientY: 450 }));

        expect(opsSpy).toHaveBeenCalledTimes(1);
        expect(controlled.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(annModelPos);
        const annAfterControlled = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;
        expect(annAfterControlled.style.left).toBe(`${annModelPos.X}px`);
        expect(annAfterControlled.style.top).toBe(`${annModelPos.Y}px`);
        controlled.Destroy();

        // 2. Uncontrolled mode with BeforeDocumentMutation canceled
        const uncontrolled = new MJDiagramCanvasController(host, {
            Document: createIcfAuthoringDocument(),
            Controlled: false,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        uncontrolled.On('BeforeDocumentMutation', (e) => {
            if (e.Reason === 'move-annotations') e.Cancel = true;
        });
        const annEl2 = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;
        annEl2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 52, clientX: 410, clientY: 350 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 52, clientX: 610, clientY: 450 }));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        expect(annEl2.style.left).toBe(`${annModelPos.X + 200}px`);
        expect(annEl2.style.top).toBe(`${annModelPos.Y + 100}px`);
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 52, clientX: 610, clientY: 450 }));

        expect(uncontrolled.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(annModelPos);
        const annAfterCancel = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;
        expect(annAfterCancel.style.left).toBe(`${annModelPos.X}px`);
        expect(annAfterCancel.style.top).toBe(`${annModelPos.Y}px`);

        uncontrolled.Destroy();
        host.remove();
    });

    it('Cycle 4 F-5: renders node badges on the canvas with scene parity across every DiagramShapeKind', () => {
        const allKinds: DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        const doc: DiagramDocument = {
            ID: 'icf-all-badges-parity',
            Title: 'ICF Badge Parity',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Main', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Edges: [],
            Nodes: allKinds.map((Kind, idx) => ({
                ID: `badge-shape-${idx}`,
                PageID: 'p1',
                LayerID: 'l1',
                Kind,
                Label: `ICF ${Kind}`,
                Position: { X: (idx % 5) * 260, Y: Math.floor(idx / 5) * 200 },
                Size: { Width: 220, Height: 160 },
                Ports: [],
                Badges: [
                    { Label: 'Step', Value: String(idx + 1), Tone: 'info' },
                    { Label: 'Path', Value: 'Main', Tone: 'brand' },
                ],
                TargetPageID: Kind === 'page-reference' ? 'p2' : undefined,
                Card: Kind === 'card'
                    ? { Kind: 'EntityView', ViewID: 'icf-v1', EntityName: 'ICF: Members', Display: 'kpi' }
                    : undefined,
            })),
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false });
        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);

        for (let i = 0; i < allKinds.length; i++) {
            const kind = allKinds[i]!;
            const sceneNode = scene.Nodes.find((n) => n.ID === `badge-shape-${i}`)!;
            const domNode = host.querySelector<HTMLElement>(`[data-node-id="badge-shape-${i}"]`)!;
            const domBadgeTexts = Array.from(
                domNode.querySelectorAll<HTMLElement>('.mj-diagram-node-badges > .mj-diagram-badge'),
            ).map((el) => el.textContent);

            expect(sceneNode.Badges.length, `scene badges for ${kind}`).toBe(2);
            expect(domBadgeTexts, `DOM badges for ${kind}`).toEqual(sceneNode.Badges.map((b) => b.Text));
        }

        // Preset workflow conversion (start-end, decision, database, process) displays its badges on the canvas
        const presetDoc = DeclarativeSpecToDiagramDocument({
            kind: 'workflow',
            title: 'ICF Badge Preset Workflow',
            lanes: [{ id: 'main', label: 'ICF Triage' }],
            nodes: [
                { id: 'start', label: 'Start', kind: 'start', lane: 'main', step: '1' },
                { id: 'check', label: 'Valid?', kind: 'decision', lane: 'main', step: '2' },
                { id: 'db', label: 'Archive', kind: 'database', lane: 'main', step: '3' },
                { id: 'proc', label: 'Publish', kind: 'task', lane: 'main', step: '4' },
            ],
            edges: [
                { from: 'start', to: 'check' },
                { from: 'check', to: 'db', label: 'Yes', role: 'emphasis' },
                { from: 'db', to: 'proc' },
            ],
        });
        const presetHost = document.createElement('div');
        document.body.appendChild(presetHost);
        const presetCtrl = new MJDiagramCanvasController(presetHost, { Document: presetDoc, AutoFitOnMount: false });
        const presetScene = BuildDiagramScene(presetDoc, presetDoc.Pages![0]!.ID, LIGHT_DIAGRAM_THEME);
        for (const sNode of presetScene.Nodes) {
            const dNode = presetHost.querySelector<HTMLElement>(`[data-node-id="${sNode.ID}"]`)!;
            const dBadges = Array.from(
                dNode.querySelectorAll<HTMLElement>('.mj-diagram-node-badges > .mj-diagram-badge'),
            ).map((el) => el.textContent);
            expect(dBadges.length, `preset node ${sNode.ID} (${sNode.Kind}) badges`).toBeGreaterThanOrEqual(sNode.Badges.length);
            for (const sceneBadge of sNode.Badges) {
                expect(dBadges).toContain(sceneBadge.Text);
            }
        }
        presetCtrl.Destroy();
        presetHost.remove();

        ctrl.Destroy();
        host.remove();
    });

    it('Cycle 4 F-6: moves all unlocked nodes and annotations together on arrow-key nudge and mixed pointer drag in a single undo step', () => {
        const buildMixedDoc = (): DiagramDocument => {
            const base = createIcfAuthoringDocument();
            base.Nodes.push({
                ID: 'n-indiv-locked',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'process',
                Label: 'Individually Locked Node',
                Locked: true,
                Position: { X: 880, Y: 120 },
                Size: { Width: 160, Height: 72 },
                Ports: [],
            });
            base.Annotations!.push({
                ID: 'ann-indiv-locked',
                PageID: 'page-1',
                LayerID: 'layer-p1-main',
                Kind: 'sticky',
                Text: 'Individually Locked Note',
                Locked: true,
                Position: { X: 880, Y: 340 },
                Size: { Width: 160, Height: 80 },
            });
            return base;
        };

        const host = document.createElement('div');
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: buildMixedDoc(),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        const root = host.querySelector<HTMLElement>('.mj-diagram-root')!;

        // 1. Mixed selection arrow-key nudge moves both unlocked node and unlocked annotation in one undo step
        expect(
            ctrl.Select({
                NodeIDs: ['n-editable-1', 'n-indiv-locked'],
                AnnotationIDs: ['ann-sticky', 'ann-indiv-locked'],
            }),
        ).toBe(true);
        const nodeStart = { ...ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position };
        const annStart = { ...ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position };

        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual({ X: nodeStart.X + 4, Y: nodeStart.Y });
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual({ X: annStart.X + 4, Y: annStart.Y });
        // Individually locked elements stay fixed
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-indiv-locked')!.Position).toEqual({ X: 880, Y: 120 });
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-indiv-locked')!.Position).toEqual({ X: 880, Y: 340 });

        // Single undo restores both node and annotation together
        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual(nodeStart);
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(annStart);

        // 2. Mixed pointer drag initiated on a node moves both node and annotation by identical delta in one undo step
        expect(ctrl.Select({ NodeIDs: ['n-editable-1'], AnnotationIDs: ['ann-sticky'] })).toBe(true);
        const nodeEl = host.querySelector<HTMLElement>('[data-node-id="n-editable-1"]')!;
        nodeEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 61, clientX: 100, clientY: 150 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 61, clientX: 200, clientY: 210 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 61, clientX: 200, clientY: 210 }));

        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual({ X: nodeStart.X + 100, Y: nodeStart.Y + 60 });
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual({ X: annStart.X + 100, Y: annStart.Y + 60 });
        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual(nodeStart);
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(annStart);

        // 3. Mixed pointer drag initiated on an annotation also moves both node and annotation in one undo step
        expect(ctrl.Select({ NodeIDs: ['n-editable-1'], AnnotationIDs: ['ann-sticky'] })).toBe(true);
        const annEl = host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!;
        annEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 62, clientX: 410, clientY: 350 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 62, clientX: 490, clientY: 390 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 62, clientX: 490, clientY: 390 }));

        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual({ X: nodeStart.X + 80, Y: nodeStart.Y + 40 });
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual({ X: annStart.X + 80, Y: annStart.Y + 40 });
        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.Document.Nodes.find((n) => n.ID === 'n-editable-1')!.Position).toEqual(nodeStart);
        expect(ctrl.Document.Annotations!.find((a) => a.ID === 'ann-sticky')!.Position).toEqual(annStart);

        ctrl.Destroy();

        // 4. Controlled mixed drag emits one move_elements op with both NodePositions and AnnotationPositions and reverts DOM when unacknowledged
        const controlled = new MJDiagramCanvasController(host, {
            Document: buildMixedDoc(),
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        const capturedOps: DiagramOperation[] = [];
        controlled.On('OperationsRequested', (e) => capturedOps.push(...e.Operations));
        expect(controlled.Select({ NodeIDs: ['n-editable-1'], AnnotationIDs: ['ann-sticky'] })).toBe(true);

        const cNodeEl = host.querySelector<HTMLElement>('[data-node-id="n-editable-1"]')!;
        cNodeEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 63, clientX: 100, clientY: 150 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 63, clientX: 180, clientY: 200 }));
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 63, clientX: 180, clientY: 200 }));

        expect(capturedOps).toEqual([
            {
                Type: 'move_elements',
                NodePositions: { 'n-editable-1': { X: nodeStart.X + 80, Y: nodeStart.Y + 50 } },
                AnnotationPositions: { 'ann-sticky': { X: annStart.X + 80, Y: annStart.Y + 50 } },
            },
        ]);
        expect(host.querySelector<HTMLElement>('[data-node-id="n-editable-1"]')!.style.left).toBe(`${nodeStart.X}px`);
        expect(host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!.style.left).toBe(`${annStart.X}px`);

        // 5. pointercancel mid-mixed-drag restores both node and annotation DOM/model cleanly
        cNodeEl.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 64, clientX: 100, clientY: 150 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 64, clientX: 250, clientY: 250 }));
        window.dispatchEvent(createPointerEvent('pointercancel', { pointerId: 64, clientX: 250, clientY: 250 }));
        expect(host.querySelector<HTMLElement>('[data-node-id="n-editable-1"]')!.style.left).toBe(`${nodeStart.X}px`);
        expect(host.querySelector<HTMLElement>('[data-annotation-id="ann-sticky"]')!.style.left).toBe(`${annStart.X}px`);

        controlled.Destroy();
        host.remove();
    });

    it("invalidates node and annotation card slots on renderer swap, removal, and card retarget without leaking IDs to DOM", () => {
        for (const controlled of [false, true]) {
            const host = document.createElement("div");
            document.body.appendChild(host);
            const buildCardDoc = (viewId: string): DiagramDocument => ({
                SchemaVersion: 2,
                ID: "doc-card-invalidation",
                Title: "Card Invalidation",
                Pages: [{ ID: "page-1", Name: "Page 1", Order: 0 }],
                Layers: [{ ID: "layer-1", PageID: "page-1", Name: "Default", Visible: true, Locked: false, Order: 0 }],
                Groups: [],
                Nodes: [
                    {
                        ID: "card-node",
                        Kind: "card",
                        Label: "ICF Entries KPI",
                        Position: { X: 80, Y: 80 },
                        Size: { Width: 220, Height: 120 },
                        Card: { Kind: "EntityView", ViewID: viewId, EntityName: "ICF Entries", ValueField: "Score", Display: "kpi" },
                    },
                ],
                Edges: [],
                Annotations: [
                    {
                        ID: "card-ann",
                        Kind: "callout",
                        PageID: "page-1",
                        LayerID: "layer-1",
                        Text: "ICF Audit KPI",
                        Position: { X: 360, Y: 80 },
                        Size: { Width: 220, Height: 120 },
                        Tone: "info",
                        Card: { Kind: "EntityView", ViewID: viewId, EntityName: "ICF Entries", ValueField: "Score", Display: "kpi" },
                    },
                ],
            });

            let renderCount = 0;
            const initialRenderer = (container: HTMLElement) => {
                renderCount++;
                container.textContent = "SENSITIVE 42";
            };
            const swappedRenderer = (container: HTMLElement, ctx: { OwnerID: string; OwnerKind: string }) => {
                renderCount++;
                container.textContent = "REDACTED:" + ctx.OwnerKind + ":" + ctx.OwnerID + ":" + renderCount;
            };

            const ctrl = new MJDiagramCanvasController(host, {
                Document: buildCardDoc("view-icf-1"),
                Controlled: controlled,
                AutoFitOnMount: false,
                ShowGrid: false,
                RenderCardSlot: initialRenderer,
            });

            const nodeSlotText = () => host.querySelector<HTMLElement>("[data-node-id='card-node'] [data-card-slot]")?.textContent ?? "";
            const annSlotText = () => host.querySelector<HTMLElement>("[data-annotation-id='card-ann'] [data-card-slot]")?.textContent ?? "";

            expect(nodeSlotText()).toContain("SENSITIVE 42");
            expect(annSlotText()).toContain("SENSITIVE 42");
            expect(host.innerHTML).not.toContain("view-icf-1");

            // 1. Swap RenderCardSlot -> must re-render both node and annotation slots
            ctrl.UpdateOptions({ RenderCardSlot: swappedRenderer });
            expect(nodeSlotText()).toContain("REDACTED:node:card-node:");
            expect(annSlotText()).toContain("REDACTED:annotation:card-ann:");
            const countBeforeRetarget = renderCount;

            // 2. Retarget ViewID via SetDocument -> must re-invoke renderer without leaking raw ViewID into DOM
            ctrl.SetDocument(buildCardDoc("view-icf-2"));
            expect(renderCount).toBe(countBeforeRetarget + 2);
            expect(host.innerHTML).not.toContain("view-icf-2");
            const nodeEl = host.querySelector<HTMLElement>("[data-node-id='card-node']")!;
            const annEl = host.querySelector<HTMLElement>("[data-annotation-id='card-ann']")!;
            expect(nodeEl.dataset["bodySig"]).toBeUndefined();
            expect(annEl.dataset["annSig"]).toBeUndefined();

            // 3. Remove RenderCardSlot -> must clear host content and restore Restricted card placeholder
            ctrl.UpdateOptions({ RenderCardSlot: undefined });
            expect(nodeSlotText()).not.toContain("SENSITIVE 42");
            expect(nodeSlotText()).not.toContain("REDACTED");
            expect(nodeSlotText()).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
            expect(annSlotText()).not.toContain("SENSITIVE 42");
            expect(annSlotText()).not.toContain("REDACTED");
            expect(annSlotText()).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);

            ctrl.Destroy();
            host.remove();
        }
    });

    it("prunes hidden member nodes from selection when collapsing a group so Delete cannot remove hidden shapes", () => {
        const makeCollapseDoc = (collapsed = false): DiagramDocument => ({
            SchemaVersion: 2,
            ID: "doc-collapse-selection",
            Title: "Collapse Selection Safety",
            Pages: [{ ID: "p1", Name: "Main", Order: 0 }],
            Layers: [{ ID: "l1", PageID: "p1", Name: "Default", Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: "g-phase",
                    PageID: "p1",
                    LayerID: "l1",
                    Kind: "group",
                    Label: "Phase 1",
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 360, Height: 240 },
                    Collapsed: collapsed,
                },
                {
                    ID: "g-nested",
                    PageID: "p1",
                    LayerID: "l1",
                    Kind: "group",
                    ParentGroupID: "g-phase",
                    Label: "Sub-phase",
                    Position: { X: 60, Y: 90 },
                    Size: { Width: 300, Height: 160 },
                    Collapsed: false,
                },
            ],
            Nodes: [
                {
                    ID: "n-child",
                    PageID: "p1",
                    LayerID: "l1",
                    Kind: "process",
                    Label: "Hidden Child",
                    GroupID: "g-nested",
                    Position: { X: 80, Y: 140 },
                    Size: { Width: 120, Height: 60 },
                    Ports: [],
                },
                {
                    ID: "n-sibling",
                    PageID: "p1",
                    LayerID: "l1",
                    Kind: "process",
                    Label: "Hidden Sibling",
                    GroupID: "g-nested",
                    Position: { X: 220, Y: 140 },
                    Size: { Width: 120, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [
                {
                    ID: "e-internal",
                    PageID: "p1",
                    LayerID: "l1",
                    SourceNodeID: "n-child",
                    TargetNodeID: "n-sibling",
                },
            ],
        });

        // 1. Uncontrolled ToggleGroupCollapse, Undo, select child, Redo -> hidden child pruned and protected from Delete
        const host = document.createElement("div");
        document.body.appendChild(host);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: makeCollapseDoc(false),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        expect(ctrl.Select({ NodeIDs: ["n-child"], GroupIDs: ["g-nested"], EdgeIDs: ["e-internal"] })).toBe(true);
        expect(ctrl.ToggleGroupCollapse("g-phase")).toBe(true);
        expect(ctrl.Selection.NodeIDs).toEqual([]);
        expect(ctrl.Selection.GroupIDs).toEqual([]);
        expect(ctrl.Selection.EdgeIDs).toEqual([]);
        expect(ctrl.DeleteSelected()).toBe(false);
        expect(ctrl.Document.Nodes.some((n) => n.ID === "n-child")).toBe(true);

        // Undo -> re-select n-child -> Redo collapses g-phase again -> selection pruned before DeleteSelected
        expect(ctrl.Undo()).toBe(true);
        expect(ctrl.Select({ NodeIDs: ["n-child"] })).toBe(true);
        expect(ctrl.Selection.NodeIDs).toEqual(["n-child"]);
        expect(ctrl.Redo()).toBe(true);
        expect(ctrl.Selection.NodeIDs).toEqual([]);
        expect(ctrl.DeleteSelected()).toBe(false);
        expect(ctrl.Document.Nodes.some((n) => n.ID === "n-child")).toBe(true);

        // Programmatic Select of a hidden collapsed member is also pruned
        expect(ctrl.Select({ NodeIDs: ["n-child"] })).toBe(true);
        expect(ctrl.Selection.NodeIDs).toEqual([]);
        ctrl.Destroy();

        // 2. Controlled mode with asynchronous host echo: SetDocument(proposed) prunes selection so DeleteSelected emits no intent
        const controlled = new MJDiagramCanvasController(host, {
            Document: makeCollapseDoc(false),
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        let proposedCollapsed: DiagramDocument | null = null;
        let deleteIntents = 0;
        controlled.On("OperationsRequested", (e) => {
            proposedCollapsed = e.ProposedDocument;
        });
        controlled.On("BeforeDelete", () => {
            deleteIntents++;
        });
        expect(controlled.Select({ NodeIDs: ["n-child"], GroupIDs: ["g-nested"], EdgeIDs: ["e-internal"] })).toBe(true);
        expect(controlled.ToggleGroupCollapse("g-phase")).toBe(true);
        expect(proposedCollapsed).not.toBeNull();
        // Asynchronous host echo adopts collapsed document
        controlled.SetDocument(proposedCollapsed!, { PreserveHistory: true });
        expect(controlled.Selection.NodeIDs).toEqual([]);
        expect(controlled.Selection.GroupIDs).toEqual([]);
        expect(controlled.Selection.EdgeIDs).toEqual([]);
        expect(controlled.DeleteSelected()).toBe(false);
        expect(deleteIntents).toBe(0);
        controlled.Destroy();

        // 3. Direct DispatchOperations update_group Collapsed:true prunes hidden child before DeleteSelected
        const direct = new MJDiagramCanvasController(host, {
            Document: makeCollapseDoc(false),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        expect(direct.Select({ NodeIDs: ["n-child"] })).toBe(true);
        const dispatchRes = direct.DispatchOperations(
            [{ Type: "update_group", GroupID: "g-phase", Changes: { Collapsed: true } }],
            "direct-collapse",
        );
        expect(dispatchRes.Success).toBe(true);
        expect(direct.Selection.NodeIDs).toEqual([]);
        expect(direct.DeleteSelected()).toBe(false);
        expect(direct.Document.Nodes.some((n) => n.ID === "n-child")).toBe(true);
        direct.Destroy();

        // 4. Undo back into a previously collapsed state also prunes selection
        const undoCollapse = new MJDiagramCanvasController(host, {
            Document: makeCollapseDoc(true),
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        expect(undoCollapse.ToggleGroupCollapse("g-phase")).toBe(true); // expand
        expect(undoCollapse.Select({ NodeIDs: ["n-child"] })).toBe(true);
        expect(undoCollapse.Undo()).toBe(true); // back to collapsed
        expect(undoCollapse.Selection.NodeIDs).toEqual([]);
        expect(undoCollapse.DeleteSelected()).toBe(false);
        expect(undoCollapse.Document.Nodes.some((n) => n.ID === "n-child")).toBe(true);
        undoCollapse.Destroy();

        host.remove();
    });

    it("F-2: positions SVG-backed stencil and annotation content boxes from ComputeShapeContentBoxes and separates multi-path SVG roles", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: "icf-f2-stencil-boxes",
            Title: "ICF Stencil Geometry Parity",
            Pages: [
                { ID: "p1", Name: "Main", Order: 0 },
                { ID: "p2", Name: "Details", Order: 1 },
            ],
            Layers: [
                { ID: "l1", PageID: "p1", Name: "Main", Order: 0, Visible: true, Locked: false },
                { ID: "l2", PageID: "p2", Name: "Main", Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Edges: [],
            Nodes: [
                { ID: "n-lifeline", PageID: "p1", LayerID: "l1", Kind: "lifeline", Label: "Claire Dubois", Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 220 }, Ports: [] },
                { ID: "n-table", PageID: "p1", LayerID: "l1", Kind: "table", Label: "ICF: Entries", Position: { X: 220, Y: 20 }, Size: { Width: 220, Height: 140 }, Ports: [], Badges: [{ Label: "Rows", Value: "12", Tone: "info" }] },
                { ID: "n-card", PageID: "p1", LayerID: "l1", Kind: "card", Label: "ICF Retention KPI", Position: { X: 460, Y: 20 }, Size: { Width: 220, Height: 140 }, Ports: [], Badges: [{ Label: "Safe", Value: "Masked", Tone: "neutral" }], Card: { Kind: "EntityView", ViewID: "icf-v1", EntityName: "ICF: Members", Display: "kpi" } },
                { ID: "n-actor", PageID: "p1", LayerID: "l1", Kind: "actor", Label: "Jury Chair", Position: { X: 700, Y: 20 }, Size: { Width: 120, Height: 128 }, Ports: [] },
                { ID: "n-decision", PageID: "p1", LayerID: "l1", Kind: "decision", Label: "Aging Valid?", Position: { X: 20, Y: 260 }, Size: { Width: 180, Height: 110 }, Ports: [] },
                { ID: "n-database", PageID: "p1", LayerID: "l1", Kind: "database", Label: "Cellar Ledger", Position: { X: 220, Y: 260 }, Size: { Width: 180, Height: 100 }, Ports: [] },
                { ID: "n-note", PageID: "p1", LayerID: "l1", Kind: "note", Label: "Affinage Rule", Position: { X: 420, Y: 260 }, Size: { Width: 180, Height: 96 }, Ports: [] },
                { ID: "n-callout", PageID: "p1", LayerID: "l1", Kind: "callout", Label: "Audit Flag", Position: { X: 620, Y: 260 }, Size: { Width: 180, Height: 100 }, Ports: [] },
                { ID: "n-page-ref", PageID: "p1", LayerID: "l1", Kind: "page-reference", Label: "Jury Escalation", TargetPageID: "p2", Position: { X: 820, Y: 260 }, Size: { Width: 160, Height: 100 }, Ports: [] },
            ],
            Annotations: [
                { ID: "a-sticky", PageID: "p1", LayerID: "l1", Kind: "sticky", Text: "Verify Époisses log", Tone: "warning", Position: { X: 20, Y: 400 }, Size: { Width: 220, Height: 110 } },
                { ID: "a-callout", PageID: "p1", LayerID: "l1", Kind: "callout", Text: "Blind jury callout", Tone: "info", Position: { X: 260, Y: 400 }, Size: { Width: 220, Height: 110 }, Card: { Kind: "EntityView", ViewID: "icf-v2", EntityName: "ICF: Scores", Display: "summary" } },
            ],
        };

        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false, ShowGrid: false });
        for (const node of doc.Nodes) {
            const localRect = { X: 0, Y: 0, Width: node.Size.Width, Height: node.Size.Height };
            const { TextBox, CardSlotBox } = ComputeShapeContentBoxes(node.Kind, localRect, Boolean(node.Card));
            const el = host.querySelector<HTMLElement>(`[data-node-id="${node.ID}"]`)!;
            const content = el.querySelector<HTMLElement>(".mj-diagram-stencil-content")!;
            expect(content.classList.contains("mj-diagram-stencil-content--positioned"), node.Kind).toBe(true);
            expect(content.style.left, `${node.Kind} left`).toBe(`${TextBox.X}px`);
            expect(content.style.top, `${node.Kind} top`).toBe(`${TextBox.Y}px`);
            expect(content.style.width, `${node.Kind} width`).toBe(`${TextBox.Width}px`);
            expect(content.style.height, `${node.Kind} height`).toBe(`${TextBox.Height}px`);

            if (node.Kind === "card") {
                const body = el.querySelector<HTMLElement>(".mj-diagram-stencil-body")!;
                expect(body.style.top).toBe(`${CardSlotBox!.Y}px`);
                expect(body.querySelector("[data-card-slot]")).not.toBeNull();
                expect(body.querySelector(".mj-diagram-node-badges")).not.toBeNull();
                expect(content.querySelector("[data-card-slot]")).toBeNull();
                // Header strip uses dedicated shape-header role (no forced outline stroke)
                expect(el.querySelector(".mj-diagram-stencil-shape-header--card")).not.toBeNull();
            }
            if (node.Kind === "table") {
                const expectedBody = ComputeTableBodyBox(localRect);
                const body = el.querySelector<HTMLElement>(".mj-diagram-stencil-body")!;
                expect(body.style.top).toBe(`${expectedBody.Y}px`);
                expect(body.querySelector(".mj-diagram-node-badges")).not.toBeNull();
                expect(el.querySelector(".mj-diagram-stencil-shape-header--table")).not.toBeNull();
                expect(el.querySelector(".mj-diagram-stencil-shape-stroke--table")).not.toBeNull();
            }
            if (node.Kind === "actor") {
                expect(el.querySelectorAll(".mj-diagram-stencil-shape-stroke--actor").length).toBe(2);
                expect(el.querySelector(".mj-diagram-stencil-shape-fill--actor")).toBeNull();
            }
        }

        // Annotations also position content from ComputeShapeContentBoxes and separate callout card slots
        const stickyEl = host.querySelector<HTMLElement>('[data-annotation-id="a-sticky"]')!;
        const stickyBox = ComputeShapeContentBoxes("sticky", { X: 0, Y: 0, Width: 220, Height: 110 }, false).TextBox;
        const stickyContent = stickyEl.querySelector<HTMLElement>(".mj-diagram-annotation-content")!;
        expect(stickyContent.style.top).toBe(`${stickyBox.Y}px`);
        expect(stickyContent.style.height).toBe(`${stickyBox.Height}px`);
        expect(stickyEl.querySelector(".mj-diagram-stencil-shape-stroke--sticky")).not.toBeNull();

        const calloutEl = host.querySelector<HTMLElement>('[data-annotation-id="a-callout"]')!;
        const calloutBoxes = ComputeShapeContentBoxes("callout", { X: 0, Y: 0, Width: 220, Height: 110 }, true);
        expect(calloutEl.querySelector<HTMLElement>(".mj-diagram-annotation-content")!.style.height).toBe(`${calloutBoxes.TextBox.Height}px`);
        expect(calloutEl.querySelector<HTMLElement>(".mj-diagram-stencil-body")!.style.top).toBe(`${calloutBoxes.CardSlotBox!.Y}px`);

        ctrl.Destroy();
        host.remove();
    });

    it("F-4: derives DOM z-index and stacking order from DiagramPaintComparator across multiple layers for nodes, groups, and annotations", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const buildLayeredDoc = (backOrder: number, frontOrder: number): DiagramDocument => ({
            SchemaVersion: 2,
            ID: "icf-f4-layer-stacking",
            Title: "ICF Multi-Layer Stacking Parity",
            Pages: [{ ID: "p1", Name: "Main", Order: 0 }],
            Layers: [
                { ID: "l-back", PageID: "p1", Name: "Back", Order: backOrder, Visible: true, Locked: false },
                { ID: "l-front", PageID: "p1", Name: "Front", Order: frontOrder, Visible: true, Locked: false },
            ],
            Groups: [
                { ID: "g-back", PageID: "p1", LayerID: "l-back", ZIndex: 5, Kind: "group", Label: "Back Group", Position: { X: 20, Y: 20 }, Size: { Width: 280, Height: 200 } },
                { ID: "g-front", PageID: "p1", LayerID: "l-front", ZIndex: 0, Kind: "group", Label: "Front Group", Position: { X: 40, Y: 40 }, Size: { Width: 280, Height: 200 } },
            ],
            Nodes: [
                { ID: "n-back", PageID: "p1", LayerID: "l-back", ZIndex: 5, Kind: "process", Label: "Back Node (Z=5)", Position: { X: 80, Y: 80 }, Size: { Width: 180, Height: 80 }, Ports: [] },
                { ID: "n-front", PageID: "p1", LayerID: "l-front", ZIndex: 0, Kind: "process", Label: "Front Node (Z=0)", Position: { X: 100, Y: 90 }, Size: { Width: 180, Height: 80 }, Ports: [] },
            ],
            Edges: [],
            Annotations: [
                { ID: "a-back", PageID: "p1", LayerID: "l-back", ZIndex: 5, Kind: "sticky", Text: "Back Sticky (Z=5)", Position: { X: 360, Y: 80 }, Size: { Width: 180, Height: 90 } },
                { ID: "a-front", PageID: "p1", LayerID: "l-front", ZIndex: 0, Kind: "callout", Text: "Front Callout (Z=0)", Tone: "info", Position: { X: 380, Y: 90 }, Size: { Width: 180, Height: 90 } },
            ],
        });

        const doc = buildLayeredDoc(0, 1);
        const ctrl = new MJDiagramCanvasController(host, { Document: doc, AutoFitOnMount: false, ShowGrid: false });
        const scene = BuildDiagramScene(doc, "p1", LIGHT_DIAGRAM_THEME);

        // Verify scene paint order puts l-back before l-front despite ZIndex 5 > 0
        const sceneNodeOrder = scene.PaintOrder.filter((p) => p.Kind === "node").map((p) => p.ID);
        const sceneGroupOrder = scene.PaintOrder.filter((p) => p.Kind === "group").map((p) => p.ID);
        const sceneAnnOrder = scene.PaintOrder.filter((p) => p.Kind === "annotation").map((p) => p.ID);
        expect(sceneNodeOrder).toEqual(["n-back", "n-front"]);
        expect(sceneGroupOrder).toEqual(["g-back", "g-front"]);
        expect(sceneAnnOrder).toEqual(["a-back", "a-front"]);

        // DOM order AND CSS z-index must match BuildDiagramScene (front on top of back)
        const domNodes = Array.from(host.querySelectorAll<HTMLElement>(".mj-diagram-nodes-layer > .mj-diagram-node"));
        const domGroups = Array.from(host.querySelectorAll<HTMLElement>(".mj-diagram-groups-layer > .mj-diagram-group"));
        const domAnns = Array.from(host.querySelectorAll<HTMLElement>(".mj-diagram-annotations-layer > .mj-diagram-annotation"));
        expect(domNodes.map((el) => el.dataset["nodeId"])).toEqual(sceneNodeOrder);
        expect(domGroups.map((el) => el.dataset["groupId"])).toEqual(sceneGroupOrder);
        expect(domAnns.map((el) => el.dataset["annotationId"])).toEqual(sceneAnnOrder);
        expect(Number(domNodes[1]!.style.zIndex)).toBeGreaterThan(Number(domNodes[0]!.style.zIndex));
        expect(Number(domGroups[1]!.style.zIndex)).toBeGreaterThan(Number(domGroups[0]!.style.zIndex));
        expect(Number(domAnns[1]!.style.zIndex)).toBeGreaterThan(Number(domAnns[0]!.style.zIndex));

        // Flip layer order (l-front Order 0, l-back Order 1): DOM stacking reverses in exact lockstep with scene
        const flipped = buildLayeredDoc(1, 0);
        ctrl.SetDocument(flipped);
        const flippedScene = BuildDiagramScene(flipped, "p1", LIGHT_DIAGRAM_THEME);
        const flippedDomNodes = Array.from(host.querySelectorAll<HTMLElement>(".mj-diagram-nodes-layer > .mj-diagram-node"));
        expect(flippedDomNodes.map((el) => el.dataset["nodeId"])).toEqual(
            flippedScene.PaintOrder.filter((p) => p.Kind === "node").map((p) => p.ID),
        );
        expect(Number(flippedDomNodes[1]!.style.zIndex)).toBeGreaterThan(Number(flippedDomNodes[0]!.style.zIndex));

        ctrl.Destroy();
        host.remove();
    });

    it("F-5: DispatchOperations does not overwrite a document replaced or locked by an OperationsRequested listener", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const baseDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: "icf-f5-host-override",
            Title: "Initial Title",
            Pages: [{ ID: "p1", Name: "Main", Order: 0 }],
            Layers: [{ ID: "l1", PageID: "p1", Name: "Main", Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: "n1", PageID: "p1", LayerID: "l1", Kind: "process", Label: "Intake", Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 70 }, Ports: [] }],
            Edges: [],
        };

        // 1. Uncontrolled: OperationsRequested listener calls SetDocument -> host document wins, candidate is not applied
        const ctrl = new MJDiagramCanvasController(host, { Document: baseDoc, AutoFitOnMount: false, ShowGrid: false });
        const docChangedReasons: string[] = [];
        ctrl.On("DocumentChanged", (e) => docChangedReasons.push(e.Reason));
        ctrl.On("OperationsRequested", () => {
            ctrl.SetDocument({ ...baseDoc, Title: "HOST EDIT" });
        });
        const res = ctrl.DispatchOperations([{ Type: "update_document", Changes: { Title: "stale-title" } }], "rename");
        expect(res.Success).toBe(false);
        expect(ctrl.Document.Title).toBe("HOST EDIT");
        expect(docChangedReasons).toEqual([]);
        ctrl.Destroy();

        // 2. Uncontrolled: OperationsRequested listener switches canvas to ReadOnly -> candidate is not applied
        const ctrlRo = new MJDiagramCanvasController(host, { Document: baseDoc, AutoFitOnMount: false, ShowGrid: false });
        ctrlRo.On("OperationsRequested", () => {
            ctrlRo.UpdateOptions({ ReadOnly: true });
        });
        const roRes = ctrlRo.DispatchOperations([{ Type: "update_document", Changes: { Title: "blocked" } }], "rename");
        expect(roRes.Success).toBe(false);
        expect(ctrlRo.Document.Title).toBe("Initial Title");
        ctrlRo.Destroy();

        // 3. Controlled: synchronous host echo in OperationsRequested still succeeds cleanly
        const ctrlSync = new MJDiagramCanvasController(host, {
            Document: baseDoc,
            Controlled: true,
            AutoFitOnMount: false,
            ShowGrid: false,
        });
        ctrlSync.On("OperationsRequested", (e) => {
            ctrlSync.SetDocument(e.ProposedDocument, { PreserveHistory: true });
        });
        const syncRes = ctrlSync.DispatchOperations([{ Type: "update_document", Changes: { Title: "Synced Title" } }], "rename");
        expect(syncRes.Success).toBe(true);
        expect(ctrlSync.Document.Title).toBe("Synced Title");
        ctrlSync.Destroy();

        host.remove();
    });

    it("F-1: anchors lifeline ports to centre X (50%) and places sequence message labels cleanly above message lines in DOM", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const validated = ValidateDeclarativeDiagramSpec({
            kind: "sequence",
            title: "ICF Claire Dubois Sequence DOM",
            participants: [
                { id: "claire", label: "Claire Dubois" },
                { id: "vault", label: "ICF Vault" },
                { id: "jury", label: "Blind Jury" },
            ],
            messages: [
                { from: "claire", to: "vault", label: "Submit Époisses Lot", role: "emphasis" },
                { from: "vault", to: "jury", label: "Assign Blind Code", role: "emphasis" },
                { from: "jury", to: "vault", label: "Return Score Sheet", role: "return" },
            ],
        });
        expect(validated.Valid).toBe(true);
        if (!validated.Valid) throw new Error(JSON.stringify(validated.Diagnostics));

        const doc = DeclarativeSpecToDiagramDocument(validated.Spec);
        const ctrl = new MJDiagramCanvasController(host, {
            Document: doc,
            AutoFitOnMount: false,
            ShowGrid: false,
        });

        // Every sequence lifeline message port handle sits at left: 50% (on the dashed vertical stem)
        for (const node of doc.Nodes) {
            const nodeEl = host.querySelector<HTMLElement>(`.mj-diagram-node[data-node-id="${node.ID}"]`)!;
            const ports = Array.from(nodeEl.querySelectorAll<HTMLElement>(".mj-diagram-port"));
            expect(ports.length).toBeGreaterThan(0);
            for (const portEl of ports) {
                expect(portEl.style.left).toBe("50%");
            }
        }

        // Every DOM SVG edge path spans lifeline centre to lifeline centre, and its label pill sits strictly above the line
        const routes = ComputeDiagramRoutes(doc);
        const nodeById = new Map(doc.Nodes.map((n) => [n.ID, n]));
        for (const edge of doc.Edges) {
            const route = routes.Get(edge.ID)!;
            const src = nodeById.get(edge.SourceNodeID)!;
            const tgt = nodeById.get(edge.TargetNodeID)!;
            const pathEl = host.querySelector<SVGPathElement>(
                `.mj-diagram-edge-group[data-edge-id="${edge.ID}"] > path.mj-diagram-edge-path`,
            )!;
            expect(pathEl.getAttribute("d")).toBe(route.PathD);
            expect(route.Points[0]!.X).toBe(src.Position.X + src.Size.Width / 2);
            expect(route.Points[route.Points.length - 1]!.X).toBe(tgt.Position.X + tgt.Size.Width / 2);

            const labelEl = host.querySelector<HTMLElement>(`.mj-diagram-edge-label[data-edge-id="${edge.ID}"]`)!;
            const labelTop = Number.parseFloat(labelEl.style.top);
            expect(labelTop).toBeLessThan(route.Points[0]!.Y - 14);
        }

        ctrl.Destroy();
        host.remove();
    });

    it("F-3: aligns table/card DOM badge rows to left edge and applies semantic tone text tokens to toned annotations", () => {
        const css = readFileSync(resolve(__dirname, "../../../styles/diagram-canvas.css"), "utf8");
        expect(css).toMatch(/\.mj-diagram-stencil-body\s*\{[^}]*align-items:\s*stretch;/s);
        expect(css).toMatch(/\.mj-diagram-stencil-body\s+\.mj-diagram-node-badges\s*\{[^}]*width:\s*100%;[^}]*justify-content:\s*flex-start;/s);

        const expectedToneTokens: ReadonlyArray<readonly [string, string]> = [
            ["neutral", "var(--mj-text-secondary)"],
            ["brand", "var(--mj-brand-primary)"],
            ["info", "var(--mj-status-info-text)"],
            ["success", "var(--mj-status-success-text)"],
            ["warning", "var(--mj-status-warning-text)"],
            ["error", "var(--mj-status-error-text)"],
        ];
        for (const [tone, token] of expectedToneTokens) {
            expect(css).toContain(`.mj-diagram-annotation--tone-${tone} .mj-diagram-annotation-text`);
            expect(css).toMatch(
                new RegExp(
                    `\\.mj-diagram-annotation--tone-${tone}\\s+\\.mj-diagram-annotation-text\\s*\\{[^}]*color:\\s*${token.replace(/[()]/g, "\\$&")};`,
                    "s",
                ),
            );
        }
        expect(css).toMatch(
            /\.mj-diagram-annotation--label\s+\.mj-diagram-annotation-text\s*\{\s*color:\s*var\(--mj-text-primary\);/s,
        );
    });
});
