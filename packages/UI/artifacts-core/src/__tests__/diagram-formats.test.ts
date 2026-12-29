import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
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
});
