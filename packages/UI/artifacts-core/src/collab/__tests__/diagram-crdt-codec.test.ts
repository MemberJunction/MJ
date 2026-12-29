import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import {
    CloneDiagramValue,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
    ApplyDiagramOperationsToCrdt,
    AreDiagramDocumentsCanonicallyEqual,
    AttachDiagramUndoRowGuard,
    ComputeDiagramContentChanges,
    DIAGRAM_ANNOTATIONS_MAP,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_META_MUTABLE_KEYS,
    DIAGRAM_NODES_MAP,
    DiagramHasActiveLocks,
    ExtractDiagramMetaRecord,
    HasDiagramCrdtContent,
    IsDiagramJsonPayload,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReadRawDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
    ValidateDiagramCrdtOperationShape,
    ValidateDiagramMutationAgainstLocks,
} from '../diagram-crdt-codec.js';
import {
    ExtractCollaboratorsFromAwareness,
    HasYDocStructuredContent,
    HydrateYDocFromRoomResetPayload,
    ReadEffectiveContentFromYDoc,
} from '../yjs-crdt-codec.js';
import {
    ParseBrowserDocumentSegmentId,
    ResolveRenderedMarkdownQuoteToRawSlice,
} from '../collab-helpers.js';

function createIcfSampleDiagram(title = 'ICF Cup Judging Architecture'): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-l0-codec-diagram',
        Title: title,
        Description: 'Fictional ICF judging workflow authored by Claire Dubois.',
        Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Judging Floor', Order: 0 }],
        Layers: [
            { ID: 'layer-open', PageID: 'page-1', Name: 'Open Layer', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-locked', PageID: 'page-1', Name: 'Sealed Standards', Order: 1, Visible: true, Locked: true },
        ],
        Nodes: [
            {
                ID: 'n-intake',
                Kind: 'start-end',
                Label: 'Flight Intake',
                Position: { X: 80, Y: 40 },
                Size: { Width: 200, Height: 60 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-open',
            },
            {
                ID: 'n-panel',
                Kind: 'process',
                Label: 'Panel Tasting',
                Position: { X: 80, Y: 180 },
                Size: { Width: 200, Height: 60 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-locked',
                Locked: true,
            },
        ],
        Edges: [
            {
                ID: 'e-1',
                SourceNodeID: 'n-intake',
                TargetNodeID: 'n-panel',
                Label: 'Submit Flight',
                PageID: 'page-1',
                LayerID: 'layer-open',
            },
        ],
        Groups: [
            {
                ID: 'grp-cup',
                Kind: 'group',
                Label: 'Cup Committee',
                Position: { X: 40, Y: 20 },
                Size: { Width: 280, Height: 260 },
                PageID: 'page-1',
                LayerID: 'layer-open',
            },
        ],
        Annotations: [
            {
                ID: 'ann-claire',
                Kind: 'sticky',
                Text: 'Claire Dubois signs off on medal flight sheets.',
                Position: { X: 360, Y: 60 },
                Size: { Width: 180, Height: 80 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                Anchor: { Kind: 'node', PageID: 'page-1', ElementID: 'n-intake' },
            },
        ],
    };
}

describe('diagram-crdt-codec (shared L0 single source of truth in @memberjunction/artifacts-core)', () => {
    it('populates seven keyed Y.Map roots without touching Y.Text("content"), preserves concurrent edits & orphan edges on baseline diffs, and detects canonical equality', () => {
        const doc = new Y.Doc();
        const base = createIcfSampleDiagram();
        expect(HasDiagramCrdtContent(doc)).toBe(false);
        expect(IsDiagramJsonPayload(ExportDiagramToJson(base, false))).toBe(true);
        expect(IsDiagramJsonPayload('{"Slides":[]}')).toBe(false);

        expect(PopulateDiagramCrdt(doc, base, { Origin: 'seed' })).toBe(true);
        expect(HasDiagramCrdtContent(doc)).toBe(true);
        expect(HasYDocStructuredContent(doc)).toBe(true);
        expect(doc.share.has('content')).toBe(false);
        expect(DIAGRAM_CONTENT_ROOT_NAMES).toEqual([
            'diagramMeta', 'pages', 'layers', 'nodes', 'edges', 'groups', 'annotations',
        ]);

        const reconstructed = ReconstructDiagramJsonFromCrdt(doc);
        expect(reconstructed).not.toBeNull();
        expect(AreDiagramDocumentsCanonicallyEqual(base, reconstructed)).toBe(true);
        expect(ReadEffectiveContentFromYDoc(doc, true)).toBe(reconstructed);

        // Concurrent peer adds n-peer and deletes n-panel (leaving raw orphan edge e-1)
        doc.transact(() => {
            const peerNode = new Y.Map<unknown>();
            peerNode.set('ID', 'n-peer');
            peerNode.set('Kind', 'process');
            peerNode.set('Label', 'Peer Added Step');
            peerNode.set('Position', { X: 320, Y: 180 });
            peerNode.set('Size', { Width: 180, Height: 60 });
            peerNode.set('Ports', []);
            peerNode.set('PageID', 'page-1');
            peerNode.set('LayerID', 'layer-open');
            doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-peer', peerNode);
            doc.getMap(DIAGRAM_NODES_MAP).delete('n-panel');
        }, 'remote');

        // Baseline-diffed local edit to n-intake preserves n-peer AND retained raw edge e-1
        const nextDoc = CloneDiagramValue(base);
        nextDoc.Nodes[0].Label = 'Flight Intake — Updated';
        expect(
            PopulateDiagramCrdt(doc, nextDoc, {
                Origin: 'local',
                BaselineDocument: base,
                PreserveConcurrentAdditions: true,
            }),
        ).toBe(true);

        const afterMat = ReadDiagramFromCrdt(doc)!;
        expect(afterMat.Document.Nodes.find((n) => n.ID === 'n-intake')?.Label).toBe('Flight Intake — Updated');
        expect(afterMat.Document.Nodes.find((n) => n.ID === 'n-peer')?.Label).toBe('Peer Added Step');
        expect(afterMat.Document.Edges).toHaveLength(0);
        expect(doc.getMap(DIAGRAM_EDGES_MAP).has('e-1')).toBe(true);
        doc.destroy();
    });

    it('performs pure idempotent read-time MaterializeDiagram repair (orphan edges, anchors, group cycles, incomplete rows) without mutating Y.Doc', () => {
        const doc = new Y.Doc();
        const base = createIcfSampleDiagram();
        base.Groups.push(
            {
                ID: 'grp-alpha',
                Kind: 'group',
                Label: 'Alpha',
                Position: { X: 0, Y: 0 },
                Size: { Width: 100, Height: 100 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                ParentGroupID: 'grp-zeta',
            },
            {
                ID: 'grp-zeta',
                Kind: 'group',
                Label: 'Zeta',
                Position: { X: 10, Y: 10 },
                Size: { Width: 100, Height: 100 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                ParentGroupID: null,
            },
        );
        PopulateDiagramCrdt(doc, base, { Origin: 'seed' });

        doc.transact(() => {
            doc.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-zeta')!.set('ParentGroupID', 'grp-alpha');
            doc.getMap(DIAGRAM_NODES_MAP).delete('n-intake');
            // Simulate an incomplete row missing Position
            doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-panel')!.delete('Position');
        }, 'remote');

        const svBefore = Y.encodeStateVector(doc);
        const raw = ReadRawDiagramFromCrdt(doc);
        expect(raw.Found).toBe(true);
        expect(raw.Errors).toEqual([]);

        const first = MaterializeDiagram(raw.Raw!);
        expect(first.NeedsCompactionCleanup).toBe(true);
        expect(first.Document.Edges).toHaveLength(0);
        expect(first.Diagnostics.some((d) => d.Code === 'orphan-edge-suppressed' && d.ElementID === 'e-1')).toBe(true);
        expect(first.Diagnostics.some((d) => d.Code === 'anchor-detached' && d.ElementID === 'ann-claire')).toBe(true);
        expect(first.Diagnostics.some((d) => d.Code === 'group-cycle-broken' && d.ElementID === 'grp-zeta')).toBe(true);
        expect(first.Diagnostics.some((d) => d.Code === 'incomplete-row-repaired' && d.ElementID === 'n-panel')).toBe(true);
        expect(first.Document.Nodes.find((n) => n.ID === 'n-panel')?.Position).toEqual({ X: 0, Y: 0 });
        expect(Y.encodeStateVector(doc)).toEqual(svBefore);

        // Idempotence: populating materialized output produces zero diagnostics
        const cleanDoc = new Y.Doc();
        PopulateDiagramCrdt(cleanDoc, first.Document, { Origin: 'seed' });
        const second = ReadDiagramFromCrdt(cleanDoc)!;
        expect(second.Diagnostics).toEqual([]);
        expect(second.NeedsCompactionCleanup).toBe(false);
        expect(ExportDiagramToJson(second.Document, false)).toBe(ExportDiagramToJson(first.Document, false));
        expect(ValidateDiagramCrdt(cleanDoc).Valid).toBe(true);

        cleanDoc.destroy();
        doc.destroy();
    });

    it('validates CRDT constraints, operation shapes, atomic batch ops, content changes, and element/layer locks', () => {
        const doc = new Y.Doc();
        const base = createIcfSampleDiagram();
        PopulateDiagramCrdt(doc, base, { Origin: 'seed' });
        expect(ValidateDiagramCrdt(doc).Valid).toBe(true);

        // Bare/malformed operations are rejected cleanly without throwing
        expect(ValidateDiagramCrdtOperationShape({ Kind: 'upsert-node' }).Valid).toBe(false);
        expect(ValidateDiagramCrdtOperationShape({ Kind: 'set-meta', Changes: { BogusKey: 1 } }).Valid).toBe(false);

        // Failed op batch leaves Y.Doc completely untouched (never starts transaction)
        const svBeforeBad = Y.encodeStateVector(doc);
        const badRes = ApplyDiagramOperationsToCrdt(doc, [
            { Kind: 'set-meta', Changes: { Title: 'Should Not Commit' } },
            { Kind: 'delete-page', PageID: 'page-1' },
        ]);
        expect(badRes.Applied).toBe(false);
        expect(Y.encodeStateVector(doc)).toEqual(svBeforeBad);

        // Valid op batch applies atomically and computes exact change summary
        const goodRes = ApplyDiagramOperationsToCrdt(doc, [
            { Kind: 'set-meta', Changes: { Title: 'ICF Final Judging Map' } },
            { Kind: 'delete-edge', EdgeID: 'e-1' },
        ]);
        expect(goodRes.Applied).toBe(true);
        expect(goodRes.RemovedIDs).toEqual(['e-1']);
        const afterDoc = ReadDiagramFromCrdt(doc)!.Document;
        const diff = ComputeDiagramContentChanges(base, afterDoc);
        expect(diff.HasChanges).toBe(true);
        expect(diff.RemovedIDs).toEqual(['e-1']);

        // Reject nested Y.Text inside an atomic Diagram label
        const badLabelDoc = new Y.Doc();
        PopulateDiagramCrdt(badLabelDoc, base, { Origin: 'seed' });
        badLabelDoc.transact(() => {
            const yt = new Y.Text();
            yt.insert(0, 'Non-atomic');
            badLabelDoc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!.set('Label', yt);
        }, 'local');
        expect(ValidateDiagramCrdt(badLabelDoc).Valid).toBe(false);

        // Lock enforcement: non-owner cannot mutate locked node/layer; owner can
        expect(DiagramHasActiveLocks(base)).toBe(true);
        const movedLocked = CloneDiagramValue(base);
        movedLocked.Nodes[1].Position = { X: 500, Y: 500 };
        expect(ValidateDiagramMutationAgainstLocks(base, movedLocked, 'editor-1', false).Allowed).toBe(false);
        expect(ValidateDiagramMutationAgainstLocks(base, movedLocked, 'owner-1', true).Allowed).toBe(true);

        badLabelDoc.destroy();
        doc.destroy();
    });

    it('guards selective undo against concurrent field loss and integrates Diagram resets & Awareness into yjs-crdt-codec', () => {
        const docA = new Y.Doc();
        const base = createIcfSampleDiagram();
        PopulateDiagramCrdt(docA, base, { Origin: 'seed' });
        const docB = new Y.Doc();
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

        const undoA = new Y.UndoManager(
            DIAGRAM_CONTENT_ROOT_NAMES.map((r) => docA.getMap<unknown>(r)),
            { trackedOrigins: new Set(['local']), captureTimeout: 0 },
        );
        const disposeGuard = AttachDiagramUndoRowGuard(docA, undoA);

        // Peer B concurrently moves n-intake; A deletes n-intake before seeing B's edit; A syncs & undoes
        docB.transact(() => {
            docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!.set('Position', { X: 640, Y: 320 });
        }, 'local');
        const bDelta = Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA));
        docA.transact(() => { docA.getMap(DIAGRAM_NODES_MAP).delete('n-intake'); }, 'local');
        Y.applyUpdate(docA, bDelta, 'remote');
        undoA.undo();

        const restored = docA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!;
        expect(restored.has('Position')).toBe(true);
        expect(ValidateDiagramCrdt(docA).Valid).toBe(true);

        // HydrateYDocFromRoomResetPayload handles binary & JSON Diagram resets and keeps text rooms free of structured roots
        const resetBinaryDoc = new Y.Doc();
        const b64State = Buffer.from(Y.encodeStateAsUpdate(docA)).toString('base64');
        expect(HydrateYDocFromRoomResetPayload(resetBinaryDoc, b64State, 'diagram')).toBe(true);
        expect(resetBinaryDoc.getText('content').length).toBe(0);
        expect(ImportDiagramFromJson(ReadEffectiveContentFromYDoc(resetBinaryDoc, true)).ID).toBe('icf-l0-codec-diagram');

        const resetJsonDoc = new Y.Doc();
        expect(HydrateYDocFromRoomResetPayload(resetJsonDoc, ExportDiagramToJson(base, false), 'diagram')).toBe(true);
        expect(resetJsonDoc.getText('content').length).toBe(0);

        const textRoomDoc = new Y.Doc();
        expect(HydrateYDocFromRoomResetPayload(textRoomDoc, JSON.stringify({ Theme: {}, Slides: [{ SlideID: 's1' }] }), 'text')).toBe(true);
        expect(textRoomDoc.share.has('deckMeta')).toBe(false);
        expect(textRoomDoc.share.has('slidesById')).toBe(false);

        // ExtractCollaboratorsFromAwareness handles diagram agent locations and DiagramPreview payloads
        const awareness = new awarenessProtocol.Awareness(docA);
        awareness.setLocalStateField('user', {
            userId: 'u-claire',
            name: 'Claire Dubois',
            color: '#2563eb',
            canEdit: true,
        });
        awareness.setLocalStateField('diagramPreview', {
            PageID: 'page-1',
            SelectedIDs: ['n-intake'],
            Cursor: { X: 140, Y: 75 },
            ActiveTool: 'select',
            TimestampMs: 1700000000000,
        });
        const collaborators = ExtractCollaboratorsFromAwareness(awareness);
        expect(collaborators).toHaveLength(1);
        expect(collaborators[0].ActiveBlockID).toBe('n-intake');
        expect(collaborators[0].DiagramPreview?.PageID).toBe('page-1');
        expect(collaborators[0].DiagramPreview?.Cursor).toEqual({ X: 140, Y: 75 });

        disposeGuard();
        undoA.destroy();
        awareness.destroy();
        docA.destroy();
        docB.destroy();
        resetBinaryDoc.destroy();
        resetJsonDoc.destroy();
        textRoomDoc.destroy();
    });

    it('preserves retained orphan edges during ApplyDiagramOperationsToCrdt so a peer undo still restores the edge (Repair F-2)', () => {
        const docA = new Y.Doc();
        const base = createIcfSampleDiagram();
        PopulateDiagramCrdt(docA, base, { Origin: 'seed' });
        const docB = new Y.Doc();
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

        const undoA = new Y.UndoManager(
            DIAGRAM_CONTENT_ROOT_NAMES.map((r) => docA.getMap<unknown>(r)),
            { trackedOrigins: new Set(['local']), captureTimeout: 0 },
        );
        const disposeGuard = AttachDiagramUndoRowGuard(docA, undoA);

        // Peer B adds edge e-2 incident to n-intake while A deletes n-intake concurrently
        docB.transact(() => {
            const e2 = new Y.Map<unknown>();
            e2.set('ID', 'e-2');
            e2.set('SourceNodeID', 'n-panel');
            e2.set('TargetNodeID', 'n-intake');
            e2.set('Label', 'Re-Evaluate');
            e2.set('PageID', 'page-1');
            e2.set('LayerID', 'layer-open');
            docB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-2', e2);
        }, 'local');
        docA.transact(() => {
            docA.getMap(DIAGRAM_NODES_MAP).delete('n-intake');
        }, 'local');
        Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)), 'remote');
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB)), 'remote');

        // Raw e-2 is retained in edges map though suppressed in materialized view
        expect(docA.getMap(DIAGRAM_EDGES_MAP).has('e-2')).toBe(true);
        expect(ReadDiagramFromCrdt(docA)!.Document.Edges).toHaveLength(0);

        // Apply an unrelated node label update via ApplyDiagramOperationsToCrdt
        const updatedPanel = {
            ...ReadDiagramFromCrdt(docA)!.Document.Nodes.find((n) => n.ID === 'n-panel')!,
            Label: 'ICF Jury Panel — Updated',
        };
        const opRes = ApplyDiagramOperationsToCrdt(docA, [{ Kind: 'upsert-node', Node: updatedPanel }], 'server-review');
        expect(opRes.Applied).toBe(true);
        expect(docA.getMap(DIAGRAM_EDGES_MAP).has('e-2')).toBe(true);

        // Peer A undoes deleting n-intake -> both n-intake AND e-2 are restored alongside updated n-panel!
        undoA.undo();
        const afterUndo = ReadDiagramFromCrdt(docA)!.Document;
        expect(afterUndo.Nodes.find((n) => n.ID === 'n-intake')).toBeDefined();
        expect(afterUndo.Nodes.find((n) => n.ID === 'n-panel')?.Label).toBe('ICF Jury Panel — Updated');
        expect(afterUndo.Edges.find((e) => e.ID === 'e-2')?.Label).toBe('Re-Evaluate');

        disposeGuard();
        undoA.destroy();
        docA.destroy();
        docB.destroy();
    });

    it('detaches annotation anchors cleanly across delete-node, delete-edge, delete-group, and delete-annotation ops (Cycle 3 Repair F-5)', () => {
        const base = createIcfSampleDiagram();
        base.Groups.push({
            ID: 'grp-tasting',
            Kind: 'group',
            Label: 'Tasting Phase',
            Position: { X: 40, Y: 20 },
            Size: { Width: 300, Height: 260 },
            PageID: 'page-1',
            LayerID: 'layer-open',
        });
        base.Nodes[0].GroupID = 'grp-tasting';
        base.Nodes.push({
            ID: 'n-extra',
            Kind: 'process',
            Label: 'Extra Check',
            Position: { X: 340, Y: 40 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-open',
        });
        base.Edges.push({
            ID: 'e-extra',
            SourceNodeID: 'n-intake',
            TargetNodeID: 'n-extra',
            Label: 'Branch',
            PageID: 'page-1',
            LayerID: 'layer-open',
        });
        base.Annotations = [
            {
                ID: 'ann-on-node',
                Kind: 'callout',
                Text: 'Claire Dubois intake note',
                Position: { X: 300, Y: 40 },
                Size: { Width: 180, Height: 70 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                Anchor: { Kind: 'node', PageID: 'page-1', ElementID: 'n-intake' },
            },
            {
                ID: 'ann-on-edge',
                Kind: 'sticky',
                Text: 'Branch rationale',
                Position: { X: 300, Y: 120 },
                Size: { Width: 180, Height: 70 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                Anchor: { Kind: 'edge', PageID: 'page-1', ElementID: 'e-extra' },
            },
            {
                ID: 'ann-on-group',
                Kind: 'sticky',
                Text: 'Phase review',
                Position: { X: 40, Y: 290 },
                Size: { Width: 180, Height: 70 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                Anchor: { Kind: 'group', PageID: 'page-1', ElementID: 'grp-tasting' },
            },
            {
                ID: 'ann-on-ann',
                Kind: 'label',
                Text: 'Follow-up on intake note',
                Position: { X: 500, Y: 40 },
                Size: { Width: 180, Height: 50 },
                PageID: 'page-1',
                LayerID: 'layer-open',
                Anchor: { Kind: 'annotation', PageID: 'page-1', ElementID: 'ann-on-node' },
            },
        ];

        // 1. delete-node detaches annotations anchored to the removed node AND its cascaded incident edges
        const docNode = new Y.Doc();
        PopulateDiagramCrdt(docNode, base, { Origin: 'seed' });
        const delNodeRes = ApplyDiagramOperationsToCrdt(docNode, [{ Kind: 'delete-node', NodeID: 'n-intake', CascadeEdges: true }]);
        expect(delNodeRes.Applied).toBe(true);
        const afterNode = ReadDiagramFromCrdt(docNode)!.Document;
        expect(afterNode.Nodes.find((n) => n.ID === 'n-intake')).toBeUndefined();
        expect(afterNode.Annotations?.find((a) => a.ID === 'ann-on-node')?.Anchor).toBeUndefined();
        expect(afterNode.Annotations?.find((a) => a.ID === 'ann-on-edge')?.Anchor).toBeUndefined();
        expect(afterNode.Annotations?.find((a) => a.ID === 'ann-on-group')?.Anchor?.ElementID).toBe('grp-tasting');
        expect(ValidateDiagramCrdt(docNode).Valid).toBe(true);
        docNode.destroy();

        // 2. delete-edge detaches annotation anchored to the removed edge
        const docEdge = new Y.Doc();
        PopulateDiagramCrdt(docEdge, base, { Origin: 'seed' });
        const delEdgeRes = ApplyDiagramOperationsToCrdt(docEdge, [{ Kind: 'delete-edge', EdgeID: 'e-extra' }]);
        expect(delEdgeRes.Applied).toBe(true);
        expect(ReadDiagramFromCrdt(docEdge)!.Document.Annotations?.find((a) => a.ID === 'ann-on-edge')?.Anchor).toBeUndefined();
        expect(ValidateDiagramCrdt(docEdge).Valid).toBe(true);
        docEdge.destroy();

        // 3. delete-group with DeleteMembers: true detaches group-, member-node-, and cascaded-edge-anchored annotations
        const docGrp = new Y.Doc();
        PopulateDiagramCrdt(docGrp, base, { Origin: 'seed' });
        const delGrpRes = ApplyDiagramOperationsToCrdt(docGrp, [{ Kind: 'delete-group', GroupID: 'grp-tasting', DeleteMembers: true }]);
        expect(delGrpRes.Applied).toBe(true);
        const afterGrp = ReadDiagramFromCrdt(docGrp)!.Document;
        expect(afterGrp.Annotations?.find((a) => a.ID === 'ann-on-group')?.Anchor).toBeUndefined();
        expect(afterGrp.Annotations?.find((a) => a.ID === 'ann-on-node')?.Anchor).toBeUndefined();
        expect(afterGrp.Annotations?.find((a) => a.ID === 'ann-on-edge')?.Anchor).toBeUndefined();
        expect(ValidateDiagramCrdt(docGrp).Valid).toBe(true);
        docGrp.destroy();

        // 4. delete-annotation detaches annotations anchored to the removed annotation
        const docAnn = new Y.Doc();
        PopulateDiagramCrdt(docAnn, base, { Origin: 'seed' });
        const delAnnRes = ApplyDiagramOperationsToCrdt(docAnn, [{ Kind: 'delete-annotation', AnnotationID: 'ann-on-node' }]);
        expect(delAnnRes.Applied).toBe(true);
        expect(ReadDiagramFromCrdt(docAnn)!.Document.Annotations?.find((a) => a.ID === 'ann-on-ann')?.Anchor).toBeUndefined();
        expect(ValidateDiagramCrdt(docAnn).Valid).toBe(true);
        docAnn.destroy();

        // 5. ExtractDiagramMetaRecord exposes every DIAGRAM_META_MUTABLE_KEYS field including Metadata and SemanticModel (F-2)
        const withMeta = createIcfSampleDiagram();
        withMeta.Metadata = { Reviewed: true, Budget: 12000 };
        withMeta.SemanticModel = { Kind: 'flowchart', Directions: {} };
        const extracted = ExtractDiagramMetaRecord(withMeta);
        expect(DIAGRAM_META_MUTABLE_KEYS).toContain('Metadata');
        expect(DIAGRAM_META_MUTABLE_KEYS).toContain('SemanticModel');
        expect(extracted['Metadata']).toEqual({ Reviewed: true, Budget: 12000 });
        expect(extracted['SemanticModel']).toEqual({ Kind: 'flowchart', Directions: {} });
    });

    it('parses browser document segment IDs and maps rendered Markdown selections across bold/links/code back to balanced raw slices (Cycle 3 Repair F-3)', () => {
        expect(ParseBrowserDocumentSegmentId('paragraph-3')).toEqual({ Kind: 'paragraph', StartLine: 3 });
        expect(ParseBrowserDocumentSegmentId('heading-1-q3-overview')).toEqual({
            Kind: 'heading',
            StartLine: 1,
            Slug: 'q3-overview',
        });
        expect(ParseBrowserDocumentSegmentId('list-9')).toEqual({ Kind: 'list', StartLine: 9 });
        expect(ParseBrowserDocumentSegmentId('blk-3')).toBeNull();

        expect(
            ResolveRenderedMarkdownQuoteToRawSlice('**Q3 revenue** grew by 14% across ICF regions.', 'Q3 revenue grew')
        ).toBe('**Q3 revenue** grew');

        expect(
            ResolveRenderedMarkdownQuoteToRawSlice(
                'Review the [ICF Q3 report](https://icf.example/q3_final) for details.',
                'the ICF Q3 report for'
            )
        ).toBe('the [ICF Q3 report](https://icf.example/q3_final) for');

        expect(
            ResolveRenderedMarkdownQuoteToRawSlice(
                'See [**Q3 revenue** summary](https://icf.example/q3) now.',
                'Q3 revenue summary now'
            )
        ).toBe('[**Q3 revenue** summary](https://icf.example/q3) now');

        expect(
            ResolveRenderedMarkdownQuoteToRawSlice(
                'Use `score_flight_v1` and **bold *italic*** notes.',
                'score_flight_v1 and bold italic notes'
            )
        ).toBe('`score_flight_v1` and **bold *italic*** notes');

        expect(
            ResolveRenderedMarkdownQuoteToRawSlice('**Q3 revenue** grew.', 'nonexistent phrase')
        ).toBeNull();
    });

    it('deterministically repairs concurrent port removal, default-to-explicit port switch, group/node layer mismatch, nested groups, and cross-page annotation anchors in both sync orders without mutating raw Y.Doc rows (Cycle 5 Repair F-1)', () => {
        const makeMultiPageMultiLayerBase = (): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-concurrent-repair',
            Title: 'ICF Regional Finals Matrix',
            Direction: 'horizontal',
            Pages: [
                { ID: 'page-1', Name: 'Preliminaries', Order: 0 },
                { ID: 'page-2', Name: 'Medal Table', Order: 1 },
            ],
            Layers: [
                { ID: 'layer-a', PageID: 'page-1', Name: 'Layer A', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-b', PageID: 'page-1', Name: 'Layer B', Order: 1, Visible: true, Locked: false },
                { ID: 'layer-p2', PageID: 'page-2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                {
                    ID: 'n-explicit',
                    Kind: 'process',
                    Label: 'Explicit Ports Node',
                    Position: { X: 80, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [
                        { ID: 'p-out', Direction: 'output', Side: 'right' },
                        { ID: 'p-keep', Direction: 'input', Side: 'left' },
                    ],
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
                {
                    ID: 'n-default',
                    Kind: 'process',
                    Label: 'Default Ports Node',
                    Position: { X: 360, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
                {
                    ID: 'n-member',
                    Kind: 'process',
                    Label: 'Standalone Step',
                    Position: { X: 80, Y: 180 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
                {
                    ID: 'n-target',
                    Kind: 'process',
                    Label: 'Movable Page Node',
                    Position: { X: 360, Y: 180 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
            ],
            Edges: [],
            Groups: [
                {
                    ID: 'grp-outer',
                    Kind: 'group',
                    Label: 'Outer Committee',
                    Position: { X: 40, Y: 140 },
                    Size: { Width: 300, Height: 220 },
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
                {
                    ID: 'grp-mid',
                    Kind: 'group',
                    Label: 'Mid Committee',
                    Position: { X: 60, Y: 160 },
                    Size: { Width: 240, Height: 180 },
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
                {
                    ID: 'grp-leaf',
                    Kind: 'group',
                    Label: 'Leaf Committee',
                    Position: { X: 80, Y: 180 },
                    Size: { Width: 180, Height: 120 },
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                    ParentGroupID: 'grp-mid',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-note',
                    Kind: 'sticky',
                    Text: 'Claire Dubois review note',
                    Position: { X: 580, Y: 180 },
                    Size: { Width: 180, Height: 80 },
                    PageID: 'page-1',
                    LayerID: 'layer-a',
                },
            ],
        });

        const addEdgeInDoc = (d: Y.Doc, id: string, src: string, tgt: string, srcPort?: string, tgtPort?: string): void => {
            const m = new Y.Map<unknown>();
            m.set('ID', id);
            m.set('SourceNodeID', src);
            m.set('TargetNodeID', tgt);
            if (srcPort) m.set('SourcePortID', srcPort);
            if (tgtPort) m.set('TargetPortID', tgtPort);
            m.set('PageID', 'page-1');
            m.set('LayerID', 'layer-a');
            d.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set(id, m);
        };

        const runTwoClientCase = (
            mutateA: (d: Y.Doc) => void,
            mutateB: (d: Y.Doc) => void,
            verify: (doc: Y.Doc, mat: NonNullable<ReturnType<typeof ReadDiagramFromCrdt>>, order: 'A->B' | 'B->A') => void
        ): void => {
            const results: Record<'A->B' | 'B->A', string> = { 'A->B': '', 'B->A': '' };
            for (const order of ['A->B', 'B->A'] as const) {
                const seed = new Y.Doc();
                PopulateDiagramCrdt(seed, makeMultiPageMultiLayerBase(), { Origin: 'seed' });
                const clientA = new Y.Doc();
                const clientB = new Y.Doc();
                const merged = new Y.Doc();
                const initBytes = Y.encodeStateAsUpdate(seed);
                Y.applyUpdate(clientA, initBytes);
                Y.applyUpdate(clientB, initBytes);
                Y.applyUpdate(merged, initBytes);

                clientA.transact(() => mutateA(clientA), 'local');
                clientB.transact(() => mutateB(clientB), 'local');
                const deltaA = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(seed));
                const deltaB = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(seed));

                if (order === 'A->B') {
                    Y.applyUpdate(merged, deltaA, 'remote');
                    Y.applyUpdate(merged, deltaB, 'remote');
                } else {
                    Y.applyUpdate(merged, deltaB, 'remote');
                    Y.applyUpdate(merged, deltaA, 'remote');
                }

                const svBefore = Y.encodeStateVector(merged);
                const validation = ValidateDiagramCrdt(merged);
                expect(validation.Valid, `Order ${order} failed validation: ${validation.Errors.join('; ')}`).toBe(true);
                expect(Y.encodeStateVector(merged)).toEqual(svBefore);

                const mat = ReadDiagramFromCrdt(merged)!;
                expect(mat.NeedsCompactionCleanup).toBe(true);
                verify(merged, mat, order);

                const json = ReconstructDiagramJsonFromCrdt(merged)!;
                results[order] = json;

                // Idempotence check: repopulating the materialized document yields 0 diagnostics
                const cleanDoc = new Y.Doc();
                PopulateDiagramCrdt(cleanDoc, mat.Document, { Origin: 'seed' });
                const second = ReadDiagramFromCrdt(cleanDoc)!;
                expect(second.Diagnostics).toEqual([]);
                expect(second.NeedsCompactionCleanup).toBe(false);
                expect(ExportDiagramToJson(second.Document, false)).toBe(json);

                cleanDoc.destroy();
                seed.destroy();
                clientA.destroy();
                clientB.destroy();
                merged.destroy();
            }
            expect(results['A->B']).toBe(results['B->A']);
        };

        // 1. A removes explicit port 'p-out' while B attaches an edge to SourcePortID 'p-out'
        runTwoClientCase(
            (a) => {
                a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-explicit')!.set('Ports', [
                    { ID: 'p-keep', Direction: 'input', Side: 'left' },
                ]);
            },
            (b) => addEdgeInDoc(b, 'e-explicit-port', 'n-explicit', 'n-default', 'p-out'),
            (doc, mat) => {
                const edge = mat.Document.Edges.find((e) => e.ID === 'e-explicit-port')!;
                expect(edge).toBeDefined();
                expect(edge.SourcePortID).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'port-reference-cleared' && d.ElementID === 'e-explicit-port')).toBe(true);
                // Raw Y.Doc row preserves the original SourcePortID
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-explicit-port')!.get('SourcePortID')).toBe('p-out');
            }
        );

        // 2. A adds first explicit port on n-default while B attaches edge to default port 'n-default-left' (TargetPortID)
        runTwoClientCase(
            (a) => {
                a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-default')!.set('Ports', [
                    { ID: 'p-first-explicit', Direction: 'both', Side: 'left' },
                ]);
            },
            (b) => addEdgeInDoc(b, 'e-default-port', 'n-explicit', 'n-default', 'p-out', 'n-default-left'),
            (doc, mat) => {
                const edge = mat.Document.Edges.find((e) => e.ID === 'e-default-port')!;
                expect(edge.SourcePortID).toBe('p-out');
                expect(edge.TargetPortID).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'port-reference-cleared' && d.ElementID === 'e-default-port')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-default-port')!.get('TargetPortID')).toBe('n-default-left');
            }
        );

        // 3. A moves group grp-outer to layer-b while B adds node n-new (on layer-a) into grp-outer
        runTwoClientCase(
            (a) => {
                a.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-outer')!.set('LayerID', 'layer-b');
            },
            (b) => {
                const node = new Y.Map<unknown>();
                node.set('ID', 'n-added');
                node.set('Kind', 'process');
                node.set('Label', 'Added In Group');
                node.set('Position', { X: 100, Y: 200 });
                node.set('Size', { Width: 180, Height: 60 });
                node.set('Ports', []);
                node.set('PageID', 'page-1');
                node.set('LayerID', 'layer-a');
                node.set('GroupID', 'grp-outer');
                b.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-added', node);
            },
            (doc, mat) => {
                const added = mat.Document.Nodes.find((n) => n.ID === 'n-added')!;
                expect(added.GroupID).toBeNull();
                expect(mat.Diagnostics.some((d) => d.Code === 'group-member-lifted' && d.ElementID === 'n-added')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-added')!.get('GroupID')).toBe('grp-outer');
            }
        );

        // 4. A moves n-member to layer-b while B adds n-member to grp-outer (on layer-a)
        runTwoClientCase(
            (a) => {
                a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-member')!.set('LayerID', 'layer-b');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-member')!.set('GroupID', 'grp-outer');
            },
            (doc, mat) => {
                const member = mat.Document.Nodes.find((n) => n.ID === 'n-member')!;
                expect(member.LayerID).toBe('layer-b');
                expect(member.GroupID).toBeNull();
                expect(mat.Diagnostics.some((d) => d.Code === 'group-member-lifted' && d.ElementID === 'n-member')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-member')!.get('GroupID')).toBe('grp-outer');
            }
        );

        // 5. Nested group stability: A moves grp-outer to layer-b while B nests grp-mid (parent of grp-leaf on layer-a) under grp-outer
        runTwoClientCase(
            (a) => {
                a.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-outer')!.set('LayerID', 'layer-b');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-mid')!.set('ParentGroupID', 'grp-outer');
            },
            (doc, mat) => {
                expect(mat.Document.Groups.find((g) => g.ID === 'grp-mid')!.ParentGroupID).toBeNull();
                expect(mat.Document.Groups.find((g) => g.ID === 'grp-leaf')!.ParentGroupID).toBe('grp-mid');
                expect(mat.Diagnostics.some((d) => d.Code === 'group-member-lifted' && d.ElementID === 'grp-mid')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-mid')!.get('ParentGroupID')).toBe('grp-outer');
            }
        );

        // 6. A moves n-target to page-2 while B anchors ann-note (on page-1) to n-target
        runTwoClientCase(
            (a) => {
                const target = a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-target')!;
                target.set('PageID', 'page-2');
                target.set('LayerID', 'layer-p2');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                    .get('ann-note')!
                    .set('Anchor', { Kind: 'node', PageID: 'page-1', ElementID: 'n-target' });
            },
            (doc, mat) => {
                const ann = mat.Document.Annotations!.find((a) => a.ID === 'ann-note')!;
                expect(ann.Anchor).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'anchor-detached' && d.ElementID === 'ann-note')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-note')!.get('Anchor')).toEqual({
                    Kind: 'node',
                    PageID: 'page-1',
                    ElementID: 'n-target',
                });
            }
        );

        // 7. A moves ann-note to page-2 while B attaches a canvas anchor on page-1
        runTwoClientCase(
            (a) => {
                const ann = a.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-note')!;
                ann.set('PageID', 'page-2');
                ann.set('LayerID', 'layer-p2');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                    .get('ann-note')!
                    .set('Anchor', { Kind: 'canvas', PageID: 'page-1', Point: { X: 120, Y: 90 } });
            },
            (doc, mat) => {
                const ann = mat.Document.Annotations!.find((a) => a.ID === 'ann-note')!;
                expect(ann.PageID).toBe('page-2');
                expect(ann.Anchor).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'anchor-detached' && d.ElementID === 'ann-note')).toBe(true);
                expect(doc.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-note')!.get('Anchor')).toEqual({
                    Kind: 'canvas',
                    PageID: 'page-1',
                    Point: { X: 120, Y: 90 },
                });
            }
        );

        // Negative guard: malformed bogus anchor Kind or empty SourcePortID is NOT silently dropped, still rejected!
        const badDoc = new Y.Doc();
        PopulateDiagramCrdt(badDoc, makeMultiPageMultiLayerBase(), { Origin: 'seed' });
        badDoc.transact(() => {
            badDoc.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                .get('ann-note')!
                .set('Anchor', { Kind: 'bogus', PageID: 'page-1', ElementID: 'n-target' });
        }, 'local');
        expect(ValidateDiagramCrdt(badDoc).Valid).toBe(false);
        badDoc.destroy();
    });
});
