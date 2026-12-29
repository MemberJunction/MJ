import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '../types.js';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    DRAWING_XML_NAMESPACE,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportVsdxDiagram,
    FindXmlChild,
    FindXmlChildren,
    GetXmlAttribute,
    ImportVsdxDiagram,
    NormalizeDiagramArchivePath,
    OpcPackageReader,
    DEFAULT_DIAGRAM_FORMAT_LIMITS,
    type DiagramArchiveEntry,
    type DiagramArchivePort,
} from '../formats/index.js';

function createLocalZipPort(): DiagramArchivePort {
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

describe('PR1-S11: OPC .vsdx writer and independent glue verification', () => {
    it('writes valid OPC parts, masters, layers, and glued connectors that reopen identically', () => {
        const archive = createLocalZipPort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-standards-review',
            Title: 'ICF Raw-Milk Standards Review — Claire Dubois',
            Pages: [
                { ID: 'p1', Name: 'Review Flow', Order: 0, Size: { Width: 960, Height: 720 } },
                { ID: 'p2', Name: 'Escalation', Order: 1, Size: { Width: 960, Height: 720 } },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p1', Name: 'Frozen Audit', Order: 1, Visible: false, Locked: true },
                { ID: 'l3', PageID: 'p2', Name: 'Escalation Layer', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                {
                    ID: 'g1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'swimlane',
                    Label: 'Committee Lane',
                    Position: { X: 48, Y: 48 },
                    Size: { Width: 620, Height: 260 },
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
                    Position: { X: 96, Y: 120 },
                    Size: { Width: 180, Height: 72 },
                    Ports: [{ ID: 'n1-out', Direction: 'output', Side: 'right', OffsetRatio: 0.5 }],
                    AccentColor: '#0076b6',
                },
                {
                    ID: 'n2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'decision',
                    Label: 'Provenance Valid?',
                    Position: { X: 400, Y: 108 },
                    Size: { Width: 160, Height: 96 },
                    Ports: [{ ID: 'n2-in', Direction: 'input', Side: 'left', OffsetRatio: 0.5 }],
                    AccentColor: '#d97706',
                },
                {
                    ID: 'n3',
                    PageID: 'p2',
                    LayerID: 'l3',
                    Kind: 'card',
                    Label: 'Renewal KPI',
                    Position: { X: 120, Y: 120 },
                    Size: { Width: 200, Height: 96 },
                    Ports: [],
                    Card: { Kind: 'EntityView', ViewID: 'v-icf-1', EntityName: 'ICF Renewals', Display: 'kpi' },
                },
            ],
            Edges: [
                {
                    ID: 'e1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'n1',
                    SourcePortID: 'n1-out',
                    TargetNodeID: 'n2',
                    TargetPortID: 'n2-in',
                    Label: 'Verify Aging',
                    LineStyle: 'dashed',
                    EndMarker: 'arrow',
                    Waypoints: [{ X: 330, Y: 180 }],
                },
            ],
        };

        const exported = ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive });
        expect(exported.FileName).toMatch(/\.vsdx$/);
        expect(exported.Losses.some((l) => l.Code === 'VSDX_CARD_FLATTENED')).toBe(true);

        // Verify raw OPC structure independently
        const pkg = new OpcPackageReader(exported.Bytes, archive, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        expect(pkg.HasPart('[Content_Types].xml')).toBe(true);
        expect(pkg.HasPart('visio/document.xml')).toBe(true);
        expect(pkg.HasPart('visio/masters/masters.xml')).toBe(true);
        expect(pkg.HasPart('visio/pages/page1.xml')).toBe(true);
        expect(pkg.HasPart('visio/pages/page2.xml')).toBe(true);

        const page1Xml = pkg.ReadPartXml('visio/pages/page1.xml', new Set([DRAWING_XML_NAMESPACE]));
        const connectsEl = FindXmlChild(page1Xml, 'Connects', DRAWING_XML_NAMESPACE);
        expect(connectsEl).toBeDefined();
        const connects = FindXmlChildren(connectsEl!, 'Connect', DRAWING_XML_NAMESPACE);
        expect(connects).toHaveLength(2);
        expect(GetXmlAttribute(connects[0]!, 'ToCell')).toBe('Connections.X1');
        expect(GetXmlAttribute(connects[1]!, 'ToCell')).toBe('Connections.X1');

        // Reopen with independent reader and compare editable endpoints, coordinates, layers, and pages
        const reopened = ImportVsdxDiagram(exported.Bytes, { Archive: archive });
        expect(reopened.Document.Pages).toHaveLength(2);
        expect(reopened.Document.Pages?.[0]?.Name).toBe('Review Flow');
        expect(reopened.Document.Pages?.[1]?.Name).toBe('Escalation');
        expect(reopened.Document.Layers?.some((l) => l.Name === 'Frozen Audit' && !l.Visible && l.Locked)).toBe(true);

        const rIntake = reopened.Document.Nodes.find((n) => n.Label === 'Evidence Intake');
        const rDecision = reopened.Document.Nodes.find((n) => n.Label === 'Provenance Valid?');
        expect(rIntake?.Kind).toBe('start-end');
        expect(rDecision?.Kind).toBe('decision');
        expect(Math.abs((rIntake?.Position.X ?? 0) - 96)).toBeLessThan(1);
        expect(Math.abs((rIntake?.Position.Y ?? 0) - 120)).toBeLessThan(1);
        expect(Math.abs((rDecision?.Position.X ?? 0) - 400)).toBeLessThan(1);
        expect(Math.abs((rDecision?.Position.Y ?? 0) - 108)).toBeLessThan(1);

        expect(reopened.Document.Edges).toHaveLength(1);
        const rEdge = reopened.Document.Edges[0]!;
        expect(rEdge.SourceNodeID).toBe(rIntake?.ID);
        expect(rEdge.TargetNodeID).toBe(rDecision?.ID);
        expect(rEdge.SourcePortID).toBe(rIntake?.Ports[0]?.ID);
        expect(rEdge.TargetPortID).toBe(rDecision?.Ports[0]?.ID);
        expect(rEdge.Label).toBe('Verify Aging');
        expect(rEdge.LineStyle).toBe('dashed');
        expect(rEdge.Waypoints).toHaveLength(1);
        expect(Math.abs((rEdge.Waypoints?.[0]?.X ?? 0) - 330)).toBeLessThan(1);
        expect(Math.abs((rEdge.Waypoints?.[0]?.Y ?? 0) - 180)).toBeLessThan(1);
    });

    it('rejects unresolved CSS variables in detached .vsdx theme overrides', () => {
        const archive = createLocalZipPort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'd1',
            Nodes: [],
            Edges: [],
            Groups: [],
        };
        expect(() =>
            ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive, Theme: { Accent: 'var(--mj-brand-primary)' } }),
        ).toThrow(/UNRESOLVED_COLOR/);
    });

    it('F-5, F-6, F-11, F-13: emits 0-based connection rows, Geometry sections on masters/shapes/straight connectors, preserves process kind for keyword labels, and enforces Strict', () => {
        const archive = createLocalZipPort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-keyword-labels',
            Title: 'ICF Process Stencils',
            Pages: [{ ID: 'p1', Name: 'Intake', Order: 0, Size: { Width: 960, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review member data',
                    Position: { X: 40, Y: 100 }, Size: { Width: 180, Height: 70 },
                    Ports: [
                        { ID: 'n1-left', Direction: 'input', Side: 'left', OffsetRatio: 0.5 },
                        { ID: 'n1-right', Direction: 'output', Side: 'right', OffsetRatio: 0.5 },
                    ],
                },
                {
                    ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Start intake',
                    Position: { X: 300, Y: 100 }, Size: { Width: 180, Height: 70 },
                    Ports: [
                        { ID: 'n2-left', Direction: 'input', Side: 'left', OffsetRatio: 0.5 },
                        { ID: 'n2-right', Direction: 'output', Side: 'right', OffsetRatio: 0.5 },
                    ],
                },
                {
                    ID: 'n3', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'User approval',
                    Position: { X: 560, Y: 100 }, Size: { Width: 180, Height: 70 },
                    Ports: [{ ID: 'n3-left', Direction: 'input', Side: 'left', OffsetRatio: 0.5 }],
                },
            ],
            Edges: [
                {
                    ID: 'e1', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n1', SourcePortID: 'n1-right',
                    TargetNodeID: 'n2', TargetPortID: 'n2-left',
                    Label: 'Forward',
                },
                {
                    ID: 'e2', PageID: 'p1', LayerID: 'l1',
                    SourceNodeID: 'n2', SourcePortID: 'n2-right',
                    TargetNodeID: 'n3', TargetPortID: 'n3-left',
                },
            ],
        };

        // Strict export succeeds when there are no losses
        const exported = ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(exported.Losses).toHaveLength(0);

        const pkg = new OpcPackageReader(exported.Bytes, archive, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        // F-13: every written master contains a Geometry section
        const mastersXml = pkg.ReadPartXml('visio/masters/masters.xml', new Set([DRAWING_XML_NAMESPACE, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships']));
        const masterEls = FindXmlChildren(mastersXml, 'Master', DRAWING_XML_NAMESPACE);
        expect(masterEls.length).toBeGreaterThanOrEqual(2);
        for (const mEl of masterEls) {
            const relId = GetXmlAttribute(FindXmlChild(mEl, 'Rel', DRAWING_XML_NAMESPACE)!, 'id', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships')!;
            const mPath = pkg.ResolveTargetById('visio/masters/masters.xml', relId)!;
            const mXml = pkg.ReadPartXml(mPath, new Set([DRAWING_XML_NAMESPACE]));
            const mShape = FindXmlChild(FindXmlChild(mXml, 'Shapes', DRAWING_XML_NAMESPACE)!, 'Shape', DRAWING_XML_NAMESPACE)!;
            const geomSec = FindXmlChildren(mShape, 'Section', DRAWING_XML_NAMESPACE).find((s) => GetXmlAttribute(s, 'N') === 'Geometry');
            expect(geomSec).toBeDefined();
            expect(FindXmlChildren(geomSec!, 'Row', DRAWING_XML_NAMESPACE).length).toBeGreaterThanOrEqual(2);
        }

        // F-5, F-6, F-13: inspect page1.xml directly
        const page1Xml = pkg.ReadPartXml('visio/pages/page1.xml', new Set([DRAWING_XML_NAMESPACE]));
        const pageShapes = FindXmlChildren(FindXmlChild(page1Xml, 'Shapes', DRAWING_XML_NAMESPACE)!, 'Shape', DRAWING_XML_NAMESPACE);
        for (const sh of pageShapes) {
            // Shape Name must not equal user label
            expect(['Review member data', 'Start intake', 'User approval']).not.toContain(GetXmlAttribute(sh, 'Name'));
            // Every shape AND straight connector (0 waypoints) has a Geometry section
            const geomSec = FindXmlChildren(sh, 'Section', DRAWING_XML_NAMESPACE).find((s) => GetXmlAttribute(s, 'N') === 'Geometry');
            expect(geomSec).toBeDefined();
            expect(FindXmlChildren(geomSec!, 'Row', DRAWING_XML_NAMESPACE).length).toBeGreaterThanOrEqual(2);
        }
        // Connection rows are 0-based (IX="0", IX="1") while Connects reference Connections.X2 (for right port at IX="1") and Connections.X1 (for left port at IX="0")
        const firstConnSec = FindXmlChildren(pageShapes[0]!, 'Section', DRAWING_XML_NAMESPACE).find((s) => GetXmlAttribute(s, 'N') === 'Connection')!;
        expect(FindXmlChildren(firstConnSec, 'Row', DRAWING_XML_NAMESPACE).map((r) => GetXmlAttribute(r, 'IX'))).toEqual(['0', '1']);
        const connects = FindXmlChildren(FindXmlChild(page1Xml, 'Connects', DRAWING_XML_NAMESPACE)!, 'Connect', DRAWING_XML_NAMESPACE);
        expect(GetXmlAttribute(connects[0]!, 'ToCell')).toBe('Connections.X2');
        expect(GetXmlAttribute(connects[1]!, 'ToCell')).toBe('Connections.X1');

        // Reopen: all three nodes stay 'process' despite stencil keywords in labels, with zero approximated-geometry warnings and exact port glue
        const reopened = ImportVsdxDiagram(exported.Bytes, { Archive: archive });
        expect(reopened.Warnings.filter((w) => w.Code === 'VSDX_APPROXIMATED_GEOMETRY')).toHaveLength(0);
        for (const lbl of ['Review member data', 'Start intake', 'User approval']) {
            const node = reopened.Document.Nodes.find((n) => n.Label === lbl);
            expect(node?.Kind).toBe('process');
        }
        const reN1 = reopened.Document.Nodes.find((n) => n.Label === 'Review member data')!;
        const reN2 = reopened.Document.Nodes.find((n) => n.Label === 'Start intake')!;
        const reE1 = reopened.Document.Edges.find((e) => e.Label === 'Forward')!;
        expect(reE1.SourcePortID).toBe(`${reN1.ID}-conn-1`);
        expect(reE1.TargetPortID).toBe(`${reN2.ID}-conn-0`);

        // F-11: Strict:true rejects lossy .vsdx export (e.g., data card flattened)
        const cardDoc: DiagramDocument = {
            ...doc,
            Nodes: [{ ...doc.Nodes[0]!, Kind: 'card', Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'ICF', Display: 'kpi' } }],
            Edges: [],
        };
        expect(() => ExportVsdxDiagram(cardDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });
});
