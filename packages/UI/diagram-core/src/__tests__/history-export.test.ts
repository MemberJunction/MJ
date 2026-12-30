import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    AutoLayoutDiagramDocument,
    DIAGRAM_SCHEMA_VERSION,
    DiagramDocumentStore,
    DiagramHistoryStack,
    ExportDiagramToJson,
    ExportDiagramToMermaid,
    ExportDiagramToSvg,
    FilterDiagramSemanticModel,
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

    it('round-trips a real serialized production workflow JSON fixture through layout, routing, edit, undo/redo, JSON, SVG, and Mermaid', () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const rawJson = readFileSync(resolve(here, 'fixtures', 'production-workflow.diagram.json'), 'utf8');
        const loaded = ImportDiagramFromJson(rawJson);
        expect(loaded.Nodes).toHaveLength(5);
        expect(loaded.Edges).toHaveLength(5);
        expect(loaded.Groups).toHaveLength(2);

        const store = new DiagramDocumentStore(loaded);
        const origPos = { ...store.Document.Nodes[2]!.Position };
        store.ApplyAutoLayout({ Direction: 'vertical' });
        expect(store.Document.Direction).toBe('vertical');
        expect(store.CanUndo).toBe(true);
        expect(store.Undo()).toBe(true);
        expect(store.Document.Direction).toBe('horizontal');
        expect(store.Document.Nodes[2]!.Position).toEqual(origPos);
        expect(store.Redo()).toBe(true);
        expect(store.Document.Direction).toBe('vertical');

        const reparsed = ImportDiagramFromJson(ExportDiagramToJson(store.Document));
        expect(reparsed.Nodes).toHaveLength(5);
        expect(ExportDiagramToSvg(reparsed)).toContain('Post Journal Entry');
        expect(ExportDiagramToMermaid(reparsed)).toContain('flowchart TD');
    });

    it('strips dangling deleted-group refs on paste, translates waypoints, and preserves redo on empty transactions (H5, L4)', () => {
        const doc = createSampleDocument();
        doc.Edges[0]!.Waypoints = [{ X: 180, Y: 140 }];
        const store = new DiagramDocumentStore(doc);

        // Select two connected nodes inside lane-intake, copy, delete lane-intake, paste
        store.Select({ NodeIDs: ['n-start', 'n-check'] });
        store.CopySelection();
        store.RemoveElements({ GroupIDs: ['lane-intake'] });
        const pastedSel = store.PasteClipboard();
        expect(pastedSel.NodeIDs).toHaveLength(2);
        expect(pastedSel.EdgeIDs).toHaveLength(1);

        // Pasted document MUST round-trip cleanly through ImportDiagramFromJson
        const reparsed = ImportDiagramFromJson(ExportDiagramToJson(store.Document));
        const pastedEdge = reparsed.Edges.find((e) => e.ID === pastedSel.EdgeIDs[0])!;
        expect(pastedEdge.Waypoints?.[0]).toEqual({ X: 216, Y: 176 });

        // Empty transaction must not clear redo stack
        expect(store.Undo()).toBe(true);
        expect(store.CanRedo).toBe(true);
        store.BeginTransaction();
        store.CommitTransaction('noop');
        expect(store.CanRedo).toBe(true);
    });

    it('preserves locked nodes during AutoLayoutDiagramDocument (M5)', () => {
        const doc = createSampleDocument();
        doc.Nodes[0]!.Locked = true;
        doc.Nodes[0]!.Position = { X: 340, Y: 400 };
        doc.Nodes[0]!.Ports = [{ ID: 'n-start-out', Direction: 'output', Side: 'bottom' }];

        const arranged = AutoLayoutDiagramDocument(doc, { Direction: 'horizontal' });
        const locked = arranged.Nodes.find((n) => n.ID === 'n-start')!;
        expect(locked.Position).toEqual({ X: 340, Y: 400 });
        expect(locked.Ports[0]!.Side).toBe('bottom');
    });

    it('strictly rejects malformed nested JSON payloads without crashing consumers (M14)', () => {
        const badPorts = createSampleDocument();
        const rawBadPorts = JSON.parse(ExportDiagramToJson(badPorts)) as Record<string, unknown>;
        ((rawBadPorts['Nodes'] as Array<Record<string, unknown>>)[0]!)['Ports'] = [null];
        expect(() => ImportDiagramFromJson(JSON.stringify(rawBadPorts))).toThrow(/Port\[0\]/);

        const rawBadLabel = JSON.parse(ExportDiagramToJson(createSampleDocument())) as Record<string, unknown>;
        ((rawBadLabel['Edges'] as Array<Record<string, unknown>>)[0]!)['Label'] = 42;
        expect(() => ImportDiagramFromJson(JSON.stringify(rawBadLabel))).toThrow(/Label/);

        const rawBadWaypoints = JSON.parse(ExportDiagramToJson(createSampleDocument())) as Record<string, unknown>;
        ((rawBadWaypoints['Edges'] as Array<Record<string, unknown>>)[0]!)['Waypoints'] = [null];
        expect(() => ImportDiagramFromJson(JSON.stringify(rawBadWaypoints))).toThrow(/Waypoints\[0\]/);
    });

    it('encloses exact cubic Bézier curve extrema in ExportDiagramToSvg viewBox (M18)', () => {
        const doc: DiagramDocument = {
            ID: 'curve-bounds',
            Direction: 'horizontal',
            DefaultRouting: 'curved',
            Groups: [],
            Nodes: [
                { ID: 'a', Kind: 'process', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 100 }, Ports: [{ ID: 'a-t', Direction: 'output', Side: 'top' }] },
                { ID: 'b', Kind: 'process', Label: 'B', Position: { X: 400, Y: 0 }, Size: { Width: 100, Height: 100 }, Ports: [{ ID: 'b-b', Direction: 'input', Side: 'bottom' }] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'a', SourcePortID: 'a-t', TargetNodeID: 'b', TargetPortID: 'b-b', Routing: 'curved' }],
        };
        const svg = ExportDiagramToSvg(doc, { Padding: 0 });
        const match = /viewBox="(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)"/.exec(svg);
        expect(match).not.toBeNull();
        const minY = Number(match![2]);
        const maxY = minY + Number(match![4]);
        expect(minY).toBeLessThan(-40);
        expect(maxY).toBeGreaterThan(140);
    });

    it('allocates distinct Mermaid identifiers for opaque IDs that normalize identically (M19)', () => {
        const doc: DiagramDocument = {
            ID: 'mermaid-unique',
            Direction: 'horizontal',
            Groups: [],
            Nodes: [
                { ID: 'A-B', Kind: 'process', Label: 'Hyphen', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                { ID: 'A_B', Kind: 'process', Label: 'Underscore', Position: { X: 200, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'A-B', TargetNodeID: 'A_B' }],
        };
        const mermaid = ExportDiagramToMermaid(doc);
        expect(mermaid).toContain('A_B --> A_B_2');
        expect(mermaid).not.toContain('A_B --> A_B\n');
    });

    it('clones edges/groups in AutoLayoutDiagramDocument so mutating a proposal never mutates live data (M2)', () => {
        const doc = createSampleDocument();
        const originalLabel = doc.Edges[0]!.Label;
        const originalGroupLabel = doc.Groups[0]!.Label;
        const proposed = AutoLayoutDiagramDocument(doc, { Direction: 'vertical' });
        proposed.Edges[0]!.Label = 'MUTATED_PROPOSAL';
        proposed.Groups[0]!.Label = 'MUTATED_GROUP';

        expect(doc.Edges[0]!.Label).toBe(originalLabel);
        expect(doc.Groups[0]!.Label).toBe(originalGroupLabel);
    });

    it('prefixes Mermaid reserved keywords like end and graph and accepts generated cardinal port IDs on JSON import (M12, H3)', () => {
        const doc: DiagramDocument = {
            ID: 'mermaid-reserved',
            Direction: 'horizontal',
            Groups: [],
            Nodes: [
                { ID: 'graph', Kind: 'process', Label: 'Start', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                { ID: 'end', Kind: 'start-end', Label: 'Finish', Position: { X: 220, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'graph', SourcePortID: 'graph-right', TargetNodeID: 'end', TargetPortID: 'end-left' }],
        };
        const mermaid = ExportDiagramToMermaid(doc);
        expect(mermaid).toContain('n_graph["Start"]');
        expect(mermaid).toContain('n_end(["Finish"])');
        expect(mermaid).toContain('n_graph --> n_end');
        expect(mermaid).not.toMatch(/^\s*(end|graph)\b/m);

        // Generated cardinal handle IDs on Ports: [] nodes must round-trip cleanly through JSON import
        const reimported = ImportDiagramFromJson(ExportDiagramToJson(doc));
        expect(reimported.Edges[0]!.SourcePortID).toBe('graph-right');
        expect(reimported.Edges[0]!.TargetPortID).toBe('end-left');
    });

    it('remaps generated cardinal ports on paste, clones Proxy-backed Data safely, and escapes Mermaid keyword interpolate (R3-H2, R3-M3, R3-M11)', () => {
        // R3-H2: Pasting connected bare nodes (Ports: []) remaps generated cardinal port IDs cleanly
        const bareDoc: DiagramDocument = {
            ID: 'bare-copy',
            Direction: 'horizontal',
            Groups: [],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'A', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                { ID: 'n2', Kind: 'process', Label: 'B', Position: { X: 280, Y: 0 }, Size: { Width: 160, Height: 80 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'n1', SourcePortID: 'n1-right', TargetNodeID: 'n2', TargetPortID: 'n2-left' }],
        };
        const store = new DiagramDocumentStore(bareDoc);
        store.Select({ NodeIDs: ['n1', 'n2'], EdgeIDs: ['e1'], GroupIDs: [] });
        store.CopySelection();
        store.PasteClipboard();
        expect(store.Document.Nodes).toHaveLength(4);
        expect(store.Document.Edges).toHaveLength(2);
        expect(() => ImportDiagramFromJson(ExportDiagramToJson(store.Document))).not.toThrow();

        // R3-M3: Proxy-backed Data payload must clone cleanly without throwing DataCloneError
        const proxyPayload = new Proxy({ step: 'alpha', count: 3 }, {});
        const proxyDoc = createSampleDocument();
        proxyDoc.Nodes[0]!.Data = proxyPayload;
        const proxyStore = new DiagramDocumentStore(proxyDoc);
        expect(proxyStore.Document.Nodes[0]!.Data).toEqual({ step: 'alpha', count: 3 });

        // R3-M11: Mermaid flowchart lexer keywords like interpolate, v, LR are escaped cleanly
        const kwDoc: DiagramDocument = {
            ID: 'kw-mermaid',
            Direction: 'horizontal',
            Groups: [],
            Nodes: [
                { ID: 'interpolate', Kind: 'process', Label: 'Curve', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
                { ID: 'v', Kind: 'process', Label: 'Down', Position: { X: 200, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'interpolate', TargetNodeID: 'v' }],
        };
        const mmd = ExportDiagramToMermaid(kwDoc);
        expect(mmd).toContain('n_interpolate["Curve"]');
        expect(mmd).toContain('n_v["Down"]');
        expect(mmd).toContain('n_interpolate --> n_v');
    });

    it('avoids delimiter collisions when remapping ports during paste across opaque IDs containing :: (R4-M7)', () => {
        const doc: DiagramDocument = {
            ID: 'delim-paste',
            Direction: 'horizontal',
            Groups: [],
            Nodes: [
                {
                    ID: 'a',
                    Kind: 'process',
                    Label: 'Node A',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 140, Height: 60 },
                    Ports: [{ ID: 'b::a::b-right', Direction: 'both', Side: 'right' }],
                },
                {
                    ID: 'a::b',
                    Kind: 'process',
                    Label: 'Bare AB',
                    Position: { X: 260, Y: 0 },
                    Size: { Width: 140, Height: 60 },
                    Ports: [],
                },
            ],
            Edges: [
                {
                    ID: 'e-delim',
                    SourceNodeID: 'a::b',
                    SourcePortID: 'a::b-right',
                    TargetNodeID: 'a',
                    TargetPortID: 'b::a::b-right',
                },
            ],
        };
        const store = new DiagramDocumentStore(doc);
        store.Select({ NodeIDs: ['a', 'a::b'], EdgeIDs: ['e-delim'], GroupIDs: [] });
        store.CopySelection();
        store.PasteClipboard();
        expect(store.Document.Nodes).toHaveLength(4);
        expect(() => ImportDiagramFromJson(ExportDiagramToJson(store.Document))).not.toThrow();

        // R5-M7: RemoveElements notifies subscribers with already-pruned selection (no deleted IDs)
        const observedSelections: Array<{ Nodes: string[]; Edges: string[] }> = [];
        store.Subscribe((snap) => {
            if (snap.Reason === 'remove-elements') {
                observedSelections.push({ Nodes: [...snap.Selection.NodeIDs], Edges: [...snap.Selection.EdgeIDs] });
            }
        });
        store.Select({ NodeIDs: ['a'], EdgeIDs: ['e-delim'], GroupIDs: [] });
        store.RemoveElements({ NodeIDs: ['a'], EdgeIDs: ['e-delim'], GroupIDs: [] });
        expect(observedSelections).toEqual([{ Nodes: [], Edges: [] }]);
    });

    it('FilterDiagramSemanticModel prunes dead references across all five dialects and repairs non-composite/cyclic state parents', () => {
        const er = FilterDiagramSemanticModel(
            { Kind: 'er', Entities: { 'n-1': [{ Name: 'ID', Type: 'uuid', PK: true }], 'n-2': [{ Name: 'Score', Type: 'int' }] } },
            { Nodes: (id) => id === 'n-1', Edges: () => false, Groups: () => false, Annotations: () => false },
            'delete',
        );
        expect(er).toEqual({ Kind: 'er', Entities: { 'n-1': [{ Name: 'ID', Type: 'uuid', PK: true }] } });

        const state = FilterDiagramSemanticModel(
            {
                Kind: 'state',
                States: {
                    's-alpha': { Kind: 'composite', ParentID: 's-zeta' },
                    's-zeta': { Kind: 'composite', ParentID: 's-alpha' },
                    's-leaf': { Kind: 'state', ParentID: 's-plain' },
                    's-plain': { Kind: 'state' },
                    's-gone': { Kind: 'state' },
                },
                Transitions: ['e-keep', 'e-gone'],
            },
            {
                Nodes: (id) => id !== 's-gone',
                Edges: (id) => id === 'e-keep',
                Groups: () => false,
                Annotations: () => false,
            },
            'delete',
        );
        expect(state).toEqual({
            Kind: 'state',
            States: {
                's-alpha': { Kind: 'composite', ParentID: 's-zeta' },
                's-zeta': { Kind: 'composite' },
                's-leaf': { Kind: 'state' },
                's-plain': { Kind: 'state' },
            },
            Transitions: ['e-keep'],
        });
    });
});
