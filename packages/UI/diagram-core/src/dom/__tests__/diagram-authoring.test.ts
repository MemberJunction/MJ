// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
    BuildDiagramScene,
    LIGHT_DIAGRAM_THEME,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    type DiagramDocument,
    type DiagramShapeKind,
} from '../../index.js';
import { MJDiagramCanvasController } from '../diagram-canvas-controller.js';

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

        // Collapse inner group via collapse button hides member node n-editable-1
        const collapseBtn = innerGrp.querySelector<HTMLButtonElement>('[data-group-collapse="grp-inner"]')!;
        collapseBtn.dispatchEvent(createPointerEvent('pointerdown'));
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
});
