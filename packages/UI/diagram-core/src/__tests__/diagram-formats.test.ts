import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '../types.js';
import {
    DecodeDiagramUtf8,
    DetectDiagramFormat,
    ExportDiagram,
    GetDiagramEnvironmentCapabilityMatrix,
    ImportDiagram,
    ImportSvgDiagram,
    ListDiagramFormatCapabilities,
} from '../formats/index.js';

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
});
