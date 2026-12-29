import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramDocument, type DiagramMarkerKind, type DiagramShapeKind } from '../types.js';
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
                        { ID: 'n1-left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
                        { ID: 'n1-right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
                    ],
                },
                {
                    ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Start intake',
                    Position: { X: 300, Y: 100 }, Size: { Width: 180, Height: 70 },
                    Ports: [
                        { ID: 'n2-left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
                        { ID: 'n2-right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
                    ],
                },
                {
                    ID: 'n3', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'User approval',
                    Position: { X: 560, Y: 100 }, Size: { Width: 180, Height: 70 },
                    Ports: [{ ID: 'n3-left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 }],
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
        const firstProcessShape = pageShapes.find((s) => GetXmlAttribute(s, 'NameU') === 'Process')!;
        const firstConnSec = FindXmlChildren(firstProcessShape, 'Section', DRAWING_XML_NAMESPACE).find((s) => GetXmlAttribute(s, 'N') === 'Connection')!;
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

    it('Cycle 3 F-8 & F-13: writes connector PinX/PinY/Width/Height/LocPinX/LocPinY verified by an independent pin-transform reader and reports page-reference & metadata losses', () => {
        const archive = createLocalZipPort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-connector-pins',
            Title: 'ICF Connector Transform Verification',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0, Size: { Width: 960, Height: 720 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Left', Position: { X: 96, Y: 144 }, Size: { Width: 192, Height: 96 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Right', Position: { X: 480, Y: 288 }, Size: { Width: 192, Height: 96 }, Ports: [] },
                { ID: 'n3', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Above', Position: { X: 480, Y: 48 }, Size: { Width: 192, Height: 96 }, Ports: [] },
            ],
            Edges: [
                // Diagonal forward with waypoint
                { ID: 'e-diag', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', Waypoints: [{ X: 384, Y: 192 }] },
                // Reversed diagonal (ex < bx, ey < by in canvas / ey > by in Visio Y-up)
                { ID: 'e-rev', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n2', TargetNodeID: 'n1' },
                // Vertical (ex === bx)
                { ID: 'e-vert', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n2', TargetNodeID: 'n3' },
            ],
        };

        const exported = ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive, Strict: true });
        const pkg = new OpcPackageReader(exported.Bytes, archive, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        const NS = DRAWING_XML_NAMESPACE;
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

        // 1. Verify connector master declares all 6 transform cells
        const mastersXml = pkg.ReadPartXml('visio/masters/masters.xml', new Set([NS, R]));
        const connMasterEl = FindXmlChildren(mastersXml, 'Master', NS).find((m) => GetXmlAttribute(m, 'NameU') === 'Dynamic Connector')!;
        const connMasterRel = GetXmlAttribute(FindXmlChild(connMasterEl, 'Rel', NS)!, 'id', R)!;
        const connMasterXml = pkg.ReadPartXml(pkg.ResolveTargetById('visio/masters/masters.xml', connMasterRel)!, new Set([NS]));
        const connMasterShape = FindXmlChild(FindXmlChild(connMasterXml, 'Shapes', NS)!, 'Shape', NS)!;
        const masterCells = new Map(FindXmlChildren(connMasterShape, 'Cell', NS).map((c) => [GetXmlAttribute(c, 'N')!, Number(GetXmlAttribute(c, 'V'))]));
        for (const requiredCell of ['PinX', 'PinY', 'Width', 'Height', 'LocPinX', 'LocPinY']) {
            expect(Number.isFinite(masterCells.get(requiredCell))).toBe(true);
        }
        expect(masterCells.get('PinX')! - masterCells.get('LocPinX')!).toBeCloseTo(0, 4);
        expect(masterCells.get('PinY')! - masterCells.get('LocPinY')!).toBeCloseTo(0, 4);

        // 2. Independent pin-transform reader: reconstruct every connector exclusively via PinX/PinY/LocPinX/LocPinY + Geometry rows
        const page1Xml = pkg.ReadPartXml('visio/pages/page1.xml', new Set([NS]));
        const shapes = FindXmlChildren(FindXmlChild(page1Xml, 'Shapes', NS)!, 'Shape', NS);
        const connShapes = shapes.filter((s) => GetXmlAttribute(s, 'NameU') === 'Dynamic Connector');
        expect(connShapes).toHaveLength(3);
        for (const sh of connShapes) {
            const cells = new Map(FindXmlChildren(sh, 'Cell', NS).map((c) => [GetXmlAttribute(c, 'N')!, Number(GetXmlAttribute(c, 'V'))]));
            for (const requiredCell of ['PinX', 'PinY', 'Width', 'Height', 'LocPinX', 'LocPinY']) {
                expect(Number.isFinite(cells.get(requiredCell))).toBe(true);
            }
            const originX = cells.get('PinX')! - cells.get('LocPinX')!;
            const originY = cells.get('PinY')! - cells.get('LocPinY')!;
            const geom = FindXmlChildren(sh, 'Section', NS).find((s) => GetXmlAttribute(s, 'N') === 'Geometry')!;
            const rows = FindXmlChildren(geom, 'Row', NS).map((row) => {
                const rc = new Map(FindXmlChildren(row, 'Cell', NS).map((c) => [GetXmlAttribute(c, 'N')!, Number(GetXmlAttribute(c, 'V'))]));
                return { X: originX + rc.get('X')!, Y: originY + rc.get('Y')! };
            });
            expect(rows[0]!.X).toBeCloseTo(cells.get('BeginX')!, 3);
            expect(rows[0]!.Y).toBeCloseTo(cells.get('BeginY')!, 3);
            expect(rows[rows.length - 1]!.X).toBeCloseTo(cells.get('EndX')!, 3);
            expect(rows[rows.length - 1]!.Y).toBeCloseTo(cells.get('EndY')!, 3);
        }

        // 3. F-8: page-reference target and unemitted node metadata report losses and fail closed under Strict
        const lossyDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-lossy',
            Title: 'Lossy VSDX',
            Pages: [
                { ID: 'p1', Name: 'P1', Order: 0 },
                { ID: 'p2', Name: 'P2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-ref', PageID: 'p1', LayerID: 'l1', Kind: 'page-reference', TargetPageID: 'p2',
                    Label: 'Off-Page Link', Subtitle: 'Secondary review', Description: 'Committee escalation',
                    Status: 'warning', Icon: 'fa-link', Badges: [{ Label: 'Priority', Value: 'High' }],
                    Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 64 }, Ports: [],
                },
            ],
            Edges: [],
        };
        const lossyOut = ExportVsdxDiagram(lossyDoc, { Format: 'vsdx', Archive: archive });
        expect(lossyOut.Losses.some((l) => l.Code === 'VSDX_PAGE_REFERENCE_TARGET_LOST')).toBe(true);
        expect(lossyOut.Losses.some((l) => l.Code === 'VSDX_NODE_METADATA_LOST' && l.Message.includes('Subtitle'))).toBe(true);
        expect(() => ExportVsdxDiagram(lossyDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 4 F-6: table-driven verification of every DiagramMarkerKind, DiagramCardinality, StrokeWidth, Routing, and Side in .vsdx', () => {
        const archive = createLocalZipPort();
        const allMarkers: readonly DiagramMarkerKind[] = [
            'none', 'arrow', 'open-arrow', 'diamond', 'circle', 'open-diamond',
            'triangle', 'open-triangle', 'crow-foot', 'one', 'zero-or-one', 'one-or-many', 'zero-or-many',
        ];
        const allCardinalities: readonly DiagramCardinality[] = ['one', 'zero-or-one', 'one-or-many', 'zero-or-many'];

        const makeEdgeDoc = (edgeOverride: Partial<DiagramDocument['Edges'][number]>): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-edge-sem',
            Title: 'ICF Edge Semantics',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Source', Position: { X: 40, Y: 100 }, Size: { Width: 140, Height: 60 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Target', Position: { X: 320, Y: 100 }, Size: { Width: 140, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', ...edgeOverride },
            ],
        });

        // 1. Every DiagramMarkerKind as both StartMarker and EndMarker round-trips identically under Strict:true
        for (const kind of allMarkers) {
            const exported = ExportVsdxDiagram(makeEdgeDoc({ StartMarker: kind, EndMarker: kind }), { Format: 'vsdx', Archive: archive, Strict: true });
            const reopened = ImportVsdxDiagram(exported.Bytes, { Archive: archive });
            const edge = reopened.Document.Edges[0]!;
            expect(edge.StartMarker).toBe(kind);
            expect(edge.EndMarker).toBe(kind);
        }

        // 2. Every DiagramCardinality as SourceCardinality & TargetCardinality round-trips identically under Strict:true
        for (const card of allCardinalities) {
            const exported = ExportVsdxDiagram(makeEdgeDoc({ SourceCardinality: card, TargetCardinality: card }), { Format: 'vsdx', Archive: archive, Strict: true });
            const reopened = ImportVsdxDiagram(exported.Bytes, { Archive: archive });
            const edge = reopened.Document.Edges[0]!;
            expect(edge.SourceCardinality).toBe(card);
            expect(edge.TargetCardinality).toBe(card);
        }

        // 3. StrokeWidth (via LineWeight) and straight Routing round-trip under Strict:true
        const styledOut = ExportVsdxDiagram(makeEdgeDoc({ StrokeWidth: 3.5, Routing: 'straight' }), { Format: 'vsdx', Archive: archive, Strict: true });
        const styledIn = ImportVsdxDiagram(styledOut.Bytes, { Archive: archive });
        expect(styledIn.Document.Edges[0]?.StrokeWidth).toBeCloseTo(3.5, 1);
        expect(styledIn.Document.Edges[0]?.Routing).toBe('straight');

        // 4. Unrepresented curved routing, unported SourceSide/TargetSide, and marker+cardinality conflict emit per-edge losses and fail Strict:true
        const lossyEdgeDoc = makeEdgeDoc({
            Routing: 'curved',
            SourceSide: 'right',
            TargetSide: 'left',
            StartMarker: 'diamond',
            SourceCardinality: 'one',
        });
        const lossyEdgeOut = ExportVsdxDiagram(lossyEdgeDoc, { Format: 'vsdx', Archive: archive });
        expect(lossyEdgeOut.Losses.some((l) => l.Code === 'VSDX_EDGE_ROUTING_LOST' && l.ElementID === 'e1')).toBe(true);
        expect(lossyEdgeOut.Losses.filter((l) => l.Code === 'VSDX_EDGE_SIDE_LOST' && l.ElementID === 'e1')).toHaveLength(2);
        expect(lossyEdgeOut.Losses.some((l) => l.Code === 'VSDX_EDGE_MARKER_LOST' && l.ElementID === 'e1')).toBe(true);
        expect(() => ExportVsdxDiagram(lossyEdgeDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('F-1 & F-4: preserves ZIndex order for 12 nodes (L0..L11) and re-imports empty swimlanes/groups as DiagramGroups under Strict', () => {
        const archive = createLocalZipPort();

        // F-1: 12 nodes with ZIndex 0..11 exported with Strict:true re-import in exact L0..L11 order (not L0, L9, L10, L11, L1...)
        const twelveDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-zorder-12',
            Title: 'ICF VSDX ZIndex 12',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 1200, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: 12 }, (_, i) => ({
                ID: `znode-${12 - i}`,
                PageID: 'p1',
                LayerID: 'l1',
                ZIndex: i,
                Kind: 'process' as const,
                Label: `L${i}`,
                Position: { X: 40 + i * 30, Y: 80 },
                Size: { Width: 120, Height: 60 },
                Ports: [],
            })),
            Edges: [],
        };
        const out12 = ExportVsdxDiagram(twelveDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(out12.Losses).toHaveLength(0);
        const re12 = ImportVsdxDiagram(out12.Bytes, { Archive: archive });
        expect(re12.Document.Nodes.map((n) => n.Label)).toEqual(Array.from({ length: 12 }, (_, i) => `L${i}`));

        // F-4: empty swimlane and empty group re-import as groups (never downgraded to nodes)
        const emptyLaneDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-empty-lane',
            Title: 'ICF Empty Swimlane',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 1600, Height: 900 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'lane-empty', PageID: 'p1', LayerID: 'l1', Kind: 'swimlane', Label: 'ICF Exception Lane',
                    Position: { X: 500, Y: 500 }, Size: { Width: 900, Height: 300 },
                },
                {
                    ID: 'grp-empty', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'ICF Hold Phase',
                    Position: { X: 100, Y: 100 }, Size: { Width: 300, Height: 200 },
                },
            ],
            Nodes: [],
            Edges: [],
        };
        const laneOut = ExportVsdxDiagram(emptyLaneDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(laneOut.Losses).toHaveLength(0);
        const laneRe = ImportVsdxDiagram(laneOut.Bytes, { Archive: archive });
        expect(laneRe.Document.Nodes).toHaveLength(0);
        expect(laneRe.Document.Groups).toHaveLength(2);
        const reLane = laneRe.Document.Groups.find((g) => g.Label === 'ICF Exception Lane')!;
        expect(reLane.Kind).toBe('swimlane');
        expect(Math.abs(reLane.Position.X - 500)).toBeLessThan(1);
        expect(Math.abs(reLane.Position.Y - 500)).toBeLessThan(1);
        expect(Math.abs(reLane.Size.Width - 900)).toBeLessThan(1);
        expect(Math.abs(reLane.Size.Height - 300)).toBeLessThan(1);
        expect(laneRe.Document.Groups.find((g) => g.Label === 'ICF Hold Phase')?.Kind).toBe('group');
    });

    it('Cycle 6 F-3: reports annotation-to-shape and custom-node losses under Strict and passes table-driven kind check', () => {
        const archive = createLocalZipPort();

        // Annotations (sticky, callout, label) report VSDX_ANNOTATION_CONVERTED_TO_SHAPE and fail Strict:true
        for (const annKind of ['sticky', 'callout', 'label'] as const) {
            const annDoc: DiagramDocument = {
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: `icf-vsdx-ann-${annKind}`,
                Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
                Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [],
                Edges: [],
                Annotations: [{ ID: 'a1', PageID: 'p1', LayerID: 'l1', Kind: annKind, Text: 'Claire Note', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 } }],
            };
            const out = ExportVsdxDiagram(annDoc, { Format: 'vsdx', Archive: archive });
            expect(out.Losses.some((l) => l.Code === 'VSDX_ANNOTATION_CONVERTED_TO_SHAPE' && l.ElementID === 'a1')).toBe(true);
            expect(() => ExportVsdxDiagram(annDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }

        // Table-driven check over all 19 DiagramShapeKinds: either round-trips Kind cleanly or reports a loss
        const allKinds: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        for (const kind of allKinds) {
            const doc: DiagramDocument = {
                SchemaVersion: DIAGRAM_SCHEMA_VERSION,
                ID: `icf-vsdx-kind-${kind}`,
                Pages: kind === 'page-reference'
                    ? [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }, { ID: 'p2', Name: 'P2', Order: 1, Size: { Width: 800, Height: 600 } }]
                    : [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }],
                Layers: kind === 'page-reference'
                    ? [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }, { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false }]
                    : [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
                Groups: [],
                Nodes: [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: `ICF ${kind}`, Position: { X: 40, Y: 40 }, Size: { Width: 150, Height: 70 }, Ports: [] }],
                Edges: [],
            };
            const out = ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive });
            if (out.Losses.length === 0) {
                const strictOut = ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive, Strict: true });
                const re = ImportVsdxDiagram(strictOut.Bytes, { Archive: archive });
                expect(re.Document.Nodes[0]?.Kind).toBe(kind);
            } else {
                expect(() => ExportVsdxDiagram(doc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }
    });

    it('Cycle 6 F-6: enforces XmlMaxEvents during VSDX export so oversized pages fail at export rather than on re-import', () => {
        const archive = createLocalZipPort();
        const makeBatchDoc = (count: number, kind: 'process' | 'start-end'): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: `icf-vsdx-limit-${kind}-${count}`,
            Title: 'ICF Batch Limit',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: count }, (_, i) => ({
                ID: `n${i}`, PageID: 'p1', LayerID: 'l1', Kind: kind, Label: `S${i}`,
                Position: { X: (i % 50) * 140, Y: Math.floor(i / 50) * 80 }, Size: { Width: 100, Height: 50 }, Ports: [],
            })),
            Edges: [],
        });

        // Default limit repro: 3,500 process nodes and 2,200 start-end nodes fail with XML_EVENT_LIMIT_EXCEEDED at export
        let procErr: unknown;
        try { ExportVsdxDiagram(makeBatchDoc(3_500, 'process'), { Format: 'vsdx', Archive: archive, Strict: true }); } catch (e) { procErr = e; }
        expect((procErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((procErr as { Code?: string }).Code).toBe('XML_EVENT_LIMIT_EXCEEDED');
        expect((procErr as { Format?: string }).Format).toBe('vsdx');

        let pillErr: unknown;
        try { ExportVsdxDiagram(makeBatchDoc(2_200, 'start-end'), { Format: 'vsdx', Archive: archive, Strict: true }); } catch (e) { pillErr = e; }
        expect((pillErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((pillErr as { Code?: string }).Code).toBe('XML_EVENT_LIMIT_EXCEEDED');
        expect((pillErr as { Format?: string }).Format).toBe('vsdx');

        // Tight boundary with custom XmlMaxEvents: small doc under budget exports & re-imports cleanly; slightly larger doc fails at export
        const smallLimits = { XmlMaxEvents: 600 };
        const under = ExportVsdxDiagram(makeBatchDoc(8, 'process'), { Format: 'vsdx', Archive: archive, Limits: smallLimits, Strict: true });
        const reUnder = ImportVsdxDiagram(under.Bytes, { Archive: archive, Limits: smallLimits });
        expect(reUnder.Document.Nodes).toHaveLength(8);
        expect(() => ExportVsdxDiagram(makeBatchDoc(14, 'process'), { Format: 'vsdx', Archive: archive, Limits: smallLimits, Strict: true })).toThrow(/XML_EVENT_LIMIT_EXCEEDED/);
    });

    it('Cycle 7 F-6, F-8, F-9: detects VSDX group-nesting paint-order interleaving, honors DefaultRouting, and preserves empty labels', () => {
        const archive = createLocalZipPort();

        // F-6 exact repro: group g (ZIndex 1), overlapping root node b (3), member a of g (5)
        const interleavedDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-interleaved',
            Title: 'ICF Interleaved Paint Order',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g', PageID: 'p1', LayerID: 'l1', ZIndex: 1, Kind: 'group', Label: 'Group G', Position: { X: 40, Y: 40 }, Size: { Width: 320, Height: 220 } }],
            Nodes: [
                { ID: 'b', PageID: 'p1', LayerID: 'l1', ZIndex: 3, Kind: 'process', Label: 'Root B', Position: { X: 80, Y: 80 }, Size: { Width: 140, Height: 70 }, Ports: [] },
                { ID: 'a', PageID: 'p1', LayerID: 'l1', GroupID: 'g', ZIndex: 5, Kind: 'process', Label: 'Member A', Position: { X: 100, Y: 100 }, Size: { Width: 140, Height: 70 }, Ports: [] },
            ],
            Edges: [],
        };
        const interOut = ExportVsdxDiagram(interleavedDoc, { Format: 'vsdx', Archive: archive });
        expect(interOut.Losses.some((l) => l.Code === 'VSDX_STACKING_ORDER_LOST')).toBe(true);
        expect(() => ExportVsdxDiagram(interleavedDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Member placed below its own group also reports VSDX_STACKING_ORDER_LOST
        const memberBelowGroup: DiagramDocument = {
            ...interleavedDoc,
            Groups: [{ ...interleavedDoc.Groups[0]!, ZIndex: 4 }],
            Nodes: [{ ...interleavedDoc.Nodes[1]!, ZIndex: 1 }],
        };
        expect(() => ExportVsdxDiagram(memberBelowGroup, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Non-interleaved order g (1) < a (2) < b (3) succeeds under Strict:true and preserves exact order
        const orderedDoc: DiagramDocument = {
            ...interleavedDoc,
            Nodes: [
                { ...interleavedDoc.Nodes[1]!, ZIndex: 2 },
                { ...interleavedDoc.Nodes[0]!, ZIndex: 3 },
            ],
        };
        const ordOut = ExportVsdxDiagram(orderedDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(ordOut.Losses).toHaveLength(0);
        const ordRe = ImportVsdxDiagram(ordOut.Bytes, { Archive: archive });
        const reG = ordRe.Document.Groups[0]!;
        const reA = ordRe.Document.Nodes.find((n) => n.Label === 'Member A')!;
        const reB = ordRe.Document.Nodes.find((n) => n.Label === 'Root B')!;
        expect(reG.ZIndex!).toBeLessThan(reA.ZIndex!);
        expect(reA.ZIndex!).toBeLessThan(reB.ZIndex!);

        // F-8: DefaultRouting 'straight' applies to edges with unset Routing under Strict:true
        const straightDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-default-straight',
            Title: 'ICF Default Straight',
            DefaultRouting: 'straight',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'A', Position: { X: 40, Y: 100 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'B', Position: { X: 300, Y: 100 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2' }],
        };
        const straightOut = ExportVsdxDiagram(straightDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        const straightRe = ImportVsdxDiagram(straightOut.Bytes, { Archive: archive });
        expect(straightRe.Document.Edges[0]?.Routing).toBe('straight');

        // DefaultRouting 'curved' reports VSDX_EDGE_ROUTING_LOST on edges without explicit Routing
        const curvedDoc: DiagramDocument = { ...straightDoc, DefaultRouting: 'curved' };
        expect(ExportVsdxDiagram(curvedDoc, { Format: 'vsdx', Archive: archive }).Losses.some((l) => l.Code === 'VSDX_EDGE_ROUTING_LOST')).toBe(true);
        expect(() => ExportVsdxDiagram(curvedDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-9: Empty node labels stay '' on VSDX round trip with zero warnings (never 'Process.1'/'Process.2')
        const unlabeledDoc: DiagramDocument = {
            ...straightDoc,
            DefaultRouting: 'orthogonal',
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 40, Y: 100 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 300, Y: 100 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [],
        };
        const unlOut = ExportVsdxDiagram(unlabeledDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        const unlRe = ImportVsdxDiagram(unlOut.Bytes, { Archive: archive });
        expect(unlRe.Document.Nodes.map((n) => n.Label)).toEqual(['', '']);
        expect(unlRe.Warnings.filter((w) => w.Code === 'VSDX_MISSING_SHAPE_LABEL')).toHaveLength(0);
    });

    it('Cycle 8 F-1: preserves attached/unattached VSDX port labels under Strict while reporting dropped Direction, Multiple, Disabled, and Category', () => {
        const archive = createLocalZipPort();

        // Attached and unattached ports with Direction:'both' + Label survive VSDX round trip under Strict:true
        const cleanPortDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-vsdx-ports-clean',
            Title: 'ICF VSDX Ports',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0, Size: { Width: 800, Height: 600 } }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'decision', Label: 'Gate',
                    Position: { X: 40, Y: 100 }, Size: { Width: 140, Height: 80 },
                    Ports: [
                        { ID: 'yes', Direction: 'both', Side: 'right', OffsetRatio: 0.25, Label: 'Approved' },
                        { ID: 'no', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5, Label: 'Denied' },
                    ],
                },
                {
                    ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Next',
                    Position: { X: 300, Y: 100 }, Size: { Width: 140, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', SourcePortID: 'yes', TargetNodeID: 'b' }],
        };
        const cleanOut = ExportVsdxDiagram(cleanPortDoc, { Format: 'vsdx', Archive: archive, Strict: true });
        expect(cleanOut.Losses).toHaveLength(0);
        const cleanRe = ImportVsdxDiagram(cleanOut.Bytes, { Archive: archive });
        const reGate = cleanRe.Document.Nodes.find((n) => n.Label === 'Gate')!;
        expect(reGate.Ports.map((p) => p.Label)).toEqual(['Approved', 'Denied']);

        // Direction:'output', Multiple, Disabled, and Category report VSDX_PORT_METADATA_LOST and fail Strict:true
        const lossyPortDoc: DiagramDocument = {
            ...cleanPortDoc,
            Nodes: [
                {
                    ...cleanPortDoc.Nodes[0]!,
                    Ports: [
                        { ID: 'yes', Direction: 'output', Side: 'right', OffsetRatio: 0.25, Label: 'Approved', Multiple: true },
                        { ID: 'no', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5, Label: 'Denied', Disabled: true, Category: 'exception' },
                    ],
                },
                cleanPortDoc.Nodes[1]!,
            ],
        };
        const lossyOut = ExportVsdxDiagram(lossyPortDoc, { Format: 'vsdx', Archive: archive });
        expect(
            lossyOut.Losses.some(
                (l) => l.Code === 'VSDX_PORT_METADATA_LOST' && l.Message.includes("'yes'") && l.Message.includes('Direction') && l.Message.includes('Multiple') && !l.Message.includes('Label'),
            ),
        ).toBe(true);
        expect(
            lossyOut.Losses.some(
                (l) => l.Code === 'VSDX_PORT_METADATA_LOST' && l.Message.includes("'no'") && l.Message.includes('Disabled') && l.Message.includes('Category'),
            ),
        ).toBe(true);
        expect(() => ExportVsdxDiagram(lossyPortDoc, { Format: 'vsdx', Archive: archive, Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });
});
