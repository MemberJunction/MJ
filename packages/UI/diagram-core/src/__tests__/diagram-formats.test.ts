import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramShapeKind } from '../types.js';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    DetectDiagramFormat,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportDiagram,
    GetDiagramEnvironmentCapabilityMatrix,
    ImportDiagram,
    ImportSvgDiagram,
    ListDiagramFormatCapabilities,
    NormalizeDiagramArchivePath,
    SanitizeExportFileStem,
    SanitizeFormatId,
    type DiagramArchiveEntry,
    type DiagramArchiveLimits,
    type DiagramArchivePort,
} from '../formats/index.js';

function createSpyZipPort(): { Port: DiagramArchivePort; ReadCalls: Array<Partial<DiagramArchiveLimits> | undefined> } {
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
    const ReadCalls: Array<Partial<DiagramArchiveLimits> | undefined> = [];
    const Port: DiagramArchivePort = {
        ReadZip(bytes: Uint8Array, limits?: Partial<DiagramArchiveLimits>): Map<string, Uint8Array> {
            ReadCalls.push(limits);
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
    return { Port, ReadCalls };
}

describe('PR1-S16: Formats registry, safe SVG reconstruction, and Node vs browser capability matrix', () => {
    it('reconstructs geometry and text from clean SVG and exports concrete standalone SVG without CSS vars', () => {
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-board-motion',
            Title: 'ICF Board Motion — Claire Dubois',
            Pages: [{ ID: 'p1', Name: 'Motion', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'motion-in',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'start-end',
                    Label: 'Motion Intake',
                    Position: { X: 40, Y: 80 },
                    Size: { Width: 170, Height: 64 },
                    Ports: [],
                    AccentColor: '#0076b6',
                },
                {
                    ID: 'motion-vote',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'decision',
                    Label: 'Passed?',
                    Position: { X: 300, Y: 70 },
                    Size: { Width: 140, Height: 84 },
                    Ports: [],
                    AccentColor: '#b45309',
                },
            ],
            Edges: [
                {
                    ID: 'e-review',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'motion-in',
                    TargetNodeID: 'motion-vote',
                    Label: 'Disposition',
                },
            ],
        };

        const exportedSvg = ExportDiagram(doc, { Format: 'svg' });
        const svgText = DecodeDiagramUtf8(exportedSvg.Bytes);
        expect(svgText).toContain('<svg ');
        expect(svgText).not.toMatch(/var\(|currentColor/i);

        const imported = ImportDiagram(exportedSvg.Bytes, { FileName: 'motion.svg' });
        expect(imported.Format).toBe('svg');
        expect(imported.Document.Nodes).toHaveLength(2);
        expect(imported.Document.Nodes.some((n) => n.Label === 'Motion Intake')).toBe(true);
        expect(imported.Document.Nodes.some((n) => n.Label === 'Passed?')).toBe(true);
        expect(imported.Document.Edges).toHaveLength(1);
    });

    it('fatally rejects active content, XSS vectors, foreignObject, animations, external use, and path bombs in SVG', () => {
        const vectors = [
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="10" height="10" onload="alert(1)"/></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="10" height="10"><animate attributeName="x" from="0" to="10"/></rect></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/a.svg#x"/></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/a.css");</style></svg>',
            '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(javascript:alert(1))" width="10" height="10"/></svg>',
            '<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>',
        ];
        for (const svg of vectors) {
            expect(() => ImportSvgDiagram(svg)).toThrow();
        }

        // Bounded path commands
        const longPath = `M 0 0 ${'L 10 10 '.repeat(40)}`;
        expect(() =>
            ImportSvgDiagram(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${longPath}"/></svg>`, {
                Limits: { MaxPathCommands: 20 },
            }),
        ).toThrow(/SVG_PATH_LIMIT_EXCEEDED/);
    });

    it('publishes complete capability matrix distinguishing Node vs browser PNG export and rejects PNG/PDF imports', () => {
        const caps = ListDiagramFormatCapabilities();
        expect(caps.map((c) => c.Format).sort()).toEqual(['drawio', 'json', 'lucid', 'mermaid', 'svg', 'vsdx']);

        const nodeMatrix = GetDiagramEnvironmentCapabilityMatrix('node');
        const browserMatrix = GetDiagramEnvironmentCapabilityMatrix('browser');
        expect(nodeMatrix.find((c) => c.Format === 'png')?.CanExport).toBe(false);
        expect(nodeMatrix.find((c) => c.Format === 'png')?.CanImport).toBe(false);
        expect(browserMatrix.find((c) => c.Format === 'png')?.CanExport).toBe(true);
        expect(nodeMatrix.find((c) => c.Format === 'pdf')?.CanExport).toBe(true);
        expect(nodeMatrix.find((c) => c.Format === 'pdf')?.CanImport).toBe(false);

        // Reject PNG and PDF magic bytes and extensions on import
        const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
        const pdfMagic = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
        expect(() => DetectDiagramFormat(pngMagic)).toThrow(/UNSUPPORTED_IMPORT_FORMAT/);
        expect(() => DetectDiagramFormat(pdfMagic)).toThrow(/UNSUPPORTED_IMPORT_FORMAT/);
        expect(() => ImportDiagram('hello', { FileName: 'photo.png' })).toThrow(/UNSUPPORTED_IMPORT_FORMAT/);
        expect(() => ImportDiagram('hello', { FileName: 'brief.pdf' })).toThrow(/UNSUPPORTED_IMPORT_FORMAT/);
    });

    it('detects and round-trips JSON and Mermaid dialects via unified ImportDiagram/ExportDiagram', () => {
        const mer = 'erDiagram\n  PRODUCER ||--o{ BATCH : "produces"';
        const imported = ImportDiagram(mer);
        expect(imported.Format).toBe('mermaid');
        expect(imported.Document.SemanticModel?.Kind).toBe('er');

        const exportedJson = ExportDiagram(imported.Document, { Format: 'json' });
        const fromJson = ImportDiagram(exportedJson.Bytes);
        expect(fromJson.Format).toBe('json');
        expect(fromJson.Document.Nodes).toHaveLength(2);
    });

    it('F-1: rejects >10,000 id-less SVG lines and repeated rect IDs in linear time without blocking', () => {
        const lineBomb = `<svg xmlns="http://www.w3.org/2000/svg">${'<line/>'.repeat(10_005)}</svg>`;
        const t0 = performance.now();
        expect(() => ImportSvgDiagram(lineBomb)).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
        expect(performance.now() - t0).toBeLessThan(1500);

        const dupRectsOver = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect id="dup" x="0" y="0" width="10" height="10"/>'.repeat(10_005)}</svg>`;
        const t1 = performance.now();
        expect(() => ImportSvgDiagram(dupRectsOver)).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
        expect(performance.now() - t1).toBeLessThan(1500);

        const dupRectsValid = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect id="dup" x="0" y="0" width="10" height="10"/>'.repeat(2_000)}</svg>`;
        const t2 = performance.now();
        const res = ImportSvgDiagram(dupRectsValid);
        expect(performance.now() - t2).toBeLessThan(1500);
        expect(res.Document.Nodes).toHaveLength(2_000);
        expect(new Set(res.Document.Nodes.map((n) => n.ID)).size).toBe(2_000);
    });

    it('F-7: detects and imports UTF-8 files when 2-, 3-, and 4-byte characters cross the 4096-byte preview boundary', () => {
        for (const [char, padOffset] of [['é', 4095], ['—', 4094], ['中', 4095], ['🧀', 4093], ['🧀', 4095]] as const) {
            const merPrefix = 'flowchart LR\n    A["';
            const merPad = 'x'.repeat(Math.max(1, padOffset - EncodeDiagramUtf8(merPrefix).byteLength));
            const merBytes = EncodeDiagramUtf8(`${merPrefix}${merPad}${char} Claire"] --> B["End"]`);
            const merRes = ImportDiagram(merBytes);
            expect(merRes.Format).toBe('mermaid');
            expect(merRes.Document.Nodes.some((n) => n.Label.includes(char))).toBe(true);

            const svgPrefix = '<svg xmlns="http://www.w3.org/2000/svg"><title>';
            const svgPad = 'y'.repeat(Math.max(1, padOffset - EncodeDiagramUtf8(svgPrefix).byteLength));
            const svgBytes = EncodeDiagramUtf8(`${svgPrefix}${svgPad}${char}</title><rect x="10" y="10" width="100" height="50"/></svg>`);
            const svgRes = ImportDiagram(svgBytes);
            expect(svgRes.Format).toBe('svg');
            expect(svgRes.Document.Title).toContain(char);
        }
    });

    it('F-15: permits plain-text attributes containing "data:" on SVG export/re-import while still blocking URI/CSS active schemes', () => {
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-data-title',
            Title: 'Member data: ICF intake',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review data: raw milk', Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 60 }, Ports: [] },
            ],
            Edges: [],
        };
        const exported = ExportDiagram(doc, { Format: 'svg' });
        const reopened = ImportDiagram(exported.Bytes);
        expect(reopened.Format).toBe('svg');
        expect(reopened.Document.Title).toBe('Member data: ICF intake');
        expect(reopened.Document.Nodes[0]?.Label).toBe('Review data: raw milk');

        expect(() => ImportSvgDiagram('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(data:text/html,x)" width="10" height="10"/></svg>')).toThrow(/SVG_ACTIVE_CONTENT_FORBIDDEN/);
    });

    it('F-12: enforces caller ZIP limits during format detection without double-inflating the archive', () => {
        const { Port, ReadCalls } = createSpyZipPort();
        const lucidZip = Port.WriteZip([
            { Name: 'document.json', Data: EncodeDiagramUtf8(JSON.stringify({ version: 1, title: 'ICF', pages: [{ id: 'p1', shapes: [] }] })) },
        ]);
        const imported = ImportDiagram(lucidZip, { Archive: Port, Limits: { ZipMaxEntries: 4, ZipMaxTotalUncompressedBytes: 50_000 } });
        expect(imported.Format).toBe('lucid');
        expect(ReadCalls).toHaveLength(1);
        expect(ReadCalls[0]?.MaxEntries).toBe(4);
        expect(ReadCalls[0]?.MaxTotalUncompressedBytes).toBe(50_000);

        const threeEntryZip = Port.WriteZip([
            { Name: 'document.json', Data: EncodeDiagramUtf8(JSON.stringify({ version: 1, pages: [{ id: 'p1', shapes: [] }] })) },
            { Name: 'data/a.csv', Data: EncodeDiagramUtf8('a,b\n1,2') },
            { Name: 'data/b.csv', Data: EncodeDiagramUtf8('c,d\n3,4') },
        ]);
        ReadCalls.length = 0;
        expect(() => ImportDiagram(threeEntryZip, { Archive: Port, Limits: { ZipMaxEntries: 2 } })).toThrow(/ZIP_ENTRY_LIMIT_EXCEEDED/);
        expect(ReadCalls).toHaveLength(0);

        expect(() => DetectDiagramFormat(lucidZip, undefined, Port, { ZipMaxTotalUncompressedBytes: 10 })).toThrow(/ZIP_TOTAL_SIZE_LIMIT_EXCEEDED/);
    });

    it('F-11: enforces Strict export option for SVG when pages, hidden layers, or cards are omitted', () => {
        const multiPageDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-strict-svg',
            Title: 'Strict SVG Check',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Visible', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p1', Name: 'Hidden', Order: 1, Visible: false, Locked: false },
                { ID: 'l3', PageID: 'p2', Name: 'P2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'card', Label: 'KPI', Position: { X: 10, Y: 10 }, Size: { Width: 150, Height: 60 }, Ports: [], Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'ICF', Display: 'kpi' } },
            ],
            Edges: [],
        };
        const lossy = ExportDiagram(multiPageDoc, { Format: 'svg' });
        expect(lossy.Losses.some((l) => l.Code === 'SVG_PAGE_OMITTED')).toBe(true);
        expect(lossy.Losses.some((l) => l.Code === 'SVG_HIDDEN_LAYER_OMITTED')).toBe(true);
        expect(lossy.Losses.some((l) => l.Code === 'SVG_CARD_FLATTENED')).toBe(true);
        expect(() => ExportDiagram(multiPageDoc, { Format: 'svg', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 4 F-7 & F-9: preserves SVG <tspan> text order, maps edge markers/dash/width/waypoints, treats open unfilled paths as connectors, and recovers MJ stencil kinds', () => {
        // 1. F-7: <tspan> mixed-content order
        const tspanSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">
            <g data-node-id="n-claire">
                <rect x="20" y="20" width="200" height="60" rx="10" fill="#ffffff" stroke="#0076b6"/>
                <text x="120" y="55">Client <tspan>Claire</tspan> Dubois</text>
            </g>
        </svg>`;
        const tspanRes = ImportSvgDiagram(tspanSvg);
        expect(tspanRes.Document.Nodes[0]?.Label).toBe('Client Claire Dubois');

        // 2. F-9: Plain open unfilled <path> and <polyline> outside data-edge-id become edges with markers, dash, width, and waypoints
        const rawConnSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 200">
            <rect id="n1" x="20" y="10" width="80" height="40" fill="#ffffff" stroke="#0076b6"/>
            <rect id="n2" x="300" y="10" width="80" height="40" fill="#ffffff" stroke="#0076b6"/>
            <rect id="n3" x="300" y="110" width="80" height="40" fill="#ffffff" stroke="#0076b6"/>
            <path d="M100 25 L300 25" fill="none" stroke="#1e293b" stroke-width="3" stroke-dasharray="7 4" marker-start="url(#mj-exp-open-diamond)" marker-end="url(#mj-exp-open-triangle)"/>
            <polyline points="60,50 60,130 300,130" fill="none" stroke="#475569" stroke-width="2.5" stroke-dasharray="2 3"/>
            <path d="M100 35 L300 35" fill="none" stroke="#1e293b" marker-end="url(#mystery-cap)"/>
        </svg>`;
        const rawRes = ImportSvgDiagram(rawConnSvg);
        expect(rawRes.Document.Nodes).toHaveLength(3);
        expect(rawRes.Document.Edges).toHaveLength(3);

        const openPathEdge = rawRes.Document.Edges.find((e) => e.StartMarker === 'open-diamond')!;
        expect(openPathEdge).toBeDefined();
        expect(openPathEdge.EndMarker).toBe('open-triangle');
        expect(openPathEdge.LineStyle).toBe('dashed');
        expect(openPathEdge.StrokeWidth).toBe(3);

        const polyEdge = rawRes.Document.Edges.find((e) => e.LineStyle === 'dotted')!;
        expect(polyEdge).toBeDefined();
        expect(polyEdge.StartMarker).toBe('none');
        expect(polyEdge.EndMarker).toBe('none');
        expect(polyEdge.StrokeWidth).toBe(2.5);
        expect(polyEdge.Waypoints).toEqual([{ X: 60, Y: 130 }]);

        expect(rawRes.Losses.some((l) => l.Code === 'SVG_EDGE_MARKER_APPROXIMATED')).toBe(true);

        // 3. F-9: MJ's own SVG export recovers database, data, document, actor, note, table, subprocess, manual-operation, callout, lifeline kinds
        const stencilKinds = ['database', 'data', 'document', 'actor', 'note', 'table', 'subprocess', 'manual-operation', 'callout', 'lifeline'] as const;
        const stencilDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-stencils',
            Title: 'ICF Stencils SVG',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: stencilKinds.map((kind, i) => ({
                ID: `st-${kind}`, PageID: 'p1', LayerID: 'l1', Kind: kind, Label: `ICF ${kind}`,
                Position: { X: 40 + (i % 5) * 200, Y: 40 + Math.floor(i / 5) * 140 },
                Size: { Width: 150, Height: 80 }, Ports: [],
            })),
            Edges: [
                {
                    ID: 'e-agg', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'st-database', TargetNodeID: 'st-data',
                    LineStyle: 'dashed', StrokeWidth: 3, StartMarker: 'open-diamond', EndMarker: 'open-triangle',
                },
            ],
        };
        const exported = ExportDiagram(stencilDoc, { Format: 'svg', Strict: true });
        const reimported = ImportSvgDiagram(exported.Bytes);
        expect(reimported.Losses).toHaveLength(0);
        for (const kind of stencilKinds) {
            expect(reimported.Document.Nodes.find((n) => n.Label === `ICF ${kind}`)?.Kind).toBe(kind);
        }
        expect(reimported.Document.Edges[0]?.StartMarker).toBe('open-diamond');
        expect(reimported.Document.Edges[0]?.EndMarker).toBe('open-triangle');
        expect(reimported.Document.Edges[0]?.LineStyle).toBe('dashed');
        expect(reimported.Document.Edges[0]?.StrokeWidth).toBe(3);

        // 4. Arbitrary generic filled path emits SVG_SHAPE_APPROXIMATED loss
        const arbitraryRes = ImportSvgDiagram('<svg xmlns="http://www.w3.org/2000/svg"><path id="blob" d="M10 10 L50 10 L30 60 Z" fill="#ffffff" stroke="#0076b6"/></svg>');
        expect(arbitraryRes.Losses.some((l) => l.Code === 'SVG_SHAPE_APPROXIMATED' && l.ElementID === 'blob')).toBe(true);
    });

    it('F-1: preserves SVG source stacking order (ZIndex) for opposite-sorted IDs and >10 shapes on import and round trip', () => {
        const oppositeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200">
            <rect id="z" aria-label="BACKDROP" x="20" y="20" width="200" height="120" fill="#ffffff" stroke="#0076b6"/>
            <rect id="a" aria-label="FRONT" x="60" y="50" width="120" height="60" fill="#ffffff" stroke="#0076b6"/>
        </svg>`;
        const imp = ImportSvgDiagram(oppositeSvg);
        expect(imp.Document.Nodes.map((n) => n.Label)).toEqual(['BACKDROP', 'FRONT']);
        expect(imp.Document.Nodes[0]!.ZIndex!).toBeLessThan(imp.Document.Nodes[1]!.ZIndex!);

        // 12 nodes with ZIndex 0..11 exported to SVG re-import in exact L0..L11 order
        const twelveDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-zorder-12',
            Title: 'ICF SVG Stacking Order',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: 12 }, (_, i) => ({
                ID: `item-${12 - i}`,
                PageID: 'p1',
                LayerID: 'l1',
                ZIndex: i,
                Kind: 'process' as const,
                Label: `L${i}`,
                Position: { X: 20 + i * 30, Y: 30 },
                Size: { Width: 100, Height: 50 },
                Ports: [],
            })),
            Edges: [],
        };
        const out = ExportDiagram(twelveDoc, { Format: 'svg', Strict: true });
        const re = ImportSvgDiagram(out.Bytes);
        expect(re.Document.Nodes.map((n) => n.Label)).toEqual(Array.from({ length: 12 }, (_, i) => `L${i}`));
    });

    it('F-7 & F-10: wraps reserved SVG IDs, duplicate-key JSON, model errors, and lone surrogates as typed DiagramFormatError', () => {
        // F-7: SVG reserved ID 'constructor' throws located DiagramFormatError
        let svgErr: unknown;
        try {
            ImportDiagram('<svg xmlns="http://www.w3.org/2000/svg"><rect id="constructor" x="0" y="0" width="20" height="20"/></svg>', { FileName: 'bad.svg' });
        } catch (e) { svgErr = e; }
        expect((svgErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((svgErr as { Code?: string }).Code).toBe('SVG_FORBIDDEN_IDENTIFIER');
        expect((svgErr as { Format?: string }).Format).toBe('svg');
        expect((svgErr as { Location?: { File?: string; Line?: number } }).Location?.File).toBe('bad.svg');

        // F-7: JSON with duplicate key throws DiagramFormatError with Format:'json' and Location.Offset (not DiagramModelError)
        let dupErr: unknown;
        try {
            ImportDiagram('{"ID":"a","ID":"b","Nodes":[],"Edges":[]}', { FileName: 'dup.json' });
        } catch (e) { dupErr = e; }
        expect((dupErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((dupErr as { Code?: string }).Code).toBe('JSON_DUPLICATE_KEY');
        expect((dupErr as { Format?: string }).Format).toBe('json');
        expect((dupErr as { Location?: { File?: string; Offset?: number } }).Location?.File).toBe('dup.json');
        expect(typeof (dupErr as { Location?: { Offset?: number } }).Location?.Offset).toBe('number');

        // F-7: Unsupported native JSON schema version wraps DiagramModelError with Format:'json'
        let verErr: unknown;
        try {
            ImportDiagram('{"SchemaVersion":99,"ID":"a","Nodes":[],"Edges":[]}', { Format: 'json' });
        } catch (e) { verErr = e; }
        expect((verErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((verErr as { Code?: string }).Code).toBe('INVALID_SCHEMA_VERSION');
        expect((verErr as { Format?: string }).Format).toBe('json');

        // F-10: EncodeDiagramUtf8 replaces lone surrogates with U+FFFD while preserving valid surrogate pairs
        const encoded = EncodeDiagramUtf8('A\uD800B\uDC00C🧀');
        expect(DecodeDiagramUtf8(encoded)).toBe('A\uFFFDB\uFFFDC🧀');

        // F-10: SVG export of lone surrogate throws typed DiagramFormatError (not untyped Error)
        const badSvgDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-surrogate',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Bad\uD800Text', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 50 }, Ports: [] }],
            Edges: [],
        };
        let svgExportErr: unknown;
        try { ExportDiagram(badSvgDoc, { Format: 'svg' }); } catch (e) { svgExportErr = e; }
        expect((svgExportErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((svgExportErr as { Code?: string }).Code).toBe('SVG_INVALID_XML_CHARACTER');
        expect((svgExportErr as { Format?: string }).Format).toBe('svg');
    });

    it('Cycle 6 F-1: binds SVG labels and gapped connectors to inner shapes instead of a backdrop panel and warns on ambiguity', () => {
        // Exact repro: 700x400 backdrop panel behind shapes a and b, text inside each, and gapped line x=173..397 (3px gap at each shape)
        const backdropSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 440">
            <rect id="panel" x="20" y="20" width="700" height="400" fill="#f8fafc" stroke="#94a3b8"/>
            <rect id="a" x="50" y="150" width="120" height="60" fill="#ffffff" stroke="#0076b6"/>
            <rect id="b" x="400" y="150" width="120" height="60" fill="#ffffff" stroke="#0076b6"/>
            <text x="110" y="185">Approve</text>
            <text x="460" y="185">Archive</text>
            <line id="conn" x1="173" y1="180" x2="397" y2="180" stroke="#475569" stroke-width="2"/>
        </svg>`;

        const res = ImportSvgDiagram(backdropSvg);
        const panel = res.Document.Nodes.find((n) => n.ID === 'panel')!;
        const nodeA = res.Document.Nodes.find((n) => n.ID === 'a')!;
        const nodeB = res.Document.Nodes.find((n) => n.ID === 'b')!;

        expect(nodeA.Label).toBe('Approve');
        expect(nodeB.Label).toBe('Archive');
        expect(panel.Label).toBe('panel');
        expect(res.Document.Annotations ?? []).toHaveLength(0);
        expect(res.Document.Edges).toHaveLength(1);
        expect(res.Document.Edges[0]?.SourceNodeID).toBe('a');
        expect(res.Document.Edges[0]?.TargetNodeID).toBe('b');

        // Ambiguous overlapping shapes emit warnings for both text and endpoint bindings
        const ambiguousSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 200">
            <rect id="s1" x="20" y="40" width="100" height="60" fill="#ffffff" stroke="#0076b6"/>
            <rect id="s2" x="70" y="40" width="100" height="60" fill="#ffffff" stroke="#0076b6"/>
            <rect id="t1" x="300" y="40" width="100" height="60" fill="#ffffff" stroke="#0076b6"/>
            <text x="95" y="70">Overlap Label</text>
            <line x1="120" y1="40" x2="300" y2="70" stroke="#475569"/>
        </svg>`;
        const ambRes = ImportSvgDiagram(ambiguousSvg);
        expect(ambRes.Warnings.some((w) => w.Code === 'SVG_AMBIGUOUS_TEXT_BINDING')).toBe(true);
        expect(ambRes.Warnings.some((w) => w.Code === 'SVG_AMBIGUOUS_ENDPOINT_BINDING')).toBe(true);
    });

    it('Cycle 6 F-3: SVG round-trips callout/sticky/label annotations, reports custom nodes and group membership under Strict, and passes table-driven kind check', () => {
        // Callout, sticky, and label annotations all preserve Kind under Strict:true
        const annDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-anns',
            Title: 'ICF SVG Annotations',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [],
            Edges: [],
            Annotations: [
                { ID: 'a-callout', PageID: 'p1', LayerID: 'l1', Kind: 'callout', Text: 'Claire Callout', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 70 } },
                { ID: 'a-sticky', PageID: 'p1', LayerID: 'l1', Kind: 'sticky', Text: 'Jury Sticky', Position: { X: 220, Y: 20 }, Size: { Width: 150, Height: 70 } },
                { ID: 'a-label', PageID: 'p1', LayerID: 'l1', Kind: 'label', Text: 'Caption Label', Position: { X: 400, Y: 40 }, Size: { Width: 140, Height: 30 } },
            ],
        };
        const annOut = ExportDiagram(annDoc, { Format: 'svg', Strict: true });
        expect(annOut.Losses).toHaveLength(0);
        const annRe = ImportSvgDiagram(annOut.Bytes);
        expect(annRe.Document.Annotations?.find((a) => a.Text === 'Claire Callout')?.Kind).toBe('callout');
        expect(annRe.Document.Annotations?.find((a) => a.Text === 'Jury Sticky')?.Kind).toBe('sticky');
        expect(annRe.Document.Annotations?.find((a) => a.Text === 'Caption Label')?.Kind).toBe('label');

        // Group membership reports SVG_GROUP_MEMBERSHIP_LOST and fails Strict:true
        const groupedDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-grouped',
            Title: 'Grouped',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Phase 1', Position: { X: 10, Y: 10 }, Size: { Width: 300, Height: 160 } }],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Step', Position: { X: 40, Y: 60 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        expect(ExportDiagram(groupedDoc, { Format: 'svg' }).Losses.some((l) => l.Code === 'SVG_GROUP_MEMBERSHIP_LOST')).toBe(true);
        expect(() => ExportDiagram(groupedDoc, { Format: 'svg', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Table-driven check over all 19 DiagramShapeKinds: either round-trips Kind losslessly or reports a loss
        const allKinds: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        for (const kind of allKinds) {
            const doc: DiagramDocument = {
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: `icf-svg-kind-${kind}`,
                Pages: kind === 'page-reference' ? [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }] : [{ ID: 'p1', Name: 'P1', Order: 0 }],
                Layers: kind === 'page-reference'
                    ? [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }, { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false }]
                    : [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: `Kind ${kind}`, Position: { X: 20, Y: 20 }, Size: { Width: 140, Height: 70 }, Ports: [] }],
                Edges: [],
            };
            const exp = ExportDiagram(doc, { Format: 'svg' });
            if (exp.Losses.length === 0) {
                const strictExp = ExportDiagram(doc, { Format: 'svg', Strict: true });
                const re = ImportSvgDiagram(strictExp.Bytes);
                expect(re.Document.Nodes[0]?.Kind).toBe(kind);
            } else {
                expect(() => ExportDiagram(doc, { Format: 'svg', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }
    });

    it('Cycle 6 F-8: computes analytical extents for rotated (45/90 deg) and skewed SVG circles and ellipses and emits transform diagnostics', () => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400">
            <circle id="c45" cx="100" cy="100" r="50" transform="rotate(45 100 100)" fill="#ffffff" stroke="#0076b6"/>
            <ellipse id="e45" cx="300" cy="100" rx="60" ry="30" transform="rotate(45 300 100)" fill="#ffffff" stroke="#0076b6"/>
            <ellipse id="e90" cx="500" cy="100" rx="60" ry="30" transform="rotate(90 500 100)" fill="#ffffff" stroke="#0076b6"/>
            <circle id="cSkewX" cx="100" cy="260" r="50" transform="skewX(45)" fill="#ffffff" stroke="#0076b6"/>
            <ellipse id="eSkewY" cx="300" cy="260" rx="40" ry="20" transform="skewY(30)" fill="#ffffff" stroke="#0076b6"/>
        </svg>`;

        const res = ImportSvgDiagram(svg);
        const c45 = res.Document.Nodes.find((n) => n.ID === 'c45')!;
        expect(c45.Position).toEqual({ X: 50, Y: 50 });
        expect(c45.Size).toEqual({ Width: 100, Height: 100 });

        const e45 = res.Document.Nodes.find((n) => n.ID === 'e45')!;
        const expected45 = Math.round(2 * Math.hypot(60 * Math.SQRT1_2, 30 * Math.SQRT1_2) * 100) / 100;
        expect(e45.Size.Width).toBeCloseTo(expected45, 1);
        expect(e45.Size.Height).toBeCloseTo(expected45, 1);

        const e90 = res.Document.Nodes.find((n) => n.ID === 'e90')!;
        expect(e90.Position).toEqual({ X: 470, Y: 40 });
        expect(e90.Size).toEqual({ Width: 60, Height: 120 });

        const cSkewX = res.Document.Nodes.find((n) => n.ID === 'cSkewX')!;
        expect(cSkewX.Size.Width).toBeCloseTo(141.42, 1);
        expect(cSkewX.Size.Height).toBeCloseTo(100, 1);

        const eSkewY = res.Document.Nodes.find((n) => n.ID === 'eSkewY')!;
        const expectedSkewYH = 2 * Math.hypot(40 * Math.tan(Math.PI / 6), 20);
        expect(eSkewY.Size.Width).toBeCloseTo(80, 1);
        expect(eSkewY.Size.Height).toBeCloseTo(expectedSkewYH, 1);

        // Every rotated/skewed shape emits SVG_SHAPE_TRANSFORM_APPROXIMATED warning
        for (const id of ['c45', 'e45', 'e90', 'cSkewX', 'eSkewY']) {
            expect(res.Warnings.some((w) => w.Code === 'SVG_SHAPE_TRANSFORM_APPROXIMATED' && w.ElementID === id)).toBe(true);
        }
    });

    it('Cycle 7 F-2, F-9, F-10, F-12, F-13: verifies linear sanitization, empty SVG labels, nested <svg> & display:none, document/page metadata losses across all exporters, and L0 formats layer declaration', () => {
        const archive = createSpyZipPort().Port;

        // F-2: SanitizeFormatId and SanitizeExportFileStem stay linear on 160k repeated separator characters
        const tSan = performance.now();
        expect(SanitizeFormatId(`a${'.'.repeat(160_000)}b`, 'fb').length).toBe(160_002);
        expect(SanitizeExportFileStem(`a${' '.repeat(160_000)}b`, 'diagram').length).toBe(120);
        expect(performance.now() - tSan).toBeLessThan(200);

        // F-9: Empty node labels stay '' on SVG round trip with zero missing-label warnings
        const unlabeledSvgDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-empty-labels',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 20, Y: 20 }, Size: { Width: 100, Height: 50 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 200, Y: 20 }, Size: { Width: 100, Height: 50 }, Ports: [] },
            ],
            Edges: [],
        };
        const svgOut = ExportDiagram(unlabeledSvgDoc, { Format: 'svg', Strict: true });
        const svgRe = ImportSvgDiagram(svgOut.Bytes);
        expect(svgRe.Document.Nodes.map((n) => n.Label)).toEqual(['', '']);
        expect(svgRe.Warnings.filter((w) => w.Code === 'SVG_MISSING_SHAPE_LABEL')).toHaveLength(0);

        // Missing <text> inside a data-node-id group emits SVG_MISSING_SHAPE_LABEL when falling back to rawId
        const missingLabelSvg = ImportSvgDiagram('<svg xmlns="http://www.w3.org/2000/svg"><g data-node-id="raw-n"><rect x="10" y="10" width="80" height="40"/></g></svg>');
        expect(missingLabelSvg.Document.Nodes[0]?.Label).toBe('raw-n');
        expect(missingLabelSvg.Warnings.some((w) => w.Code === 'SVG_MISSING_SHAPE_LABEL' && w.ElementID === 'raw-n')).toBe(true);

        // F-10 exact repro: top-level rect + nested <svg> rect + <g display="none"> rect (+ style="display:none")
        const nestedAndHiddenSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">
            <rect id="top-rect" aria-label="Top" x="10" y="10" width="80" height="40" fill="#ffffff" stroke="#0076b6"/>
            <svg x="200" y="50" width="200" height="100" viewBox="0 0 100 50">
                <rect id="nested-rect" aria-label="Nested" x="10" y="5" width="40" height="20" fill="#ffffff" stroke="#0076b6"/>
            </svg>
            <g display="none">
                <rect id="hidden-group-rect" aria-label="Hidden Group" x="0" y="0" width="50" height="50"/>
            </g>
            <rect id="hidden-style-rect" style="display: none" x="0" y="0" width="50" height="50"/>
        </svg>`;
        const f10Res = ImportSvgDiagram(nestedAndHiddenSvg);
        expect(f10Res.Document.Nodes.map((n) => n.ID)).toEqual(['top-rect', 'nested-rect']);
        const nestedRect = f10Res.Document.Nodes.find((n) => n.ID === 'nested-rect')!;
        expect(nestedRect.Position).toEqual({ X: 220, Y: 60 });
        expect(nestedRect.Size).toEqual({ Width: 80, Height: 40 });
        expect(f10Res.Warnings.filter((w) => w.Code === 'SVG_HIDDEN_ELEMENT_SKIPPED')).toHaveLength(2);

        // F-12 exact repro: Description, page Size, and BackgroundToken report losses across drawio, lucid, mermaid, svg; vsdx keeps Size and reports the other two
        const richMetaDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-doc-page-meta',
            Title: 'ICF Metadata Check',
            Description: 'Committee review briefing for Claire Dubois',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 1024, Height: 768 }, BackgroundToken: '--mj-bg-canvas' }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Step', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        for (const fmt of ['drawio', 'lucid', 'svg'] as const) {
            const out = ExportDiagram(richMetaDoc, { Format: fmt });
            expect(out.Losses.some((l) => l.Code.endsWith('_DOCUMENT_METADATA_LOST') && l.Message.includes('Description'))).toBe(true);
            expect(out.Losses.some((l) => l.Code.endsWith('_PAGE_METADATA_LOST') && l.Message.includes('Size') && l.Message.includes('BackgroundToken'))).toBe(true);
            expect(() => ExportDiagram(richMetaDoc, { Format: fmt, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }
        for (const dialect of ['flowchart', 'state', 'sequence', 'class', 'er'] as const) {
            const out = ExportDiagram(richMetaDoc, { Format: 'mermaid', MermaidDialect: dialect });
            expect(out.Losses.some((l) => l.Code === 'MERMAID_DOCUMENT_METADATA_LOST' && l.Message.includes('Description'))).toBe(true);
            expect(out.Losses.some((l) => l.Code === 'MERMAID_PAGE_METADATA_LOST' && l.Message.includes('Size') && l.Message.includes('BackgroundToken'))).toBe(true);
            expect(() => ExportDiagram(richMetaDoc, { Format: 'mermaid', MermaidDialect: dialect, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }

        // F-8 cross-format repro: imported Mermaid sequence diagram (DefaultRouting: 'straight', unset edge Routing) preserves straight routing across drawio, lucid, and vsdx
        const seqIn = ImportDiagram('sequenceDiagram\n    Alice->>Bob: review', { Format: 'mermaid' });
        expect(seqIn.Document.DefaultRouting).toBe('straight');
        expect(seqIn.Document.Edges[0]?.Routing).toBeUndefined();
        for (const targetFmt of ['drawio', 'lucid', 'vsdx'] as const) {
            const exp = ExportDiagram(seqIn.Document, { Format: targetFmt, Archive: archive });
            const re = ImportDiagram(exp.Bytes, { Format: targetFmt, Archive: archive });
            expect(re.Document.Edges[0]?.Routing).toBe('straight');
        }
        // VSDX preserves page Size when Description and BackgroundToken are absent, and reports losses when they are set
        const vsdxOut = ExportDiagram(richMetaDoc, { Format: 'vsdx', Archive: archive });
        expect(vsdxOut.Losses.some((l) => l.Code === 'VSDX_DOCUMENT_METADATA_LOST' && l.Message.includes('Description'))).toBe(true);
        expect(vsdxOut.Losses.some((l) => l.Code === 'VSDX_PAGE_METADATA_LOST' && l.Message.includes('BackgroundToken') && !l.Message.includes('Size'))).toBe(true);
        expect(() => ExportDiagram(richMetaDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        const vsdxSizeOnlyDoc: DiagramDocument = {
            ...richMetaDoc,
            Description: undefined,
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 1024, Height: 768 } }],
        };
        const vsdxSizeOk = ExportDiagram(vsdxSizeOnlyDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(vsdxSizeOk.Losses).toHaveLength(0);

        // F-13: package.json declares mjUILayerExports["./formats"] = "L0"
        const pkgJson = JSON.parse(readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
            mjUILayerExports?: Record<string, string>;
        };
        expect(pkgJson.mjUILayerExports?.['./formats']).toBe('L0');
    });

    it('Cycle 8 F-5 & F-9: reports vertical Direction loss across drawio/lucid/vsdx/svg/sequence and preserves dotted titles in exported filenames across all six formats', () => {
        const archive = createSpyZipPort().Port;

        // F-5 exact repro: Direction:'vertical' fails Strict:true in drawio, lucid, vsdx, svg, and mermaid sequence
        const verticalDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vertical-flow',
            Title: 'ICF Vertical Flow',
            Direction: 'vertical',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Step', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        for (const fmt of ['drawio', 'lucid', 'vsdx', 'svg'] as const) {
            const out = ExportDiagram(verticalDoc, { Format: fmt, Archive: archive });
            expect(out.Losses.some((l) => l.Code.endsWith('_DOCUMENT_METADATA_LOST') && l.Message.includes('Direction'))).toBe(true);
            expect(() => ExportDiagram(verticalDoc, { Format: fmt, Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }
        const seqVertDoc: DiagramDocument = {
            ...verticalDoc,
            Nodes: [{ ID: 'actor-1', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'Claire', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 200 }, Ports: [] }],
            SemanticModel: { Kind: 'sequence', Participants: ['actor-1'], Events: [] },
        };
        expect(ExportDiagram(seqVertDoc, { Format: 'mermaid', MermaidDialect: 'sequence' }).Losses.some((l) => l.Code === 'MERMAID_DOCUMENT_METADATA_LOST' && l.Message.includes('Direction'))).toBe(true);
        expect(() => ExportDiagram(seqVertDoc, { Format: 'mermaid', MermaidDialect: 'sequence', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Flowchart, state, class, and ER preserve Direction:'vertical' under Strict:true
        const flowVert = ExportDiagram(verticalDoc, { Format: 'mermaid', MermaidDialect: 'flowchart', Strict: true });
        expect(ImportDiagram(flowVert.Bytes, { Format: 'mermaid' }).Document.Direction).toBe('vertical');
        const stateVert = ExportDiagram(verticalDoc, { Format: 'mermaid', MermaidDialect: 'state', Strict: true });
        expect(ImportDiagram(stateVert.Bytes, { Format: 'mermaid' }).Document.Direction).toBe('vertical');
        const tableVertDoc: DiagramDocument = {
            ...verticalDoc,
            Nodes: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Entry', Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 80 }, Ports: [] }],
        };
        const classVert = ExportDiagram(tableVertDoc, { Format: 'mermaid', MermaidDialect: 'class', Strict: true });
        expect(ImportDiagram(classVert.Bytes, { Format: 'mermaid' }).Document.Direction).toBe('vertical');
        const erVert = ExportDiagram(tableVertDoc, { Format: 'mermaid', MermaidDialect: 'er', Strict: true });
        expect(ImportDiagram(erVert.Bytes, { Format: 'mermaid' }).Document.Direction).toBe('vertical');

        // F-9 exact repro: dotted titles are never cut at the last dot across all six formats
        const formatExts: ReadonlyArray<{ Format: 'vsdx' | 'drawio' | 'lucid' | 'mermaid' | 'svg' | 'json'; Ext: string }> = [
            { Format: 'vsdx', Ext: '.vsdx' },
            { Format: 'drawio', Ext: '.drawio' },
            { Format: 'lucid', Ext: '.lucid' },
            { Format: 'mermaid', Ext: '.mmd' },
            { Format: 'svg', Ext: '.svg' },
            { Format: 'json', Ext: '.json' },
        ];
        for (const title of ['Acme Inc. Claims flow', 'Approval v2.1 Draft', 'No. 5', 'Budget.json']) {
            const titleDoc: DiagramDocument = { ...verticalDoc, Direction: 'horizontal', Title: title };
            for (const { Format, Ext } of formatExts) {
                const exp = ExportDiagram(titleDoc, { Format, Archive: archive });
                expect(exp.FileName).toBe(`${title}${Ext}`);
            }
        }
        // Distinct dotted titles never collide on one exported filename
        const v21 = ExportDiagram({ ...verticalDoc, Direction: 'horizontal', Title: 'Approval v2.1 Draft' }, { Format: 'drawio' });
        const v22 = ExportDiagram({ ...verticalDoc, Direction: 'horizontal', Title: 'Approval v2.2 Draft' }, { Format: 'drawio' });
        expect(v21.FileName).not.toBe(v22.FileName);

        // Explicit FileName strips only known diagram extensions and keeps internal/unknown dots intact
        expect(SanitizeExportFileStem('Acme Inc. Claims flow.drawio', 'diagram')).toBe('Acme Inc. Claims flow');
        expect(SanitizeExportFileStem('Approval v2.1 Draft.lucid.json', 'diagram')).toBe('Approval v2.1 Draft');
        expect(SanitizeExportFileStem('No. 5.vsdx', 'diagram')).toBe('No. 5');
        expect(SanitizeExportFileStem('Report v2.1.txt', 'diagram')).toBe('Report v2.1.txt');
        expect(SanitizeExportFileStem('Budget.json', 'diagram', false)).toBe('Budget.json');
    });

    it('Cycle 9 F-2: refuses Strict export across all five foreign formats when GridSize, Metadata, Preset, Theme, node Type, or element Data would be dropped', () => {
        const archive = createSpyZipPort().Port;
        const baseDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-authored-metadata',
            Title: 'ICF Authored Metadata',
            Direction: 'horizontal',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Approve', Position: { X: 260, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', EndMarker: 'arrow' },
            ],
        };

        // Baseline clean doc exports cleanly under Strict:true in all five foreign formats
        const foreignFormats = ['vsdx', 'drawio', 'lucid', 'svg', 'mermaid'] as const;
        for (const fmt of foreignFormats) {
            expect(ExportDiagram(baseDoc, { Format: fmt, Archive: archive, Strict: true }).Losses).toHaveLength(0);
        }

        const lossCases: ReadonlyArray<{ Field: string; ExpectedToken: string; Doc: DiagramDocument }> = [
            { Field: 'GridSize', ExpectedToken: 'GridSize', Doc: { ...baseDoc, GridSize: 33 } },
            { Field: 'Metadata', ExpectedToken: 'Metadata', Doc: { ...baseDoc, Metadata: { Owner: 'Claire Dubois' } } },
            { Field: 'Preset', ExpectedToken: 'Preset', Doc: { ...baseDoc, Preset: 'workflow' } },
            { Field: 'Theme', ExpectedToken: 'Theme', Doc: { ...baseDoc, Theme: { Appearance: 'dark', Tokens: { Accent: '#1264ab' } } } },
            {
                Field: 'Node.Type',
                ExpectedToken: 'Type',
                Doc: { ...baseDoc, Nodes: [{ ...baseDoc.Nodes[0]!, Type: 'risk-node' }, baseDoc.Nodes[1]!] },
            },
            {
                Field: 'Node.Data',
                ExpectedToken: 'Data',
                Doc: { ...baseDoc, Nodes: [{ ...baseDoc.Nodes[0]!, Data: { Risk: 'High' } }, baseDoc.Nodes[1]!] },
            },
            {
                Field: 'Edge.Data',
                ExpectedToken: 'Data',
                Doc: { ...baseDoc, Edges: [{ ...baseDoc.Edges[0]!, Data: { Weight: 3 } }] },
            },
            {
                Field: 'Group.Data',
                ExpectedToken: 'Data',
                Doc: {
                    ...baseDoc,
                    Groups: [{
                        ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Zone',
                        Position: { X: 16, Y: -8 }, Size: { Width: 408, Height: 132 }, Data: { Tier: 'Gold' },
                    }],
                    Nodes: [
                        { ...baseDoc.Nodes[0]!, GroupID: 'g1' },
                        { ...baseDoc.Nodes[1]!, GroupID: 'g1' },
                    ],
                },
            },
        ];

        for (const testCase of lossCases) {
            for (const fmt of foreignFormats) {
                const nonStrict = ExportDiagram(testCase.Doc, { Format: fmt, Archive: archive });
                expect(
                    nonStrict.Losses.some((l) => l.Code.endsWith('_METADATA_LOST') && l.Message.includes(testCase.ExpectedToken)),
                    `${fmt} should report ${testCase.Field} loss`,
                ).toBe(true);
                expect(
                    () => ExportDiagram(testCase.Doc, { Format: fmt, Archive: archive, Strict: true }),
                    `${fmt} Strict export should refuse ${testCase.Field} loss`,
                ).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }

        // Swimlane Group.Data in Lucid also triggers LUCID_GROUP_METADATA_LOST under Strict:true
        const swimlaneDataDoc: DiagramDocument = {
            ...baseDoc,
            Groups: [{
                ID: 'lane1', PageID: 'p1', LayerID: 'l1', Kind: 'swimlane', Label: 'ICF Jury',
                Position: { X: 0, Y: 0 }, Size: { Width: 500, Height: 200 }, Data: { Track: 'Artisan' },
            }],
            Nodes: [{ ...baseDoc.Nodes[0]!, GroupID: 'lane1' }, { ...baseDoc.Nodes[1]!, GroupID: 'lane1' }],
        };
        expect(ExportDiagram(swimlaneDataDoc, { Format: 'lucid' }).Losses.some((l) => l.Code === 'LUCID_GROUP_METADATA_LOST' && l.Message.includes('Data'))).toBe(true);
        expect(() => ExportDiagram(swimlaneDataDoc, { Format: 'lucid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // JSON format preserves all authored fields losslessly under Strict:true
        const fullRichDoc: DiagramDocument = {
            ...baseDoc,
            GridSize: 33,
            Metadata: { Owner: 'Claire Dubois' },
            Preset: 'workflow',
            Theme: { Appearance: 'dark', Tokens: { Accent: '#1264ab' } },
            Groups: [{
                ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Zone',
                Position: { X: 16, Y: -8 }, Size: { Width: 408, Height: 132 }, Data: { Tier: 'Gold' },
            }],
            Nodes: [
                { ...baseDoc.Nodes[0]!, GroupID: 'g1', Type: 'risk-node', Data: { Risk: 'High' } },
                { ...baseDoc.Nodes[1]!, GroupID: 'g1' },
            ],
            Edges: [{ ...baseDoc.Edges[0]!, Data: { Weight: 3 } }],
        };
        const jsonStrict = ExportDiagram(fullRichDoc, { Format: 'json', Strict: true });
        expect(jsonStrict.Losses).toHaveLength(0);
        const reJson = ImportDiagram(jsonStrict.Bytes, { Format: 'json' }).Document;
        expect(reJson.GridSize).toBe(33);
        expect(reJson.Metadata).toEqual({ Owner: 'Claire Dubois' });
        expect(reJson.Preset).toBe('workflow');
        expect(reJson.Theme).toEqual({ Appearance: 'dark', Tokens: { Accent: '#1264ab' } });
        expect(reJson.Nodes.find((n) => n.ID === 'n1')?.Type).toBe('risk-node');
        expect(reJson.Nodes.find((n) => n.ID === 'n1')?.Data).toEqual({ Risk: 'High' });
        expect(reJson.Edges[0]?.Data).toEqual({ Weight: 3 });
        expect(reJson.Groups[0]?.Data).toEqual({ Tier: 'Gold' });
    });

    it('Cycle 10 F-1 & F-5: recovers SVG rounded waypoints, process accent bars, and actor bounds/connectors; reports unrepresentable SVG losses/warnings and enforces SVG export budgets', () => {
        // F-1(1),(2),(3): orthogonal waypoints, process AccentColor '#ff0000', and 160x60 actor connector all round-trip under Strict:true
        const roundTripDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-f1',
            Title: 'ICF SVG Fidelity — Claire Dubois',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-proc', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review Intake',
                    AccentColor: '#ff0000', Position: { X: 40, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [],
                },
                {
                    ID: 'n-actor', PageID: 'p1', LayerID: 'l1', Kind: 'actor', Label: 'Claire Dubois',
                    AccentColor: '#0076b6', Position: { X: 420, Y: 180 }, Size: { Width: 160, Height: 60 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-orth', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n-proc', TargetNodeID: 'n-actor',
                    Routing: 'orthogonal', Waypoints: [{ X: 200, Y: 100 }, { X: 300, Y: 150 }],
                },
            ],
        };
        const exported = ExportDiagram(roundTripDoc, { Format: 'svg', Strict: true });
        expect(exported.Losses).toHaveLength(0);
        const reimported = ImportSvgDiagram(exported.Bytes);
        expect(reimported.Losses).toHaveLength(0);
        expect(reimported.Warnings).toHaveLength(0);

        const reProc = reimported.Document.Nodes.find((n) => n.ID === 'n-proc')!;
        expect(reProc.AccentColor).toBe('#ff0000');

        const reActor = reimported.Document.Nodes.find((n) => n.ID === 'n-actor')!;
        expect(reActor.Kind).toBe('actor');
        expect(reActor.Size).toEqual({ Width: 160, Height: 60 });

        expect(reimported.Document.Edges).toHaveLength(1);
        const reEdge = reimported.Document.Edges[0]!;
        expect(reEdge.SourceNodeID).toBe('n-proc');
        expect(reEdge.TargetNodeID).toBe('n-actor');
        expect(reEdge.Waypoints).toEqual(expect.arrayContaining([{ X: 200, Y: 100 }, { X: 300, Y: 150 }]));

        // Curved edge waypoints and note AccentColor cannot be preserved in SVG and must fail Strict:true
        const curvedWpDoc: DiagramDocument = {
            ...roundTripDoc,
            Edges: [{ ...roundTripDoc.Edges[0]!, Routing: 'curved' }],
        };
        expect(ExportDiagram(curvedWpDoc, { Format: 'svg' }).Losses.some((l) => l.Code === 'SVG_EDGE_WAYPOINTS_LOST' && l.ElementID === 'e-orth')).toBe(true);
        expect(() => ExportDiagram(curvedWpDoc, { Format: 'svg', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        const noteAccentDoc: DiagramDocument = {
            ...roundTripDoc,
            Nodes: [{ ...roundTripDoc.Nodes[0]!, Kind: 'note' }],
            Edges: [],
        };
        expect(ExportDiagram(noteAccentDoc, { Format: 'svg' }).Losses.some((l) => l.Code === 'SVG_NODE_ACCENT_LOST' && l.ElementID === 'n-proc')).toBe(true);
        expect(() => ExportDiagram(noteAccentDoc, { Format: 'svg', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Standalone SVG import warns when arbitrary Q or C curve bends are discarded
        const curvedPathsSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240">
            <rect id="a" aria-label="A" x="10" y="40" width="80" height="40" fill="#fff" stroke="#0076b6"/>
            <rect id="b" aria-label="B" x="280" y="40" width="80" height="40" fill="#fff" stroke="#0076b6"/>
            <path id="c1" d="M 90 50 C 140 0 220 120 280 50" fill="none" stroke="#475569"/>
            <path id="q1" d="M 90 70 Q 185 170 280 70" fill="none" stroke="#475569"/>
        </svg>`;
        const curvedRes = ImportSvgDiagram(curvedPathsSvg);
        expect(curvedRes.Warnings.filter((w) => w.Code === 'SVG_CURVE_BENDS_DISCARDED')).toHaveLength(2);

        // F-5 SVG export boundary: 9,695 minimal nodes succeed & re-import; 9,696 fail at export with typed JSON_TOKEN_LIMIT_EXCEEDED
        const makeBulkSvgDoc = (count: number): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-svg-budget',
            Title: 'ICF SVG Budget',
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
        const atBoundary = ExportDiagram(makeBulkSvgDoc(9_695), { Format: 'svg', Strict: true });
        expect(ImportSvgDiagram(atBoundary.Bytes).Document.Nodes).toHaveLength(9_695);

        let overTokenErr: unknown;
        try { ExportDiagram(makeBulkSvgDoc(9_696), { Format: 'svg', Strict: true }); } catch (e) { overTokenErr = e; }
        expect((overTokenErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((overTokenErr as { Code?: string }).Code).toBe('JSON_TOKEN_LIMIT_EXCEEDED');
        expect((overTokenErr as { Format?: string }).Format).toBe('svg');

        expect(() => ExportDiagram(makeBulkSvgDoc(25), { Format: 'svg', Limits: { MaxImportedElements: 20 } })).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
    });
});
