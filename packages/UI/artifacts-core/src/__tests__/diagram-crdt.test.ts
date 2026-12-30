import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    ApplyDiagramOperationsToCrdt,
    AttachDiagramUndoRowGuard,
    BuildDiagramPresencePreview,
    CoalesceDiagramPresencePreview,
    ComputeDiagramContentChanges,
    DIAGRAM_ANNOTATIONS_MAP,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_LAYERS_MAP,
    DIAGRAM_META_MAP,
    DIAGRAM_NODES_MAP,
    DIAGRAM_PAGES_MAP,
    DIAGRAM_PRESENCE_MAX_BYTES,
    DIAGRAM_PRESENCE_MIN_INTERVAL_MS,
    ExtractDiagramPresenceTargets,
    FormatDiagramPresenceLabel,
    HasDiagramCrdtContent,
    HydrateYDocFromRoomResetPayload,
    IsDiagramPresenceStale,
    IsServerOwnedPresenceClientId,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ProjectDiagramPresenceToViewport,
    ReadDiagramFromCrdt,
    ReadRawDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    SERVER_AGENT_PRESENCE_MIN_CLIENT_ID,
    ValidateDiagramCrdt,
    type CollaboratorPresence,
    type RawDiagramCrdtSnapshot,
} from '../index.js';

function createIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-cup-flow',
        Title: 'ICF Artisan Cup Judging Flow',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        GridSize: 20,
        Pages: [{ ID: 'page-main', Name: 'Main Flow', Order: 0 }],
        Layers: [{ ID: 'layer-base', PageID: 'page-main', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [
            {
                ID: 'group-intake',
                Kind: 'group',
                Label: 'Flight Intake',
                Position: { X: 40, Y: 40 },
                Size: { Width: 420, Height: 220 },
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Receive Flight',
                Position: { X: 80, Y: 80 },
                Size: { Width: 180, Height: 64 },
                Ports: [{ ID: 'out-1', Direction: 'output', Side: 'bottom' }],
                GroupID: 'group-intake',
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
            {
                ID: 'node-score',
                Kind: 'process',
                Label: 'Score Entries',
                Position: { X: 80, Y: 220 },
                Size: { Width: 180, Height: 72 },
                Ports: [
                    { ID: 'in-1', Direction: 'input', Side: 'top' },
                    { ID: 'out-2', Direction: 'output', Side: 'bottom' },
                ],
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'out-1',
                TargetNodeID: 'node-score',
                TargetPortID: 'in-1',
                Label: 'Verified',
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Annotations: [
            {
                ID: 'note-claire',
                Kind: 'sticky',
                Text: 'Claire Dubois reviews anonymized flight notes before jury handoff.',
                Position: { X: 320, Y: 100 },
                Size: { Width: 180, Height: 90 },
                Anchor: { Kind: 'node', PageID: 'page-main', ElementID: 'node-intake' },
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
    };
}

describe('Diagram CRDT codec & scoped presence (PR1-S23)', () => {
    it('populates and reads all seven content roots without touching Y.Text(content)', () => {
        const ydoc = new Y.Doc();
        const fixture = createIcfDiagram();
        expect(HasDiagramCrdtContent(ydoc)).toBe(false);
        expect(PopulateDiagramCrdt(ydoc, fixture, { Origin: 'server-seed' })).toBe(true);
        expect(HasDiagramCrdtContent(ydoc)).toBe(true);
        expect(ydoc.share.has('content')).toBe(false);

        for (const root of DIAGRAM_CONTENT_ROOT_NAMES) {
            expect(ydoc.share.has(root)).toBe(true);
        }
        expect(DIAGRAM_CONTENT_ROOT_NAMES).toEqual([
            DIAGRAM_META_MAP,
            DIAGRAM_PAGES_MAP,
            DIAGRAM_LAYERS_MAP,
            DIAGRAM_NODES_MAP,
            DIAGRAM_EDGES_MAP,
            DIAGRAM_GROUPS_MAP,
            DIAGRAM_ANNOTATIONS_MAP,
        ]);

        const validation = ValidateDiagramCrdt(ydoc);
        expect(validation.Valid).toBe(true);
        expect(validation.Materialized?.Document.Title).toBe('ICF Artisan Cup Judging Flow');
        expect(validation.Materialized?.Document.Nodes).toHaveLength(2);
        expect(validation.Materialized?.Document.Edges).toHaveLength(1);
        expect(validation.Materialized?.Document.Annotations).toHaveLength(1);
    });

    it('converges identically under independent concurrent edits delivered in opposite orders', () => {
        const seed = new Y.Doc();
        PopulateDiagramCrdt(seed, createIcfDiagram(), { Origin: 'server-seed' });
        const initUpdate = Y.encodeStateAsUpdate(seed);

        const peerA = new Y.Doc();
        const peerB = new Y.Doc();
        Y.applyUpdate(peerA, initUpdate);
        Y.applyUpdate(peerB, initUpdate);

        // Peer A updates node-intake label & position
        const aRes = ApplyDiagramOperationsToCrdt(
            peerA,
            [
                {
                    Kind: 'upsert-node',
                    Node: {
                        ...createIcfDiagram().Nodes[0],
                        Label: 'Receive Competition Flight',
                        Position: { X: 120, Y: 90 },
                    },
                },
            ],
            'local-a',
        );
        expect(aRes.Applied).toBe(true);

        // Peer B concurrently updates node-score label & adds an annotation
        const bRes = ApplyDiagramOperationsToCrdt(
            peerB,
            [
                {
                    Kind: 'upsert-node',
                    Node: {
                        ...createIcfDiagram().Nodes[1],
                        Label: 'Panel Blind Scoring',
                    },
                },
                {
                    Kind: 'upsert-annotation',
                    Annotation: {
                        ID: 'note-jury',
                        Kind: 'callout',
                        Text: 'Jury blind protocol active',
                        Position: { X: 360, Y: 240 },
                        Size: { Width: 170, Height: 70 },
                        PageID: 'page-main',
                        LayerID: 'layer-base',
                    },
                },
            ],
            'local-b',
        );
        expect(bRes.Applied).toBe(true);

        const updateA = Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(seed));
        const updateB = Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(seed));

        // Deliver A then B to replica 1, and B then A to replica 2
        const replicaAB = new Y.Doc();
        const replicaBA = new Y.Doc();
        Y.applyUpdate(replicaAB, initUpdate);
        Y.applyUpdate(replicaBA, initUpdate);

        Y.applyUpdate(replicaAB, updateA);
        Y.applyUpdate(replicaAB, updateB);

        Y.applyUpdate(replicaBA, updateB);
        Y.applyUpdate(replicaBA, updateA);

        const jsonAB = ReconstructDiagramJsonFromCrdt(replicaAB);
        const jsonBA = ReconstructDiagramJsonFromCrdt(replicaBA);
        expect(jsonAB).not.toBeNull();
        expect(jsonAB).toBe(jsonBA);

        const doc = ReadDiagramFromCrdt(replicaAB)!.Document;
        expect(doc.Nodes.find((n) => n.ID === 'node-intake')?.Label).toBe('Receive Competition Flight');
        expect(doc.Nodes.find((n) => n.ID === 'node-score')?.Label).toBe('Panel Blind Scoring');
        expect(doc.Annotations?.map((a) => a.ID)).toContain('note-jury');
    });

    it('purely recovers orphan edges, detached anchors, missing groups, and breaks parent cycles at greatest canonical key', () => {
        const raw: RawDiagramCrdtSnapshot = {
            Meta: { SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: 'repair-doc', Title: 'Repair Check', Direction: 'vertical' },
            Pages: [{ ID: 'page-main', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'layer-base', PageID: 'page-main', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [
                {
                    ID: 'grp-alpha',
                    Kind: 'group',
                    Label: 'Alpha',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 200, Height: 200 },
                    ParentGroupID: 'grp-zeta',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
                {
                    ID: 'grp-zeta',
                    Kind: 'group',
                    Label: 'Zeta',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 200, Height: 200 },
                    ParentGroupID: 'grp-alpha',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            ],
            Nodes: [
                {
                    ID: 'node-alive',
                    Kind: 'process',
                    Label: 'Alive',
                    Position: { X: 10, Y: 10 },
                    Size: { Width: 160, Height: 60 },
                    Ports: [],
                    GroupID: 'grp-deleted',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            ],
            Edges: [
                {
                    ID: 'edge-orphan',
                    SourceNodeID: 'node-alive',
                    TargetNodeID: 'node-deleted',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            ],
            Annotations: [
                {
                    ID: 'note-detached',
                    Kind: 'sticky',
                    Text: 'Detached note',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 140, Height: 60 },
                    Anchor: { Kind: 'node', PageID: 'page-main', ElementID: 'node-deleted' },
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            ],
        };

        const first = MaterializeDiagram(raw);
        const second = MaterializeDiagram(raw);
        expect(first.NeedsCompactionCleanup).toBe(true);
        expect(first.Document.Edges).toHaveLength(0);
        expect(first.Document.Nodes[0].GroupID ?? null).toBeNull();
        expect(first.Document.Annotations?.[0].Anchor).toBeUndefined();
        // Cycle between grp-alpha and grp-zeta broken at greatest canonical key (grp-zeta)
        expect(first.Document.Groups.find((g) => g.ID === 'grp-zeta')?.ParentGroupID ?? null).toBeNull();
        expect(first.Document.Groups.find((g) => g.ID === 'grp-alpha')?.ParentGroupID).toBe('grp-zeta');
        expect(first.Diagnostics.map((d) => d.Code)).toEqual(
            expect.arrayContaining(['orphan-edge-suppressed', 'group-member-lifted', 'anchor-detached', 'group-cycle-broken']),
        );
        // Pure idempotence
        expect(ExportDiagramToJson(first.Document, false)).toBe(ExportDiagramToJson(second.Document, false));
    });

    it('restores deleted node and retains incident edges across selective UndoManager undo/redo', () => {
        const ydoc = new Y.Doc();
        PopulateDiagramCrdt(ydoc, createIcfDiagram(), { Origin: 'server-seed' });

        const roots = DIAGRAM_CONTENT_ROOT_NAMES.map((name) => ydoc.getMap(name));
        const undoManager = new Y.UndoManager(roots, {
            trackedOrigins: new Set(['local']),
            captureTimeout: 500,
        });
        const detachGuard = AttachDiagramUndoRowGuard(ydoc, undoManager);

        try {
            // Local delete-node with explicit CascadeEdges: true deletes node & incident edge atomically in one undo unit.
            const delResult = ApplyDiagramOperationsToCrdt(
                ydoc,
                [{ Kind: 'delete-node', NodeID: 'node-score', CascadeEdges: true }],
                'local',
            );
            expect(delResult.Applied).toBe(true);
            undoManager.stopCapturing();

            const matAfterDelete = ReadDiagramFromCrdt(ydoc)!;
            expect(matAfterDelete.Document.Nodes.map((n) => n.ID)).toEqual(['node-intake']);
            expect(matAfterDelete.Document.Edges).toHaveLength(0);

            // Selective undo restores both node and incident edge cleanly.
            expect(undoManager.canUndo()).toBe(true);
            undoManager.undo();
            const matAfterUndo = ReadDiagramFromCrdt(ydoc)!;
            expect(matAfterUndo.Document.Nodes.map((n) => n.ID)).toEqual(['node-intake', 'node-score']);
            expect(matAfterUndo.Document.Edges.map((e) => e.ID)).toEqual(['edge-1']);

            // Simulate concurrent raw node deletion leaving edge-1 orphaned in raw CRDT:
            // raw edge row stays retained through the undo window while MaterializeDiagram suppresses it.
            ydoc.transact(() => {
                ydoc.getMap(DIAGRAM_NODES_MAP).delete('node-score');
            }, 'local');
            undoManager.stopCapturing();
            expect(ReadRawDiagramFromCrdt(ydoc).Raw?.Edges).toHaveLength(1);
            expect(ReadDiagramFromCrdt(ydoc)!.Document.Edges).toHaveLength(0);
            undoManager.undo();
            expect(ReadDiagramFromCrdt(ydoc)!.Document.Edges.map((e) => e.ID)).toEqual(['edge-1']);
        } finally {
            detachGuard();
            undoManager.destroy();
        }
    });

    it('hydrates room reset payload cleanly and computes canonical content changes', () => {
        const before = createIcfDiagram();
        const after: DiagramDocument = {
            ...before,
            Title: 'ICF Artisan Cup Judging Flow (Revised)',
            Nodes: before.Nodes.slice(0, 1),
            Edges: [],
        };

        const ydoc = new Y.Doc();
        PopulateDiagramCrdt(ydoc, before, { Origin: 'server-seed' });

        HydrateYDocFromRoomResetPayload(ydoc, ExportDiagramToJson(after, false), 'diagram');
        const materialized = ReadDiagramFromCrdt(ydoc);
        expect(materialized?.Document.Title).toBe('ICF Artisan Cup Judging Flow (Revised)');
        expect(materialized?.Document.Nodes).toHaveLength(1);

        const diff = ComputeDiagramContentChanges(before, after);
        expect(diff.HasChanges).toBe(true);
        expect(diff.RemovedIDs).toEqual(expect.arrayContaining(['node-score', 'edge-1']));
    });

    it('builds, coalesces, filters, and projects scoped diagram presence targets cleanly', () => {
        const preview = BuildDiagramPresencePreview({
            PageID: 'page-main',
            SelectedIDs: ['node-intake', 'node-intake'],
            Cursor: { X: 145.678, Y: 220.123 },
            DragPreview: [{ ID: 'node-intake', Position: { X: 160, Y: 240 } }],
            ActiveTool: 'select',
            NowMs: 1_000,
        });
        expect(preview?.SelectedIDs).toEqual(['node-intake']);
        expect(preview?.Cursor).toEqual({ X: 145.68, Y: 220.12 });

        const immediate = CoalesceDiagramPresencePreview({ PageID: 'page-main', Cursor: { X: 10, Y: 20 } }, 0, 1_000);
        expect(immediate.Allowed).toBe(true);
        expect(immediate.SendImmediately).toBe(true);
        expect(immediate.ByteLength).toBeLessThanOrEqual(DIAGRAM_PRESENCE_MAX_BYTES);

        const throttled = CoalesceDiagramPresencePreview({ PageID: 'page-main', Cursor: { X: 12, Y: 22 } }, 1_000, 1_020);
        expect(throttled.Allowed).toBe(true);
        expect(throttled.SendImmediately).toBe(false);
        expect(throttled.DelayMs).toBe(DIAGRAM_PRESENCE_MIN_INTERVAL_MS - 20);

        const collaborators: CollaboratorPresence[] = [
            {
                ClientID: 10,
                UserID: 'user-owner',
                Name: 'ICF Coordinator',
                Color: 'var(--mj-brand-primary)',
                CanEdit: true,
                DiagramPreview: { PageID: 'page-main', Cursor: { X: 100, Y: 50 }, TimestampMs: 98_000 },
            },
            {
                ClientID: SERVER_AGENT_PRESENCE_MIN_CLIENT_ID + 1,
                UserID: 'agent-1',
                Name: 'Diagram Builder',
                AgentName: 'Diagram Builder',
                ActingForUserName: 'ICF Coordinator',
                Color: '#264FAF',
                CanEdit: true,
                IsAgent: true,
                AgentPhase: 'working',
                ActionSummary: 'Aligning flight nodes',
                AgentLocation: { Domain: 'diagram', PageID: 'page-main', ElementID: 'node-intake' },
                TimestampMs: 98_000,
            },
            {
                ClientID: 99,
                UserID: 'user-stale',
                Name: 'Stale Peer',
                Color: '#333',
                CanEdit: false,
                DiagramPreview: { PageID: 'page-main', Cursor: { X: 0, Y: 0 }, TimestampMs: 1 },
            },
        ];

        expect(IsServerOwnedPresenceClientId(SERVER_AGENT_PRESENCE_MIN_CLIENT_ID + 1)).toBe(true);
        expect(IsServerOwnedPresenceClientId(10)).toBe(false);
        expect(IsDiagramPresenceStale(collaborators[2], 100_000)).toBe(true);

        const targets = ExtractDiagramPresenceTargets(collaborators, {
            ActivePageID: 'page-main',
            ExcludeClientID: 10,
            NowMs: 100_000,
        });
        expect(targets).toHaveLength(1);
        expect(targets[0].IsAgent).toBe(true);
        expect(FormatDiagramPresenceLabel(targets[0])).toBe('Diagram Builder (for ICF Coordinator): Aligning flight nodes');

        const projected = ProjectDiagramPresenceToViewport(
            targets[0],
            { X: 20, Y: 10, Scale: 2 },
            { Width: 1000, Height: 800 },
            (id) => (id === 'node-intake' ? { X: 80, Y: 80 } : null),
        );
        expect(projected.InViewport).toBe(true);
        expect(projected.ViewportPoint).toEqual({ X: 180, Y: 170 });
    });
});
