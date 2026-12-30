import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CanonicalDiagramKey, CloneDiagramValue, ComputeDiagramRoutes, DiagramDocumentStore, ValidateDiagramDocument } from '../index.js';
import {
    AutoLayoutDiagramDocument,
    AutoSizeDiagramGroups,
    NormalizeDiagramLayoutDirection,
    type DiagramDocumentLayoutOptions,
} from '../layout.js';
import { MaterializeDiagram } from '../materialize.js';
import { CompareDiagramOrder, DiagramPaintComparator, NormalizeDiagramDocument } from '../model-validation.js';
import {
    ApplyDiagramInverse,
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

function assertExactUndo(doc: DiagramDocument, candidate: DiagramOperationCandidate): DiagramDocument {
    const baseRev = ComputeDiagramRevision(doc);
    expect(candidate.BaseRevision).toBe(baseRev);
    const serializedInverse = JSON.parse(JSON.stringify(candidate.Inverse)) as DiagramOperation[];
    const undone = expectSuccess(
        ApplyDiagramInverse(candidate.Document, serializedInverse, {
            ExpectedRevision: candidate.Revision,
        }),
    );
    expect(undone.Revision).toBe(baseRev);
    expect(ValidateDiagramDocument(undone.Document)).toEqual([]);
    return undone.Document;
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
        // Default call (without BaseDocument) uses the candidate's recorded base and reports only n2, never staged n1
        const defaultFailedCommit = CommitDiagramOperationCandidate(live, staged);
        expect(defaultFailedCommit).toMatchObject({
            Success: false,
            Code: 'stale-revision',
            FailedIndex: -1,
            Revision: ComputeDiagramRevision(live),
            ChangedIDs: ['n2'],
        });
        const failedCommit = CommitDiagramOperationCandidate(live, staged, { BaseDocument: doc });
        expect(failedCommit).toMatchObject({
            Success: false,
            Code: 'stale-revision',
            FailedIndex: -1,
            Revision: ComputeDiagramRevision(live),
            ChangedIDs: ['n2'],
        });
        // Deserialized candidate with unknown base omits ChangedIDs rather than fabricating staged edits as conflicts
        const deserializedStaged = JSON.parse(JSON.stringify(staged)) as DiagramOperationCandidate;
        const unknownBaseCommit = CommitDiagramOperationCandidate(live, deserializedStaged);
        expect(unknownBaseCommit).toMatchObject({
            Success: false,
            Code: 'stale-revision',
            FailedIndex: -1,
            Revision: ComputeDiagramRevision(live),
        });
        expect(unknownBaseCommit.Success ? undefined : unknownBaseCommit.ChangedIDs).toBeUndefined();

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
        // Page-scoped auto_layout leaves document-wide Direction unchanged so other pages are not re-routed
        expect(laid.Document.Direction).toBe('horizontal');
        expect(laid.Document.Nodes.find((n) => n.ID === 'n1')!.Position.Y).toBeLessThan(
            laid.Document.Nodes.find((n) => n.ID === 'n2')!.Position.Y,
        );
        expect(laid.Document.Nodes.find((n) => n.ID === 'n2')!.Position.Y).toBeLessThan(
            laid.Document.Nodes.find((n) => n.ID === 'n3')!.Position.Y,
        );
        expect(laid.Document.Nodes.find((n) => n.ID === 'n1')!.Ports.find((p) => p.Direction === 'output')?.Side).toBe('bottom');
        // Page 2, locked layer, and hidden layer stayed completely untouched
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-p2')?.Position).toEqual({ X: 777, Y: 888 });
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-locked-layer')?.Position).toEqual({ X: 48, Y: 48 });
        expect(laid.Document.Nodes.find((n) => n.ID === 'n-hidden')?.Position).toEqual({ X: 48, Y: 48 });
        // Editable nodes cleared the visible locked layer obstacle
        for (const id of ['n1', 'n2', 'n3']) {
            expect(laid.Document.Nodes.find((n) => n.ID === id)!.Position.Y).toBeGreaterThanOrEqual(48 + 80);
        }
        assertExactUndo(doc, laid);

        // Unscoped document-wide auto_layout DOES update Document.Direction and undoes cleanly
        const docWideLaid = expectSuccess(ApplyDiagramOperation(doc, { Type: 'auto_layout', Direction: 'TB' }));
        expect(docWideLaid.Document.Direction).toBe('vertical');
        assertExactUndo(doc, docWideLaid);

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

    it('preserves v1 stacking order and legacy null fields identically to NormalizeDiagramDocument(doc, { wire: true })', () => {
        const legacyOverlapping: DiagramDocument = {
            SchemaVersion: 1,
            ID: 'v1-stacking',
            Nodes: [
                { ID: 'z', Kind: 'process', Label: 'Bottom Z', Position: { X: 100, Y: 100 }, Size: { Width: 160, Height: 80 }, Ports: [] },
                { ID: 'a', Kind: 'process', Label: 'Top A', Position: { X: 120, Y: 110 }, Size: { Width: 160, Height: 80 }, Ports: [] },
            ],
            Edges: [],
            Groups: [],
        };
        const expectedV1 = NormalizeDiagramDocument(legacyOverlapping, { wire: true });
        const materializedV1 = MaterializeDiagram(legacyOverlapping);
        expect(materializedV1.Repaired).toBe(false);
        expect(materializedV1.Diagnostics).toEqual([]);
        expect(materializedV1.Document).toEqual(expectedV1);
        expect(materializedV1.Document.Nodes.map((n) => [n.ID, n.ZIndex])).toEqual([
            ['z', undefined],
            ['a', 1],
        ]);

        // Legacy undefined SchemaVersion with Groups: null, Ports: null, and implicit default port ref
        const legacyNulls = {
            ID: 'v1-nulls',
            Nodes: [
                { ID: 'z', Kind: 'process', Label: 'Z', Position: { X: 0, Y: 0 }, Size: { Width: 140, Height: 70 }, Ports: null },
                { ID: 'a', Kind: 'process', Label: 'A', Position: { X: 20, Y: 20 }, Size: { Width: 140, Height: 70 }, Ports: [] },
            ],
            Edges: [{ ID: 'e1', SourceNodeID: 'z', TargetNodeID: 'a', SourcePortID: 'z-right' }],
            Groups: null,
        } as unknown as DiagramDocument;
        const expectedNulls = NormalizeDiagramDocument(legacyNulls, { wire: true });
        const materializedNulls = MaterializeDiagram(legacyNulls);
        expect(materializedNulls.Repaired).toBe(false);
        expect(materializedNulls.Diagnostics).toEqual([]);
        expect(materializedNulls.Document).toEqual(expectedNulls);
        expect(materializedNulls.Document.Edges[0]?.SourcePortID).toBe('z-right');

        // v2 documents still reject Groups: null and Ports: null
        expect(() => MaterializeDiagram({ ...baseDoc(), Groups: null as unknown as DiagramGroup[] })).toThrow(/expected array/i);
        expect(() =>
            MaterializeDiagram({
                ...baseDoc(),
                Nodes: [{ ...makeNode('n1'), Ports: null as unknown as DiagramNode['Ports'] }],
            }),
        ).toThrow(/expected array/i);
    });

    it('deterministically repairs concurrent Kind/payload mismatches with diagnostics and stays idempotent', () => {
        const merged = baseDoc({
            Nodes: [
                makeNode('n-stray-target', { Kind: 'process', TargetPageID: 'p2' }),
                makeNode('n-empty-card', { Kind: 'card', Card: undefined }),
            ],
            Edges: [],
            Groups: [],
            Annotations: [
                makeNote('a-sticky-card', {
                    Kind: 'sticky',
                    Card: { Kind: 'Artifact', ArtifactID: 'art-1', Display: 'link' },
                }),
                makeNote('a-callout-card', {
                    Kind: 'callout',
                    Card: { Kind: 'Artifact', ArtifactID: 'art-2', Display: 'preview' },
                }),
            ],
        });
        const res = MaterializeDiagram(merged);
        expect(res.Repaired).toBe(true);
        expect(ValidateDiagramDocument(res.Document)).toEqual([]);
        expect(res.Diagnostics.map((d) => [d.Code, d.ElementID])).toEqual([
            ['repaired-card-mismatch', 'n-empty-card'],
            ['repaired-page-reference', 'n-stray-target'],
            ['repaired-card-mismatch', 'a-sticky-card'],
        ]);
        expect(res.Document.Nodes.find((n) => n.ID === 'n-stray-target')?.TargetPageID).toBeUndefined();
        expect(res.Document.Nodes.find((n) => n.ID === 'n-empty-card')?.Kind).toBe('process');
        expect(res.Document.Annotations?.find((a) => a.ID === 'a-sticky-card')?.Card).toBeUndefined();
        expect(res.Document.Annotations?.find((a) => a.ID === 'a-callout-card')?.Card).toEqual({
            Kind: 'Artifact',
            ArtifactID: 'art-2',
            Display: 'preview',
        });

        const second = MaterializeDiagram(res.Document);
        expect(second.Repaired).toBe(false);
        expect(second.Diagnostics).toEqual([]);
        expect(second.Document).toEqual(res.Document);

        // Malformed payload types still fail rather than being silently dropped
        expect(() =>
            MaterializeDiagram(
                baseDoc({
                    Nodes: [makeNode('n-bad', { Kind: 'process', TargetPageID: 42 as unknown as string })],
                    Edges: [],
                    Annotations: [],
                }),
            ),
        ).toThrow();
        expect(() =>
            MaterializeDiagram(
                baseDoc({
                    Annotations: [makeNote('a-bad', { Kind: 'sticky', Card: 'not-a-card' as unknown as DiagramAnnotation['Card'] })],
                }),
            ),
        ).toThrow();
    });
});

describe('Regression Coverage: Large Inverses, JSON Clear, Locked Groups, and Mixed-Case UUID Undo', () => {
    it('applies default-options undo cleanly over >100 elements for cascade delete, delete-members, page relocation, and auto_layout while keeping forward batch cap', () => {
        const count = 105;

        // 1. Cascade delete_node over 106 nodes / 105 incident edges (>100 inverse ops)
        const cascadeNodes = [makeNode('hub', { Position: { X: 50, Y: 50 } })];
        const cascadeEdges: DiagramEdge[] = [];
        for (let i = 0; i < count; i++) {
            const nid = `spoke-${String(i).padStart(3, '0')}`;
            cascadeNodes.push(makeNode(nid, { Position: { X: 300 + (i % 10) * 180, Y: Math.floor(i / 10) * 110 } }));
            cascadeEdges.push(makeEdge(`edge-${String(i).padStart(3, '0')}`, 'hub', nid));
        }
        const cascadeDoc = baseDoc({ Nodes: cascadeNodes, Edges: cascadeEdges, Groups: [], Annotations: [] });
        const cascadeCandidate = expectSuccess(
            ApplyDiagramOperation(cascadeDoc, { Type: 'delete_node', NodeID: 'hub', CascadeEdges: true }),
        );
        expect(cascadeCandidate.Inverse.length).toBe(count + 1);
        const cascadeUndone = expectSuccess(
            ApplyDiagramInverse(cascadeCandidate.Document, cascadeCandidate.Inverse, { ExpectedRevision: cascadeCandidate.Revision }),
        );
        expect(cascadeUndone.Revision).toBe(cascadeCandidate.BaseRevision);
        expect(ValidateDiagramDocument(cascadeUndone.Document)).toEqual([]);

        // Forward batches over 100 operations STILL fail even with AllowReservedIDs: true
        const forwardOverLimit = ApplyDiagramOperations(cascadeCandidate.Document, cascadeCandidate.Inverse, {
            ExpectedRevision: cascadeCandidate.Revision,
            AllowReservedIDs: true,
        });
        expect(forwardOverLimit).toMatchObject({ Success: false, Code: 'batch-limit-exceeded', FailedIndex: -1 });

        // 2. delete_group (delete-members) over >100 elements
        const groupNodes = Array.from({ length: count }, (_, i) =>
            makeNode(`gn-${String(i).padStart(3, '0')}`, { GroupID: 'g-large', Position: { X: (i % 10) * 180, Y: Math.floor(i / 10) * 100 } }),
        );
        const groupDoc = baseDoc({
            Groups: [makeGroup('g-large')],
            Nodes: groupNodes,
            Edges: [makeEdge('ge-0', 'gn-000', 'gn-001')],
            Annotations: [],
        });
        const deleteMembersCandidate = expectSuccess(
            ApplyDiagramOperation(groupDoc, { Type: 'delete_group', GroupID: 'g-large', Mode: 'delete-members' }),
        );
        expect(deleteMembersCandidate.Inverse.length).toBeGreaterThan(DEFAULT_MAX_OPERATIONS_PER_BATCH);
        assertExactUndo(groupDoc, deleteMembersCandidate);

        // 3. delete_page relocation over >100 elements
        const pageNodes = [
            ...Array.from({ length: count }, (_, i) =>
                makeNode(`pn-${String(i).padStart(3, '0')}`, { PageID: 'p1', LayerID: 'l1', Position: { X: (i % 10) * 180, Y: Math.floor(i / 10) * 100 } }),
            ),
            makeNode('p2-anchor', { PageID: 'p2', LayerID: 'l2' }),
        ];
        const pageDoc = baseDoc({
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: pageNodes,
            Edges: [],
            Annotations: [],
        });
        const pageCandidate = expectSuccess(
            ApplyDiagramOperation(pageDoc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2', MoveToLayerID: 'l2' }),
        );
        expect(pageCandidate.Inverse.length).toBeGreaterThan(DEFAULT_MAX_OPERATIONS_PER_BATCH);
        assertExactUndo(pageDoc, pageCandidate);

        // 4. auto_layout over >100 elements
        const layoutNodes = Array.from({ length: count }, (_, i) =>
            makeNode(`ln-${String(i).padStart(3, '0')}`, { Position: { X: 10, Y: 10 } }),
        );
        const layoutEdges = Array.from({ length: count - 1 }, (_, i) =>
            makeEdge(`le-${String(i).padStart(3, '0')}`, `ln-${String(i).padStart(3, '0')}`, `ln-${String(i + 1).padStart(3, '0')}`),
        );
        const layoutDoc = baseDoc({ Groups: [], Nodes: layoutNodes, Edges: layoutEdges, Annotations: [] });
        const layoutCandidate = expectSuccess(
            ApplyDiagramOperation(layoutDoc, { Type: 'auto_layout', PageID: 'p1', Direction: 'TB' }),
        );
        expect(layoutCandidate.Inverse.length).toBeGreaterThan(DEFAULT_MAX_OPERATIONS_PER_BATCH);
        assertExactUndo(layoutDoc, layoutCandidate);

        // Redo via ApplyDiagramInverse also succeeds over >100 elements
        const undoneLayout = expectSuccess(
            ApplyDiagramInverse(layoutCandidate.Document, layoutCandidate.Inverse, { ExpectedRevision: layoutCandidate.Revision }),
        );
        const redoneLayout = expectSuccess(
            ApplyDiagramInverse(undoneLayout.Document, undoneLayout.Inverse, { ExpectedRevision: undoneLayout.Revision }),
        );
        expect(redoneLayout.Revision).toBe(layoutCandidate.Revision);
    });

    it('supports JSON-safe Clear on update operations and restores exact base revisions after JSON serialization of inverses', () => {
        const doc = baseDoc({
            Description: 'Initial desc',
            Nodes: [makeNode('n1', { Subtitle: 'Initial sub' }), makeNode('n2')],
            Edges: [makeEdge('e1', 'n1', 'n2', { Label: 'Flow', Waypoints: [{ X: 250, Y: 120 }] })],
            Groups: [makeGroup('g1', { Subtitle: 'Group sub' })],
            Annotations: [makeNote('a1', { Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n1' } })],
        });

        // Setting previously absent optional fields and clearing existing ones through pure JSON payloads
        const forwardOps = JSON.parse(
            JSON.stringify([
                { Type: 'update_node', NodeID: 'n2', Changes: { Subtitle: 'Added sub', Locked: true } },
                { Type: 'update_node', NodeID: 'n1', Clear: ['Subtitle'] },
                { Type: 'update_edge', EdgeID: 'e1', Clear: ['Label', 'Waypoints'] },
                { Type: 'update_group', GroupID: 'g1', Clear: ['Subtitle'] },
                { Type: 'update_annotation', AnnotationID: 'a1', Clear: ['Anchor'] },
                { Type: 'update_page', PageID: 'p1', Changes: { BackgroundToken: '--mj-bg-canvas' } },
                { Type: 'update_document', Clear: ['Description'] },
            ]),
        ) as DiagramOperation[];

        const candidate = expectSuccess(ApplyDiagramOperations(doc, forwardOps));
        expect(candidate.Document.Nodes.find((n) => n.ID === 'n1')?.Subtitle).toBeUndefined();
        expect(candidate.Document.Nodes.find((n) => n.ID === 'n2')?.Subtitle).toBe('Added sub');
        expect(candidate.Document.Edges[0]?.Label).toBeUndefined();
        expect(candidate.Document.Edges[0]?.Waypoints).toBeUndefined();
        expect(candidate.Document.Groups[0]?.Subtitle).toBeUndefined();
        expect(candidate.Document.Annotations?.[0]?.Anchor).toBeUndefined();
        expect(candidate.Document.Description).toBeUndefined();

        // JSON round-trip of Inverse restores exact BaseRevision (including deleting previously-absent Locked & Subtitle)
        const jsonInverse = JSON.parse(JSON.stringify(candidate.Inverse)) as DiagramOperation[];
        const undone = expectSuccess(
            ApplyDiagramInverse(candidate.Document, jsonInverse, { ExpectedRevision: candidate.Revision }),
        );
        expect(undone.Revision).toBe(candidate.BaseRevision);
        expect(undone.Document).toEqual(NormalizeDiagramDocument(doc, { wire: true }));

        // Clear validation rejects immutable, conflicting, and placement fields
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Clear: ['PageID'] })).toMatchObject({
            Success: false,
            Code: 'invalid-placement',
        });
        expect(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Changes: { Subtitle: 'X' }, Clear: ['Subtitle'] })).toMatchObject({
            Success: false,
            Code: 'invalid-operation',
        });
        expect(
            ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n1', Clear: ['ID' as unknown as keyof Omit<DiagramNode, 'ID'>] }),
        ).toMatchObject({ Success: false, Code: 'immutable-field' });
    });

    it('blocks all membership changes on locked groups across nodes and nested groups while allowing unlock and non-membership edits', () => {
        const doc = baseDoc({
            Groups: [
                makeGroup('g-locked', { Locked: true }),
                makeGroup('g-child', { ParentGroupID: 'g-locked' }),
                makeGroup('g-free'),
            ],
            Nodes: [
                makeNode('n-member', { GroupID: 'g-locked' }),
                makeNode('n-free'),
            ],
            Edges: [],
            Annotations: [],
        });

        // Every attempt to alter membership of g-locked must fail with 'locked'
        const blockedOps: DiagramOperation[] = [
            { Type: 'add_node', Node: { ID: 'n-new', GroupID: 'g-locked', Label: 'New', Position: { X: 80, Y: 80 }, Size: { Width: 100, Height: 60 } } },
            { Type: 'update_node', NodeID: 'n-free', Changes: { GroupID: 'g-locked' } },
            { Type: 'update_node', NodeID: 'n-member', Changes: { GroupID: null } },
            { Type: 'update_node', NodeID: 'n-member', Clear: ['GroupID'] },
            { Type: 'update_node', NodeID: 'n-member', Changes: { GroupID: 'g-free' } },
            { Type: 'delete_node', NodeID: 'n-member' },
            { Type: 'add_group', Group: { ID: 'g-new', ParentGroupID: 'g-locked', Label: 'Sub', Position: { X: 80, Y: 80 }, Size: { Width: 120, Height: 80 } } },
            { Type: 'add_group', Group: { ID: 'g-steal-node', Label: 'Steal', Position: { X: 80, Y: 80 }, Size: { Width: 120, Height: 80 } }, MemberIDs: ['n-member'] },
            { Type: 'add_group', Group: { ID: 'g-steal-group', Label: 'StealG', Position: { X: 80, Y: 80 }, Size: { Width: 120, Height: 80 } }, MemberIDs: ['g-child'] },
            { Type: 'update_group', GroupID: 'g-free', Changes: { ParentGroupID: 'g-locked' } },
            { Type: 'update_group', GroupID: 'g-child', Changes: { ParentGroupID: null } },
            { Type: 'update_group', GroupID: 'g-child', Clear: ['ParentGroupID'] },
            { Type: 'update_group', GroupID: 'g-child', Changes: { ParentGroupID: 'g-free' } },
            { Type: 'delete_group', GroupID: 'g-child', Mode: 'ungroup' },
            { Type: 'delete_group', GroupID: 'g-child', Mode: 'delete-members' },
        ];
        for (const op of blockedOps) {
            expect(ApplyDiagramOperation(doc, op)).toMatchObject({ Success: false, Code: 'locked', FailedIndex: 0 });
        }

        // Non-membership edit on an unlocked member of a locked group still succeeds
        const renamedMember = expectSuccess(
            ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n-member', Changes: { Label: 'Renamed' } }),
        );
        assertExactUndo(doc, renamedMember);

        // Creating a new locked group with unlocked members is cleanly invertible (unlocks group before restoring members)
        const lockedWithMember = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'add_group',
                Group: { ID: 'g-new-locked', Label: 'Sealed', Locked: true, Position: { X: 80, Y: 80 }, Size: { Width: 200, Height: 140 } },
                MemberIDs: ['n-free'],
            }),
        );
        assertExactUndo(doc, lockedWithMember);
    });

    it('restores exact base revision on undo when UUID references use mixed casing across groups, nodes, edges, pages, and layers', () => {
        const pageUpper = '11111111-1111-4111-8111-111111111111';
        const page2Upper = '22222222-2222-4222-8222-222222222222';
        const layerUpper = '33333333-3333-4333-8333-333333333333';
        const layer2Upper = '44444444-4444-4444-8444-444444444444';
        const groupUpper = 'AAAAAAAA-0000-4000-8000-000000000001';
        const subGroupUpper = 'BBBBBBBB-0000-4000-8000-000000000002';
        const nodeAUpper = 'CCCCCCCC-0000-4000-8000-000000000003';
        const nodeBUpper = 'DDDDDDDD-0000-4000-8000-000000000004';
        const edgeUpper = 'EEEEEEEE-0000-4000-8000-000000000005';

        const mixedDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'mixed-case-uuid-doc',
            Pages: [
                { ID: pageUpper, Name: 'Main', Order: 0 },
                { ID: page2Upper, Name: 'Other', Order: 1 },
            ],
            Layers: [
                { ID: layerUpper, PageID: pageUpper.toLowerCase(), Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: layer2Upper, PageID: page2Upper, Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                makeGroup(groupUpper, { PageID: pageUpper.toLowerCase(), LayerID: layerUpper.toLowerCase() }),
                makeGroup(subGroupUpper, {
                    PageID: pageUpper.toLowerCase(),
                    LayerID: layerUpper.toLowerCase(),
                    ParentGroupID: groupUpper.toLowerCase(),
                }),
            ],
            Nodes: [
                makeNode(nodeAUpper, {
                    PageID: pageUpper.toLowerCase(),
                    LayerID: layerUpper.toLowerCase(),
                    GroupID: groupUpper.toLowerCase(),
                }),
                makeNode(nodeBUpper, {
                    PageID: pageUpper.toLowerCase(),
                    LayerID: layerUpper.toLowerCase(),
                }),
            ],
            Edges: [
                makeEdge(edgeUpper, nodeAUpper.toLowerCase(), nodeBUpper.toLowerCase(), {
                    PageID: pageUpper.toLowerCase(),
                    LayerID: layerUpper.toLowerCase(),
                    SourcePortID: `${nodeAUpper.toLowerCase()}-out`,
                    TargetPortID: `${nodeBUpper.toLowerCase()}-in`,
                }),
            ],
            Annotations: [],
        };

        // Ungrouping uppercase group referenced in lowercase restores exact base revision
        const ungrouped = expectSuccess(
            ApplyDiagramOperation(mixedDoc, { Type: 'delete_group', GroupID: groupUpper.toLowerCase(), Mode: 'ungroup' }),
        );
        assertExactUndo(mixedDoc, ungrouped);

        // Deleting edge with lowercase endpoint/page/layer UUIDs restores exact base revision
        const deletedEdge = expectSuccess(
            ApplyDiagramOperation(mixedDoc, { Type: 'delete_edge', EdgeID: edgeUpper.toLowerCase() }),
        );
        assertExactUndo(mixedDoc, deletedEdge);

        // Cascade deleting node with mixed-case refs restores exact base revision
        const deletedNode = expectSuccess(
            ApplyDiagramOperation(mixedDoc, { Type: 'delete_node', NodeID: nodeAUpper.toLowerCase(), CascadeEdges: true }),
        );
        assertExactUndo(mixedDoc, deletedNode);

        // Deleting page with mixed-case layer/item PageIDs restores exact base revision
        const deletedPage = expectSuccess(
            ApplyDiagramOperation(mixedDoc, {
                Type: 'delete_page',
                PageID: pageUpper.toLowerCase(),
                MoveToPageID: page2Upper.toLowerCase(),
                MoveToLayerID: layer2Upper.toLowerCase(),
            }),
        );
        assertExactUndo(mixedDoc, deletedPage);
    });
});

describe('Regression Coverage: Multi-Op Inverse Replay, ZIndex Store Parity, and Move Alias Duplicates (F-1, F-2, F-3)', () => {
    it('F-1: undoes valid multi-op batches whose inverse passes through transient cross-page, cross-layer, card-kind, and target-page states', () => {
        // (a1) Edge e1 joins n1 and n2 on p1: move n1 to p2/l2 then delete_edge e1
        const docA = baseDoc({ Annotations: [] });
        const batchA1 = expectSuccess(
            ApplyDiagramOperations(docA, [
                { Type: 'update_node', NodeID: 'n1', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'delete_edge', EdgeID: 'e1' },
            ]),
        );
        assertExactUndo(docA, batchA1);

        // (a2) Move n1 to p2/l2 then cascade-delete n2 (which deletes e1)
        const batchA2 = expectSuccess(
            ApplyDiagramOperations(docA, [
                { Type: 'update_node', NodeID: 'n1', Changes: { PageID: 'p2', LayerID: 'l2' } },
                { Type: 'delete_node', NodeID: 'n2', CascadeEdges: true },
            ]),
        );
        assertExactUndo(docA, batchA2);

        // (a3) Repoint e1 to a node on p2 then delete e1
        const batchA3 = expectSuccess(
            ApplyDiagramOperations(docA, [
                { Type: 'update_edge', EdgeID: 'e1', Changes: { TargetNodeID: 'n-p2' } },
                { Type: 'delete_edge', EdgeID: 'e1' },
            ]),
        );
        assertExactUndo(docA, batchA3);

        // (b) Node n1 and child group g2 are in group g1 on l1; move g1 to l1b then delete n1, g2, or g1 (delete-members)
        const docB = baseDoc({
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
                { ID: 'l1b', PageID: 'p1', Name: 'Secondary', Order: 1, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                makeGroup('g1', { PageID: 'p1', LayerID: 'l1' }),
                makeGroup('g2', { PageID: 'p1', LayerID: 'l1', ParentGroupID: 'g1' }),
            ],
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1', GroupID: 'g1' }),
                makeNode('n2', { PageID: 'p1', LayerID: 'l1', GroupID: 'g2' }),
            ],
            Edges: [],
            Annotations: [],
        });
        const batchB1 = expectSuccess(
            ApplyDiagramOperations(docB, [
                { Type: 'update_group', GroupID: 'g1', Changes: { LayerID: 'l1b' } },
                { Type: 'delete_node', NodeID: 'n1' },
                { Type: 'update_group', GroupID: 'g2', Changes: { LayerID: 'l1b' } },
                { Type: 'update_node', NodeID: 'n2', Changes: { LayerID: 'l1b' } },
            ]),
        );
        assertExactUndo(docB, batchB1);

        const batchB2 = expectSuccess(
            ApplyDiagramOperations(docB, [
                { Type: 'update_group', GroupID: 'g1', Changes: { LayerID: 'l1b' } },
                { Type: 'delete_group', GroupID: 'g1', Mode: 'delete-members' },
            ]),
        );
        assertExactUndo(docB, batchB2);

        const batchB3 = expectSuccess(
            ApplyDiagramOperations(docB, [
                { Type: 'update_group', GroupID: 'g1', Changes: { LayerID: 'l1b' } },
                { Type: 'delete_group', GroupID: 'g2', Mode: 'delete-members' },
                { Type: 'update_node', NodeID: 'n1', Changes: { LayerID: 'l1b' } },
            ]),
        );
        assertExactUndo(docB, batchB3);

        // (c) Callout a1 has a card: change Kind to sticky then remove_card
        const docC = baseDoc({
            Annotations: [
                makeNote('a1', {
                    Kind: 'callout',
                    Card: { Kind: 'Artifact', ArtifactID: 'art-1', Display: 'link' },
                }),
            ],
        });
        const batchC = expectSuccess(
            ApplyDiagramOperations(docC, [
                { Type: 'update_annotation', AnnotationID: 'a1', Changes: { Kind: 'sticky' } },
                { Type: 'remove_card', AnnotationID: 'a1' },
            ]),
        );
        expect(batchC.Document.Annotations?.[0]?.Card).toBeUndefined();
        expect(batchC.Document.Annotations?.[0]?.Kind).toBe('sticky');
        assertExactUndo(docC, batchC);

        // (d) n1 is a page-reference to p2: change Kind to process, delete empty p2, then clear TargetPageID
        const docD = baseDoc({
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1', Kind: 'page-reference', TargetPageID: 'p2' }),
            ],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const batchD = expectSuccess(
            ApplyDiagramOperations(docD, [
                { Type: 'update_node', NodeID: 'n1', Changes: { Kind: 'process' } },
                { Type: 'delete_page', PageID: 'p2' },
                { Type: 'update_node', NodeID: 'n1', Clear: ['TargetPageID'] },
            ]),
        );
        expect(batchD.Document.Pages?.map((p) => p.ID)).toEqual(['p1']);
        expect(batchD.Document.Nodes[0]?.TargetPageID).toBeUndefined();
        assertExactUndo(docD, batchD);

        // ApplyDiagramInverse STILL enforces final relational validation, locks, permissions, and ID uniqueness
        const badInverseFinal = ApplyDiagramInverse(docA, [
            { Type: 'update_node', NodeID: 'n1', Changes: { PageID: 'p2', LayerID: 'l2' } },
        ]);
        expect(badInverseFinal).toMatchObject({ Success: false, Code: 'validation-failed' });
        const lockedInverse = ApplyDiagramInverse(docA, [
            { Type: 'update_node', NodeID: 'n-locked-layer', Changes: { Label: 'Blocked' } },
        ]);
        expect(lockedInverse).toMatchObject({ Success: false, Code: 'locked' });
    });

    it('F-2: assigns append ZIndex parity with DiagramDocumentStore on forward adds, keeps adopted revision equal, and never re-ranks inverse restores', () => {
        // Node a at ZIndex 5: adding node b without ZIndex gives b ZIndex 5 matching DiagramDocumentStore.AddNode
        const doc = baseDoc({
            Nodes: [makeNode('a', { ZIndex: 5 })],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const newNode = makeNode('b');
        const store = new DiagramDocumentStore(doc);
        store.AddNode(newNode);
        const storeNodeB = store.Document.Nodes.find((n) => n.ID === 'b');

        const added = expectSuccess(ApplyDiagramOperation(doc, { Type: 'add_node', Node: newNode }));
        const opNodeB = added.Document.Nodes.find((n) => n.ID === 'b');
        expect(opNodeB?.ZIndex).toBe(5);
        expect(opNodeB?.ZIndex).toBe(storeNodeB?.ZIndex);
        expect(ComputeDiagramRevision(store.Document)).toBe(added.Revision);

        // Adopting candidate.Document into a store initialized from doc preserves candidate.Revision exactly
        const adoptStore = new DiagramDocumentStore(doc);
        adoptStore.ReplaceDocument(added.Document, { PreserveHistory: true, RecordInHistory: true });
        expect(ComputeDiagramRevision(adoptStore.Document)).toBe(added.Revision);
        assertExactUndo(doc, added);

        // Adding a node whose ID sorts before an existing higher-ZIndex node ('a' < 'z') gets ZIndex 6 and paints in front
        const docZ = baseDoc({
            Nodes: [makeNode('z', { ZIndex: 5 })],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const addBeforeZ = expectSuccess(ApplyDiagramOperation(docZ, { Type: 'add_node', Node: makeNode('a') }));
        const storeZ = new DiagramDocumentStore(docZ);
        storeZ.AddNode(makeNode('a'));
        expect(addBeforeZ.Document.Nodes.find((n) => n.ID === 'a')?.ZIndex).toBe(6);
        expect(ComputeDiagramRevision(storeZ.Document)).toBe(addBeforeZ.Revision);
        assertExactUndo(docZ, addBeforeZ);

        // Adding a lower-ID node on a layer with an existing annotation (even locked) bumps peer ZIndex and still undoes/redoes cleanly
        const docWithLockedNote = baseDoc({
            Nodes: [makeNode('n1'), makeNode('n2')],
            Edges: [],
            Groups: [],
            Annotations: [makeNote('a1', { Locked: true })],
        });
        const addAlpha = expectSuccess(ApplyDiagramOperation(docWithLockedNote, { Type: 'add_node', Node: makeNode('alpha') }));
        const storeAlpha = new DiagramDocumentStore(docWithLockedNote);
        storeAlpha.AddNode(makeNode('alpha'));
        expect(ComputeDiagramRevision(storeAlpha.Document)).toBe(addAlpha.Revision);
        assertExactUndo(docWithLockedNote, addAlpha);
        const undoneAlpha = expectSuccess(
            ApplyDiagramInverse(addAlpha.Document, addAlpha.Inverse, { ExpectedRevision: addAlpha.Revision }),
        );
        const redoneAlpha = expectSuccess(
            ApplyDiagramInverse(undoneAlpha.Document, undoneAlpha.Inverse, { ExpectedRevision: undoneAlpha.Revision }),
        );
        expect(redoneAlpha.Revision).toBe(addAlpha.Revision);

        // Adding a lower-ID node and locking its layer in the same batch still undoes peer ZIndex bumps cleanly
        const addAndLockLayer = expectSuccess(
            ApplyDiagramOperations(docWithLockedNote, [
                { Type: 'add_node', Node: makeNode('alpha') },
                { Type: 'upsert_layer', Layer: { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: true } },
            ]),
        );
        assertExactUndo(docWithLockedNote, addAndLockLayer);

        // Restoring a deleted element that had omitted ZIndex (behind a ZIndex 5 peer) must NOT re-rank it to 5
        const docBehind = baseDoc({
            Nodes: [makeNode('a', { ZIndex: 5 }), makeNode('b')],
            Edges: [],
            Groups: [],
            Annotations: [],
        });
        const deletedBehind = expectSuccess(ApplyDiagramOperation(docBehind, { Type: 'delete_node', NodeID: 'b' }));
        const undoneBehind = expectSuccess(
            ApplyDiagramInverse(deletedBehind.Document, deletedBehind.Inverse, { ExpectedRevision: deletedBehind.Revision }),
        );
        expect(undoneBehind.Revision).toBe(deletedBehind.BaseRevision);
        expect(undoneBehind.Document.Nodes.find((n) => n.ID === 'b')?.ZIndex).toBeUndefined();
    });

    it('F-3: rejects duplicate mixed-case UUID aliases in move_elements across nodes, groups, annotations, and edge waypoints', () => {
        const nodeUuid = 'AAAAAAAA-0000-4000-8000-000000000001';
        const node2Uuid = 'BBBBBBBB-0000-4000-8000-000000000002';
        const groupUuid = 'CCCCCCCC-0000-4000-8000-000000000003';
        const edgeUuid = 'DDDDDDDD-0000-4000-8000-000000000004';
        const noteUuid = 'EEEEEEEE-0000-4000-8000-000000000005';

        const doc = baseDoc({
            Groups: [makeGroup(groupUuid, { Position: { X: 50, Y: 50 } })],
            Nodes: [
                makeNode(nodeUuid, { GroupID: groupUuid, Position: { X: 100, Y: 100 } }),
                makeNode(node2Uuid, { Position: { X: 300, Y: 100 } }),
            ],
            Edges: [makeEdge(edgeUuid, nodeUuid, node2Uuid, { Waypoints: [{ X: 200, Y: 120 }] })],
            Annotations: [makeNote(noteUuid, { Position: { X: 400, Y: 40 } })],
        });
        const rev = ComputeDiagramRevision(doc);

        expect(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                NodePositions: {
                    [nodeUuid.toUpperCase()]: { X: 150, Y: 150 },
                    [nodeUuid.toLowerCase()]: { X: 250, Y: 250 },
                },
            }),
        ).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        expect(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                GroupPositions: {
                    [groupUuid.toUpperCase()]: { X: 80, Y: 80 },
                    [groupUuid.toLowerCase()]: { X: 120, Y: 120 },
                },
                IncludeGroupMembers: true,
            }),
        ).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        expect(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                AnnotationPositions: {
                    [noteUuid.toUpperCase()]: { X: 410, Y: 50 },
                    [noteUuid.toLowerCase()]: { X: 420, Y: 60 },
                },
            }),
        ).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        expect(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                EdgeWaypoints: {
                    [edgeUuid.toUpperCase()]: [{ X: 210, Y: 130 }],
                    [edgeUuid.toLowerCase()]: [{ X: 220, Y: 140 }],
                },
            }),
        ).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        // Single mixed-case UUID move succeeds and restores exact base revision on undo
        const validMove = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'move_elements',
                GroupPositions: { [groupUuid.toLowerCase()]: { X: 90, Y: 90 } },
                AnnotationPositions: { [noteUuid.toLowerCase()]: { X: 450, Y: 80 } },
                EdgeWaypoints: { [edgeUuid.toLowerCase()]: [{ X: 220, Y: 150 }] },
                IncludeGroupMembers: true,
            }),
        );
        assertExactUndo(doc, validMove);
    });
});

describe('Regression Coverage: Cycle 4 Repair Findings (F-1 through F-6)', () => {
    it('F-1: rejects explicit and host-allocated IDs colliding with earlier bound TempIDs across nodes, groups, layers, and mixed-case UUIDs', () => {
        const doc = baseDoc({ Annotations: [] });
        const rev = ComputeDiagramRevision(doc);

        // Exact repro: explicit Node.ID reusing earlier TempID 'A'
        const nodeReuse = ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'A', Node: { Label: 'temp', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_node', Node: { ID: 'A', Label: 'explicit', Position: { X: 200, Y: 10 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'delete_node', NodeID: 'A' },
        ]);
        expect(nodeReuse).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });

        // Explicit Group.ID reusing earlier TempID
        const groupReuse = ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'G-alias', Node: { Label: 'temp', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_group', Group: { ID: 'G-alias', Label: 'explicit', Position: { X: 20, Y: 20 }, Size: { Width: 200, Height: 140 } } },
        ]);
        expect(groupReuse).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });

        // Explicit Layer.ID reusing earlier node/group TempID
        const layerReuse = ApplyDiagramOperations(doc, [
            { Type: 'add_group', TempID: 'L-alias', Group: { Label: 'temp', Position: { X: 20, Y: 20 }, Size: { Width: 200, Height: 140 } } },
            { Type: 'upsert_layer', Layer: { ID: 'L-alias', PageID: 'p1', Name: 'Explicit', Order: 9, Visible: true, Locked: false } },
        ]);
        expect(layerReuse).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });

        // Updating a layer created earlier in the same batch via its own TempID still succeeds
        const updateTempLayer = expectSuccess(
            ApplyDiagramOperations(doc, [
                { Type: 'upsert_layer', TempID: '$L', Layer: { PageID: 'p1', Name: 'Created', Order: 9, Visible: true, Locked: false } },
                { Type: 'upsert_layer', Layer: { ID: '$L', PageID: 'p1', Name: 'Updated', Order: 10, Visible: true, Locked: false } },
            ]),
        );
        expect(updateTempLayer.Document.Layers?.find((l) => l.ID === updateTempLayer.AllocatedIDs.$L)?.Name).toBe('Updated');
        assertExactUndo(doc, updateTempLayer);

        // AllocateID returning an earlier bound TempID is rejected, while returning the current op's own TempID is exempt
        let call = 0;
        const allocCollision = ApplyDiagramOperations(
            doc,
            [
                { Type: 'add_node', TempID: 'A', Node: { Label: 'first', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } },
                { Type: 'add_group', Group: { Label: 'second', Position: { X: 20, Y: 20 }, Size: { Width: 200, Height: 140 } } },
            ],
            { AllocateID: () => (++call === 1 ? 'node-real-1' : 'A') },
        );
        expect(allocCollision).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });

        const allocSelfTemp = expectSuccess(
            ApplyDiagramOperations(
                doc,
                [{ Type: 'add_node', TempID: 'self-id', Node: { Label: 'self', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } }],
                { AllocateID: (_prefix, tempID) => tempID ?? 'fallback' },
            ),
        );
        expect(allocSelfTemp.AllocatedIDs['self-id']).toBe('self-id');
        assertExactUndo(doc, allocSelfTemp);

        // Mixed-case UUID alias across node, group, and layer IDs (both explicit and AllocateID)
        const uuidUpper = 'ABCDEF01-2345-4678-9ABC-DEF012345678';
        const uuidLower = uuidUpper.toLowerCase();
        for (const conflictingOp of [
            { Type: 'add_node' as const, Node: { ID: uuidLower, Label: 'dup-n', Position: { X: 50, Y: 50 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_group' as const, Group: { ID: uuidLower, Label: 'dup-g', Position: { X: 50, Y: 50 }, Size: { Width: 200, Height: 140 } } },
            { Type: 'upsert_layer' as const, Layer: { ID: uuidLower, PageID: 'p1', Name: 'dup-l', Order: 9, Visible: true, Locked: false } },
        ]) {
            const mixedRes = ApplyDiagramOperations(doc, [
                { Type: 'add_node', TempID: uuidUpper, Node: { Label: 'temp-u', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } },
                conflictingOp,
            ]);
            expect(mixedRes).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });
        }

        let allocIdx = 0;
        const allocMixedLayer = ApplyDiagramOperations(
            doc,
            [
                { Type: 'add_node', TempID: uuidUpper, Node: { Label: 'temp-u', Position: { X: 10, Y: 10 }, Size: { Width: 120, Height: 60 } } },
                { Type: 'upsert_layer', Layer: { PageID: 'p1', Name: 'alloc-l', Order: 9, Visible: true, Locked: false } },
            ],
            { AllocateID: () => (++allocIdx === 1 ? 'node-real-uuid' : uuidLower) },
        );
        expect(allocMixedLayer).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 1, Revision: rev });
    });

    it('F-2: attributes field-shape errors to the culprit op index and returns FailedIndex -1 with ElementID for unattributed whole-graph errors', () => {
        const doc = baseDoc();
        const rev = ComputeDiagramRevision(doc);

        // Exact repro: op 0 sets invalid AccentColor 'url(x)', ops 1 and 2 are valid -> FailedIndex MUST be 0
        const badColor = ApplyDiagramOperations(doc, [
            { Type: 'update_node', NodeID: 'n1', Changes: { AccentColor: 'url(x)' } },
            { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Valid 1' } },
            { Type: 'update_document', Changes: { Title: 'Valid 2' } },
        ]);
        expect(badColor).toMatchObject({ Success: false, Code: 'validation-failed', FailedIndex: 0, Revision: rev });
        expect(badColor.Success ? '' : badColor.Message).toContain('n1');
        expect(badColor.Success ? '' : badColor.Message).toMatch(/invalid color/i);

        // Invalid payloads in op 0 across element/document operations all fail at FailedIndex 0
        const badOp0Cases: DiagramOperation[] = [
            { Type: 'update_node', NodeID: 'n1', Changes: { Size: { Width: -10, Height: 80 } } },
            { Type: 'update_node', NodeID: 'n1', Changes: { Ports: [{ ID: 'dup', Direction: 'input', Side: 'left' }, { ID: 'dup', Direction: 'output', Side: 'right' }] } },
            { Type: 'add_node', Node: { Label: 'BadPorts', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 60 }, Ports: null as unknown as DiagramNode['Ports'] } },
            { Type: 'update_edge', EdgeID: 'e1', Changes: { StrokeWidth: 0 } },
            { Type: 'update_group', GroupID: 'g1', Changes: { AccentColor: 'javascript:alert(1)' } },
            { Type: 'update_annotation', AnnotationID: 'a1', Changes: { Anchor: { Kind: 'bogus', PageID: 'p1', ElementID: 'n1' } as unknown as DiagramAnnotation['Anchor'] } },
            { Type: 'upsert_card', NodeID: 'n1', Card: { Kind: 'SavedQuery', QueryID: 'q1', Display: 'kpi', Parameters: { sql: 'SELECT * FROM Users' } } },
            { Type: 'update_page', PageID: 'p1', Changes: { BackgroundToken: 'url(evil)' } },
            { Type: 'upsert_layer', Layer: { ID: 'l1', PageID: 'p1', Name: 'Primary', Order: Number.NaN, Visible: true, Locked: false } },
            { Type: 'apply_brand_kit', Theme: { Appearance: 'dark', Tokens: { Accent: 'url(evil)' } } },
            { Type: 'update_document', Changes: { GridSize: -4 } },
        ];
        for (const badOp of badOp0Cases) {
            const res = ApplyDiagramOperations(doc, [
                badOp,
                { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Valid Op 1' } },
            ]);
            expect(res).toMatchObject({ Success: false, Code: 'validation-failed', FailedIndex: 0, Revision: rev });
        }

        // Whole-graph error where transient state was allowed mid-batch -> FailedIndex: -1 and ElementID in Message
        const crossPageWholeGraph = ApplyDiagramOperations(doc, [
            { Type: 'update_node', NodeID: 'n1', Changes: { PageID: 'p2', LayerID: 'l2' } },
            { Type: 'update_node', NodeID: 'n2', Changes: { Label: 'Valid Op 1' } },
        ]);
        expect(crossPageWholeGraph).toMatchObject({ Success: false, Code: 'validation-failed', FailedIndex: -1, Revision: rev });
        expect(crossPageWholeGraph.Success ? '' : crossPageWholeGraph.Message).toContain('e1');

        const cardDoc = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'add_node',
                Node: {
                    ID: 'card-node', Kind: 'card', Label: 'Card', Position: { X: 0, Y: 0 }, Size: { Width: 160, Height: 80 },
                    Card: { Kind: 'Artifact', ArtifactID: 'art-1', Display: 'preview' },
                },
            }),
        ).Document;
        const missingCardWholeGraph = ApplyDiagramOperations(cardDoc, [
            { Type: 'remove_card', NodeID: 'card-node' },
            { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Valid Op 1' } },
        ]);
        expect(missingCardWholeGraph).toMatchObject({ Success: false, Code: 'validation-failed', FailedIndex: -1 });
        expect(missingCardWholeGraph.Success ? '' : missingCardWholeGraph.Message).toContain('card-node');
    });

    it('F-3: rejects unknown Mode, Direction, Alignment, and Axis enum values with invalid-operation before staging changes', () => {
        const doc = baseDoc({
            Nodes: [
                makeNode('n1', { GroupID: 'g1', Position: { X: 100, Y: 100 } }),
                makeNode('n2', { Position: { X: 250, Y: 140 } }),
                makeNode('n3', { Position: { X: 400, Y: 180 } }),
            ],
            Edges: [makeEdge('e1', 'n1', 'n2')],
        });
        const snapshot = CloneDiagramValue(doc);
        const rev = ComputeDiagramRevision(doc);

        const badMode = ApplyDiagramOperation(doc, {
            Type: 'delete_group',
            GroupID: 'g1',
            Mode: 'cascade' as unknown as 'ungroup',
        });
        expect(badMode).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        const badDirection = ApplyDiagramOperation(doc, {
            Type: 'auto_layout',
            PageID: 'p1',
            Direction: 'RL' as unknown as 'LR',
        });
        expect(badDirection).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        const badAlignment = ApplyDiagramOperation(doc, {
            Type: 'align_nodes',
            NodeIDs: ['n1', 'n2', 'n3'],
            Alignment: 'middle' as unknown as 'center-y',
        });
        expect(badAlignment).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        const badAxis = ApplyDiagramOperation(doc, {
            Type: 'distribute_nodes',
            NodeIDs: ['n1', 'n2', 'n3'],
            Axis: 'zzz' as unknown as 'horizontal',
        });
        expect(badAxis).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 0, Revision: rev });

        // Fails cleanly at exact index inside a multi-op batch and rolls back earlier op
        const batchRollback = ApplyDiagramOperations(doc, [
            { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'Should Roll Back' } },
            { Type: 'delete_group', GroupID: 'g1', Mode: 'cascade' as unknown as 'ungroup' },
        ]);
        expect(batchRollback).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 1, Revision: rev });
        expect(doc).toEqual(snapshot);
    });

    it('F-4: MaterializeDiagram rebinds stale Anchor.PageID when target shares the annotation page and detaches only missing or cross-page targets', () => {
        // Case 1: note and node n1 both on p1, Anchor.PageID stale ('p2') -> rebind to 'p1' with 'rebound-placement'
        const stalePageDoc = baseDoc({
            Annotations: [
                makeNote('a-stale', {
                    PageID: 'p1',
                    LayerID: 'l1',
                    Anchor: { Kind: 'node', PageID: 'p2', ElementID: 'n1' },
                }),
                makeNote('a-cross-page', {
                    PageID: 'p1',
                    LayerID: 'l1',
                    Anchor: { Kind: 'node', PageID: 'p2', ElementID: 'n-p2' },
                }),
                makeNote('a-missing', {
                    PageID: 'p1',
                    LayerID: 'l1',
                    Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n-absent' },
                }),
            ],
        });
        const res1 = MaterializeDiagram(stalePageDoc);
        expect(res1.Repaired).toBe(true);
        expect(ValidateDiagramDocument(res1.Document)).toEqual([]);
        expect(res1.Document.Annotations?.find((a) => a.ID === 'a-stale')?.Anchor).toEqual({
            Kind: 'node',
            PageID: 'p1',
            ElementID: 'n1',
        });
        expect(res1.Document.Annotations?.find((a) => a.ID === 'a-cross-page')?.Anchor).toBeUndefined();
        expect(res1.Document.Annotations?.find((a) => a.ID === 'a-missing')?.Anchor).toBeUndefined();
        expect(res1.Diagnostics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ Code: 'rebound-placement', ElementID: 'a-stale', TargetID: 'p2' }),
                expect.objectContaining({ Code: 'detached-missing-anchor', ElementID: 'a-cross-page', TargetID: 'n-p2' }),
                expect.objectContaining({ Code: 'detached-missing-anchor', ElementID: 'a-missing', TargetID: 'n-absent' }),
            ]),
        );
        expect(res1.Diagnostics.some((d) => d.Code === 'detached-missing-anchor' && d.ElementID === 'a-stale')).toBe(false);

        const res1Again = MaterializeDiagram(res1.Document);
        expect(res1Again.Repaired).toBe(false);
        expect(res1Again.Diagnostics).toEqual([]);
        expect(res1Again.Document).toEqual(res1.Document);

        // Case 2: note and target node both rebound from deleted page 'p-gone' onto fallback page 'p1'
        const reboundPairDoc = baseDoc({
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1' }),
                makeNode('n-rebound', { PageID: 'p-gone', LayerID: 'l-gone' }),
            ],
            Edges: [],
            Groups: [],
            Annotations: [
                makeNote('a-rebound', {
                    PageID: 'p-gone',
                    LayerID: 'l-gone',
                    Anchor: { Kind: 'node', PageID: 'p-gone', ElementID: 'n-rebound' },
                }),
            ],
        });
        const res2 = MaterializeDiagram(reboundPairDoc);
        expect(res2.Repaired).toBe(true);
        expect(ValidateDiagramDocument(res2.Document)).toEqual([]);
        expect(res2.Document.Nodes.find((n) => n.ID === 'n-rebound')?.PageID).toBe('p1');
        expect(res2.Document.Annotations?.find((a) => a.ID === 'a-rebound')).toMatchObject({
            PageID: 'p1',
            Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'n-rebound' },
        });
        expect(res2.Diagnostics.some((d) => d.Code === 'detached-missing-anchor')).toBe(false);
        expect(res2.Diagnostics.filter((d) => d.Code === 'rebound-placement' && d.ElementID === 'a-rebound').length).toBeGreaterThanOrEqual(2);

        const res2Again = MaterializeDiagram(res2.Document);
        expect(res2Again.Repaired).toBe(false);
        expect(res2Again.Diagnostics).toEqual([]);
        expect(res2Again.Document).toEqual(res2.Document);
    });

    it('F-5: layer-scoped and locked-connector auto_layout ranks nodes using cross-layer page edges while leaving non-editable edges untouched', () => {
        const makeLayeredFlow = (lcLocked: boolean): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'layered-flow',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Nodes', Order: 0, Visible: true, Locked: false },
                { ID: 'lc', PageID: 'p1', Name: 'Connectors', Order: 1, Visible: true, Locked: lcLocked },
            ],
            Nodes: [
                makeNode('n1', { PageID: 'p1', LayerID: 'l1', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 60 }, Ports: [] }),
                makeNode('n2', { PageID: 'p1', LayerID: 'l1', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 60 }, Ports: [] }),
                makeNode('n3', { PageID: 'p1', LayerID: 'l1', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 60 }, Ports: [] }),
            ],
            Edges: [
                makeEdge('e1', 'n1', 'n2', { PageID: 'p1', LayerID: 'lc', SourceSide: 'bottom', TargetSide: 'top' }),
                makeEdge('e2', 'n2', 'n3', { PageID: 'p1', LayerID: 'lc', SourceSide: 'bottom', TargetSide: 'top' }),
            ],
            Groups: [],
        });

        const bothEditable = AutoLayoutDiagramDocument(makeLayeredFlow(false), { Direction: 'horizontal' });
        const expectedXs = ['n1', 'n2', 'n3'].map((id) => bothEditable.Nodes.find((n) => n.ID === id)!.Position.X);
        expect(expectedXs[0]!).toBeLessThan(expectedXs[1]!);
        expect(expectedXs[1]!).toBeLessThan(expectedXs[2]!);

        // Case 1: connector layer lc is locked
        const lockedDoc = makeLayeredFlow(true);
        const directLocked = AutoLayoutDiagramDocument(lockedDoc, { Direction: 'horizontal' });
        expect(['n1', 'n2', 'n3'].map((id) => directLocked.Nodes.find((n) => n.ID === id)!.Position.X)).toEqual(expectedXs);
        expect(directLocked.Edges.find((e) => e.ID === 'e1')).toMatchObject({ SourceSide: 'bottom', TargetSide: 'top' });

        const opLocked = expectSuccess(ApplyDiagramOperation(lockedDoc, { Type: 'auto_layout', PageID: 'p1', Direction: 'LR' }));
        expect(['n1', 'n2', 'n3'].map((id) => opLocked.Document.Nodes.find((n) => n.ID === id)!.Position.X)).toEqual(expectedXs);
        expect(opLocked.Document.Edges.find((e) => e.ID === 'e1')).toMatchObject({ SourceSide: 'bottom', TargetSide: 'top' });
        assertExactUndo(lockedDoc, opLocked);

        // Case 2: connector layer lc is unlocked, layout scoped to LayerID: 'l1'
        const scopedDoc = makeLayeredFlow(false);
        const directScoped = AutoLayoutDiagramDocument(scopedDoc, { LayerID: 'l1', Direction: 'horizontal' });
        expect(['n1', 'n2', 'n3'].map((id) => directScoped.Nodes.find((n) => n.ID === id)!.Position.X)).toEqual(expectedXs);
        expect(directScoped.Edges.find((e) => e.ID === 'e1')).toMatchObject({ SourceSide: 'bottom', TargetSide: 'top' });

        const opScoped = expectSuccess(ApplyDiagramOperation(scopedDoc, { Type: 'auto_layout', LayerID: 'l1', Direction: 'LR' }));
        expect(['n1', 'n2', 'n3'].map((id) => opScoped.Document.Nodes.find((n) => n.ID === id)!.Position.X)).toEqual(expectedXs);
        expect(opScoped.Document.Edges.find((e) => e.ID === 'e1')).toMatchObject({ SourceSide: 'bottom', TargetSide: 'top' });
        assertExactUndo(scopedDoc, opScoped);
    });

    it('F-6: maintains 128-bit Math.imul canonical revision invariants and commits/undoes a 250-node 400-edge UUID edit cleanly', () => {
        const uuid = (n: number): string =>
            `${n.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
        const p1 = uuid(1);
        const l1 = uuid(2);
        const nodes = Array.from({ length: 250 }, (_, i) => {
            const id = uuid(100 + i);
            return makeNode(id, {
                PageID: p1,
                LayerID: l1,
                Position: { X: (i % 20) * 260, Y: Math.floor(i / 20) * 140 },
            });
        });
        const edges = Array.from({ length: 400 }, (_, i) =>
            makeEdge(uuid(1000 + i), nodes[i % 250]!.ID, nodes[(i * 7 + 1) % 250]!.ID, {
                PageID: p1,
                LayerID: l1,
                SourcePortID: `${nodes[i % 250]!.ID}-out`,
                TargetPortID: `${nodes[(i * 7 + 1) % 250]!.ID}-in`,
            }),
        );
        const largeDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: uuid(0),
            Title: 'Scale 250/400',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: p1, Name: 'Page 1', Order: 0 }],
            Layers: [{ ID: l1, PageID: p1, Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
            Nodes: nodes,
            Edges: edges,
            Groups: [],
        };

        const rev = ComputeDiagramRevision(largeDoc);
        expect(rev).toMatch(/^dg-rev-[0-9a-f]{32}$/);
        // Equivalent representations (-0 vs 0, empty Annotations vs undefined, reversed arrays) yield identical revisions
        const equivDoc: DiagramDocument = {
            ...largeDoc,
            Annotations: [],
            Nodes: [...largeDoc.Nodes].reverse().map((n, i) => (i === 0 ? { ...n, Position: { X: -0, Y: n.Position.Y } } : n)),
        };
        const zeroDoc: DiagramDocument = {
            ...largeDoc,
            Nodes: largeDoc.Nodes.map((n, i) => (i === largeDoc.Nodes.length - 1 ? { ...n, Position: { X: 0, Y: n.Position.Y } } : n)),
        };
        expect(ComputeDiagramRevision(equivDoc)).toBe(ComputeDiagramRevision(zeroDoc));

        const candidate = expectSuccess(
            ComputeDiagramOperationCandidate(largeDoc, [{ Type: 'update_node', NodeID: nodes[0]!.ID, Changes: { Label: 'Renamed 0' } }]),
        );
        expect(candidate.ChangedIDs).toEqual([nodes[0]!.ID]);
        expect(candidate.Revision).not.toBe(candidate.BaseRevision);

        const committed = expectSuccess(CommitDiagramOperationCandidate(largeDoc, candidate));
        expect(committed.Document.Nodes.find((n) => n.ID === nodes[0]!.ID)?.Label).toBe('Renamed 0');
        assertExactUndo(largeDoc, candidate);

        // Fast-path commit still rejects tighter MaxTokens and in-place tampering of candidate.Document
        expect(() => CommitDiagramOperationCandidate(largeDoc, candidate, { MaxTokens: 5 })).toThrow(/limit/i);
        candidate.Document.Title = 'Mutated In Place';
        expect(CommitDiagramOperationCandidate(largeDoc, candidate)).toMatchObject({
            Success: false,
            Code: 'validation-failed',
            FailedIndex: -1,
        });
    });
});

describe('Regression Coverage: Cycle 5 Repair Findings (F-1 and F-2)', () => {
    it('F-1: keeps Document.Direction and other pages/layers routes unchanged on empty, non-editable, and scoped auto_layout', () => {
        // Exact repro: two-page doc with Direction 'vertical', page p only has locked layer, page p2 is empty
        const emptyTargetDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f1-empty-target',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p', Name: 'Locked Page', Order: 0 },
                { ID: 'p2', Name: 'Empty Page', Order: 1 },
            ],
            Layers: [
                { ID: 'lp', PageID: 'p', Name: 'Locked', Order: 0, Visible: true, Locked: true },
                { ID: 'lp2', PageID: 'p2', Name: 'Editable', Order: 0, Visible: true, Locked: false },
                { ID: 'lp2-hidden', PageID: 'p2', Name: 'Hidden', Order: 1, Visible: false, Locked: false },
            ],
            Nodes: [
                makeNode('a', { PageID: 'p', LayerID: 'lp', Position: { X: 100, Y: 100 }, Ports: [] }),
                makeNode('b', { PageID: 'p', LayerID: 'lp', Position: { X: 360, Y: 280 }, Ports: [] }),
                makeNode('h1', { PageID: 'p2', LayerID: 'lp2-hidden', Position: { X: 40, Y: 40 }, Ports: [] }),
                makeNode('h2', { PageID: 'p2', LayerID: 'lp2-hidden', Position: { X: 40, Y: 40 }, Ports: [] }),
            ],
            Edges: [
                makeEdge('e-locked', 'a', 'b', { PageID: 'p', LayerID: 'lp' }),
                makeEdge('e-hidden', 'h1', 'h2', { PageID: 'p2', LayerID: 'lp2-hidden' }),
            ],
            Groups: [],
        };
        const lockedRouteBefore = ComputeDiagramRoutes(emptyTargetDoc).Get('e-locked');

        // 1. Scoped to empty page p2
        const resEmptyPage = expectSuccess(ApplyDiagramOperation(emptyTargetDoc, { Type: 'auto_layout', PageID: 'p2', Direction: 'LR' }));
        expect(resEmptyPage.Document.Direction).toBe('vertical');
        expect(resEmptyPage.Revision).toBe(resEmptyPage.BaseRevision);
        expect(resEmptyPage.ChangedIDs).toEqual([]);
        expect(resEmptyPage.Warnings).toEqual([]);
        expect(ComputeDiagramRoutes(resEmptyPage.Document).Get('e-locked')).toEqual(lockedRouteBefore);

        // 2. Scoped to hidden layer lp2-hidden
        const resHiddenLayer = expectSuccess(
            ApplyDiagramOperation(emptyTargetDoc, { Type: 'auto_layout', LayerID: 'lp2-hidden', Direction: 'LR' }),
        );
        expect(resHiddenLayer.Document.Direction).toBe('vertical');
        expect(resHiddenLayer.Revision).toBe(resHiddenLayer.BaseRevision);
        expect(resHiddenLayer.ChangedIDs).toEqual([]);
        expect(ComputeDiagramRoutes(resHiddenLayer.Document).Get('e-locked')).toEqual(lockedRouteBefore);

        // 3. Scoped to locked-only page p and unscoped when nothing is editable
        const resLockedPage = expectSuccess(ApplyDiagramOperation(emptyTargetDoc, { Type: 'auto_layout', PageID: 'p', Direction: 'LR' }));
        expect(resLockedPage.Document.Direction).toBe('vertical');
        expect(resLockedPage.Revision).toBe(resLockedPage.BaseRevision);

        const resUnscopedNoop = expectSuccess(ApplyDiagramOperation(emptyTargetDoc, { Type: 'auto_layout', Direction: 'LR' }));
        expect(resUnscopedNoop.Document.Direction).toBe('vertical');
        expect(resUnscopedNoop.Revision).toBe(resUnscopedNoop.BaseRevision);
        expect(ComputeDiagramRoutes(resUnscopedNoop.Document).Get('e-locked')).toEqual(lockedRouteBefore);

        // 4. Direct AutoLayoutDiagramDocument on an all-locked single-page doc without Pages/Layers also leaves Direction unchanged
        const allLockedLegacy: DiagramDocument = {
            ID: 'legacy-locked',
            Direction: 'vertical',
            Nodes: [
                { ...makeNode('la', { Position: { X: 50, Y: 50 }, Ports: [] }), Locked: true, PageID: undefined, LayerID: undefined },
                { ...makeNode('lb', { Position: { X: 250, Y: 250 }, Ports: [] }), Locked: true, PageID: undefined, LayerID: undefined },
            ],
            Edges: [{ ID: 'le', SourceNodeID: 'la', TargetNodeID: 'lb' }],
            Groups: [],
        };
        const directLocked = AutoLayoutDiagramDocument(allLockedLegacy, { Direction: 'horizontal' });
        expect(directLocked.Direction).toBe('vertical');
        expect(ComputeDiagramRoutes(directLocked).Get('le')).toEqual(ComputeDiagramRoutes(allLockedLegacy).Get('le'));

        // 5. Scoped page layout that DOES move elements keeps Direction unchanged, sets explicit sides on laid-out edges, and leaves other pages' routes identical
        const multiPageDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f1-scoped-moves',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1-locked', PageID: 'p1', Name: 'Locked', Order: 0, Visible: true, Locked: true },
                { ID: 'l1-open', PageID: 'p1', Name: 'Open', Order: 1, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                makeNode('p1-la', { PageID: 'p1', LayerID: 'l1-locked', Position: { X: 100, Y: 100 }, Ports: [] }),
                makeNode('p1-lb', { PageID: 'p1', LayerID: 'l1-locked', Position: { X: 360, Y: 280 }, Ports: [] }),
                makeNode('p1-oa', { PageID: 'p1', LayerID: 'l1-open', Position: { X: 600, Y: 100 }, Ports: [] }),
                makeNode('p1-ob', { PageID: 'p1', LayerID: 'l1-open', Position: { X: 860, Y: 280 }, Ports: [] }),
                makeNode('p2-a', { PageID: 'p2', LayerID: 'l2', Position: { X: 10, Y: 10 }, Ports: [] }),
                makeNode('p2-b', { PageID: 'p2', LayerID: 'l2', Position: { X: 10, Y: 10 }, Ports: [] }),
                makeNode('p2-pa', {
                    PageID: 'p2', LayerID: 'l2', Position: { X: 10, Y: 200 },
                    Ports: [
                        { ID: 'p2-pa-in', Direction: 'input', Side: 'top' },
                        { ID: 'p2-pa-out', Direction: 'output', Side: 'bottom' },
                    ],
                }),
                makeNode('p2-pb', {
                    PageID: 'p2', LayerID: 'l2', Position: { X: 10, Y: 200 },
                    Ports: [
                        { ID: 'p2-pb-in', Direction: 'input', Side: 'top' },
                        { ID: 'p2-pb-out', Direction: 'output', Side: 'bottom' },
                    ],
                }),
            ],
            Edges: [
                makeEdge('e-p1-locked', 'p1-la', 'p1-lb', { PageID: 'p1', LayerID: 'l1-locked' }),
                makeEdge('e-p1-open', 'p1-oa', 'p1-ob', { PageID: 'p1', LayerID: 'l1-open' }),
                makeEdge('e-p2-portless', 'p2-a', 'p2-b', { PageID: 'p2', LayerID: 'l2' }),
                makeEdge('e-p2-ports', 'p2-pa', 'p2-pb', {
                    PageID: 'p2', LayerID: 'l2', SourcePortID: 'p2-pa-out', TargetPortID: 'p2-pb-in',
                }),
            ],
            Groups: [],
        };
        const p1Before = {
            ...multiPageDoc,
            Nodes: multiPageDoc.Nodes.filter((n) => n.PageID === 'p1'),
            Edges: multiPageDoc.Edges.filter((e) => e.PageID === 'p1'),
        };
        const p1RoutesBefore = ComputeDiagramRoutes(p1Before);
        const scopedPage = expectSuccess(ApplyDiagramOperation(multiPageDoc, { Type: 'auto_layout', PageID: 'p2', Direction: 'LR' }));
        expect(scopedPage.Document.Direction).toBe('vertical');

        // Both locked and unlocked edges on page 1 have byte-for-byte identical routes
        const p1After = {
            ...scopedPage.Document,
            Nodes: scopedPage.Document.Nodes.filter((n) => n.PageID === 'p1'),
            Edges: scopedPage.Document.Edges.filter((e) => e.PageID === 'p1'),
        };
        const p1RoutesAfter = ComputeDiagramRoutes(p1After);
        expect(p1RoutesAfter.Get('e-p1-locked')).toEqual(p1RoutesBefore.Get('e-p1-locked'));
        expect(p1RoutesAfter.Get('e-p1-open')).toEqual(p1RoutesBefore.Get('e-p1-open'));

        // Page 2 nodes laid out LR and portless edge received explicit horizontal sides
        const p2A = scopedPage.Document.Nodes.find((n) => n.ID === 'p2-a')!;
        const p2B = scopedPage.Document.Nodes.find((n) => n.ID === 'p2-b')!;
        expect(p2A.Position.X).toBeLessThan(p2B.Position.X);
        expect(scopedPage.Document.Edges.find((e) => e.ID === 'e-p2-portless')).toMatchObject({
            SourceSide: 'right',
            TargetSide: 'left',
        });
        const p2After = {
            ...scopedPage.Document,
            Nodes: scopedPage.Document.Nodes.filter((n) => n.PageID === 'p2'),
            Edges: scopedPage.Document.Edges.filter((e) => e.PageID === 'p2'),
        };
        const p2PortlessRoute = ComputeDiagramRoutes(p2After).Get('e-p2-portless')!;
        expect(p2PortlessRoute.Points[0]!.X).toBeCloseTo(p2A.Position.X + p2A.Size.Width, 1);
        expect(p2PortlessRoute.Points.at(-1)!.X).toBeCloseTo(p2B.Position.X, 1);
        assertExactUndo(multiPageDoc, scopedPage);

        // 6. Layer-scoped layout on a single page leaves sibling layer routes unchanged
        const layerScoped = expectSuccess(ApplyDiagramOperation(multiPageDoc, { Type: 'auto_layout', LayerID: 'l1-open', Direction: 'LR' }));
        expect(layerScoped.Document.Direction).toBe('vertical');
        expect(layerScoped.Document.Edges.find((e) => e.ID === 'e-p1-open')).toMatchObject({
            SourceSide: 'right',
            TargetSide: 'left',
        });
        const lockedSliceAfterLayer = ComputeDiagramRoutes({
            ...layerScoped.Document,
            Nodes: layerScoped.Document.Nodes.filter((n) => n.LayerID === 'l1-locked'),
            Edges: layerScoped.Document.Edges.filter((e) => e.LayerID === 'l1-locked'),
        });
        const lockedSliceBeforeLayer = ComputeDiagramRoutes({
            ...multiPageDoc,
            Nodes: multiPageDoc.Nodes.filter((n) => n.LayerID === 'l1-locked'),
            Edges: multiPageDoc.Edges.filter((e) => e.LayerID === 'l1-locked'),
        });
        expect(lockedSliceAfterLayer.Get('e-p1-locked')).toEqual(lockedSliceBeforeLayer.Get('e-p1-locked'));
        assertExactUndo(multiPageDoc, layerScoped);
    });

    it('F-2: keeps large nested delete-members cascades linear with live OpStage indexes and keeps indexes coherent across layout/relocation batches', () => {
        const uuid = (n: number): string =>
            `${n.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
        const p1 = uuid(1);
        const l1 = uuid(2);
        const groupCount = 40;
        const nodeCount = 1_000;
        const edgeCount = 1_500;
        const groups: DiagramGroup[] = Array.from({ length: groupCount }, (_, i) =>
            makeGroup(uuid(10 + i), {
                PageID: p1,
                LayerID: l1,
                ParentGroupID: i === 0 ? null : uuid(10 + i - 1),
            }),
        );
        const nodes: DiagramNode[] = Array.from({ length: nodeCount }, (_, i) =>
            makeNode(uuid(100 + i), {
                PageID: p1,
                LayerID: l1,
                Ports: [],
                GroupID: groups[i % groupCount]!.ID,
                Position: { X: (i % 50) * 200, Y: Math.floor(i / 50) * 120 },
            }),
        );
        const edges: DiagramEdge[] = Array.from({ length: edgeCount }, (_, i) =>
            makeEdge(uuid(10_000 + i), nodes[i % nodeCount]!.ID, nodes[(i * 7 + 1) % nodeCount]!.ID, {
                PageID: p1,
                LayerID: l1,
            }),
        );
        const scaleDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: uuid(0),
            Title: 'Scale Cascade 1000/1500',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: p1, Name: 'Main', Order: 0 }],
            Layers: [{ ID: l1, PageID: p1, Name: 'Primary', Order: 0, Visible: true, Locked: false }],
            Groups: groups,
            Nodes: nodes,
            Edges: edges,
        };

        const t0 = performance.now();
        const candidate = expectSuccess(
            ComputeDiagramOperationCandidate(scaleDoc, [{ Type: 'delete_group', GroupID: groups[0]!.ID, Mode: 'delete-members' }]),
        );
        const committed = expectSuccess(CommitDiagramOperationCandidate(scaleDoc, candidate));
        const elapsedMs = performance.now() - t0;

        expect(committed.Document.Groups).toEqual([]);
        expect(committed.Document.Nodes).toEqual([]);
        expect(committed.Document.Edges).toEqual([]);
        expect(candidate.Inverse.length).toBe(groupCount + nodeCount + edgeCount);
        expect(elapsedMs).toBeLessThan(2_000);
        assertExactUndo(scaleDoc, candidate);

        // Post-layout and post-auto-size batches keep live OpStage indexes pointing to replaced doc items
        const batchDoc = baseDoc();
        const postLayoutBatch = expectSuccess(
            ApplyDiagramOperations(batchDoc, [
                { Type: 'auto_layout', PageID: 'p1', Direction: 'TB' },
                { Type: 'update_node', NodeID: 'n1', Changes: { Label: 'After Layout' } },
                { Type: 'auto_size_groups', PageID: 'p1' },
                { Type: 'update_group', GroupID: 'g1', Changes: { Label: 'After Size' } },
            ]),
        );
        expect(postLayoutBatch.Document.Nodes.find((n) => n.ID === 'n1')?.Label).toBe('After Layout');
        expect(postLayoutBatch.Document.Groups.find((g) => g.ID === 'g1')?.Label).toBe('After Size');
        assertExactUndo(batchDoc, postLayoutBatch);

        // Live usedIDs catches same-op page/defaultLayer ID collisions and preserves duplicate-id vs reused-id distinction
        expect(
            ApplyDiagramOperation(batchDoc, {
                Type: 'add_page',
                Page: { ID: 'shared-id', Name: 'P3', Order: 2 },
                DefaultLayer: { ID: 'shared-id', Name: 'L3', Order: 0, Visible: true, Locked: false },
            }),
        ).toMatchObject({ Success: false, Code: 'duplicate-id', FailedIndex: 0 });
        expect(
            ApplyDiagramOperations(batchDoc, [
                { Type: 'delete_node', NodeID: 'n1', CascadeEdges: true },
                { Type: 'add_node', Node: makeNode('n1') },
            ]),
        ).toMatchObject({ Success: false, Code: 'reused-id', FailedIndex: 1 });
    });
});

describe('Regression Coverage: Cycle 6 Repair Findings (F-1, F-2, F-3)', () => {
    it('F-1: preserves element LayerID when an update repeats its unchanged PageID across all four element types, hidden layers, and grouped nodes', () => {
        const pageUuid = '11111111-1111-4111-8111-111111111111';
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'cycle6-f1-doc',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
                { ID: pageUuid, Name: 'UUID Page', Order: 2 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'Default', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p1', Name: 'Secondary', Order: 1, Visible: true, Locked: false },
                { ID: 'l1-hidden', PageID: 'p1', Name: 'Hidden', Order: 2, Visible: false, Locked: false },
                { ID: 'l2-p2', PageID: 'p2', Name: 'Page 2 Default', Order: 0, Visible: true, Locked: false },
                { ID: 'lu1', PageID: pageUuid, Name: 'UUID Default', Order: 0, Visible: true, Locked: false },
                { ID: 'lu2', PageID: pageUuid, Name: 'UUID Alt', Order: 1, Visible: true, Locked: false },
            ],
            Groups: [
                makeGroup('g-l2', { PageID: 'p1', LayerID: 'l2' }),
                makeGroup('g-hidden', { PageID: 'p1', LayerID: 'l1-hidden' }),
            ],
            Nodes: [
                makeNode('n-l2', { PageID: 'p1', LayerID: 'l2', Position: { X: 100, Y: 100 } }),
                makeNode('n-grouped-l2', { PageID: 'p1', LayerID: 'l2', GroupID: 'g-l2', Position: { X: 140, Y: 140 } }),
                makeNode('n-free-l2', { PageID: 'p1', LayerID: 'l2', Position: { X: 360, Y: 100 } }),
                makeNode('n-hidden', { PageID: 'p1', LayerID: 'l1-hidden', Position: { X: 200, Y: 220 } }),
                makeNode('n-uuid-alt', { PageID: pageUuid, LayerID: 'lu2', Position: { X: 80, Y: 80 } }),
            ],
            Edges: [
                makeEdge('e-l2', 'n-l2', 'n-grouped-l2', { PageID: 'p1', LayerID: 'l2' }),
                makeEdge('e-hidden', 'n-l2', 'n-hidden', { PageID: 'p1', LayerID: 'l1-hidden' }),
            ],
            Annotations: [
                makeNote('a-l2', { PageID: 'p1', LayerID: 'l2' }),
                makeNote('a-hidden', { PageID: 'p1', LayerID: 'l1-hidden' }),
            ],
        };

        // 1. Non-default layer on all four element types + grouped node
        const nodeL2 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n-l2', Changes: { PageID: 'p1', Label: 'Renamed L2' } }));
        expect(nodeL2.Document.Nodes.find((n) => n.ID === 'n-l2')).toMatchObject({ PageID: 'p1', LayerID: 'l2', Label: 'Renamed L2' });
        assertExactUndo(doc, nodeL2);

        const groupedL2 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n-grouped-l2', Changes: { PageID: 'p1', Label: 'Grouped Renamed' } }));
        expect(groupedL2.Document.Nodes.find((n) => n.ID === 'n-grouped-l2')).toMatchObject({
            PageID: 'p1', LayerID: 'l2', GroupID: 'g-l2', Label: 'Grouped Renamed',
        });
        assertExactUndo(doc, groupedL2);

        const edgeL2 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_edge', EdgeID: 'e-l2', Changes: { PageID: 'p1', Label: 'Edge Renamed' } }));
        expect(edgeL2.Document.Edges.find((e) => e.ID === 'e-l2')).toMatchObject({ PageID: 'p1', LayerID: 'l2', Label: 'Edge Renamed' });
        assertExactUndo(doc, edgeL2);

        const groupL2 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_group', GroupID: 'g-l2', Changes: { PageID: 'p1', Label: 'Group Renamed' } }));
        expect(groupL2.Document.Groups.find((g) => g.ID === 'g-l2')).toMatchObject({ PageID: 'p1', LayerID: 'l2', Label: 'Group Renamed' });
        assertExactUndo(doc, groupL2);

        const noteL2 = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_annotation', AnnotationID: 'a-l2', Changes: { PageID: 'p1', Text: 'Note Renamed' } }));
        expect(noteL2.Document.Annotations?.find((a) => a.ID === 'a-l2')).toMatchObject({ PageID: 'p1', LayerID: 'l2', Text: 'Note Renamed' });
        assertExactUndo(doc, noteL2);

        // 2. Hidden layer stays hidden across all four element types
        const nodeHidden = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_node', NodeID: 'n-hidden', Changes: { PageID: 'p1', Label: 'Still Hidden' } }));
        expect(nodeHidden.Document.Nodes.find((n) => n.ID === 'n-hidden')).toMatchObject({ PageID: 'p1', LayerID: 'l1-hidden', Label: 'Still Hidden' });
        assertExactUndo(doc, nodeHidden);

        const edgeHidden = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_edge', EdgeID: 'e-hidden', Changes: { PageID: 'p1', Label: 'Still Hidden Edge' } }));
        expect(edgeHidden.Document.Edges.find((e) => e.ID === 'e-hidden')).toMatchObject({ PageID: 'p1', LayerID: 'l1-hidden', Label: 'Still Hidden Edge' });
        assertExactUndo(doc, edgeHidden);

        const groupHidden = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_group', GroupID: 'g-hidden', Changes: { PageID: 'p1', Label: 'Still Hidden Group' } }));
        expect(groupHidden.Document.Groups.find((g) => g.ID === 'g-hidden')).toMatchObject({ PageID: 'p1', LayerID: 'l1-hidden', Label: 'Still Hidden Group' });
        assertExactUndo(doc, groupHidden);

        const noteHidden = expectSuccess(ApplyDiagramOperation(doc, { Type: 'update_annotation', AnnotationID: 'a-hidden', Changes: { PageID: 'p1', Text: 'Still Hidden Note' } }));
        expect(noteHidden.Document.Annotations?.find((a) => a.ID === 'a-hidden')).toMatchObject({ PageID: 'p1', LayerID: 'l1-hidden', Text: 'Still Hidden Note' });
        assertExactUndo(doc, noteHidden);

        // 3. Mixed-case UUID unchanged PageID preserves non-default layer
        const uuidSamePage = expectSuccess(ApplyDiagramOperation(doc, {
            Type: 'update_node', NodeID: 'n-uuid-alt', Changes: { PageID: pageUuid.toUpperCase(), Label: 'UUID Kept' },
        }));
        expect(uuidSamePage.Document.Nodes.find((n) => n.ID === 'n-uuid-alt')).toMatchObject({ LayerID: 'lu2', Label: 'UUID Kept' });
        assertExactUndo(doc, uuidSamePage);

        // 4. Real cross-page move still selects destination page default layer; explicit same-page LayerID still moves
        const crossPage = expectSuccess(ApplyDiagramOperation(doc, {
            Type: 'update_node', NodeID: 'n-free-l2', Changes: { PageID: 'p2', Label: 'Moved Page' },
        }));
        expect(crossPage.Document.Nodes.find((n) => n.ID === 'n-free-l2')).toMatchObject({ PageID: 'p2', LayerID: 'l2-p2', Label: 'Moved Page' });
        assertExactUndo(doc, crossPage);

        const explicitLayer = expectSuccess(ApplyDiagramOperation(doc, {
            Type: 'update_node', NodeID: 'n-free-l2', Changes: { PageID: 'p1', LayerID: 'l1' },
        }));
        expect(explicitLayer.Document.Nodes.find((n) => n.ID === 'n-free-l2')).toMatchObject({ PageID: 'p1', LayerID: 'l1' });
        assertExactUndo(doc, explicitLayer);
    });

    it('F-2: MaterializeDiagram preserves valid edge LayerID when PageID is omitted or stale and matches NormalizeDiagramDocument', () => {
        const omitPageDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'cycle6-f2-parity',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'L1', PageID: 'p1', Name: 'Primary', Order: 0, Visible: true, Locked: false },
                { ID: 'L2', PageID: 'p1', Name: 'Overlay', Order: 1, Visible: true, Locked: false },
                { ID: 'L3-hidden', PageID: 'p1', Name: 'Hidden Overlay', Order: 2, Visible: false, Locked: false },
                { ID: 'L4-locked', PageID: 'p1', Name: 'Locked Overlay', Order: 3, Visible: true, Locked: true },
                { ID: 'L-p2', PageID: 'p2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                makeNode('a', { PageID: 'p1', LayerID: 'L1', Ports: [] }),
                makeNode('b', { PageID: 'p1', LayerID: 'L1', Ports: [] }),
            ],
            Edges: [
                { ID: 'e-overlay', SourceNodeID: 'a', TargetNodeID: 'b', LayerID: 'L2' },
                { ID: 'e-hidden', SourceNodeID: 'a', TargetNodeID: 'b', LayerID: 'L3-hidden' },
                { ID: 'e-locked', SourceNodeID: 'a', TargetNodeID: 'b', LayerID: 'L4-locked' },
                { ID: 'e-default', SourceNodeID: 'a', TargetNodeID: 'b' },
            ],
            Groups: [],
        };

        const normalized = NormalizeDiagramDocument(omitPageDoc, { wire: true });
        const materialized = MaterializeDiagram(omitPageDoc);
        expect(materialized.Repaired).toBe(false);
        expect(materialized.Diagnostics).toEqual([]);
        expect(materialized.Document).toEqual(normalized);
        expect(materialized.Document.Edges.find((e) => e.ID === 'e-overlay')).toMatchObject({ PageID: 'p1', LayerID: 'L2' });
        expect(materialized.Document.Edges.find((e) => e.ID === 'e-hidden')).toMatchObject({ PageID: 'p1', LayerID: 'L3-hidden' });
        expect(materialized.Document.Edges.find((e) => e.ID === 'e-locked')).toMatchObject({ PageID: 'p1', LayerID: 'L4-locked' });
        expect(materialized.Document.Edges.find((e) => e.ID === 'e-default')).toMatchObject({ PageID: 'p1', LayerID: 'L1' });

        // Idempotent on re-materialization
        const secondPass = MaterializeDiagram(materialized.Document);
        expect(secondPass.Repaired).toBe(false);
        expect(secondPass.Diagnostics).toEqual([]);
        expect(secondPass.Document).toEqual(materialized.Document);

        // Stale PageID with a valid LayerID on the endpoints' page fixes PageID while preserving LayerID and warning once
        const stalePageDoc: DiagramDocument = {
            ...omitPageDoc,
            ID: 'cycle6-f2-stale-page',
            Edges: [
                { ID: 'e-stale-page', SourceNodeID: 'a', TargetNodeID: 'b', PageID: 'p-stale', LayerID: 'L3-hidden' },
                { ID: 'e-wrong-page-layer', SourceNodeID: 'a', TargetNodeID: 'b', PageID: 'p1', LayerID: 'L-p2' },
                { ID: 'e-missing-layer', SourceNodeID: 'a', TargetNodeID: 'b', LayerID: 'L-missing' },
            ],
        };
        const repaired = MaterializeDiagram(stalePageDoc);
        expect(repaired.Repaired).toBe(true);
        expect(repaired.Document.Edges.find((e) => e.ID === 'e-stale-page')).toMatchObject({ PageID: 'p1', LayerID: 'L3-hidden' });
        expect(repaired.Document.Edges.find((e) => e.ID === 'e-wrong-page-layer')).toMatchObject({ PageID: 'p1', LayerID: 'L1' });
        expect(repaired.Document.Edges.find((e) => e.ID === 'e-missing-layer')).toMatchObject({ PageID: 'p1', LayerID: 'L1' });
        expect(repaired.Diagnostics.filter((d) => d.Code === 'rebound-placement').map((d) => d.ElementID).sort()).toEqual([
            'e-missing-layer',
            'e-stale-page',
            'e-wrong-page-layer',
        ]);
        expect(MaterializeDiagram(repaired.Document).Repaired).toBe(false);
    });

    it('F-3: resolves TempIDs to allocated canonical keys across all SemanticModel dialects and rejects mapped key collisions', () => {
        const doc = baseDoc();
        let uuidSeq = 1;
        const allocUpperUuid = (): string =>
            `${(uuidSeq++).toString(16).padStart(8, '0')}-ABCD-4000-8000-000000000001`;

        // 1. ER dialect (with uppercase UUID allocation proving canonical lowercase key mapping + caller payload immutability)
        const erInput = { Kind: 'er' as const, Entities: { t1: [{ Name: 'OrderID', Type: 'uniqueidentifier', PK: true }], n1: [{ Name: 'Code', Type: 'nvarchar' }] } };
        const erRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 't1', Node: { Label: 'Orders', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'update_document', Changes: { SemanticModel: erInput } },
        ], { AllocateID: allocUpperUuid }));
        const erKey = CanonicalDiagramKey(erRes.AllocatedIDs.t1!);
        expect(erRes.AllocatedIDs.t1).toMatch(/[A-F]/);
        expect(erKey).toBe(erRes.AllocatedIDs.t1!.toLowerCase());
        expect(erRes.Document.SemanticModel).toEqual({
            Kind: 'er',
            Entities: {
                [erKey]: [{ Name: 'OrderID', Type: 'uniqueidentifier', PK: true }],
                n1: [{ Name: 'Code', Type: 'nvarchar' }],
            },
        });
        expect(Object.keys(erInput.Entities)).toEqual(['t1', 'n1']);
        assertExactUndo(doc, erRes);

        // 2. Class dialect (Classes + Relationships)
        const classRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'c1', Node: { Label: 'Base', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'add_node', TempID: 'c2', Node: { Label: 'Sub', Position: { X: 300, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'add_edge', TempID: 'rel1', Edge: { SourceNodeID: 'c2', TargetNodeID: 'c1' } },
            {
                Type: 'update_document',
                Changes: {
                    SemanticModel: {
                        Kind: 'class',
                        Classes: { c1: [{ Name: 'id', Type: 'string' }], c2: [{ Name: 'run', Method: true, Visibility: '+' }] },
                        Relationships: { rel1: 'inheritance' },
                    },
                },
            },
        ], { AllocateID: allocUpperUuid }));
        expect(classRes.Document.SemanticModel).toEqual({
            Kind: 'class',
            Classes: {
                [CanonicalDiagramKey(classRes.AllocatedIDs.c1!)]: [{ Name: 'id', Type: 'string' }],
                [CanonicalDiagramKey(classRes.AllocatedIDs.c2!)]: [{ Name: 'run', Method: true, Visibility: '+' }],
            },
            Relationships: { [CanonicalDiagramKey(classRes.AllocatedIDs.rel1!)]: 'inheritance' },
        });
        assertExactUndo(doc, classRes);

        // 3. Flowchart dialect (Directions keyed by GroupID)
        const flowRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_group', TempID: 'fg1', Group: { Label: 'Lane', Position: { X: 20, Y: 20 }, Size: { Width: 240, Height: 180 } } },
            { Type: 'update_document', Changes: { SemanticModel: { Kind: 'flowchart', Directions: { fg1: 'LR', g1: 'TB' } } } },
        ], { AllocateID: allocUpperUuid }));
        expect(flowRes.Document.SemanticModel).toEqual({
            Kind: 'flowchart',
            Directions: { [CanonicalDiagramKey(flowRes.AllocatedIDs.fg1!)]: 'LR', g1: 'TB' },
        });
        assertExactUndo(doc, flowRes);

        // 4. Sequence dialect (Participants + call/return EdgeID + note AnnotationID)
        const seqRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'sp1', Node: { Label: 'Client', Position: { X: 60, Y: 60 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_node', TempID: 'sp2', Node: { Label: 'API', Position: { X: 260, Y: 60 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'add_edge', TempID: 'se1', Edge: { SourceNodeID: 'sp1', TargetNodeID: 'sp2' } },
            { Type: 'add_edge', TempID: 'se2', Edge: { SourceNodeID: 'sp2', TargetNodeID: 'sp1' } },
            {
                Type: 'add_annotation', TempID: 'sn1',
                Annotation: { Kind: 'sticky', Text: 'Auth', Position: { X: 80, Y: 180 }, Size: { Width: 120, Height: 60 }, Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'sp1' } },
            },
            {
                Type: 'update_document',
                Changes: {
                    SemanticModel: {
                        Kind: 'sequence',
                        Participants: ['sp1', 'sp2'],
                        Events: [
                            { Kind: 'phase', Label: 'Handshake' },
                            { Kind: 'call', EdgeID: 'se1' },
                            { Kind: 'note', AnnotationID: 'sn1' },
                            { Kind: 'return', EdgeID: 'se2' },
                            { Kind: 'end' },
                        ],
                    },
                },
            },
        ], { AllocateID: allocUpperUuid }));
        expect(seqRes.Document.SemanticModel).toEqual({
            Kind: 'sequence',
            Participants: [CanonicalDiagramKey(seqRes.AllocatedIDs.sp1!), CanonicalDiagramKey(seqRes.AllocatedIDs.sp2!)],
            Events: [
                { Kind: 'phase', Label: 'Handshake' },
                { Kind: 'call', EdgeID: CanonicalDiagramKey(seqRes.AllocatedIDs.se1!) },
                { Kind: 'note', AnnotationID: CanonicalDiagramKey(seqRes.AllocatedIDs.sn1!) },
                { Kind: 'return', EdgeID: CanonicalDiagramKey(seqRes.AllocatedIDs.se2!) },
                { Kind: 'end' },
            ],
        });
        assertExactUndo(doc, seqRes);

        // 5. State dialect (States keys, ParentID, and Transitions)
        const stateRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'st-parent', Node: { Label: 'Active', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'add_node', TempID: 'st-child', Node: { Label: 'Running', Position: { X: 260, Y: 40 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'add_edge', TempID: 'st-edge', Edge: { SourceNodeID: 'st-parent', TargetNodeID: 'st-child' } },
            {
                Type: 'update_document',
                Changes: {
                    SemanticModel: {
                        Kind: 'state',
                        States: {
                            'st-parent': { Kind: 'composite' },
                            'st-child': { Kind: 'state', ParentID: 'st-parent' },
                        },
                        Transitions: ['st-edge'],
                    },
                },
            },
        ], { AllocateID: allocUpperUuid }));
        const parentKey = CanonicalDiagramKey(stateRes.AllocatedIDs['st-parent']!);
        const childKey = CanonicalDiagramKey(stateRes.AllocatedIDs['st-child']!);
        const trKey = CanonicalDiagramKey(stateRes.AllocatedIDs['st-edge']!);
        expect(stateRes.Document.SemanticModel).toEqual({
            Kind: 'state',
            States: {
                [parentKey]: { Kind: 'composite' },
                [childKey]: { Kind: 'state', ParentID: parentKey },
            },
            Transitions: [trKey],
        });
        assertExactUndo(doc, stateRes);

        // 6. Mapped key collision between TempID and its allocated key rejects cleanly and rolls back atomically
        const collisionRes = ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 't-col', Node: { Label: 'Colliding', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            {
                Type: 'update_document',
                Changes: {
                    SemanticModel: {
                        Kind: 'er',
                        Entities: {
                            't-col': [{ Name: 'A', Type: 'int' }],
                            'alloc-fixed': [{ Name: 'B', Type: 'int' }],
                        },
                    },
                },
            },
        ], { AllocateID: () => 'alloc-fixed' });
        expect(collisionRes).toMatchObject({ Success: false, Code: 'invalid-operation', FailedIndex: 1 });

        // 7. Non-TempID non-canonical uppercase UUID key still fails validation, and unknown TempID still fails loudly
        const hexUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const nonCanonicalRes = ApplyDiagramOperations(doc, [
            { Type: 'add_node', Node: { ID: hexUuid, Label: 'Upper', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'update_document', Changes: { SemanticModel: { Kind: 'er', Entities: { [hexUuid.toUpperCase()]: [{ Name: 'X', Type: 'int' }] } } } },
        ]);
        expect(nonCanonicalRes).toMatchObject({ Success: false, Code: 'validation-failed' });

        const unknownTempRes = ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 'known-t', Node: { Label: 'Known', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'update_document', Changes: { SemanticModel: { Kind: 'er', Entities: { 'unknown-t': [{ Name: 'X', Type: 'int' }] } } } },
        ]);
        expect(unknownTempRes).toMatchObject({ Success: false, Code: 'validation-failed' });

        // 8. Deleting a TempID-created element later in the same batch prunes its mapped SemanticModel entry and undoes cleanly
        const addThenDeleteRes = expectSuccess(ApplyDiagramOperations(doc, [
            { Type: 'add_node', TempID: 't-del', Node: { Label: 'Ephemeral', Position: { X: 50, Y: 50 }, Size: { Width: 160, Height: 80 } } },
            { Type: 'update_document', Changes: { SemanticModel: { Kind: 'er', Entities: { 't-del': [{ Name: 'ID', Type: 'int' }], n1: [{ Name: 'Keep', Type: 'int' }] } } } },
            { Type: 'delete_node', NodeID: 't-del' },
        ], { AllocateID: allocUpperUuid }));
        expect(addThenDeleteRes.Document.SemanticModel).toEqual({
            Kind: 'er',
            Entities: { n1: [{ Name: 'Keep', Type: 'int' }] },
        });
        assertExactUndo(doc, addThenDeleteRes);
    });
});

describe('Regression Coverage: Cycle 7 Layout Scope Types, Relocation Paint Order, and Strict Layout Op Validation (F-1, F-2, F-3)', () => {
    function paintOrderOnPage(doc: DiagramDocument, pageID: string): string[] {
        const layers = (doc.Layers ?? []).slice().sort(CompareDiagramOrder);
        const cmp = DiagramPaintComparator(layers);
        const onPage = (item: { PageID?: string }): boolean => item.PageID === pageID;
        return [
            ...doc.Groups.filter(onPage).map((item) => ({ item, rank: 0 })),
            ...doc.Edges.filter(onPage).map((item) => ({ item, rank: 1 })),
            ...doc.Nodes.filter(onPage).map((item) => ({ item, rank: 2 })),
            ...(doc.Annotations ?? []).filter(onPage).map((item) => ({ item, rank: 3 })),
        ]
            .sort(cmp)
            .map(({ item }) => item.ID);
    }

    it('F-1: restricts PageID/LayerID to DiagramDocumentLayoutOptions on AutoLayoutDiagramDocument and rejects them on store/hierarchical options', () => {
        // 1. Compile-time contract verification against the real TypeScript sources
        const pkgDir = path.resolve(process.cwd(), 'src').endsWith(path.join('diagram-core', 'src'))
            ? process.cwd()
            : path.resolve(process.cwd(), 'packages/UI/diagram-core');
        const configPath = path.join(pkgDir, 'tsconfig.json');
        const parsed = ts.readConfigFile(configPath, ts.sys.readFile);
        expect(parsed.error).toBeUndefined();
        const config = ts.parseJsonConfigFileContent(parsed.config, ts.sys, pkgDir);
        const probePath = path.join(pkgDir, 'src', '__typecheck_f1_probe__.ts');
        const probeSource = `
import {
    AutoLayoutDiagramDocument,
    ComputeHierarchicalLayout,
    DiagramDocumentStore,
    type DiagramDocument,
    type DiagramDocumentLayoutOptions,
} from './index.js';

declare const doc: DiagramDocument;
declare const store: DiagramDocumentStore;

// Valid: DiagramDocumentLayoutOptions on AutoLayoutDiagramDocument
const scopedOpts: DiagramDocumentLayoutOptions = { PageID: 'p2', LayerID: 'l2', Direction: 'vertical' };
AutoLayoutDiagramDocument(doc, scopedOpts);
AutoLayoutDiagramDocument(doc, { PageID: 'p2', Direction: 'vertical' });
AutoLayoutDiagramDocument(doc, { LayerID: 'l2' });

// Invalid: PageID/LayerID must NOT be accepted on DiagramDocumentStore or ComputeHierarchicalLayout
store.ApplyAutoLayout({ PageID: 'p2', Direction: 'vertical' });
store.PreviewAutoLayout({ LayerID: 'l1' });
ComputeHierarchicalLayout([], [], { PageID: 'p2' });
ComputeHierarchicalLayout([], [], { LayerID: 'l1' });
`;
        const baseHost = ts.createCompilerHost(config.options);
        const host: ts.CompilerHost = {
            ...baseHost,
            fileExists: (fileName) => fileName === probePath || baseHost.fileExists(fileName),
            readFile: (fileName) => (fileName === probePath ? probeSource : baseHost.readFile(fileName)),
            getSourceFile: (fileName, languageVersion, onError, shouldCreate) =>
                fileName === probePath
                    ? ts.createSourceFile(fileName, probeSource, languageVersion)
                    : baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreate),
        };
        const program = ts.createProgram([probePath], { ...config.options, noEmit: true }, host);
        const probeDiags = ts
            .getPreEmitDiagnostics(program, program.getSourceFile(probePath))
            .map((d) => ({
                code: d.code,
                line: d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : -1,
                message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
            }));
        expect(probeDiags).toHaveLength(4);
        expect(probeDiags.every((d) => d.code === 2353)).toBe(true);
        expect(probeDiags.map((d) => d.message)).toEqual([
            expect.stringContaining("'PageID'"),
            expect.stringContaining("'LayerID'"),
            expect.stringContaining("'PageID'"),
            expect.stringContaining("'LayerID'"),
        ]);

        // 2. Runtime behavior of AutoLayoutDiagramDocument with DiagramDocumentLayoutOptions
        const multiPageDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f1-doc',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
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
                makeNode('a', { PageID: 'p1', LayerID: 'l1', Position: { X: 777, Y: 333 } }),
                makeNode('b', { PageID: 'p1', LayerID: 'l1', Position: { X: 555, Y: 111 } }),
                makeNode('c', { PageID: 'p2', LayerID: 'l2', Position: { X: 900, Y: 400 } }),
                makeNode('e', { PageID: 'p2', LayerID: 'l2', Position: { X: 100, Y: 400 } }),
            ],
            Edges: [
                makeEdge('e1', 'a', 'b', { PageID: 'p1', LayerID: 'l1' }),
                makeEdge('e2', 'c', 'e', { PageID: 'p2', LayerID: 'l2' }),
            ],
        };
        const opts: DiagramDocumentLayoutOptions = { PageID: 'p2', Direction: 'vertical' };
        const laidP2 = AutoLayoutDiagramDocument(multiPageDoc, opts);
        expect(laidP2.Direction).toBe('horizontal');
        expect(laidP2.Nodes.find((n) => n.ID === 'a')?.Position).toEqual({ X: 777, Y: 333 });
        expect(laidP2.Nodes.find((n) => n.ID === 'b')?.Position).toEqual({ X: 555, Y: 111 });
        const nodeC = laidP2.Nodes.find((n) => n.ID === 'c')!;
        const nodeE = laidP2.Nodes.find((n) => n.ID === 'e')!;
        expect(nodeE.Position.Y).toBeGreaterThan(nodeC.Position.Y);

        // Blank scope strings or pageless doc with scope filters leave the document untouched
        expect(AutoLayoutDiagramDocument(multiPageDoc, { PageID: '', Direction: 'vertical' })).toEqual(multiPageDoc);
        expect(AutoLayoutDiagramDocument(multiPageDoc, { LayerID: '', Direction: 'vertical' })).toEqual(multiPageDoc);
        const pagelessDoc: DiagramDocument = {
            ID: 'f1-pageless',
            Direction: 'horizontal',
            Nodes: [makeNode('a', { PageID: undefined, LayerID: undefined, Position: { X: 777, Y: 333 } })],
            Edges: [],
            Groups: [],
        };
        const pagelessLaid = AutoLayoutDiagramDocument(pagelessDoc, { PageID: 'p2', Direction: 'vertical' });
        expect(pagelessLaid.Direction).toBe('horizontal');
        expect(pagelessLaid.Nodes[0]?.Position).toEqual({ X: 777, Y: 333 });
        expect(pagelessLaid).toEqual(CloneDiagramValue(pagelessDoc));
    });

    it('F-2: preserves paint order on delete_layer and delete_page with and without explicit ZIndex, both above and below destination content, with exact undo', () => {
        // 1. delete_layer merging higher layer into lower layer WITH explicit ZIndex
        const layerExplicitDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f2-layer-explicit',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Page 1', Order: 0 }],
            Layers: [
                { ID: 'l0', PageID: 'p1', Name: 'Low', Order: 0, Visible: true, Locked: false },
                { ID: 'l1', PageID: 'p1', Name: 'Top', Order: 1, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                makeNode('low', { PageID: 'p1', LayerID: 'l0', ZIndex: 10 }),
                makeNode('top', { PageID: 'p1', LayerID: 'l1', ZIndex: 0 }),
                makeNode('top-2', { PageID: 'p1', LayerID: 'l1', ZIndex: 5 }),
            ],
            Edges: [],
        };
        expect(paintOrderOnPage(layerExplicitDoc, 'p1')).toEqual(['low', 'top', 'top-2']);

        const mergeTopIntoLow = expectSuccess(
            ApplyDiagramOperation(layerExplicitDoc, { Type: 'delete_layer', LayerID: 'l1', MoveToLayerID: 'l0' }),
        );
        expect(paintOrderOnPage(mergeTopIntoLow.Document, 'p1')).toEqual(['low', 'top', 'top-2']);
        expect(mergeTopIntoLow.Inverse).toContainEqual(
            expect.objectContaining({ Type: 'update_node', NodeID: 'top', Changes: { LayerID: 'l1', ZIndex: 0 } }),
        );
        assertExactUndo(layerExplicitDoc, mergeTopIntoLow);

        // 2. delete_layer merging LOWER layer into HIGHER layer WITH explicit ZIndex (low stays below top)
        const mergeLowIntoTop = expectSuccess(
            ApplyDiagramOperation(layerExplicitDoc, { Type: 'delete_layer', LayerID: 'l0', MoveToLayerID: 'l1' }),
        );
        expect(paintOrderOnPage(mergeLowIntoTop.Document, 'p1')).toEqual(['low', 'top', 'top-2']);
        assertExactUndo(layerExplicitDoc, mergeLowIntoTop);

        // 3. delete_layer WITHOUT explicit ZIndex (canonical ID tie-break would invert z-low < a-top without rebasing)
        const layerImplicitDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f2-layer-implicit',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Page 1', Order: 0 }],
            Layers: [
                { ID: 'l0', PageID: 'p1', Name: 'Low', Order: 0, Visible: true, Locked: false },
                { ID: 'l1', PageID: 'p1', Name: 'Top', Order: 1, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                makeNode('z-low', { PageID: 'p1', LayerID: 'l0' }),
                makeNode('a-top', { PageID: 'p1', LayerID: 'l1' }),
            ],
            Edges: [],
        };
        expect(paintOrderOnPage(layerImplicitDoc, 'p1')).toEqual(['z-low', 'a-top']);

        const mergeImplicitTopIntoLow = expectSuccess(
            ApplyDiagramOperation(layerImplicitDoc, { Type: 'delete_layer', LayerID: 'l1', MoveToLayerID: 'l0' }),
        );
        expect(paintOrderOnPage(mergeImplicitTopIntoLow.Document, 'p1')).toEqual(['z-low', 'a-top']);
        expect(mergeImplicitTopIntoLow.Inverse).toContainEqual(
            expect.objectContaining({ Type: 'update_node', NodeID: 'a-top', Changes: { LayerID: 'l1' }, Clear: ['ZIndex'] }),
        );
        const undoneImplicitTop = assertExactUndo(layerImplicitDoc, mergeImplicitTopIntoLow);
        expect(undoneImplicitTop.Nodes.find((n) => n.ID === 'a-top')?.ZIndex).toBeUndefined();

        const mergeImplicitLowIntoTop = expectSuccess(
            ApplyDiagramOperation(layerImplicitDoc, { Type: 'delete_layer', LayerID: 'l0', MoveToLayerID: 'l1' }),
        );
        expect(paintOrderOnPage(mergeImplicitLowIntoTop.Document, 'p1')).toEqual(['z-low', 'a-top']);
        const undoneImplicitLow = assertExactUndo(layerImplicitDoc, mergeImplicitLowIntoTop);
        expect(undoneImplicitLow.Nodes.find((n) => n.ID === 'z-low')?.ZIndex).toBeUndefined();

        // Destination layer with a locked node still accepts merge from below without mutating the locked node
        const destLockedNodeDoc: DiagramDocument = {
            ...layerExplicitDoc,
            ID: 'f2-dest-locked-node',
            Nodes: [
                makeNode('low', { PageID: 'p1', LayerID: 'l0', ZIndex: 10 }),
                makeNode('top-locked', { PageID: 'p1', LayerID: 'l1', ZIndex: 0, Locked: true }),
            ],
        };
        const mergeBelowLocked = expectSuccess(
            ApplyDiagramOperation(destLockedNodeDoc, { Type: 'delete_layer', LayerID: 'l0', MoveToLayerID: 'l1' }),
        );
        expect(paintOrderOnPage(mergeBelowLocked.Document, 'p1')).toEqual(['low', 'top-locked']);
        expect(mergeBelowLocked.Document.Nodes.find((n) => n.ID === 'top-locked')?.ZIndex).toBe(0);
        assertExactUndo(destLockedNodeDoc, mergeBelowLocked);

        // Multi-op batch reordering layer above another before delete_layer respects updated layer order
        const reorderedMerge = expectSuccess(
            ApplyDiagramOperations(layerExplicitDoc, [
                { Type: 'upsert_layer', Layer: { ID: 'l0', PageID: 'p1', Name: 'Now Top', Order: 5, Visible: true, Locked: false } },
                { Type: 'delete_layer', LayerID: 'l1', MoveToLayerID: 'l0' },
            ]),
        );
        expect(paintOrderOnPage(reorderedMerge.Document, 'p1')).toEqual(['top', 'top-2', 'low']);
        assertExactUndo(layerExplicitDoc, reorderedMerge);

        // 4. delete_page merging two layers WITH explicit ZIndex (across groups, edges, nodes, annotations) onto nonempty destination
        const pageExplicitDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f2-page-explicit',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1a', PageID: 'p1', Name: 'P1 Low', Order: 0, Visible: true, Locked: false },
                { ID: 'l1b', PageID: 'p1', Name: 'P1 Top', Order: 1, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'P2 Base', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [makeGroup('g-low', { PageID: 'p1', LayerID: 'l1a', ZIndex: 12 })],
            Nodes: [
                makeNode('low', { PageID: 'p1', LayerID: 'l1a', ZIndex: 10 }),
                makeNode('top', { PageID: 'p1', LayerID: 'l1b', ZIndex: 0 }),
                makeNode('p2-existing', { PageID: 'p2', LayerID: 'l2', ZIndex: 50 }),
            ],
            Edges: [makeEdge('e-top', 'low', 'top', { PageID: 'p1', LayerID: 'l1b', ZIndex: 0 })],
            Annotations: [makeNote('a-top', { PageID: 'p1', LayerID: 'l1b', ZIndex: 0 })],
        };
        const beforeP1Order = paintOrderOnPage(pageExplicitDoc, 'p1');
        expect(beforeP1Order).toEqual(['low', 'g-low', 'e-top', 'top', 'a-top']);

        const deletedPageExplicit = expectSuccess(
            ApplyDiagramOperation(pageExplicitDoc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2', MoveToLayerID: 'l2' }),
        );
        expect(paintOrderOnPage(deletedPageExplicit.Document, 'p2')).toEqual(['p2-existing', ...beforeP1Order]);
        assertExactUndo(pageExplicitDoc, deletedPageExplicit);

        // 5. delete_page merging two layers WITHOUT explicit ZIndex (both nonempty and empty destination)
        const pageImplicitDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f2-page-implicit',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1a', PageID: 'p1', Name: 'P1 Low', Order: 0, Visible: true, Locked: false },
                { ID: 'l1b', PageID: 'p1', Name: 'P1 Top', Order: 1, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'P2 Base', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [],
            Nodes: [
                makeNode('z-low', { PageID: 'p1', LayerID: 'l1a' }),
                makeNode('a-top', { PageID: 'p1', LayerID: 'l1b' }),
                makeNode('m-dest', { PageID: 'p2', LayerID: 'l2' }),
            ],
            Edges: [],
        };
        expect(paintOrderOnPage(pageImplicitDoc, 'p1')).toEqual(['z-low', 'a-top']);
        const deletedPageImplicit = expectSuccess(
            ApplyDiagramOperation(pageImplicitDoc, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2', MoveToLayerID: 'l2' }),
        );
        expect(paintOrderOnPage(deletedPageImplicit.Document, 'p2')).toEqual(['m-dest', 'z-low', 'a-top']);
        const undonePageImplicit = assertExactUndo(pageImplicitDoc, deletedPageImplicit);
        expect(undonePageImplicit.Nodes.find((n) => n.ID === 'z-low')?.ZIndex).toBeUndefined();
        expect(undonePageImplicit.Nodes.find((n) => n.ID === 'a-top')?.ZIndex).toBeUndefined();

        const pageImplicitEmptyDest: DiagramDocument = {
            ...pageImplicitDoc,
            ID: 'f2-page-implicit-empty',
            Nodes: pageImplicitDoc.Nodes.filter((n) => n.PageID === 'p1'),
        };
        const deletedIntoEmpty = expectSuccess(
            ApplyDiagramOperation(pageImplicitEmptyDest, { Type: 'delete_page', PageID: 'p1', MoveToPageID: 'p2', MoveToLayerID: 'l2' }),
        );
        expect(paintOrderOnPage(deletedIntoEmpty.Document, 'p2')).toEqual(['z-low', 'a-top']);
        assertExactUndo(pageImplicitEmptyDest, deletedIntoEmpty);
    });

    it('F-3: rejects blank/non-string PageID/LayerID on auto_layout and auto_size_groups and rejects Direction/PageID/LayerID inside Options', () => {
        const doc: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'f3-doc',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [
                { ID: 'p1', Name: 'Page 1', Order: 0 },
                { ID: 'p2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
            ],
            Groups: [
                makeGroup('g1', { PageID: 'p1', LayerID: 'l1', Position: { X: 10, Y: 10 }, Size: { Width: 800, Height: 600 } }),
                makeGroup('g2', { PageID: 'p2', LayerID: 'l2', Position: { X: 10, Y: 10 }, Size: { Width: 800, Height: 600 } }),
            ],
            Nodes: [
                makeNode('a', { PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Position: { X: 777, Y: 333 } }),
                makeNode('b', { PageID: 'p1', LayerID: 'l1', GroupID: 'g1', Position: { X: 555, Y: 111 } }),
                makeNode('c', { PageID: 'p2', LayerID: 'l2', GroupID: 'g2', Position: { X: 888, Y: 444 } }),
                makeNode('d', { PageID: 'p2', LayerID: 'l2', GroupID: 'g2', Position: { X: 666, Y: 222 } }),
            ],
            Edges: [
                makeEdge('e1', 'a', 'b', { PageID: 'p1', LayerID: 'l1' }),
                makeEdge('e2', 'c', 'd', { PageID: 'p2', LayerID: 'l2' }),
            ],
        };
        const originalSnapshot = CloneDiagramValue(doc);
        const baseRevision = ComputeDiagramRevision(doc);

        const invalidOps: DiagramOperation[] = [
            { Type: 'auto_layout', PageID: '' },
            { Type: 'auto_layout', PageID: '   ' },
            { Type: 'auto_layout', PageID: null } as unknown as DiagramOperation,
            { Type: 'auto_layout', PageID: 123 } as unknown as DiagramOperation,
            { Type: 'auto_layout', LayerID: '' },
            { Type: 'auto_layout', LayerID: '  ' },
            { Type: 'auto_layout', LayerID: false } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { PageID: 'p2' } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { LayerID: 'l2' } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { Direction: 'vertical' } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { Direction: 'TB' } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { PageID: undefined } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { UnknownOption: 42 } } as unknown as DiagramOperation,
            { Type: 'auto_layout', Options: { NodeSeparation: Number.NaN } },
            { Type: 'auto_size_groups', PageID: '' },
            { Type: 'auto_size_groups', PageID: '   ' },
            { Type: 'auto_size_groups', PageID: null } as unknown as DiagramOperation,
            { Type: 'auto_size_groups', LayerID: '' },
            { Type: 'auto_size_groups', LayerID: '  ' },
            { Type: 'auto_size_groups', LayerID: 42 } as unknown as DiagramOperation,
        ];

        for (const op of invalidOps) {
            const res = ApplyDiagramOperation(doc, op);
            expect(res).toMatchObject({
                Success: false,
                Code: 'invalid-operation',
                FailedIndex: 0,
                Revision: baseRevision,
            });
            expect(doc).toEqual(originalSnapshot);
            expect(ComputeDiagramRevision(doc)).toBe(baseRevision);
        }

        // Atomic batch rollback: valid earlier op is discarded when an invalid auto_layout follows
        const batchFail = ApplyDiagramOperations(doc, [
            { Type: 'add_node', Node: { Label: 'Temp', Position: { X: 50, Y: 50 }, Size: { Width: 120, Height: 60 } } },
            { Type: 'auto_layout', Options: { PageID: 'p2' } } as unknown as DiagramOperation,
        ]);
        expect(batchFail).toMatchObject({
            Success: false,
            Code: 'invalid-operation',
            FailedIndex: 1,
            Revision: baseRevision,
        });
        expect(doc).toEqual(originalSnapshot);

        // Valid tuning Options + top-level scope still succeed and undo cleanly
        const validScoped = expectSuccess(
            ApplyDiagramOperation(doc, {
                Type: 'auto_layout',
                PageID: 'p2',
                Direction: 'vertical',
                Options: { NodeSeparation: 140, Margin: 32 },
            }),
        );
        expect(validScoped.Document.Nodes.find((n) => n.ID === 'a')?.Position).toEqual({ X: 777, Y: 333 });
        expect(validScoped.Document.Nodes.find((n) => n.ID === 'b')?.Position).toEqual({ X: 555, Y: 111 });
        assertExactUndo(doc, validScoped);

        // Direct AutoSizeDiagramGroups with blank scope strings leaves groups unchanged
        expect(AutoSizeDiagramGroups(doc, undefined, { PageID: '' })).toEqual(doc.Groups);
        expect(AutoSizeDiagramGroups(doc, undefined, { LayerID: '' })).toEqual(doc.Groups);
    });
});
