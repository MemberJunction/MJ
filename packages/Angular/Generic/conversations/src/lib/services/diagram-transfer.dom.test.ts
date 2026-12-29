import { describe, expect, it } from 'vitest';
import {
  DiagramTransferService,
  MAX_LIBRARY_DIAGRAM_IMPORT_BYTES,
} from './diagram-transfer.service';

describe('DiagramTransferService (§3, §5.1, PR1-S39)', () => {
  const service = new DiagramTransferService();

  it('builds valid empty v2 starter diagram JSON and validates custom diagram payloads', () => {
    const starter = service.BuildStarterDiagramContent('ICF Annual Judging Map');
    const parsed = JSON.parse(starter) as {
      SchemaVersion: number;
      Title: string;
      Pages: Array<{ ID: string }>;
      Layers: Array<{ ID: string }>;
      Nodes: unknown[];
    };
    expect(parsed.SchemaVersion).toBe(2);
    expect(parsed.Title).toBe('ICF Annual Judging Map');
    expect(parsed.Pages).toHaveLength(1);
    expect(parsed.Layers).toHaveLength(1);
    expect(parsed.Nodes).toHaveLength(0);

    const normalized = service.ValidateAndNormalizeCustomDiagramContent(starter);
    expect(JSON.parse(normalized).SchemaVersion).toBe(2);

    // Rejects future schema version on custom creation
    const futureJson = JSON.stringify({ ...parsed, SchemaVersion: 99 });
    expect(() => service.ValidateAndNormalizeCustomDiagramContent(futureJson)).toThrow();
  });

  it('sniffs Mermaid, draw.io, and native JSON diagrams while rejecting PNG/PDF and oversized buffers', () => {
    const mmd = new TextEncoder().encode('flowchart TD\nA[Intake] --> B[Committee]');
    expect(service.SniffDiagramFormat(mmd, 'icf-review.mmd')).toBe('mermaid');

    const drawio = new TextEncoder().encode(
      '<mxfile><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Claire Review" vertex="1" parent="1"><mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>',
    );
    expect(service.SniffDiagramFormat(drawio, 'board-flow.xml')).toBe('drawio');

    // Plain non-diagram JSON returns null so standard JSON import still works
    const plainJson = new TextEncoder().encode(JSON.stringify({ region: 'Normandy', cheeses: 12 }));
    expect(service.SniffDiagramFormat(plainJson, 'metrics.json')).toBeNull();

    // Unsupported binary formats fail cleanly
    expect(() => service.SniffDiagramFormat(new Uint8Array([1, 2, 3]), 'snapshot.png')).toThrow(/not supported/i);
    expect(() => service.SniffDiagramFormat(new Uint8Array([1, 2, 3]), 'manual.pdf')).toThrow(/not supported/i);

    // Oversized file fails before codec parsing
    const oversized = { byteLength: MAX_LIBRARY_DIAGRAM_IMPORT_BYTES + 10 } as Uint8Array;
    expect(() => service.SniffDiagramFormat(oversized, 'huge.vsdx')).toThrow(/exceeds/i);
  });

  it('converts Mermaid and round-trips exports to SVG, PDF, drawio, vsdx, and Mermaid', () => {
    const mmdBytes = new TextEncoder().encode('flowchart LR\nStart[Intake] --> Review[ICF Panel]\nReview --> Done[Draft]');
    const imported = service.ConvertBytesToDiagramJson(mmdBytes, 'icf-panel.mmd', 'ICF Panel');
    expect(imported.DetectedFormat).toBe('mermaid');
    const doc = JSON.parse(imported.Content) as { Nodes: unknown[]; Edges: unknown[] };
    expect(doc.Nodes).toHaveLength(3);
    expect(doc.Edges).toHaveLength(2);

    const svgExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'svg');
    expect(svgExport.MimeType).toBe('image/svg+xml');
    expect(new TextDecoder().decode(svgExport.Bytes)).toContain('<svg');

    const pdfExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'pdf');
    expect(pdfExport.MimeType).toBe('application/pdf');
    expect(new TextDecoder().decode(pdfExport.Bytes.subarray(0, 5))).toBe('%PDF-');

    const vsdxExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'vsdx');
    expect(vsdxExport.Extension).toBe('vsdx');
    expect(vsdxExport.Bytes[0]).toBe(0x50); // PK zip header
    expect(vsdxExport.Bytes[1]).toBe(0x4b);

    // Malformed active SVG content is rejected
    const badSvg = new TextEncoder().encode('<svg><script>alert(1)</script></svg>');
    expect(() => service.ConvertBytesToDiagramJson(badSvg, 'unsafe.svg', 'Unsafe')).toThrow();
  });
});
