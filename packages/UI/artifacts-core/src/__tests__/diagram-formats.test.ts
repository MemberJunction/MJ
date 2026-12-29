import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    DiagramFormatError,
    EncodeDiagramUtf8,
    ExportDiagram,
    ImportDiagram,
    type DiagramArchivePort,
} from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter, ArtifactsDiagramArchiveAdapter } from '../index.js';

describe('PR1-S16: Cross-package formats integration with ArtifactsDiagramArchiveAdapter', () => {
    it('satisfies DiagramArchivePort structurally and round-trips .vsdx, compressed .drawio, and .lucid ZIP', () => {
        const archive: DiagramArchivePort = CreateDiagramArchiveAdapter();

        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-artisan-briefing',
            Title: 'ICF Artisan Heritage Briefing — Claire Dubois',
            Pages: [{ ID: 'p1', Name: 'Committee Flow', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'g1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    Kind: 'group',
                    Label: 'ICF Review',
                    Position: { X: 30, Y: 30 },
                    Size: { Width: 480, Height: 200 },
                },
            ],
            Nodes: [
                {
                    ID: 'n1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'start-end',
                    Label: 'Intake Flight',
                    Position: { X: 60, Y: 80 },
                    Size: { Width: 150, Height: 64 },
                    Ports: [{ ID: 'n1-r', Direction: 'output', Side: 'right', OffsetRatio: 0.5 }],
                },
                {
                    ID: 'n2',
                    PageID: 'p1',
                    LayerID: 'l1',
                    GroupID: 'g1',
                    Kind: 'decision',
                    Label: 'Approved?',
                    Position: { X: 310, Y: 72 },
                    Size: { Width: 140, Height: 80 },
                    Ports: [{ ID: 'n2-l', Direction: 'input', Side: 'left', OffsetRatio: 0.5 }],
                },
            ],
            Edges: [
                {
                    ID: 'e1',
                    PageID: 'p1',
                    LayerID: 'l1',
                    SourceNodeID: 'n1',
                    SourcePortID: 'n1-r',
                    TargetNodeID: 'n2',
                    TargetPortID: 'n2-l',
                    Label: 'Route',
                    EndMarker: 'arrow',
                },
            ],
        };

        // 1. .vsdx round trip via real artifacts-core archive adapter
        const vsdxOut = ExportDiagram(doc, { Format: 'vsdx', Archive: archive });
        const vsdxIn = ImportDiagram(vsdxOut.Bytes, { Archive: archive });
        expect(vsdxIn.Format).toBe('vsdx');
        expect(vsdxIn.Document.Nodes).toHaveLength(2);
        expect(vsdxIn.Document.Edges).toHaveLength(1);
        expect(vsdxIn.Document.Edges[0]?.SourcePortID).toBeDefined();

        // 2. Compressed .drawio round trip via real artifacts-core DEFLATE adapter
        const drawioOut = ExportDiagram(doc, { Format: 'drawio', CompressDrawio: true, Archive: archive });
        const drawioIn = ImportDiagram(drawioOut.Bytes, { Archive: archive });
        expect(drawioIn.Format).toBe('drawio');
        expect(drawioIn.Document.Nodes).toHaveLength(2);
        expect(drawioIn.Document.Edges).toHaveLength(1);

        // 3. .lucid ZIP round trip via real artifacts-core ZIP adapter
        const lucidOut = ExportDiagram(doc, { Format: 'lucid', Archive: archive });
        const lucidIn = ImportDiagram(lucidOut.Bytes, { Archive: archive });
        expect(lucidIn.Format).toBe('lucid');
        expect(lucidIn.Document.Nodes).toHaveLength(2);
        expect(lucidIn.Document.Edges).toHaveLength(1);
    });

    it('Cycle 7 F-4: exports CreateDiagramArchiveAdapter and ArtifactsDiagramArchiveAdapter from the public package entry point', () => {
        expect(typeof CreateDiagramArchiveAdapter).toBe('function');
        expect(typeof ArtifactsDiagramArchiveAdapter).toBe('function');
        const adapter = CreateDiagramArchiveAdapter();
        expect(adapter).toBeInstanceOf(ArtifactsDiagramArchiveAdapter);
    });

    it('Cycle 9 F-1: bounds shared-master parsing and rejects shared-page aliasing with real ArtifactsDiagramArchiveAdapter under default limits', () => {
        const archive = CreateDiagramArchiveAdapter();
        const NS = 'http://schemas.microsoft.com/office/visio/2012/main';
        const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
        const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

        const baseEntries = [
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

        // 80 <Master> entries sharing one r:id with 10,000 cells parses once in < 1.5s
        const mastersXml = `<Masters xmlns="${NS}" xmlns:r="${R}">${Array.from({ length: 80 }, (_, i) => `<Master ID="${i + 1}" Name="Process" NameU="Process"><Rel r:id="rId1"/></Master>`).join('')}</Masters>`;
        const heavyMasterCells = Array.from({ length: 10_000 }, (_, i) => `<Cell N="Cell_${i}" V="1"/>`).join('');
        const sharedMasterZip = archive.WriteZip([
            ...baseEntries,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(mastersXml) },
            { Name: 'visio/masters/_rels/masters.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/master" Target="master1.xml"/></Relationships>`) },
            { Name: 'visio/masters/master1.xml', Data: EncodeDiagramUtf8(`<MasterContents xmlns="${NS}"><Shapes><Shape ID="1" NameU="Process" Type="Shape">${heavyMasterCells}</Shape></Shapes></MasterContents>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}"><Page ID="0" Name="P1"><Rel r:id="rId1"/></Page></Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes><Shape ID="1" Master="1" Type="Shape"><Cell N="PinX" V="2"/><Cell N="PinY" V="4"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Text>ICF Step</Text></Shape></Shapes></PageContents>`) },
        ]);
        const t0 = performance.now();
        const res = ImportDiagram(sharedMasterZip, { Archive: archive });
        expect(performance.now() - t0).toBeLessThan(2000);
        expect(res.Document.Nodes).toHaveLength(1);

        // 20 <Page> entries sharing one r:id fail immediately with VSDX_DUPLICATE_PAGE_PART
        const sharedPageZip = archive.WriteZip([
            ...baseEntries,
            { Name: 'visio/masters/masters.xml', Data: EncodeDiagramUtf8(`<Masters xmlns="${NS}" xmlns:r="${R}"/>`) },
            { Name: 'visio/pages/pages.xml', Data: EncodeDiagramUtf8(`<Pages xmlns="${NS}" xmlns:r="${R}">${Array.from({ length: 20 }, (_, i) => `<Page ID="${i}" Name="P${i}"><Rel r:id="rId1"/></Page>`).join('')}</Pages>`) },
            { Name: 'visio/pages/_rels/pages.xml.rels', Data: EncodeDiagramUtf8(`<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/></Relationships>`) },
            { Name: 'visio/pages/page1.xml', Data: EncodeDiagramUtf8(`<PageContents xmlns="${NS}"><Shapes/></PageContents>`) },
        ]);
        let pageErr: unknown;
        try { ImportDiagram(sharedPageZip, { Archive: archive }); } catch (e) { pageErr = e; }
        expect(pageErr).toBeInstanceOf(DiagramFormatError);
        expect((pageErr as DiagramFormatError).Code).toBe('VSDX_DUPLICATE_PAGE_PART');
    });
});
