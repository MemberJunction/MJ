import { describe, expect, it } from 'vitest';
import {
    DecodeDiagramUtf8,
    ExportMermaidClassDiagram,
    ExportMermaidErDiagram,
    ExportMermaidSequenceDiagram,
    ImportMermaidClassDiagram,
    ImportMermaidErDiagram,
    ImportMermaidSequenceDiagram,
} from '../formats/index.js';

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
});
