import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramCardinality, type DiagramDocument, type DiagramMarkerKind } from '../types.js';
import {
    DecodeDiagramBase64Strict,
    DecodeDiagramUtf8,
    EncodeDiagramBase64,
    EncodeDiagramUtf8,
    ExportDrawioDiagram,
    ImportDrawioDiagram,
    NormalizeDiagramArchivePath,
    type DiagramArchivePort,
} from '../formats/index.js';

function createDeflatePort(): DiagramArchivePort {
    return {
        ReadZip: () => new Map(),
        WriteZip: () => new Uint8Array(),
        InflateRaw(bytes: Uint8Array, maxOutputBytes: number): Uint8Array {
            const out = new Uint8Array(inflateRawSync(bytes, { maxOutputLength: maxOutputBytes }));
            if (out.byteLength > maxOutputBytes) throw new Error('Inflate limit exceeded');
            return out;
        },
        DeflateRaw: (bytes: Uint8Array) => new Uint8Array(deflateRawSync(bytes)),
        NormalizePath: NormalizeDiagramArchivePath,
        EncodeUtf8: EncodeDiagramUtf8,
        DecodeUtf8: DecodeDiagramUtf8,
        EncodeBase64: EncodeDiagramBase64,
        DecodeBase64: DecodeDiagramBase64Strict,
    };
}

describe('PR1-S12: Compressed and plain mxGraph (.drawio) codec', () => {
    it('imports raw mxGraphModel with parent-relative cells, UserObject HTML stripping, layers, and waypoints', () => {
        const rawMx = `<mxGraphModel>
  <root>
    <mxCell id="0"/>
    <mxCell id="1" value="Main Layer" parent="0"/>
    <mxCell id="2" value="Hidden Notes" parent="0" visible="0" locked="1"/>
    <mxCell id="g1" value="ICF Jury Lane" style="swimlane;strokeColor=#0076b6;" vertex="1" parent="1">
      <mxGeometry x="50" y="40" width="460" height="220" as="geometry"/>
    </mxCell>
    <UserObject id="u1" label="&lt;b&gt;Claire Dubois&lt;/b&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;br/&gt;Flight Intake">
      <mxCell style="rounded=1;html=1;strokeColor=#1d4ed8;" vertex="1" parent="g1">
        <mxGeometry x="20" y="60" width="150" height="70" as="geometry"/>
      </mxCell>
    </UserObject>
    <mxCell id="n2" value="Medal Ready?" style="rhombus;strokeColor=#b45309;" vertex="1" parent="g1">
      <mxGeometry x="250" y="55" width="130" height="80" as="geometry"/>
    </mxCell>
    <mxCell id="e1" value="Scorecard" style="edgeStyle=orthogonalEdgeStyle;dashed=1;exitX=1;exitY=0.5;entryX=0;entryY=0.5;endArrow=classic;" edge="1" parent="1" source="u1" target="n2">
      <mxGeometry relative="1" as="geometry">
        <Array as="points"><mxPoint x="260" y="135"/></Array>
      </mxGeometry>
    </mxCell>
  </root>
</mxGraphModel>`;

        const res = ImportDrawioDiagram(rawMx, { FileName: 'icf-cup.drawio' });
        expect(res.Format).toBe('drawio');
        expect(res.Document.Layers).toHaveLength(2);
        expect(res.Document.Layers?.[1]?.Visible).toBe(false);
        expect(res.Document.Layers?.[1]?.Locked).toBe(true);
        expect(res.Document.Groups).toHaveLength(1);
        expect(res.Document.Groups[0]?.Kind).toBe('swimlane');

        const n1 = res.Document.Nodes.find((n) => n.Label.includes('Claire Dubois'));
        expect(n1?.Label).toBe('Claire Dubois\nFlight Intake');
        // Parent-relative (50+20, 40+60) = (70, 100)
        expect(n1?.Position).toEqual({ X: 70, Y: 100 });
        expect(n1?.GroupID).toBe(res.Document.Groups[0]?.ID);

        const n2 = res.Document.Nodes.find((n) => n.Label === 'Medal Ready?');
        expect(n2?.Kind).toBe('decision');
        expect(n2?.Position).toEqual({ X: 300, Y: 95 });

        expect(res.Document.Edges).toHaveLength(1);
        const edge = res.Document.Edges[0]!;
        expect(edge.LineStyle).toBe('dashed');
        expect(edge.SourceSide).toBe('right');
        expect(edge.TargetSide).toBe('left');
        expect(edge.Waypoints).toEqual([{ X: 260, Y: 135 }]);
    });

    it('round-trips multi-page documents in both plain and compressed mxfile formats', () => {
        const archive = createDeflatePort();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-sponsorship',
            Title: 'ICF Sponsorship Review',
            Pages: [
                { ID: 'p1', Name: 'Qualification', Order: 0 },
                { ID: 'p2', Name: 'Approval', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Base', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                {
                    ID: 'g1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'Brand Review',
                    Position: { X: 40, Y: 30 },
                    Size: { Width: 440, Height: 200 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'database',
                    Label: 'ICF-SPN-2026-001',
                    Position: { X: 80, Y: 80 },
                    Size: { Width: 150, Height: 70 },
                    Ports: [],
                },
                {
                    ID: 'n2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'document',
                    Label: 'Proposal Draft',
                    Position: { X: 300, Y: 80 },
                    Size: { Width: 150, Height: 70 },
                    Ports: [],
                },
                {
                    ID: 'n3',
                    PageID: 'p2',
                    LayerID: 'l2',
                    Kind: 'start-end',
                    Label: 'Board Sign-Off',
                    Position: { X: 100, Y: 100 },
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
                    Label: 'Benefits Match',
                    Routing: 'curved',
                    LineStyle: 'dotted',
                    Waypoints: [{ X: 260, Y: 120 }],
                },
            ],
        };

        // 1. Plain uncompressed round trip
        const plain = ExportDrawioDiagram(doc, { Format: 'drawio' });
        const plainText = DecodeDiagramUtf8(plain.Bytes);
        expect(plainText).toContain('<mxGraphModel>');
        const fromPlain = ImportDrawioDiagram(plain.Bytes);
        expect(fromPlain.Document.Pages).toHaveLength(2);
        expect(fromPlain.Document.Nodes.find((n) => n.Label === 'ICF-SPN-2026-001')?.Kind).toBe('database');
        expect(fromPlain.Document.Edges[0]?.Routing).toBe('curved');
        expect(fromPlain.Document.Edges[0]?.LineStyle).toBe('dotted');
        expect(fromPlain.Document.Edges[0]?.Waypoints).toEqual([{ X: 260, Y: 120 }]);

        // 2. Compressed round trip (Base64 -> raw DEFLATE -> URI -> XML)
        const compressed = ExportDrawioDiagram(doc, { Format: 'drawio', CompressDrawio: true, Archive: archive });
        const compText = DecodeDiagramUtf8(compressed.Bytes);
        expect(compText).not.toContain('<mxGraphModel>');
        const fromCompressed = ImportDrawioDiagram(compressed.Bytes, { Archive: archive });
        expect(fromCompressed.Document.Pages).toHaveLength(2);
        expect(fromCompressed.Document.Nodes).toHaveLength(3);
        expect(fromCompressed.Document.Nodes.find((n) => n.Label === 'Proposal Draft')?.Position).toEqual({ X: 300, Y: 80 });
        expect(fromCompressed.Document.Edges[0]?.Label).toBe('Benefits Match');
    });

    it('rejects XXE, invalid Base64, inflate bombs, aggregate page bombs, and malformed URI sequences', () => {
        const archive = createDeflatePort();

        // XXE in plain mxfile
        expect(() => ImportDrawioDiagram('<!DOCTYPE mxfile [<!ENTITY a "b">]><mxfile/>')).toThrow(/XML_DOCTYPE_FORBIDDEN/);

        // Invalid Base64 in compressed diagram
        expect(() =>
            ImportDrawioDiagram('<mxfile><diagram id="1" name="P1">not!valid!b64</diagram></mxfile>', { Archive: archive }),
        ).toThrow(/INVALID_BASE64/);

        // Malformed URI percent-encoding inside valid deflated Base64
        const badUriPayload = EncodeDiagramBase64(archive.DeflateRaw(EncodeDiagramUtf8('%ZZ%GG')));
        expect(() =>
            ImportDrawioDiagram(`<mxfile><diagram id="1" name="P1">${badUriPayload}</diagram></mxfile>`, { Archive: archive }),
        ).toThrow(/DRAWIO_INVALID_URI/);

        // Per-page inflate cap enforcement
        const bigModel = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${'A'.repeat(2000)}" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="40" as="geometry"/></mxCell></root></mxGraphModel>`;
        const bigCompressed = EncodeDiagramBase64(archive.DeflateRaw(EncodeDiagramUtf8(encodeURIComponent(bigModel))));
        expect(() =>
            ImportDrawioDiagram(`<mxfile><diagram id="1" name="P1">${bigCompressed}</diagram></mxfile>`, {
                Archive: archive,
                Limits: { CompressedPageMaxInflatedBytes: 512 },
            }),
        ).toThrow(/DRAWIO_INFLATE_FAILED|DRAWIO_PAGE_LIMIT_EXCEEDED|BASE64_LIMIT_EXCEEDED/);

        // Aggregate multi-page budget enforcement (outer compressed XML < 700 bytes, 3 inflated pages > 1,500 bytes)
        const compressiblePage = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${'X'.repeat(500)}" vertex="1" parent="1"><mxGeometry x="0" y="0" width="100" height="40" as="geometry"/></mxCell></root></mxGraphModel>`;
        const smallComp = EncodeDiagramBase64(archive.DeflateRaw(EncodeDiagramUtf8(encodeURIComponent(compressiblePage))));
        const multiPage = `<mxfile><diagram id="1" name="P1">${smallComp}</diagram><diagram id="2" name="P2">${smallComp}</diagram><diagram id="3" name="P3">${smallComp}</diagram></mxfile>`;
        expect(() =>
            ImportDrawioDiagram(multiPage, {
                Archive: archive,
                Limits: { CompressedPageMaxAggregateBytes: 900 },
            }),
        ).toThrow(/BASE64_LIMIT_EXCEEDED|DRAWIO_INFLATE_FAILED|DRAWIO_AGGREGATE_LIMIT_EXCEEDED|DRAWIO_DECODED_LIMIT_EXCEEDED|DRAWIO_PAGE_LIMIT_EXCEEDED/);
    });

    it('F-2: memoizes parent chains in O(N), caps parent depth, and counts non-vertex mxCells', () => {
        // 1. Deep chain exceeding parent depth cap fails fast
        const deepCells: string[] = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
        let prev = '1';
        for (let i = 2; i <= 160; i++) {
            deepCells.push(`<mxCell id="p${i}" parent="${prev}"/>`);
            prev = `p${i}`;
        }
        deepCells.push(`<mxCell id="leaf" value="Leaf" vertex="1" parent="${prev}"><mxGeometry x="10" y="10" width="80" height="40" as="geometry"/></mxCell>`);
        expect(() => ImportDrawioDiagram(`<mxGraphModel><root>${deepCells.join('')}</root></mxGraphModel>`)).toThrow(/DRAWIO_PARENT_DEPTH_EXCEEDED/);

        // 2. Non-vertex plain mxCells count against MaxImportedElements
        const manyPlain = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
        for (let i = 2; i <= 105; i++) manyPlain.push(`<mxCell id="c${i}" parent="1"/>`);
        expect(() =>
            ImportDrawioDiagram(`<mxGraphModel><root>${manyPlain.join('')}</root></mxGraphModel>`, { Limits: { MaxImportedElements: 50 } }),
        ).toThrow(/ELEMENT_LIMIT_EXCEEDED/);

        // 3. 100-deep chain with 1,500 vertices attached at its tail completes fast via ancestor memoization
        const memoCells: string[] = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
        let tail = '1';
        for (let i = 2; i <= 100; i++) {
            memoCells.push(`<mxCell id="m${i}" parent="${tail}"><mxGeometry x="1" y="1" width="10" height="10" as="geometry"/></mxCell>`);
            tail = `m${i}`;
        }
        for (let v = 0; v < 1_500; v++) {
            memoCells.push(`<mxCell id="v${v}" value="V${v}" vertex="1" parent="${tail}"><mxGeometry x="${v}" y="5" width="40" height="20" as="geometry"/></mxCell>`);
        }
        const t0 = performance.now();
        const res = ImportDrawioDiagram(`<mxGraphModel><root>${memoCells.join('')}</root></mxGraphModel>`);
        expect(performance.now() - t0).toBeLessThan(1500);
        expect(res.Document.Nodes).toHaveLength(1_500);
        expect(res.Document.Nodes[0]?.Position).toEqual({ X: 99, Y: 104 });
    });

    it('F-8: resolves container-parented edge waypoints, edgeLabel children, and relative child vertices', () => {
        const xml = `<mxGraphModel>
  <root>
    <mxCell id="0"/>
    <mxCell id="1" parent="0"/>
    <mxCell id="lane" value="Review Lane" style="swimlane;" vertex="1" parent="1">
      <mxGeometry x="400" y="300" width="400" height="200" as="geometry"/>
    </mxCell>
    <mxCell id="n1" value="Start" style="rounded=1;" vertex="1" parent="lane">
      <mxGeometry x="20" y="40" width="100" height="50" as="geometry"/>
    </mxCell>
    <mxCell id="n2" value="Badge" style="rounded=1;" vertex="1" parent="lane">
      <mxGeometry x="0.5" y="0.25" width="80" height="40" relative="1" as="geometry">
        <mxPoint x="10" y="-5" as="offset"/>
      </mxGeometry>
    </mxCell>
    <mxCell id="e1" value="" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="lane" source="n1" target="n2">
      <mxGeometry relative="1" as="geometry">
        <Array as="points"><mxPoint x="200" y="120"/></Array>
      </mxGeometry>
    </mxCell>
    <mxCell id="el1" value="approved" style="edgeLabel;html=0;" vertex="1" connectable="0" parent="e1">
      <mxGeometry x="-0.2" relative="1" as="geometry"><mxPoint as="offset"/></mxGeometry>
    </mxCell>
  </root>
</mxGraphModel>`;

        const res = ImportDrawioDiagram(xml);
        // No stray node created for the edgeLabel child
        expect(res.Document.Nodes).toHaveLength(2);
        // Relative child vertex: (400 + 0.5*400 + 10, 300 + 0.25*200 - 5) = (610, 345)
        const relNode = res.Document.Nodes.find((n) => n.Label === 'Badge');
        expect(relNode?.Position).toEqual({ X: 610, Y: 345 });
        // Container-parented edge waypoint translated by lane offset (400,300) + (200,120) = (600,420)
        expect(res.Document.Edges).toHaveLength(1);
        expect(res.Document.Edges[0]?.Waypoints).toEqual([{ X: 600, Y: 420 }]);
        expect(res.Document.Edges[0]?.Label).toBe('approved');
    });

    it('F-9, F-14, F-16: preserves "<" comparison operators, derives port ratios, handles sanitized ID collisions, and enforces Strict', () => {
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-thresholds',
            Title: 'ICF Threshold Rules',
            Pages: [{ ID: 'p1', Name: 'Rules', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'decision', Label: 'Amount < 500 EUR',
                    Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 80 },
                    Ports: [
                        { ID: 'n1-r', Direction: 'output', Side: 'right', OffsetRatio: 0.25 },
                        { ID: 'n1-auto', Direction: 'output', Side: 'auto' },
                    ],
                },
                {
                    ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Rate <10% or >20%',
                    Position: { X: 300, Y: 40 }, Size: { Width: 160, Height: 80 },
                    Ports: [{ ID: 'n2-l', Direction: 'input', Side: 'left', OffsetRatio: 0.75 }],
                },
            ],
            Edges: [
                {
                    ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', SourcePortID: 'n1-r',
                    TargetNodeID: 'n2', TargetPortID: 'n2-l', Label: 'Score < 85',
                },
            ],
        };

        const exported = ExportDrawioDiagram(doc, { Format: 'drawio', Strict: true });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('exitX=1;exitY=0.25');
        expect(emitted).toContain('entryX=0;entryY=0.75');

        const reopened = ImportDrawioDiagram(exported.Bytes);
        expect(reopened.Document.Nodes.find((n) => n.Label === 'Amount < 500 EUR')).toBeDefined();
        expect(reopened.Document.Nodes.find((n) => n.Label === 'Rate <10% or >20%')).toBeDefined();
        expect(reopened.Document.Edges[0]?.Label).toBe('Score < 85');

        // Unresolvable 'auto' port records loss and fails Strict:true
        const autoPortDoc: DiagramDocument = {
            ...doc,
            Edges: [{ ID: 'e-auto', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', SourcePortID: 'n1-auto', TargetNodeID: 'n2' }],
        };
        const autoExport = ExportDrawioDiagram(autoPortDoc, { Format: 'drawio' });
        expect(autoExport.Losses.some((l) => l.Code === 'DRAWIO_PORT_ATTACHMENT_LOST')).toBe(true);
        expect(() => ExportDrawioDiagram(autoPortDoc, { Format: 'drawio', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-16: distinct source IDs ('node.1' and 'node_1') that sanitize identically do not throw duplicate ID
        const collidingIds = `<mxGraphModel><root>
            <mxCell id="0"/><mxCell id="1" parent="0"/>
            <mxCell id="node.1" value="First" vertex="1" parent="1"><mxGeometry x="10" y="10" width="100" height="50" as="geometry"/></mxCell>
            <mxCell id="node_1" value="Second" vertex="1" parent="1"><mxGeometry x="200" y="10" width="100" height="50" as="geometry"/></mxCell>
            <mxCell id="edge.1" value="Link" edge="1" parent="1" source="node.1" target="node_1"><mxGeometry relative="1" as="geometry"/></mxCell>
        </root></mxGraphModel>`;
        const colRes = ImportDrawioDiagram(collidingIds);
        expect(colRes.Document.Nodes).toHaveLength(2);
        expect(new Set(colRes.Document.Nodes.map((n) => n.ID)).size).toBe(2);
        expect(colRes.Document.Edges).toHaveLength(1);
    });

    it('Cycle 3 F-1: handles adversarial unclosed tags, comments, and ampersands in html=1 cells in linear time with abort support', () => {
        const makeDrawio = (rawHtml: string): string => {
            const escaped = rawHtml.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            return `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="n1" value="${escaped}" style="rounded=1;html=1;" vertex="1" parent="1"><mxGeometry x="10" y="10" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel>`;
        };

        for (const payload of [
            '<a '.repeat(20_000),
            '<!--'.repeat(15_000),
            '&'.repeat(60_000),
            '&abcdefghijklm'.repeat(4_500),
            `${'<a '.repeat(15_000)}">`,
        ]) {
            const xml = makeDrawio(payload);
            const t0 = performance.now();
            const res = ImportDrawioDiagram(xml);
            const elapsedMs = performance.now() - t0;
            expect(elapsedMs).toBeLessThan(500);
            expect(res.Document.Nodes).toHaveLength(1);
        }

        // Honors abort signal during HTML stripping
        const abortXml = makeDrawio('<a '.repeat(20_000));
        expect(() => ImportDrawioDiagram(abortXml, { Signal: { aborted: true } })).toThrow(/ABORTED/);
    });

    it('Cycle 3 F-8 & F-9: preserves multi-line and tab labels across plain/compressed round trips and reports page-reference & metadata losses under Strict', () => {
        const archive = createDeflatePort();
        const multilineDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-multiline',
            Title: 'ICF Multiline Labels',
            Pages: [{ ID: 'p1', Name: 'Line A\nLine B', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Layer\tOne', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Group 1\nSubhead',
                    Position: { X: 20, Y: 20 }, Size: { Width: 420, Height: 180 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Line one\nLine two',
                    Position: { X: 40, Y: 60 }, Size: { Width: 160, Height: 64 }, Ports: [],
                },
                {
                    ID: 'n2', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Col A\tCol B\nRow 2',
                    Position: { X: 240, Y: 60 }, Size: { Width: 160, Height: 64 }, Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2',
                    Label: 'Step 1\nStep 2',
                },
            ],
            Annotations: [
                {
                    ID: 'a1', PageID: 'p1', LayerID: 'l1', Kind: 'sticky', Text: 'Note 1\nNote 2',
                    Position: { X: 40, Y: 220 }, Size: { Width: 140, Height: 60 },
                },
            ],
        };

        // Plain round trip
        const plain = ExportDrawioDiagram(multilineDoc, { Format: 'drawio', Strict: true });
        expect(DecodeDiagramUtf8(plain.Bytes)).toContain('Line one&#10;Line two');
        const fromPlain = ImportDrawioDiagram(plain.Bytes);
        expect(fromPlain.Document.Pages?.[0]?.Name).toBe('Line A\nLine B');
        expect(fromPlain.Document.Layers?.[0]?.Name).toBe('Layer\tOne');
        expect(fromPlain.Document.Groups[0]?.Label).toBe('Group 1\nSubhead');
        expect(fromPlain.Document.Nodes.find((n) => n.Label === 'Line one\nLine two')).toBeDefined();
        expect(fromPlain.Document.Nodes.find((n) => n.Label === 'Col A\tCol B\nRow 2')).toBeDefined();
        expect(fromPlain.Document.Edges[0]?.Label).toBe('Step 1\nStep 2');
        expect(fromPlain.Document.Nodes.some((n) => n.Label === 'Note 1\nNote 2')).toBe(true);

        // Compressed round trip
        const compressed = ExportDrawioDiagram(multilineDoc, { Format: 'drawio', CompressDrawio: true, Archive: archive, Strict: true });
        const fromCompressed = ImportDrawioDiagram(compressed.Bytes, { Archive: archive });
        expect(fromCompressed.Document.Nodes.find((n) => n.Label === 'Line one\nLine two')).toBeDefined();
        expect(fromCompressed.Document.Nodes.find((n) => n.Label === 'Col A\tCol B\nRow 2')).toBeDefined();
        expect(fromCompressed.Document.Edges[0]?.Label).toBe('Step 1\nStep 2');

        // F-8: page-reference target and unemitted node metadata report losses and fail closed under Strict
        const lossyDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-lossy-drawio',
            Title: 'Lossy Check',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                {
                    ID: 'n-ref', PageID: 'p1', LayerID: 'l1', Kind: 'page-reference', TargetPageID: 'p2',
                    Label: 'Jump to Approval', Subtitle: 'Secondary flow', Description: 'Detailed step',
                    Status: 'warning', Icon: 'fa-arrow-right', Badges: [{ Label: 'Tier', Value: 'Gold' }],
                    Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 64 }, Ports: [],
                },
            ],
            Edges: [],
        };
        const lossyOut = ExportDrawioDiagram(lossyDoc, { Format: 'drawio' });
        expect(lossyOut.Losses.some((l) => l.Code === 'DRAWIO_PAGE_REFERENCE_TARGET_LOST')).toBe(true);
        expect(lossyOut.Losses.some((l) => l.Code === 'DRAWIO_NODE_METADATA_LOST' && l.Message.includes('Subtitle'))).toBe(true);
        expect(() => ExportDrawioDiagram(lossyDoc, { Format: 'drawio', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 4 F-6: table-driven verification of every DiagramMarkerKind and DiagramCardinality in draw.io (including open-diamond and open-triangle fill=0)', () => {
        const allMarkers: readonly DiagramMarkerKind[] = [
            'none', 'arrow', 'open-arrow', 'diamond', 'circle', 'open-diamond',
            'triangle', 'open-triangle', 'crow-foot', 'one', 'zero-or-one', 'one-or-many', 'zero-or-many',
        ];
        const allCardinalities: readonly DiagramCardinality[] = ['one', 'zero-or-one', 'one-or-many', 'zero-or-many'];

        const makeEdgeDoc = (edgeOverride: Partial<DiagramDocument['Edges'][number]>): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-drawio-edge-sem',
            Title: 'ICF mxGraph Edge Semantics',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'A', Position: { X: 40, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'B', Position: { X: 260, Y: 40 }, Size: { Width: 120, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', ...edgeOverride }],
        });

        for (const kind of allMarkers) {
            const exported = ExportDrawioDiagram(makeEdgeDoc({ StartMarker: kind, EndMarker: kind }), { Format: 'drawio', Strict: true });
            const xml = DecodeDiagramUtf8(exported.Bytes);
            if (kind === 'open-diamond') {
                expect(xml).toContain('startArrow=diamond;startFill=0');
                expect(xml).toContain('endArrow=diamond;endFill=0');
            }
            if (kind === 'open-triangle') {
                expect(xml).toContain('startArrow=block;startFill=0');
                expect(xml).toContain('endArrow=block;endFill=0');
            }
            const reopened = ImportDrawioDiagram(exported.Bytes);
            expect(reopened.Document.Edges[0]?.StartMarker).toBe(kind);
            expect(reopened.Document.Edges[0]?.EndMarker).toBe(kind);
        }

        for (const card of allCardinalities) {
            const exported = ExportDrawioDiagram(makeEdgeDoc({ SourceCardinality: card, TargetCardinality: card }), { Format: 'drawio', Strict: true });
            const reopened = ImportDrawioDiagram(exported.Bytes);
            expect(reopened.Document.Edges[0]?.SourceCardinality).toBe(card);
            expect(reopened.Document.Edges[0]?.TargetCardinality).toBe(card);
        }

        // Conflicting marker + cardinality on the same endpoint reports DRAWIO_EDGE_MARKER_LOST and fails Strict:true
        const conflictDoc = makeEdgeDoc({ StartMarker: 'open-diamond', SourceCardinality: 'one', EndMarker: 'open-triangle', TargetCardinality: 'zero-or-many' });
        const conflictOut = ExportDrawioDiagram(conflictDoc, { Format: 'drawio' });
        expect(conflictOut.Losses.filter((l) => l.Code === 'DRAWIO_EDGE_MARKER_LOST' && l.ElementID === 'e1')).toHaveLength(2);
        expect(() => ExportDrawioDiagram(conflictDoc, { Format: 'drawio', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('F-1: preserves source stacking order (ZIndex) for opposite-sorted IDs and >10 shapes on import and round trip', () => {
        const archive = createDeflatePort();
        const oppositeOrderXml = `<mxGraphModel><root>
            <mxCell id="0"/><mxCell id="1" parent="0"/>
            <mxCell id="z" value="BACKDROP" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="200" height="120" as="geometry"/></mxCell>
            <mxCell id="a" value="FRONT" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="60" y="50" width="120" height="60" as="geometry"/></mxCell>
        </root></mxGraphModel>`;
        const imported = ImportDrawioDiagram(oppositeOrderXml);
        expect(imported.Document.Nodes.map((n) => n.Label)).toEqual(['BACKDROP', 'FRONT']);
        expect(imported.Document.Nodes[0]!.ZIndex!).toBeLessThan(imported.Document.Nodes[1]!.ZIndex!);

        // 12 nodes with ZIndex 0..11 exported plain & compressed retain L0..L11 order on re-import
        const twelveDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-drawio-zorder-12',
            Title: 'ICF Stacking Order 12',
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
                Position: { X: 20 + i * 20, Y: 20 + i * 10 },
                Size: { Width: 120, Height: 60 },
                Ports: [],
            })),
            Edges: [],
        };
        const plainOut = ExportDrawioDiagram(twelveDoc, { Format: 'drawio', Strict: true });
        const fromPlain = ImportDrawioDiagram(plainOut.Bytes);
        expect(fromPlain.Document.Nodes.map((n) => n.Label)).toEqual(Array.from({ length: 12 }, (_, i) => `L${i}`));

        const compOut = ExportDrawioDiagram(twelveDoc, { Format: 'drawio', CompressDrawio: true, Archive: archive, Strict: true });
        const fromComp = ImportDrawioDiagram(compOut.Bytes, { Archive: archive });
        expect(fromComp.Document.Nodes.map((n) => n.Label)).toEqual(Array.from({ length: 12 }, (_, i) => `L${i}`));
    });

    it('F-8: reports diagnostics for unsupported shapes, dropped images, rotation, and dropped visual styles', () => {
        const styledXml = `<mxGraphModel><root>
            <mxCell id="0"/><mxCell id="1" parent="0"/>
            <mxCell id="c1" value="AWS Lambda" style="shape=mxgraph.aws4.lambda;rotation=45;gradientColor=#ff0000;opacity=20;shadow=1;flipH=1;" vertex="1" parent="1">
                <mxGeometry x="20" y="20" width="120" height="80" as="geometry"/>
            </mxCell>
            <mxCell id="c2" value="Brand Emblem" style="shape=image;image=data:image/png;base64,iVBORw0KGgo=;" vertex="1" parent="1">
                <mxGeometry x="200" y="20" width="120" height="80" as="geometry"/>
            </mxCell>
            <mxCell id="c3" value="Standard Box" style="rounded=1;whiteSpace=wrap;fillColor=#ffffff;strokeColor=#0076b6;" vertex="1" parent="1">
                <mxGeometry x="380" y="20" width="120" height="80" as="geometry"/>
            </mxCell>
        </root></mxGraphModel>`;

        const res = ImportDrawioDiagram(styledXml);
        const lambdaNode = res.Document.Nodes.find((n) => n.Label === 'AWS Lambda')!;
        const imgNode = res.Document.Nodes.find((n) => n.Label === 'Brand Emblem')!;
        const stdNode = res.Document.Nodes.find((n) => n.Label === 'Standard Box')!;

        expect(res.Losses.some((l) => l.Code === 'DRAWIO_UNSUPPORTED_SHAPE' && l.ElementID === lambdaNode.ID && l.Message.includes('mxgraph.aws4.lambda'))).toBe(true);
        expect(res.Warnings.some((w) => w.Code === 'DRAWIO_SHAPE_ROTATION_APPROXIMATED' && w.ElementID === lambdaNode.ID && w.Message.includes('45'))).toBe(true);
        expect(res.Warnings.some((w) => w.Code === 'DRAWIO_SHAPE_TRANSFORM_APPROXIMATED' && w.ElementID === lambdaNode.ID)).toBe(true);
        expect(res.Warnings.some((w) => w.Code === 'DRAWIO_VISUAL_STYLE_DROPPED' && w.ElementID === lambdaNode.ID && w.Message.includes('gradientColor') && w.Message.includes('opacity'))).toBe(true);

        expect(res.Losses.some((l) => l.Code === 'DRAWIO_IMAGE_DROPPED' && l.ElementID === imgNode.ID)).toBe(true);
        expect(res.Losses.some((l) => l.Code === 'DRAWIO_UNSUPPORTED_SHAPE' && l.ElementID === imgNode.ID)).toBe(true);

        // Standard box produces no spurious diagnostics
        expect(res.Warnings.some((w) => w.ElementID === stdNode.ID)).toBe(false);
        expect(res.Losses.some((l) => l.ElementID === stdNode.ID)).toBe(false);
    });

    it('F-10: handles lone UTF-16 surrogates in labels cleanly for both compressed and uncompressed draw.io export/import', () => {
        const archive = createDeflatePort();
        const surrogateDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-surrogate-drawio',
            Title: 'ICF Surrogate Check',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'ICF \uD800 Cheese 🧀 \uDC00',
                    Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 60 }, Ports: [],
                },
            ],
            Edges: [],
        };

        // Uncompressed export produces valid UTF-8 and re-imports without INVALID_UTF8
        const plain = ExportDrawioDiagram(surrogateDoc, { Format: 'drawio' });
        const fromPlain = ImportDrawioDiagram(plain.Bytes);
        expect(fromPlain.Document.Nodes[0]?.Label).toBe('ICF \uFFFD Cheese 🧀 \uFFFD');

        // Compressed export does not throw URIError and re-imports cleanly
        const comp = ExportDrawioDiagram(surrogateDoc, { Format: 'drawio', CompressDrawio: true, Archive: archive });
        const fromComp = ImportDrawioDiagram(comp.Bytes, { Archive: archive });
        expect(fromComp.Document.Nodes[0]?.Label).toBe('ICF \uFFFD Cheese 🧀 \uFFFD');
    });
});
