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

    it('Cycle 3 F-3: round-trips sequence par/and (including nested alt/else) with real Mermaid parser and rejects misplaced dividers', async () => {
        const mermaid = await loadRealMermaidParser();
        const parSrc = `sequenceDiagram
    participant Claire
    participant Jury
    participant Audit
    par Scoring Track
        Claire->>Jury: Submit Blind Flight
        alt Complete
            Jury-->>Claire: Medal Draft
        else Missing
            Jury-->>Claire: Hold Notice
        end
    and Audit Track
        Claire->>Audit: Log Provenance
    end`;
        await expect(mermaid.parse(parSrc)).resolves.toBeTruthy();

        const imported = ImportMermaidSequenceDiagram(parSrc);
        const exported = ExportMermaidSequenceDiagram(imported.Document, { Format: 'mermaid', Strict: true });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('par Scoring Track');
        expect(emitted).toContain('and Audit Track');
        expect(emitted).toContain('else Missing');
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        const reimported = ImportMermaidSequenceDiagram(emitted);
        expect(reimported.Document.Edges).toHaveLength(4);
        if (reimported.Document.SemanticModel?.Kind === 'sequence') {
            expect(reimported.Document.SemanticModel.Events.filter((e) => e.Kind === 'par')).toHaveLength(1);
            expect(reimported.Document.SemanticModel.Events.filter((e) => e.Kind === 'alt')).toHaveLength(1);
            expect(reimported.Document.SemanticModel.Events.filter((e) => e.Kind === 'else')).toHaveLength(2);
        }

        // Reject 'and' outside 'par' and 'else' outside 'alt'
        expect(() =>
            ImportMermaidSequenceDiagram('sequenceDiagram\n    participant A\n    alt X\n        A->>A: 1\n    and Y\n        A->>A: 2\n    end'),
        ).toThrow(/MERMAID_INVALID_FRAGMENT_DIVIDER/);
        expect(() =>
            ImportMermaidSequenceDiagram('sequenceDiagram\n    participant A\n    par X\n        A->>A: 1\n    else Y\n        A->>A: 2\n    end'),
        ).toThrow(/MERMAID_INVALID_FRAGMENT_DIVIDER/);
        expect(() =>
            ImportMermaidSequenceDiagram('sequenceDiagram\n    participant A\n    loop Daily\n        A->>A: 1\n    else Bad\n    end'),
        ).toThrow(/MERMAID_INVALID_FRAGMENT_DIVIDER/);
    });

    it('Cycle 3 F-4: avoids generated-ID collisions in sequence, class, and ER diagrams', () => {
        const seq = ImportMermaidSequenceDiagram(`sequenceDiagram
    participant msg-1
    participant page-1
    participant layer-1
    participant note-1
    msg-1->>page-1: hello
    Note right of note-1: audit note
    layer-1-->>msg-1: ack`);
        expect(seq.Document.Nodes.map((n) => n.ID).sort()).toEqual(['layer-1', 'msg-1', 'note-1', 'page-1']);
        expect(seq.Document.Edges).toHaveLength(2);
        expect(seq.Document.Annotations).toHaveLength(1);

        const cls = ImportMermaidClassDiagram(`classDiagram
    rel-1 --> page-1
    layer-1 --|> rel-1`);
        expect(cls.Document.Nodes.map((n) => n.ID).sort()).toEqual(['layer-1', 'page-1', 'rel-1']);
        expect(cls.Document.Edges).toHaveLength(2);

        const er = ImportMermaidErDiagram(`erDiagram
    er-rel-1 ||--o{ page-1 : "links"
    layer-1 ||--|| er-rel-1 : "owns"`);
        expect(er.Document.Nodes.map((n) => n.ID).sort()).toEqual(['er-rel-1', 'layer-1', 'page-1']);
        expect(er.Document.Edges).toHaveLength(2);
    });

    it('Cycle 3 F-5 & F-11: tokenizes class relations left-to-right for all spaced/unspaced operators, honors aggregation, multiplicities, and stereotypes', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-5: left class ending in 'o' is not corrupted by 'o--'
        const videoArrow = ImportMermaidClassDiagram('classDiagram\n    Video-->Clip');
        expect(videoArrow.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Clip', 'Video']);
        expect(videoArrow.Document.Edges[0]?.EndMarker).toBe('arrow');

        const videoLink = ImportMermaidClassDiagram('classDiagram\n    Video--Clip');
        expect(videoLink.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Clip', 'Video']);
        expect(videoLink.Document.Edges[0]?.EndMarker).toBe('none');

        // Unspaced '--oClip' parses as 'Video -- oClip' (matching Mermaid 11.12.2); spaced '--o Clip' is aggregation
        const videoNoBoundary = ImportMermaidClassDiagram('classDiagram\n    Video--oClip');
        expect(videoNoBoundary.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Video', 'oClip']);
        const videoWithBoundary = ImportMermaidClassDiagram('classDiagram\n    Video--o Clip');
        expect(videoWithBoundary.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Clip', 'Video']);
        expect(videoWithBoundary.Document.Edges[0]?.StartMarker).toBe('open-diamond');

        // Spaced and unspaced fixtures for every operator
        const allOperators: ReadonlyArray<[string, boolean]> = [
            ['<|--', false], ['--|>', false], ['<|..', false], ['..|>', false],
            ['*--', false], ['--*', false], ['*..', false], ['..*', false],
            ['o--', true], ['--o', true], ['o..', true], ['..o', true],
            ['-->', false], ['<--', false], ['..>', false], ['<..', false],
            ['--', false], ['..', false],
        ];
        for (const [op, needsBoundary] of allOperators) {
            const spacedSrc = `classDiagram\n    Video ${op} Clip`;
            const spacedRes = ImportMermaidClassDiagram(spacedSrc);
            expect(spacedRes.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Clip', 'Video']);
            expect(spacedRes.Document.Edges).toHaveLength(1);
            if (!needsBoundary) {
                const unspacedRes = ImportMermaidClassDiagram(`classDiagram\n    Video${op}Clip`);
                expect(unspacedRes.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Clip', 'Video']);
                expect(unspacedRes.Document.Edges).toHaveLength(1);
            }
        }

        // F-11: aggregation round-trips as 'o--' with open-diamond start marker
        const aggIn = ImportMermaidClassDiagram('classDiagram\n    Pond o-- Duck');
        expect(aggIn.Document.Edges[0]?.StartMarker).toBe('open-diamond');
        const aggOut = ExportMermaidClassDiagram(aggIn.Document, { Format: 'mermaid', Strict: true });
        const aggText = DecodeDiagramUtf8(aggOut.Bytes);
        expect(aggText).toContain('Pond o-- Duck');
        await expect(mermaid.parse(aggText)).resolves.toBeTruthy();

        // F-11: multiplicities map to cardinalities and round-trip; unmapped multiplicities & stereotypes record losses
        const multIn = ImportMermaidClassDiagram(`classDiagram
    class Customer {
        <<interface>>
        +string Name
    }
    <<service>> Ticket
    Customer "1" --> "*" Ticket : submits
    Customer "2..5" --> "0..1" AuditLog : tracks`);
        expect(multIn.Losses.filter((l) => l.Code === 'MERMAID_CLASS_STEREOTYPE_OMITTED')).toHaveLength(2);
        expect(multIn.Losses.filter((l) => l.Code === 'MERMAID_CLASS_MULTIPLICITY_DROPPED')).toHaveLength(1);

        const submits = multIn.Document.Edges.find((e) => e.Label === 'submits')!;
        expect(submits.SourceCardinality).toBe('one');
        expect(submits.TargetCardinality).toBe('zero-or-many');
        const tracks = multIn.Document.Edges.find((e) => e.Label === 'tracks')!;
        expect(tracks.SourceCardinality).toBeUndefined();
        expect(tracks.TargetCardinality).toBe('zero-or-one');

        const multOut = ExportMermaidClassDiagram(multIn.Document, { Format: 'mermaid', Strict: true });
        const multText = DecodeDiagramUtf8(multOut.Bytes);
        expect(multText).toContain('Customer "1" --> "0..*" Ticket : submits');
        await expect(mermaid.parse(multText)).resolves.toBeTruthy();
        const multRe = ImportMermaidClassDiagram(multText);
        expect(multRe.Document.Edges.find((e) => e.Label === 'submits')?.SourceCardinality).toBe('one');
        expect(multRe.Document.Edges.find((e) => e.Label === 'submits')?.TargetCardinality).toBe('zero-or-many');
    });

    it('Cycle 3 F-10: exports ER entity labels via Mermaid alias syntax, validates with real Mermaid parser, and preserves labels on re-import', async () => {
        const mermaid = await loadRealMermaidParser();
        const doc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-er-aliases',
            Title: 'ICF ER Aliases',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Customer Account', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Order & Invoice; #1', Position: { X: 300, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [
                {
                    ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2',
                    Label: 'places', SourceCardinality: 'one', TargetCardinality: 'zero-or-many',
                },
            ],
            SemanticModel: {
                Kind: 'er',
                Entities: {
                    n1: [{ Name: 'id', Type: 'uuid', PK: true }],
                    n2: [],
                },
            },
        };

        const exported = ExportMermaidErDiagram(doc, { Format: 'mermaid', Strict: true });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('n1["Customer Account"] {');
        expect(emitted).toContain('n2["Order #38; Invoice#59; #35;1"]');
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        const reimported = ImportMermaidErDiagram(emitted);
        expect(reimported.Document.Nodes.find((n) => n.ID === 'n1')?.Label).toBe('Customer Account');
        expect(reimported.Document.Nodes.find((n) => n.ID === 'n2')?.Label).toBe('Order & Invoice; #1');
    });

    it('Cycle 4 F-4: sanitizes class member Name/Type against newline/brace injection and validates generated lines in all writers', async () => {
        const mermaid = await loadRealMermaidParser();
        const makeClassDoc = (memberType: string, memberName = 'score'): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-class-inject',
            Title: 'ICF Class Safety',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Entry', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [],
            SemanticModel: {
                Kind: 'class',
                Classes: { a: [{ Name: memberName, Type: memberType, Visibility: '+' }] },
                Relationships: {},
            },
        });

        // 1. Exact F-4 repro: injected javascript: click directive is fatally blocked even when Strict is false
        const xssDoc = makeClassDoc('string\n    }\n    click a href "javascript:alert(1)"\n    class Q {\n y');
        expect(() => ExportMermaidClassDiagram(xssDoc, { Format: 'mermaid', Strict: true })).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);
        expect(() => ExportMermaidClassDiagram(xssDoc, { Format: 'mermaid', Strict: false })).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);

        // 2. Structural brace/newline breakout without active URI is sanitized, loses no top-level click lines, records loss, and fails Strict:true
        const breakoutDoc = makeClassDoc('string\n    }\n    note "escaped"\n    class Q {\n y', 'first}name');
        expect(() => ExportMermaidClassDiagram(breakoutDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        const sanitizedOut = ExportMermaidClassDiagram(breakoutDoc, { Format: 'mermaid', Strict: false });
        const emitted = DecodeDiagramUtf8(sanitizedOut.Bytes);
        expect(sanitizedOut.Losses.some((l) => l.Code === 'MERMAID_CLASS_MEMBER_SANITIZED')).toBe(true);
        expect(emitted.split('\n').some((l) => l.trim().toLowerCase().startsWith('click '))).toBe(false);
        expect(emitted.split('\n').filter((l) => l.trim().startsWith('class '))).toHaveLength(1);
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        // 3. Sequence and ER writers also reject active content in generated lines
        const seqEvil: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: 'seq-evil', Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [], Nodes: [{ ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'javascript:alert(1)', Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
            Edges: [],
        };
        expect(() => ExportMermaidSequenceDiagram(seqEvil, { Format: 'mermaid' })).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);
        const erEvil: DiagramDocument = {
            ...seqEvil, ID: 'er-evil',
            Nodes: [{ ID: 'E1', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: '%%{init:{}}%%', Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
        };
        expect(() => ExportMermaidErDiagram(erEvil, { Format: 'mermaid' })).toThrow(/MERMAID_DIRECTIVE_FORBIDDEN/);
    });

    it('Cycle 4 F-5: exports newly added sequence lifelines and messages missing from SemanticModel and reports losses on hidden-event skips', async () => {
        const mermaid = await loadRealMermaidParser();
        const imported = ImportMermaidSequenceDiagram(`sequenceDiagram
    participant a as Claire
    participant b as Jury
    a->>b: First`);

        // Simulate user adding participant c and message NEW without editing SemanticModel.Participants/Events
        const doc = imported.Document;
        const pageId = doc.Pages![0]!.ID;
        const layerId = doc.Layers![0]!.ID;
        const edited: DiagramDocument = {
            ...doc,
            Nodes: [
                ...doc.Nodes,
                { ID: 'c', PageID: pageId, LayerID: layerId, Kind: 'actor', Label: 'Auditor', Position: { X: 520, Y: 40 }, Size: { Width: 160, Height: 360 }, Ports: [] },
            ],
            Edges: [
                ...doc.Edges,
                { ID: 'e-new', PageID: pageId, LayerID: layerId, SourceNodeID: 'b', TargetNodeID: 'c', Label: 'NEW', EndMarker: 'arrow' },
            ],
        };

        const exported = ExportMermaidSequenceDiagram(edited, { Format: 'mermaid', Strict: true });
        expect(exported.Losses).toHaveLength(0);
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('actor c as Auditor');
        expect(emitted).toContain('b->>c: NEW');
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        const reimported = ImportMermaidSequenceDiagram(emitted);
        expect(reimported.Document.Nodes.map((n) => n.ID)).toEqual(['a', 'b', 'c']);
        expect(reimported.Document.Edges.map((e) => e.Label)).toEqual(['First', 'NEW']);

        // Hidden-layer edge referenced by SemanticModel.Events emits MERMAID_SEQUENCE_EVENT_OMITTED loss
        const hiddenEdgeDoc: DiagramDocument = {
            ...doc,
            Layers: [
                ...doc.Layers!,
                { ID: 'l-hidden', PageID: pageId, Name: 'Hidden', Order: 1, Visible: false, Locked: false },
            ],
            Edges: [{ ...doc.Edges[0]!, LayerID: 'l-hidden' }],
        };
        const hiddenOut = ExportMermaidSequenceDiagram(hiddenEdgeDoc, { Format: 'mermaid' });
        expect(hiddenOut.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_EVENT_OMITTED')).toBe(true);
        expect(() => ExportMermaidSequenceDiagram(hiddenEdgeDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 4 F-12: normalizes ER attribute names/types on export with loss and records losses for dropped UK keys and comments on import', async () => {
        const mermaid = await loadRealMermaidParser();

        // 1. Import with UK key and quoted comment records both losses
        const imported = ImportMermaidErDiagram(`erDiagram
    MEMBER {
        uuid id PK
        string email UK "login"
    }`);
        expect(imported.Losses.some((l) => l.Code === 'MERMAID_ER_ATTRIBUTE_KEY_OMITTED' && l.Message.includes('UK'))).toBe(true);
        expect(imported.Losses.some((l) => l.Code === 'MERMAID_ER_ATTRIBUTE_COMMENT_OMITTED')).toBe(true);
        if (imported.Document.SemanticModel?.Kind === 'er') {
            expect(imported.Document.SemanticModel.Entities['MEMBER']).toEqual([
                { Name: 'id', Type: 'uuid', PK: true },
                { Name: 'email', Type: 'string' },
            ]);
        }

        // 2. Export with spaces and '}' in ER attribute Name/Type normalizes to valid ER tokens, reports loss, and fails Strict:true
        const rawDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-er-attr-norm',
            Title: 'ICF ER Attribute Safety',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'MEMBER', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'MEMBER', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 100 }, Ports: [] }],
            Edges: [],
            SemanticModel: {
                Kind: 'er',
                Entities: {
                    MEMBER: [
                        { Name: 'First Name', Type: 'varchar(50)', PK: true },
                        { Name: 'bad}col', Type: 'bad type' },
                    ],
                },
            },
        };

        expect(() => ExportMermaidErDiagram(rawDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        const exported = ExportMermaidErDiagram(rawDoc, { Format: 'mermaid', Strict: false });
        expect(exported.Losses.filter((l) => l.Code === 'MERMAID_ER_ATTRIBUTE_NORMALIZED')).toHaveLength(2);
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('varchar(50) First_Name PK');
        expect(emitted).toContain('bad_type bad_col');
        expect(emitted).not.toContain('bad}col');
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        const reimported = ImportMermaidErDiagram(emitted);
        if (reimported.Document.SemanticModel?.Kind === 'er') {
            expect(reimported.Document.SemanticModel.Entities['MEMBER']).toEqual([
                { Name: 'First_Name', Type: 'varchar(50)', PK: true },
                { Name: 'bad_col', Type: 'bad_type' },
            ]);
        }
    });

    it('Cycle 4 F-3: bounds Dagre complexity and honors abort signal in class, ER, and sequence parsers', () => {
        const classLines = ['classDiagram'];
        const erLines = ['erDiagram'];
        for (let i = 0; i < 300; i++) {
            classLines.push(`    C${i} --> C${i + 1}`);
            erLines.push(`    E${i} ||--o{ E${i + 1} : "links"`);
        }
        const tClass = performance.now();
        const classRes = ImportMermaidClassDiagram(classLines.join('\n'));
        expect(performance.now() - tClass).toBeLessThan(2000);
        expect(classRes.Document.Nodes).toHaveLength(301);
        expect(classRes.Warnings.some((w) => w.Code === 'MERMAID_LAYOUT_SIMPLIFIED')).toBe(true);

        const tEr = performance.now();
        const erRes = ImportMermaidErDiagram(erLines.join('\n'));
        expect(performance.now() - tEr).toBeLessThan(2000);
        expect(erRes.Document.Nodes).toHaveLength(301);
        expect(erRes.Warnings.some((w) => w.Code === 'MERMAID_LAYOUT_SIMPLIFIED')).toBe(true);

        let checks = 0;
        const flipAfterScan = { get aborted(): boolean { return ++checks > 10; } };
        expect(() => ImportMermaidClassDiagram('classDiagram\nA-->B\nB-->C\nC-->D\nD-->E', { Signal: flipAfterScan })).toThrow(/ABORTED/);
        checks = 0;
        expect(() => ImportMermaidErDiagram('erDiagram\nA ||--o{ B : "a"\nB ||--o{ C : "b"\nC ||--o{ D : "c"\nD ||--o{ E : "d"', { Signal: flipAfterScan })).toThrow(/ABORTED/);
        checks = 0;
        expect(() => ImportMermaidSequenceDiagram('sequenceDiagram\nA->>B: 1\nB->>C: 2\nC->>D: 3\nD->>E: 4', { Signal: flipAfterScan })).toThrow(/ABORTED/);
    });
});
