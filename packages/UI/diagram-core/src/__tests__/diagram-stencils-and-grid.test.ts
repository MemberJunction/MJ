// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
    ApplyDiagramOperations,
    BuildDiagramDocumentFromFrozenScene,
    BuildDiagramScene,
    DIAGRAM_SCHEMA_VERSION,
    DIAGRAM_STENCIL_ICONS,
    ExportDiagramToJson,
    GetDiagramStencilIcon,
    ImportDiagramFromJson,
    IsFrozenDiagramSceneEnvelope,
    ResolveDiagramExportTheme,
    type DiagramDocument,
    type DiagramStencilIconKind,
} from '../index.js';
import { DEFAULT_DIAGRAM_STENCILS, MJDiagramCanvasController } from '../dom/index.js';

function createBaseDocument(id: string, showGrid?: boolean): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: id,
        Title: `Diagram ${id}`,
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        ...(showGrid !== undefined ? { ShowGrid: showGrid } : {}),
        Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'n1',
                Kind: 'process',
                Label: 'Step 1',
                Position: { X: 80, Y: 80 },
                Size: { Width: 180, Height: 80 },
                Ports: [],
                PageID: 'p1',
                LayerID: 'l1',
            },
        ],
        Edges: [],
    };
}

function serializeSvgMarkup(svg: SVGSVGElement): string {
    return Array.from(svg.children)
        .map((child) => {
            const attrs = Array.from(child.attributes)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((a) => `${a.name}=${a.value}`)
                .join(';');
            return `${child.tagName.toLowerCase()}[${attrs}]`;
        })
        .join('|');
}

describe('distinct stencil SVG icons & per-document ShowGrid persistence', () => {
    it('defines a unique 16x16 geometric SVG silhouette for every stencil and annotation kind', () => {
        const kinds = Object.keys(DIAGRAM_STENCIL_ICONS) as DiagramStencilIconKind[];
        expect(kinds).toEqual(
            expect.arrayContaining([
                'process',
                'decision',
                'start-end',
                'subprocess',
                'data',
                'database',
                'document',
                'actor',
                'manual-operation',
                'note',
                'sticky',
                'callout',
                'lifeline',
                'table',
                'swimlane',
                'group',
                'label',
            ]),
        );

        const signatures = new Map<string, DiagramStencilIconKind>();
        for (const kind of kinds) {
            const spec = GetDiagramStencilIcon(kind);
            expect(spec.ViewBox).toBe('0 0 16 16');
            expect(spec.Primitives.length).toBeGreaterThan(0);
            const sig = JSON.stringify(spec.Primitives);
            expect(signatures.has(sig), `Duplicate icon geometry for ${kind} and ${signatures.get(sig)}`).toBe(false);
            signatures.set(sig, kind);
        }
    });

    it('renders distinct miniature SVG shape icons for every stencil in L1 MJDiagramCanvasController palette', () => {
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, {
            Document: createBaseDocument('palette-icons-doc'),
            AutoFitOnMount: false,
        });
        try {
            const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('.mj-diagram-palette-item'));
            expect(buttons).toHaveLength(DEFAULT_DIAGRAM_STENCILS.length);

            const renderedSignatures = new Set<string>();
            for (const btn of buttons) {
                const svg = btn.querySelector<SVGSVGElement>('svg');
                expect(svg).not.toBeNull();
                expect(svg!.getAttribute('viewBox')).toBe('0 0 16 16');
                const sig = serializeSvgMarkup(svg!);
                expect(sig.length).toBeGreaterThan(0);
                renderedSignatures.add(sig);
            }
            expect(renderedSignatures.size).toBe(buttons.length);
        } finally {
            ctrl.Destroy();
        }
    });

    it('defaults ShowGrid to true for legacy docs, toggles canvas grid via update_document, round-trips JSON, and stays independent per document', () => {
        const docA = createBaseDocument('doc-grid-a');
        const host = document.createElement('div');
        const ctrl = new MJDiagramCanvasController(host, {
            Document: docA,
            AutoFitOnMount: false,
        });
        try {
            const stage = host.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const gridBtn = host.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;

            // Legacy document (ShowGrid omitted) defaults cleanly to grid ON
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(stage.getAttribute('data-show-grid')).toBe('true');
            expect(gridBtn.getAttribute('aria-pressed')).toBe('true');
            expect(gridBtn.title).toBe('Hide grid');

            // Clicking toggle persists ShowGrid: false on Document and hides canvas grid immediately
            gridBtn.click();
            expect(ctrl.Document.ShowGrid).toBe(false);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            expect(stage.getAttribute('data-show-grid')).toBe('false');
            expect(gridBtn.getAttribute('aria-pressed')).toBe('false');
            expect(gridBtn.title).toBe('Show grid');

            // Round-trip through JSON serialization preserves ShowGrid: false
            const serialized = ExportDiagramToJson(ctrl.Document, false);
            const reloaded = ImportDiagramFromJson(serialized);
            expect(reloaded.ShowGrid).toBe(false);

            // Undo restores grid ON; Redo returns to grid OFF
            expect(ctrl.Undo()).toBe(true);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(ctrl.Redo()).toBe(true);
            expect(ctrl.Document.ShowGrid).toBe(false);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

            // Switching to a second diagram with omitted ShowGrid turns grid back ON (independent per doc)
            const docB = createBaseDocument('doc-grid-b');
            ctrl.SetDocument(docB);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(stage.getAttribute('data-show-grid')).toBe('true');

            // Reloading persisted Doc A restores grid OFF
            ctrl.SetDocument(reloaded);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            expect(stage.getAttribute('data-show-grid')).toBe('false');
        } finally {
            ctrl.Destroy();
        }
    });

    it('validates ShowGrid strictly as boolean in JSON import and update_document operations', () => {
        const doc = createBaseDocument('grid-validation');
        const badJson = JSON.stringify({ ...doc, ShowGrid: 'yes' });
        expect(() => ImportDiagramFromJson(badJson)).toThrow();

        const applied = ApplyDiagramOperations(doc, [{ Type: 'update_document', Changes: { ShowGrid: false } }]);
        expect(applied.Success).toBe(true);
        if (applied.Success) {
            expect(applied.Document.ShowGrid).toBe(false);
            const undone = ApplyDiagramOperations(applied.Document, applied.Inverse);
            expect(undone.Success).toBe(true);
            if (undone.Success) {
                expect(undone.Document.ShowGrid).toBeUndefined();
            }
        }
    });

    it('preserves controlled doc switch (H2), host overrides on cancel/undo (H3), stable aria-label (L3), stencil icon swap (L4), and frozen scene ShowGrid (M6)', () => {
        // H2: Controlled host synchronously switches to Doc B with ShowGrid: true inside OperationsRequested
        const hostH2 = document.createElement('div');
        const ctrlH2 = new MJDiagramCanvasController(hostH2, {
            Document: createBaseDocument('doc-h2-a'),
            Controlled: true,
            AutoFitOnMount: false,
        });
        try {
            ctrlH2.On('OperationsRequested', () => {
                ctrlH2.SetDocument(createBaseDocument('doc-h2-b', true));
            });
            const gridBtn = hostH2.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
            expect(gridBtn.getAttribute('aria-label')).toBe('Grid');
            gridBtn.click();
            expect(ctrlH2.Document.ID).toBe('doc-h2-b');
            expect(hostH2.querySelector('.mj-diagram-stage')!.classList.contains('mj-diagram-stage--grid')).toBe(true);
        } finally {
            ctrlH2.Destroy();
        }

        // H3: Explicit host ShowGrid: false survives canceled mutation AND toggle-on -> undo
        const hostH3 = document.createElement('div');
        const ctrlH3 = new MJDiagramCanvasController(hostH3, {
            Document: createBaseDocument('doc-h3'),
            ShowGrid: false,
            AutoFitOnMount: false,
        });
        try {
            const stage = hostH3.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const gridBtn = hostH3.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

            const unsubCancel = ctrlH3.On('BeforeDocumentMutation', (e) => {
                e.Cancel = true;
            });
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            ctrlH3.SetDocument({ ...createBaseDocument('doc-h3'), Title: 'Renamed' });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            unsubCancel();

            // Toggle ON then Undo restores hidden host default
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(ctrlH3.Undo()).toBe(true);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);

            // Round 2 M1: Runtime UpdateOptions({ ShowGrid: false }) still lets user toggle Grid ON then OFF
            ctrlH3.UpdateOptions({ ShowGrid: false });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(gridBtn.getAttribute('aria-pressed')).toBe('true');
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            expect(gridBtn.getAttribute('aria-pressed')).toBe('false');
        } finally {
            ctrlH3.Destroy();
        }

        // Round 2 M2: Local read-only grid toggle does not leak when switching back to ReadOnly: false
        const hostM2 = document.createElement('div');
        const ctrlM2 = new MJDiagramCanvasController(hostM2, {
            Document: createBaseDocument('doc-m2'),
            ReadOnly: true,
            AutoFitOnMount: false,
        });
        try {
            const stage = hostM2.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const gridBtn = hostM2.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            ctrlM2.UpdateOptions({ ReadOnly: false });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
        } finally {
            ctrlM2.Destroy();
        }

        // L4: Reusing stencil ID with a different Kind updates the rendered SVG glyph in place
        const hostL4 = document.createElement('div');
        const ctrlL4 = new MJDiagramCanvasController(hostL4, {
            Document: createBaseDocument('doc-l4'),
            AutoFitOnMount: false,
            Stencils: [
                { ID: 'slot-1', Kind: 'process', Label: 'Step', DefaultLabel: 'Step', DefaultSize: { Width: 180, Height: 80 } },
            ],
        });
        try {
            const btnBefore = hostL4.querySelector<HTMLButtonElement>('.mj-diagram-palette-item')!;
            const svgBefore = serializeSvgMarkup(btnBefore.querySelector<SVGSVGElement>('svg')!);
            ctrlL4.UpdateOptions({
                Stencils: [
                    { ID: 'slot-1', Kind: 'decision', Label: 'Check', DefaultLabel: 'Check', DefaultSize: { Width: 160, Height: 100 } },
                ],
            });
            const btnAfter = hostL4.querySelector<HTMLButtonElement>('.mj-diagram-palette-item')!;
            expect(btnAfter).toBe(btnBefore);
            const svgAfter = serializeSvgMarkup(btnAfter.querySelector<SVGSVGElement>('svg')!);
            expect(svgAfter).not.toBe(svgBefore);
        } finally {
            ctrlL4.Destroy();
        }

        // M6 & Round 2 L3: BuildDiagramScene -> BuildDiagramDocumentFromFrozenScene preserves ShowGrid: false & envelope rejects non-boolean
        const docOff = createBaseDocument('doc-m6', false);
        const scene = BuildDiagramScene(docOff, 'p1', ResolveDiagramExportTheme('light'));
        expect(scene.ShowGrid).toBe(false);
        const frozenDoc = BuildDiagramDocumentFromFrozenScene(scene, 'Frozen M6');
        expect(frozenDoc.ShowGrid).toBe(false);
        expect(
            IsFrozenDiagramSceneEnvelope({
                SceneSchema: 1,
                SourceType: 'Diagram',
                SourceArtifactID: 'a1',
                SourceVersionID: 'v1',
                PageID: 'p1',
                Scene: { ...scene, ShowGrid: 'false' },
            }),
        ).toBe(false);

        // Round 3 M2 + Round 4 M2: Controlled host accepting ShowGrid toggle both synchronously AND asynchronously after UpdateOptions({ ShowGrid: false }) demotes override
        const hostR3M2 = document.createElement('div');
        let controlledDoc: DiagramDocument = createBaseDocument('doc-r3-m2', false);
        const ctrlR3M2 = new MJDiagramCanvasController(hostR3M2, {
            Document: controlledDoc,
            Controlled: true,
            AutoFitOnMount: false,
        });
        try {
            let deferAcceptance = false;
            let deferredDoc: DiagramDocument | null = null;
            ctrlR3M2.On('OperationsRequested', (req) => {
                if (req.ProposedDocument) {
                    if (deferAcceptance) {
                        deferredDoc = req.ProposedDocument;
                    } else {
                        controlledDoc = req.ProposedDocument;
                        ctrlR3M2.SetDocument(controlledDoc);
                    }
                }
            });
            const stage = hostR3M2.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const gridBtn = hostR3M2.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
            ctrlR3M2.UpdateOptions({ ShowGrid: false });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            gridBtn.click();
            expect(controlledDoc.ShowGrid).toBe(true);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(stage.dataset.showGrid).toBe('true');
            expect(gridBtn.getAttribute('aria-pressed')).toBe('true');

            // Deferred (asynchronous) acceptance even after an intervening same-document refresh (Round 5 M2)
            deferAcceptance = true;
            deferredDoc = null;
            ctrlR3M2.UpdateOptions({ ShowGrid: false });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            gridBtn.click();
            expect(deferredDoc).not.toBeNull();
            ctrlR3M2.SetDocument({ ...controlledDoc, Title: 'Intervening Peer Refresh', ShowGrid: false });
            controlledDoc = deferredDoc!;
            ctrlR3M2.SetDocument(controlledDoc);
            expect(controlledDoc.ShowGrid).toBe(true);
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
            expect(stage.dataset.showGrid).toBe('true');
            expect(gridBtn.getAttribute('aria-pressed')).toBe('true');
        } finally {
            ctrlR3M2.Destroy();
        }

        // Round 4 L2: Same-document refresh preserves standalone ReadOnly local grid choice; switching documents resets it
        const hostL2 = document.createElement('div');
        const ctrlL2 = new MJDiagramCanvasController(hostL2, {
            Document: createBaseDocument('doc-r4-l2', true),
            ReadOnly: true,
            AutoFitOnMount: false,
        });
        try {
            const stage = hostL2.querySelector<HTMLElement>('.mj-diagram-stage')!;
            const gridBtn = hostL2.querySelector<HTMLButtonElement>('[data-tool-id="grid"]')!;
            gridBtn.click();
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            ctrlL2.SetDocument({ ...createBaseDocument('doc-r4-l2', true), Title: 'Refreshed' });
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(false);
            ctrlL2.SetDocument(createBaseDocument('doc-r4-l2-other', true));
            expect(stage.classList.contains('mj-diagram-stage--grid')).toBe(true);
        } finally {
            ctrlL2.Destroy();
        }
    });
});
