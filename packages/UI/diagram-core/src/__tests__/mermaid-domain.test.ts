import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '../types.js';
import {
    DecodeDiagramUtf8,
    ExportMermaidClassDiagram,
    ExportMermaidErDiagram,
    ExportMermaidSequenceDiagram,
    ImportMermaidClassDiagram,
    ImportMermaidErDiagram,
    ImportMermaidSequenceDiagram,
} from '../formats/index.js';

async function loadRealMermaidParser(): Promise<{ parse: (text: string) => Promise<unknown> }> {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const g = globalThis as unknown as Record<string, unknown>;
    if (!g.window) g.window = dom.window;
    if (!g.document) g.document = dom.window.document;
    const candidates = [
        path.resolve(process.cwd(), '../../..', 'node_modules/.pnpm/mermaid@11.12.2/node_modules/mermaid/dist/mermaid.core.mjs'),
        path.resolve(process.cwd(), 'node_modules/.pnpm/mermaid@11.12.2/node_modules/mermaid/dist/mermaid.core.mjs'),
    ];
    const entry = candidates.find((p) => existsSync(p));
    if (!entry) throw new Error(`Unable to locate installed mermaid parser in workspace: ${candidates.join(', ')}`);
    const mod = (await import(pathToFileURL(entry).href)) as { default: { initialize: (cfg: Record<string, unknown>) => void; parse: (text: string) => Promise<unknown> } };
    mod.default.initialize({ startOnLoad: false, securityLevel: 'strict' });
    return mod.default;
}

describe('PR1-S15: Mermaid sequence, class, and ER dialects', () => {
    it('round-trips sequenceDiagram with lifelines, actors, calls, returns, notes, and nested fragments', () => {
        const source = `sequenceDiagram
    actor Claire as Claire Dubois
    participant Jury as ICF Jury Panel
    participant Ledger as Award Drafts
    Claire->>Jury: Submit Anonymized Flight
    Note right of Jury: Producer identities hidden
    alt Scores Complete
        Jury->>Ledger: Draft Medal Recommendation
        Ledger-->>Claire: Review Notice
    else Missing Scores
        Jury-->>Claire: Await Additional Tasting
    end`;

        const imported = ImportMermaidSequenceDiagram(source, { FileName: 'icf-seq.mmd' });
        expect(imported.Document.SemanticModel?.Kind).toBe('sequence');
        if (imported.Document.SemanticModel?.Kind === 'sequence') {
            expect(imported.Document.SemanticModel.Participants).toEqual(['Claire', 'Jury', 'Ledger']);
            expect(imported.Document.SemanticModel.Events.some((e) => e.Kind === 'alt')).toBe(true);
            expect(imported.Document.SemanticModel.Events.some((e) => e.Kind === 'else')).toBe(true);
            expect(imported.Document.SemanticModel.Events.some((e) => e.Kind === 'note')).toBe(true);
        }
        expect(imported.Document.Nodes.find((n) => n.ID === 'Claire')?.Kind).toBe('actor');
        expect(imported.Document.Nodes.find((n) => n.ID === 'Jury')?.Kind).toBe('lifeline');
        expect(imported.Document.Annotations).toHaveLength(1);

        const exported = ExportMermaidSequenceDiagram(imported.Document, { Format: 'mermaid' });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('actor Claire as Claire Dubois');
        expect(emitted).toContain('alt Scores Complete');
        expect(emitted).toContain('else Missing Scores');
        expect(emitted).toContain('Note right of Jury: Producer identities hidden');

        const reimported = ImportMermaidSequenceDiagram(emitted);
        expect(reimported.Document.Nodes).toHaveLength(3);
        expect(reimported.Document.Edges).toHaveLength(4);
        expect(reimported.Document.Annotations).toHaveLength(1);
    });

    it('round-trips classDiagram with visibility, fields, methods, inheritance, composition, and association', () => {
        const source = `classDiagram
    class CheeseEntry {
        +string FlightCode
        -number BlindScore
        +Score(points) boolean
    }
    class RawMilkEntry {
        #number AgingDays
    }
    class TastingNote {
        +string Summary
    }
    RawMilkEntry --|> CheeseEntry : extends
    CheeseEntry *-- TastingNote : contains`;

        const imported = ImportMermaidClassDiagram(source, { FileName: 'icf-class.mmd' });
        expect(imported.Document.SemanticModel?.Kind).toBe('class');
        if (imported.Document.SemanticModel?.Kind === 'class') {
            const members = imported.Document.SemanticModel.Classes['CheeseEntry']!;
            expect(members).toHaveLength(3);
            expect(members[0]).toEqual({ Name: 'FlightCode', Type: 'string', Method: false, Visibility: '+' });
            expect(members[1]).toEqual({ Name: 'BlindScore', Type: 'number', Method: false, Visibility: '-' });
            expect(members[2]?.Method).toBe(true);
            expect(members[2]?.Visibility).toBe('+');
            expect(Object.values(imported.Document.SemanticModel.Relationships).sort()).toEqual(['composition', 'inheritance']);
        }

        const exported = ExportMermaidClassDiagram(imported.Document, { Format: 'mermaid' });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('class CheeseEntry');
        expect(emitted).toContain('--|>');
        expect(emitted).toContain('*--');

        const reimported = ImportMermaidClassDiagram(emitted);
        expect(reimported.Document.Nodes).toHaveLength(3);
        expect(reimported.Document.Edges).toHaveLength(2);
    });

    it('round-trips erDiagram with PK/FK attributes, identifying/non-identifying lines, and cardinalities', () => {
        const source = `erDiagram
    MEMBER {
        uuid id PK
        string full_name
    }
    CERTIFICATION {
        uuid id PK
        uuid member_id FK
        string status
    }
    RENEWAL_SIGNAL {
        uuid id PK
        uuid member_id FK
    }
    MEMBER ||--o{ CERTIFICATION : "holds"
    MEMBER |o..|{ RENEWAL_SIGNAL : "triggers"`;

        const imported = ImportMermaidErDiagram(source, { FileName: 'icf-er.mmd' });
        expect(imported.Document.SemanticModel?.Kind).toBe('er');
        if (imported.Document.SemanticModel?.Kind === 'er') {
            const certFields = imported.Document.SemanticModel.Entities['CERTIFICATION']!;
            expect(certFields).toHaveLength(3);
            expect(certFields[0]).toEqual({ Name: 'id', Type: 'uuid', PK: true });
            expect(certFields[1]).toEqual({ Name: 'member_id', Type: 'uuid', FK: true });
        }
        expect(imported.Document.Edges).toHaveLength(2);
        const holds = imported.Document.Edges.find((e) => e.Label === 'holds');
        const triggers = imported.Document.Edges.find((e) => e.Label === 'triggers');
        expect(holds?.SourceCardinality).toBe('one');
        expect(holds?.TargetCardinality).toBe('zero-or-many');
        expect(holds?.LineStyle).toBe('solid');
        expect(triggers?.SourceCardinality).toBe('zero-or-one');
        expect(triggers?.TargetCardinality).toBe('one-or-many');
        expect(triggers?.LineStyle).toBe('dashed');

        const exported = ExportMermaidErDiagram(imported.Document, { Format: 'mermaid' });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('MEMBER ||--o{ CERTIFICATION : "holds"');
        expect(emitted).toContain('MEMBER |o..|{ RENEWAL_SIGNAL : "triggers"');

        const reimported = ImportMermaidErDiagram(emitted);
        expect(reimported.Document.Nodes).toHaveLength(3);
        expect(reimported.Document.Edges).toHaveLength(2);
        expect(reimported.Document.Edges.find((e) => e.Label === 'triggers')?.TargetCardinality).toBe('one-or-many');
    });

    it('F-10 & F-11: validates sequence, class, and ER exports with special chars via real Mermaid parser, emits attribute-less ER entities, and enforces Strict/Losses', async () => {
        const mermaid = await loadRealMermaidParser();

        // 1. Sequence diagram with '&', ';', '#', '<', '>' in participant and message labels
        const seqImported = ImportMermaidSequenceDiagram(`sequenceDiagram
    participant A as Claire & ICF
    participant B as Jury Panel
    A->>B: Dues & renewal; #1 <500>`);
        const seqOut = ExportMermaidSequenceDiagram(seqImported.Document, { Format: 'mermaid', Strict: true });
        const seqText = DecodeDiagramUtf8(seqOut.Bytes);
        expect(seqText).not.toContain('&amp;');
        await expect(mermaid.parse(seqText)).resolves.toBeTruthy();
        const seqRoundTrip = ImportMermaidSequenceDiagram(seqText);
        expect(seqRoundTrip.Document.Nodes.find((n) => n.ID === 'A')?.Label).toBe('Claire & ICF');
        expect(seqRoundTrip.Document.Edges[0]?.Label).toBe('Dues & renewal; #1 <500>');

        // 2. Class diagram with '&', ';', '#' in relation label + strict loss on group/annotation/card
        const classImported = ImportMermaidClassDiagram(`classDiagram
    class Member {
        +string FullName
    }
    class Certificate {
        +string Tier
    }
    Member --> Certificate : holds & uses; #2`);
        const classOut = ExportMermaidClassDiagram(classImported.Document, { Format: 'mermaid', Strict: true });
        const classText = DecodeDiagramUtf8(classOut.Bytes);
        expect(classText).not.toContain('&amp;');
        await expect(mermaid.parse(classText)).resolves.toBeTruthy();
        const classRoundTrip = ImportMermaidClassDiagram(classText);
        expect(classRoundTrip.Document.Edges[0]?.Label).toBe('holds & uses; #2');

        // 3. ER diagram with attribute-less standalone entity AND '&' in relation label
        const erDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-er-standalone',
            Title: 'ICF ER Schema',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'MEMBER', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'MEMBER', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'ORPHAN_AUDIT', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'ORPHAN_AUDIT', Position: { X: 300, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [],
            SemanticModel: {
                Kind: 'er',
                Entities: {
                    MEMBER: [{ Name: 'id', Type: 'uuid', PK: true }],
                    ORPHAN_AUDIT: [],
                },
            },
        };
        const erOut = ExportMermaidErDiagram(erDoc, { Format: 'mermaid', Strict: true });
        const erText = DecodeDiagramUtf8(erOut.Bytes);
        expect(erText).toContain('ORPHAN_AUDIT');
        await expect(mermaid.parse(erText)).resolves.toBeTruthy();
        const erReimport = ImportMermaidErDiagram(erText);
        expect(erReimport.Document.Nodes.map((n) => n.ID).sort()).toEqual(['MEMBER', 'ORPHAN_AUDIT']);

        // ER with omitted page, group, card, annotation fails Strict:true
        const lossyErDoc: DiagramDocument = {
            ...erDoc,
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Schema Group', Position: { X: 0, Y: 0 }, Size: { Width: 300, Height: 120 } }],
            Annotations: [{ ID: 'a1', PageID: 'p1', LayerID: 'l1', Kind: 'sticky', Text: 'Note', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 40 } }],
            Nodes: [
                { ...erDoc.Nodes[0]!, Card: { Kind: 'EntityView', ViewID: 'v1', EntityName: 'ICF', Display: 'kpi' } },
                erDoc.Nodes[1]!,
            ],
        };
        const lossyEr = ExportMermaidErDiagram(lossyErDoc, { Format: 'mermaid' });
        expect(lossyEr.Losses.some((l) => l.Code === 'MERMAID_PAGE_OMITTED')).toBe(true);
        expect(lossyEr.Losses.some((l) => l.Code === 'MERMAID_GROUP_OMITTED')).toBe(true);
        expect(lossyEr.Losses.some((l) => l.Code === 'MERMAID_ANNOTATION_OMITTED')).toBe(true);
        expect(lossyEr.Losses.some((l) => l.Code === 'MERMAID_CARD_OMITTED')).toBe(true);
        expect(() => ExportMermaidErDiagram(lossyErDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });
});
