import { describe, it, expect, vi } from 'vitest';
import { renderComponentFixture, query, queryAll, StubEmptyStateComponent } from '@memberjunction/ng-test-utils';
import {
    DiagramIdsEqual,
    SegmentIntersectsRect,
    type DiagramInflatedBox,
    type DiagramRect,
} from '@memberjunction/diagram-core';
import { DecodeDiagramUtf8, ImportVsdxDiagram } from '@memberjunction/diagram-core/formats';
import type { DiagramCanvas2DContextLike, DiagramCanvasLike } from '@memberjunction/diagram-core/dom';
import { ERDDiagramComponent } from './erd-diagram.component';
import { BuildErdHeaderObstacles } from '../layout/diagram-erd';
import { CreateErdArchivePort, ExportErdDiagram } from '../utils/erd-export';
import type { ERDField, ERDNode, ERDNodeDragEvent, ERDState } from '../interfaces/erd-types';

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

        // Crow's-foot cardinality markers on orthogonal edges (F-3: child side stays zero-or-many; NOT NULL applies to parent side)
        const edges = queryAll(fixture, 'path.erd-edge');
        expect(edges.length).toBe(3);
        const producerEdge = edges.find((e) => e.getAttribute('data-edge-id')?.includes('ProducerMemberID'))!;
        const stewardEdge = edges.find((e) => e.getAttribute('data-edge-id')?.includes('StewardMemberID'))!;
        expect(producerEdge.getAttribute('data-source-cardinality')).toBe('zero-or-many');
        expect(producerEdge.getAttribute('data-target-cardinality')).toBe('one');
        expect(producerEdge.getAttribute('marker-start')).toContain('erd-card-zero-or-many');
        expect(producerEdge.getAttribute('marker-end')).toContain('erd-card-one');
        expect(stewardEdge.getAttribute('data-source-cardinality')).toBe('zero-or-many');
        expect(stewardEdge.getAttribute('data-target-cardinality')).toBe('zero-or-one');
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

    it('carries forward pending progressive reroutes on a >32-FK hub drag with multiple moves per frame and leaves zero unflagged crossings after mouse-up (F-1)', () => {
        // Construct 46 tables in one schema where hub-0 has 40 incident FKs (> DRAG_FRAME_REROUTE_BATCH_SIZE=32)
        // plus non-incident cross-column edges spanning across the hub's drag trajectory.
        const hubNodes: ERDNode[] = [];
        const totalTables = 46;
        const hubFields: ERDField[] = [
            { id: 'hub-pk', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
        ];
        for (let i = 1; i <= 40; i++) {
            hubFields.push({
                id: `hub-fk-${i}`,
                name: `RefTable${i}ID`,
                type: 'uniqueidentifier',
                isPrimaryKey: false,
                allowsNull: i % 2 === 0,
                relatedNodeId: `tbl-${i}`,
                relatedFieldName: 'ID',
            });
        }
        hubNodes.push({
            id: 'tbl-0',
            name: 'ICF_Hub_Central',
            schemaName: 'icf_scale',
            fields: hubFields,
        });
        for (let i = 1; i < totalTables; i++) {
            const fields: ERDField[] = [
                { id: `t${i}-pk`, name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
            ];
            // Non-incident cross-edges spanning across columns so dragging tbl-0 invalidates many non-incident wires
            if (i >= 2 && i <= 42) {
                const partner = ((i + 7) % (totalTables - 1)) + 1;
                if (partner !== i) {
                    fields.push({
                        id: `t${i}-peer`,
                        name: `Peer${partner}ID`,
                        type: 'uniqueidentifier',
                        isPrimaryKey: false,
                        allowsNull: false,
                        relatedNodeId: `tbl-${partner}`,
                        relatedFieldName: 'ID',
                    });
                }
            }
            hubNodes.push({
                id: `tbl-${i}`,
                name: `ICF_Table_${String(i).padStart(2, '0')}`,
                schemaName: 'icf_scale',
                fields,
            });
        }

        const rafQueue = new Map<number, FrameRequestCallback>();
        let nextRafId = 1;
        const origRaf = globalThis.requestAnimationFrame;
        const origCancel = globalThis.cancelAnimationFrame;
        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        }) as typeof requestAnimationFrame;
        globalThis.cancelAnimationFrame = ((id: number): void => {
            rafQueue.delete(id);
        }) as typeof cancelAnimationFrame;

        const flushFrame = (): void => {
            const ids = [...rafQueue.keys()];
            for (const id of ids) {
                const cb = rafQueue.get(id);
                if (!cb) continue; // Cancelled by an earlier callback in the same frame
                rafQueue.delete(id);
                cb(16);
            }
        };

        try {
            const fixture = renderErd({
                Nodes: hubNodes,
                DeniedFieldsByEntityId: undefined,
                config: { showSnapGuides: false },
            });
            const comp = fixture.componentInstance;
            fixture.detectChanges(false);
            comp.transform = { x: 0, y: 0, k: 1 };

            const hub = comp.Layout.nodes.find((n) => n.id === 'tbl-0')!;
            expect(comp.Layout.edges.filter((e) => e.sourceId === 'tbl-0' || e.targetId === 'tbl-0').length).toBeGreaterThanOrEqual(40);

            // Pick a non-incident edge with a long horizontal segment (>= 180px) so dragging the 220px hub
            // onto it on Move 1 invalidates & defers it behind the 40 incident edges, and shifting slightly
            // along the same segment on Move 2 leaves the stale pre-drag Layout wire crossing the hub!
            let targetSeg: { midX: number; y: number; edgeId: string } | null = null;
            for (const edge of comp.Layout.edges) {
                if (edge.sourceId === 'tbl-0' || edge.targetId === 'tbl-0') continue;
                for (let i = 0; i < edge.points.length - 1; i++) {
                    const [x1, y1] = edge.points[i]!;
                    const [x2, y2] = edge.points[i + 1]!;
                    if (Math.abs(y1 - y2) < 1 && Math.abs(x2 - x1) >= 180) {
                        targetSeg = { midX: (x1 + x2) / 2, y: y1, edgeId: edge.id };
                        break;
                    }
                }
                if (targetSeg) break;
            }
            expect(targetSeg).not.toBeNull();
            const dxToWire = Math.round(targetSeg!.midX - (hub.x + hub.width / 2));
            const dyToWire = Math.round(targetSeg!.y - (hub.y + hub.height / 2));

            // Drive two moves per animation frame:
            //  - Move 1 drops the 40-FK hub directly onto targetSeg's wire (deferring non-incident edges)
            //  - Move 2 arrives within the same animation frame (+2px jitter, snapping to the same 10px cell
            //    or shifting along the wire) right before mouseup, cancelling Move 1's pending progressive batch!
            comp.OnNodeMouseDown(hub, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 + dxToWire, clientY: 100 + dyToWire }));
            window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 + dxToWire + 2, clientY: 100 + dyToWire + 1 }));
            window.dispatchEvent(new MouseEvent('mouseup', { clientX: 100 + dxToWire + 2, clientY: 100 + dyToWire + 1 }));
            flushFrame();

            // Verify every Layout edge matches the incremental route cache AND has zero unflagged
            // intersections with non-endpoint cards & schema headers after mouse-up
            const headers = BuildErdHeaderObstacles(comp.Layout.bands);
            const unflaggedCrossings: string[] = [];
            let degradedCount = 0;
            for (const edge of comp.Layout.edges) {
                const cached = comp.GetCachedRoute(edge.id);
                expect(cached).toBeDefined();
                expect(edge.pathD).toBe(cached!.PathD);
                expect(Boolean(edge.degraded)).toBe(cached!.Degraded);
                expect(Boolean(edge.labelOverlapsObstacle)).toBe(cached!.LabelOverlapsObstacle);
                if (edge.degraded) {
                    degradedCount++;
                    continue;
                }
                const nonEndpointBoxes: DiagramInflatedBox[] = [];
                for (const n of comp.Layout.nodes) {
                    if (DiagramIdsEqual(n.id, edge.sourceId) || DiagramIdsEqual(n.id, edge.targetId)) continue;
                    nonEndpointBoxes.push({ Left: n.x, Right: n.x + n.width, Top: n.y, Bottom: n.y + n.height });
                }
                for (const h of headers) {
                    nonEndpointBoxes.push({ Left: h.X, Right: h.X + h.Width, Top: h.Y, Bottom: h.Y + h.Height });
                }
                let hits = false;
                for (let i = 0; i < edge.points.length - 1 && !hits; i++) {
                    const a = { X: edge.points[i]![0], Y: edge.points[i]![1] };
                    const b = { X: edge.points[i + 1]![0], Y: edge.points[i + 1]![1] };
                    for (const box of nonEndpointBoxes) {
                        if (SegmentIntersectsRect(a, b, box)) {
                            hits = true;
                            break;
                        }
                    }
                }
                if (hits) unflaggedCrossings.push(edge.id);
            }
            expect(unflaggedCrossings).toEqual([]);
            expect(comp.Layout.routeDiagnostics?.DegradedCount).toBe(degradedCount);
        } finally {
            globalThis.requestAnimationFrame = origRaf;
            globalThis.cancelAnimationFrame = origCancel;
        }
    });

    it('never paints resting FK labels over table cards or terminal cardinality markers, while revealing full names on edge hover/focus (F-4)', () => {
        // Mirrors Entity Form (narrow 48px intra-schema gutter) AND DatabaseDesigner preview (136px cross-schema gap with focusNodeId set)
        const nodes: ERDNode[] = [
            {
                id: 'agents',
                name: 'MJ: AI Agents',
                schemaName: '__mj',
                fields: [
                    { id: 'a-pk', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 'a-p1', name: 'ContextCompressionPromptID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'prompts', relatedFieldName: 'ID' },
                    { id: 'a-p2', name: 'ConversationSummaryPromptID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'prompts', relatedFieldName: 'ID' },
                ],
            },
            {
                id: 'prompts',
                name: 'MJ: AI Prompts',
                schemaName: '__mj',
                fields: [
                    { id: 'p-pk', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 'p-name', name: 'Name', type: 'nvarchar(255)', isPrimaryKey: false, allowsNull: false },
                ],
            },
            {
                id: 'org',
                name: 'Organization',
                schemaName: '__mj_BizAppsCommon',
                fields: [
                    { id: 'o-pk', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 'o-name', name: 'Name', type: 'nvarchar(255)', isPrimaryKey: false, allowsNull: false },
                ],
            },
            {
                id: 'sessions',
                name: 'ICF: Coaching Sessions',
                schemaName: 'icf',
                fields: [
                    { id: 's-pk', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: 's-coach', name: 'CoachUserID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'prompts', relatedFieldName: 'ID' },
                    { id: 's-org', name: 'ChapterOrganizationID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'org', relatedFieldName: 'ID' },
                ],
            },
        ];

        const fixture = renderErd({
            Nodes: nodes,
            DeniedFieldsByEntityId: undefined,
            FocusNodeId: 'sessions',
            config: { showAllFields: true },
        });
        const comp = fixture.componentInstance;
        fixture.detectChanges(false);

        const rectsOverlap = (a: DiagramRect, b: DiagramRect): boolean =>
            a.X + a.Width > b.X && a.X < b.X + b.Width && a.Y + a.Height > b.Y && a.Y < b.Y + b.Height;

        const cardRects: DiagramRect[] = comp.Layout.nodes.map((n) => ({
            X: n.x,
            Y: n.y,
            Width: n.width,
            Height: n.height,
        }));

        // Resting labels (even with FocusNodeId set!) must NEVER intersect any table card or 18px terminal marker stub
        const labelGroups = queryAll(fixture, 'g.erd-edge-label');
        for (const grp of labelGroups) {
            const bg = grp.querySelector('rect.erd-edge-label-bg')!;
            expect(bg).not.toBeNull();
            const pillRect: DiagramRect = {
                X: Number(bg.getAttribute('x')),
                Y: Number(bg.getAttribute('y')),
                Width: Number(bg.getAttribute('width')),
                Height: Number(bg.getAttribute('height')),
            };
            for (const card of cardRects) {
                expect(rectsOverlap(pillRect, card)).toBe(false);
            }
            const edgeId = grp.getAttribute('data-edge-id');
            const edge = comp.Layout.edges.find((e) => e.id === edgeId);
            if (edge && edge.points.length >= 2) {
                const startPt = edge.points[0]!;
                const nextPt = edge.points[1]!;
                const endPt = edge.points[edge.points.length - 1]!;
                const prevPt = edge.points[edge.points.length - 2]!;
                const makeStubRect = (tip: [number, number], nb: [number, number]): DiagramRect => {
                    const dx = nb[0] - tip[0];
                    const dy = nb[1] - tip[1];
                    const len = Math.hypot(dx, dy) || 1;
                    const span = Math.min(18, len);
                    const ex = tip[0] + (dx / len) * span;
                    const ey = tip[1] + (dy / len) * span;
                    return {
                        X: Math.min(tip[0], ex) - (Math.abs(dy / len) > 0.5 ? 7 : 0),
                        Y: Math.min(tip[1], ey) - (Math.abs(dx / len) > 0.5 ? 7 : 0),
                        Width: Math.abs(ex - tip[0]) + (Math.abs(dy / len) > 0.5 ? 14 : 0),
                        Height: Math.abs(ey - tip[1]) + (Math.abs(dx / len) > 0.5 ? 14 : 0),
                    };
                };
                expect(rectsOverlap(pillRect, makeStubRect(startPt, nextPt))).toBe(false);
                expect(rectsOverlap(pillRect, makeStubRect(endPt, prevPt))).toBe(false);
            }
        }

        // Hovering or keyboard-focusing a cramped edge reveals its full untruncated FK name in the overlay
        const crampedEdge = comp.Layout.edges.find((e) => e.sourceField.name === 'ContextCompressionPromptID')!;
        expect(crampedEdge).toBeDefined();
        const hitPath = query(fixture, `path.erd-edge-hit[data-edge-id="${crampedEdge.id}"]`);
        expect(hitPath).not.toBeNull();
        hitPath!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        fixture.detectChanges(false);

        const overlayText = query(fixture, 'g.erd-edge-labels-overlay .erd-edge-label-text')?.textContent?.trim();
        expect(overlayText).toBe('ContextCompressionPromptID');

        hitPath!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
        fixture.detectChanges(false);
        expect(query(fixture, 'g.erd-edge-labels-overlay .erd-edge-label-text')).toBeNull();

        // Keyboard focus/blur also reveals and dismisses the full FK label cleanly
        hitPath!.dispatchEvent(new FocusEvent('focus'));
        fixture.detectChanges(false);
        expect(query(fixture, 'g.erd-edge-labels-overlay .erd-edge-label-text')?.textContent?.trim()).toBe(
            'ContextCompressionPromptID',
        );
        hitPath!.dispatchEvent(new FocusEvent('blur'));
        fixture.detectChanges(false);
        expect(query(fixture, 'g.erd-edge-labels-overlay .erd-edge-label-text')).toBeNull();
    });
});
