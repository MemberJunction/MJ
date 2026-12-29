import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '../types.js';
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

    it('F-3: parses unspaced Mermaid links, semicolon header chains, inline labels, ampersand combinators, and :::class suffixes', () => {
        const unspaced = ImportMermaidFlowchart('flowchart TD\nA-->B\nA-->B[End]\nC---D');
        expect(unspaced.Document.Nodes.map((n) => n.ID).sort()).toEqual(['A', 'B', 'C', 'D']);
        expect(unspaced.Document.Nodes.find((n) => n.ID === 'B')?.Label).toBe('End');
        expect(unspaced.Document.Nodes.find((n) => n.ID === 'B')?.Kind).toBe('process');
        expect(unspaced.Document.Edges).toHaveLength(3);

        const semiHeader = ImportMermaidFlowchart('graph TD; A-->B; A-->C;');
        expect(semiHeader.Document.Nodes.map((n) => n.ID).sort()).toEqual(['A', 'B', 'C']);
        expect(semiHeader.Document.Edges).toHaveLength(2);

        const rich = ImportMermaidFlowchart(
            'flowchart LR\nA[Start]--verify-->B[Check]\nA--ok-->C\nD --o E --> F\nG & H --> I & J:::highlight\nK:::accent-box-->L',
        );
        expect(rich.Document.Edges.find((e) => e.SourceNodeID === 'A' && e.TargetNodeID === 'B')?.Label).toBe('verify');
        expect(rich.Document.Edges.find((e) => e.SourceNodeID === 'A' && e.TargetNodeID === 'C')?.Label).toBe('ok');
        expect(rich.Document.Edges.find((e) => e.SourceNodeID === 'D' && e.TargetNodeID === 'E')?.EndMarker).toBe('circle');
        expect(rich.Document.Edges.find((e) => e.SourceNodeID === 'E' && e.TargetNodeID === 'F')?.EndMarker).toBe('arrow');
        // G & H --> I & J creates 4 edges
        const comboEdges = rich.Document.Edges.filter((e) => (e.SourceNodeID === 'G' || e.SourceNodeID === 'H') && (e.TargetNodeID === 'I' || e.TargetNodeID === 'J'));
        expect(comboEdges).toHaveLength(4);
        expect(rich.Document.Edges.some((e) => e.SourceNodeID === 'K' && e.TargetNodeID === 'L')).toBe(true);
    });

    it('F-18: parses multi-line and single-line state notes cleanly and rejects unclosed state notes', () => {
        const multiNote = `stateDiagram
    [*] --> S1
    note right of S1
        Claire reviews blind scorecards
        before committee sign-off
    end note
    note left of S1 : Inline summary
    S1 --> [*]`;
        const imported = ImportMermaidStateDiagram(multiNote);
        expect(imported.Document.Nodes.some((n) => n.ID === 'S1')).toBe(true);
        expect(imported.Document.Edges).toHaveLength(2);
        expect(imported.Warnings.filter((w) => w.Code === 'MERMAID_STATE_NOTE_SKIPPED')).toHaveLength(2);

        const unclosedNote = 'stateDiagram\n    [*] --> S1\n    note right of S1\n        missing closer';
        expect(() => ImportMermaidStateDiagram(unclosedNote)).toThrow(/MERMAID_UNCLOSED_NOTE/);
    });

    it('F-10 & F-11: validates flowchart and state exports containing "&", ";", "#", "<", ">" with real Mermaid parser and enforces Strict/Losses', async () => {
        const mermaid = await loadRealMermaidParser();
        const flowDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-flow-special',
            Title: 'ICF Flow',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p1', Name: 'Hidden', Order: 1, Visible: false, Locked: false },
                { ID: 'l3', PageID: 'p2', Name: 'P2L1', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Annotations: [{ ID: 'a1', PageID: 'p1', LayerID: 'l1', Kind: 'sticky', Text: 'Note', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 40 } }],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Dues & renewal; #1 <5>', Position: { X: 0, Y: 0 }, Size: { Width: 180, Height: 60 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Approved "ICF" | Ready', Position: { X: 240, Y: 0 }, Size: { Width: 180, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'A & B; #2 <ok>', EndMarker: 'arrow' },
            ],
        };

        const flowOut = ExportMermaidFlowchart(flowDoc, { Format: 'mermaid' });
        const flowText = DecodeDiagramUtf8(flowOut.Bytes);
        await expect(mermaid.parse(flowText)).resolves.toBeTruthy();
        expect(flowOut.Losses.some((l) => l.Code === 'MERMAID_PAGE_OMITTED')).toBe(true);
        expect(flowOut.Losses.some((l) => l.Code === 'MERMAID_HIDDEN_LAYER_OMITTED')).toBe(true);
        expect(flowOut.Losses.some((l) => l.Code === 'MERMAID_ANNOTATION_OMITTED')).toBe(true);
        expect(() => ExportMermaidFlowchart(flowDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        const reFlow = ImportMermaidFlowchart(flowText);
        expect(reFlow.Document.Nodes.find((n) => n.ID === 'n1')?.Label).toBe('Dues & renewal; #1 <5>');
        expect(reFlow.Document.Edges[0]?.Label).toBe('A & B; #2 <ok>');

        const stateDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-special',
            Title: 'ICF State',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: 'Lane', Position: { X: 0, Y: 0 }, Size: { Width: 300, Height: 120 } }],
            Nodes: [
                { ID: 'S1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Dues & renewal; #1', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 50 }, Ports: [] },
                { ID: 'S2', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Done', Position: { X: 180, Y: 10 }, Size: { Width: 100, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'S1', TargetNodeID: 'S2', Label: 'Check & sign; #3 <10>' }],
            SemanticModel: { Kind: 'state', States: { S1: { Kind: 'state' }, S2: { Kind: 'state' } }, Transitions: ['t1'] },
        };
        const stateOut = ExportMermaidStateDiagram(stateDoc, { Format: 'mermaid' });
        const stateText = DecodeDiagramUtf8(stateOut.Bytes);
        await expect(mermaid.parse(stateText)).resolves.toBeTruthy();
        expect(stateOut.Losses.some((l) => l.Code === 'MERMAID_GROUP_OMITTED')).toBe(true);
        expect(() => ExportMermaidStateDiagram(stateDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        const reState = ImportMermaidStateDiagram(stateText);
        expect(reState.Document.Edges[0]?.Label).toBe('Check & sign; #3 <10>');
    });
});
