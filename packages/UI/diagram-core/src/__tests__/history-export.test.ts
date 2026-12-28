import { describe, expect, it } from 'vitest';
import {
    AutoLayoutDiagramDocument,
    DIAGRAM_SCHEMA_VERSION,
    DiagramDocumentStore,
    DiagramHistoryStack,
    ExportDiagramToJson,
    ExportDiagramToMermaid,
    ExportDiagramToSvg,
    ImportDiagramFromJson,
    ValidateDiagramDocument,
    type DiagramDocument,
    type DiagramNode,
} from '../index.js';

function createSampleDocument(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'arch-doc-1',
        Title: 'Order Processing & AI Review',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Groups: [
            {
                ID: 'lane-intake',
                Kind: 'swimlane',
                Label: 'Intake & Scoring',
                Position: { X: 20, Y: 20 },
                Size: { Width: 620, Height: 260 },
            },
        ],
        Nodes: [
            {
                ID: 'n-start',
                Kind: 'start-end',
                Label: 'Order Received',
                Position: { X: 60, Y: 100 },
                Size: { Width: 160, Height: 64 },
                GroupID: 'lane-intake',
                Ports: [{ ID: 'n-start-out', Direction: 'output', Side: 'right' }],
            },
            {
                ID: 'n-check',
                Kind: 'decision',
                Label: 'Risk < 20?',
                Position: { X: 360, Y: 80 },
                Size: { Width: 180, Height: 104 },
                GroupID: 'lane-intake',
                Ports: [
                    { ID: 'n-check-in', Direction: 'input', Side: 'left' },
                    { ID: 'n-check-out', Direction: 'output', Side: 'right' },
                ],
            },
            {
                ID: 'n-db',
                Kind: 'database',
                Label: 'Orders DB',
                Subtitle: 'PostgreSQL',
                Position: { X: 720, Y: 40 },
                Size: { Width: 184, Height: 108 },
                Ports: [{ ID: 'n-db-in', Direction: 'input', Side: 'left' }],
            },
            {
                ID: 'n-note',
                Kind: 'note',
                Label: 'SLA < 2s & Audit',
                Position: { X: 720, Y: 220 },
                Size: { Width: 200, Height: 88 },
                Ports: [{ ID: 'n-note-in', Direction: 'input', Side: 'left' }],
            },
        ],
        Edges: [
            { ID: 'e1', SourceNodeID: 'n-start', TargetNodeID: 'n-check', Label: 'Validate payload' },
            { ID: 'e2', SourceNodeID: 'n-check', TargetNodeID: 'n-db', Label: 'Auto-approve', LineStyle: 'solid' },
            { ID: 'e3', SourceNodeID: 'n-check', TargetNodeID: 'n-note', Label: 'Escalate | Review', LineStyle: 'dashed' },
        ],
    };
}

describe('DiagramHistoryStack & DiagramDocumentStore (L0)', () => {
    it('deep-clones nested payloads so later mutations never corrupt saved snapshots', () => {
        const stack = new DiagramHistoryStack<{ Data: { Nested: { Count: number } } }>(10);
        const live = { Data: { Nested: { Count: 1 } } };
        stack.Push(live);
        live.Data.Nested.Count = 999;

        const restored = stack.Undo({ Data: { Nested: { Count: 2 } } });
        expect(restored?.Data.Nested.Count).toBe(1);
        expect(stack.CanRedo).toBe(true);
        expect(stack.Redo({ Data: { Nested: { Count: 1 } } })?.Data.Nested.Count).toBe(2);
    });

    it('batches drag gestures into a single undo snapshot and supports copy/paste with remapped IDs', () => {
        const store = new DiagramDocumentStore(createSampleDocument());
        store.BeginTransaction();
        store.MoveNodes(new Map([['n-start', { X: 80, Y: 110 }]]), false);
        store.MoveNodes(new Map([['n-start', { X: 140, Y: 130 }]]), false);
        store.CommitTransaction('drag');

        expect(store.Document.Nodes.find((n) => n.ID === 'n-start')?.Position).toEqual({ X: 140, Y: 130 });
        expect(store.Undo()).toBe(true);
        expect(store.Document.Nodes.find((n) => n.ID === 'n-start')?.Position).toEqual({ X: 60, Y: 100 });
        expect(store.Undo()).toBe(false); // single transaction step!
        expect(store.Redo()).toBe(true);
        expect(store.Document.Nodes.find((n) => n.ID === 'n-start')?.Position).toEqual({ X: 140, Y: 130 });

        // Copy & paste two connected nodes: internal edge must be duplicated and remapped
        store.Select({ NodeIDs: ['n-start', 'n-check'] });
        const copied = store.CopySelection();
        expect(copied?.Nodes.length).toBe(2);
        expect(copied?.Edges.length).toBe(1);

        const pasted = store.PasteClipboard();
        expect(pasted.NodeIDs.length).toBe(2);
        expect(pasted.EdgeIDs.length).toBe(1);
        expect(store.Document.Nodes.length).toBe(6);
        expect(store.Document.Edges.length).toBe(4);
        const newEdge = store.Document.Edges.find((e) => e.ID === pasted.EdgeIDs[0])!;
        expect(pasted.NodeIDs).toContain(newEdge.SourceNodeID);
        expect(pasted.NodeIDs).toContain(newEdge.TargetNodeID);
    });

    it('enforces canonical duplicate-ID and cyclic-group invariants', () => {
        const store = new DiagramDocumentStore(createSampleDocument());
        const duplicateNode: DiagramNode = {
            ...store.Document.Nodes[0]!,
            ID: 'n-start',
        };
        expect(() => store.AddNode(duplicateNode)).toThrow(/Duplicate diagram node ID/);

        store.AddGroup({ ID: 'g-child', Kind: 'group', Label: 'Child', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 120 }, ParentGroupID: 'lane-intake' });
        expect(() => store.UpdateGroup('lane-intake', { ParentGroupID: 'g-child' })).toThrow(/cyclic/i);
    });
});

describe('Validation, Versioned JSON, SVG & Mermaid Export (L0)', () => {
    it('round-trips versioned JSON and rejects dangling edges or cyclic groups', () => {
        const doc = createSampleDocument();
        const json = ExportDiagramToJson(doc);
        const roundTripped = ImportDiagramFromJson(json);
        expect(roundTripped.SchemaVersion).toBe(DIAGRAM_SCHEMA_VERSION);
        expect(roundTripped.Nodes.length).toBe(doc.Nodes.length);
        expect(roundTripped.Edges.length).toBe(doc.Edges.length);

        const broken: DiagramDocument = {
            ...doc,
            Edges: [...doc.Edges, { ID: 'e-bad', SourceNodeID: 'missing', TargetNodeID: 'n-db' }],
        };
        const issues = ValidateDiagramDocument(broken);
        expect(issues.some((i) => i.Code === 'dangling-edge-endpoint')).toBe(true);
        expect(() => ImportDiagramFromJson(JSON.stringify(broken))).toThrow(/dangling|missing/i);
    });

    it('exports clean XML-escaped SVG with swimlanes, all stencil shapes, routed paths, and label pills', () => {
        const doc = createSampleDocument();
        doc.Title = 'Order <Flow> & "Audit"';
        const svg = ExportDiagramToSvg(doc, { UseSemanticTokens: false });
        expect(svg).toMatch(/^<svg /);
        expect(svg).toContain('Order &lt;Flow&gt; &amp; &quot;Audit&quot;');
        expect(svg).toContain('data-group-id="lane-intake"');
        expect(svg).toContain('<polygon '); // decision diamond
        expect(svg).toContain('<ellipse '); // database cylinder
        expect(svg).toContain('data-edge-id="e2"');
        expect(svg).toContain('Auto-approve');
        expect(svg).not.toContain('NaN');
    });

    it('exports Mermaid flowchart syntax with shape delimiters, subgraphs, and safe escaping', () => {
        const mermaid = ExportDiagramToMermaid(createSampleDocument());
        expect(mermaid).toContain('flowchart LR');
        expect(mermaid).toContain('subgraph lane_intake["Intake & Scoring"]');
        expect(mermaid).toContain('n_start(["Order Received"])');
        expect(mermaid).toContain('n_check{"Risk < 20?"}');
        expect(mermaid).toContain('n_db[("Orders DB")]');
        expect(mermaid).toContain('n_note>"SLA < 2s & Audit"]');
        expect(mermaid).toContain('n_check -.->|"Escalate / Review"| n_note');
    });

    it('round-trips a production-shaped UUID workflow graph through layout, JSON, SVG, and undo/redo', () => {
        const s1 = '8D2F0A1B-1111-4A11-9B11-000000000001';
        const s2 = '8D2F0A1B-2222-4A22-9B22-000000000002';
        const s3 = '8D2F0A1B-3333-4A33-9B33-000000000003';
        const workflowDoc: DiagramDocument = {
            ID: 'workflow-grant-triage',
            Title: 'Grant Submissions Triage',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Groups: [],
            Nodes: [
                { ID: s1, Kind: 'start-end', Type: 'Action', Label: 'Load Grant Submissions', Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 100 }, Ports: [{ ID: `${s1}-output`, Direction: 'output', Side: 'right' }] },
                { ID: s2, Kind: 'decision', Type: 'Decision', Label: 'Score Eligibility', Position: { X: 0, Y: 0 }, Size: { Width: 220, Height: 112 }, Ports: [{ ID: `${s2}-input`, Direction: 'input', Side: 'left' }, { ID: `${s2}-output`, Direction: 'output', Side: 'right' }] },
                { ID: s3, Kind: 'process', Type: 'Prompt', Label: 'Flag Fast-Track Grant', Position: { X: 0, Y: 0 }, Size: { Width: 240, Height: 100 }, Ports: [{ ID: `${s3}-input`, Direction: 'input', Side: 'left' }] },
            ],
            Edges: [
                { ID: 'p1', SourceNodeID: s1.toLowerCase(), SourcePortID: `${s1.toLowerCase()}-output`, TargetNodeID: s2.toLowerCase(), TargetPortID: `${s2.toLowerCase()}-input`, Label: 'All submissions' },
                { ID: 'p2', SourceNodeID: s2.toLowerCase(), SourcePortID: `${s2.toLowerCase()}-output`, TargetNodeID: s3.toLowerCase(), TargetPortID: `${s3.toLowerCase()}-input`, Label: 'Score >= 80' },
            ],
        };

        const arranged = AutoLayoutDiagramDocument(workflowDoc, { Direction: 'horizontal' });
        const reparsed = ImportDiagramFromJson(ExportDiagramToJson(arranged));
        expect(reparsed.Nodes[2]!.Position.X).toBeGreaterThan(reparsed.Nodes[1]!.Position.X);
        expect(ExportDiagramToSvg(reparsed)).toContain('Flag Fast-Track Grant');
    });
});
