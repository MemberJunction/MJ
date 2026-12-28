import { describe, expect, it } from 'vitest';
import { CloneDiagramValue, ValidateDiagramDocument } from '../index.js';
import { AutoLayoutDiagramDocument, AutoSizeDiagramGroups, NormalizeDiagramLayoutDirection } from '../layout.js';
import { MaterializeDiagram } from '../materialize.js';
import {
    ApplyDiagramOperation,
    ApplyDiagramOperations,
    CommitDiagramOperationCandidate,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    DEFAULT_MAX_OPERATIONS_PER_BATCH,
    type DiagramOperation,
    type DiagramOperationCandidate,
} from '../operations.js';
import type { DiagramAnnotation, DiagramDocument, DiagramEdge, DiagramGroup, DiagramLayer, DiagramNode, DiagramPage } from '../types.js';

const box = { Position: { X: 100, Y: 100 }, Size: { Width: 160, Height: 80 } };

function makeNode(id: string, overrides: Partial<DiagramNode> = {}): DiagramNode {
    return {
        ID: id,
        Kind: 'process',
        Label: `Node ${id}`,
        Position: { X: 100, Y: 100 },
        Size: { Width: 160, Height: 80 },
        Ports: [
            { ID: `${id}-in`, Direction: 'input', Side: 'left' },
            { ID: `${id}-out`, Direction: 'output', Side: 'right' },
        ],
        PageID: 'p1',
        LayerID: 'l1',
        ...overrides,
    };
}

function makeGroup(id: string, overrides: Partial<DiagramGroup> = {}): DiagramGroup {
    return {
        ID: id,
        Kind: 'group',
        Label: `Group ${id}`,
        Position: { X: 60, Y: 60 },
        Size: { Width: 300, Height: 220 },
        PageID: 'p1',
        LayerID: 'l1',
        ...overrides,
    };
}

function makeEdge(id: string, source: string, target: string, overrides: Partial<DiagramEdge> = {}): DiagramEdge {
    return {
        ID: id,
        SourceNodeID: source,
        TargetNodeID: target,
        PageID: 'p1',
        LayerID: 'l1',
        ...overrides,
    };
}

function makeNote(id: string, overrides: Partial<DiagramAnnotation> = {}): DiagramAnnotation {
    return {
        ID: id,
        Kind: 'callout',
        Text: `Note ${id}`,
        Position: { X: 400, Y: 40 },
        Size: { Width: 140, Height: 70 },
        PageID: 'p1',
        LayerID: 'l1',
        ...overrides,
    };
}

function baseDoc(overrides: Partial<DiagramDocument> = {}): DiagramDocument {
    const pages: DiagramPage[] = [
        { ID: 'p1', Name: 'Main', Order: 0 },
        { ID: 'p2', Name: 'Secondary', Order: 1 },
    ];
    const layers: DiagramLayer[] = [
        { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
        { ID: 'l1-locked', PageID: 'p1', Name: 'Locked', Order: 1, Visible: true, Locked: true },
        { ID: 'l1-hidden', PageID: 'p1', Name: 'Hidden', Order: 2, Visible: false, Locked: false },
        { ID: 'l2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
    ];
    return {
        SchemaVersion: 2,
        ID: 'doc-1',
        Title: 'ICF Test Diagram',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Pages: pages,
        Layers: layers,
        Nodes: [
            makeNode('n1', { Position: { X: 100, Y: 100 } }),
            makeNode('n2', { Position: { X: 400, Y: 100 } }),
            makeNode('n-locked-layer', { PageID: 'p1', LayerID: 'l1-locked', Position: { X: 40, Y: 40 } }),
            makeNode('n-p2', { PageID: 'p2', LayerID: 'l2', Position: { X: 120, Y: 120 } }),
        ],
        Edges: [makeEdge('e1', 'n1', 'n2', { SourcePortID: 'n1-out', TargetPortID: 'n2-in' })],
        Groups: [makeGroup('g1')],
        Annotations: [makeNote('a1', { Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n1' } })],
        ...overrides,
    };
}

function expectSuccess(res: ReturnType<typeof ApplyDiagramOperations>): DiagramOperationCandidate {
    if (!res.Success) {
        throw new Error(`Expected success, got failure [${res.Code}] at index ${res.FailedIndex}: ${res.Message}`);
    }
    return res;
}

function assertExactUndo(doc: DiagramDocument, candidate: DiagramOperationCandidate): void {
    const baseRev = ComputeDiagramRevision(doc);
    expect(candidate.BaseRevision).toBe(baseRev);
    const undone = expectSuccess(
        ApplyDiagramOperations(candidate.Document, candidate.Inverse, {
            ExpectedRevision: candidate.Revision,
            AllowReservedIDs: true,
        }),
    );
    expect(undone.Revision).toBe(baseRev);
    expect(ValidateDiagramDocument(undone.Document)).toEqual([]);
}

describe('ComputeDiagramRevision & Two-Phase Atomic Commit', () => {
    it('produces identical canonical revisions across array permutations and v1/v2 equivalents', () => {
        const doc = baseDoc();
        const permuted: DiagramDocument = {
            ...doc,
            Pages: [...doc.Pages!].reverse(),
            Layers: [...doc.Layers!].reverse(),
            Nodes: [...doc.Nodes].reverse(),
        };
        expect(ComputeDiagramRevision(doc)).toBe(ComputeDiagramRevision(permuted));

        const legacy: DiagramDocument = {
            ID: 'leg',
            Nodes: [{ ...box, ID: 'x', Label: 'X', Kind: 'process', Ports: [] }],
            Edges: [],
            Groups: [],
        };
        const upgraded = expectSuccess(ApplyDiagramOperations(legacy, [])).Document;
        expect(ComputeDiagramRevision(legacy)).toBe(ComputeDiagramRevision(upgraded));
    });

    it('rejects stale expected revisions, permission denials, batch limits, and future schema versions', () => {
        const doc = baseDoc();
        const rev = ComputeDiagramRevision(doc);

        const stale = ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'X' } }, { ExpectedRevision: 'dg-rev-stale' });
        expect(stale).toMatchObject({ Success: false, Code: 'stale-revision', FailedIndex: -1, Revision: rev });

        const denied = ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'X' } }, { CanEdit: false });
        expect(denied).toMatchObject({ Success: false, Code: 'permission-denied', FailedIndex: -1, Revision: rev });

        const tooMany = Array.from({ length: DEFAULT_MAX_OPERATIONS_PER_BATCH + 1 }, () => ({
            Type: 'update_document' as const,
            Changes: { Title: 'T' },
        }));
        const overLimit = ApplyDiagramOperations(doc, tooMany);
        expect(overLimit).toMatchObject({ Success: false, Code: 'batch-limit-exceeded', FailedIndex: -1, Revision: rev });

        expect(() => ComputeDiagramOperationCandidate({ ...doc, SchemaVersion: 3 }, [])).toThrow(/version/i);
    });

    it('detects live divergence during second-phase commit and returns changed IDs', () => {
        const doc = baseDoc();
        const staged = expectSuccess(
            ComputeDiagramOperationCandidate(doc, [{ Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Staged' } }]),
        );
        const committed = expectSuccess(CommitDiagramOperationCandidate(doc, staged));
        expect(committed.Document.Nodes.find((n) => n.ID === 'n1')?.Label).toBe('Staged');

        // Concurrent edit moves n2 while staged candidate was in flight
        const live = expectSuccess(
            ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Concurrent' } }),
        ).Document;
        const failedCommit = CommitDiagramOperationCandidate(live, staged, { BaseDocument: doc });
        expect(failedCommit).toMatchObject({
            Success: false,
            Code: 'stale-revision',
            FailedIndex: -1,
            Revision: ComputeDiagramRevision(live),
            ChangedIDs: ['n2'],
        });

        // Tampering with staged document after staging is rejected
        const tampered: DiagramOperationCandidate = {
            ...staged,
            Document: { ...CloneDiagramValue(staged.Document), Title: 'Tampered' },
        };
        const tamperedRes = CommitDiagramOperationCandidate(doc, tampered);
        expect(tamperedRes).toMatchObject({ Success: false, Code: 'validation-failed' });
    });
});

describe('ID Allocation, Temporary IDs, Immutability, and No Reuse', () => {
    it('resolves temporary IDs strictly in order across page, layer, group, nodes, edge, annotation, and movement', () => {
        const doc = baseDoc();
        let counter = 0;
        const ops: DiagramOperation[] = [
            { Type: 'add_page', TempID: '$p', Page: { Name: 'Flow', Order: 2 }, DefaultLayerTempID: '$l', DefaultLayer: { Name: 'Main', Order: 0, Visible: true, Locked: false } },
            { Type: 'add_group', TempID: '$g', Group: { PageID: '$p', LayerID: '$l', Label: 'Phase 1', Position: { X: 20, Y: 20 }, Size: { Width: 400, Height: 220 } } },
            { Type: 'add_node', TempID: '$n1', Node: { PageID: '$p', LayerID: '$l', GroupID: '$g', Label: 'Start', Position: { X: 40, Y: 60 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_node', TempID: '$n2', Node: { PageID: '$p', LayerID: '$l', GroupID: '$g', Label: 'End', Position: { X: 240, Y: 60 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_edge', TempID: '$e', Edge: { SourceNodeID: '$n1', TargetNodeID: '$n2', Label: 'Next' } },
            { Type: 'add_annotation', TempID: '$a', Annotation: { PageID: '$p', LayerID: '$l', Kind: 'callout', Text: 'Check', Position: { X: 140, Y: 140 }, Size: { Width: 100, Height: 50 }, Anchor: { Kind: 'edge', PageID: '$p', ElementID: '$e' } } },
            { Type: 'move_elements', NodePositions: { $n2: { X: 280, Y: 80 } } },
        ];
        const candidate = expectSuccess(
            ComputeDiagramOperationCandidate(doc, ops, {
                AllocateID: (prefix) => `${prefix}-alloc-${++counter}`,
            }),
        );
        expect(candidate.AllocatedIDs).toEqual({
            $p: 'page-alloc-1',
            $l: 'layer-alloc-2',
            $g: 'group-alloc-3',
            $n1: 'node-alloc-4',
            $n2: 'node-alloc-5',
            $e: 'edge-alloc-6',
            $a: 'annotation-alloc-7',
        });
        expect(candidate.Document.Edges.find((e) => e.ID === 'edge-alloc-6')).toMatchObject({
            SourceNodeID: 'node-alloc-4',
            TargetNodeID: 'node-alloc-5',
            PageID: 'page-alloc-1',
            LayerID: 'layer-alloc-2',
        });
        expect(candidate.Document.Annotations?.find((a) => a.ID === 'annotation-alloc-7')?.Anchor).toEqual({
            Kind: 'edge',
            PageID: 'page-alloc-1',
            ElementID: 'edge-alloc-6',
        });
        assertExactUndo(doc, candidate);
    });

    it('rejects forward TempID references, TempID collisions, duplicate IDs, and ID reuse across same or later batches', () => {
        const doc = baseDoc();
        const rev = ComputeDiagramRevision(doc);

        // Forward reference fails at op 0
        const forward = ApplyDiagramOperations(doc, [
            { Type: 'add_edge', Edge: { SourceNodeID: '$future', TargetNodeID: 'n1' } },
            { Type: 'add_node', TempID: '$future', Node: { Label: 'Late', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } } },
        ]);
        expect(forward).toMatchObject({ Success: false, Code: 'invalid-reference', FailedIndex: 0, Revision: rev });

        // TempID shadowing an existing real ID
        const shadow = ApplyDiagramOperation(doc, {
            Type: 'add_node',
            TempID: 'n1',
            Node: { Label: 'Shadow', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } },
        });
        expect(shadow).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 0 });

        // UUID case-insensitive duplicate detection
        const uuid = 'A1B2C3D4-E5F6-4789-ABCD-0123456789EF';
        const withUuid = expectSuccess(
            ApplyDiagramOperation(doc, { Type: 'add_node', Node: { ID: uuid, Label: 'U', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } } }),
        ).Document;
        const dupUuid = ApplyDiagramOperation(withUuid, {
            Type: 'add_group',
            Group: { ID: uuid.toLowerCase(), Label: 'Dup', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } },
        });
        expect(dupUuid).toMatchObject({ Success: false, Code: 'duplicate-id' });

        // Deleting an ID and reusing it in the same batch is rejected atomically
        const reuseSameBatch = ApplyDiagramOperations(doc, [
            { Type: 'delete_node', NodeID: 'n1', CascadeEdges: true },
            { Type: 'add_node', Node: { ID: 'n1', Label: 'Reused', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } } },
        ]);
        expect(reuseSameBatch).toMatchObject({ Success: false, Code: 'reused-id', FailedIndex: 1, Revision: rev });

        // Reusing a retired ID passed via ReservedIDs is rejected for forward ops, allowed for undo restore
        const afterDelete = expectSuccess(ApplyDiagramOperation(doc, { Type: 'delete_node', NodeID: 'n1', CascadeEdges: true }));
        const reuseNext = ApplyDiagramOperation(
            afterDelete.Document,
            { Type: 'add_node', Node: { ID: 'n1', Label: 'Reused', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } } },
            { ReservedIDs: ['n1'] },
        );
        expect(reuseNext).toMatchObject({ Success: false, Code: 'reused-id', FailedIndex: 0 });
        const restored = expectSuccess(
            ApplyDiagramOperations(afterDelete.Document, afterDelete.Inverse, { ReservedIDs: ['n1'], AllowReservedIDs: true }),
        );
        expect(restored.Revision).toBe(rev);
    });

    it('rejects immutable ID and server-owned fields on adds and updates', () => {
        const doc = baseDoc();
        const cases: DiagramOperation[] = [
            { Type: 'update_node', NodeID: 'n1', Changes: { ID: 'n99' } as unknown as Partial<Omit<DiagramNode, 'ID'>> },
            { Type: 'update_node', NodeID: 'n1', Changes: { RevisionHash: 'forged' } as unknown as Partial<Omit<DiagramNode, 'ID'>> },
            { Type: 'update_document', Changes: { SchemaVersion: 1 } as unknown as Record<string, unknown> },
            { Type: 'update_document', Changes: { __mj_UpdatedAt: '2026-01-01' } as unknown as Record<string, unknown> },
            { Type: 'add_node', Node: { Label: 'X', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, OwnerUserID: 'u1' } as unknown as DiagramNode },
            { Type: 'upsert_layer', Layer: { ID: 'l1', PageID: 'p2', Name: 'Moved', Order: 0, Visible: true, Locked: false } },
        ];
        for (const op of cases) {
            expect(ApplyDiagramOperation(doc, op)).toMatchObject({ Success: false, Code: 'immutable-field', FailedIndex: 0 });
        }
    });
});

describe('Deletion, Explicit Cascades, and Full Deletion Undo', () => {
    it('requires CascadeEdges for connected nodes and undoes cascade deletion, detached anchors, and semantic model in one unit', () => {
        const doc = baseDoc({
            Edges: [
                makeEdge('e1', 'n1', 'n2', { SourcePortID: 'n1-out', TargetPortID: 'n2-in' }),
                makeEdge('e-self', 'n1', 'n1'),
            ],
            Annotations: [
                makeNote('a-node', { Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n1' } }),
                makeNote('a-edge', { Anchor: { Kind: 'edge', PageID: 'p1', ElementID: 'e1' } }),
            ],
            SemanticModel: {
                Kind: 'sequence',
                Participants: ['n1', 'n2'],
                Events: [
                    { Kind: 'call', EdgeID: 'e1' },
                    { Kind: 'note', AnnotationID: 'a-node' },
                ],
            },
        });

        const blocked = ApplyDiagramOperation(doc, { Type: 'delete_node', NodeID: 'n1' });
        expect(blocked).toMatchObject({ Success: false, Code: 'has-incident-edges', FailedIndex: 0 });

        const deleted = expectSuccess(ApplyDiagramOperation(doc, { Type: 'delete_node', NodeID: 'n1', CascadeEdges: true }));
        expect(deleted.Document.Nodes.some((n) => n.ID === 'n1')).toBe(false);
        expect(deleted.Document.Edges).toEqual([]);
        expect(deleted.Document.Annotations?.every((a) => a.Anchor === undefined)).toBe(true);
        expect(deleted.Document.SemanticModel).toEqual({
            Kind: 'sequence',
            Participants: ['n2'],
            Events: [{ Kind: 'note', AnnotationID: 'a-node' }],
        });
        expect(deleted.RemovedIDs.sort()).toEqual(['e-self', 'e1', 'n1']);
        assertExactUndo(doc, deleted);
    });

    it('supports delete_group in both ungroup and nested delete-members modes with exact undo', () => {
        const doc = baseDoc({
            Groups: [
                makeGroup('g-root'),
                makeGroup('g-child', { ParentGroupID: 'g-root' }),
                makeGroup('g-leaf', { ParentGroupID: 'g-child' }),
            ],
            Nodes: [
                makeNode('n1', { GroupID: 'g-leaf' }),
                makeNode('n2', { GroupID: null }),
            ],
            Edges: [makeEdge('e1', 'n1', 'n2')],
            Annotations: [makeNote('a1', { Anchor: { Kind: 'group', PageID: 'p1', ElementID: 'g-child' } })],
            SemanticModel: { Kind: 'flowchart', Directions: { 'g-root': 'TB', 'g-child': 'LR' } },
        });

        const ungrouped = expectSuccess(ApplyDiagramOperation(doc, { Type: 'delete_group', GroupID: 'g-leaf', Mode: 'ungroup' }));
        expect(ungrouped.Document.Nodes.find((n) => n.ID === 'n1')?.GroupID).toBeNull();
        expect(ungrouped.Document.Groups.some((g) => g.ID === 'g-leaf')).toBe(false);
        assertExactUndo(doc, ungrouped);

        const purged = expectSuccess(ApplyDiagramOperation(doc, { Type: 'delete_group', GroupID: 'g-root', Mode: 'delete-members' }));
        expect(purged.Document.Groups).toEqual([]);
        expect(purged.Document.Nodes.map((n) => n.ID)).toEqual(['n2']);
        expect(purged.Document.Edges).toEqual([]);
        expect(purged.Document.Annotations?.[0]?.Anchor).toBeUndefined();
        expect(purged.Document.SemanticModel).toEqual({ Kind: 'flowchart', Directions: {} });
        assertExactUndo(doc, purged);
    });

    it('restores original group membership when undoing add_group with reparented MemberIDs', () => {
        const doc = baseDoc({
            Nodes: [makeNode('n1', { GroupID: 'g1' }), makeNode('n2')],
            Edges: [],
        });
        const added = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'add_group',
                TempID: '$g2',
                Group: { Label: 'New Group', Position: { X: 80, Y: 80 }, Size: { Width: 240, Height: 160 } },
                MemberIDs: ['n1', 'n2'],
            }),
        );
        const g2Id = added.AllocatedIDs.$g2!;
        expect(added.Document.Nodes.find((n) => n.ID === 'n1')?.GroupID).toBe(g2Id);
        expect(added.Document.Nodes.find((n) => n.ID === 'n2')?.GroupID).toBe(g2Id);
        assertExactUndo(doc, added);
    });
});

describe('Movement, Layout, Alignment, Distribution, Cards, and Theme', () => {
    it('moves groups with nested descendants, member nodes, and internal edge waypoints and undoes cleanly', () => {
        const doc = baseDoc({
            Groups: [
                makeGroup('g1', { Position: { X: 50, Y: 50 } }),
                makeGroup('g2', { ParentGroupID: 'g1', Position: { X: 70, Y: 80 } }),
            ],
            Nodes: [
                makeNode('n1', { GroupID: 'g2', Position: { X: 100, Y: 100 } }),
                makeNode('n2', { GroupID: 'g1', Position: { X: 250, Y: 100 } }),
                makeNode('n3', { Position: { X: 500, Y: 100 } }),
            ],
            Edges: [
                makeEdge('e-in', 'n1', 'n2', { Waypoints: [{ X: 180, Y: 140 }] }),
                makeEdge('e-out', 'n2', 'n3'),
            ],
        });
        const moved = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                GroupPositions: { g1: { X: 150, Y: 110 } },
                EdgeWaypoints: { 'e-out': [{ X: 400, Y: 150 }] },
                AnnotationPositions: { a1: { X: 450, Y: 90 } },
                IncludeGroupMembers: true,
            }),
        );
        expect(moved.Document.Groups.find((g) => g.ID === 'g2')?.Position).toEqual({ X: 170, Y: 140 });
        expect(moved.Document.Nodes.find((n) => n.ID === 'n1')?.Position).toEqual({ X: 200, Y: 160 });
        expect(moved.Document.Nodes.find((n) => n.ID === 'n2')?.Position).toEqual({ X: 350, Y: 160 });
        expect(moved.Document.Edges.find((e) => e.ID === 'e-in')?.Waypoints).toEqual([{ X: 280, Y: 200 }]);
        expect(moved.Document.Edges.find((e) => e.ID === 'e-out')?.Waypoints).toEqual([{ X: 400, Y: 150 }]);
        // Undoing must restore e-out.Waypoints back to undefined (not [])!
        assertExactUndo(doc, moved);
    });

    it('supports page/layer-scoped auto_layout, align_nodes, distribute_nodes, and auto_size_groups with exact undo', () => {
        expect(NormalizeDiagramLayoutDirection('TB')).toBe('vertical');
        expect(NormalizeDiagramLayoutDirection('LR')).toBe('horizontal');

        const doc = baseDoc({
            Nodes: [
                makeNode('n1', { GroupID: 'g1', Position: { X: 10, Y: 20 } }),
                makeNode('n2', { GroupID: 'g1', Position: { X: 50, Y: 140 } }),
                makeNode('n3', { Position: { X: 400, Y: 60 } }),
                makeNode('n-locked-layer', { LayerID: 'l1-locked', Position: { X: 48, Y: 48 } }),
                makeNode('n-hidden', { LayerID: 'l1-hidden', Position: { X: 48, Y: 48 } }),
                makeNode('n-p2', { PageID: 'p2', LayerID: 'l2', Position: { X: 777, Y: 888 } }),
            ],
            Edges: [makeEdge('e1', 'n1', 'n2'), makeEdge('e2', 'n2', 'n3')],
        });

        const laid = expectSuccess(ApplyDiagramOperation(doc, { Type: 'auto_layout', PageID: 'p1', Direction: 'TB' }));
        expect(laid.Document.Direction).toBe('vertical');
        // Page 2, locked layer, and hidden layer stayed completely untouched
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-p2')?.Position).toEqual({ X: 777, Y: 888 });
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-locked-layer')?.Position).toEqual({ X: 48, Y: 48 });
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-hidden')?.Position).toEqual({ X: 48, Y: 48 });
        // Editable nodes cleared the visible locked layer obstacle
        for (const id of ['n1', 'n2', 'n3']) {
            expect(laid.Document.Nodes.find((n) => n.ID === id)!.Position.Y).toBeGreaterThanOrEqual(48 + 80);
        }
        assertExactUndo(doc, laid);

        // Standalone AutoLayoutDiagramDocument & AutoSizeDiagramGroups respect PageID & Layers directly
        const directLaid = AutoLayoutDiagramDocument(doc, { PageID: 'p2', Direction: 'horizontal' });
        expect(directLaid.Nodes.find((n) => n.ID === 'n1')?.Position).toEqual({ X: 10, Y: 20 });
        const sizedGroups = AutoSizeDiagramGroups(doc, undefined, { PageID: 'p1' });
        expect(sizedGroups.find((g) => g.ID === 'g1')!.Size.Height).toBeGreaterThan(150);

        const aligned = expectSuccess(ApplyDiagramOperation(doc, { Type: 'align_nodes', NodeIDs: ['n1', 'n2', 'n3'], Alignment: 'top' }));
        expect(aligned.Document.Nodes.find((n) => n.ID === 'n2')?.Position.Y).toBe(20);
        assertExactUndo(doc, aligned);

        const distributed = expectSuccess(ApplyDiagramOperation(doc, { Type: 'distribute_nodes', NodeIDs: ['n1', 'n2', 'n3'], Axis: 'horizontal' }));
        assertExactUndo(doc, distributed);

        // Cross-page align fails cleanly
        expect(ApplyDiagramOperation(doc, { Type: 'align_nodes', NodeIDs: ['n1', 'n-p2'], Alignment: 'left' })).toMatchObject({
            Success: false,
            Code: 'invalid-placement',
        });

        const autoSized = expectSuccess(ApplyDiagramOperation(doc, { Type: 'auto_size_groups', GroupIDs: ['g1'] }));
        assertExactUndo(doc, autoSized);
    });

    it('supports upsert_card, remove_card, apply_brand_kit, and update_document with validation and exact undo', () => {
        const doc = baseDoc();
        const cardRes = expectSuccess(
            ApplyDiagramOperations(doc, [
                { Type: 'upsert_card', NodeID: 'n1', Card: { Kind: 'EntityView', ViewID: 'v-1', EntityName: 'ICF Entries', Display: 'kpi' } },
                { Type: 'upsert_card', AnnotationID: 'a1', Card: { Kind: 'Artifact', ArtifactID: 'art-1', Display: 'link' } },
                { Type: 'apply_brand_kit', Theme: { BrandKitID: 'kit-1', Appearance: 'dark', Tokens: { Accent: '#1264ab' } } },
                { Type: 'update_document', Changes: { Description: 'Updated description', GridSize: 16 } },
            ]),
        );
        expect(cardRes.Document.Nodes.find((n) => n.ID === 'n1')?.Card).toMatchObject({ Kind: 'EntityView', ViewID: 'v-1' });
        expect(cardRes.Document.Theme).toMatchObject({ BrandKitID: 'kit-1', Appearance: 'dark' });
        assertExactUndo(doc, cardRes);

        // Removing card on a Kind:'card' node fails validation unless Kind is also changed in same batch
        const cardNodeDoc = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'add_node',
                Node: { ID: 'c1', Kind: 'card', Label: 'KPI', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 }, Card: { Kind: 'Artifact', ArtifactID: 'a', Display: 'preview' } },
            }),
        ).Document;
        expect(ApplyDiagramOperation(cardNodeDoc, { Type: 'remove_card', NodeID: 'c1' })).toMatchObject({
            Success: false,
            Code: 'validation-failed',
        });
        const converted = expectSuccess(
            ApplyDiagramOperations(cardNodeDoc, [
                { Type: 'update_node', NodeID: 'c1', Changes: { Kind: 'process' } },
                { Type: 'remove_card', NodeID: 'c1' },
            ]),
        );
        expect(converted.Document.Nodes.find((n) => n.ID === 'c1')?.Card).toBeUndefined();
        assertExactUndo(cardNodeDoc, converted);
    });
});

describe('Page & Layer Semantics and Original/Destination Lock Checks', () => {
    it('enforces page/layer deletion, relocation, last-page/last-layer guards, and exact undo', () => {
        const doc = baseDoc({
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
                { ID: 'l1b', PageID: 'p1', Name: 'Overlay', Order: 1, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1', GroupID: 'g1' }),
                makeNode('n2', { PageID: 'p1', LayerID: 'l1b' }),
                makeNode('n-p2', { PageID: 'p2', LayerID: 'l2' }),
                makeNode('ref-p1', { PageID: 'p2', LayerID: 'l2', Kind: 'page-reference', TargetPageID: 'p1' }),
            ],
            Edges: [makeEdge('e1', 'n1', 'n2', { PageID: 'p1', LayerID: 'l1' })],
        });

        // Nonempty layer delete without relocation rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l1b' })).toMatchObject({ Success: false, Code: 'nonempty-layer' });
        // Cross-page MoveToLayerID rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l1b', MoveToLayerID: 'l2' })).toMatchObject({ Success: false, Code: 'invalid-placement' });
        // Last layer on page 2 rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l2' })).toMatchObject({ Success: false, Code: 'last-layer' });

        // Valid same-page layer merge + exact undo
        const mergedLayer = expectSuccess(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l1b', MoveToLayerID: 'l1' }));
        expect(mergedLayer.Document.Nodes.find((n) => n.ID === 'n2')?.LayerID).toBe('l1');
        assertExactUndo(doc, mergedLayer);

        // Nonempty page delete without MoveToPageID rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_page', PageID: 'p1' })).toMatchObject({ Success: false, Code: 'nonempty-page' });
        // Self-relocation rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p1' })).toMatchObject({ Success: false, Code: 'invalid-placement' });
        // Deleting p1 relocating to p2 when ref-p1 is on p2 targeting p1 would self-target -> rejected
        expect(ApplyDiagramOperation(doc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2' })).toMatchObject({ Success: false, Code: 'invalid-reference' });

        // Add page 3, then delete p1 relocating to p3 cleanly (retargeting ref-p1 on p2 -> p3!)
        const withP3 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'add_page', Page: { ID: 'p3', Name: 'Third', Order: 2 }, DefaultLayer: { ID: 'l3', Name: 'L3', Order: 0, Visible: true, Locked: false } })).Document;
        const deletedP1 = expectSuccess(ApplyDiagramOperation(withP3, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p3', MoveToLayerID: 'l3' }));
        expect(deletedP1.Document.Pages?.map((p) => p.ID)).toEqual(['p2', 'p3']);
        expect(deletedP1.Document.Nodes.find((n) => n.ID === 'n1')).toMatchObject({ PageID: 'p3', LayerID: 'l3' });
        expect(deletedP1.Document.Nodes.find((n) => n.ID === 'ref-p1')?.TargetPageID).toBe('p3');
        expect(deletedP1.Document.Annotations?.find((a) => a.ID === 'a1')?.Anchor?.PageID).toBe('p3');
        assertExactUndo(withP3, deletedP1);

        // Deleting last remaining page rejected
        const singlePage = expectSuccess(ApplyDiagramOperation(baseDoc({ Nodes: [], Edges: [], Groups: [], Annotations: [] }), { Type: 'delete_page', PageID: 'p2' })).Document;
        expect(ApplyDiagramOperation(singlePage, { Type: 'delete_page', PageID: 'p1' })).toMatchObject({ Success: false, Code: 'last-page' });
    });

    it('enforces original locks, destination locks, element locks, unlock-only rules, and cascade locks', () => {
        const doc = baseDoc({
            Nodes: [
                makeNode('n1'),
                makeNode('n2', { Locked: true }),
                makeNode('n-locked-layer', { LayerID: 'l1-locked' }),
                makeNode('n-p2', { PageID: 'p2', LayerID: 'l2' }),
            ],
            Edges: [
                makeEdge('e-on-locked', 'n1', 'n-locked-layer', { LayerID: 'l1-locked' }),
            ],
            Annotations: [
                makeNote('a-on-locked', { LayerID: 'l1-locked', Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n1' } }),
            ],
        });

        // Original layer lock blocks update, delete, add, auto_layout, delete_layer, delete_page
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n-locked-layer', Changes: { Label: 'X' } })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'add_node', Node: { LayerID: 'l1-locked', Label: 'X', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 } } })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'auto_layout', LayerID: 'l1-locked' })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l1-locked', MoveToLayerID: 'l1' })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2' })).toMatchObject({ Success: false, Code: 'locked' });

        // Destination layer lock blocks moving an unlocked node into a locked layer
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { LayerID: 'l1-locked' } })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'delete_layer', LayerID: 'l1', MoveToLayerID: 'l1-locked' })).toMatchObject({ Success: false, Code: 'locked' });

        // Element lock blocks move/edit/combined unlock+edit, allows pure unlock
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Nope' } })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n2', Changes: { Locked: false, Label: 'Sneaky' } })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(doc, { Type: 'move_elements', NodePositions: { n2: { X: 500, Y: 500 } } })).toMatchObject({ Success: false, Code: 'locked' });
        const unlocked = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n2', Changes: { Locked: false } }));
        expect(unlocked.Document.Nodes.find((n) => n.ID === 'n2')?.Locked).toBe(false);
        assertExactUndo(doc, unlocked);

        // Lock alone (from Locked: undefined) and lock + rename in one op are both cleanly invertible
        const lockedOnly = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { Locked: true } }));
        assertExactUndo(doc, lockedOnly);
        const lockedAndRenamed = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Sealed', Locked: true } }));
        assertExactUndo(doc, lockedAndRenamed);

        // Creating already-locked nodes, layers, and pages with locked default layers all undo cleanly
        const lockedCreates = expectSuccess(
            ApplyDiagramOperations(doc, [
                { Type: 'add_node', Node: { ID: 'new-locked-n', Label: 'L', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Locked: true } },
                { Type: 'add_page', Page: { ID: 'p-locked-def', Name: 'P', Order: 9 }, DefaultLayer: { ID: 'l-locked-def', Name: 'L', Order: 0, Visible: true, Locked: true } },
                { Type: 'upsert_layer', Layer: { ID: 'l-new-locked', PageID: 'p2', Name: 'NewL', Order: 2, Visible: true, Locked: true } },
            ]),
        );
        assertExactUndo(doc, lockedCreates);

        // Creating a locked layer or locking a layer is cleanly invertible
        const lockLayer = expectSuccess(ApplyDiagramOperation(doc, { Type: 'upsert_layer', Layer: { ID: 'l1', PageID: 'p1', Name: 'Renamed & Locked', Order: 0, Visible: true, Locked: true } }));
        assertExactUndo(doc, lockLayer);
        // Locked layer rejects editing Name while locked, allows pure unlock
        expect(ApplyDiagramOperation(doc, { Type: 'upsert_layer', Layer: { ID: 'l1-locked', PageID: 'p1', Name: 'Hacked', Order: 1, Visible: true, Locked: false } })).toMatchObject({ Success: false, Code: 'locked' });
        const unlockedLayer = expectSuccess(ApplyDiagramOperation(doc, { Type: 'upsert_layer', Layer: { ID: 'l1-locked', PageID: 'p1', Name: 'Locked', Order: 1, Visible: true, Locked: false } }));
        assertExactUndo(doc, unlockedLayer);

        // Cascade lock protection: cannot delete n1 when an incident edge or anchored note is on a locked layer
        expect(ApplyDiagramOperation(doc, { Type: 'delete_node', NodeID: 'n1', CascadeEdges: true })).toMatchObject({ Success: false, Code: 'locked' });

        // Group cascade & move_elements lock protection on locked member node
        const groupedLocked = baseDoc({
            Nodes: [makeNode('n1', { GroupID: 'g1', Locked: true }), makeNode('n2', { GroupID: 'g1' })],
            Edges: [],
            Annotations: [],
        });
        expect(ApplyDiagramOperation(groupedLocked, { Type: 'delete_group', GroupID: 'g1', Mode: 'ungroup' })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(groupedLocked, { Type: 'delete_group', GroupID: 'g1', Mode: 'delete-members' })).toMatchObject({ Success: false, Code: 'locked' });
        expect(ApplyDiagramOperation(groupedLocked, { Type: 'move_elements', GroupPositions: { g1: { X: 200, Y: 200 } }, IncludeGroupMembers: true })).toMatchObject({ Success: false, Code: 'locked' });

        // Adding and undoing an annotation on a document with Annotations: undefined restores exact revision
        const noNotesDoc = baseDoc({ Annotations: undefined });
        const addedNote = expectSuccess(
            ApplyDiagramOperation(noNotesDoc, {
                Type: 'add_annotation',
                Annotation: { ID: 'first-note', Kind: 'sticky', Text: 'Hello', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 60 } },
            }),
        );
        assertExactUndo(noNotesDoc, addedNote);

        // delete_edge and delete_annotation with anchored annotations undo cleanly
        const edgeNoteDoc = baseDoc({
            Annotations: [
                makeNote('a-e', { Anchor: { Kind: 'edge', PageID: 'p1', ElementID: 'e1' } }),
                makeNote('a-a', { Anchor: { Kind: 'annotation', PageID: 'p1', ElementID: 'a-e' } }),
            ],
        });
        assertExactUndo(edgeNoteDoc, expectSuccess(ApplyDiagramOperation(edgeNoteDoc, { Type: 'delete_edge', EdgeID: 'e1' })));
        assertExactUndo(edgeNoteDoc, expectSuccess(ApplyDiagramOperation(edgeNoteDoc, { Type: 'delete_annotation', AnnotationID: 'a-e' })));
    });
});

describe('Atomic Rollback & Multi-Op Consistency', () => {
    it('rolls back earlier staged ops completely when a later op fails on locks, cycles, authorization, or validation', () => {
        const doc = baseDoc();
        const snapshotBefore = CloneDiagramValue(doc);
        const rev = ComputeDiagramRevision(doc);

        // Op 0 locks l1, op 1 tries to edit n1 on l1 -> fails at index 1 and rolls back op 0!
        const lockFail = ApplyDiagramOperations(doc, [
            { Type: 'upsert_layer', Layer: { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: true } },
            { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Should Roll Back' } },
        ]);
        expect(lockFail).toMatchObject({ Success: false, Code: 'locked', FailedIndex: 1, Revision: rev });
        expect(doc).toEqual(snapshotBefore);

        // Op 0 adds g2 -> g1, op 1 creates cycle g1 -> g2 -> fails at index 1
        const cycleFail = ApplyDiagramOperations(doc, [
            { Type: 'add_group', TempID: '$g2', Group: { Label: 'Child', ParentGroupID: 'g1', Position: { X: 80, Y: 80 }, Size: { Width: 120, Height: 80 } } },
            { Type: 'update_group', GroupID: 'g1', Changes: { ParentGroupID: '$g2' } },
        ]);
        expect(cycleFail).toMatchObject({ Success: false, Code: 'invalid-reference', FailedIndex: 1, Revision: rev });
        expect(doc).toEqual(snapshotBefore);

        // Host AuthorizeOperation callback rejects op 2 -> rolls back ops 0 and 1
        const authFail = ApplyDiagramOperations(
            doc,
            [
                { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Step 0' } },
                { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Step 1' } },
                { Type: 'upsert_card', NodeID: 'n1', Card: { Kind: 'Artifact', ArtifactID: 'forbidden', Display: 'preview' } },
            ],
            { AuthorizeOperation: (op) => (op.Type === 'upsert_card' ? 'Card access denied' : null) },
        );
        expect(authFail).toMatchObject({ Success: false, Code: 'permission-denied', FailedIndex: 2, Revision: rev });
        expect(doc).toEqual(snapshotBefore);

        // Invalid reference in op 0 of a multi-op batch reports FailedIndex: 0 (not last op)
        const refFail = ApplyDiagramOperations(doc, [
            { Type: 'update_edge', EdgeID: 'e1', Changes: { SourceNodeID: 'no-such-node' } },
            { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'After' } },
        ]);
        expect(refFail).toMatchObject({ Success: false, Code: 'invalid-reference', FailedIndex: 0, Revision: rev });
        expect(doc).toEqual(snapshotBefore);

        // Multi-op atomic cross-page transfer of group + members + edge + annotation succeeds together
        const crossPageDoc = baseDoc({
            Nodes: [makeNode('n1', { GroupID: 'g1' }), makeNode('n2', { GroupID: 'g1' })],
            Edges: [makeEdge('e1', 'n1', 'n2')],
            Annotations: [makeNote('a1', { Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n1' } })],
        });
        const movedPage = expectSuccess(
            ApplyDiagramOperations(crossPageDoc, [
                { Type: 'update_group', GroupID: 'g1', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'update_node', NodeID: 'n1', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'update_node', NodeID: 'n2', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'update_edge', EdgeID: 'e1', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'update_annotation', AnnotationID: 'a1', Changes: { PageID: 'p2', LayerID: 'l2', Anchor: { Kind: 'node', PageID: 'p2', ElementID: 'n1' } } },
            ]),
        );
        expect(movedPage.Document.Groups[0]?.PageID).toBe('p2');
        expect(movedPage.Document.Edges[0]?.PageID).toBe('p2');
        assertExactUndo(crossPageDoc, movedPage);
    });
});

describe('MaterializeDiagram Deterministic Graph Repair (§2.4.2)', () => {
    it('breaks parent group cycles at the greatest canonical key via ordinal comparison regardless of input order', () => {
        // 3-cycle (a -> b -> c -> a) with high-ID tail (z -> a): MUST break c, preserving tail z -> a!
        const groups = [
            makeGroup('a', { ParentGroupID: 'b' }),
            makeGroup('b', { ParentGroupID: 'c' }),
            makeGroup('c', { ParentGroupID: 'a' }),
            makeGroup('z', { ParentGroupID: 'a' }),
        ];
        const perms = [
            [groups[0]!, groups[1]!, groups[2]!, groups[3]!],
            [groups[3]!, groups[2]!, groups[1]!, groups[0]!],
            [groups[1]!, groups[3]!, groups[0]!, groups[2]!],
        ];
        const results = perms.map((perm) => MaterializeDiagram(baseDoc({ Groups: perm, Nodes: [], Edges: [], Annotations: [] })));
        for (const res of results) {
            expect(res.Repaired).toBe(true);
            expect(res.Diagnostics).toMatchObject([{ Code: 'broke-group-cycle', ElementID: 'c', TargetID: 'a' }]);
            expect(res.Document.Groups.find((g) => g.ID === 'c')?.ParentGroupID).toBeNull();
            expect(res.Document.Groups.find((g) => g.ID === 'z')?.ParentGroupID).toBe('a');
            expect(res.Document.Groups.find((g) => g.ID === 'a')?.ParentGroupID).toBe('b');
            expect(ValidateDiagramDocument(res.Document)).toEqual([]);
            expect(res.Document).toEqual(results[0]!.Document);
            // Idempotence
            const second = MaterializeDiagram(res.Document);
            expect(second.Repaired).toBe(false);
            expect(second.Diagnostics).toEqual([]);
            expect(second.Document).toEqual(res.Document);
        }

        // Mixed-case UUID cycle: canonical key lowercases UUIDs, so BBBBBBBB-... > aaaaaaaa-...
        const uuidLow = 'aaaaaaaa-0000-4000-8000-000000000001';
        const uuidHighUpper = 'BBBBBBBB-0000-4000-8000-000000000002';
        const uuidRes = MaterializeDiagram(
            baseDoc({
                Groups: [
                    makeGroup(uuidLow, { ParentGroupID: uuidHighUpper.toLowerCase() }),
                    makeGroup(uuidHighUpper, { ParentGroupID: uuidLow.toUpperCase() }),
                ],
                Nodes: [],
                Edges: [],
                Annotations: [],
            }),
        );
        expect(uuidRes.Diagnostics).toMatchObject([{ Code: 'broke-group-cycle', ElementID: uuidHighUpper }]);
        expect(uuidRes.Document.Groups.find((g) => g.ID === uuidHighUpper)?.ParentGroupID).toBeNull();
        expect(uuidRes.Document.Groups.find((g) => g.ID === uuidLow)?.ParentGroupID).toBe(uuidHighUpper.toLowerCase());

        // Opaque non-UUID case-sensitive ordinal order: 'Alpha' (65) < 'Zeta' (90) < 'alpha' (97) -> breaks 'alpha'
        const opaque = [
            makeGroup('Alpha', { ParentGroupID: 'Zeta' }),
            makeGroup('Zeta', { ParentGroupID: 'alpha' }),
            makeGroup('alpha', { ParentGroupID: 'Alpha' }),
        ];
        const opaqueRes1 = MaterializeDiagram(baseDoc({ Groups: opaque, Nodes: [], Edges: [], Annotations: [] }));
        const opaqueRes2 = MaterializeDiagram(baseDoc({ Groups: [...opaque].reverse(), Nodes: [], Edges: [], Annotations: [] }));
        expect(opaqueRes1.Diagnostics).toMatchObject([{ Code: 'broke-group-cycle', ElementID: 'alpha' }]);
        expect(opaqueRes2.Document).toEqual(opaqueRes1.Document);

        // Self-cycle + disjoint 2-cycle both break cleanly
        const multiRes = MaterializeDiagram(
            baseDoc({
                Groups: [
                    makeGroup('self', { ParentGroupID: 'self' }),
                    makeGroup('x1', { ParentGroupID: 'x2' }),
                    makeGroup('x2', { ParentGroupID: 'x1' }),
                ],
                Nodes: [],
                Edges: [],
                Annotations: [],
            }),
        );
        expect(multiRes.Diagnostics.map((d) => [d.Code, d.ElementID])).toEqual([
            ['broke-group-cycle', 'self'],
            ['broke-group-cycle', 'x2'],
        ]);
        expect(ValidateDiagramDocument(multiRes.Document)).toEqual([]);
    });

    it('suppresses orphan/cross-page edges, lifts missing/mismatched groups, detaches anchors/ports, repairs pages/layers/semantics without mutating raw input', () => {
        const raw: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'concurrent-doc',
            Pages: [{ ID: 'p1', Name: 'Page 1', Order: 0 }, { ID: 'p2', Name: 'Page 2', Order: 1 }],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l-orphan', PageID: 'deleted-page', Name: 'Orphan', Order: 0, Visible: true, Locked: false },
                // p2 intentionally missing its layer (concurrently deleted)
            ],
            Groups: [
                makeGroup('g-valid', { PageID: 'p1', LayerID: 'l1', ParentGroupID: 'g-deleted' }),
                makeGroup('g-rebound', { PageID: 'deleted-page', LayerID: 'l-orphan' }),
            ],
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1', GroupID: 'g-deleted' }),
                makeNode('n2', { PageID: 'p1', LayerID: 'l1' }),
                makeNode('n-p2', { PageID: 'p2', LayerID: 'l-missing', GroupID: 'g-valid' }),
                makeNode('n-badref', { PageID: 'p1', LayerID: 'l1', Kind: 'page-reference', TargetPageID: 'deleted-page' }),
            ],
            Edges: [
                makeEdge('e-orphan', 'n1', 'n-deleted'),
                makeEdge('e-cross', 'n1', 'n-p2'),
                makeEdge('e-badport', 'n1', 'n2', { PageID: 'p2', LayerID: 'l-missing', SourcePortID: 'ghost-port' }),
            ],
            Annotations: [
                makeNote('a-orphan-edge', { Anchor: { Kind: 'edge', PageID: 'p1', ElementID: 'e-orphan' } }),
                makeNote('a-cross-page', { PageID: 'p1', LayerID: 'l1', Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n-p2' } }),
                makeNote('a-bad-canvas', { PageID: 'p1', LayerID: 'l1', Anchor: { Kind: 'canvas', PageID: 'p2', Point: { X: 10, Y: 10 } } }),
            ],
            SemanticModel: {
                Kind: 'state',
                States: {
                    n1: { Kind: 'composite', ParentID: 'n2' },
                    n2: { Kind: 'composite', ParentID: 'n1' },
                    'n-deleted': { Kind: 'state' },
                },
                Transitions: ['e-orphan', 'e-badport'],
            },
        };
        const rawCopy = CloneDiagramValue(raw);
        const res = MaterializeDiagram(raw);

        // Raw input is NEVER mutated (retained for undo window)
        expect(raw).toEqual(rawCopy);
        expect(res.Repaired).toBe(true);
        expect(res.Suppressed.LayerIDs).toEqual(['l-orphan']);
        expect(res.Suppressed.EdgeIDs.sort()).toEqual(['e-cross', 'e-orphan']);
        expect(ValidateDiagramDocument(res.Document)).toEqual([]);

        // Synthesized layer for p2, lifted groups/nodes, repaired page-reference, rebound valid edge & detached missing port
        expect(res.Document.Layers?.some((l) => l.PageID === 'p2')).toBe(true);
        expect(res.Document.Groups.find((g) => g.ID === 'g-valid')?.ParentGroupID).toBeNull();
        expect(res.Document.Nodes.find((n) => n.ID === 'n1')?.GroupID).toBeNull();
        expect(res.Document.Nodes.find((n) => n.ID === 'n-p2')?.GroupID).toBeNull();
        expect(res.Document.Nodes.find((n) => n.ID === 'n-badref')).toMatchObject({ Kind: 'process' });
        expect(res.Document.Nodes.find((n) => n.ID === 'n-badref')?.TargetPageID).toBeUndefined();
        expect(res.Document.Edges).toHaveLength(1);
        expect(res.Document.Edges[0]).toMatchObject({ ID: 'e-badport', PageID: 'p1', LayerID: 'l1' });
        expect(res.Document.Edges[0]?.SourcePortID).toBeUndefined();
        expect(res.Document.Annotations?.every((a) => a.Anchor === undefined)).toBe(true);

        // Composite state cycle broke at greatest canonical key 'n2' and dangling transition pruned
        expect(res.Document.SemanticModel).toEqual({
            Kind: 'state',
            States: {
                n1: { Kind: 'composite', ParentID: 'n2' },
                n2: { Kind: 'composite' },
            },
            Transitions: ['e-badport'],
        });

        // Idempotent second materialization produces zero diagnostics
        const again = MaterializeDiagram(res.Document);
        expect(again.Repaired).toBe(false);
        expect(again.Diagnostics).toEqual([]);
        expect(again.Suppressed).toEqual({ LayerIDs: [], EdgeIDs: [] });
        expect(again.Document).toEqual(res.Document);
    });

    it('synthesizes missing default page/layer when Pages is empty and preserves valid docs with Repaired: false', () => {
        const emptyPages = MaterializeDiagram({
            SchemaVersion: 2,
            ID: 'empty-pages',
            Pages: [],
            Layers: [],
            Nodes: [makeNode('n1', { PageID: 'gone', LayerID: 'gone-l' })],
            Edges: [],
            Groups: [],
        });
        expect(emptyPages.Repaired).toBe(true);
        expect(emptyPages.Diagnostics.map((d) => d.Code)).toEqual(['synthesized-page', 'synthesized-layer', 'rebound-placement']);
        expect(ValidateDiagramDocument(emptyPages.Document)).toEqual([]);

        // Valid v2 doc with omitted placement on a grouped node and omitted Ports with default port ref needs zero repairs
        const cleanDoc = baseDoc({
            Nodes: [
                makeNode('n1', { GroupID: 'g1', PageID: undefined, LayerID: undefined }),
                { ...makeNode('n2'), Ports: undefined as unknown as DiagramNode['Ports'] },
            ],
            Edges: [makeEdge('e1', 'n1', 'n2', { TargetPortID: 'n2-left' })],
            Annotations: [],
        });
        const cleanRes = MaterializeDiagram(cleanDoc);
        expect(cleanRes.Repaired).toBe(false);
        expect(cleanRes.Diagnostics).toEqual([]);
        expect(cleanRes.Document.Edges[0]?.TargetPortID).toBe('n2-left');
    });

    it('rejects malformed, future-version, duplicate-ID, unsafe-key, and over-budget inputs outright', () => {
        const doc = baseDoc();
        expect(() => MaterializeDiagram({ ...doc, SchemaVersion: 3 })).toThrow(/version/i);
        expect(() => MaterializeDiagram({ ...doc, Nodes: [{ ...makeNode('n1'), Size: { Width: -10, Height: 40 } }] })).toThrow(/geometry/i);
        expect(() => MaterializeDiagram({ ...doc, Nodes: [makeNode('dup'), makeNode('dup')] })).toThrow(/duplicate/i);
        expect(() => MaterializeDiagram({ ...doc, Nodes: [{ ...makeNode('n1'), AccentColor: 'url(evil)' }] })).toThrow(/color/i);
        expect(() => MaterializeDiagram(doc, { MaxTokens: 5 })).toThrow(/limit/i);
        expect(() => MaterializeDiagram({ ...doc, Metadata: JSON.parse('{"__proto__":1}') })).toThrow(/unsafe/i);

        // Semantic model pruning across er, class, flowchart, and sequence dialects
        const erRes = MaterializeDiagram(baseDoc({ SemanticModel: { Kind: 'er', Entities: { n1: [{ Name: 'ID', Type: 'uuid', PK: true }], missing: [{ Name: 'X', Type: 'int' }] } } }));
        expect(erRes.Document.SemanticModel).toEqual({ Kind: 'er', Entities: { n1: [{ Name: 'ID', Type: 'uuid', PK: true }] } });
        const classRes = MaterializeDiagram(baseDoc({ SemanticModel: { Kind: 'class', Classes: { n1: [{ Name: 'Run', Method: true }], ghost: [] }, Relationships: { e1: 'association', ghostEdge: 'composition' } } }));
        expect(classRes.Document.SemanticModel).toEqual({ Kind: 'class', Classes: { n1: [{ Name: 'Run', Method: true }] }, Relationships: { e1: 'association' } });
        const seqRes = MaterializeDiagram(baseDoc({ SemanticModel: { Kind: 'sequence', Participants: ['n1', 'n1', 'ghost'], Events: [{ Kind: 'call', EdgeID: 'e1' }, { Kind: 'call', EdgeID: 'ghost' }, { Kind: 'note', AnnotationID: 'ghostNote' }, { Kind: 'phase', Label: 'P1' }] } }));
        expect(seqRes.Document.SemanticModel).toEqual({ Kind: 'sequence', Participants: ['n1'], Events: [{ Kind: 'call', EdgeID: 'e1' }, { Kind: 'phase', Label: 'P1' }] });
    });
});
