import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
    CreateDrawingExpansionBudget,
    DEFAULT_DIAGRAM_FORMAT_LIMITS,
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    DiagramFormatError,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ImportVsdxDiagram,
    NormalizeDiagramArchivePath,
    OpcPackageReader,
    ResolveShapeWithMaster,
    type DiagramArchiveEntry,
    type DiagramArchiveLimits,
    type DiagramArchivePort,
    type DrawingMasterDefinition,
    type ParsedDrawingShape,
} from '../formats/index.js';

/** Minimal independent Node-only PKZIP helper for unit-testing `.vsdx` without importing `artifacts-core`. */
function createTestArchivePort(): DiagramArchivePort {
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
        ReadZip(bytes: Uint8Array, limits?: Partial<DiagramArchiveLimits>): Map<string, Uint8Array> {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            let eocd = -1;
            for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65557); i--) {
                if (view.getUint32(i, true) === 0x06054b50) {
                    eocd = i;
                    break;
                }
            }
            if (eocd < 0) throw new Error('Invalid ZIP EOCD');
            const total = view.getUint16(eocd + 10, true);
            let cd = view.getUint32(eocd + 16, true);
            const map = new Map<string, Uint8Array>();
            const seenLower = new Set<string>();
            for (let i = 0; i < total; i++) {
                const method = view.getUint16(cd + 10, true);
                const compSize = view.getUint32(cd + 20, true);
                const nameLen = view.getUint16(cd + 28, true);
                const extraLen = view.getUint16(cd + 30, true);
                const commentLen = view.getUint16(cd + 32, true);
                const lfhOff = view.getUint32(cd + 42, true);
                const rawName = DecodeDiagramUtf8(bytes.subarray(cd + 46, cd + 46 + nameLen));
                cd += 46 + nameLen + extraLen + commentLen;
                if (rawName.endsWith('/')) continue;
                const safeName = NormalizeDiagramArchivePath(rawName);
                if (limits?.RejectDuplicateNames && map.has(safeName)) throw new Error(`Duplicate entry ${safeName}`);
                if (limits?.OpcStrictMode && seenLower.has(safeName.toLowerCase())) throw new Error(`Duplicate OPC entry ${safeName}`);
                seenLower.add(safeName.toLowerCase());
                const lNameLen = view.getUint16(lfhOff + 26, true);
                const lExtraLen = view.getUint16(lfhOff + 28, true);
                const start = lfhOff + 30 + lNameLen + lExtraLen;
                const slice = bytes.subarray(start, start + compSize);
                const data = method === 0 ? slice.slice() : new Uint8Array(inflateRawSync(slice));
                map.set(safeName, data);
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
                const deflated = entry.StoreUncompressed ? entry.Data : new Uint8Array(deflateRawSync(entry.Data));
                const method = entry.StoreUncompressed ? 0 : 8;
                const lfh = new Uint8Array(30 + nameBytes.byteLength);
                const lv = new DataView(lfh.buffer);
                lv.setUint32(0, 0x04034b50, true);
                lv.setUint16(4, 20, true);
                lv.setUint16(6, 0x0800, true);
                lv.setUint16(8, method, true);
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
                cv.setUint16(10, method, true);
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
        InflateRaw(bytes: Uint8Array, maxOutputBytes: number): Uint8Array {
            const inflated = new Uint8Array(inflateRawSync(bytes, { maxOutputLength: maxOutputBytes }));
            return inflated;
        },
        DeflateRaw(bytes: Uint8Array): Uint8Array {
            return new Uint8Array(deflateRawSync(bytes));
        },
        NormalizePath: NormalizeDiagramArchivePath,
        EncodeUtf8: EncodeDiagramUtf8,
        DecodeUtf8: DecodeDiagramUtf8,
        EncodeBase64: EncodeDiagramBase64,
        DecodeBase64: DecodeDiagramBase64Strict,
    };
}

function buildIcfVsdxFixture(archive: DiagramArchivePort): Uint8Array {
    const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
    const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

    return archive.WriteZip([
        {
            Name: '[Content_Types].xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="${CT}">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/>
  <Override PartName="/visio/masters/masters.xml" ContentType="application/vnd.ms-visio.masters+xml"/>
  <Override PartName="/visio/masters/master1.xml" ContentType="application/vnd.ms-visio.master+xml"/>
  <Override PartName="/visio/masters/master2.xml" ContentType="application/vnd.ms-visio.master+xml"/>
  <Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>
  <Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/>
</Types>`),
        },
        {
            Name: '_rels/.rels',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${RELS}">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>
</Relationships>`),
        },
        {
            Name: 'visio/document.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<VisioDocument xmlns="${NS}">
  <DocumentProperties><Title>ICF World Cheese Cup — Claire Dubois</Title></DocumentProperties>
</VisioDocument>`),
        },
        {
            Name: 'visio/_rels/document.xml.rels',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${RELS}">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>
</Relationships>`),
        },
        {
            Name: 'visio/masters/masters.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Masters xmlns="${NS}" xmlns:r="${R}">
  <Master ID="1" Name="Process" NameU="Process"><Rel r:id="rId1"/></Master>
  <Master ID="2" Name="Decision" NameU="Decision"><Rel r:id="rId2"/></Master>
</Masters>`),
        },
        {
            Name: 'visio/masters/_rels/masters.xml.rels',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${RELS}">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master2.xml"/>
</Relationships>`),
        },
        {
            Name: 'visio/masters/master1.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<MasterContents xmlns="${NS}"><Shapes>
  <Shape ID="1" NameU="Process" Type="Shape">
    <Cell N="Width" V="2"/><Cell N="Height" V="1"/>
    <Cell N="LineColor" V="#0076b6"/>
    <Section N="Connection">
      <Row IX="0" N="RightPort"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
    </Section>
  </Shape>
</Shapes></MasterContents>`),
        },
        {
            Name: 'visio/masters/master2.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<MasterContents xmlns="${NS}"><Shapes>
  <Shape ID="1" NameU="Decision" Type="Shape">
    <Cell N="Width" V="1.5"/><Cell N="Height" V="1.5"/>
    <Cell N="LineColor" V="#b45309"/>
    <Section N="Connection">
      <Row IX="0" N="LeftPort"><Cell N="X" V="0"/><Cell N="Y" V="0.75"/></Row>
    </Section>
  </Shape>
</Shapes></MasterContents>`),
        },
        {
            Name: 'visio/pages/pages.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Pages xmlns="${NS}" xmlns:r="${R}">
  <Page ID="0" Name="Flight Review" NameU="Flight Review">
    <PageSheet>
      <Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/>
      <Section N="Layer">
        <Row IX="0"><Cell N="Name" V="Flow"/><Cell N="Visible" V="1"/><Cell N="Lock" V="0"/></Row>
        <Row IX="1"><Cell N="Name" V="Audit"/><Cell N="Visible" V="0"/><Cell N="Lock" V="1"/></Row>
      </Section>
    </PageSheet>
    <Rel r:id="rId1"/>
  </Page>
</Pages>`),
        },
        {
            Name: 'visio/pages/_rels/pages.xml.rels',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="${RELS}">
  <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>
</Relationships>`),
        },
        {
            Name: 'visio/pages/page1.xml',
            Data: EncodeDiagramUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<PageContents xmlns="${NS}">
  <Shapes>
    <Shape ID="10" Name="Phase Group" NameU="Group" Type="Group">
      <Cell N="PinX" V="4"/><Cell N="PinY" V="5"/>
      <Cell N="Width" V="6"/><Cell N="Height" V="3"/>
      <Cell N="LocPinX" V="3"/><Cell N="LocPinY" V="1.5"/>
      <Cell N="LayerMember" V="0"/>
      <Text>Judging Phase</Text>
      <Shapes>
        <Shape ID="11" Name="Intake" Type="Shape" Master="1">
          <Cell N="PinX" V="1.5"/><Cell N="PinY" V="1.5"/>
          <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/>
          <Text>Flight Intake (Comté)</Text>
        </Shape>
        <Shape ID="12" Name="Check" Type="Shape" Master="2">
          <Cell N="PinX" V="4.5"/><Cell N="PinY" V="1.5"/>
          <Cell N="LocPinX" V="0.75"/><Cell N="LocPinY" V="0.75"/>
          <Cell N="ShdwPattern" V="1"/>
          <Section N="Geometry" IX="0">
            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
            <Row T="NURBSTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
          </Section>
          <Text>Scores Complete?</Text>
        </Shape>
      </Shapes>
    </Shape>
    <Shape ID="20" Name="Conn1" Type="Shape">
      <Cell N="ObjType" V="2"/>
      <Cell N="BeginX" V="3.5"/><Cell N="BeginY" V="5"/>
      <Cell N="EndX" V="4.75"/><Cell N="EndY" V="5"/>
      <Cell N="LinePattern" V="2"/>
      <Cell N="EndArrow" V="4"/>
      <Section N="Geometry" IX="0">
        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
        <Row T="LineTo" IX="2"><Cell N="X" V="0.625"/><Cell N="Y" V="0.25"/></Row>
        <Row T="LineTo" IX="3"><Cell N="X" V="1.25"/><Cell N="Y" V="0"/></Row>
      </Section>
      <Text>Submit Flight</Text>
    </Shape>
    <Shape ID="99" Name="OrphanConn" Type="Shape">
      <Cell N="ObjType" V="2"/>
      <Cell N="BeginX" V="1"/><Cell N="BeginY" V="1"/>
      <Cell N="EndX" V="2"/><Cell N="EndY" V="2"/>
    </Shape>
  </Shapes>
  <Connects>
    <Connect FromSheet="20" FromCell="BeginX" ToSheet="11" ToCell="Connections.X1"/>
    <Connect FromSheet="20" FromCell="EndX" ToSheet="12" ToCell="Connections.X1"/>
  </Connects>
</PageContents>`),
        },
    ]);
}

describe('PR1-S10: OPC .vsdx drawing reader', () => {
    it('reads masters, inheritance, nested group transforms, layers, ports, glued connectors, and waypoints', () => {
        const archive = createTestArchivePort();
        const bytes = buildIcfVsdxFixture(archive);
        const result = ImportVsdxDiagram(bytes, { Archive: archive });

        expect(result.Format).toBe('vsdx');
        expect(result.Document.Title).toBe('ICF World Cheese Cup — Claire Dubois');
        expect(result.Document.Pages).toHaveLength(1);
        expect(result.Document.Layers).toHaveLength(2);
        expect(result.Document.Layers?.[1]?.Visible).toBe(false);
        expect(result.Document.Layers?.[1]?.Locked).toBe(true);

        expect(result.Document.Groups).toHaveLength(1);
        expect(result.Document.Groups[0]?.Label).toBe('Judging Phase');

        expect(result.Document.Nodes).toHaveLength(2);
        const intake = result.Document.Nodes.find((n) => n.Label === 'Flight Intake (Comté)');
        const check = result.Document.Nodes.find((n) => n.Label === 'Scores Complete?');
        expect(intake?.Kind).toBe('process');
        expect(intake?.AccentColor).toBe('#0076b6'); // Inherited from master 1
        expect(intake?.Size).toEqual({ Width: 192, Height: 96 }); // 2in x 1in @ 96px/in
        expect(intake?.Ports).toHaveLength(1);
        expect(intake?.Ports[0]?.Side).toBe('right');
        expect(intake?.GroupID).toBe(result.Document.Groups[0]?.ID);

        // Group bottom-left is at (1, 3.5) in page inches. Child 11 local bottom-left is (0.5, 1.0) => page (1.5, 4.5), top = 5.5 => Y = (8 - 5.5)*96 = 240
        expect(intake?.Position).toEqual({ X: 144, Y: 240 });

        expect(check?.Kind).toBe('decision');
        expect(check?.AccentColor).toBe('#b45309'); // Inherited from master 2
        expect(check?.Ports[0]?.Side).toBe('left');

        expect(result.Document.Edges).toHaveLength(1);
        const edge = result.Document.Edges[0]!;
        expect(edge.SourceNodeID).toBe(intake?.ID);
        expect(edge.TargetNodeID).toBe(check?.ID);
        expect(edge.SourcePortID).toBe(intake?.Ports[0]?.ID);
        expect(edge.TargetPortID).toBe(check?.Ports[0]?.ID);
        expect(edge.LineStyle).toBe('dashed');
        expect(edge.Label).toBe('Submit Flight');
        expect(edge.Waypoints).toHaveLength(1);

        // Diagnostics: NURBS approximation + shadow warning + unglued connector loss
        expect(result.Warnings.some((w) => w.Code === 'VSDX_APPROXIMATED_GEOMETRY')).toBe(true);
        expect(result.Warnings.some((w) => w.Code === 'VSDX_UNSUPPORTED_EFFECT')).toBe(true);
        expect(result.Losses.some((l) => l.Code === 'VSDX_UNGLUED_CONNECTOR')).toBe(true);
    });

    it('rejects XXE, external OPC relationships, relative traversal, and cyclic masters', () => {
        const archive = createTestArchivePort();

        // External relationship target
        const externalRelZip = archive.WriteZip([
            {
                Name: '[Content_Types].xml',
                Data: EncodeDiagramUtf8(
                    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
                ),
            },
            {
                Name: '_rels/.rels',
                Data: EncodeDiagramUtf8(
                    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="https://evil.example/doc.xml" TargetMode="External"/></Relationships>',
                ),
            },
        ]);
        expect(() => ImportVsdxDiagram(externalRelZip, { Archive: archive })).toThrow(/OPC_UNSAFE_REL_TARGET/);

        // DOCTYPE XXE inside document.xml
        const xxeZip = archive.WriteZip([
            {
                Name: '[Content_Types].xml',
                Data: EncodeDiagramUtf8(
                    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
                ),
            },
            {
                Name: '_rels/.rels',
                Data: EncodeDiagramUtf8(
                    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>',
                ),
            },
            {
                Name: 'visio/document.xml',
                Data: EncodeDiagramUtf8('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><VisioDocument xmlns="http://schemas.microsoft.com/office/visio/2012/main"/>'),
            },
        ]);
        expect(() => ImportVsdxDiagram(xxeZip, { Archive: archive })).toThrow(/XML_DOCTYPE_FORBIDDEN/);

        // Cyclic master inheritance
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
        const cycleZip = archive.WriteZip([
            {
                Name: '[Content_Types].xml',
                Data: EncodeDiagramUtf8(
                    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>',
                ),
            },
            {
                Name: '_rels/.rels',
                Data: EncodeDiagramUtf8(
                    `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`,
                ),
            },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            {
                Name: 'visio/_rels/document.xml.rels',
                Data: EncodeDiagramUtf8(
                    `<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`,
                ),
            },
            {
                Name: 'visio/masters/masters.xml',
                Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"><Master ID="1" BaseID="2"><Rel r:id="rId1"/></Master><Master ID="2" BaseID="1"><Rel r:id="rId2"/></Master></Masters>`),
            },
            {
                Name: 'visio/masters/_rels/masters.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master2.xml"/></Relationships>`),
            },
            { Name: 'visio/masters/master1.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" Type="Shape"/></Shapes></MasterContents>`) },
            { Name: 'visio/masters/master2.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" Type="Shape"/></Shapes></MasterContents>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="P1"><Rel r:id="rId1"/></Page></Pages>`),
            },
            {
                Name: 'visio/pages/_rels/pages.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`),
            },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes><Shape ID="1" Master="1" Type="Shape"/></Shapes></PageContents>`),
            },
        ]);
        expect(() => ImportVsdxDiagram(cycleZip, { Archive: archive })).toThrow(/VSDX_MASTER_CYCLE/);
    });

    it('F-5: maps 1-based Connections.Xn glue to 0-based Connection Row IX=(n-1) and reports missing glued ports', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Glue"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Section N="Connection">
                            <Row IX="0" N="Left"><Cell N="X" V="0"/><Cell N="Y" V="0.5"/></Row>
                            <Row IX="1" N="Right"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>Node A</Text>
                    </Shape>
                    <Shape ID="2" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="6"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Section N="Connection">
                            <Row IX="0" N="Left"><Cell N="X" V="0"/><Cell N="Y" V="0.5"/></Row>
                            <Row IX="1" N="Right"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>Node B</Text>
                    </Shape>
                    <Shape ID="10" NameU="Dynamic Connector" Type="Shape"><Cell N="ObjType" V="2"/><Cell N="BeginX" V="1"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="7"/><Cell N="EndY" V="4"/></Shape>
                    <Shape ID="11" NameU="Dynamic Connector" Type="Shape"><Cell N="ObjType" V="2"/><Cell N="BeginX" V="1"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="7"/><Cell N="EndY" V="4"/></Shape>
                </Shapes><Connects>
                    <Connect FromSheet="10" FromCell="BeginX" ToSheet="1" ToCell="Connections.X1"/>
                    <Connect FromSheet="10" FromCell="EndX" ToSheet="2" ToCell="Connections.X2"/>
                    <Connect FromSheet="11" FromCell="BeginX" ToSheet="1" ToCell="Connections.X3"/>
                    <Connect FromSheet="11" FromCell="EndX" ToSheet="2" ToCell="Connections.X1"/>
                </Connects></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        const nodeA = res.Document.Nodes.find((n) => n.Label === 'Node A')!;
        const nodeB = res.Document.Nodes.find((n) => n.Label === 'Node B')!;
        expect(nodeA.Ports.map((p) => [p.ID, p.Side])).toEqual([
            [`${nodeA.ID}-conn-0`, 'left'],
            [`${nodeA.ID}-conn-1`, 'right'],
        ]);

        const edge10 = res.Document.Edges.find((e) => e.ID.endsWith('-e-10'))!;
        // Connections.X1 -> Row IX="0" (left); Connections.X2 -> Row IX="1" (right)
        expect(edge10.SourcePortID).toBe(`${nodeA.ID}-conn-0`);
        expect(edge10.TargetPortID).toBe(`${nodeB.ID}-conn-1`);

        // Connections.X3 -> Row IX="2" (missing) emits VSDX_MISSING_GLUED_PORT loss
        const edge11 = res.Document.Edges.find((e) => e.ID.endsWith('-e-11'))!;
        expect(edge11.SourcePortID).toBeUndefined();
        expect(edge11.TargetPortID).toBe(`${nodeB.ID}-conn-0`);
        expect(res.Losses.some((l) => l.Code === 'VSDX_MISSING_GLUED_PORT' && l.ElementID === edge11.ID)).toBe(true);
    });

    it('Cycle 3 F-12: warns on rotated or flipped .vsdx shapes and computes port sides from transformed coordinates', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Transforms"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="3"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/><Cell N="Angle" V="${Math.PI / 2}"/>
                        <Section N="Connection">
                            <Row IX="0" N="RightRotatedTop"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>Rotated 90</Text>
                    </Shape>
                    <Shape ID="2" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="6"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/><Cell N="FlipX" V="1"/>
                        <Section N="Connection">
                            <Row IX="0" N="RightFlippedLeft"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>Flipped X</Text>
                    </Shape>
                    <Shape ID="3" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="8"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/>
                        <Section N="Connection">
                            <Row IX="0" N="PlainRight"><Cell N="X" V="2"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>Plain Shape</Text>
                    </Shape>
                </Shapes></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        const rotated = res.Document.Nodes.find((n) => n.Label === 'Rotated 90')!;
        const flipped = res.Document.Nodes.find((n) => n.Label === 'Flipped X')!;
        const plain = res.Document.Nodes.find((n) => n.Label === 'Plain Shape')!;

        // 90 deg CCW rotation swaps 2x1 -> 1x2 inches (96x192 px) and moves right port to top
        expect(rotated.Size).toEqual({ Width: 96, Height: 192 });
        expect(rotated.Ports[0]?.Side).toBe('top');
        expect(rotated.Ports[0]?.OffsetRatio).toBe(0.5);

        // Horizontal flip moves right port to left
        expect(flipped.Ports[0]?.Side).toBe('left');
        expect(flipped.Ports[0]?.OffsetRatio).toBe(0.5);

        // Plain shape stays right with no transform warning
        expect(plain.Ports[0]?.Side).toBe('right');
        expect(res.Warnings.filter((w) => w.Code === 'VSDX_SHAPE_TRANSFORM_APPROXIMATED').map((w) => w.ElementID).sort()).toEqual([flipped.ID, rotated.ID].sort());
    });

    it('Cycle 4 F-2: rejects VSDX master connection-point, cell, and geometry amplification bombs before heap exhaustion', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const makeMasterBombZip = (masterShapeInner: string, instanceCount: number): Uint8Array =>
            archive.WriteZip([
                { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
                { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
                { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
                { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
                { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"><Master ID="1" Name="Process" NameU="Process"><Rel r:id="rId1"/></Master></Masters>`) },
                { Name: 'visio/masters/_rels/masters.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/></Relationships>`) },
                { Name: 'visio/masters/master1.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Process" Type="Shape">${masterShapeInner}</Shape></Shapes></MasterContents>`) },
                { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="P1"><Rel r:id="rId1"/></Page></Pages>`) },
                { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
                {
                    Name: 'visio/pages/page1.xml',
                    Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>${Array.from({ length: instanceCount }, (_, i) => `<Shape ID="${i + 1}" Master="1"/>`).join('')}</Shapes></PageContents>`),
                },
            ]);

        // 1. Single master with 20,000 Connection rows x 5,000 instances (exact F-2 repro) -> rejected by per-shape cap before expanding instances
        const hugeConnRows = Array.from({ length: 20_000 }, (_, i) => `<Row IX="${i}"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>`).join('');
        const singleShapeBomb = makeMasterBombZip(`<Cell N="Width" V="2"/><Cell N="Height" V="1"/><Section N="Connection">${hugeConnRows}</Section>`, 5_000);
        const t0 = performance.now();
        let singleErr: unknown;
        try { ImportVsdxDiagram(singleShapeBomb, { Archive: archive }); } catch (err) { singleErr = err; }
        expect(singleErr).toBeInstanceOf(DiagramFormatError);
        expect((singleErr as DiagramFormatError).Code).toBe('VSDX_CONNECTION_POINT_LIMIT_EXCEEDED');
        expect(performance.now() - t0).toBeLessThan(5000);

        // 2. Per-shape safe (200 connections <= 256) multiplied across 300 instances (60,000 > 24,000 MaxExpandedPorts)
        const conn200 = Array.from({ length: 200 }, (_, i) => `<Row IX="${i}"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>`).join('');
        const aggregatePortBomb = makeMasterBombZip(`<Cell N="Width" V="2"/><Cell N="Height" V="1"/><Section N="Connection">${conn200}</Section>`, 300);
        const t1 = performance.now();
        expect(() => ImportVsdxDiagram(aggregatePortBomb, { Archive: archive })).toThrow(/VSDX_EXPANSION_BUDGET_EXCEEDED/);
        expect(performance.now() - t1).toBeLessThan(2000);

        // 3. Cell and geometry multiplication budgets reject master amplification cleanly
        const cells80 = Array.from({ length: 80 }, (_, i) => `<Cell N="UserProp${i}" V="${i}"/>`).join('');
        const cellBomb = makeMasterBombZip(`<Cell N="Width" V="2"/><Cell N="Height" V="1"/>${cells80}`, 100);
        expect(() => ImportVsdxDiagram(cellBomb, { Archive: archive, Limits: { MaxExpandedCells: 2_000 } })).toThrow(/VSDX_EXPANSION_BUDGET_EXCEEDED/);

        const geom50 = Array.from({ length: 50 }, (_, i) => `<Row T="${i === 0 ? 'MoveTo' : 'LineTo'}" IX="${i + 1}"><Cell N="X" V="${i}"/><Cell N="Y" V="0"/></Row>`).join('');
        const geomBomb = makeMasterBombZip(`<Cell N="Width" V="2"/><Cell N="Height" V="1"/><Section N="Geometry" IX="0">${geom50}</Section>`, 100);
        expect(() => ImportVsdxDiagram(geomBomb, { Archive: archive, Limits: { MaxExpandedGeometryRows: 1_000 } })).toThrow(/VSDX_EXPANSION_BUDGET_EXCEEDED/);

        // 4. Direct master-inheritance merge enforces per-shape cap & aggregate budget before allocating
        const makeShape = (id: string, startIx: number, count: number): ParsedDrawingShape => ({
            ID: id, Name: id, NameU: 'Process', Type: 'Shape',
            Cells: new Map([['Width', '2'], ['Height', '1']]),
            ConnectionPoints: Array.from({ length: count }, (_, i) => ({ Ix: String(startIx + i), X: 0, Y: 0 })),
            GeometryRows: [], HasApproximatedGeometry: false, HasUnsupportedEffect: false, Text: '', Children: [],
        });
        const baseShape = makeShape('1', 0, 150);
        const childMasterShape = makeShape('1', 150, 150);
        const masters = new Map<string, DrawingMasterDefinition>([
            ['base', { ID: 'base', Name: 'Base', NameU: 'Process', RootShapes: [baseShape], ShapesByID: new Map([['1', baseShape]]) }],
            ['sub', { ID: 'sub', Name: 'Sub', NameU: 'Process', BaseMasterID: 'base', RootShapes: [childMasterShape], ShapesByID: new Map([['1', childMasterShape]]) }],
        ]);
        const budget = CreateDrawingExpansionBudget();
        const instance: ParsedDrawingShape = { ...makeShape('10', 0, 0), MasterID: 'sub' };
        expect(() => ResolveShapeWithMaster(instance, masters, 16, undefined, budget)).toThrow(/VSDX_CONNECTION_POINT_LIMIT_EXCEEDED/);
    });

    it('Cycle 4 F-7: preserves document order for VSDX mixed-content <Text> with inline <fld> and <cp/> elements', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Inline"><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="3"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Text>Case <fld IX="0">42</fld> for <cp IX="0"/>Claire</Text>
                    </Shape>
                </Shapes></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        expect(res.Document.Nodes).toHaveLength(1);
        expect(res.Document.Nodes[0]?.Label).toBe('Case 42 for Claire');
    });

    it('F-1: assigns explicit ZIndex from source order when IDs sort opposite to paint order and with >10 shapes', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const shapeXml = [
            `<Shape ID="z" NameU="Process" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Text>BACKDROP</Text></Shape>`,
            `<Shape ID="a" NameU="Process" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Text>FRONT</Text></Shape>`,
            ...Array.from({ length: 12 }, (_, i) =>
                `<Shape ID="${i + 1}" NameU="Process" Type="Shape"><Cell N="PinX" V="${1 + i * 0.5}"/><Cell N="PinY" V="2"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Text>L${i}</Text></Shape>`),
        ].join('');

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Stack"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>${shapeXml}</Shapes></PageContents>`) },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        expect(res.Document.Nodes.map((n) => n.Label)).toEqual([
            'BACKDROP', 'FRONT', ...Array.from({ length: 12 }, (_, i) => `L${i}`),
        ]);
        for (let i = 1; i < res.Document.Nodes.length; i++) {
            expect(res.Document.Nodes[i - 1]!.ZIndex!).toBeLessThan(res.Document.Nodes[i]!.ZIndex!);
        }
    });

    it('F-5: merges partial Geometry and Connection rows cell-by-cell across masters, honors Del="1", and reports unresolved coordinates', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            {
                Name: 'visio/masters/masters.xml',
                Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}">
                    <Master ID="1" Name="Process" NameU="Process"><Rel r:id="rId1"/></Master>
                    <Master ID="2" Name="Dynamic Connector" NameU="Dynamic Connector"><Rel r:id="rId2"/></Master>
                </Masters>`),
            },
            {
                Name: 'visio/masters/_rels/masters.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master2.xml"/>
                </Relationships>`),
            },
            {
                Name: 'visio/masters/master1.xml',
                Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape">
                        <Cell N="Width" V="4"/><Cell N="Height" V="1"/>
                        <Section N="Connection">
                            <Row IX="0" N="PortA"><Cell N="X" V="0"/><Cell N="Y" V="0.5"/></Row>
                            <Row IX="1" N="PortDeleted"><Cell N="X" V="2"/><Cell N="Y" V="1"/></Row>
                        </Section>
                    </Shape>
                </Shapes></MasterContents>`),
            },
            {
                Name: 'visio/masters/master2.xml',
                Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="3"/><Cell N="Y" V="2"/></Row>
                            <Row T="LineTo" IX="3"><Cell N="X" V="8"/><Cell N="Y" V="0"/></Row>
                        </Section>
                    </Shape>
                </Shapes></MasterContents>`),
            },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="PartialRows"><PageSheet><Cell N="PageWidth" V="12"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" Master="1" Type="Shape">
                        <Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="4"/><Cell N="Height" V="1"/>
                        <Section N="Connection">
                            <Row IX="0"><Cell N="X" V="4"/></Row>
                            <Row IX="1" Del="1"/>
                        </Section>
                        <Text>OverridePortShape</Text>
                    </Shape>
                    <Shape ID="2" Master="1" Type="Shape">
                        <Cell N="PinX" V="9"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Section N="Connection">
                            <Row IX="2"><Cell N="X" V="1"/></Row>
                        </Section>
                        <Text>UnresolvedPortShape</Text>
                    </Shape>
                    <Shape ID="10" Master="2" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="0"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="8"/><Cell N="EndY" V="4"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0.5"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="6"/></Row>
                        </Section>
                        <Text>PartialMoveAndBend</Text>
                    </Shape>
                    <Shape ID="11" Master="2" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="0"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="8"/><Cell N="EndY" V="4"/>
                        <Section N="Geometry" IX="0">
                            <Row IX="2" Del="1"/>
                        </Section>
                        <Text>DeletedBend</Text>
                    </Shape>
                    <Shape ID="12" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="0"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="8"/><Cell N="EndY" V="4"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="6"/><Cell N="Y" V="2"/></Row>
                            <Row T="LineTo" IX="3"><Cell N="X" V="8"/><Cell N="Y" V="0"/></Row>
                        </Section>
                        <Text>UnresolvedStartKeepBend</Text>
                    </Shape>
                </Shapes><Connects>
                    <Connect FromSheet="10" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="10" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                </Connects></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });

        // 1. Shape 1 overrides only X=4 on a 4-inch-wide shape (Y=0.5 inherited) -> port lands on 'right'; IX=1 deleted
        const shape1 = res.Document.Nodes.find((n) => n.Label === 'OverridePortShape')!;
        expect(shape1.Ports).toHaveLength(1);
        expect(shape1.Ports[0]?.Side).toBe('right');
        expect(shape1.Ports[0]?.Label).toBe('PortA');

        // 2. Shape 2 adds IX=2 with only X (no master Y) -> records VSDX_UNRESOLVED_CONNECTION_POINT loss
        const shape2 = res.Document.Nodes.find((n) => n.Label === 'UnresolvedPortShape')!;
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNRESOLVED_CONNECTION_POINT' && l.ElementID === shape2.ID)).toBe(true);

        // 3. Connector 10 overrides MoveTo IX=1 (X only) and LineTo IX=2 (X=6, Y=2 inherited) -> waypoint (6*96=576, (8-(4+2))*96=192)
        const edge10 = res.Document.Edges.find((e) => e.Label === 'PartialMoveAndBend')!;
        expect(edge10.Waypoints).toEqual([{ X: 576, Y: 192 }]);
        expect(res.Losses.some((l) => l.ElementID === edge10.ID)).toBe(false);

        // 4. Connector 11 deletes middle row IX=2 -> zero waypoints
        const edge11 = res.Document.Edges.find((e) => e.Label === 'DeletedBend')!;
        expect(edge11.Waypoints).toBeUndefined();

        // 5. Connector 12 has unmastered MoveTo with missing Y -> reports loss AND preserves real bend IX=2 instead of slicing it off
        const edge12 = res.Document.Edges.find((e) => e.Label === 'UnresolvedStartKeepBend')!;
        expect(edge12.Waypoints).toEqual([{ X: 576, Y: 192 }]);
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNRESOLVED_GEOMETRY_ROW' && l.ElementID === edge12.ID)).toBe(true);
    });

    it('Cycle 6 F-4: treats an unmastered child inside a mastered group as local instead of inheriting the group master root shape', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/><Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"><Master ID="5" Name="Swimlane" NameU="Swimlane"><Rel r:id="rId1"/></Master></Masters>`) },
            { Name: 'visio/masters/_rels/masters.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master5.xml"/></Relationships>`) },
            {
                Name: 'visio/masters/master5.xml',
                Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Swimlane" Type="Group">
                        <Cell N="Width" V="6"/><Cell N="Height" V="3"/><Cell N="LineColor" V="#ff0000"/>
                        <Text>Lane title</Text>
                        <Shapes>
                            <Shape ID="7" NameU="Decision" Type="Shape">
                                <Cell N="Width" V="1.5"/><Cell N="Height" V="1"/><Cell N="LineColor" V="#0076b6"/>
                                <Text>Master Sub</Text>
                            </Shape>
                        </Shapes>
                    </Shape>
                </Shapes></MasterContents>`),
            },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="MasterGroup"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="10" Type="Group" Master="5">
                        <Cell N="PinX" V="4"/><Cell N="PinY" V="5"/><Cell N="Width" V="6"/><Cell N="Height" V="3"/>
                        <Cell N="LocPinX" V="3"/><Cell N="LocPinY" V="1.5"/>
                        <Shapes>
                            <Shape ID="11" Name="LocalStep" NameU="Process" Type="Shape">
                                <Cell N="PinX" V="1.5"/><Cell N="PinY" V="1.5"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                                <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/>
                            </Shape>
                            <Shape ID="12" Name="ExplicitSub" Type="Shape" MasterShape="7">
                                <Cell N="PinX" V="4"/><Cell N="PinY" V="1.5"/><Cell N="LocPinX" V="0.75"/><Cell N="LocPinY" V="0.5"/>
                            </Shape>
                        </Shapes>
                    </Shape>
                    <Shape ID="20" Name="OutsideStep" NameU="Process" Type="Shape">
                        <Cell N="PinX" V="2"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/>
                        <Cell N="LocPinX" V="1"/><Cell N="LocPinY" V="0.5"/>
                    </Shape>
                </Shapes></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        expect(res.Document.Groups).toHaveLength(1);
        expect(res.Document.Groups[0]?.Kind).toBe('swimlane');
        expect(res.Document.Groups[0]?.Label).toBe('Lane title');
        expect(res.Document.Groups[0]?.AccentColor).toBe('#ff0000');

        const inside = res.Document.Nodes.find((n) => n.ID.endsWith('-s-11'))!;
        const outside = res.Document.Nodes.find((n) => n.ID.endsWith('-s-20'))!;
        expect(inside.Kind).toBe('process');
        expect(inside.Label).toBe('LocalStep');
        expect(inside.AccentColor).toBeUndefined();
        expect(inside.Kind).toBe(outside.Kind);
        expect(inside.AccentColor).toBe(outside.AccentColor);

        // Child with explicit MasterShape="7" still inherits sub-shape 7 (Decision, #0076b6, 'Master Sub')
        const explicitSub = res.Document.Nodes.find((n) => n.ID.endsWith('-s-12'))!;
        expect(explicitSub.Kind).toBe('decision');
        expect(explicitSub.Label).toBe('Master Sub');
        expect(explicitSub.AccentColor).toBe('#0076b6');
    });

    it('Cycle 6 F-5: applies connector Pin/LocPin/Angle/Flip and parent transforms when extracting VSDX waypoints', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="ConnTransform"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/><Text>A</Text></Shape>
                    <Shape ID="2" NameU="Process" Type="Shape"><Cell N="PinX" V="6"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/><Text>B</Text></Shape>
                    <Shape ID="10" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="2"/><Cell N="BeginY" V="1"/><Cell N="EndX" V="2"/><Cell N="EndY" V="5"/>
                        <Cell N="PinX" V="2"/><Cell N="PinY" V="3"/><Cell N="Width" V="4"/><Cell N="Height" V="0"/>
                        <Cell N="LocPinX" V="2"/><Cell N="LocPinY" V="0"/><Cell N="Angle" V="${Math.PI / 2}"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="1"/><Cell N="Y" V="1"/></Row>
                            <Row T="LineTo" IX="3"><Cell N="X" V="4"/><Cell N="Y" V="0"/></Row>
                        </Section>
                        <Text>Rotated90</Text>
                    </Shape>
                    <Shape ID="11" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="2"/><Cell N="BeginY" V="1"/><Cell N="EndX" V="6"/><Cell N="EndY" V="1"/>
                        <Cell N="PinX" V="4"/><Cell N="PinY" V="1"/><Cell N="Width" V="4"/><Cell N="Height" V="0.25"/>
                        <Cell N="LocPinX" V="2"/><Cell N="LocPinY" V="0.125"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0.125"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
                            <Row T="LineTo" IX="3"><Cell N="X" V="4"/><Cell N="Y" V="0"/></Row>
                            <Row T="LineTo" IX="4"><Cell N="X" V="4"/><Cell N="Y" V="0.125"/></Row>
                        </Section>
                        <Text>UShapeOffsetLocPin</Text>
                    </Shape>
                    <Shape ID="12" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/>
                        <Cell N="BeginX" V="2"/><Cell N="BeginY" V="1"/><Cell N="EndX" V="6"/><Cell N="EndY" V="1"/>
                        <Cell N="PinX" V="4"/><Cell N="PinY" V="1"/><Cell N="Width" V="4"/><Cell N="Height" V="1"/>
                        <Cell N="LocPinX" V="2"/><Cell N="LocPinY" V="0.5"/><Cell N="FlipY" V="1"/>
                        <Section N="Geometry" IX="0">
                            <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0.5"/></Row>
                            <Row T="LineTo" IX="2"><Cell N="X" V="2"/><Cell N="Y" V="1"/></Row>
                            <Row T="LineTo" IX="3"><Cell N="X" V="4"/><Cell N="Y" V="0.5"/></Row>
                        </Section>
                        <Text>FlippedY</Text>
                    </Shape>
                </Shapes><Connects>
                    <Connect FromSheet="10" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="10" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                </Connects></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });

        // 1. Angle=90 deg: local (1,1) rotates to page (1,2) => canvas (96, 576)
        const rotEdge = res.Document.Edges.find((e) => e.Label === 'Rotated90')!;
        expect(rotEdge.Waypoints).toEqual([{ X: 96, Y: 576 }]);

        // 2. U-shaped connector with Height=0.25, LocPinY=0.125: bends at page (2,0.875),(6,0.875) => canvas (192,684),(576,684)
        const uEdge = res.Document.Edges.find((e) => e.Label === 'UShapeOffsetLocPin')!;
        expect(uEdge.Waypoints).toEqual([{ X: 192, Y: 684 }, { X: 576, Y: 684 }]);

        // 3. FlipY=1: local (2,1) mirrors around LocPinY=0.5 to page (4, 0.5) => canvas (384, 720)
        const flipEdge = res.Document.Edges.find((e) => e.Label === 'FlippedY')!;
        expect(flipEdge.Waypoints).toEqual([{ X: 384, Y: 720 }]);
    });

    it('Cycle 7 F-9: preserves explicit empty <Text></Text> as empty string and warns when <Text> is absent', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Labels"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" Name="Process.1" NameU="Process" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="6"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Text></Text></Shape>
                    <Shape ID="2" Name="Process.2" NameU="Process" Type="Shape"><Cell N="PinX" V="5"/><Cell N="PinY" V="6"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/></Shape>
                </Shapes></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        expect(res.Document.Nodes).toHaveLength(2);
        const explicitEmpty = res.Document.Nodes.find((n) => n.ID.endsWith('-s-1'))!;
        const missingText = res.Document.Nodes.find((n) => n.ID.endsWith('-s-2'))!;
        expect(explicitEmpty.Label).toBe('');
        expect(missingText.Label).toBe('Process.2');
        expect(res.Warnings.some((w) => w.Code === 'VSDX_MISSING_SHAPE_LABEL' && w.ElementID === missingText.ID)).toBe(true);
        expect(res.Warnings.some((w) => w.Code === 'VSDX_MISSING_SHAPE_LABEL' && w.ElementID === explicitEmpty.ID)).toBe(false);
    });

    it('Cycle 8 F-6: prefers the first visible member layer and reports VSDX_MULTI_LAYER_MEMBERSHIP_LOST for multi-layer shapes and connectors', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="MultiLayer"><PageSheet>
                    <Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/>
                    <Section N="Layer">
                        <Row IX="0"><Cell N="Name" V="VisibleLayer"/><Cell N="Visible" V="1"/><Cell N="Lock" V="0"/></Row>
                        <Row IX="1"><Cell N="Name" V="HiddenA"/><Cell N="Visible" V="0"/><Cell N="Lock" V="0"/></Row>
                        <Row IX="2"><Cell N="Name" V="HiddenB"/><Cell N="Visible" V="0"/><Cell N="Lock" V="0"/></Row>
                    </Section>
                </PageSheet><Rel r:id="rId1"/></Page></Pages>`),
            },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Process" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="6"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Cell N="LayerMember" V="1;0"/><Text>MixedVisible</Text></Shape>
                    <Shape ID="2" NameU="Process" Type="Shape"><Cell N="PinX" V="6"/><Cell N="PinY" V="6"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Cell N="LayerMember" V="1;2"/><Text>AllHidden</Text></Shape>
                    <Shape ID="3" NameU="Dynamic Connector" Type="Shape"><Cell N="ObjType" V="2"/><Cell N="BeginX" V="3"/><Cell N="BeginY" V="6"/><Cell N="EndX" V="5"/><Cell N="EndY" V="6"/><Cell N="LayerMember" V="1;0"/><Text>Flow</Text></Shape>
                </Shapes><Connects>
                    <Connect FromSheet="3" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="3" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                </Connects></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });
        const visibleLayer = res.Document.Layers!.find((l) => l.Name === 'VisibleLayer')!;
        const hiddenA = res.Document.Layers!.find((l) => l.Name === 'HiddenA')!;
        const mixedNode = res.Document.Nodes.find((n) => n.Label === 'MixedVisible')!;
        const allHiddenNode = res.Document.Nodes.find((n) => n.Label === 'AllHidden')!;
        const connEdge = res.Document.Edges[0]!;

        expect(mixedNode.LayerID).toBe(visibleLayer.ID);
        expect(allHiddenNode.LayerID).toBe(hiddenA.ID);
        expect(connEdge.LayerID).toBe(visibleLayer.ID);

        expect(res.Losses.some((l) => l.Code === 'VSDX_MULTI_LAYER_MEMBERSHIP_LOST' && l.ElementID === mixedNode.ID)).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'VSDX_MULTI_LAYER_MEMBERSHIP_LOST' && l.ElementID === allHiddenNode.ID)).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'VSDX_MULTI_LAYER_MEMBERSHIP_LOST' && l.ElementID === connEdge.ID)).toBe(true);
    });

    it('Cycle 9 F-1: caches shared master parts, rejects duplicate page parts, enforces master/page counts, and bounds cumulative package XML events', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
        const baseParts = [
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            {
                Name: 'visio/_rels/document.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>
                </Relationships>`),
            },
        ];

        // 1. 120 <Master> entries sharing one heavy master part parse the part ONCE (fast, bounded memory, shared object)
        const manyMasterEntries = Array.from({ length: 120 }, (_, i) =>
            `<Master ID="${i + 1}" Name="Process" NameU="Process"><Rel r:id="rId1"/></Master>`).join('');
        const heavyCells = Array.from({ length: 5_000 }, (_, i) => `<Cell N="Prop_${i}" V="1"/>`).join('');
        const sharedMasterZip = archive.WriteZip([
            ...baseParts,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}">${manyMasterEntries}</Masters>`) },
            { Name: 'visio/masters/_rels/masters.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/></Relationships>`) },
            { Name: 'visio/masters/master1.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Process" Type="Shape">${heavyCells}</Shape></Shapes></MasterContents>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="P1"><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes><Shape ID="1" Master="1" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Text>Step 1</Text></Shape></Shapes></PageContents>`) },
        ]);
        const t0 = performance.now();
        const sharedMasterRes = ImportVsdxDiagram(sharedMasterZip, { Archive: archive });
        expect(performance.now() - t0).toBeLessThan(1500);
        expect(sharedMasterRes.Document.Nodes).toHaveLength(1);
        expect(sharedMasterRes.Document.Nodes[0]?.Label).toBe('Step 1');

        // 2. Exceeding MaxVsdxMasters throws typed DiagramFormatError
        let masterCapErr: unknown;
        try { ImportVsdxDiagram(sharedMasterZip, { Archive: archive, Limits: { MaxVsdxMasters: 50 } }); } catch (e) { masterCapErr = e; }
        expect(masterCapErr).toBeInstanceOf(DiagramFormatError);
        expect((masterCapErr as DiagramFormatError).Code).toBe('VSDX_MASTER_LIMIT_EXCEEDED');
        expect((masterCapErr as DiagramFormatError).Format).toBe('vsdx');

        // 3. Multiple <Page> entries targeting the same page part (same r:id or aliased r:id) fail with VSDX_DUPLICATE_PAGE_PART
        const duplicatePageZip = archive.WriteZip([
            ...baseParts,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"/>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}">
                    <Page ID="0" Name="P1"><Rel r:id="rId1"/></Page>
                    <Page ID="1" Name="P2"><Rel r:id="rId1"/></Page>
                </Pages>`),
            },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes/></PageContents>`) },
        ]);
        let dupPageErr: unknown;
        try { ImportVsdxDiagram(duplicatePageZip, { Archive: archive }); } catch (e) { dupPageErr = e; }
        expect(dupPageErr).toBeInstanceOf(DiagramFormatError);
        expect((dupPageErr as DiagramFormatError).Code).toBe('VSDX_DUPLICATE_PAGE_PART');
        expect((dupPageErr as DiagramFormatError).Format).toBe('vsdx');

        // Distinct r:ids resolving to the same canonical part (case/./ alias) are also rejected
        const aliasPageZip = archive.WriteZip([
            ...baseParts,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"/>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}">
                    <Page ID="0" Name="P1"><Rel r:id="rId1"/></Page>
                    <Page ID="1" Name="P2"><Rel r:id="rId2"/></Page>
                </Pages>`),
            },
            {
                Name: 'visio/pages/_rels/pages.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="./PAGE1.XML"/>
                </Relationships>`),
            },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes/></PageContents>`) },
        ]);
        expect(() => ImportVsdxDiagram(aliasPageZip, { Archive: archive })).toThrow(/VSDX_DUPLICATE_PAGE_PART/);

        // 4. Exceeding MaxVsdxPages throws typed VSDX_PAGE_LIMIT_EXCEEDED
        const threePagesZip = archive.WriteZip([
            ...baseParts,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"/>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}">
                    <Page ID="0" Name="P1"><Rel r:id="rId1"/></Page>
                    <Page ID="1" Name="P2"><Rel r:id="rId2"/></Page>
                    <Page ID="2" Name="P3"><Rel r:id="rId3"/></Page>
                </Pages>`),
            },
            {
                Name: 'visio/pages/_rels/pages.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page2.xml"/>
                    <Relationship Id="rId3" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page3.xml"/>
                </Relationships>`),
            },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>${Array.from({ length: 40 }, (_, i) => `<Shape ID="${i + 1}" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Text>S${i}</Text></Shape>`).join('')}</Shapes></PageContents>`) },
            { Name: 'visio/pages/page2.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>${Array.from({ length: 40 }, (_, i) => `<Shape ID="${i + 1}" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Text>S${i}</Text></Shape>`).join('')}</Shapes></PageContents>`) },
            { Name: 'visio/pages/page3.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>${Array.from({ length: 40 }, (_, i) => `<Shape ID="${i + 1}" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Text>S${i}</Text></Shape>`).join('')}</Shapes></PageContents>`) },
        ]);
        expect(() => ImportVsdxDiagram(threePagesZip, { Archive: archive, Limits: { MaxVsdxPages: 2 } })).toThrow(/VSDX_PAGE_LIMIT_EXCEEDED/);

        // 5. Cumulative package XML event budget rejects multi-part packages even when each part is below XmlMaxEvents
        let pkgBudgetErr: unknown;
        try {
            ImportVsdxDiagram(threePagesZip, { Archive: archive, Limits: { XmlMaxEvents: 600, XmlMaxPackageEvents: 900 } });
        } catch (e) { pkgBudgetErr = e; }
        expect(pkgBudgetErr).toBeInstanceOf(DiagramFormatError);
        expect((pkgBudgetErr as DiagramFormatError).Code).toBe('XML_PACKAGE_EVENT_LIMIT_EXCEEDED');
        expect((pkgBudgetErr as DiagramFormatError).Format).toBe('vsdx');

        // Verify OpcPackageReader tracks TotalXmlEvents and XmlPartsParsed
        const reader = new OpcPackageReader(threePagesZip, archive, DEFAULT_DIAGRAM_FORMAT_LIMITS);
        expect(reader.XmlPartsParsed).toBe(1);
        expect(reader.TotalXmlEvents).toBeGreaterThan(0);
    });

    it('Cycle 9 F-7 & F-8: treats absent EndArrow as none, diagnoses unmapped BeginArrow/EndArrow values, and reports unknown stencils', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const zip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            {
                Name: 'visio/_rels/document.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>
                </Relationships>`),
            },
            {
                Name: 'visio/masters/masters.xml',
                Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}">
                    <Master ID="1" Name="Core Router" NameU="Core Router"><Rel r:id="rId1"/></Master>
                    <Master ID="2" Name="Process" NameU="Process"><Rel r:id="rId2"/></Master>
                    <Master ID="3" Name="Dynamic Connector" NameU="Dynamic Connector"><Rel r:id="rId3"/></Master>
                </Masters>`),
            },
            {
                Name: 'visio/masters/_rels/masters.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master2.xml"/>
                    <Relationship Id="rId3" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master3.xml"/>
                </Relationships>`),
            },
            {
                Name: 'visio/masters/master1.xml',
                Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Core Router" Type="Shape">
                    <Cell N="Width" V="1.5"/><Cell N="Height" V="1"/>
                    <Section N="Geometry" IX="0">
                        <Row T="MoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
                        <Row T="LineTo" IX="2"><Cell N="X" V="1.5"/><Cell N="Y" V="0"/></Row>
                        <Row T="LineTo" IX="3"><Cell N="X" V="0.75"/><Cell N="Y" V="1"/></Row>
                        <Row T="LineTo" IX="4"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>
                    </Section>
                </Shape></Shapes></MasterContents>`),
            },
            { Name: 'visio/masters/master2.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Process" Type="Shape"><Cell N="Width" V="1.5"/><Cell N="Height" V="0.75"/></Shape></Shapes></MasterContents>`) },
            { Name: 'visio/masters/master3.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Dynamic Connector" Type="Shape"><Cell N="ObjType" V="2"/><Cell N="EndArrow" V="4"/></Shape></Shapes></MasterContents>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="Network"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" Master="1" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="6"/><Text>Router A</Text></Shape>
                    <Shape ID="2" Master="2" Type="Shape"><Cell N="PinX" V="6"/><Cell N="PinY" V="6"/><Text>Step B</Text></Shape>
                    <Shape ID="10" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/><Cell N="BeginX" V="3"/><Cell N="BeginY" V="6"/><Cell N="EndX" V="5"/><Cell N="EndY" V="6"/>
                        <Cell N="BeginArrow" V="39"/>
                        <Text>UnmappedBeginNoEnd</Text>
                    </Shape>
                    <Shape ID="11" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/><Cell N="BeginX" V="3"/><Cell N="BeginY" V="5"/><Cell N="EndX" V="5"/><Cell N="EndY" V="5"/>
                        <Text>PlainUndirected</Text>
                    </Shape>
                    <Shape ID="12" Master="3" Type="Shape">
                        <Cell N="ObjType" V="2"/><Cell N="BeginX" V="3"/><Cell N="BeginY" V="4"/><Cell N="EndX" V="5"/><Cell N="EndY" V="4"/>
                        <Text>InheritedDirected</Text>
                    </Shape>
                    <Shape ID="13" NameU="Dynamic Connector" Type="Shape">
                        <Cell N="ObjType" V="2"/><Cell N="BeginX" V="3"/><Cell N="BeginY" V="3"/><Cell N="EndX" V="5"/><Cell N="EndY" V="3"/>
                        <Cell N="EndArrow" V="42"/>
                        <Text>UnmappedEnd</Text>
                    </Shape>
                </Shapes><Connects>
                    <Connect FromSheet="10" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="10" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="11" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="12" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                    <Connect FromSheet="13" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
                    <Connect FromSheet="13" FromCell="EndX" ToSheet="2" ToCell="PinX"/>
                </Connects></PageContents>`),
            },
        ]);

        const res = ImportVsdxDiagram(zip, { Archive: archive });

        // F-8: 'Core Router' falls back to 'process' AND records VSDX_UNSUPPORTED_SHAPE naming the stencil
        const router = res.Document.Nodes.find((n) => n.Label === 'Router A')!;
        const stepB = res.Document.Nodes.find((n) => n.Label === 'Step B')!;
        expect(router.Kind).toBe('process');
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_SHAPE' && l.ElementID === router.ID && l.Message.includes('Core Router'))).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_SHAPE' && l.ElementID === stepB.ID)).toBe(false);

        // F-7: missing EndArrow imports as 'none', unmapped BeginArrow=39 / EndArrow=42 record VSDX_UNSUPPORTED_ARROW, inherited EndArrow=4 stays 'arrow'
        const e10 = res.Document.Edges.find((e) => e.Label === 'UnmappedBeginNoEnd')!;
        const e11 = res.Document.Edges.find((e) => e.Label === 'PlainUndirected')!;
        const e12 = res.Document.Edges.find((e) => e.Label === 'InheritedDirected')!;
        const e13 = res.Document.Edges.find((e) => e.Label === 'UnmappedEnd')!;

        expect(e10.EndMarker).toBe('none');
        expect(e10.StartMarker).toBe('arrow');
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_ARROW' && l.ElementID === e10.ID && l.Message.includes('BeginArrow') && l.Message.includes('39'))).toBe(true);

        expect(e11.EndMarker).toBe('none');
        expect(e11.StartMarker).toBeUndefined();
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_ARROW' && l.ElementID === e11.ID)).toBe(false);

        expect(e12.EndMarker).toBe('arrow');
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_ARROW' && l.ElementID === e12.ID)).toBe(false);

        expect(e13.EndMarker).toBe('arrow');
        expect(res.Losses.some((l) => l.Code === 'VSDX_UNSUPPORTED_ARROW' && l.ElementID === e13.ID && l.Message.includes('EndArrow') && l.Message.includes('42'))).toBe(true);
    });

    it('Cycle 10 F-2 & F-3: skips Del="1" master/top-level shapes before counting and reports VSDX_GROUP_MEMBER_LAYER_LOST with visibility changes in both directions', () => {
        const archive = createTestArchivePort();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        // F-2: Master group with two master children (6='Kept', 7='Removed'); instance marks MasterShape="7" with Del="1",
        // plus a deleted top-level shape and a deleted top-level group containing children.
        const delZip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            {
                Name: 'visio/_rels/document.xml.rels',
                Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}">
                    <Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>
                    <Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>
                </Relationships>`),
            },
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"><Master ID="1" Name="Group" NameU="Group"><Rel r:id="rId1"/></Master></Masters>`) },
            { Name: 'visio/masters/_rels/masters.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/></Relationships>`) },
            {
                Name: 'visio/masters/master1.xml',
                Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes>
                    <Shape ID="5" NameU="Group" Type="Group">
                        <Cell N="Width" V="4"/><Cell N="Height" V="2"/>
                        <Shapes>
                            <Shape ID="6" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1.2"/><Cell N="Height" V="0.6"/><Text>Kept</Text></Shape>
                            <Shape ID="7" NameU="Process" Type="Shape"><Cell N="PinX" V="3"/><Cell N="PinY" V="1"/><Cell N="Width" V="1.2"/><Cell N="Height" V="0.6"/><Text>Removed</Text></Shape>
                        </Shapes>
                    </Shape>
                </Shapes></MasterContents>`),
            },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="DelTest"><PageSheet><Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/></PageSheet><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Group" Type="Group" Master="1">
                        <Cell N="PinX" V="4"/><Cell N="PinY" V="5"/><Cell N="Width" V="4"/><Cell N="Height" V="2"/><Text>ICF Zone</Text>
                        <Shapes>
                            <Shape ID="2" MasterShape="6" Type="Shape"/>
                            <Shape ID="3" MasterShape="7" Del="1"/>
                        </Shapes>
                    </Shape>
                    <Shape ID="4" NameU="Process" Type="Shape" Del="1"><Cell N="PinX" V="8"/><Cell N="PinY" V="5"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/><Text>Deleted Top</Text></Shape>
                    <Shape ID="5" NameU="Group" Type="Group" Del="1">
                        <Cell N="PinX" V="8"/><Cell N="PinY" V="2"/><Cell N="Width" V="2"/><Cell N="Height" V="2"/><Text>Deleted Group</Text>
                        <Shapes>
                            <Shape ID="6" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="1"/><Text>Deleted Group Child</Text></Shape>
                        </Shapes>
                    </Shape>
                </Shapes></PageContents>`),
            },
        ]);

        // Only 1 page + 1 group + 1 kept child = 3 counted elements (deleted shapes & children must not count toward limit=3)
        const delRes = ImportVsdxDiagram(delZip, { Archive: archive, Limits: { MaxImportedElements: 3 } });
        expect(delRes.Document.Groups.map((g) => g.Label)).toEqual(['ICF Zone']);
        expect(delRes.Document.Nodes.map((n) => n.Label)).toEqual(['Kept']);
        expect(delRes.Losses).toHaveLength(0);

        // F-3: Group member layer mismatch in both directions (hidden child in visible group AND visible child in hidden group)
        const layerZip = archive.WriteZip([
            { Name: '[Content_Types].xml', Data: EncodeDiagramUtf8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`) },
            { Name: '_rels/.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/></Relationships>`) },
            { Name: 'visio/document.xml', Data: EncodeDiagramUtf8(`<VisioDocument xmlns="${NS}"/>`) },
            { Name: 'visio/_rels/document.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/pages.xml',
                Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="LayerMismatch"><PageSheet>
                    <Cell N="PageWidth" V="10"/><Cell N="PageHeight" V="8"/>
                    <Section N="Layer">
                        <Row IX="0"><Cell N="Name" V="Public"/><Cell N="Visible" V="1"/><Cell N="Lock" V="0"/></Row>
                        <Row IX="1"><Cell N="Name" V="Private"/><Cell N="Visible" V="0"/><Cell N="Lock" V="0"/></Row>
                        <Row IX="2"><Cell N="Name" V="Review"/><Cell N="Visible" V="1"/><Cell N="Lock" V="0"/></Row>
                    </Section>
                </PageSheet><Rel r:id="rId1"/></Page></Pages>`),
            },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            {
                Name: 'visio/pages/page1.xml',
                Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes>
                    <Shape ID="1" NameU="Group" Type="Group">
                        <Cell N="PinX" V="3"/><Cell N="PinY" V="6"/><Cell N="Width" V="4"/><Cell N="Height" V="2"/><Text>Visible Group</Text>
                        <Shapes>
                            <Shape ID="2" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Cell N="LayerMember" V="1"/><Text>Internal notes</Text></Shape>
                            <Shape ID="3" NameU="Process" Type="Shape"><Cell N="PinX" V="3"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Cell N="LayerMember" V="2"/><Text>Peer visible</Text></Shape>
                        </Shapes>
                    </Shape>
                    <Shape ID="4" NameU="Group" Type="Group">
                        <Cell N="PinX" V="3"/><Cell N="PinY" V="2.5"/><Cell N="Width" V="4"/><Cell N="Height" V="2"/><Cell N="LayerMember" V="1"/><Text>Hidden Group</Text>
                        <Shapes>
                            <Shape ID="5" NameU="Process" Type="Shape"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Cell N="LayerMember" V="0"/><Text>Exposed step</Text></Shape>
                            <Shape ID="6" NameU="Process" Type="Shape"><Cell N="PinX" V="3"/><Cell N="PinY" V="1"/><Cell N="Width" V="1"/><Cell N="Height" V="0.5"/><Cell N="LayerMember" V="1"/><Text>Matching hidden</Text></Shape>
                        </Shapes>
                    </Shape>
                </Shapes></PageContents>`),
            },
        ]);

        const layerRes = ImportVsdxDiagram(layerZip, { Archive: archive });
        const internalNotes = layerRes.Document.Nodes.find((n) => n.Label === 'Internal notes')!;
        const peerVisible = layerRes.Document.Nodes.find((n) => n.Label === 'Peer visible')!;
        const exposedStep = layerRes.Document.Nodes.find((n) => n.Label === 'Exposed step')!;
        const matchingHidden = layerRes.Document.Nodes.find((n) => n.Label === 'Matching hidden')!;

        const hiddenToVisibleLoss = layerRes.Losses.find((l) => l.Code === 'VSDX_GROUP_MEMBER_LAYER_LOST' && l.ElementID === internalNotes.ID);
        expect(hiddenToVisibleLoss).toBeDefined();
        expect(hiddenToVisibleLoss!.Message).toMatch(/hidden to visible/i);

        const visibleToHiddenLoss = layerRes.Losses.find((l) => l.Code === 'VSDX_GROUP_MEMBER_LAYER_LOST' && l.ElementID === exposedStep.ID);
        expect(visibleToHiddenLoss).toBeDefined();
        expect(visibleToHiddenLoss!.Message).toMatch(/visible to hidden/i);

        const sameVisLoss = layerRes.Losses.find((l) => l.Code === 'VSDX_GROUP_MEMBER_LAYER_LOST' && l.ElementID === peerVisible.ID);
        expect(sameVisLoss).toBeDefined();
        expect(sameVisLoss!.Message).not.toMatch(/Visibility changed/i);

        expect(layerRes.Losses.some((l) => l.Code === 'VSDX_GROUP_MEMBER_LAYER_LOST' && l.ElementID === matchingHidden.ID)).toBe(false);
    });
});
