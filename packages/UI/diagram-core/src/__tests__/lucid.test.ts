import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramShapeKind } from '../types.js';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    DiagramFormatError,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportLucidDiagram,
    ImportLucidDiagram,
    NormalizeDiagramArchivePath,
    type DiagramArchiveEntry,
    type DiagramArchivePort,
} from '../formats/index.js';

function createZipPort(): DiagramArchivePort {
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[i] = c >>> 0;
    }
    const crc32 = (data: Uint8Array): number => {
        let c = 0xffffffff;
        for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    return {
        ReadZip(bytes: Uint8Array): Map<string, Uint8Array> {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let eocd = -1;
            for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65557); i--) {
                if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
            }
            const total = view.getUint16(eocd + 10, true);
            let cd = view.getUint32(eocd + 16, true);
            const map = new Map<string, Uint8Array>();
            for (let i = 0; i < total; i++) {
                const method = view.getUint16(cd + 10, true);
                const compSize = view.getUint32(cd + 20, true);
                const nameLen = view.getUint16(cd + 28, true);
                const extraLen = view.getUint16(cd + 30, true);
                const commentLen = view.getUint16(cd + 32, true);
                const lfhOff = view.getUint32(cd + 42, true);
                const rawName = DecodeDiagramUtf8(bytes.subarray(cd + 46, cd + 46 + nameLen));
                cd += 46 + nameLen + extraLen + commentLen;
                const safeName = NormalizeDiagramArchivePath(rawName);
                const lNameLen = view.getUint16(lfhOff + 26, true);
                const lExtraLen = view.getUint16(lfhOff + 28, true);
                const start = lfhOff + 30 + lNameLen + lExtraLen;
                const slice = bytes.subarray(start, start + compSize);
                map.set(safeName, method === 0 ? slice.slice() : new Uint8Array(inflateRawSync(slice)));
            }
            return map;
        },
        WriteZip(entries: readonly DiagramArchiveEntry[]): Uint8Array {
            const localParts: Uint8Array[] = [];
            const centralParts: Uint8Array[] = [];
            let offset = 0;
            for (const entry of entries) {
                const nameBytes = EncodeDiagramUtf8(NormalizeDiagramArchivePath(entry.Name));
                const crc = crc32(entry.Data);
                const deflated = new Uint8Array(deflateRawSync(entry.Data));
                const lfh = new Uint8Array(30 + nameBytes.byteLength);
                const lv = new DataView(lfh.buffer);
                lv.setUint32(0, 0x04034b50, true);
                lv.setUint16(4, 20, true);
                lv.setUint16(6, 0x0800, true);
                lv.setUint16(8, 8, true);
                lv.setUint32(14, crc, true);
                lv.setUint32(18, deflated.byteLength, true);
                lv.setUint32(22, entry.Data.byteLength, true);
                lv.setUint16(26, nameBytes.byteLength, true);
                lfh.set(nameBytes, 30);

                const cdh = new Uint8Array(46 + nameBytes.byteLength);
                const cv = new DataView(cdh.buffer);
                cv.setUint32(0, 0x02014b50, true);
                cv.setUint16(4, 20, true);
                cv.setUint16(6, 20, true);
                cv.setUint16(8, 0x0800, true);
                cv.setUint16(10, 8, true);
                cv.setUint32(16, crc, true);
                cv.setUint32(20, deflated.byteLength, true);
                cv.setUint32(24, entry.Data.byteLength, true);
                cv.setUint16(28, nameBytes.byteLength, true);
                cv.setUint32(42, offset, true);
                cdh.set(nameBytes, 46);
                localParts.push(lfh, deflated);
                centralParts.push(cdh);
                offset += lfh.byteLength + deflated.byteLength;
            }
            const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
            const eocd = new Uint8Array(22);
            const ev = new DataView(eocd.buffer);
            ev.setUint32(0, 0x06054b50, true);
            ev.setUint16(8, entries.length, true);
            ev.setUint16(10, entries.length, true);
            ev.setUint32(12, centralSize, true);
            ev.setUint32(16, offset, true);
            const out = new Uint8Array(offset + centralSize + 22);
            let cur = 0;
            for (const p of localParts) { out.set(p, cur); cur += p.byteLength; }
            for (const p of centralParts) { out.set(p, cur); cur += p.byteLength; }
            out.set(eocd, cur);
            return out;
        },
        InflateRaw: (b, max) => new Uint8Array(inflateRawSync(b, { maxOutputLength: max })),
        DeflateRaw: (b) => new Uint8Array(deflateRawSync(b)),
        NormalizePath: NormalizeDiagramArchivePath,
        EncodeUtf8: EncodeDiagramUtf8,
        DecodeUtf8: DecodeDiagramUtf8,
        EncodeBase64: EncodeDiagramBase64,
        DecodeBase64: DecodeDiagramBase64Strict,
    };
}

describe('PR1-S13: Standard Import (.lucid) codec and budgets', () => {
    it('imports Standard Import v1 JSON with endpoint variants, groups, layers, and loss markers', () => {
        const standardJson = JSON.stringify({
            version: 1,
            title: 'ICF Member Renewal — Claire Dubois',
            pages: [
                {
                    id: 'p1',
                    title: 'Renewal Signals',
                    layers: [
                        { id: 'lay-main', name: 'Main', visible: true, locked: false, itemIds: ['s1', 's2', 'g1', 'l1'] },
                        { id: 'lay-audit', name: 'Audit', visible: false, locked: true, itemIds: ['s3'] },
                    ],
                    shapes: [
                        {
                            id: 's1',
                            type: 'terminator',
                            boundingBox: { x: 40, y: 80, w: 160, h: 64 },
                            text: 'Renewal Intake',
                            style: { stroke: { color: '#0076b6' } },
                        },
                        {
                            id: 's2',
                            type: 'decision',
                            boundingBox: { x: 280, y: 70, w: 140, h: 84, rotation: 0.2 },
                            text: 'Engagement Tier?',
                        },
                        {
                            id: 's3',
                            type: 'exoticCustomWidget',
                            boundingBox: { x: 500, y: 80, w: 140, h: 64 },
                            text: 'Audit Stamp',
                        },
                    ],
                    groups: [{ id: 'g1', title: 'Triage Phase', members: ['s1', 's2'] }],
                    lines: [
                        {
                            id: 'l1',
                            lineType: 'orthogonal',
                            endpoint1: { type: 'shapeEndpoint', shapeId: 's1', position: { x: 1, y: 0.5 }, style: 'none' },
                            endpoint2: { type: 'shapeEndpoint', shapeId: 's2', position: { x: 0, y: 0.5 }, style: 'arrow' },
                            text: [{ text: 'Score', position: 0.5, side: 'middle' }],
                            style: { stroke: { color: '#475569', style: 'dashed' } },
                        },
                        {
                            id: 'l-line-to-line',
                            endpoint1: { type: 'lineEndpoint', lineId: 'l1', position: 0.5 },
                            endpoint2: { type: 'shapeEndpoint', shapeId: 's3' },
                        },
                        {
                            id: 'l-detached',
                            endpoint1: { type: 'positionEndpoint', position: { x: 10, y: 10 } },
                            endpoint2: { type: 'shapeEndpoint', shapeId: 's2' },
                        },
                    ],
                },
            ],
        });

        const res = ImportLucidDiagram(standardJson);
        expect(res.Format).toBe('lucid');
        expect(res.Document.Title).toBe('ICF Member Renewal — Claire Dubois');
        expect(res.Document.Layers).toHaveLength(2);
        expect(res.Document.Layers?.[1]?.Visible).toBe(false);
        expect(res.Document.Groups).toHaveLength(1);
        expect(res.Document.Nodes).toHaveLength(3);
        expect(res.Document.Edges).toHaveLength(1);

        const edge = res.Document.Edges[0]!;
        expect(edge.Label).toBe('Score');
        expect(edge.LineStyle).toBe('dashed');
        expect(edge.SourceSide).toBe('right');
        expect(edge.TargetSide).toBe('left');

        expect(res.Warnings.some((w) => w.Code === 'LUCID_SHAPE_ROTATION_APPROXIMATED')).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'LUCID_UNSUPPORTED_SHAPE')).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'LUCID_LINE_TO_LINE_ATTACHMENT')).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'LUCID_DETACHED_LINE_ENDPOINT')).toBe(true);
    });

    it('round-trips Standard Import ZIP archive with root document.json and enforces limits & external asset rejection', () => {
        const archive = createZipPort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-cert-review',
            Title: 'ICF Certification Renewal',
            Pages: [{ ID: 'p1', Name: 'Review', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'Evidence Check',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 420, Height: 180 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'start-end',
                    Label: 'Evidence Intake',
                    Position: { X: 40, Y: 60 },
                    Size: { Width: 150, Height: 60 },
                    Ports: [],
                },
                {
                    ID: 'n2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'process',
                    Label: 'Completion Check',
                    Position: { X: 250, Y: 60 },
                    Size: { Width: 160, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'n1',
                    TargetNodeID: 'n2',
                    SourceSide: 'right',
                    TargetSide: 'left',
                    Label: 'Verified',
                    EndMarker: 'arrow',
                },
            ],
        };

        const exported = ExportLucidDiagram(doc, { Format: 'lucid', Archive: archive });
        expect(exported.FileName).toMatch(/\.lucid$/);
        const reopened = ImportLucidDiagram(exported.Bytes, { Archive: archive });
        expect(reopened.Document.Nodes).toHaveLength(2);
        expect(reopened.Document.Groups).toHaveLength(1);
        expect(reopened.Document.Edges).toHaveLength(1);
        expect(reopened.Document.Edges[0]?.Label).toBe('Verified');

        // Reject external asset URL
        const externalAsset = JSON.stringify({
            version: 1,
            pages: [
                {
                    id: 'p1',
                    shapes: [
                        { id: 's1', type: 'process', boundingBox: { x: 0, y: 0, w: 100, h: 50 }, imageUrl: 'https://evil.example/a.png' },
                    ],
                },
            ],
        });
        expect(() => ImportLucidDiagram(externalAsset)).toThrow(/LUCID_EXTERNAL_ASSET_REJECTED/);

        // Reject unsupported version
        expect(() => ImportLucidDiagram(JSON.stringify({ version: 99, pages: [] }))).toThrow(/LUCID_UNSUPPORTED_VERSION/);

        // Reject oversize data entry in ZIP
        const bigDataZip = archive.WriteZip([
            { Name: 'document.json', Data: EncodeDiagramUtf8(JSON.stringify({ version: 1, pages: [{ id: 'p1', shapes: [] }] })) },
            { Name: 'data/rows.csv', Data: EncodeDiagramUtf8('x'.repeat(2048)) },
        ]);
        expect(() =>
            ImportLucidDiagram(bigDataZip, {
                Archive: archive,
                Limits: { StandardImportMaxDataBytes: 512 },
            }),
        ).toThrow(/LUCID_DATA_LIMIT_EXCEEDED/);
    });

    it('F-4, F-14, F-16: supports published Standard Import schema (items/title/top-level stroke/elbow/endpoints), omits unset side positions, resolves ports, and handles ID collisions', () => {
        const publishedDoc = JSON.stringify({
            version: 1,
            title: 'ICF Artisan Standards — Published SI Fixture',
            pages: [
                {
                    id: 'page.1',
                    title: 'Published SI Page',
                    layers: [
                        { id: 'lay.1', title: 'Primary Flow', visible: true, locked: false, layerIndex: 0, items: ['node.1', 'node_1', 'grp1', 'line1'] },
                        { id: 'lay_1', title: 'Review Overlay', visible: false, locked: true, layerIndex: 1, items: [] },
                    ],
                    shapes: [
                        {
                            id: 'node.1',
                            type: 'process',
                            boundingBox: { x: 40, y: 60, w: 160, h: 70, rotation: 30 },
                            text: 'Intake Entry',
                        },
                        {
                            id: 'node_1',
                            type: 'offPageLink',
                            targetPageId: 'page.2',
                            boundingBox: { x: 320, y: 60, w: 140, h: 70 },
                            text: 'Escalation Page',
                        },
                    ],
                    groups: [
                        { id: 'grp1', items: ['node.1', 'node_1'], note: 'ICF Judging Group' },
                    ],
                    lines: [
                        {
                            id: 'line1',
                            lineType: 'elbow',
                            endpoint1: { type: 'shapeEndpoint', shapeId: 'node.1', style: 'composition' },
                            endpoint2: { type: 'shapeEndpoint', shapeId: 'node_1', style: 'zeroOrMore' },
                            elbowControlPoints: [{ x: 250, y: 95 }, { x: 250, y: 120 }],
                            stroke: { color: '#0076b6', width: 3, style: 'dashed' },
                            text: [{ text: 'Contains', position: 0.5, side: 'middle' }],
                        },
                        {
                            id: 'line2',
                            lineType: 'straight',
                            endpoint1: { type: 'shapeEndpoint', shapeId: 'node.1', style: 'aggregation' },
                            endpoint2: { type: 'shapeEndpoint', shapeId: 'node_1', style: 'bpmnConditional' },
                            joints: [{ x: 240, y: 80 }],
                            stroke: { color: '#475569', width: 1.5, style: 'dotted' },
                        },
                    ],
                },
                {
                    id: 'page.2',
                    title: 'Escalation Target',
                    shapes: [],
                    lines: [],
                },
            ],
        });

        const imported = ImportLucidDiagram(publishedDoc);
        // Layer titles and colliding layer/shape IDs resolved cleanly
        expect(imported.Document.Layers?.filter((l) => l.PageID === imported.Document.Pages?.[0]?.ID).map((l) => l.Name)).toEqual(['Primary Flow', 'Review Overlay']);
        expect(imported.Document.Nodes).toHaveLength(2);
        expect(new Set(imported.Document.Nodes.map((n) => n.ID)).size).toBe(2);
        expect(imported.Document.Nodes.find((n) => n.Label === 'Escalation Page')?.Kind).toBe('page-reference');
        expect(imported.Document.Nodes.find((n) => n.Label === 'Escalation Page')?.TargetPageID).toBe(imported.Document.Pages?.[1]?.ID);

        // Group populated from `group.items` with computed bounding box (not empty 0,0 240x140)
        expect(imported.Document.Groups).toHaveLength(1);
        expect(imported.Document.Groups[0]?.Label).toBe('ICF Judging Group');
        expect(imported.Document.Groups[0]?.Position.X).toBe(16);
        expect(imported.Document.Nodes.every((n) => n.GroupID === imported.Document.Groups[0]?.ID)).toBe(true);

        // Rotation warning uses degrees
        expect(imported.Warnings.some((w) => w.Code === 'LUCID_SHAPE_ROTATION_APPROXIMATED' && w.Message.includes('30 deg'))).toBe(true);

        // Line 1: top-level stroke, elbowControlPoints, composition -> diamond, zeroOrMore -> zero-or-many, unset sides remain undefined
        const l1 = imported.Document.Edges.find((e) => e.Label === 'Contains')!;
        expect(l1.Routing).toBe('orthogonal');
        expect(l1.Color).toBe('#0076b6');
        expect(l1.StrokeWidth).toBe(3);
        expect(l1.LineStyle).toBe('dashed');
        expect(l1.StartMarker).toBe('diamond');
        expect(l1.EndMarker).toBe('zero-or-many');
        expect(l1.TargetCardinality).toBe('zero-or-many');
        expect(l1.Waypoints).toEqual([{ X: 250, Y: 95 }, { X: 250, Y: 120 }]);
        expect(l1.SourceSide).toBeUndefined();
        expect(l1.TargetSide).toBeUndefined();

        // Line 2: aggregation -> open-diamond, unknown endpoint style emits loss
        const l2 = imported.Document.Edges.find((e) => e.ID !== l1.ID)!;
        expect(l2.StartMarker).toBe('open-diamond');
        expect(l2.Waypoints).toEqual([{ X: 240, Y: 80 }]);
        expect(imported.Losses.some((loss) => loss.Code === 'LUCID_UNSUPPORTED_ENDPOINT_STYLE')).toBe(true);

        // Export emits published schema only (items, title, top-level stroke, elbow/elbowControlPoints, composition/zeroOrMore, omits unset side positions, derives port ratios)
        const portDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-export-si',
            Title: 'Published SI Export',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Flow Layer', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Phase 1', Position: { X: -4, Y: -8 }, Size: { Width: 408, Height: 132 } }],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'A',
                    Position: { X: 20, Y: 40 }, Size: { Width: 140, Height: 60 },
                    Ports: [{ ID: 'n1-p', Direction: 'both', Side: 'right', OffsetRatio: 0.25 }],
                },
                {
                    ID: 'n2', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'B',
                    Position: { X: 240, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-free', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2',
                    Routing: 'orthogonal', StartMarker: 'diamond', EndMarker: 'zero-or-many', TargetCardinality: 'zero-or-many',
                    Waypoints: [{ X: 190, Y: 70 }],
                },
                {
                    ID: 'e-port', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', SourcePortID: 'n1-p', TargetNodeID: 'n2',
                    Routing: 'straight', StartMarker: 'open-diamond', EndMarker: 'circle',
                },
            ],
        };

        const out = ExportLucidDiagram(portDoc, { Format: 'lucid', Strict: true });
        const emitted = JSON.parse(DecodeDiagramUtf8(out.Bytes)) as {
            pages: Array<{
                layers: Array<Record<string, unknown>>;
                groups: Array<Record<string, unknown>>;
                lines: Array<Record<string, unknown>>;
            }>;
        };
        const p0 = emitted.pages[0]!;
        expect(p0.layers[0]?.title).toBe('Flow Layer');
        expect(p0.layers[0]?.items).toBeDefined();
        expect(p0.layers[0]?.name).toBeUndefined();
        expect(p0.groups[0]?.items).toEqual(['n1', 'n2']);
        expect(p0.groups[0]?.members).toBeUndefined();

        const freeLine = p0.lines.find((l) => l.id === 'e-free') as Record<string, unknown>;
        expect(freeLine.lineType).toBe('elbow');
        expect(freeLine.stroke).toBeDefined();
        expect(freeLine.style).toBeUndefined();
        expect(freeLine.elbowControlPoints).toEqual([{ x: 190, y: 70 }]);
        expect((freeLine.endpoint1 as Record<string, unknown>).position).toBeUndefined();
        expect((freeLine.endpoint1 as Record<string, unknown>).style).toBe('composition');
        expect((freeLine.endpoint2 as Record<string, unknown>).position).toBeUndefined();
        expect((freeLine.endpoint2 as Record<string, unknown>).style).toBe('zeroOrMore');

        const portLine = p0.lines.find((l) => l.id === 'e-port') as Record<string, unknown>;
        expect((portLine.endpoint1 as Record<string, unknown>).position).toEqual({ x: 1, y: 0.25 });
        expect((portLine.endpoint1 as Record<string, unknown>).style).toBe('aggregation');
        expect((portLine.endpoint2 as Record<string, unknown>).style).toBe('closedCircle');

        // Re-importing the unset-side edge keeps SourceSide & TargetSide undefined (not pinned 'left')
        const roundTripped = ImportLucidDiagram(out.Bytes);
        const reFree = roundTripped.Document.Edges.find((e) => e.ID.endsWith('e_free') || e.ID.endsWith('e-free'));
        expect(reFree?.SourceSide).toBeUndefined();
        expect(reFree?.TargetSide).toBeUndefined();
    });

    it('Cycle 3 F-2: handles large nested group hierarchies in near-linear time, de-duplicates items, budgets memberships, and checks abort', () => {
        // 1. Adversarial membership bomb (2,000 groups x 20 duplicate items = 40,000 raw items > 20,000 membership budget) fails fast
        const bombGroups = Array.from({ length: 2_000 }, (_, i) => ({
            id: `g${i}`,
            items: Array.from({ length: 20 }, () => 'g0'),
        }));
        const bombJson = JSON.stringify({ version: 1, pages: [{ id: 'p1', shapes: [], groups: bombGroups, lines: [] }] });
        const tBomb = performance.now();
        expect(() => ImportLucidDiagram(bombJson)).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
        expect(performance.now() - tBomb).toBeLessThan(500);

        // 2. Scaling valid nested hierarchy: 1,500 nested groups in a chain with duplicate refs & cycle back-edges completes fast
        const chainGroups = Array.from({ length: 1_500 }, (_, i) => ({
            id: `g${i}`,
            items: i + 1 < 1_500 ? [`g${i + 1}`, `g${i + 1}`, 'g0'] : ['g0', 'g1'],
        }));
        const chainJson = JSON.stringify({
            version: 1,
            pages: [{
                id: 'p1',
                shapes: [{ id: 's1', type: 'process', boundingBox: { x: 20, y: 20, w: 120, h: 60 }, text: 'Leaf' }],
                groups: chainGroups,
                lines: [],
            }],
        });
        const tChain = performance.now();
        const res = ImportLucidDiagram(chainJson);
        expect(performance.now() - tChain).toBeLessThan(500);
        expect(res.Document.Groups).toHaveLength(1_500);
        // Root g0 has no parent (cycle back-edge rejected); g1..g1499 form an acyclic chain
        const g0 = res.Document.Groups.find((g) => g.ID === 'page-p1-g-g0');
        const g1 = res.Document.Groups.find((g) => g.ID === 'page-p1-g-g1');
        expect(g0?.ParentGroupID).toBeUndefined();
        expect(g1?.ParentGroupID).toBe('page-p1-g-g0');

        // 3. Respects abort signal
        expect(() => ImportLucidDiagram(chainJson, { Signal: { aborted: true } })).toThrow(/ABORTED/);
    });

    it('Cycle 3 F-8: round-trips page-reference targetPageId cleanly under Strict and reports losses for unemitted node metadata', () => {
        const refDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-si-pageref',
            Title: 'ICF Page Reference',
            Pages: [
                { ID: 'p1', Name: 'Primary', Order: 0 },
                { ID: 'p2', Name: 'Escalation', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-link', PageID: 'p1', LayerID: 'l1', Kind: 'page-reference', TargetPageID: 'p2',
                    Label: 'Open Escalation', Position: { X: 40, Y: 40 }, Size: { Width: 150, Height: 60 }, Ports: [],
                },
            ],
            Edges: [],
        };

        // Emits documented gotoPage action with 0 losses and round-trips cleanly
        const strictOut = ExportLucidDiagram(refDoc, { Format: 'lucid', Strict: true });
        expect(strictOut.Losses).toHaveLength(0);
        const raw = JSON.parse(DecodeDiagramUtf8(strictOut.Bytes)) as { pages: Array<{ shapes: Array<Record<string, unknown>> }> };
        expect(raw.pages[0]?.shapes[0]?.targetPageId).toBeUndefined();
        expect(raw.pages[0]?.shapes[0]?.actions).toEqual([{ type: 'gotoPage', pageId: 'p2' }]);

        const reopened = ImportLucidDiagram(strictOut.Bytes);
        expect(reopened.Losses).toHaveLength(0);
        const reNode = reopened.Document.Nodes[0]!;
        expect(reNode.Kind).toBe('page-reference');
        expect(reNode.TargetPageID).toBe(reopened.Document.Pages?.[1]?.ID);

        // Unemitted node metadata fields report LUCID_NODE_METADATA_LOST and fail Strict:true
        const metaDoc: DiagramDocument = {
            ...refDoc,
            Nodes: [{
                ...refDoc.Nodes[0]!,
                Subtitle: 'Escalation handoff',
                Description: 'ICF chair review',
                Status: 'warning',
                Icon: 'fa-share',
                Badges: [{ Label: 'Owner', Value: 'Claire' }],
            }],
        };
        const metaOut = ExportLucidDiagram(metaDoc, { Format: 'lucid' });
        expect(metaOut.Losses.some((l) => l.Code === 'LUCID_NODE_METADATA_LOST' && l.Message.includes('Subtitle'))).toBe(true);
        expect(() => ExportLucidDiagram(metaDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 4 F-8: resolves nested group layers from first descendant node on non-first layer and warns on member layer changes', () => {
        // 1. Exact repro: s1 on non-first layer L2, g1=[s1], g2=[g1] (neither group listed in any layer)
        const nestedNonFirst = JSON.stringify({
            version: 1,
            title: 'ICF Nested Layer Hierarchy',
            pages: [{
                id: 'p1',
                layers: [
                    { id: 'L1', title: 'Base', visible: true, locked: false, layerIndex: 0, items: [] },
                    { id: 'L2', title: 'Jury Overlay', visible: true, locked: false, layerIndex: 1, items: ['s1'] },
                ],
                shapes: [
                    { id: 's1', type: 'process', boundingBox: { x: 40, y: 40, w: 140, h: 60 }, text: 'Claire Review' },
                ],
                groups: [
                    { id: 'g1', items: ['s1'], note: 'Inner Group' },
                    { id: 'g2', items: ['g1'], note: 'Outer Group' },
                ],
                lines: [],
            }],
        });

        const res = ImportLucidDiagram(nestedNonFirst);
        const layer2 = res.Document.Layers!.find((l) => l.Name === 'Jury Overlay')!;
        expect(res.Document.Nodes[0]?.LayerID).toBe(layer2.ID);
        expect(res.Document.Groups.every((g) => g.LayerID === layer2.ID)).toBe(true);
        expect(res.Warnings.filter((w) => w.Code === 'LUCID_GROUP_MEMBER_LAYER_NORMALIZED')).toHaveLength(0);

        // 2. Mixed-layer members inside nested group hierarchy normalize to root's resolved layer with warning
        const mixedLayers = JSON.stringify({
            version: 1,
            title: 'ICF Mixed Layer Normalization',
            pages: [{
                id: 'p1',
                layers: [
                    { id: 'L1', title: 'Base', visible: true, locked: false, layerIndex: 0, items: ['s2'] },
                    { id: 'L2', title: 'Jury Overlay', visible: true, locked: false, layerIndex: 1, items: ['s1'] },
                ],
                shapes: [
                    { id: 's1', type: 'process', boundingBox: { x: 40, y: 40, w: 140, h: 60 }, text: 'On L2' },
                    { id: 's2', type: 'process', boundingBox: { x: 220, y: 40, w: 140, h: 60 }, text: 'On L1' },
                ],
                groups: [
                    { id: 'g2', items: ['g1'], note: 'Outer Declared First' },
                    { id: 'g1', items: ['s1', 's2'], note: 'Inner Declared Second' },
                ],
                lines: [],
            }],
        });

        const mixedRes = ImportLucidDiagram(mixedLayers);
        const mixedL2 = mixedRes.Document.Layers!.find((l) => l.Name === 'Jury Overlay')!;
        expect(mixedRes.Document.Nodes.every((n) => n.LayerID === mixedL2.ID)).toBe(true);
        expect(mixedRes.Document.Groups.every((g) => g.LayerID === mixedL2.ID)).toBe(true);
        const s2Node = mixedRes.Document.Nodes.find((n) => n.Label === 'On L1')!;
        expect(mixedRes.Warnings.some((w) => w.Code === 'LUCID_GROUP_MEMBER_LAYER_NORMALIZED' && w.ElementID === s2Node.ID)).toBe(true);
    });

    it('F-1: preserves source stacking order (ZIndex) for opposite-sorted IDs and >10 shapes on import and round trip', () => {
        const raw = JSON.stringify({
            version: 1,
            title: 'ICF Stacking Order',
            pages: [{
                id: 'p1',
                shapes: [
                    { id: 'z', type: 'process', boundingBox: { x: 20, y: 20, w: 200, h: 120 }, text: 'BACKDROP' },
                    { id: 'a', type: 'process', boundingBox: { x: 60, y: 50, w: 120, h: 60 }, text: 'FRONT' },
                ],
                lines: [],
                groups: [],
            }],
        });
        const imp = ImportLucidDiagram(raw);
        expect(imp.Document.Nodes.map((n) => n.Label)).toEqual(['BACKDROP', 'FRONT']);
        expect(imp.Document.Nodes[0]!.ZIndex!).toBeLessThan(imp.Document.Nodes[1]!.ZIndex!);

        // 12 nodes with ZIndex 0..11 retain exact paint order under Strict:true
        const twelveNodesDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-zorder-12',
            Title: 'ICF Lucid ZIndex 12',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: 12 }, (_, i) => ({
                ID: `item-${12 - i}`,
                PageID: 'p1',
                LayerID: 'l1',
                ZIndex: i * 2,
                Kind: 'process' as const,
                Label: `L${i}`,
                Position: { X: 20 + i * 20, Y: 40 },
                Size: { Width: 120, Height: 60 },
                Ports: [],
            })),
            Edges: [],
        };
        const strictOut = ExportLucidDiagram(twelveNodesDoc, { Format: 'lucid', Strict: true });
        expect(strictOut.Losses).toHaveLength(0);
        const reStrict = ImportLucidDiagram(strictOut.Bytes);
        expect(reStrict.Document.Nodes.map((n) => n.Label)).toEqual(Array.from({ length: 12 }, (_, i) => `L${i}`));

        // With an interleaved annotation, Lucid reports LUCID_ANNOTATION_CONVERTED_TO_SHAPE while still preserving exact paint order
        const withNoteDoc: DiagramDocument = {
            ...twelveNodesDoc,
            Annotations: [
                { ID: 'ann-mid', PageID: 'p1', LayerID: 'l1', ZIndex: 5, Kind: 'sticky', Text: 'MID_NOTE', Position: { X: 100, Y: 100 }, Size: { Width: 120, Height: 50 } },
            ],
        };
        expect(() => ExportLucidDiagram(withNoteDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        const out = ExportLucidDiagram(withNoteDoc, { Format: 'lucid' });
        expect(out.Losses.some((l) => l.Code === 'LUCID_ANNOTATION_CONVERTED_TO_SHAPE')).toBe(true);
        const re = ImportLucidDiagram(out.Bytes);
        const labels = re.Document.Nodes.map((n) => n.Label);
        expect(labels.indexOf('L0')).toBe(0);
        expect(labels.indexOf('L2')).toBe(2);
        expect(labels.indexOf('MID_NOTE')).toBe(3);
        expect(labels.indexOf('L3')).toBe(4);
        expect(labels.indexOf('L11')).toBe(12);
    });

    it('F-4: preserves swimlane Kind and bounds for populated and empty lanes and reports Orientation/AccentColor losses under Strict', () => {
        const laneDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-swimlanes',
            Title: 'ICF Swimlanes',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'lane-pop', PageID: 'p1', LayerID: 'l1', ZIndex: 0, Kind: 'swimlane', Label: 'Populated Lane',
                    Position: { X: 500, Y: 500 }, Size: { Width: 900, Height: 300 },
                },
                {
                    ID: 'lane-empty', PageID: 'p1', LayerID: 'l1', ZIndex: 1, Kind: 'swimlane', Label: 'Empty Lane',
                    Position: { X: 500, Y: 850 }, Size: { Width: 900, Height: 300 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'lane-pop', Kind: 'process', Label: 'Task',
                    Position: { X: 600, Y: 600 }, Size: { Width: 100, Height: 50 }, Ports: [],
                },
            ],
            Edges: [],
        };

        const strictOut = ExportLucidDiagram(laneDoc, { Format: 'lucid', Strict: true });
        expect(strictOut.Losses).toHaveLength(0);
        const reopened = ImportLucidDiagram(strictOut.Bytes);
        const pop = reopened.Document.Groups.find((g) => g.Label === 'Populated Lane')!;
        const empty = reopened.Document.Groups.find((g) => g.Label === 'Empty Lane')!;
        expect(pop.Kind).toBe('swimlane');
        expect(pop.Position).toEqual({ X: 500, Y: 500 });
        expect(pop.Size).toEqual({ Width: 900, Height: 300 });
        expect(empty.Kind).toBe('swimlane');
        expect(empty.Position).toEqual({ X: 500, Y: 850 });
        expect(empty.Size).toEqual({ Width: 900, Height: 300 });

        // Orientation: 'vertical' & AccentColor round-trip cleanly via documented swimLanes shape
        const styledLaneDoc: DiagramDocument = {
            ...laneDoc,
            Groups: [{ ...laneDoc.Groups[0]!, Orientation: 'vertical', AccentColor: '#0076b6' }],
        };
        const styledOut = ExportLucidDiagram(styledLaneDoc, { Format: 'lucid', Strict: true });
        expect(styledOut.Losses).toHaveLength(0);
        const styledRe = ImportLucidDiagram(styledOut.Bytes);
        expect(styledRe.Document.Groups[0]?.Orientation).toBe('vertical');
        expect(styledRe.Document.Groups[0]?.AccentColor).toBe('#0076b6');

        // Unemitted swimlane fields (Subtitle, Locked, Collapsed) report LUCID_GROUP_METADATA_LOST and fail Strict:true
        const lossyLaneDoc: DiagramDocument = {
            ...laneDoc,
            Groups: [{ ...laneDoc.Groups[0]!, Subtitle: 'Jury Track', Locked: true, Collapsed: true }],
        };
        const lossyLaneOut = ExportLucidDiagram(lossyLaneDoc, { Format: 'lucid' });
        expect(lossyLaneOut.Losses.some((l) => l.Code === 'LUCID_GROUP_METADATA_LOST' && l.Message.includes('Locked') && l.Message.includes('Subtitle'))).toBe(true);
        expect(() => ExportLucidDiagram(lossyLaneDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('F-6 & F-9: rejects 150,000 empty Lucid layers with DiagramFormatError (no RangeError) and enforces 2 MB export document limit', () => {
        // F-6: 150,000 empty layers inside 2 MB and token cap throws ELEMENT_LIMIT_EXCEEDED, never RangeError
        const manyLayersJson = `{"version":1,"pages":[{"id":"p1","shapes":[],"layers":[${Array.from({ length: 150_000 }, () => '{}').join(',')}]}]}`;
        let layerErr: unknown;
        try { ImportLucidDiagram(manyLayersJson); } catch (e) { layerErr = e; }
        expect(layerErr).toBeInstanceOf(Error);
        expect((layerErr as { name?: string; Code?: string }).name).toBe('DiagramFormatError');
        expect((layerErr as { Code?: string }).Code).toBe('ELEMENT_LIMIT_EXCEEDED');

        // F-9: 6,000 simple nodes compactly serialize under 2 MB and re-import cleanly
        const nodes6k: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-6k',
            Title: 'ICF 6K Nodes',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: 6_000 }, (_, i) => ({
                ID: `n${i}`, PageID: 'p1', LayerID: 'l1', Kind: 'process' as const, Label: `S${i}`,
                Position: { X: (i % 100) * 160, Y: Math.floor(i / 100) * 80 }, Size: { Width: 120, Height: 50 }, Ports: [],
            })),
            Edges: [],
        };
        const compact6k = ExportLucidDiagram(nodes6k, { Format: 'lucid' });
        expect(compact6k.Bytes.byteLength).toBeLessThanOrEqual(2_000_000);
        const re6k = ImportLucidDiagram(compact6k.Bytes);
        expect(re6k.Document.Nodes).toHaveLength(6_000);

        // Oversize export (6,000 nodes with pretty printing or lower document budget) throws LUCID_DOCUMENT_LIMIT_EXCEEDED before returning
        expect(() => ExportLucidDiagram(nodes6k, { Format: 'lucid', PrettyJson: true })).toThrow(/LUCID_DOCUMENT_LIMIT_EXCEEDED/);
        expect(() => ExportLucidDiagram(nodes6k, { Format: 'lucid', Limits: { StandardImportMaxDocumentBytes: 50_000 } })).toThrow(/LUCID_DOCUMENT_LIMIT_EXCEEDED/);
    });

    it('Cycle 6 F-3 & F-7: preserves interleaved edge/shape ZIndex and off-center ports (0.2) under Strict and reports annotation/triangle/custom-node losses', () => {
        // F-7 exact repro: edge at ZIndex 1 beneath nodes at ZIndex 5/6/7 round-trips beneath all three nodes under Strict:true
        const zDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-edge-below',
            Title: 'ICF Edge Below Shapes',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', ZIndex: 5, Kind: 'process', Label: 'First', Position: { X: 40, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [{ ID: 'p-out', Direction: 'both', Side: 'right', OffsetRatio: 0.2 }] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', ZIndex: 6, Kind: 'process', Label: 'Second', Position: { X: 260, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [{ ID: 'p-in', Direction: 'both', Side: 'left', OffsetRatio: 0.8 }] },
                { ID: 'n3', PageID: 'p1', LayerID: 'l1', ZIndex: 7, Kind: 'process', Label: 'Third', Position: { X: 480, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [
                {
                    ID: 'e-under', PageID: 'p1', LayerID: 'l1', ZIndex: 1,
                    SourceNodeID: 'n1', SourcePortID: 'p-out',
                    TargetNodeID: 'n2', TargetPortID: 'p-in',
                    EndMarker: 'arrow',
                },
            ],
        };
        const zOut = ExportLucidDiagram(zDoc, { Format: 'lucid', Strict: true });
        expect(zOut.Losses).toHaveLength(0);
        const zRe = ImportLucidDiagram(zOut.Bytes);
        const reEdge = zRe.Document.Edges[0]!;
        const reFirst = zRe.Document.Nodes.find((n) => n.Label === 'First')!;
        const reSecond = zRe.Document.Nodes.find((n) => n.Label === 'Second')!;
        const reThird = zRe.Document.Nodes.find((n) => n.Label === 'Third')!;
        // F-7: edge stays strictly below all 3 nodes
        expect(reEdge.ZIndex!).toBeLessThan(reFirst.ZIndex!);
        expect(reFirst.ZIndex!).toBeLessThan(reSecond.ZIndex!);
        expect(reSecond.ZIndex!).toBeLessThan(reThird.ZIndex!);
        // F-3: off-center port offset 0.2 & 0.8 round-trip as real DiagramPorts
        expect(reFirst.Ports.some((p) => p.Side === 'right' && p.OffsetRatio === 0.2)).toBe(true);
        expect(reSecond.Ports.some((p) => p.Side === 'left' && p.OffsetRatio === 0.8)).toBe(true);
        expect(reEdge.SourcePortID).toBe(reFirst.Ports[0]?.ID);
        expect(reEdge.TargetPortID).toBe(reSecond.Ports[0]?.ID);

        // F-3: triangle marker reports LUCID_EDGE_MARKER_LOST and fails Strict:true
        const triDoc: DiagramDocument = {
            ...zDoc,
            Edges: [{ ID: 'e-tri', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', EndMarker: 'triangle' }],
        };
        expect(ExportLucidDiagram(triDoc, { Format: 'lucid' }).Losses.some((l) => l.Code === 'LUCID_EDGE_MARKER_LOST')).toBe(true);
        expect(() => ExportLucidDiagram(triDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-3: annotations report LUCID_ANNOTATION_CONVERTED_TO_SHAPE and fail Strict:true
        for (const annKind of ['sticky', 'callout', 'label'] as const) {
            const annDoc: DiagramDocument = {
                ...zDoc, Nodes: [], Edges: [],
                Annotations: [{ ID: 'a1', PageID: 'p1', LayerID: 'l1', Kind: annKind, Text: 'Claire Note', Position: { X: 20, Y: 20 }, Size: { Width: 120, Height: 50 } }],
            };
            expect(ExportLucidDiagram(annDoc, { Format: 'lucid' }).Losses.some((l) => l.Code === 'LUCID_ANNOTATION_CONVERTED_TO_SHAPE')).toBe(true);
            expect(() => ExportLucidDiagram(annDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }

        // F-3: table-driven check over all 19 DiagramShapeKinds: round-trips or reports a loss
        const allKinds: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        for (const kind of allKinds) {
            const kDoc: DiagramDocument = {
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: `icf-lucid-kind-${kind}`,
                Pages: kind === 'page-reference' ? [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }] : [{ ID: 'p1', Name: 'P1', Order: 0 }],
                Layers: kind === 'page-reference'
                    ? [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }, { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false }]
                    : [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: `K-${kind}`, Position: { X: 20, Y: 20 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
                Edges: [],
            };
            const exp = ExportLucidDiagram(kDoc, { Format: 'lucid' });
            if (exp.Losses.length === 0) {
                const strictExp = ExportLucidDiagram(kDoc, { Format: 'lucid', Strict: true });
                const reK = ImportLucidDiagram(strictExp.Bytes);
                expect(reK.Document.Nodes[0]?.Kind).toBe(kind);
            } else {
                expect(() => ExportLucidDiagram(kDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }
    });

    it('Cycle 7 F-2, F-5, F-8, F-9: enforces linear ID sanitization, documented Standard Import schema (<=36-char IDs, sideWidth, swimLanes, no undocumented fields), DefaultRouting, and empty labels', () => {
        // Documented Standard Import v1 schema validator
        const DOCUMENTED_SHAPE_TYPES = new Set([
            'process', 'decision', 'terminator', 'database', 'predefinedProcess', 'data', 'document',
            'manualOperation', 'note', 'stickyNote', 'offPageLink', 'rectangleContainer', 'swimLanes', 'text',
        ]);
        const ID_RE = /^[a-zA-Z0-9_-]{1,36}$/;
        const assertValidStandardImportSchema = (bytes: Uint8Array): void => {
            const parsed = JSON.parse(DecodeDiagramUtf8(bytes)) as {
                version: number;
                title?: string;
                pages: Array<{
                    id: string;
                    title?: string;
                    shapes: Array<Record<string, unknown>>;
                    lines: Array<Record<string, unknown>>;
                    groups: Array<Record<string, unknown>>;
                    layers: Array<Record<string, unknown>>;
                }>;
            };
            expect(parsed.version).toBe(1);
            const allIds = new Set<string>();
            const pageIds = new Set<string>();
            const claimId = (id: unknown): string => {
                expect(typeof id).toBe('string');
                const str = id as string;
                expect(str).toMatch(ID_RE);
                expect(allIds.has(str)).toBe(false);
                allIds.add(str);
                return str;
            };
            for (const page of parsed.pages) pageIds.add(claimId(page.id));
            for (const page of parsed.pages) {
                const shapeIds = new Set<string>();
                const itemIds = new Set<string>();
                for (const s of page.shapes) {
                    const sid = claimId(s.id);
                    shapeIds.add(sid);
                    itemIds.add(sid);
                    expect(DOCUMENTED_SHAPE_TYPES.has(String(s.type))).toBe(true);
                    expect(s.targetPageId).toBeUndefined();
                    if (s.type === 'predefinedProcess') {
                        expect(typeof s.sideWidth).toBe('number');
                        expect((s.sideWidth as number) > 0).toBe(true);
                    }
                    if (s.type === 'swimLanes') {
                        expect(typeof s.vertical).toBe('boolean');
                        expect(Array.isArray(s.lanes)).toBe(true);
                        expect((s.lanes as unknown[]).length).toBeGreaterThan(0);
                    }
                    if (Array.isArray(s.actions)) {
                        for (const act of s.actions as Array<Record<string, unknown>>) {
                            if (act.type === 'gotoPage') expect(pageIds.has(String(act.pageId))).toBe(true);
                        }
                    }
                }
                for (const l of page.lines) {
                    itemIds.add(claimId(l.id));
                    const ep1 = l.endpoint1 as Record<string, unknown>;
                    const ep2 = l.endpoint2 as Record<string, unknown>;
                    expect(shapeIds.has(String(ep1.shapeId))).toBe(true);
                    expect(shapeIds.has(String(ep2.shapeId))).toBe(true);
                }
                for (const g of page.groups) {
                    itemIds.add(claimId(g.id));
                    // No undocumented group boundingBox or type fields
                    expect(g.boundingBox).toBeUndefined();
                    expect(g.type).toBeUndefined();
                    expect(Array.isArray(g.items)).toBe(true);
                }
                for (const g of page.groups) {
                    for (const ref of g.items as string[]) expect(itemIds.has(ref)).toBe(true);
                }
                for (const layer of page.layers) {
                    claimId(layer.id);
                    // No undocumented layer visible or locked fields
                    expect(layer.visible).toBeUndefined();
                    expect(layer.locked).toBeUndefined();
                    for (const ref of (layer.items as string[]) ?? []) expect(itemIds.has(ref)).toBe(true);
                }
            }
        };

        // F-5 exact repro: UUID page, shape, and layer IDs re-export under Strict:true with <=36-char IDs and valid references
        const uuidInput = JSON.stringify({
            version: 1,
            title: 'ICF UUID Roundtrip',
            pages: [{
                id: '550e8400-e29b-41d4-a716-446655440000',
                title: 'Main',
                layers: [{ id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8', title: 'Base', layerIndex: 0, items: ['f47ac10b-58cc-4372-a567-0e02b2c3d479', 'c9bf9e57-1685-4c89-bafb-ff5af830be8a'] }],
                shapes: [
                    { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', type: 'predefinedProcess', sideWidth: 14, boundingBox: { x: 40, y: 40, w: 160, h: 60 }, text: 'Subflow' },
                    { id: 'c9bf9e57-1685-4c89-bafb-ff5af830be8a', type: 'process', boundingBox: { x: 260, y: 40, w: 140, h: 60 }, text: 'Step' },
                ],
                lines: [{
                    id: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
                    lineType: 'elbow',
                    endpoint1: { type: 'shapeEndpoint', shapeId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', style: 'none' },
                    endpoint2: { type: 'shapeEndpoint', shapeId: 'c9bf9e57-1685-4c89-bafb-ff5af830be8a', style: 'arrow' },
                }],
                groups: [{ id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed', items: ['f47ac10b-58cc-4372-a567-0e02b2c3d479', 'c9bf9e57-1685-4c89-bafb-ff5af830be8a'], note: 'Pair' }],
            }],
        });
        const uuidImported = ImportLucidDiagram(uuidInput);
        const uuidExported = ExportLucidDiagram(uuidImported.Document, { Format: 'lucid', Strict: true });
        assertValidStandardImportSchema(uuidExported.Bytes);
        const uuidReimported = ImportLucidDiagram(uuidExported.Bytes);
        expect(uuidReimported.Document.Nodes).toHaveLength(2);
        expect(uuidReimported.Document.Nodes.find((n) => n.Label === 'Subflow')?.Kind).toBe('subprocess');
        expect(uuidReimported.Document.Edges).toHaveLength(1);
        expect(uuidReimported.Document.Groups).toHaveLength(1);

        // F-5: actor, lifeline, callout, and table are mapped to documented 'process' with LUCID_NODE_KIND_LOST
        for (const unsupportedKind of ['actor', 'lifeline', 'callout', 'table'] as const) {
            const uDoc: DiagramDocument = {
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: `icf-lucid-unsup-${unsupportedKind}`,
                Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: unsupportedKind, Label: unsupportedKind, Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 }, Ports: [] }],
                Edges: [],
            };
            const uOut = ExportLucidDiagram(uDoc, { Format: 'lucid' });
            expect(uOut.Losses.some((l) => l.Code === 'LUCID_NODE_KIND_LOST')).toBe(true);
            expect(() => ExportLucidDiagram(uDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            assertValidStandardImportSchema(uOut.Bytes);
        }

        // F-5: hidden/locked layers omit visible/locked fields and report LUCID_LAYER_METADATA_LOST
        const hiddenLayerDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-hidden-layer',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Audit', Order: 0, Visible: false, Locked: true }],
            Groups: [],
            Nodes: [],
            Edges: [],
        };
        const hlOut = ExportLucidDiagram(hiddenLayerDoc, { Format: 'lucid' });
        expect(hlOut.Losses.some((l) => l.Code === 'LUCID_LAYER_METADATA_LOST' && l.Message.includes('Visible') && l.Message.includes('Locked'))).toBe(true);
        expect(() => ExportLucidDiagram(hiddenLayerDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        assertValidStandardImportSchema(hlOut.Bytes);

        // F-8: DefaultRouting 'straight' applies to edges with unset Routing
        const straightDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-default-straight',
            DefaultRouting: 'straight',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 20, Y: 20 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 200, Y: 20 }, Size: { Width: 100, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b' }],
        };
        const straightOut = ExportLucidDiagram(straightDoc, { Format: 'lucid', Strict: true });
        assertValidStandardImportSchema(straightOut.Bytes);
        const straightRe = ImportLucidDiagram(straightOut.Bytes);
        expect(straightRe.Document.Edges[0]?.Routing).toBe('straight');
        // F-9: Empty labels round-trip as '' with zero warnings
        expect(straightRe.Document.Nodes.map((n) => n.Label)).toEqual(['', '']);
        expect(straightRe.Warnings.filter((w) => w.Code === 'LUCID_MISSING_SHAPE_LABEL')).toHaveLength(0);

        // F-9: Missing text property on third-party Lucid shape emits warning when falling back to raw ID
        const missingTextIn = ImportLucidDiagram(JSON.stringify({
            version: 1,
            pages: [{ id: 'p1', shapes: [{ id: 'raw-box', type: 'process', boundingBox: { x: 0, y: 0, w: 100, h: 50 } }] }],
        }));
        expect(missingTextIn.Document.Nodes[0]?.Label).toBe('raw-box');
        expect(missingTextIn.Warnings.some((w) => w.Code === 'LUCID_MISSING_SHAPE_LABEL')).toBe(true);

        // F-2: 160,000 dots in shape ID imports in linear time (never quadratic regex backtracking)
        const longDotId = `a${'.'.repeat(160_000)}b`;
        const tDot = performance.now();
        const dotRes = ImportLucidDiagram(JSON.stringify({
            version: 1,
            pages: [{ id: 'p1', shapes: [{ id: longDotId, type: 'process', boundingBox: { x: 0, y: 0, w: 100, h: 50 }, text: 'Fast' }] }],
        }));
        expect(performance.now() - tDot).toBeLessThan(500);
        expect(dotRes.Document.Nodes).toHaveLength(1);
    });

    it('Cycle 8 F-1 & F-2: reports unattached/rich ports and custom flat/nested plain group bounds under Strict', () => {
        // F-1 exact repro: attached port with output/Label/Multiple and unattached port fail Strict:true
        const richPortDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-ports-f1',
            Title: 'ICF Lucid Ports',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'decision', Label: 'Gate',
                    Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 80 },
                    Ports: [
                        { ID: 'yes', Direction: 'output', Side: 'right', OffsetRatio: 0.25, Label: 'Approved', Multiple: true },
                        { ID: 'no', Direction: 'output', Side: 'bottom', Label: 'Denied' },
                    ],
                },
                {
                    ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Next',
                    Position: { X: 280, Y: 40 }, Size: { Width: 140, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', SourcePortID: 'yes', TargetNodeID: 'b' }],
        };
        const portOut = ExportLucidDiagram(richPortDoc, { Format: 'lucid' });
        expect(portOut.Losses.some((l) => l.Code === 'LUCID_UNATTACHED_PORT_LOST' && l.Message.includes("'no'"))).toBe(true);
        expect(
            portOut.Losses.some(
                (l) => l.Code === 'LUCID_PORT_METADATA_LOST' && l.Message.includes('Direction') && l.Message.includes('Label') && l.Message.includes('Multiple'),
            ),
        ).toBe(true);
        expect(() => ExportLucidDiagram(richPortDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        const disCatDoc: DiagramDocument = {
            ...richPortDoc,
            Nodes: [
                { ...richPortDoc.Nodes[0]!, Ports: [{ ID: 'yes', Direction: 'both', Side: 'right', OffsetRatio: 0.25, Disabled: true, Category: 'flow' }] },
                richPortDoc.Nodes[1]!,
            ],
        };
        const disOut = ExportLucidDiagram(disCatDoc, { Format: 'lucid' });
        expect(disOut.Losses.some((l) => l.Code === 'LUCID_PORT_METADATA_LOST' && l.Message.includes('Disabled') && l.Message.includes('Category'))).toBe(true);
        expect(() => ExportLucidDiagram(disCatDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-2 exact repro 1: flat non-empty plain group with custom bounds (0,0 800x600) vs rebuilt (126,102 208x132)
        const flatGroupDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-flat-group',
            Title: 'ICF Flat Group Bounds',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Outer', Position: { X: 0, Y: 0 }, Size: { Width: 800, Height: 600 } }],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Step', Position: { X: 150, Y: 150 }, Size: { Width: 160, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        const flatOut = ExportLucidDiagram(flatGroupDoc, { Format: 'lucid' });
        expect(flatOut.Losses.some((l) => l.Code === 'LUCID_GROUP_BOUNDS_LOST' && l.ElementID === 'g1')).toBe(true);
        expect(() => ExportLucidDiagram(flatGroupDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Matching member-derived bounds (126,102 208x132) pass Strict:true and round-trip identically
        const exactFlatDoc: DiagramDocument = {
            ...flatGroupDoc,
            Groups: [{ ...flatGroupDoc.Groups[0]!, Position: { X: 126, Y: 102 }, Size: { Width: 208, Height: 132 } }],
        };
        const exactFlatOut = ExportLucidDiagram(exactFlatDoc, { Format: 'lucid', Strict: true });
        expect(exactFlatOut.Losses).toHaveLength(0);
        const exactFlatRe = ImportLucidDiagram(exactFlatOut.Bytes);
        expect(exactFlatRe.Document.Groups[0]?.Position).toEqual({ X: 126, Y: 102 });
        expect(exactFlatRe.Document.Groups[0]?.Size).toEqual({ Width: 208, Height: 132 });

        // F-2 exact repro 2: nested plain groups with custom bounds (outer 400x300 shrinks to 256x204)
        const nestedGroupDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-nested-group',
            Title: 'ICF Nested Group Bounds',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [
                { ID: 'g-outer', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Outer', Position: { X: 0, Y: 0 }, Size: { Width: 400, Height: 300 } },
                { ID: 'g-inner', PageID: 'p1', LayerID: 'l1', Kind: 'group', ParentGroupID: 'g-outer', Label: 'Inner', Position: { X: 50, Y: 50 }, Size: { Width: 300, Height: 200 } },
            ],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g-inner', Kind: 'process', Label: 'Step', Position: { X: 150, Y: 150 }, Size: { Width: 160, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        const nestedOut = ExportLucidDiagram(nestedGroupDoc, { Format: 'lucid' });
        expect(nestedOut.Losses.some((l) => l.Code === 'LUCID_GROUP_BOUNDS_LOST' && l.ElementID === 'g-inner')).toBe(true);
        expect(nestedOut.Losses.some((l) => l.Code === 'LUCID_GROUP_BOUNDS_LOST' && l.ElementID === 'g-outer')).toBe(true);
        expect(() => ExportLucidDiagram(nestedGroupDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Exact member-derived nested bounds pass Strict:true and round-trip identically
        const exactNestedDoc: DiagramDocument = {
            ...nestedGroupDoc,
            Groups: [
                { ...nestedGroupDoc.Groups[0]!, Position: { X: 102, Y: 54 }, Size: { Width: 256, Height: 204 } },
                { ...nestedGroupDoc.Groups[1]!, Position: { X: 126, Y: 102 }, Size: { Width: 208, Height: 132 } },
            ],
        };
        const exactNestedOut = ExportLucidDiagram(exactNestedDoc, { Format: 'lucid', Strict: true });
        expect(exactNestedOut.Losses).toHaveLength(0);
        const exactNestedRe = ImportLucidDiagram(exactNestedOut.Bytes);
        const reOuter = exactNestedRe.Document.Groups.find((g) => g.Label === 'Outer')!;
        const reInner = exactNestedRe.Document.Groups.find((g) => g.Label === 'Inner')!;
        expect(reOuter.Position).toEqual({ X: 102, Y: 54 });
        expect(reOuter.Size).toEqual({ Width: 256, Height: 204 });
        expect(reInner.Position).toEqual({ X: 126, Y: 102 });
        expect(reInner.Size).toEqual({ Width: 208, Height: 132 });
    });

    it('Cycle 9 F-6, F-9 & F-10: flags centered port identity loss under Strict, preserves literal swimlane titles with angle brackets/entities, and rejects duplicate Lucid IDs', () => {
        // F-6 exact repro: centered authored port (OffsetRatio: 0.5 or omitted) reports LUCID_PORT_IDENTITY_LOST and fails Strict:true
        const centeredPortDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-center-port',
            Title: 'ICF Centered Port',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'From',
                    Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 },
                    Ports: [{ ID: 'p-center', Direction: 'both', Side: 'right', OffsetRatio: 0.5 }],
                },
                {
                    ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'To',
                    Position: { X: 260, Y: 40 }, Size: { Width: 140, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', SourcePortID: 'p-center', TargetNodeID: 'b' }],
        };
        const centerOut = ExportLucidDiagram(centeredPortDoc, { Format: 'lucid' });
        expect(centerOut.Losses.some((l) => l.Code === 'LUCID_PORT_IDENTITY_LOST' && l.ElementID === 'a')).toBe(true);
        expect(() => ExportLucidDiagram(centeredPortDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        const omittedOffsetDoc: DiagramDocument = {
            ...centeredPortDoc,
            Nodes: [
                { ...centeredPortDoc.Nodes[0]!, Ports: [{ ID: 'p-center', Direction: 'both', Side: 'right' }] },
                centeredPortDoc.Nodes[1]!,
            ],
        };
        expect(() => ExportLucidDiagram(omittedOffsetDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Off-center port passes Strict:true and preserves port on re-import
        const offCenterDoc: DiagramDocument = {
            ...centeredPortDoc,
            Nodes: [
                { ...centeredPortDoc.Nodes[0]!, Ports: [{ ID: 'p-off', Direction: 'both', Side: 'right', OffsetRatio: 0.25 }] },
                centeredPortDoc.Nodes[1]!,
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', SourcePortID: 'p-off', TargetNodeID: 'b' }],
        };
        const offOut = ExportLucidDiagram(offCenterDoc, { Format: 'lucid', Strict: true });
        expect(offOut.Losses).toHaveLength(0);
        const reOff = ImportLucidDiagram(offOut.Bytes);
        expect(reOff.Document.Nodes.find((n) => n.Label === 'From')?.Ports).toHaveLength(1);

        // F-9 exact repro: swimlane titles containing angle brackets and entities round-trip identically under Strict:true
        const specialTitle = 'Review <draft> A &amp; B';
        const swimlaneDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-swimlane-title',
            Title: 'ICF Swimlane Escaping',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'lane-1', PageID: 'p1', LayerID: 'l1', Kind: 'swimlane', Label: specialTitle,
                    Position: { X: 40, Y: 40 }, Size: { Width: 600, Height: 200 },
                },
            ],
            Nodes: [],
            Edges: [],
        };
        const laneOut = ExportLucidDiagram(swimlaneDoc, { Format: 'lucid', Strict: true });
        expect(laneOut.Losses).toHaveLength(0);
        const laneRe = ImportLucidDiagram(laneOut.Bytes);
        expect(laneRe.Document.Groups[0]?.Label).toBe(specialTitle);

        // Multi-lane swimLanes shape also treats lane titles as plain text without stripping angle brackets or decoding entities
        const multiLaneRaw = JSON.stringify({
            version: 1,
            title: 'Multi Lane Raw',
            pages: [{
                id: 'p1',
                title: 'P1',
                shapes: [{
                    id: 'sl1',
                    type: 'swimLanes',
                    boundingBox: { x: 0, y: 0, w: 600, h: 300 },
                    vertical: false,
                    lanes: [
                        { title: 'Phase <1> &amp; 2', width: 150 },
                        { title: 'Phase <3> &lt;final&gt;', width: 150 },
                    ],
                }],
            }],
        });
        const multiLaneRe = ImportLucidDiagram(multiLaneRaw);
        expect(multiLaneRe.Document.Groups.map((g) => g.Label)).toEqual(['Phase <1> &amp; 2', 'Phase <3> &lt;final&gt;']);

        // F-10 exact repro: duplicate Lucid shape IDs reject with located DiagramFormatError
        const dupShapeRaw = JSON.stringify({
            version: 1,
            title: 'Dup Shape',
            pages: [{
                id: 'p1',
                title: 'P1',
                shapes: [
                    { id: 's1', type: 'process', boundingBox: { x: 0, y: 0, w: 120, h: 60 }, text: 'First' },
                    { id: 's1', type: 'process', boundingBox: { x: 200, y: 0, w: 120, h: 60 }, text: 'Second' },
                    { id: 's2', type: 'process', boundingBox: { x: 400, y: 0, w: 120, h: 60 }, text: 'Target' },
                ],
                lines: [{
                    id: 'l1',
                    endpoint1: { type: 'shapeEndpoint', shapeId: 's1' },
                    endpoint2: { type: 'shapeEndpoint', shapeId: 's2' },
                }],
            }],
        });
        let dupShapeErr: unknown;
        try { ImportLucidDiagram(dupShapeRaw); } catch (e) { dupShapeErr = e; }
        expect(dupShapeErr).toBeInstanceOf(DiagramFormatError);
        expect((dupShapeErr as DiagramFormatError).Code).toBe('LUCID_DUPLICATE_SHAPE_ID');
        expect((dupShapeErr as DiagramFormatError).Format).toBe('lucid');
        expect((dupShapeErr as DiagramFormatError).Location?.File).toBe('document.json');

        // Duplicate group ID and duplicate page ID also reject with located DiagramFormatError
        const dupGroupRaw = JSON.stringify({
            version: 1,
            pages: [{
                id: 'p1',
                shapes: [{ id: 's1', type: 'process', boundingBox: { x: 0, y: 0, w: 120, h: 60 }, text: 'A' }],
                groups: [{ id: 'g1', items: ['s1'] }, { id: 'g1', items: [] }],
            }],
        });
        expect(() => ImportLucidDiagram(dupGroupRaw)).toThrow(/LUCID_DUPLICATE_GROUP_ID/);

        const dupPageRaw = JSON.stringify({
            version: 1,
            pages: [
                { id: 'p1', shapes: [] },
                { id: 'p1', shapes: [] },
            ],
        });
        expect(() => ImportLucidDiagram(dupPageRaw)).toThrow(/LUCID_DUPLICATE_PAGE_ID/);
    });

    it('Cycle 10 F-5: enforces Lucid importer JSON token and element budgets during export so exported files never fail re-import', () => {
        const makeBulkLucidDoc = (count: number): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lucid-budget',
            Title: 'ICF Lucid Budget',
            Pages: [{ ID: 'p1', Name: 'Page 1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: count }, (_, i) => ({
                ID: `n${i}`, PageID: 'p1', LayerID: 'l1', Kind: 'process' as const, Label: `N${i}`,
                Position: { X: (i % 100) * 120, Y: Math.floor(i / 100) * 80 },
                Size: { Width: 100, Height: 50 }, Ports: [],
            })),
            Edges: [],
        });

        // At 8,647 nodes, document.json fits within 320,000 JSON tokens and re-imports cleanly
        const okOut = ExportLucidDiagram(makeBulkLucidDoc(8_647), { Format: 'lucid', Strict: true });
        expect(ImportLucidDiagram(okOut.Bytes).Document.Nodes).toHaveLength(8_647);

        // At 8,648 nodes, document.json exceeds 320,000 JSON tokens and export refuses with typed DiagramFormatError
        let tokenErr: unknown;
        try { ExportLucidDiagram(makeBulkLucidDoc(8_648), { Format: 'lucid', Strict: true }); } catch (e) { tokenErr = e; }
        expect(tokenErr).toBeInstanceOf(DiagramFormatError);
        expect((tokenErr as DiagramFormatError).Code).toBe('JSON_TOKEN_LIMIT_EXCEEDED');
        expect((tokenErr as DiagramFormatError).Format).toBe('lucid');

        // Element budget accounts for pages + layers + shapes
        expect(() => ExportLucidDiagram(makeBulkLucidDoc(10), { Format: 'lucid', Limits: { MaxImportedElements: 11 } })).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
    });
});
