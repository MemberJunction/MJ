import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument, type DiagramEdge, type DiagramShapeKind } from '../types.js';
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

    it('Cycle 3 F-4: handles flowchart edges targeting subgraphs (before or after declaration) and authored IDs matching generated IDs', () => {
        const afterSub = ImportMermaidFlowchart(`flowchart TD
    subgraph one
        A --> B
    end
    C --> one`);
        expect(afterSub.Document.Groups.map((g) => g.ID)).toEqual(['one']);
        expect(afterSub.Document.Nodes.map((n) => n.ID).sort()).toEqual(['A', 'B', 'C']);
        expect(afterSub.Document.Edges).toHaveLength(1);
        expect(afterSub.Losses.some((l) => l.Code === 'MERMAID_SUBGRAPH_EDGE_OMITTED')).toBe(true);

        const beforeSub = ImportMermaidFlowchart(`flowchart TD
    C --> one
    subgraph one
        A --> B
    end`);
        expect(beforeSub.Document.Groups.map((g) => g.ID)).toEqual(['one']);
        expect(beforeSub.Document.Nodes.map((n) => n.ID).sort()).toEqual(['A', 'B', 'C']);
        expect(beforeSub.Document.Edges).toHaveLength(1);
        expect(beforeSub.Losses.some((l) => l.Code === 'MERMAID_SUBGRAPH_EDGE_OMITTED')).toBe(true);

        const collidingFlow = ImportMermaidFlowchart('flowchart LR\n    edge-1 --> page-1\n    layer-1 --> edge-1');
        expect(collidingFlow.Document.Nodes.map((n) => n.ID).sort()).toEqual(['edge-1', 'layer-1', 'page-1']);
        expect(collidingFlow.Document.Edges).toHaveLength(2);

        const collidingState = ImportMermaidStateDiagram('stateDiagram\n    [*] --> start-1\n    transition-1 --> page-1\n    layer-1 --> end-1\n    end-1 --> [*]');
        expect(collidingState.Document.Nodes.some((n) => n.ID === 'transition-1')).toBe(true);
        expect(collidingState.Document.Nodes.some((n) => n.ID === 'page-1')).toBe(true);
        expect(collidingState.Document.Nodes.some((n) => n.ID === 'start-1')).toBe(true);
        expect(collidingState.Document.Nodes.some((n) => n.ID === 'end-1')).toBe(true);
        expect(collidingState.Document.Edges).toHaveLength(4);
    });

    it('Cycle 3 F-6 & F-7: preserves isolated states and composite parent membership on round trip, reports pseudostate losses, and handles <<fork>>/<<join>>/invalid stereotypes', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-6: isolated state + composite child referenced by root transition preserve exact IDs and ParentIDs
        const stateSrc = `stateDiagram
    state Active {
        state Running
    }
    Running --> Done
    state Lonely`;
        const imported = ImportMermaidStateDiagram(stateSrc);
        const exported = ExportMermaidStateDiagram(imported.Document, { Format: 'mermaid', Strict: true });
        const emitted = DecodeDiagramUtf8(exported.Bytes);
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();

        const reimported = ImportMermaidStateDiagram(emitted);
        expect(reimported.Document.Nodes.map((n) => n.ID).sort()).toEqual(imported.Document.Nodes.map((n) => n.ID).sort());
        expect(reimported.Document.SemanticModel?.Kind).toBe('state');
        if (imported.Document.SemanticModel?.Kind === 'state' && reimported.Document.SemanticModel?.Kind === 'state') {
            expect(reimported.Document.SemanticModel.States['Running']?.ParentID).toBe('Active');
            expect(reimported.Document.SemanticModel.States['Lonely']?.ParentID).toBeUndefined();
            expect(reimported.Document.SemanticModel.States).toEqual(imported.Document.SemanticModel.States);
        }

        // F-6: isolated start/end pseudostate and custom-labeled start pseudostate report losses and fail Strict:true
        const pseudoLossDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-pseudo-loss',
            Title: 'Pseudo Loss',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 's-conn', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Custom Begin', Position: { X: 0, Y: 0 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                { ID: 's-iso', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 100 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                { ID: 'Review', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review', Position: { X: 160, Y: 0 }, Size: { Width: 140, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's-conn', TargetNodeID: 'Review' }],
            SemanticModel: {
                Kind: 'state',
                States: { 's-conn': { Kind: 'start' }, 's-iso': { Kind: 'start' }, Review: { Kind: 'state' } },
                Transitions: ['t1'],
            },
        };
        const pseudoOut = ExportMermaidStateDiagram(pseudoLossDoc, { Format: 'mermaid' });
        expect(pseudoOut.Losses.some((l) => l.Code === 'MERMAID_ISOLATED_PSEUDOSTATE_OMITTED')).toBe(true);
        expect(pseudoOut.Losses.some((l) => l.Code === 'MERMAID_PSEUDOSTATE_LABEL_OMITTED')).toBe(true);
        expect(() => ExportMermaidStateDiagram(pseudoLossDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-7: <<fork>> and <<join>> import cleanly with losses and no bogus extra node; invalid stereotypes/IDs fail closed
        const forkJoinSrc = `stateDiagram-v2
    state fork_state <<fork>>
    state join_state <<join>>
    [*] --> fork_state
    fork_state --> A
    fork_state --> B
    A --> join_state
    B --> join_state
    join_state --> [*]`;
        await expect(mermaid.parse(forkJoinSrc)).resolves.toBeTruthy();
        const forkRes = ImportMermaidStateDiagram(forkJoinSrc);
        expect(forkRes.Document.Nodes.some((n) => n.ID.includes('<<'))).toBe(false);
        expect(forkRes.Document.Nodes.filter((n) => n.ID === 'fork_state')).toHaveLength(1);
        expect(forkRes.Document.Nodes.filter((n) => n.ID === 'join_state')).toHaveLength(1);
        expect(forkRes.Losses.filter((l) => l.Code === 'MERMAID_STATE_STEREOTYPE_FLATTENED')).toHaveLength(2);

        expect(() => ImportMermaidStateDiagram('stateDiagram\n    state bad_node <<mystery>>')).toThrow(/MERMAID_UNKNOWN_STATE_STEREOTYPE/);
        expect(() => ImportMermaidStateDiagram('stateDiagram\n    state bad_node <<fork')).toThrow(/MERMAID_UNKNOWN_STATE_STEREOTYPE/);
        expect(() => ImportMermaidStateDiagram('stateDiagram\n    state two words')).toThrow(/MERMAID_INVALID_STATE_ID/);
        expect(() => ImportMermaidStateDiagram('stateDiagram\n    state bad<id>')).toThrow(/MERMAID_INVALID_STATE_ID/);
    });

    it('Cycle 4 F-1: charges subgraph "&" fan-out pairs against ELEMENT_LIMIT_EXCEEDED and dedupes subgraph-edge losses', () => {
        const side2k = Array.from({ length: 2_000 }, () => 's').join('&');
        const bomb2k = `flowchart TD\n    subgraph s\n        a\n    end\n    ${side2k}-->${side2k}`;
        const t0 = performance.now();
        expect(() => ImportMermaidFlowchart(bomb2k)).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
        expect(performance.now() - t0).toBeLessThan(500);

        const side8k = Array.from({ length: 8_000 }, () => 's').join('&');
        const bomb8k = `flowchart TD\n    subgraph s\n        a\n    end\n    ${side8k}-->${side8k}`;
        const t1 = performance.now();
        expect(() => ImportMermaidFlowchart(bomb8k)).toThrow(/ELEMENT_LIMIT_EXCEEDED/);
        expect(performance.now() - t1).toBeLessThan(500);

        // Small subgraph fan-out under budget dedupes identical loss entries
        const smallFan = ImportMermaidFlowchart('flowchart TD\n    subgraph s\n        a\n    end\n    s&s&s --> s&s&s');
        expect(smallFan.Losses.filter((l) => l.Code === 'MERMAID_SUBGRAPH_EDGE_OMITTED')).toHaveLength(1);
    });

    it('Cycle 4 F-3: bounds Dagre layout complexity on dense graphs and long chains, never leaks RangeError, and honors Signal inside parsers', () => {
        // 1. Dense graph: 300 nodes / 1,500 edges completes quickly with MERMAID_LAYOUT_SIMPLIFIED warning
        const denseLines = ['flowchart TD'];
        for (let i = 0; i < 300; i++) {
            for (let k = 1; k <= 5; k++) {
                denseLines.push(`    n${i} --> n${(i + k) % 300}`);
            }
        }
        const tDense = performance.now();
        const denseRes = ImportMermaidFlowchart(denseLines.join('\n'));
        expect(performance.now() - tDense).toBeLessThan(2000);
        expect(denseRes.Document.Nodes).toHaveLength(300);
        expect(denseRes.Document.Edges).toHaveLength(1500);
        expect(denseRes.Warnings.some((w) => w.Code === 'MERMAID_LAYOUT_SIMPLIFIED')).toBe(true);

        // 2. 2,500-node chain in flowchart and stateDiagram never overflows Dagre call stack
        const flowChain = ['flowchart LR'];
        const stateChain = ['stateDiagram'];
        for (let i = 0; i < 2_499; i++) {
            flowChain.push(`    c${i} --> c${i + 1}`);
            stateChain.push(`    s${i} --> s${i + 1}`);
        }
        const tFlowChain = performance.now();
        const flowChainRes = ImportMermaidFlowchart(flowChain.join('\n'));
        expect(performance.now() - tFlowChain).toBeLessThan(2000);
        expect(flowChainRes.Document.Nodes).toHaveLength(2_500);
        expect(flowChainRes.Warnings.some((w) => w.Code === 'MERMAID_LAYOUT_SIMPLIFIED')).toBe(true);
        expect(flowChainRes.Document.Nodes.every((n) => Number.isFinite(n.Position.X) && Number.isFinite(n.Position.Y))).toBe(true);

        const tStateChain = performance.now();
        const stateChainRes = ImportMermaidStateDiagram(stateChain.join('\n'));
        expect(performance.now() - tStateChain).toBeLessThan(2000);
        expect(stateChainRes.Document.Nodes).toHaveLength(2_500);
        expect(stateChainRes.Warnings.some((w) => w.Code === 'MERMAID_LAYOUT_SIMPLIFIED')).toBe(true);

        // 3. Abort signal checked inside parser loop after ScanMermaidLines completes
        let checks = 0;
        const flipAfterScan = { get aborted(): boolean { return ++checks > 10; } };
        expect(() => ImportMermaidFlowchart('flowchart TD\nA-->B\nB-->C\nC-->D\nD-->E', { Signal: flipAfterScan })).toThrow(/ABORTED/);
        checks = 0;
        expect(() => ImportMermaidStateDiagram('stateDiagram\nA-->B\nB-->C\nC-->D\nD-->E', { Signal: flipAfterScan })).toThrow(/ABORTED/);
    });

    it('Cycle 4 F-10: preserves existing state display labels when redeclaring a state as composite or <<choice>>', () => {
        const src = `stateDiagram
    state "Open Case" as s1
    state s1 {
        [*] --> Draft
    }
    state "Review step" as c1
    state c1 <<choice>>
    s1 --> c1
    c1 --> [*]`;
        const imported = ImportMermaidStateDiagram(src);
        expect(imported.Document.Nodes.find((n) => n.ID === 's1')?.Label).toBe('Open Case');
        expect(imported.Document.Nodes.find((n) => n.ID === 'c1')?.Label).toBe('Review step');
        expect(imported.Document.Nodes.find((n) => n.ID === 'c1')?.Kind).toBe('decision');
    });

    it('Cycle 4 F-11 & F-4: reverses start-only flowchart arrows, reports loss for unrepresentable marker pairs, and blocks active content on export', async () => {
        const mermaid = await loadRealMermaidParser();
        const makeFlow = (edgeOverride: Partial<DiagramDocument['Edges'][number]>, labelA = 'Intake'): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-flow-markers',
            Title: 'ICF Flow Markers',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: labelA, Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 50 }, Ports: [] },
                { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Review', Position: { X: 200, Y: 0 }, Size: { Width: 140, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', ...edgeOverride }],
        });

        // Start-only arrow reverses cleanly to n2 --> n1 (preserving direction instead of '---')
        const startOnlyOut = ExportMermaidFlowchart(makeFlow({ StartMarker: 'arrow', EndMarker: 'none', Label: 'Back' }), { Format: 'mermaid', Strict: true });
        const startOnlyText = DecodeDiagramUtf8(startOnlyOut.Bytes);
        expect(startOnlyText).toContain('n2 -->|"Back"| n1');
        expect(startOnlyText).not.toContain('---');
        await expect(mermaid.parse(startOnlyText)).resolves.toBeTruthy();

        // StartMarker 'arrow' + EndMarker 'circle' cannot be represented -> MERMAID_RELATION_FLATTENED and Strict rejects
        const mixedMarkers = makeFlow({ StartMarker: 'arrow', EndMarker: 'circle' });
        const mixedOut = ExportMermaidFlowchart(mixedMarkers, { Format: 'mermaid' });
        expect(mixedOut.Losses.some((l) => l.Code === 'MERMAID_RELATION_FLATTENED')).toBe(true);
        expect(() => ExportMermaidFlowchart(mixedMarkers, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Dashed circle also loses line style
        const dashedCircle = makeFlow({ StartMarker: 'none', EndMarker: 'circle', LineStyle: 'dashed' });
        expect(() => ExportMermaidFlowchart(dashedCircle, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-4: Active content in exported flowchart or state labels is rejected by ValidateMermaidLineSafety
        expect(() => ExportMermaidFlowchart(makeFlow({}, 'javascript:alert(1)'), { Format: 'mermaid' })).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);
        expect(() => ExportMermaidStateDiagram(makeFlow({}, '%%{init:{"securityLevel":"loose"}}%%'), { Format: 'mermaid' })).toThrow(/MERMAID_DIRECTIVE_FORBIDDEN/);
    });

    it('F-3: round-trips trailing backslashes in flowchart and stateDiagram under Strict and validates with real Mermaid parser', async () => {
        const mermaid = await loadRealMermaidParser();
        const pathLabel = 'C:\\Forms\\';

        // 1. Flowchart (process + manual-operation + subgraph + edge all ending in backslash)
        const flowDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-flow-bs',
            Title: 'ICF Backslash Flow',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'group', Label: pathLabel, Position: { X: 0, Y: 0 }, Size: { Width: 400, Height: 160 } }],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: pathLabel, Position: { X: 10, Y: 20 }, Size: { Width: 150, Height: 50 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'manual-operation', Label: pathLabel, Position: { X: 220, Y: 20 }, Size: { Width: 150, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b', Label: pathLabel, EndMarker: 'arrow' }],
        };
        const flowOut = ExportMermaidFlowchart(flowDoc, { Format: 'mermaid', Strict: true });
        const flowText = DecodeDiagramUtf8(flowOut.Bytes);
        await expect(mermaid.parse(flowText)).resolves.toBeTruthy();
        const flowRe = ImportMermaidFlowchart(flowText);
        expect(flowRe.Document.Groups[0]?.Label).toBe(pathLabel);
        expect(flowRe.Document.Nodes.find((n) => n.ID === 'a')?.Label).toBe(pathLabel);
        expect(flowRe.Document.Nodes.find((n) => n.ID === 'b')?.Label).toBe(pathLabel);
        expect(flowRe.Document.Edges[0]?.Label).toBe(pathLabel);

        // Raw hand-authored flowchart label ending in backslash also imports cleanly
        const rawFlow = ImportMermaidFlowchart('flowchart LR\n    a["C:\\Forms\\"] -->|"Dir\\"| b["ok"]');
        expect(rawFlow.Document.Nodes.find((n) => n.ID === 'a')?.Label).toBe(pathLabel);
        expect(rawFlow.Document.Edges[0]?.Label).toBe('Dir\\');

        // 2. State diagram (state label + composite label + transition label ending in backslash)
        const stateDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-bs',
            Title: 'ICF Backslash State',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 's1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: pathLabel, Position: { X: 0, Y: 0 }, Size: { Width: 150, Height: 50 }, Ports: [] },
                { ID: 's2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Done', Position: { X: 200, Y: 0 }, Size: { Width: 120, Height: 50 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's1', TargetNodeID: 's2', Label: pathLabel }],
            SemanticModel: { Kind: 'state', States: { s1: { Kind: 'state' }, s2: { Kind: 'state' } }, Transitions: ['t1'] },
        };
        const stateOut = ExportMermaidStateDiagram(stateDoc, { Format: 'mermaid', Strict: true });
        const stateText = DecodeDiagramUtf8(stateOut.Bytes);
        await expect(mermaid.parse(stateText)).resolves.toBeTruthy();
        const stateRe = ImportMermaidStateDiagram(stateText);
        expect(stateRe.Document.Nodes.find((n) => n.ID === 's1')?.Label).toBe(pathLabel);
        expect(stateRe.Document.Edges[0]?.Label).toBe(pathLabel);

        // Raw hand-authored state label ending in backslash also imports cleanly
        const rawState = ImportMermaidStateDiagram('stateDiagram\n    state "C:\\Forms\\" as s1\n    s1 --> s2');
        expect(rawState.Document.Nodes.find((n) => n.ID === 's1')?.Label).toBe(pathLabel);
    });

    it('F-6 & F-7: enforces statement budget on 1,000,000 semicolon statements without RangeError and rejects reserved identifiers with located DiagramFormatError', () => {
        // F-6 exact repro: 'flowchart LR' + 1,000,000 'A;' statements (2,000,013 bytes)
        const stmtBomb = `flowchart LR\n${'A;'.repeat(1_000_000)}`;
        let stmtErr: unknown;
        const t0 = performance.now();
        try { ImportMermaidFlowchart(stmtBomb); } catch (e) { stmtErr = e; }
        expect(performance.now() - t0).toBeLessThan(1500);
        expect((stmtErr as { name?: string }).name).toBe('DiagramFormatError');
        expect((stmtErr as { Code?: string }).Code).toBe('MERMAID_STATEMENT_LIMIT_EXCEEDED');

        // F-7: reserved JS prototype identifiers fail with located DiagramFormatError
        for (const [fn, src] of [
            [ImportMermaidFlowchart, 'flowchart LR\n    __proto__ --> B'],
            [ImportMermaidFlowchart, 'flowchart LR\n    subgraph constructor\n        A\n    end'],
            [ImportMermaidStateDiagram, 'stateDiagram\n    [*] --> prototype'],
        ] as const) {
            let err: unknown;
            try { fn(src); } catch (e) { err = e; }
            expect((err as { name?: string }).name).toBe('DiagramFormatError');
            expect((err as { Code?: string }).Code).toBe('MERMAID_FORBIDDEN_IDENTIFIER');
            expect((err as { Format?: string }).Format).toBe('mermaid');
            expect((err as { Location?: { Line?: number } }).Location?.Line).toBe(2);
        }
    });

    it('Cycle 6 F-2: table-driven fidelity matrix over every node kind, group kind, and edge property for flowchart and stateDiagram', () => {
        const allKinds: readonly DiagramShapeKind[] = [
            'process', 'decision', 'start-end', 'database', 'note', 'swimlane', 'group',
            'subprocess', 'data', 'document', 'actor', 'manual-operation', 'sticky',
            'callout', 'page-reference', 'lifeline', 'table', 'card', 'custom',
        ];
        const baseDoc = (nodes: DiagramDocument['Nodes'], edges: DiagramDocument['Edges'] = [], groups: DiagramDocument['Groups'] = [], twoPages = false): DiagramDocument => ({
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-f2-matrix',
            Pages: twoPages ? [{ ID: 'p1', Name: 'P1', Order: 0 }, { ID: 'p2', Name: 'P2', Order: 1 }] : [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: twoPages
                ? [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }, { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false }]
                : [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: groups,
            Nodes: nodes,
            Edges: edges,
        });

        // 1. Every node kind in flowchart: round-trips Kind or reports MERMAID_NODE_KIND_LOST and fails Strict:true
        for (const kind of allKinds) {
            const doc = baseDoc(
                [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: `Node ${kind}`, Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
                [], [], kind === 'page-reference',
            );
            const exp = ExportMermaidFlowchart(doc, { Format: 'mermaid' });
            if (exp.Losses.length === 0) {
                const strictExp = ExportMermaidFlowchart(doc, { Format: 'mermaid', Strict: true });
                const re = ImportMermaidFlowchart(strictExp.Bytes);
                expect(re.Document.Nodes[0]?.Kind).toBe(kind);
            } else {
                expect(() => ExportMermaidFlowchart(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }

        // 2. Swimlane group in flowchart reports MERMAID_GROUP_KIND_LOST and fails Strict:true
        const laneFlow = baseDoc(
            [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Kind: 'process', Label: 'Task', Position: { X: 20, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [] }],
            [],
            [{ ID: 'g1', PageID: 'p1', LayerID: 'l1', Kind: 'swimlane', Label: 'ICF Lane', Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 140 } }],
        );
        expect(ExportMermaidFlowchart(laneFlow, { Format: 'mermaid' }).Losses.some((l) => l.Code === 'MERMAID_GROUP_KIND_LOST')).toBe(true);
        expect(() => ExportMermaidFlowchart(laneFlow, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // 3. Every node kind in stateDiagram: round-trips Kind or reports loss and fails Strict:true
        for (const kind of allKinds) {
            const nodes: DiagramDocument['Nodes'] = kind === 'start-end'
                ? [
                    { ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                    { ID: 'n2', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Step', Position: { X: 160, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] },
                ]
                : [{ ID: 'n1', PageID: 'p1', LayerID: 'l1', Kind: kind, ...(kind === 'page-reference' ? { TargetPageID: 'p2' } : {}), ...(kind === 'card' ? { Card: { Kind: 'EntityView' as const, ViewID: 'v1', EntityName: 'ICF Renewals', Display: 'kpi' as const } } : {}), Label: kind === 'decision' ? 'n1' : `State ${kind}`, Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] }];
            const edges: DiagramDocument['Edges'] = kind === 'start-end'
                ? [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'n1', TargetNodeID: 'n2', EndMarker: 'arrow' }]
                : [];
            const doc = baseDoc(nodes, edges, [], kind === 'page-reference');
            const exp = ExportMermaidStateDiagram(doc, { Format: 'mermaid' });
            if (exp.Losses.length === 0) {
                const strictExp = ExportMermaidStateDiagram(doc, { Format: 'mermaid', Strict: true });
                const re = ImportMermaidStateDiagram(strictExp.Bytes);
                expect(re.Document.Nodes.some((n) => n.Kind === kind)).toBe(true);
            } else {
                expect(() => ExportMermaidStateDiagram(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            }
        }

        // 4. Dropped edge properties fail Strict:true in both flowchart and stateDiagram
        const edgeCases: ReadonlyArray<Partial<DiagramEdge>> = [
            { Color: '#0076b6' },
            { StrokeWidth: 4 },
            { Waypoints: [{ X: 120, Y: 80 }] },
            { Routing: 'curved' },
            { Routing: 'straight' },
            { SourceSide: 'right' },
            { TargetSide: 'left' },
            { SourcePortID: 'p1' },
            { TargetPortID: 'p2' },
        ];
        for (const edgePatch of edgeCases) {
            const doc = baseDoc(
                [
                    { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 50 }, Ports: edgePatch.SourcePortID ? [{ ID: 'p1', Direction: 'output', Side: 'right' }] : [] },
                    { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'B', Position: { X: 200, Y: 0 }, Size: { Width: 120, Height: 50 }, Ports: edgePatch.TargetPortID ? [{ ID: 'p2', Direction: 'input', Side: 'left' }] : [] },
                ],
                [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b', EndMarker: 'arrow', ...edgePatch }],
            );
            expect(() => ExportMermaidFlowchart(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
            expect(() => ExportMermaidStateDiagram(doc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
        }
    });

    it('Cycle 6 F-11: round-trips benign "Learn JavaScript: basics" labels in flowchart and stateDiagram while still blocking real active link positions', async () => {
        const mermaid = await loadRealMermaidParser();
        const label = 'Learn JavaScript: basics';

        // Flowchart export & import round-trip under Strict:true
        const flowDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-js-flow',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: label, Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 60 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'JavaScript: The Good Parts', Position: { X: 220, Y: 0 }, Size: { Width: 180, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'b', Label: label, EndMarker: 'arrow' }],
        };
        const flowOut = ExportMermaidFlowchart(flowDoc, { Format: 'mermaid', Strict: true });
        const flowText = DecodeDiagramUtf8(flowOut.Bytes);
        await expect(mermaid.parse(flowText)).resolves.toBeTruthy();
        const flowRe = ImportMermaidFlowchart(flowText);
        expect(flowRe.Document.Nodes.find((n) => n.ID === 'a')?.Label).toBe(label);
        expect(flowRe.Document.Nodes.find((n) => n.ID === 'b')?.Label).toBe('JavaScript: The Good Parts');
        expect(flowRe.Document.Edges[0]?.Label).toBe(label);

        // State diagram export & import round-trip under Strict:true
        const stateDoc: DiagramDocument = {
            ...flowDoc,
            ID: 'icf-js-state',
            SemanticModel: { Kind: 'state', States: { a: { Kind: 'state' }, b: { Kind: 'state' } }, Transitions: ['e1'] },
        };
        const stateOut = ExportMermaidStateDiagram(stateDoc, { Format: 'mermaid', Strict: true });
        const stateText = DecodeDiagramUtf8(stateOut.Bytes);
        await expect(mermaid.parse(stateText)).resolves.toBeTruthy();
        const stateRe = ImportMermaidStateDiagram(stateText);
        expect(stateRe.Document.Nodes.find((n) => n.ID === 'a')?.Label).toBe(label);
        expect(stateRe.Document.Edges[0]?.Label).toBe(label);

        // Real link/URL active positions remain blocked even with whitespace after the colon
        expect(() => ImportMermaidFlowchart('flowchart LR\n    A["<a href=\\"javascript: alert(1)\\">x</a>"] --> B')).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);
        expect(() => ImportMermaidFlowchart('flowchart LR\n    A["[click](javascript: alert(1))"] --> B')).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);
        expect(() => ImportMermaidFlowchart('flowchart LR\n    click A "javascript: alert(1)"')).toThrow(/MERMAID_CALLBACK_FORBIDDEN/);
    });

    it('Cycle 7 F-3 & F-11: scans 640 KB repeated benign "javascript: " in linear time and merges state [*] pseudostates per scope and kind', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-3 exact repro: ~640 KB flowchart label of repeated 'javascript: ' completes in linear time
        const repeatedJs = 'javascript: '.repeat(53_000);
        const t0 = performance.now();
        const jsRes = ImportMermaidFlowchart(`flowchart LR\n    A["${repeatedJs}"] --> B`);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(jsRes.Document.Nodes).toHaveLength(2);

        // Active HTML tag after many benign occurrences is still caught in linear time
        expect(() =>
            ImportMermaidFlowchart(`flowchart LR\n    A["${'javascript: '.repeat(10_000)}<a href=\\"javascript: alert(1)\\">x</a>"] --> B`),
        ).toThrow(/MERMAID_ACTIVE_CONTENT_FORBIDDEN/);

        // F-11 exact repro: one start node -> A & B, and A & B -> one end node (root + composite) round-trip under Strict:true without duplicating pseudostates
        const multiPseudoDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-multi-pseudo',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'start-root', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                { ID: 'end-root', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'End', Position: { X: 400, Y: 0 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                { ID: 'A', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'A', Position: { X: 140, Y: 0 }, Size: { Width: 140, Height: 60 }, Ports: [] },
                { ID: 'B', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'B', Position: { X: 140, Y: 100 }, Size: { Width: 140, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'start-root', TargetNodeID: 'A', EndMarker: 'arrow' },
                { ID: 't2', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'start-root', TargetNodeID: 'B', EndMarker: 'arrow' },
                { ID: 't3', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'A', TargetNodeID: 'end-root', EndMarker: 'arrow' },
                { ID: 't4', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'B', TargetNodeID: 'end-root', EndMarker: 'arrow' },
            ],
            SemanticModel: {
                Kind: 'state',
                States: {
                    'start-root': { Kind: 'start' },
                    'end-root': { Kind: 'end' },
                    A: { Kind: 'state' },
                    B: { Kind: 'state' },
                },
                Transitions: ['t1', 't2', 't3', 't4'],
            },
        };
        const strictOut = ExportMermaidStateDiagram(multiPseudoDoc, { Format: 'mermaid', Strict: true });
        expect(strictOut.Losses).toHaveLength(0);
        const emitted = DecodeDiagramUtf8(strictOut.Bytes);
        await expect(mermaid.parse(emitted)).resolves.toBeTruthy();
        const reimported = ImportMermaidStateDiagram(emitted);
        expect(reimported.Document.Nodes).toHaveLength(4);
        expect(reimported.Document.Edges).toHaveLength(4);
        if (reimported.Document.SemanticModel?.Kind === 'state') {
            const starts = Object.entries(reimported.Document.SemanticModel.States).filter(([, s]) => s.Kind === 'start');
            const ends = Object.entries(reimported.Document.SemanticModel.States).filter(([, s]) => s.Kind === 'end');
            expect(starts).toHaveLength(1);
            expect(ends).toHaveLength(1);
        }

        // Composite scope gets its own distinct merged start/end pseudostates separate from root
        const scopedRes = ImportMermaidStateDiagram(`stateDiagram
    [*] --> A
    [*] --> B
    state Sub {
        [*] --> X
        [*] --> Y
        X --> [*]
        Y --> [*]
    }
    A --> [*]
    B --> [*]`);
        if (scopedRes.Document.SemanticModel?.Kind === 'state') {
            const starts = Object.values(scopedRes.Document.SemanticModel.States).filter((s) => s.Kind === 'start');
            const ends = Object.values(scopedRes.Document.SemanticModel.States).filter((s) => s.Kind === 'end');
            expect(starts).toHaveLength(2);
            expect(ends).toHaveLength(2);
        }

        // Two distinct start nodes in the same scope report MERMAID_PSEUDOSTATE_MERGED and fail Strict:true
        const dupStartDoc: DiagramDocument = {
            ...multiPseudoDoc,
            Nodes: [
                ...multiPseudoDoc.Nodes,
                { ID: 'start-dup', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Start', Position: { X: 0, Y: 100 }, Size: { Width: 44, Height: 44 }, Ports: [] },
            ],
            Edges: [
                { ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'start-root', TargetNodeID: 'A', EndMarker: 'arrow' },
                { ID: 't2', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'start-dup', TargetNodeID: 'B', EndMarker: 'arrow' },
            ],
            SemanticModel: {
                Kind: 'state',
                States: { 'start-root': { Kind: 'start' }, 'start-dup': { Kind: 'start' }, A: { Kind: 'state' }, B: { Kind: 'state' } },
                Transitions: ['t1', 't2'],
            },
        };
        expect(ExportMermaidStateDiagram(dupStartDoc, { Format: 'mermaid' }).Losses.some((l) => l.Code === 'MERMAID_PSEUDOSTATE_MERGED')).toBe(true);
        expect(() => ExportMermaidStateDiagram(dupStartDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);
    });

    it('Cycle 8 F-3, F-4 & F-8: round-trips blank state labels, diagnoses RL/BT directions, and scans variable-length flowchart links', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-3 exact repro: blank state labels cannot be emitted in valid Mermaid stateDiagram syntax; emit valid bare state, push MERMAID_EMPTY_LABEL_LOST, and refuse Strict:true
        const blankStateDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-blank',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 0, Y: 0 }, Size: { Width: 180, Height: 60 }, Ports: [] },
                { ID: 'comp', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: '', Position: { X: 0, Y: 100 }, Size: { Width: 200, Height: 120 }, Ports: [] },
                { ID: 'inner', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Inner', Position: { X: 20, Y: 140 }, Size: { Width: 160, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'a', TargetNodeID: 'comp', EndMarker: 'arrow' }],
            SemanticModel: {
                Kind: 'state',
                States: { a: { Kind: 'state' }, comp: { Kind: 'composite' }, inner: { Kind: 'state', ParentID: 'comp' } },
                Transitions: ['t1'],
            },
        };
        const blankOut = ExportMermaidStateDiagram(blankStateDoc, { Format: 'mermaid' });
        const blankText = DecodeDiagramUtf8(blankOut.Bytes);
        expect(blankOut.Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST' && l.ElementID === 'a')).toBe(true);
        expect(blankOut.Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST' && l.ElementID === 'comp')).toBe(true);
        await expect(mermaid.parse(blankText)).resolves.toBeTruthy();
        expect(() => ExportMermaidStateDiagram(blankStateDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Choice state with blank label cannot be represented and reports MERMAID_EMPTY_LABEL_LOST under Strict:true
        const blankChoiceDoc: DiagramDocument = {
            ...blankStateDoc,
            Nodes: [{ ID: 'chk', PageID: 'p1', LayerID: 'l1', Kind: 'decision', Label: '', Position: { X: 0, Y: 0 }, Size: { Width: 44, Height: 44 }, Ports: [] }],
            Edges: [],
            SemanticModel: { Kind: 'state', States: { chk: { Kind: 'choice' } }, Transitions: [] },
        };
        expect(ExportMermaidStateDiagram(blankChoiceDoc, { Format: 'mermaid' }).Losses.some((l) => l.Code === 'MERMAID_EMPTY_LABEL_LOST')).toBe(true);
        expect(() => ExportMermaidStateDiagram(blankChoiceDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-4 exact repro: flowchart RL, flowchart BT, subgraph direction RL/BT, and state direction RL/BT emit located diagnostics
        const flowRl = ImportMermaidFlowchart('flowchart RL\n    A --> B', { FileName: 'rl.mmd' });
        expect(flowRl.Document.Direction).toBe('horizontal');
        expect(flowRl.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 1)).toBe(true);

        const flowBt = ImportMermaidFlowchart('flowchart BT\n    A --> B', { FileName: 'bt.mmd' });
        expect(flowBt.Document.Direction).toBe('vertical');
        expect(flowBt.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 1)).toBe(true);

        const subDirRes = ImportMermaidFlowchart(`flowchart TD
    subgraph laneA["Lane A"]
        direction RL
        A --> B
    end
    subgraph laneB["Lane B"]
        direction BT
        C --> D
    end`, { FileName: 'sub-dir.mmd' });
        expect(subDirRes.Losses.filter((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED')).toHaveLength(2);
        expect(subDirRes.Losses[0]?.Location?.Line).toBe(3);
        expect(subDirRes.Losses[1]?.Location?.Line).toBe(7);
        if (subDirRes.Document.SemanticModel?.Kind === 'flowchart') {
            expect(subDirRes.Document.SemanticModel.Directions['laneA']).toBe('LR');
            expect(subDirRes.Document.SemanticModel.Directions['laneB']).toBe('TB');
        }

        const stateRl = ImportMermaidStateDiagram('stateDiagram\n    direction RL\n    A --> B', { FileName: 'state-rl.mmd' });
        expect(stateRl.Document.Direction).toBe('horizontal');
        expect(stateRl.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 2)).toBe(true);

        const stateBt = ImportMermaidStateDiagram('stateDiagram\n    direction BT\n    A --> B', { FileName: 'state-bt.mmd' });
        expect(stateBt.Document.Direction).toBe('vertical');
        expect(stateBt.Losses.some((l) => l.Code === 'MERMAID_DIRECTION_FLATTENED' && l.Location?.Line === 2)).toBe(true);

        // F-8 exact repro: longer solid, thick, dashed, bidirectional, and inline-label links
        const longLinksMmd = `flowchart LR
    A ----> B
    B ---->|yes| C
    C ---- D
    D ----|plain| E
    E ====> F
    F ====>|thick| G
    G ==== H
    H ====|heavy| I
    I -..-> J
    J -..->|retry| K
    K -..- L
    L -..-|wait| M
    M <----> N
    N <-..-> O
    O ---o|pin| P
    P ---x|stop| Q
    Q -- inline ----> R
    R -. dashed ..-> S
    S == bold ====> T
    T -- open ---- U`;
        const longRes = ImportMermaidFlowchart(longLinksMmd);
        expect(longRes.Document.Edges).toHaveLength(20);
        const bySrc = new Map(longRes.Document.Edges.map((e) => [e.SourceNodeID, e]));
        expect(bySrc.get('A')).toMatchObject({ TargetNodeID: 'B', LineStyle: 'solid', EndMarker: 'arrow' });
        expect(bySrc.get('B')).toMatchObject({ TargetNodeID: 'C', LineStyle: 'solid', EndMarker: 'arrow', Label: 'yes' });
        expect(bySrc.get('C')).toMatchObject({ TargetNodeID: 'D', LineStyle: 'solid', EndMarker: 'none' });
        expect(bySrc.get('D')).toMatchObject({ TargetNodeID: 'E', LineStyle: 'solid', EndMarker: 'none', Label: 'plain' });
        expect(bySrc.get('E')).toMatchObject({ TargetNodeID: 'F', LineStyle: 'solid', EndMarker: 'arrow' });
        expect(bySrc.get('F')).toMatchObject({ TargetNodeID: 'G', LineStyle: 'solid', EndMarker: 'arrow', Label: 'thick' });
        expect(bySrc.get('G')).toMatchObject({ TargetNodeID: 'H', LineStyle: 'solid', EndMarker: 'none' });
        expect(bySrc.get('H')).toMatchObject({ TargetNodeID: 'I', LineStyle: 'solid', EndMarker: 'none', Label: 'heavy' });
        expect(bySrc.get('I')).toMatchObject({ TargetNodeID: 'J', LineStyle: 'dashed', EndMarker: 'arrow' });
        expect(bySrc.get('J')).toMatchObject({ TargetNodeID: 'K', LineStyle: 'dashed', EndMarker: 'arrow', Label: 'retry' });
        expect(bySrc.get('K')).toMatchObject({ TargetNodeID: 'L', LineStyle: 'dashed', EndMarker: 'none' });
        expect(bySrc.get('L')).toMatchObject({ TargetNodeID: 'M', LineStyle: 'dashed', EndMarker: 'none', Label: 'wait' });
        expect(bySrc.get('M')).toMatchObject({ TargetNodeID: 'N', LineStyle: 'solid', StartMarker: 'arrow', EndMarker: 'arrow' });
        expect(bySrc.get('N')).toMatchObject({ TargetNodeID: 'O', LineStyle: 'dashed', StartMarker: 'arrow', EndMarker: 'arrow' });
        expect(bySrc.get('O')).toMatchObject({ TargetNodeID: 'P', LineStyle: 'solid', EndMarker: 'circle', Label: 'pin' });
        expect(bySrc.get('P')).toMatchObject({ TargetNodeID: 'Q', LineStyle: 'solid', EndMarker: 'open-arrow', Label: 'stop' });
        expect(bySrc.get('Q')).toMatchObject({ TargetNodeID: 'R', LineStyle: 'solid', EndMarker: 'arrow', Label: 'inline' });
        expect(bySrc.get('R')).toMatchObject({ TargetNodeID: 'S', LineStyle: 'dashed', EndMarker: 'arrow', Label: 'dashed' });
        expect(bySrc.get('S')).toMatchObject({ TargetNodeID: 'T', LineStyle: 'solid', EndMarker: 'arrow', Label: 'bold' });
        expect(bySrc.get('T')).toMatchObject({ TargetNodeID: 'U', LineStyle: 'solid', EndMarker: 'none', Label: 'open' });

        // Adversarial 50,000-dash link stays strictly linear
        const tLong = performance.now();
        const hugeLinkRes = ImportMermaidFlowchart(`flowchart LR\n    A ${'-'.repeat(50_000)}> B`);
        expect(performance.now() - tLong).toBeLessThan(300);
        expect(hugeLinkRes.Document.Edges).toHaveLength(1);
    });

    it('Cycle 9 F-3 & F-4: promotes visible state children of hidden/other-page composites with parent-lost diagnostic and flags cross-scope nested pseudostates under Strict', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-3 case 1: visible state under composite on a hidden layer emits at root and records MERMAID_STATE_PARENT_LOST
        const hiddenParentDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-hidden-parent',
            Direction: 'vertical',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [
                { ID: 'l-vis', PageID: 'p1', Name: 'Visible', Order: 0, Visible: true, Locked: false },
                { ID: 'l-hid', PageID: 'p1', Name: 'Hidden', Order: 1, Visible: false, Locked: false },
            ],
            Groups: [],
            Nodes: [
                { ID: 'comp', PageID: 'p1', LayerID: 'l-hid', Kind: 'process', Label: 'Hidden Composite', Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 140 }, Ports: [] },
                { ID: 'child', PageID: 'p1', LayerID: 'l-vis', Kind: 'process', Label: 'Visible Child', Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 60 }, Ports: [] },
            ],
            Edges: [],
            SemanticModel: {
                Kind: 'state',
                States: {
                    comp: { Kind: 'composite' },
                    child: { Kind: 'state', ParentID: 'comp' },
                },
                Transitions: [],
            },
        };
        const hidOut = ExportMermaidStateDiagram(hiddenParentDoc, { Format: 'mermaid' });
        const hidText = DecodeDiagramUtf8(hidOut.Bytes);
        expect(hidText).toContain('Visible Child');
        await expect(mermaid.parse(hidText)).resolves.toBeTruthy();
        expect(ImportMermaidStateDiagram(hidText).Document.Nodes.some((n) => n.Label === 'Visible Child')).toBe(true);
        expect(hidOut.Losses.some((l) => l.Code === 'MERMAID_HIDDEN_LAYER_OMITTED')).toBe(true);
        expect(hidOut.Losses.some((l) => l.Code === 'MERMAID_STATE_PARENT_LOST' && l.ElementID === 'child')).toBe(true);
        expect(() => ExportMermaidStateDiagram(hiddenParentDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-3 case 2: visible state on Page 1 under composite on Page 2 emits at root and records MERMAID_STATE_PARENT_LOST
        const crossPageParentDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-other-page-parent',
            Direction: 'vertical',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                { ID: 'comp2', PageID: 'p2', LayerID: 'l2', Kind: 'process', Label: 'Other Page Composite', Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 140 }, Ports: [] },
                { ID: 'child1', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'Visible Child', Position: { X: 20, Y: 20 }, Size: { Width: 180, Height: 60 }, Ports: [] },
            ],
            Edges: [],
            SemanticModel: {
                Kind: 'state',
                States: {
                    comp2: { Kind: 'composite' },
                    child1: { Kind: 'state', ParentID: 'comp2' },
                },
                Transitions: [],
            },
        };
        const pageOut = ExportMermaidStateDiagram(crossPageParentDoc, { Format: 'mermaid', PageID: 'p1' });
        const pageText = DecodeDiagramUtf8(pageOut.Bytes);
        expect(pageText).toContain('Visible Child');
        await expect(mermaid.parse(pageText)).resolves.toBeTruthy();
        expect(ImportMermaidStateDiagram(pageText).Document.Nodes.some((n) => n.Label === 'Visible Child')).toBe(true);
        expect(pageOut.Losses.some((l) => l.Code === 'MERMAID_PAGE_OMITTED')).toBe(true);
        expect(pageOut.Losses.some((l) => l.Code === 'MERMAID_STATE_PARENT_LOST' && l.ElementID === 'child1')).toBe(true);
        expect(() => ExportMermaidStateDiagram(crossPageParentDoc, { Format: 'mermaid', PageID: 'p1', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // F-4 exact repro: start 's' in composite 'a' transitioning to 'x' in composite 'b' records MERMAID_PSEUDOSTATE_SCOPE_LOST and fails Strict:true
        const crossScopePseudoDoc: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-state-cross-pseudo',
            Direction: 'vertical',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'a', Position: { X: 0, Y: 0 }, Size: { Width: 220, Height: 120 }, Ports: [] },
                { ID: 's', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'Start', Position: { X: 20, Y: 20 }, Size: { Width: 44, Height: 44 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'b', Position: { X: 300, Y: 0 }, Size: { Width: 220, Height: 120 }, Ports: [] },
                { ID: 'x', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'x', Position: { X: 320, Y: 20 }, Size: { Width: 160, Height: 60 }, Ports: [] },
            ],
            Edges: [
                { ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's', TargetNodeID: 'x', EndMarker: 'arrow' },
            ],
            SemanticModel: {
                Kind: 'state',
                States: {
                    a: { Kind: 'composite' },
                    s: { Kind: 'start', ParentID: 'a' },
                    b: { Kind: 'composite' },
                    x: { Kind: 'state', ParentID: 'b' },
                },
                Transitions: ['t1'],
            },
        };
        const crossPseudoOut = ExportMermaidStateDiagram(crossScopePseudoDoc, { Format: 'mermaid' });
        expect(crossPseudoOut.Losses.some((l) => l.Code === 'MERMAID_PSEUDOSTATE_SCOPE_LOST' && l.ElementID === 's')).toBe(true);
        expect(() => ExportMermaidStateDiagram(crossScopePseudoDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // Same check for nested end pseudostate targeted across scopes
        const crossEndDoc: DiagramDocument = {
            ...crossScopePseudoDoc,
            Nodes: [
                crossScopePseudoDoc.Nodes[0]!,
                { ID: 'y', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'y', Position: { X: 20, Y: 20 }, Size: { Width: 160, Height: 60 }, Ports: [] },
                crossScopePseudoDoc.Nodes[2]!,
                { ID: 'e', PageID: 'p1', LayerID: 'l1', Kind: 'start-end', Label: 'End', Position: { X: 320, Y: 20 }, Size: { Width: 44, Height: 44 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 'y', TargetNodeID: 'e', EndMarker: 'arrow' }],
            SemanticModel: {
                Kind: 'state',
                States: {
                    a: { Kind: 'composite' },
                    y: { Kind: 'state', ParentID: 'a' },
                    b: { Kind: 'composite' },
                    e: { Kind: 'end', ParentID: 'b' },
                },
                Transitions: ['t1'],
            },
        };
        expect(ExportMermaidStateDiagram(crossEndDoc, { Format: 'mermaid' }).Losses.some((l) => l.Code === 'MERMAID_PSEUDOSTATE_SCOPE_LOST' && l.ElementID === 'e')).toBe(true);
        expect(() => ExportMermaidStateDiagram(crossEndDoc, { Format: 'mermaid', Strict: true })).toThrow(/STRICT_EXPORT_LOSS/);

        // In-scope nested start transitioning inside its own composite passes Strict:true cleanly
        const inScopeDoc: DiagramDocument = {
            ...crossScopePseudoDoc,
            Nodes: [
                crossScopePseudoDoc.Nodes[0]!,
                crossScopePseudoDoc.Nodes[1]!,
                { ID: 'c', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'c', Position: { X: 100, Y: 20 }, Size: { Width: 160, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 't1', PageID: 'p1', LayerID: 'l1', SourceNodeID: 's', TargetNodeID: 'c', EndMarker: 'arrow' }],
            SemanticModel: {
                Kind: 'state',
                States: {
                    a: { Kind: 'composite' },
                    s: { Kind: 'start', ParentID: 'a' },
                    c: { Kind: 'state', ParentID: 'a' },
                },
                Transitions: ['t1'],
            },
        };
        const inScopeOut = ExportMermaidStateDiagram(inScopeDoc, { Format: 'mermaid', Strict: true });
        expect(inScopeOut.Losses).toHaveLength(0);
        const reInScope = ImportMermaidStateDiagram(DecodeDiagramUtf8(inScopeOut.Bytes));
        if (reInScope.Document.SemanticModel?.Kind === 'state') {
            const startEntry = Object.values(reInScope.Document.SemanticModel.States).find((st) => st.Kind === 'start');
            expect(startEntry?.ParentID).toBe('a');
        }
    });

    it('Cycle 10 F-4 & F-6: imports extended valid Mermaid 11 flowchart/state constructs verified against real parser and emits MERMAID_LAYOUT_NOT_PRESERVED warning on export', async () => {
        const mermaid = await loadRealMermaidParser();

        // F-4 Flowchart: '~~~' invisible link, '(((x)))' double-circle shape, and non-ASCII node IDs ('Étape', 'Café')
        const flowSrc = `flowchart LR
    Étape(((Double Circle))) ~~~ Fin[Done]
    Étape --> Café["Café & Thé"]`;
        await expect(mermaid.parse(flowSrc)).resolves.toBeTruthy();
        const flowRes = ImportMermaidFlowchart(flowSrc, { FileName: 'flow-f4.mmd' });
        expect(flowRes.Document.Nodes.find((n) => n.ID === 'Étape')).toMatchObject({ Kind: 'start-end', Label: 'Double Circle' });
        expect(flowRes.Document.Nodes.find((n) => n.ID === 'Café')?.Label).toBe('Café & Thé');
        expect(flowRes.Document.Edges).toHaveLength(2);
        expect(flowRes.Losses.some((l) => l.Code === 'MERMAID_INVISIBLE_LINK_FLATTENED' && l.Location?.Line === 2)).toBe(true);

        // F-4 State: bare state 'Still', composite listing bare state, 'state A : desc', and classDef/class lines
        const stateSrc = `stateDiagram-v2
    Still
    state Active {
        Running
    }
    state A : desc
    classDef bad fill:#f00
    class A bad`;
        await expect(mermaid.parse(stateSrc)).resolves.toBeTruthy();
        const stateRes = ImportMermaidStateDiagram(stateSrc, { FileName: 'state-f4.mmd' });
        expect(stateRes.Document.Nodes.some((n) => n.ID === 'Still')).toBe(true);
        expect(stateRes.Document.Nodes.find((n) => n.ID === 'A')?.Label).toBe('desc');
        if (stateRes.Document.SemanticModel?.Kind === 'state') {
            expect(stateRes.Document.SemanticModel.States['Running']?.ParentID).toBe('Active');
        }
        expect(stateRes.Losses.filter((l) => l.Code === 'MERMAID_STATE_STYLE_OMITTED' && typeof l.Location?.Line === 'number')).toHaveLength(2);

        // F-6: Flowchart and State exports emit MERMAID_LAYOUT_NOT_PRESERVED warning while Strict:true allows Mermaid automatic layout
        const customLayoutFlow: DiagramDocument = {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: 'icf-f6-flow',
            Title: 'ICF Layout Warning',
            Pages: [{ ID: 'p1', Name: 'P1', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'a', PageID: 'p1', LayerID: 'l1', ZIndex: 5, Kind: 'process', Label: 'A', Position: { X: 900, Y: 700 }, Size: { Width: 160, Height: 60 }, Ports: [] },
                { ID: 'b', PageID: 'p1', LayerID: 'l1', ZIndex: 1, Kind: 'process', Label: 'B', Position: { X: 100, Y: 50 }, Size: { Width: 160, Height: 60 }, Ports: [] },
            ],
            Edges: [],
        };
        const flowOut = ExportMermaidFlowchart(customLayoutFlow, { Format: 'mermaid', Strict: true });
        expect(flowOut.Losses).toHaveLength(0);
        expect(flowOut.Warnings.filter((w) => w.Code === 'MERMAID_LAYOUT_NOT_PRESERVED')).toHaveLength(1);

        const stateOut = ExportMermaidStateDiagram(customLayoutFlow, { Format: 'mermaid', Strict: true });
        expect(stateOut.Losses).toHaveLength(0);
        expect(stateOut.Warnings.filter((w) => w.Code === 'MERMAID_LAYOUT_NOT_PRESERVED')).toHaveLength(1);
    });
});
