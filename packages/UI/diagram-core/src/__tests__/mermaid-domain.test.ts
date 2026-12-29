import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramMarkerKind, type DiagramShapeKind } from '../types.js';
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

    it('F-2: parses class headers strictly (empty {}, single-line bodies, :::style loss, and located errors on trailing text)', () => {
        // 1. Empty braces 'class Shape{}' + inheritance creates 2 nodes, no phantom 'Shape{}'
        const emptyBody = ImportMermaidClassDiagram('classDiagram\n    class Shape{}\n    Shape <|-- Circle');
        expect(emptyBody.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Circle', 'Shape']);
        expect(emptyBody.Document.Edges).toHaveLength(1);
        expect(emptyBody.Losses).toHaveLength(0);

        // 2. Single-line body 'class Shape{ +int id }' parses member cleanly with no phantom 'Shape{'
        const singleLine = ImportMermaidClassDiagram('classDiagram\n    class Shape{ +int id }');
        expect(singleLine.Document.Nodes.map((n) => n.ID)).toEqual(['Shape']);
        if (singleLine.Document.SemanticModel?.Kind === 'class') {
            expect(singleLine.Document.SemanticModel.Classes['Shape']).toEqual([
                { Name: 'id', Type: 'int', Method: false, Visibility: '+' },
            ]);
        }

        // 3. Multi-member single-line body with label and :::style suffix
        const richSingle = ImportMermaidClassDiagram('classDiagram\n    class Shape["ICF Shape"]:::hot { +int id; -string code }');
        expect(richSingle.Document.Nodes.map((n) => n.ID)).toEqual(['Shape']);
        expect(richSingle.Document.Nodes[0]?.Label).toBe('ICF Shape');
        expect(richSingle.Losses.some((l) => l.Code === 'MERMAID_CLASS_STYLE_OMITTED' && l.ElementID === 'Shape')).toBe(true);
        if (richSingle.Document.SemanticModel?.Kind === 'class') {
            expect(richSingle.Document.SemanticModel.Classes['Shape']).toHaveLength(2);
        }

        // 4. Bare 'class Shape:::hot' strips style, creates only 'Shape', and records loss
        const styled = ImportMermaidClassDiagram('classDiagram\n    class Shape:::hot');
        expect(styled.Document.Nodes.map((n) => n.ID)).toEqual(['Shape']);
        expect(styled.Losses.some((l) => l.Code === 'MERMAID_CLASS_STYLE_OMITTED' && l.ElementID === 'Shape')).toBe(true);

        // 5. Trailing garbage, unclosed single-line body, empty style suffix, and invalid IDs throw located DiagramFormatError
        for (const bad of [
            'classDiagram\n    class Shape trailing',
            'classDiagram\n    class Shape { +int id } extra',
            'classDiagram\n    class Shape { +int id',
            'classDiagram\n    class Shape:::',
            'classDiagram\n    class 123Bad',
        ]) {
            let err: unknown;
            try { ImportMermaidClassDiagram(bad); } catch (e) { err = e; }
            expect((err as { name?: string }).name).toBe('DiagramFormatError');
            expect((err as { Format?: string }).Format).toBe('mermaid');
            expect((err as { Location?: { Line?: number } }).Location?.Line).toBe(2);
        }
    });

    it('F-3: round-trips trailing backslashes in sequence, class, and ER diagrams under Strict and validates with real Mermaid parser', async () => {
        const mermaid = await loadRealMermaidParser();
        const pathLabel = 'C:\\Forms\\';

        // 1. Sequence diagram
        const seqDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-seq-bs',
            Title: 'ICF Seq Backslash',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: pathLabel, Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: [] },
                { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'Jury', Position: { X: 220, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: [] },
            ],
            Edges: [{ ID: 'm1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B', Label: pathLabel, EndMarker: 'arrow' }],
            SemanticModel: { Kind: 'sequence', Participants: ['A', 'B'], Events: [{ Kind: 'call', EdgeID: 'm1' }] },
        };
        const seqOut = ExportMermaidSequenceDiagram(seqDoc, { Format: 'mermaid', Strict: true });
        const seqText = DecodeDiagramUtf8(seqOut.Bytes);
        await expect(mermaid.parse(seqText)).resolves.toBeTruthy();
        const seqRe = ImportMermaidSequenceDiagram(seqText);
        expect(seqRe.Document.Nodes.find((n) => n.ID === 'A')?.Label).toBe(pathLabel);
        expect(seqRe.Document.Edges[0]?.Label).toBe(pathLabel);

        // 2. Class diagram
        const classDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-class-bs',
            Title: 'ICF Class Backslash',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'Form', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: pathLabel, Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'Batch', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Batch', Position: { X: 260, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'r1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'Form', TargetNodeID: 'Batch', Label: pathLabel, EndMarker: 'arrow' }],
            SemanticModel: { Kind: 'class', Classes: { Form: [], Batch: [] }, Relationships: { r1: 'association' } },
        };
        const classOut = ExportMermaidClassDiagram(classDoc, { Format: 'mermaid', Strict: true });
        const classText = DecodeDiagramUtf8(classOut.Bytes);
        await expect(mermaid.parse(classText)).resolves.toBeTruthy();
        const classRe = ImportMermaidClassDiagram(classText);
        expect(classRe.Document.Nodes.find((n) => n.ID === 'Form')?.Label).toBe(pathLabel);
        expect(classRe.Document.Edges[0]?.Label).toBe(pathLabel);

        // 3. ER diagram
        const erDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-er-bs',
            Title: 'ICF ER Backslash',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'DOC', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: pathLabel, Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'LOT', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'LOT', Position: { X: 260, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'DOC', TargetNodeID: 'LOT', Label: pathLabel, SourceCardinality: 'one', TargetCardinality: 'zero-or-many' }],
            SemanticModel: { Kind: 'er', Entities: { DOC: [{ Name: 'id', Type: 'uuid', PK: true }], LOT: [] } },
        };
        const erOut = ExportMermaidErDiagram(erDoc, { Format: 'mermaid', Strict: true });
        const erText = DecodeDiagramUtf8(erOut.Bytes);
        await expect(mermaid.parse(erText)).resolves.toBeTruthy();
        const erRe = ImportMermaidErDiagram(erText);
        expect(erRe.Document.Nodes.find((n) => n.ID === 'DOC')?.Label).toBe(pathLabel);
        expect(erRe.Document.Edges[0]?.Label).toBe(pathLabel);
    });

    it('F-7: rejects reserved identifiers (__proto__, constructor, prototype) in class, ER, and sequence with located DiagramFormatError', () => {
        for (const [fn, src] of [
            [ImportMermaidClassDiagram, 'classDiagram\n    class __proto__'],
            [ImportMermaidClassDiagram, 'classDiagram\n    class constructor'],
            [ImportMermaidClassDiagram, 'classDiagram\n    __proto__ --> Child'],
            [ImportMermaidErDiagram, 'erDiagram\n    __proto__ {\n        int id\n    }'],
            [ImportMermaidErDiagram, 'erDiagram\n    constructor ||--o{ MEMBER : "links"'],
            [ImportMermaidSequenceDiagram, 'sequenceDiagram\n    participant constructor'],
        ] as const) {
            let err: unknown;
            try { fn(src); } catch (e) { err = e; }
            expect((err as { name?: string }).name).toBe('DiagramFormatError');
            expect((err as { Code?: string }).Code).toBe('MERMAID_FORBIDDEN_IDENTIFIER');
            expect((err as { Format?: string }).Format).toBe('mermaid');
            expect((err as { Location?: { Line?: number } }).Location?.Line).toBe(2);
        }
    });

    it('Cycle 6 F-2: table-driven fidelity matrix over every node kind, edge property, marker, and ER default for sequence, class, and ER dialects', () => {
        const allKinds: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        const allMarkers: readonly DiagramMarkerKind[] = [
            'none', 'arrow', 'open-arrow', 'diamond', 'circle', 'open-diamond',
            'triangle', 'open-triangle', 'crow-foot', 'one', 'zero-or-one', 'one-or-many', 'zero-or-many',
        ];
        const makeDoc = (nodes: DiagramDocument['Nodes'], edges: DiagramDocument['Edges'] = [], twoPages = false): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-f2-domain',
            Pages: twoPages ? [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }] : [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: twoPages
                ? [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }, { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false }]
                : [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: nodes,
            Edges: edges,
        });

        // 1. Every node kind across sequence, class, and ER: round-trips Kind or fails Strict:true
        const dialects = [
            { Export: ExportMermaidSequenceDiagram, Import: ImportMermaidSequenceDiagram },
            { Export: ExportMermaidClassDiagram, Import: ImportMermaidClassDiagram },
            { Export: ExportMermaidErDiagram, Import: ImportMermaidErDiagram },
        ] as const;
        for (const d of dialects) {
            for (const kind of allKinds) {
                const doc = makeDoc(
                    [{ ID: 'N1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: `K-${kind}`, Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] }],
                    [], kind === 'page-reference',
                );
                const exp = d.Export(doc, { Format: 'mermaid' });
                if (exp.Losses.length === 0) {
                    const strictExp = d.Export(doc, { Format: 'mermaid', Strict: true });
                    const re = d.Import(strictExp.Bytes);
                    expect(re.Document.Nodes[0]?.Kind).toBe(kind);
                } else {
                    expect(() => d.Export(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
                }
            }
        }

        // 2. Dropped visual/routing/attachment edge properties fail Strict:true in sequence, class, and ER
        const commonEdgePatches: ReadonlyArray<Partial<DiagramEdge>> = [
            { Color: '#0076b6' },
            { StrokeWidth: 3 },
            { Waypoints: [{ X: 100, Y: 50 }] },
            { Routing: 'curved' },
            { SourceSide: 'right' },
            { TargetSide: 'left' },
            { SourcePortID: 'p1' },
            { TargetPortID: 'p2' },
            { LineStyle: 'dotted' },
        ];
        for (const patch of commonEdgePatches) {
            const seqDoc = makeDoc(
                [
                    { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: patch.SourcePortID ? [{ ID: 'p1', Direction: 'output', Side: 'right' }] : [] },
                    { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'B', Position: { X: 220, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: patch.TargetPortID ? [{ ID: 'p2', Direction: 'input', Side: 'left' }] : [] },
                ],
                [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B', Label: 'call', EndMarker: 'arrow', ...patch }],
            );
            expect(() => ExportMermaidSequenceDiagram(seqDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

            const tblDoc = makeDoc(
                [
                    { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: patch.SourcePortID ? [{ ID: 'p1', Direction: 'output', Side: 'right' }] : [] },
                    { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'B', Position: { X: 240, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: patch.TargetPortID ? [{ ID: 'p2', Direction: 'input', Side: 'left' }] : [] },
                ],
                [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B', Label: 'rel', SourceCardinality: 'one', TargetCardinality: 'zero-or-many', ...patch }],
            );
            expect(() => ExportMermaidClassDiagram(tblDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            expect(() => ExportMermaidErDiagram(tblDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }

        // 3. Class markers: every StartMarker and EndMarker either round-trips identically or reports MERMAID_RELATION_FLATTENED
        for (const m of allMarkers) {
            for (const edgeOverride of [
                { StartMarker: m, EndMarker: 'none' as const },
                { StartMarker: 'none' as const, EndMarker: m },
            ]) {
                const doc = makeDoc(
                    [
                        { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: [] },
                        { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'B', Position: { X: 240, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: [] },
                    ],
                    [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B', ...edgeOverride }],
                );
                const exp = ExportMermaidClassDiagram(doc, { Format: 'mermaid' });
                if (exp.Losses.length === 0) {
                    const strictExp = ExportMermaidClassDiagram(doc, { Format: 'mermaid', Strict: true });
                    const re = ImportMermaidClassDiagram(strictExp.Bytes);
                    expect(re.Document.Edges[0]?.StartMarker).toBe(edgeOverride.StartMarker);
                    expect(re.Document.Edges[0]?.EndMarker).toBe(edgeOverride.EndMarker);
                } else {
                    expect(() => ExportMermaidClassDiagram(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
                }
            }
        }

        // 4. Plain ER edge without label or cardinalities reports invented label & cardinalities and fails Strict:true
        const plainErDoc = makeDoc(
            [
                { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: [] },
                { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'B', Position: { X: 240, Y: 0 }, Size: { Width: 180, Height: 80 }, Ports: [] },
            ],
            [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B' }],
        );
        const plainErOut = ExportMermaidErDiagram(plainErDoc, { Format: 'mermaid' });
        expect(plainErOut.Losses.some((l) => l.Code === 'MERMAID_ER_LABEL_INVENTED')).toBe(true);
        expect(plainErOut.Losses.filter((l) => l.Code === 'MERMAID_ER_CARDINALITY_INVENTED')).toHaveLength(2);
        expect(() => ExportMermaidErDiagram(plainErDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 6 F-10: parses hyphenated sequence IDs left-to-right, rejects malformed participant IDs, and reports all flattened sequence constructs', () => {
        // 1. Exact repro: 'api-xml-)Client: done' yields 'api-xml' and 'Client' (never 'api' and 'ml-)Client')
        const hyphenRes = ImportMermaidSequenceDiagram('sequenceDiagram\n    api-xml-)Client: done');
        expect(hyphenRes.Document.Nodes.map((n) => n.ID).sort()).toEqual(['Client', 'api-xml']);
        expect(hyphenRes.Document.SemanticModel?.Kind).toBe('sequence');
        if (hyphenRes.Document.SemanticModel?.Kind === 'sequence') {
            expect(hyphenRes.Document.SemanticModel.Participants).toEqual(['api-xml', 'Client']);
        }
        expect(hyphenRes.Document.Edges[0]?.SourceNodeID).toBe('api-xml');
        expect(hyphenRes.Document.Edges[0]?.TargetNodeID).toBe('Client');
        expect(hyphenRes.Document.Edges[0]?.Label).toBe('done');
        expect(hyphenRes.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_MARKER_FLATTENED')).toBe(true);

        // 2. Exact repro: 'participant A@{ "type" : "boundary" }' throws located DiagramFormatError (no bogus participant ID)
        let badPartErr: unknown;
        try { ImportMermaidSequenceDiagram('sequenceDiagram\n    participant A@{ "type" : "boundary" }'); } catch (e) { badPartErr = e; }
        expect((badPartErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((badPartErr as { Code?: string }).Code).toBe('MERMAID_INVALID_PARTICIPANT_ID');
        expect((badPartErr as { Location?: { Line?: number } }).Location?.Line).toBe(2);

        // Invalid message endpoint ID also throws MERMAID_INVALID_PARTICIPANT_ID
        expect(() => ImportMermaidSequenceDiagram('sequenceDiagram\n    bad@id->>Client: hi')).toThrow(/MERMAID_INVALID_PARTICIPANT_ID/);

        // 3. Flattened features (Note over A,B / Note left of / activate / deactivate / autonumber / -x / + shorthand) all report diagnostics
        const flattened = ImportMermaidSequenceDiagram(`sequenceDiagram
    autonumber
    participant A
    participant B
    activate A
    A->>+B: request
    Note over A,B: shared note
    Note left of A: side note
    B-xA: dropped reply
    deactivate A`);
        expect(flattened.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_AUTONUMBER_OMITTED')).toBe(true);
        expect(flattened.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_ACTIVATION_OMITTED')).toBe(true);
        expect(flattened.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_NOTE_SPAN_FLATTENED')).toBe(true);
        expect(flattened.Losses.filter((l) => l.Code === 'MERMAID_SEQUENCE_NOTE_PLACEMENT_FLATTENED')).toHaveLength(2);
        expect(flattened.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_MARKER_FLATTENED')).toBe(true);
    });

    it('Cycle 6 F-11: round-trips benign "Learn JavaScript: basics" labels in sequence, class, and ER dialects under Strict and validates with Mermaid parser', async () => {
        const mermaid = await loadRealMermaidParser();
        const label = 'Learn JavaScript: basics';

        // 1. Sequence diagram
        const seqDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-js-seq',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: label, Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: [] },
                { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'Mentor', Position: { X: 220, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: [] },
            ],
            Edges: [{ ID: 'm1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'B', Label: label, EndMarker: 'arrow' }],
            SemanticModel: { Kind: 'sequence', Participants: ['A', 'B'], Events: [{ Kind: 'call', EdgeID: 'm1' }] },
        };
        const seqOut = ExportMermaidSequenceDiagram(seqDoc, { Format: 'mermaid', Strict: true });
        const seqText = DecodeDiagramUtf8(seqOut.Bytes);
        await expect(mermaid.parse(seqText)).resolves.toBeTruthy();
        const seqRe = ImportMermaidSequenceDiagram(seqText);
        expect(seqRe.Document.Nodes.find((n) => n.ID === 'A')?.Label).toBe(label);
        expect(seqRe.Document.Edges[0]?.Label).toBe(label);

        // 2. Class diagram
        const classDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-js-class',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'Course', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: label, Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'Module', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Module', Position: { X: 260, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'r1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'Course', TargetNodeID: 'Module', Label: label, EndMarker: 'arrow' }],
            SemanticModel: { Kind: 'class', Classes: { Course: [], Module: [] }, Relationships: { r1: 'association' } },
        };
        const classOut = ExportMermaidClassDiagram(classDoc, { Format: 'mermaid', Strict: true });
        const classText = DecodeDiagramUtf8(classOut.Bytes);
        await expect(mermaid.parse(classText)).resolves.toBeTruthy();
        const classRe = ImportMermaidClassDiagram(classText);
        expect(classRe.Document.Nodes.find((n) => n.ID === 'Course')?.Label).toBe(label);
        expect(classRe.Document.Edges[0]?.Label).toBe(label);

        // 3. ER diagram
        const erDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-js-er',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'COURSE', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: label, Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
                { ID: 'LESSON', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'LESSON', Position: { X: 260, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'COURSE', TargetNodeID: 'LESSON', Label: label, SourceCardinality: 'one', TargetCardinality: 'zero-or-many' }],
            SemanticModel: { Kind: 'er', Entities: { COURSE: [{ Name: 'id', Type: 'uuid', PK: true }], LESSON: [] } },
        };
        const erOut = ExportMermaidErDiagram(erDoc, { Format: 'mermaid', Strict: true });
        const erText = DecodeDiagramUtf8(erOut.Bytes);
        await expect(mermaid.parse(erText)).resolves.toBeTruthy();
        const erRe = ImportMermaidErDiagram(erText);
        expect(erRe.Document.Nodes.find((n) => n.ID === 'COURSE')?.Label).toBe(label);
        expect(erRe.Document.Edges[0]?.Label).toBe(label);
    });

    it('Cycle 7 F-1 & F-7: parses adversarial sequence spacing/operators in linear time and preserves parenthesized/colon class types and flags unparenthesized methods', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-1 exact repro 1: participant a + 160,000 spaces + b runs in linear time (no quadratic regex backtracking),
        // accepting spaced participant names while still rejecting invalid chars with 160,000 spaces in linear time.
        const spacedParticipant = `sequenceDiagram\n    participant a${' '.repeat(160_000)}b`;
        const t1 = performance.now();
        const spacedRes = ImportMermaidSequenceDiagram(spacedParticipant);
        expect(performance.now() - t1).toBeLessThan(300);
        expect(spacedRes.Document.Nodes).toHaveLength(1);

        const invalidSpacedParticipant = `sequenceDiagram\n    participant a${' '.repeat(160_000)}@b`;
        const t1Bad = performance.now();
        expect(() => ImportMermaidSequenceDiagram(invalidSpacedParticipant)).toThrow(/MERMAID_INVALID_PARTICIPANT_ID/);
        expect(performance.now() - t1Bad).toBeLessThan(300);

        // Long spacing with 'as' alias also completes in linear time
        const spacedAlias = `sequenceDiagram\n    participant a${' '.repeat(160_000)}as Claire Dubois`;
        const tAlias = performance.now();
        const aliasRes = ImportMermaidSequenceDiagram(spacedAlias);
        expect(performance.now() - tAlias).toBeLessThan(300);
        expect(aliasRes.Document.Nodes[0]?.Label).toBe('Claire Dubois');

        // F-1 exact repro 2: 80,000 repeated '->' operators fails fast in linear time
        const repeatedArrows = `sequenceDiagram\n    ${'->'.repeat(80_000)}`;
        const t2 = performance.now();
        expect(() => ImportMermaidSequenceDiagram(repeatedArrows)).toThrow(/MERMAID_INVALID_PARTICIPANT_ID/);
        expect(performance.now() - t2).toBeLessThan(300);

        // Also test 'a' + 80,000 '->' and 'a' + 80,000 '-x' + '!'
        const t3 = performance.now();
        expect(() => ImportMermaidSequenceDiagram(`sequenceDiagram\n    a${'->'.repeat(80_000)}`)).toThrow(/MERMAID_INVALID_PARTICIPANT_ID/);
        expect(() => ImportMermaidSequenceDiagram(`sequenceDiagram\n    a${'-x'.repeat(80_000)}!`)).toThrow(/MERMAID_INVALID_PARTICIPANT_ID/);
        expect(performance.now() - t3).toBeLessThan(400);

        // Hyphenated IDs before arrows still parse accurately
        const hyphenMsg = ImportMermaidSequenceDiagram('sequenceDiagram\n    order-x->billing: charge\n    svc-x   ->>audit: log');
        expect(hyphenMsg.Document.Edges).toHaveLength(2);
        expect(hyphenMsg.Document.Edges[0]?.SourceNodeID).toBe('order-x');
        expect(hyphenMsg.Document.Edges[0]?.TargetNodeID).toBe('billing');
        expect(hyphenMsg.Document.Edges[1]?.SourceNodeID).toBe('svc-x');
        expect(hyphenMsg.Document.Edges[1]?.TargetNodeID).toBe('audit');

        // F-7 exact repro: fields with parenthesized type decimal(10,2) and colon type Map:x round-trip losslessly under Strict:true
        const typedClassDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-class-typed-fields',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'Invoice', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: 'Invoice', Position: { X: 0, Y: 0 }, Size: { Width: 220, Height: 140 }, Ports: [] }],
            Edges: [],
            SemanticModel: {
                Kind: 'class',
                Classes: {
                    Invoice: [
                        { Name: 'amount', Type: 'decimal(10,2)', Method: false, Visibility: '+' },
                        { Name: 'id', Type: 'Map:x', Method: false, Visibility: '+' },
                        { Name: 'total(rate: decimal(5,2))', Type: 'decimal(10,2)', Method: true, Visibility: '+' },
                    ],
                },
                Relationships: {},
            },
        };
        const classStrict = ExportMermaidClassDiagram(typedClassDoc, { Format: 'mermaid', Strict: true });
        expect(classStrict.Losses).toHaveLength(0);
        const classText = DecodeDiagramUtf8(classStrict.Bytes);
        await expect(mermaid.parse(classText)).resolves.toBeTruthy();
        const classRe = ImportMermaidClassDiagram(classText);
        expect(classRe.Document.SemanticModel?.Kind).toBe('class');
        if (classRe.Document.SemanticModel?.Kind === 'class') {
            expect(classRe.Document.SemanticModel.Classes['Invoice']).toEqual([
                { Name: 'amount', Type: 'decimal(10,2)', Method: false, Visibility: '+' },
                { Name: 'id', Type: 'Map:x', Method: false, Visibility: '+' },
                { Name: 'total(rate: decimal(5,2))', Type: 'decimal(10,2)', Method: true, Visibility: '+' },
            ]);
        }

        // F-7 exact repro: method without parentheses ({ Name: 'calc', Method: true }) reports loss and fails Strict:true
        const noParenMethodDoc: DiagramDocument = {
            ...typedClassDoc,
            SemanticModel: {
                Kind: 'class',
                Classes: { Invoice: [{ Name: 'calc', Method: true }] },
                Relationships: {},
            },
        };
        const noParenOut = ExportMermaidClassDiagram(noParenMethodDoc, { Format: 'mermaid' });
        expect(noParenOut.Losses.some((l) => l.Code === 'MERMAID_CLASS_MEMBER_ROUNDTRIP_LOST')).toBe(true);
        expect(() => ExportMermaidClassDiagram(noParenMethodDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 8 F-3 & F-4: handles blank labels in class/ER/sequence and honors LR/TB directions while diagnosing RL/BT', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-3 exact repro 1: class with blank label emits valid bare class, reports MERMAID_EMPTY_LABEL_LOST, and refuses Strict:true
        const blankClassDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-class-blank',
            Direction: 'vertical',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: '', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] }],
            Edges: [],
            SemanticModel: { Kind: 'class', Classes: { a: [] }, Relationships: {} },
        };
        const clsBlankOut = ExportMermaidClassDiagram(blankClassDoc, { Format: 'mermaid' });
        const clsBlankText = DecodeDiagramUtf8(clsBlankOut.Bytes);
        expect(clsBlankOut.Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST' && l.ElementID === 'a')).toBe(true);
        await expect(mermaid.parse(clsBlankText)).resolves.toBeTruthy();
        expect(() => ExportMermaidClassDiagram(blankClassDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-3 exact repro 2: ER table with blank label emits valid bare entity, reports MERMAID_EMPTY_LABEL_LOST, and refuses Strict:true
        const blankErDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-er-blank',
            Direction: 'horizontal',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'table', Label: '', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 80 }, Ports: [] }],
            Edges: [],
            SemanticModel: { Kind: 'er', Entities: { b: [] } },
        };
        const erBlankOut = ExportMermaidErDiagram(blankErDoc, { Format: 'mermaid' });
        const erBlankText = DecodeDiagramUtf8(erBlankOut.Bytes);
        expect(erBlankOut.Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST' && l.ElementID === 'b')).toBe(true);
        await expect(mermaid.parse(erBlankText)).resolves.toBeTruthy();
        expect(() => ExportMermaidErDiagram(blankErDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-3 exact repro 3: sequence participant with blank label reports MERMAID_EMPTY_LABEL_LOST and fails Strict:true
        const blankSeqDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-seq-blank',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [{ ID: 'part-1', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: '', Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 200 }, Ports: [] }],
            Edges: [],
            SemanticModel: { Kind: 'sequence', Participants: ['part-1'], Events: [] },
        };
        const seqBlankOut = ExportMermaidSequenceDiagram(blankSeqDoc, { Format: 'mermaid' });
        expect(seqBlankOut.Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST' && l.ElementID === 'part-1')).toBe(true);
        await expect(mermaid.parse(DecodeDiagramUtf8(seqBlankOut.Bytes))).resolves.toBeTruthy();
        expect(() => ExportMermaidSequenceDiagram(blankSeqDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-4 exact repro: classDiagram honors direction LR/TB (and round-trips), diagnoses RL/BT with location
        const classLr = ImportMermaidClassDiagram('classDiagram\n    direction LR\n    class Alpha\n    class Beta\n    Alpha --> Beta', { FileName: 'cls-lr.mmd' });
        expect(classLr.Document.Direction).toBe('horizontal');
        expect(classLr.Losses).toHaveLength(0);
        const classLrExport = ExportMermaidClassDiagram(classLr.Document, { Format: 'mermaid', Strict: true });
        const classLrText = DecodeDiagramUtf8(classLrExport.Bytes);
        expect(classLrText).toContain('direction LR');
        await expect(mermaid.parse(classLrText)).resolves.toBeTruthy();
        expect(ImportMermaidClassDiagram(classLrText).Document.Direction).toBe('horizontal');

        const classRl = ImportMermaidClassDiagram('classDiagram\n    direction RL\n    class Alpha', { FileName: 'cls-rl.mmd' });
        expect(classRl.Document.Direction).toBe('horizontal');
        expect(classRl.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 2)).toBe(true);

        // F-4 exact repro: erDiagram honors direction TB/LR (and round-trips), diagnoses RL/BT with location
        const erTb = ImportMermaidErDiagram('erDiagram\n    direction TB\n    MEMBER ||--o{ ENTRY : submits', { FileName: 'er-tb.mmd' });
        expect(erTb.Document.Direction).toBe('vertical');
        expect(erTb.Losses).toHaveLength(0);
        const erTbExport = ExportMermaidErDiagram(erTb.Document, { Format: 'mermaid', Strict: true });
        const erTbText = DecodeDiagramUtf8(erTbExport.Bytes);
        expect(erTbText).toContain('direction TB');
        await expect(mermaid.parse(erTbText)).resolves.toBeTruthy();
        expect(ImportMermaidErDiagram(erTbText).Document.Direction).toBe('vertical');

        const erBt = ImportMermaidErDiagram('erDiagram\n    direction BT\n    MEMBER ||--o{ ENTRY : submits', { FileName: 'er-bt.mmd' });
        expect(erBt.Document.Direction).toBe('vertical');
        expect(erBt.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 2)).toBe(true);
    });

    it('Cycle 9 F-5: diagnoses disagreement between sequence event kind (call/return) and explicit LineStyle (dashed/solid) under Strict', () => {
        const makeSeqDoc = (kind: 'call' | 'return', lineStyle?: 'solid' | 'dashed'): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: `icf-seq-${kind}-${lineStyle ?? 'default'}`,
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'claire', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'Claire', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 220 }, Ports: [] },
                { ID: 'jury', PageID: 'p1', LayerID: 'l1', Kind: 'lifeline', Label: 'Jury', Position: { X: 280, Y: 40 }, Size: { Width: 140, Height: 220 }, Ports: [] },
            ],
            Edges: [
                {
                    ID: 'm1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'claire', TargetNodeID: 'jury',
                    Label: 'Decision', Routing: 'straight', ...(lineStyle ? { LineStyle: lineStyle } : {}), EndMarker: 'arrow',
                },
            ],
            SemanticModel: {
                Kind: 'sequence',
                Participants: ['claire', 'jury'],
                Events: [{ Kind: kind, EdgeID: 'm1' }],
            },
        });

        // Disagreement 1: 'return' event on explicit 'solid' edge -> MERMAID_RELATION_FLATTENED & Strict refuses
        const solidReturn = ExportMermaidSequenceDiagram(makeSeqDoc('return', 'solid'), { Format: 'mermaid' });
        expect(solidReturn.Losses.some((l) => l.Code === 'MERMAID_RELATION_FLATTENED' && l.ElementID === 'm1')).toBe(true);
        expect(() => ExportMermaidSequenceDiagram(makeSeqDoc('return', 'solid'), { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Disagreement 2: 'call' event on explicit 'dashed' edge -> MERMAID_RELATION_FLATTENED & Strict refuses
        const dashedCall = ExportMermaidSequenceDiagram(makeSeqDoc('call', 'dashed'), { Format: 'mermaid' });
        expect(dashedCall.Losses.some((l) => l.Code === 'MERMAID_RELATION_FLATTENED' && l.ElementID === 'm1')).toBe(true);
        expect(() => ExportMermaidSequenceDiagram(makeSeqDoc('call', 'dashed'), { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Matching styles succeed under Strict:true with zero losses and preserve Kind + LineStyle on re-import
        const okCall = ExportMermaidSequenceDiagram(makeSeqDoc('call', 'solid'), { Format: 'mermaid', Strict: true });
        expect(okCall.Losses).toHaveLength(0);
        const reCall = ImportMermaidSequenceDiagram(DecodeDiagramUtf8(okCall.Bytes));
        expect(reCall.Document.Edges[0]?.LineStyle).toBe('solid');
        if (reCall.Document.SemanticModel?.Kind === 'sequence') {
            expect(reCall.Document.SemanticModel.Events[0]).toMatchObject({ Kind: 'call' });
        }

        const okReturn = ExportMermaidSequenceDiagram(makeSeqDoc('return', 'dashed'), { Format: 'mermaid', Strict: true });
        expect(okReturn.Losses).toHaveLength(0);
        const reReturn = ImportMermaidSequenceDiagram(DecodeDiagramUtf8(okReturn.Bytes));
        expect(reReturn.Document.Edges[0]?.LineStyle).toBe('dashed');
        if (reReturn.Document.SemanticModel?.Kind === 'sequence') {
            expect(reReturn.Document.SemanticModel.Events[0]).toMatchObject({ Kind: 'return' });
        }
    });

    it('Cycle 10 F-4 & F-6: imports extended valid Mermaid 11 ER/sequence/class statements verified against real parser and emits MERMAID_LAYOUT_NOT_PRESERVED warning on export', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-4 ER: no spaces around operator, quoted entity names, and English word-based operators
        const erSrc = `erDiagram
    CUSTOMER||--o{ORDER : places
    "Order Item" ||--o{ "Product Line" : contains
    "Order Item" {
        string id PK
    }
    A one to many B : x
    C only one optionally to zero or more D : y`;
        await expect(mermaid.parse(erSrc)).resolves.toBeTruthy();
        const erRes = ImportMermaidErDiagram(erSrc, { FileName: 'er-f4.mmd' });
        expect(erRes.Document.Nodes.map((n) => n.ID)).toEqual(expect.arrayContaining(['CUSTOMER', 'ORDER', 'Order Item', 'Product Line', 'A', 'B', 'C', 'D']));
        expect(erRes.Document.Edges).toHaveLength(4);
        const wordEdge = erRes.Document.Edges.find((e) => e.Label === 'x')!;
        expect(wordEdge.SourceCardinality).toBe('one');
        expect(wordEdge.TargetCardinality).toBe('zero-or-many');
        expect(wordEdge.LineStyle).toBe('solid');
        const optWordEdge = erRes.Document.Edges.find((e) => e.Label === 'y')!;
        expect(optWordEdge.LineStyle).toBe('dashed');

        // F-4 Sequence: title: Foo, autonumber 10 5, critical/option, break, and spaced participant names
        const seqSrc = `sequenceDiagram
    title: ICF Tasting Sequence
    autonumber 10 5
    participant Order Service
    participant Billing Team as Billing
    Order Service->>Billing Team: Send
    Note right of Order Service: Verify
    critical Establish connection
        Order Service->>Billing Team: Connect
    option Network timeout
        Billing Team-->>Order Service: Retry
    end
    break When unavailable
        Order Service-->>Billing Team: Abort
    end`;
        await expect(mermaid.parse(seqSrc)).resolves.toBeTruthy();
        const seqRes = ImportMermaidSequenceDiagram(seqSrc, { FileName: 'seq-f4.mmd' });
        expect(seqRes.Document.Title).toBe('ICF Tasting Sequence');
        expect(seqRes.Document.Nodes.map((n) => n.ID)).toEqual(expect.arrayContaining(['Order Service', 'Billing Team']));
        expect(seqRes.Document.Edges).toHaveLength(4);
        expect(seqRes.Losses.some((l) => l.Code === 'MERMAID_SEQUENCE_AUTONUMBER_OMITTED' && l.Location?.Line === 3)).toBe(true);
        expect(seqRes.Losses.filter((l) => l.Code === 'MERMAID_SEQUENCE_FRAGMENT_FLATTENED' && typeof l.Location?.Line === 'number')).toHaveLength(3);

        // F-4 Class: namespace block, generic class B~T~, and note statements
        const classSrc = `classDiagram
    namespace N {
        class B~T~ {
            +T value
        }
    }
    B~T~ <|-- C
    note "hi"
    note for B "for B"`;
        await expect(mermaid.parse(classSrc)).resolves.toBeTruthy();
        const classRes = ImportMermaidClassDiagram(classSrc, { FileName: 'class-f4.mmd' });
        expect(classRes.Document.Nodes.map((n) => n.ID).sort()).toEqual(['B', 'C']);
        expect(classRes.Document.Edges).toHaveLength(1);
        expect(classRes.Losses.some((l) => l.Code === 'MERMAID_CLASS_NAMESPACE_FLATTENED' && l.Location?.Line === 2)).toBe(true);
        expect(classRes.Losses.filter((l) => l.Code === 'MERMAID_CLASS_GENERIC_FLATTENED')).toHaveLength(2);
        expect(classRes.Losses.filter((l) => l.Code === 'MERMAID_CLASS_NOTE_OMITTED')).toHaveLength(2);

        // Inline empty namespace shorthand is also handled cleanly with a located loss
        const inlineNsRes = ImportMermaidClassDiagram('classDiagram\n    namespace N { }\n    class A', { FileName: 'ns-inline.mmd' });
        expect(inlineNsRes.Document.Nodes.map((n) => n.ID)).toEqual(['A']);
        expect(inlineNsRes.Losses.some((l) => l.Code === 'MERMAID_CLASS_NAMESPACE_FLATTENED' && l.Location?.Line === 2)).toBe(true);

        // F-6: sequence, class, and ER exports emit MERMAID_LAYOUT_NOT_PRESERVED warning while Strict:true succeeds
        const seqOut = ExportMermaidSequenceDiagram(seqRes.Document, { Format: 'mermaid', Strict: true });
        expect(seqOut.Warnings.filter((w) => w.Code === 'MERMAID_LAYOUT_NOT_PRESERVED')).toHaveLength(1);

        const classOut = ExportMermaidClassDiagram(classRes.Document, { Format: 'mermaid', Strict: true });
        expect(classOut.Warnings.filter((w) => w.Code === 'MERMAID_LAYOUT_NOT_PRESERVED')).toHaveLength(1);

        const erOut = ExportMermaidErDiagram(erRes.Document, { Format: 'mermaid', Strict: true });
        expect(erOut.Warnings.filter((w) => w.Code === 'MERMAID_LAYOUT_NOT_PRESERVED')).toHaveLength(1);
    });
});
