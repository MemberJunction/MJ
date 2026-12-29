import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, query, queryAll, StubEmptyStateComponent } from '@memberjunction/ng-test-utils';
import { DecodeDiagramUtf8, ImportVsdxDiagram } from '@memberjunction/diagram-core/formats';
import type { DiagramCanvas2DContextLike, DiagramCanvasLike } from '@memberjunction/diagram-core/dom';
import { ERDDiagramComponent } from './erd-diagram.component';
import { CreateErdArchivePort, ExportErdDiagram } from '../utils/erd-export';
import type { ERDNode, ERDNodeDragEvent, ERDState } from '../interfaces/erd-types';

/**
 * PR2-S04 DOM & Export Verification Suite for `<mj-erd-diagram>` (§5.5):
 *  - Rich table-field cards (PK/FK badges, column types, +N more expand/collapse)
 *  - Shaded SQL Schema group boxes and crow's-foot cardinality markers
 *  - Interactive minimap, multi-select alignment/distribution, card drag & snap guides
 *  - All exports (.vsdx, .drawio, Mermaid erDiagram, SVG, PNG, JSON)
 *  - Forbidden field omission across rendered DOM cards AND every export format
 */

function createIcfNodesWithForbiddenFields(): ERDNode[] {
    return [
        {
            id: 'icf-members',
            name: 'ICF Member Profiles',
            schemaName: 'icf_membership',
            fields: [
                { id: 'm-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'm-name', name: 'MemberName', type: 'nvarchar(120)', isPrimaryKey: false, allowsNull: false },
                { id: 'm-tier', name: 'GuildTier', type: 'nvarchar(40)', isPrimaryKey: false, allowsNull: true },
                { id: 'm-forbidden-flag', name: 'SecretDuesAmount', type: 'decimal(18,2)', isPrimaryKey: false, isAuthorized: false },
                { id: 'm-forbidden-denied', name: 'RestrictedTaxID', type: 'nvarchar(32)', isPrimaryKey: false },
            ],
            customData: { rows: 1420 },
        },
        {
            id: 'icf-entries',
            name: 'ICF Cup Entries',
            schemaName: 'icf_competitions',
            fields: [
                { id: 'e-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'e-member', name: 'ProducerMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-members', relatedFieldName: 'ID' },
                { id: 'e-steward', name: 'StewardMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'icf-members', relatedFieldName: 'ID' },
                { id: 'e-flight', name: 'FlightCode', type: 'nvarchar(20)', isPrimaryKey: false, allowsNull: false },
            ],
        },
        {
            id: 'icf-reviews',
            name: 'ICF Standards Reviews',
            schemaName: 'icf_committees',
            fields: [
                { id: 'r-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'r-entry', name: 'EntryID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-entries', relatedFieldName: 'ID' },
                { id: 'r-note', name: 'ClaireDuboisSummary', type: 'nvarchar(max)', isPrimaryKey: false, allowsNull: true },
            ],
        },
    ];
}

const DENIED_FIELDS = new Map<string, ReadonlySet<string>>([
    ['icf-members', new Set(['RestrictedTaxID'])],
]);

function renderErd(inputs: Record<string, unknown> = {}) {
    return renderComponentFixture(ERDDiagramComponent, {
        imports: [StubEmptyStateComponent],
        declarations: [ERDDiagramComponent],
        inputs: {
            Nodes: createIcfNodesWithForbiddenFields(),
            DeniedFieldsByEntityId: DENIED_FIELDS,
            HeaderTitle: 'ICF Schema Architecture',
            ...inputs,
        },
    });
}

describe('ERDDiagramComponent Diagram-Core Adoption & Exports (PR2-S04)', () => {
    it('renders shaded SQL Schema boxes, rich PK/FK badges, column types, crow\'s-foot cardinality, and expand/collapse', () => {
        const fixture = renderErd();
        fixture.detectChanges(false);

        // Shaded SQL schema group boxes with headers
        const bands = queryAll(fixture, 'g.erd-band');
        expect(bands.length).toBe(3);
        expect(queryAll(fixture, '.erd-band-header').length).toBe(3);

        // Rich table cards with PK and FK badges and SQL column types
        const pkChips = queryAll(fixture, '.erd-field-chip-pk');
        const fkChips = queryAll(fixture, '.erd-field-chip-fk');
        expect(pkChips.length).toBe(3);
        expect(fkChips.length).toBe(3);
        const typeTexts = queryAll(fixture, '.erd-field-type').map((el) => el.textContent?.trim());
        expect(typeTexts).toContain('uniqueidentifier');

        // Crow's-foot cardinality markers on orthogonal edges
        const edges = queryAll(fixture, 'path.erd-edge');
        expect(edges.length).toBe(3);
        const producerEdge = edges.find((e) => e.getAttribute('data-edge-id')?.includes('ProducerMemberID'))!;
        const stewardEdge = edges.find((e) => e.getAttribute('data-edge-id')?.includes('StewardMemberID'))!;
        expect(producerEdge.getAttribute('data-source-cardinality')).toBe('one-or-many');
        expect(producerEdge.getAttribute('data-target-cardinality')).toBe('one');
        expect(producerEdge.getAttribute('marker-start')).toContain('erd-card-one-or-many');
        expect(producerEdge.getAttribute('marker-end')).toContain('erd-card-one');
        expect(stewardEdge.getAttribute('data-source-cardinality')).toBe('zero-or-many');
        expect(stewardEdge.classList.contains('erd-edge-optional')).toBe(true);

        // Expand "+N more fields" increases card height and reveals authorized non-key columns
        const comp = fixture.componentInstance;
        const beforeHeight = comp.Layout.nodes.find((n) => n.id === 'icf-members')!.height;
        const expandBtn = query(fixture, '[data-testid="erd-node-expand-icf-members"]');
        expect(expandBtn).not.toBeNull();
        expandBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        fixture.detectChanges(false);

        const afterNode = comp.Layout.nodes.find((n) => n.id === 'icf-members')!;
        expect(afterNode.height).toBeGreaterThan(beforeHeight);
        expect(afterNode.visibleFields.map((f) => f.name)).toContain('MemberName');
        expect(afterNode.visibleFields.map((f) => f.name)).toContain('GuildTier');

        // Forbidden fields NEVER appear in expanded DOM cards
        const domText = fixture.nativeElement.textContent ?? '';
        expect(domText).not.toContain('SecretDuesAmount');
        expect(domText).not.toContain('RestrictedTaxID');
    });

    it('toggles interactive minimap powered by diagram-core/dom and supports zoom controls', async () => {
        const fixture = renderErd();
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        expect(query(fixture, '.erd-minimap')).toBeNull();
        comp.ToggleMinimap();
        fixture.detectChanges(false);
        await Promise.resolve();

        const minimap = query(fixture, '.erd-minimap');
        expect(minimap).not.toBeNull();
        expect(minimap?.querySelector('svg.mj-diagram-minimap-svg')).not.toBeNull();
        expect(minimap?.querySelectorAll('.mj-diagram-minimap-node').length).toBe(3);

        // Zoom controls delegate to diagram-core viewport math
        const prevK = comp.transform.k;
        comp.ZoomIn();
        expect(comp.transform.k).toBeGreaterThan(prevK);
        comp.ZoomOut();
        expect(comp.transform.k).toBeCloseTo(prevK, 1);
    });

    it('supports multi-select alignment, distribution, and incremental rerouting with StateChange persistence', () => {
        const fixture = renderErd();
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        const states: ERDState[] = [];
        comp.StateChange.subscribe((s) => states.push(s));

        // Multi-select all 3 nodes via Ctrl+click so OnPush CD renders alignment toolbar
        for (const n of comp.Layout.nodes) {
            comp.OnNodeClick(n, new MouseEvent('click', { ctrlKey: true }));
        }
        fixture.detectChanges(false);
        expect(comp.CanAlignSelection).toBe(true);
        expect(comp.CanDistributeSelection).toBe(true);
        expect(query(fixture, '.erd-align-toolbar')).not.toBeNull();

        // Stagger Y positions via setState then align top
        comp.setState(
            {
                nodePositions: {
                    'icf-members': { x: 60, y: 120 },
                    'icf-entries': { x: 420, y: 260 },
                    'icf-reviews': { x: 900, y: 180 },
                },
            },
            true,
        );
        comp.AlignSelectedNodes('top');
        const alignedYs = comp.Layout.nodes.map((n) => n.y);
        expect(new Set(alignedYs).size).toBe(1);
        expect(alignedYs[0]).toBe(120);

        comp.DistributeSelectedNodes('horizontal');
        const sortedByX = [...comp.Layout.nodes].sort((a, b) => a.x - b.x);
        const gap1 = sortedByX[1]!.x - (sortedByX[0]!.x + sortedByX[0]!.width);
        const gap2 = sortedByX[2]!.x - (sortedByX[1]!.x + sortedByX[1]!.width);
        expect(Math.abs(gap1 - gap2)).toBeLessThanOrEqual(2);
        expect(comp.Layout.routeDiagnostics?.DegradedCount).toBe(0);
        expect(states.length).toBeGreaterThanOrEqual(2);
        expect(Object.keys(states[states.length - 1]!.nodePositions)).toHaveLength(3);
    });

    it('emits snap guides and cancelable NodeDragStart/NodeDragEnd during card dragging', async () => {
        const fixture = renderErd();
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        const member = comp.Layout.nodes.find((n) => n.id === 'icf-members')!;
        const entry = comp.Layout.nodes.find((n) => n.id === 'icf-entries')!;
        const startX = member.x;
        const startY = member.y;

        // 1. Cancelable NodeDragStart vetoes drag cleanly
        const cancelSub = comp.NodeDragStart.subscribe((ev: ERDNodeDragEvent) => {
            ev.cancel = true;
        });
        comp.OnNodeMouseDown(member, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 150, clientY: 140 }));
        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 150, clientY: 140 }));
        expect(comp.Layout.nodes.find((n) => n.id === 'icf-members')!.x).toBe(startX);
        cancelSub.unsubscribe();

        // 2. Allowed drag crosses threshold (dx=20) while staying within snap threshold of entry.y
        const dragEnds: ERDNodeDragEvent[] = [];
        comp.NodeDragEnd.subscribe((ev) => dragEnds.push(ev));
        comp.transform = { x: 0, y: 0, k: 1 };
        const dyToEntry = entry.y - startY;
        comp.OnNodeMouseDown(member, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, clientY: 100 + dyToEntry + 2 }));
        expect(comp.SnapGuides.length).toBeGreaterThan(0);

        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 120, clientY: 100 + dyToEntry + 2 }));
        expect(comp.SnapGuides).toEqual([]);
        expect(dragEnds).toHaveLength(1);
        expect(dragEnds[0]!.currentPosition.y).toBe(entry.y);

        // Post-drag click swallower must auto-release on the next turn so subsequent UI clicks work
        await new Promise((r) => setTimeout(r, 10));
        const nextClickSpy = vi.fn();
        const probeBtn = document.createElement('button');
        probeBtn.addEventListener('click', nextClickSpy);
        document.body.appendChild(probeBtn);
        probeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(nextClickSpy).toHaveBeenCalledTimes(1);
        probeBtn.remove();
    });

    it('exports .vsdx, .drawio, Mermaid erDiagram, standalone SVG, PNG, and JSON while omitting forbidden fields', async () => {
        const fixture = renderErd({ config: { showAllFields: true } });
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        const archive = CreateErdArchivePort();

        // 1. .vsdx export (PKZIP OPC archive) — verify round-trip import and zero forbidden fields
        const vsdx = await comp.ExportDiagram('vsdx');
        expect(vsdx.Format).toBe('vsdx');
        expect(vsdx.FileName.endsWith('.vsdx')).toBe(true);
        expect(vsdx.Bytes[0]).toBe(0x50); // 'P'
        expect(vsdx.Bytes[1]).toBe(0x4b); // 'K'
        const zipEntries = archive.ReadZip(vsdx.Bytes);
        expect(zipEntries.has('[Content_Types].xml')).toBe(true);
        expect(zipEntries.has('visio/document.xml')).toBe(true);
        for (const payload of zipEntries.values()) {
            const xml = DecodeDiagramUtf8(payload);
            expect(xml).not.toContain('SecretDuesAmount');
            expect(xml).not.toContain('RestrictedTaxID');
        }
        const reimportedVsdx = ImportVsdxDiagram(vsdx.Bytes, { Archive: archive });
        expect(reimportedVsdx.Document.Nodes.length).toBeGreaterThanOrEqual(3);

        // 2. .drawio export
        const drawio = await comp.ExportDiagram('drawio');
        const drawioText = DecodeDiagramUtf8(drawio.Bytes);
        expect(drawioText).toContain('<mxfile');
        expect(drawioText).not.toContain('SecretDuesAmount');
        expect(drawioText).not.toContain('RestrictedTaxID');

        // 3. Mermaid erDiagram export
        const mermaid = await comp.ExportDiagram('mermaid');
        const mermaidText = DecodeDiagramUtf8(mermaid.Bytes);
        expect(mermaidText).toContain('erDiagram');
        expect(mermaidText).toContain('ProducerMemberID');
        expect(mermaidText).not.toContain('SecretDuesAmount');
        expect(mermaidText).not.toContain('RestrictedTaxID');

        // 4. Standalone concrete-palette SVG export (no var() or currentColor, no forbidden fields)
        const svgOut = await comp.ExportDiagram('svg');
        const svgText = DecodeDiagramUtf8(svgOut.Bytes);
        expect(svgText).toContain('<svg');
        expect(svgText).not.toMatch(/\bvar\s*\(|\bcurrentcolor\b/i);
        expect(svgText).not.toContain('SecretDuesAmount');
        expect(svgText).not.toContain('RestrictedTaxID');
        expect(comp.ExportAsSVG()).toContain('<svg');

        // 5. Native JSON export
        const jsonOut = await comp.ExportDiagram('json');
        const jsonText = DecodeDiagramUtf8(jsonOut.Bytes);
        expect(jsonText).toContain('"SchemaVersion": 2');
        expect(jsonText).not.toContain('SecretDuesAmount');
        expect(jsonText).not.toContain('RestrictedTaxID');

        // 6. Browser Canvas 2D PNG export via injectable canvas double
        const drawnTexts: string[] = [];
        const fakeCtx: DiagramCanvas2DContextLike = {
            save: vi.fn(),
            restore: vi.fn(),
            scale: vi.fn(),
            translate: vi.fn(),
            beginPath: vi.fn(),
            closePath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            bezierCurveTo: vi.fn(),
            quadraticCurveTo: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            fill: vi.fn(),
            stroke: vi.fn(),
            fillRect: vi.fn(),
            fillText: (txt: string) => { drawnTexts.push(txt); },
            setLineDash: vi.fn(),
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            lineCap: 'butt',
            lineJoin: 'miter',
            globalAlpha: 1,
            font: '',
            textAlign: 'left',
            textBaseline: 'alphabetic',
        };
        const fakePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const fakeCanvas: DiagramCanvasLike = {
            width: 0,
            height: 0,
            getContext: () => fakeCtx,
            convertToBlob: async () => new Blob([fakePngBytes], { type: 'image/png' }),
        };
        const pngOut = await ExportErdDiagram(comp.Layout.nodes, comp.Layout.bands, 'png', {
            DeniedFieldsByEntityId: DENIED_FIELDS,
            PngOptions: {
                CreateCanvas: () => fakeCanvas,
                FontsReady: async () => undefined,
            },
        });
        expect(pngOut.Format).toBe('png');
        expect(pngOut.MimeType).toBe('image/png');
        expect(pngOut.Bytes[0]).toBe(0x89);
        expect(drawnTexts.join(' ')).toContain('MemberName');
        expect(drawnTexts.join(' ')).toContain('GuildTier');
        expect(drawnTexts.join(' ')).toContain('FlightCode');
        expect(drawnTexts.join(' ')).not.toContain('SecretDuesAmount');
        expect(drawnTexts.join(' ')).not.toContain('RestrictedTaxID');
    });

    it('handles uppercase SQL Server GUIDs in ExportAsSVG & all exports, and surfaces export errors in the UI banner (F-1, F-2)', async () => {
        const MEMBER_UUID = 'D4E5F6A7-B8C9-40DA-8E1F-2A3B4C5D6E7F';
        const SESSION_UUID = 'E5F6A7B8-C9DA-41EB-9F2A-3B4C5D6E7F80';
        const upperNodes: ERDNode[] = [
            {
                id: MEMBER_UUID,
                name: 'ICF Coaches',
                schemaName: 'icf',
                fields: [
                    { id: 'F1111111-1111-4111-8111-111111111111', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 'F1111111-1111-4111-8111-111111111112', name: 'CredentialLevel', type: 'nvarchar(80)', isPrimaryKey: false, allowsNull: false },
                    { id: 'F1111111-1111-4111-8111-111111111113', name: 'HiddenAuditSecret', type: 'nvarchar(64)', isPrimaryKey: false },
                ],
            },
            {
                id: SESSION_UUID,
                name: 'ICF Coaching Sessions',
                schemaName: 'coaching',
                fields: [
                    { id: 'F2222222-2222-4222-8222-222222222221', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 'F2222222-2222-4222-8222-222222222222', name: 'CoachID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: MEMBER_UUID, relatedFieldName: 'ID' },
                    { id: 'F2222222-2222-4222-8222-222222222223', name: 'DurationMinutes', type: 'int', isPrimaryKey: false, allowsNull: false },
                ],
            },
        ];
        // Lowercase key against uppercase SQL Server GUID
        const deniedLower = new Map<string, ReadonlySet<string>>([
            [MEMBER_UUID.toLowerCase(), new Set(['HiddenAuditSecret'])],
        ]);

        const fixture = renderErd({
            Nodes: upperNodes,
            DeniedFieldsByEntityId: deniedLower,
            config: { showAllFields: true },
        });
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        const syncSvg = comp.ExportAsSVG();
        expect(syncSvg).toContain('<svg');
        expect(syncSvg).toContain('CredentialLevel');
        expect(syncSvg).toContain('DurationMinutes');
        expect(syncSvg).not.toContain('HiddenAuditSecret');

        const archive = CreateErdArchivePort();
        for (const fmt of ['svg', 'drawio', 'mermaid', 'vsdx', 'json'] as const) {
            const out = await comp.ExportDiagram(fmt);
            expect(out.Bytes.byteLength).toBeGreaterThan(0);
            if (fmt === 'vsdx') {
                const page1 = DecodeDiagramUtf8(archive.ReadZip(out.Bytes).get('visio/pages/page1.xml')!);
                const textBodies = Array.from(page1.matchAll(/<Text>([\s\S]*?)<\/Text>/g), (m) => m[1]!).join('\n');
                expect(textBodies).toContain('CredentialLevel');
                expect(textBodies).toContain('DurationMinutes');
                expect(page1).not.toContain('HiddenAuditSecret');
            } else {
                const text = DecodeDiagramUtf8(out.Bytes);
                expect(text).toContain('CredentialLevel');
                expect(text).toContain('DurationMinutes');
                expect(text).not.toContain('HiddenAuditSecret');
            }
        }

        // Surface export failures in UI banner and emit ExportFailed instead of swallowing rejections
        const failures: Array<{ Format: string; Error: string }> = [];
        comp.ExportFailed.subscribe((ev) => failures.push(ev));
        vi.spyOn(comp, 'ExportDiagram').mockRejectedValueOnce(new Error('Simulated export codec failure'));
        await comp.OnExportFormatSelected('vsdx');
        fixture.detectChanges(false);

        expect(comp.ExportError).toContain('Simulated export codec failure');
        expect(failures).toHaveLength(1);
        expect(failures[0]!.Format).toBe('vsdx');
        expect(failures[0]!.Error).toContain('Simulated export codec failure');
        const alertBanner = query(fixture, '[data-testid="erd-export-error"]');
        expect(alertBanner).not.toBeNull();
        expect(alertBanner?.textContent).toContain('Simulated export codec failure');

        comp.DismissExportError();
        fixture.detectChanges(false);
        expect(comp.ExportError).toBeNull();
        expect(query(fixture, '[data-testid="erd-export-error"]')).toBeNull();
    });

    it('debounces search input and prevents matching fields denied by mixed-case FLS map (F-4, F-7)', () => {
        vi.useFakeTimers();
        try {
            const UPPER_ID = '9A8B7C6D-5E4F-4321-8765-432109876543';
            const nodes: ERDNode[] = [
                {
                    id: UPPER_ID,
                    name: 'ICF Registry',
                    schemaName: 'icf_membership',
                    fields: [
                        { id: 'reg-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true },
                        { id: 'reg-badge', name: 'AccreditationCode', type: 'nvarchar(32)', isPrimaryKey: false },
                        { id: 'reg-denied', name: 'RestrictedTaxID', type: 'nvarchar(32)', isPrimaryKey: false },
                        { id: 'reg-unauth', name: 'SecretDuesAmount', type: 'decimal(18,2)', isPrimaryKey: false, isAuthorized: false },
                    ],
                },
            ];
            const fixture = renderErd({
                Nodes: nodes,
                DeniedFieldsByEntityId: new Map([[UPPER_ID.toLowerCase(), new Set(['RestrictedTaxID'])]]),
            });
            const comp = fixture.componentInstance;
            fixture.detectChanges(false);

            // Burst keystrokes debounce rather than filtering synchronously on every character
            comp.OnSearchChange('Rest');
            comp.OnSearchChange('RestrictedTaxID');
            expect(comp.Layout.nodes).toHaveLength(1); // Not yet filtered before debounce window

            vi.advanceTimersByTime(200);
            expect(comp.Layout.nodes).toHaveLength(0); // Denied field must NOT match search

            comp.OnSearchChange('SecretDuesAmount');
            vi.advanceTimersByTime(200);
            expect(comp.Layout.nodes).toHaveLength(0); // isAuthorized: false must NOT match search

            comp.OnSearchChange('AccreditationCode');
            vi.advanceTimersByTime(200);
            expect(comp.Layout.nodes).toHaveLength(1); // Authorized field matches cleanly
            expect(comp.Layout.nodes[0]!.id).toBe(UPPER_ID);

            comp.OnClearSearch();
            expect(comp.Layout.nodes).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
