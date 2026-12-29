import { describe, expect, it } from 'vitest';
import {
    DecodeDiagramUtf8,
    ExportMermaidFlowchart,
    ExportMermaidStateDiagram,
    GuardMermaidProgress,
    ImportMermaidFlowchart,
    ImportMermaidStateDiagram,
    ScanMermaidLines,
    TokenizeMermaidLine,
} from '../formats/index.js';

describe('PR1-S14: ReDoS-safe Mermaid lexer, flowchart, and state dialects', () => {
    it('round-trips Mermaid flowchart with nested subgraphs, direction, shapes, and escaped accented labels', () => {
        const source = `flowchart TD
    subgraph intake["ICF Intake — Claire Dubois"]
        direction LR
        start(["Flight Received"]) --> check{"Scores Complete?"}
        check -->|"Ready & \"Signed\" | OK"| jury[["Jury Panel"]]
    end
    jury -.->|"Hold (Comté)"| archive[("ICF Archive")]`;

        const imported = ImportMermaidFlowchart(source, { FileName: 'icf-cup.mmd' });
        expect(imported.Format).toBe('mermaid');
        expect(imported.Document.Direction).toBe('vertical');
        expect(imported.Document.Groups).toHaveLength(1);
        expect(imported.Document.Nodes).toHaveLength(4);
        expect(imported.Document.Edges).toHaveLength(3);
        expect(imported.Document.SemanticModel).toEqual({
            Kind: 'flowchart',
            Directions: { intake: 'LR' },
        });
        expect(imported.Document.Nodes.find((n) => n.ID === 'start')?.Kind).toBe('start-end');
        expect(imported.Document.Nodes.find((n) => n.ID === 'check')?.Kind).toBe('decision');
        expect(imported.Document.Nodes.find((n) => n.ID === 'jury')?.Kind).toBe('subprocess');
        expect(imported.Document.Nodes.find((n) => n.ID === 'archive')?.Kind).toBe('database');

        const exported = ExportMermaidFlowchart(imported.Document, { Format: 'mermaid' });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('subgraph intake["ICF Intake — Claire Dubois"]');
        expect(emitted).toContain('direction LR');
        expect(emitted).toContain('-.->');

        const reimported = ImportMermaidFlowchart(emitted);
        expect(reimported.Document.Nodes).toHaveLength(4);
        expect(reimported.Document.Edges).toHaveLength(3);
        expect(reimported.Document.Groups).toHaveLength(1);
    });

    it('round-trips Mermaid stateDiagram with composite states, start/end, choice, and labeled transitions', () => {
        const source = `stateDiagram
    [*] --> Intake
    state "Committee Review" as Review {
        [*] --> Provenance
        state decide <<choice>>
        Provenance --> decide : Evidence Logged
        decide --> Approved : Complete
        decide --> Returned : Missing Proof
    }
    Intake --> Review : Submit Motion
    Review --> [*]`;

        const imported = ImportMermaidStateDiagram(source, { FileName: 'icf-motion.mmd' });
        expect(imported.Document.SemanticModel?.Kind).toBe('state');
        if (imported.Document.SemanticModel?.Kind === 'state') {
            expect(imported.Document.SemanticModel.States['Review']?.Kind).toBe('composite');
            expect(imported.Document.SemanticModel.States['Provenance']?.ParentID).toBe('Review');
            expect(imported.Document.SemanticModel.States['decide']?.Kind).toBe('choice');
            expect(imported.Document.SemanticModel.Transitions.length).toBe(7);
        }

        const exported = ExportMermaidStateDiagram(imported.Document, { Format: 'mermaid' });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        expect(emitted).toContain('stateDiagram');
        expect(emitted).toContain('state decide <<choice>>');
        expect(emitted).toContain('state "Committee Review" as Review {');

        const reimported = ImportMermaidStateDiagram(emitted);
        expect(reimported.Document.Nodes.length).toBe(imported.Document.Nodes.length);
        expect(reimported.Document.Edges.length).toBe(imported.Document.Edges.length);
    });

    it('rejects directives, click/href callbacks, active HTML/JS, excessive nesting, and non-advancing tokens', () => {
        expect(() =>
            ImportMermaidFlowchart('%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\nA --> B'),
        ).toThrow(/MERMAID_DIRECTIVE_FORBIDDEN/);

        expect(() =>
            ImportMermaidFlowchart('flowchart LR\nA["ICF"] --> B\nclick A callback "doEvil"'),
        ).toThrow(/MERMAID_CALLBACK_FORBIDDEN/);

        expect(() =>
            ImportMermaidFlowchart('flowchart LR\nA["<script>alert(1)</script>"] --> B'),
        ).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);

        expect(() =>
            ImportMermaidFlowchart('flowchart LR\nA["<img src=x onerror=alert(1)>"] --> B'),
        ).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);

        expect(() =>
            ImportMermaidFlowchart('flowchart LR\nA["javascript:alert(1)"] --> B'),
        ).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);

        // Deep subgraph nesting beyond cap
        const deep = [
            'flowchart TD',
            ...Array.from({ length: 12 }, (_, i) => `subgraph g${i}`),
            'A --> B',
            ...Array.from({ length: 12 }, () => 'end'),
        ].join('\n');
        expect(() =>
            ImportMermaidFlowchart(deep, { Limits: { MermaidMaxNestingDepth: 8 } }),
        ).toThrow(/MERMAID_NESTING_LIMIT_EXCEEDED/);

        // Explicit non-advancing token guard
        expect(() => GuardMermaidProgress(5, 5, { Line: 1, Column: 6 })).toThrow(/MERMAID_NON_ADVANCING_TOKEN/);

        // Linear-time tokenizer tracks positions accurately
        const { Lines } = ScanMermaidLines('flowchart LR\n  A["Claire"] --> B');
        const tokens = TokenizeMermaidLine(Lines[1]!, 'test.mmd');
        expect(tokens[0]?.Value).toBe('A');
        expect(tokens[0]?.Location.Line).toBe(2);
        expect(tokens[0]?.Location.Column).toBe(3);
    });
});
