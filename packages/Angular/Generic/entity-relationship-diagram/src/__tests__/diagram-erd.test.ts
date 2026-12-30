import { describe, expect, it, vi } from 'vitest';
import { DiagramRouteCache, SegmentIntersectsRect, type DiagramInflatedBox } from '@memberjunction/diagram-core';
import { DecodeDiagramUtf8 } from '@memberjunction/diagram-core/formats';
import type { DiagramCanvas2DContextLike, DiagramCanvasLike } from '@memberjunction/diagram-core/dom';
import type { ERDNode } from '../lib/interfaces/erd-types';
import { ComputeErdLayout, type LaidOutNode } from '../lib/layout/compute-erd-layout';
import { ComputeDagreLayout } from '../lib/layout/compute-dagre-layout';
import {
    BuildErdDiagramDocument,
    BuildErdHeaderObstacles,
    BuildErdNodePorts,
    ResolveErdCardinality,
    RouteErdLayoutWithDiagramCore,
} from '../lib/layout/diagram-erd';
import {
    BuildErdExportScene,
    CreateErdArchivePort,
    ExportErdDiagram,
    ExportErdDocumentToSvgString,
} from '../lib/utils/erd-export';

/**
 * PR2-S03: Verifies ERD -> diagram-core adaptation (§5.5):
 *  - Grid and Dagre node positions preserved
 *  - Authorized fields mapped to measured row-aligned ports & schema headers
 *  - Collapsed-endpoint aggregate ports, self-link loopbacks, and multiple FKs between same pair
 *  - Crow's-foot cardinality & optionality mapping
 *  - Forbidden fields omitted from cards, ports, semantic ER model, and routed edges
 */

function createIcfErdNodes(): ERDNode[] {
    return [
        {
            id: 'icf-member',
            name: 'ICF Member Profiles',
            schemaName: 'icf_membership',
            fields: [
                { id: 'm-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'm-sponsor', name: 'SponsorMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'm-tier', name: 'MembershipTier', type: 'nvarchar(40)', isPrimaryKey: false, allowsNull: false },
                { id: 'm-secret', name: 'PrivateDuesToken', type: 'nvarchar(100)', isPrimaryKey: false, isAuthorized: false },
            ],
        },
        {
            id: 'icf-entry',
            name: 'ICF Cup Entries',
            schemaName: 'icf_competitions',
            fields: [
                { id: 'e-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'e-producer', name: 'ProducerMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'e-steward', name: 'StewardMemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: 'icf-member', relatedFieldName: 'ID' },
                { id: 'e-score', name: 'JudgingScore', type: 'decimal(5,2)', isPrimaryKey: false, allowsNull: true },
            ],
        },
        {
            id: 'icf-review',
            name: 'ICF Standards Reviews',
            schemaName: 'icf_committees',
            fields: [
                { id: 'r-id', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                { id: 'r-entry', name: 'EntryID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: 'icf-entry', relatedFieldName: 'ID' },
                { id: 'r-notes', name: 'ClaireDuboisNotes', type: 'nvarchar(max)', isPrimaryKey: false, allowsNull: true },
            ],
        },
    ];
}

describe('ERD Diagram-Core Adapter & Layout Routing (PR2-S03)', () => {
    it('maps authorized fields to measured row-aligned ports and builds obstructing SQL schema headers', () => {
        const nodes = createIcfErdNodes();
        const layout = ComputeErdLayout(nodes, {
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });

        expect(layout.bands.map((b) => b.schemaName)).toEqual([
            'icf_membership',
            'icf_competitions',
            'icf_committees',
        ]);
        expect(layout.routeDiagnostics).toBeDefined();
        expect(layout.routeDiagnostics!.TotalEdges).toBe(4);
        expect(layout.routeDiagnostics!.DegradedCount).toBe(0);

        const doc = layout.diagramDocument!;
        expect(doc.Groups).toHaveLength(3);
        expect(doc.SemanticModel?.Kind).toBe('er');

        // Forbidden field PrivateDuesToken must NEVER appear in card fields, ports, or ER semantic model
        const memberNode = layout.nodes.find((n) => n.id === 'icf-member')!;
        expect(memberNode.fields.some((f) => f.name === 'PrivateDuesToken')).toBe(false);
        const erModel = doc.SemanticModel?.Kind === 'er' ? doc.SemanticModel.Entities : {};
        expect(JSON.stringify(erModel)).not.toContain('PrivateDuesToken');

        // Verify row-aligned port Y coordinates match measured field row centers
        const entryLaid = layout.nodes.find((n) => n.id === 'icf-entry')!;
        const entryPorts = BuildErdNodePorts(entryLaid);
        const producerRight = entryPorts.find((p) => p.ID.includes('e-producer') && p.Side === 'right')!;
        const stewardRight = entryPorts.find((p) => p.ID.includes('e-steward') && p.Side === 'right')!;
        expect(producerRight).toBeDefined();
        expect(stewardRight).toBeDefined();
        expect(producerRight.OffsetRatio!).toBeLessThan(stewardRight.OffsetRatio!);

        // Every routed edge avoids all SQL schema header boxes
        const headers = BuildErdHeaderObstacles(layout.bands);
        for (const edge of layout.edges) {
            expect(edge.pathD).toBeDefined();
            expect(edge.degraded).toBe(false);
            for (const hdr of headers) {
                const hBox: DiagramInflatedBox = {
                    Left: hdr.X,
                    Right: hdr.X + hdr.Width,
                    Top: hdr.Y,
                    Bottom: hdr.Y + hdr.Height,
                };
                for (let i = 0; i < edge.points.length - 1; i++) {
                    const a = { X: edge.points[i]![0], Y: edge.points[i]![1] };
                    const b = { X: edge.points[i + 1]![0], Y: edge.points[i + 1]![1] };
                    expect(SegmentIntersectsRect(a, b, hBox)).toBe(false);
                }
            }
        }
    });

    it('handles multiple FKs between the same pair, self-links, and collapsed-endpoint aggregate ports', () => {
        const nodes = createIcfErdNodes();
        const layout = ComputeErdLayout(nodes, {
            SchemaOrder: ['icf_membership', 'icf_competitions', 'icf_committees'],
        });

        // Multiple FKs (ProducerMemberID non-null -> zero-or-many / one; StewardMemberID nullable -> zero-or-many / zero-or-one)
        const prodEdge = layout.edges.find((e) => e.sourceField.name === 'ProducerMemberID')!;
        const stewEdge = layout.edges.find((e) => e.sourceField.name === 'StewardMemberID')!;
        expect(prodEdge.sourceCardinality).toBe('zero-or-many');
        expect(prodEdge.targetCardinality).toBe('one');
        expect(stewEdge.sourceCardinality).toBe('zero-or-many');
        expect(stewEdge.targetCardinality).toBe('zero-or-one');
        expect(prodEdge.sourceY).not.toBe(stewEdge.sourceY);
        expect(prodEdge.pathD).not.toBe(stewEdge.pathD);

        // Self-link loopback on ICF Member Profiles
        const selfEdge = layout.edges.find((e) => e.selfReference)!;
        expect(selfEdge.points.length).toBeGreaterThanOrEqual(4);
        expect(selfEdge.degraded).toBe(false);

        // Collapsed target where referenced non-PK column is hidden routes cleanly to hidden aggregate port
        const collapsedNodes: LaidOutNode[] = [
            {
                id: 'src',
                name: 'SourceTable',
                schemaName: 'icf_core',
                x: 40,
                y: 100,
                width: 220,
                height: 110,
                fields: [
                    { id: 's-id', name: 'ID', isPrimaryKey: true },
                    { id: 's-ref', name: 'NaturalCodeRef', isPrimaryKey: false, relatedNodeId: 'tgt', relatedFieldName: 'NaturalCode' },
                ],
                visibleFields: [{ id: 's-id', name: 'ID', isPrimaryKey: true }],
                hasMore: true,
            },
            {
                id: 'tgt',
                name: 'TargetTable',
                schemaName: 'icf_core',
                x: 360,
                y: 100,
                width: 220,
                height: 110,
                fields: [
                    { id: 't-id', name: 'ID', isPrimaryKey: true },
                    { id: 't-code', name: 'NaturalCode', isPrimaryKey: false },
                ],
                visibleFields: [{ id: 't-id', name: 'ID', isPrimaryKey: true }],
                hasMore: true,
            },
        ];

        const doc = BuildErdDiagramDocument(collapsedNodes, []);
        expect(doc.Edges).toHaveLength(1);
        expect(doc.Edges[0]!.SourcePortID).toBe('src:hidden:right');
        expect(doc.Edges[0]!.TargetPortID).toBe('tgt:hidden:left');

        const routed = RouteErdLayoutWithDiagramCore(collapsedNodes, []);
        expect(routed.Edges).toHaveLength(1);
        expect(routed.Edges[0]!.degraded).toBe(false);
    });

    it('preserves Dagre hierarchical node coordinates while delegating orthogonal FK routing and caching', () => {
        const nodes = createIcfErdNodes();
        const cache = new DiagramRouteCache();
        const dagreLayout = ComputeDagreLayout(nodes, { RankDir: 'LR', RouteCache: cache });

        expect(dagreLayout.nodes).toHaveLength(3);
        expect(dagreLayout.bands).toEqual([]);
        expect(dagreLayout.edges).toHaveLength(4);
        expect(dagreLayout.routeDiagnostics?.DegradedCount).toBe(0);
        expect(cache.Size).toBe(4);
        for (const e of dagreLayout.edges) {
            expect(e.pathD).toBeDefined();
            expect(e.sourceCardinality).toBeDefined();
            expect(e.targetCardinality).toBeDefined();
        }
    });

    it('omits fields listed in DeniedFieldsByEntityId from layout, ports, and edges', () => {
        const nodes = createIcfErdNodes();
        const denied = new Map<string, ReadonlySet<string>>([
            ['icf-entry', new Set(['StewardMemberID', 'JudgingScore'])],
        ]);
        const layout = ComputeErdLayout(nodes, {
            showAllFields: true,
            DeniedFieldsByEntityId: denied,
        });

        const entry = layout.nodes.find((n) => n.id === 'icf-entry')!;
        expect(entry.fields.some((f) => f.name === 'StewardMemberID')).toBe(false);
        expect(entry.fields.some((f) => f.name === 'JudgingScore')).toBe(false);
        expect(layout.edges.some((e) => e.sourceField.name === 'StewardMemberID')).toBe(false);
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: false })).toEqual({
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'one',
        });
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: true })).toEqual({
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'zero-or-one',
        });
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: false }, 'one-to-one')).toEqual({
            SourceCardinality: 'zero-or-one',
            TargetCardinality: 'one',
        });
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: true }, 'one-to-one')).toEqual({
            SourceCardinality: 'zero-or-one',
            TargetCardinality: 'zero-or-one',
        });
        expect(ResolveErdCardinality({ id: 'x', name: 'X', isPrimaryKey: false, allowsNull: false }, 'many-to-many')).toEqual({
            SourceCardinality: 'zero-or-many',
            TargetCardinality: 'zero-or-many',
        });
    });

    it('exports uppercase SQL Server GUID entity IDs across all 6 formats with visible table rows and zero header crossings (F-1, F-2, F-6)', async () => {
        const MEMBER_ID_UPPER = 'A1B2C3D4-E5F6-47A8-9B0C-1D2E3F4A5B6C';
        const SESSION_ID_UPPER = 'B2C3D4E5-F6A7-48B9-AC1D-2E3F4A5B6C7D';
        const COMMITTEE_ID_UPPER = 'C3D4E5F6-A7B8-49CA-BD2E-3F4A5B6C7D8E';

        const sqlServerNodes: ERDNode[] = [
            {
                id: MEMBER_ID_UPPER,
                name: 'ICF Members',
                schemaName: 'icf',
                // Simulate nullable SQL Entity.Description returning null at runtime
                description: null as unknown as string,
                fields: [
                    { id: '11111111-1111-4111-8111-111111111111', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: '11111111-1111-4111-8111-111111111112', name: 'CredentialLevel', type: 'nvarchar(100)', isPrimaryKey: false, allowsNull: false },
                    { id: '11111111-1111-4111-8111-111111111113', name: 'SecretCoachingFee', type: 'decimal(18,2)', isPrimaryKey: false, isAuthorized: false },
                    { id: '11111111-1111-4111-8111-111111111114', name: 'RestrictedTaxCode', type: 'nvarchar(32)', isPrimaryKey: false },
                ],
            },
            {
                id: SESSION_ID_UPPER,
                name: 'ICF Sessions',
                schemaName: 'coaching',
                fields: [
                    { id: '22222222-2222-4222-8222-222222222221', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    // Intentionally lowercase relatedNodeId referencing uppercase entity ID
                    { id: '22222222-2222-4222-8222-222222222222', name: 'MemberID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: false, relatedNodeId: MEMBER_ID_UPPER.toLowerCase(), relatedFieldName: 'ID' },
                    { id: '22222222-2222-4222-8222-222222222223', name: 'DurationMinutes', type: 'int', isPrimaryKey: false, allowsNull: false },
                ],
            },
            {
                id: COMMITTEE_ID_UPPER,
                name: 'ICF Committees',
                schemaName: 'governance',
                fields: [
                    { id: '33333333-3333-4333-8333-333333333331', name: 'ID', type: 'uniqueidentifier', isPrimaryKey: true, allowsNull: false },
                    { id: '33333333-3333-4333-8333-333333333332', name: 'LeadSessionID', type: 'uniqueidentifier', isPrimaryKey: false, allowsNull: true, relatedNodeId: SESSION_ID_UPPER, relatedFieldName: 'ID' },
                    { id: '33333333-3333-4333-8333-333333333333', name: 'ChairPerson', type: 'nvarchar(120)', isPrimaryKey: false, allowsNull: true },
                ],
            },
        ];

        // Mixed-case denied key: lowercase key against uppercase SQL Server GUID node ID (F-4)
        const deniedMixedCase = new Map<string, ReadonlySet<string>>([
            [MEMBER_ID_UPPER.toLowerCase(), new Set(['RestrictedTaxCode'])],
        ]);

        const layout = ComputeErdLayout(sqlServerNodes, {
            showAllFields: true,
            DeniedFieldsByEntityId: deniedMixedCase,
            SchemaOrder: ['icf', 'coaching', 'governance'],
        });

        // F-4: Mixed-case denied key must hide RestrictedTaxCode in both Grid and Dagre layouts
        const gridMember = layout.nodes.find((n) => n.id === MEMBER_ID_UPPER)!;
        expect(gridMember.visibleFields.some((f) => f.name === 'RestrictedTaxCode')).toBe(false);
        expect(gridMember.visibleFields.some((f) => f.name === 'SecretCoachingFee')).toBe(false);
        expect(gridMember.visibleFields.some((f) => f.name === 'CredentialLevel')).toBe(true);

        const dagreLayout = ComputeDagreLayout(sqlServerNodes, {
            showAllFields: true,
            DeniedFieldsByEntityId: deniedMixedCase,
        });
        const dagreMember = dagreLayout.nodes.find((n) => n.id === MEMBER_ID_UPPER)!;
        expect(dagreMember.visibleFields.some((f) => f.name === 'RestrictedTaxCode')).toBe(false);
        expect(dagreMember.visibleFields.some((f) => f.name === 'CredentialLevel')).toBe(true);

        const doc = BuildErdDiagramDocument(layout.nodes, layout.bands, {
            DeniedFieldsByEntityId: deniedMixedCase,
        });
        // F-6: Exported scene routes must have 0 crossings with SQL schema header obstacles
        const exportScene = BuildErdExportScene(doc, { DeniedFieldsByEntityId: deniedMixedCase });
        const headers = BuildErdHeaderObstacles(layout.bands);
        expect(exportScene.Edges.length).toBe(2);
        for (const edge of exportScene.Edges) {
            for (const hdr of headers) {
                const hBox: DiagramInflatedBox = {
                    Left: hdr.X,
                    Right: hdr.X + hdr.Width,
                    Top: hdr.Y,
                    Bottom: hdr.Y + hdr.Height,
                };
                for (let i = 0; i < edge.Points.length - 1; i++) {
                    expect(SegmentIntersectsRect(edge.Points[i]!, edge.Points[i + 1]!, hBox)).toBe(false);
                }
            }
        }

        // F-1 + F-2: Synchronous SVG export string (used by ExportAsSVG)
        const syncSvg = ExportErdDocumentToSvgString(doc, { DeniedFieldsByEntityId: deniedMixedCase });
        expect(syncSvg).toContain('<svg');
        expect(syncSvg).toContain('CredentialLevel');
        expect(syncSvg).toContain('DurationMinutes');
        expect(syncSvg).toContain('ChairPerson');
        expect(syncSvg).toContain('PK');
        expect(syncSvg).toContain('FK');
        expect(syncSvg).not.toContain('SecretCoachingFee');
        expect(syncSvg).not.toContain('RestrictedTaxCode');

        // F-1 + F-2: Async SVG export
        const svgOut = await ExportErdDiagram(layout.nodes, layout.bands, 'svg', { DeniedFieldsByEntityId: deniedMixedCase });
        const svgText = DecodeDiagramUtf8(svgOut.Bytes);
        expect(svgText).toContain('CredentialLevel');
        expect(svgText).toContain('DurationMinutes');
        expect(svgText).toContain('nvarchar(100)');
        expect(svgText).not.toContain('SecretCoachingFee');
        expect(svgText).not.toContain('RestrictedTaxCode');

        // F-1 + F-2: .drawio export includes visible field rows in vertex <mxCell value="...">
        const drawioOut = await ExportErdDiagram(layout.nodes, layout.bands, 'drawio', { DeniedFieldsByEntityId: deniedMixedCase });
        const drawioXml = DecodeDiagramUtf8(drawioOut.Bytes);
        expect(drawioXml).toContain('<mxfile');
        expect(drawioXml).toContain('CredentialLevel');
        expect(drawioXml).toContain('DurationMinutes');
        expect(drawioXml).toContain('nvarchar(100)');
        expect(drawioXml).not.toContain('SecretCoachingFee');
        expect(drawioXml).not.toContain('RestrictedTaxCode');

        // F-1 + F-2: .vsdx export includes visible field rows inside <Text> elements (not just Connection names)
        const archive = CreateErdArchivePort();
        const vsdxOut = await ExportErdDiagram(layout.nodes, layout.bands, 'vsdx', {
            DeniedFieldsByEntityId: deniedMixedCase,
            Archive: archive,
        });
        const vsdxFiles = archive.ReadZip(vsdxOut.Bytes);
        const page1Xml = DecodeDiagramUtf8(vsdxFiles.get('visio/pages/page1.xml')!);
        const visibleTextBlocks = Array.from(page1Xml.matchAll(/<Text>([\s\S]*?)<\/Text>/g), (m) => m[1]!).join('\n');
        expect(visibleTextBlocks).toContain('CredentialLevel');
        expect(visibleTextBlocks).toContain('DurationMinutes');
        expect(visibleTextBlocks).toContain('ChairPerson');
        expect(visibleTextBlocks).toContain('[PK]');
        expect(visibleTextBlocks).toContain('[FK]');
        expect(page1Xml).not.toContain('SecretCoachingFee');
        expect(page1Xml).not.toContain('RestrictedTaxCode');

        // F-1 + F-2: Mermaid erDiagram and JSON exports succeed with uppercase GUIDs
        const mermaidOut = await ExportErdDiagram(layout.nodes, layout.bands, 'mermaid', { DeniedFieldsByEntityId: deniedMixedCase });
        const mermaidText = DecodeDiagramUtf8(mermaidOut.Bytes);
        expect(mermaidText).toContain('erDiagram');
        expect(mermaidText).toContain('CredentialLevel');
        expect(mermaidText).toContain('DurationMinutes');
        expect(mermaidText).not.toContain('SecretCoachingFee');
        expect(mermaidText).not.toContain('RestrictedTaxCode');

        const jsonOut = await ExportErdDiagram(layout.nodes, layout.bands, 'json', { DeniedFieldsByEntityId: deniedMixedCase });
        const jsonText = DecodeDiagramUtf8(jsonOut.Bytes);
        expect(jsonText).toContain('CredentialLevel');
        expect(jsonText).toContain('DurationMinutes');
        expect(jsonText).toContain('"SourceCardinality": "zero-or-many"');
        expect(jsonText).toContain('"TargetCardinality": "one"');
        expect(jsonText).not.toContain('"one-or-many"');
        expect(jsonText).not.toContain('SecretCoachingFee');
        expect(jsonText).not.toContain('RestrictedTaxCode');

        // F-1 + F-2: PNG Canvas 2D export renders visible column rows via fillText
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
        const fakeCanvas: DiagramCanvasLike = {
            width: 0,
            height: 0,
            getContext: () => fakeCtx,
            convertToBlob: async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
        };
        const pngOut = await ExportErdDiagram(layout.nodes, layout.bands, 'png', {
            DeniedFieldsByEntityId: deniedMixedCase,
            PngOptions: {
                CreateCanvas: () => fakeCanvas,
                FontsReady: async () => undefined,
            },
        });
        expect(pngOut.Format).toBe('png');
        const renderedPngText = drawnTexts.join(' ');
        expect(renderedPngText).toContain('CredentialLevel');
        expect(renderedPngText).toContain('DurationMinutes');
        expect(renderedPngText).toContain('PK');
        expect(renderedPngText).toContain('FK');
        expect(renderedPngText).not.toContain('SecretCoachingFee');
        expect(renderedPngText).not.toContain('RestrictedTaxCode');
    });
});
