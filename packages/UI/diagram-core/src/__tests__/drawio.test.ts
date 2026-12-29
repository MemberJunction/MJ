import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '../types.js';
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
});
