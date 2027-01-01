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
    DIAGRAM_LAYERS_MAP,
    DIAGRAM_META_MAP,
    DIAGRAM_META_MUTABLE_KEYS,
    DIAGRAM_NODES_MAP,
    DIAGRAM_PAGES_MAP,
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
        expect(ReconstructDiagramJsonFromCrdt(badDoc)).toBeNull();
        badDoc.destroy();
    });

    it('repairs concurrent page-reference TargetPageID conflicts (missing page, self-target, and stray TargetPageID on other kinds) in both orders while retaining raw rows (Cycle 4 Repair F-1)', () => {
        const makePageRefBase = (): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-page-ref-repair',
            Title: 'ICF Multi-Page Judging Flow',
            Direction: 'horizontal',
            Pages: [
                { ID: 'p1', Name: 'Intake Hall', Order: 0 },
                { ID: 'p2', Name: 'Empty Annex', Order: 1 },
                { ID: 'p3', Name: 'Medal Stage', Order: 2 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
                { ID: 'l3', PageID: 'p3', Name: 'L3', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                {
                    ID: 'n-start',
                    Kind: 'process',
                    Label: 'ICF Registration',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 180, Height: 60 },
                    Ports: [],
                    PageID: 'p1',
                    LayerID: 'l1',
                },
                {
                    ID: 'n-existing-ref',
                    Kind: 'page-reference',
                    Label: 'Jump to Annex',
                    Position: { X: 280, Y: 40 },
                    Size: { Width: 180, Height: 60 },
                    Ports: [],
                    PageID: 'p1',
                    LayerID: 'l1',
                    TargetPageID: 'p3',
                },
            ],
            Edges: [],
            Groups: [],
        });

        const runBothOrders = (
            mutateA: (d: Y.Doc) => void,
            mutateB: (d: Y.Doc) => void,
            verify: (merged: Y.Doc, mat: NonNullable<ReturnType<typeof ReadDiagramFromCrdt>>) => void
        ): void => {
            const outputs: string[] = [];
            for (const order of ['A->B', 'B->A'] as const) {
                const seed = new Y.Doc();
                PopulateDiagramCrdt(seed, makePageRefBase(), { Origin: 'seed' });
                const peerA = new Y.Doc();
                const peerB = new Y.Doc();
                const merged = new Y.Doc();
                const init = Y.encodeStateAsUpdate(seed);
                Y.applyUpdate(peerA, init);
                Y.applyUpdate(peerB, init);
                Y.applyUpdate(merged, init);

                peerA.transact(() => mutateA(peerA), 'local');
                peerB.transact(() => mutateB(peerB), 'local');
                const deltaA = Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(seed));
                const deltaB = Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(seed));

                if (order === 'A->B') {
                    Y.applyUpdate(merged, deltaA, 'remote');
                    Y.applyUpdate(merged, deltaB, 'remote');
                } else {
                    Y.applyUpdate(merged, deltaB, 'remote');
                    Y.applyUpdate(merged, deltaA, 'remote');
                }

                const svBefore = Y.encodeStateVector(merged);
                const valid = ValidateDiagramCrdt(merged);
                expect(valid.Valid, `Order ${order} failed: ${valid.Errors.join('; ')}`).toBe(true);
                expect(Y.encodeStateVector(merged)).toEqual(svBefore);

                const mat = ReadDiagramFromCrdt(merged)!;
                expect(mat.NeedsCompactionCleanup).toBe(true);
                verify(merged, mat);

                const json = ReconstructDiagramJsonFromCrdt(merged)!;
                expect(json).not.toBeNull();
                outputs.push(json);

                // Idempotence check
                const clean = new Y.Doc();
                PopulateDiagramCrdt(clean, mat.Document, { Origin: 'seed' });
                const second = ReadDiagramFromCrdt(clean)!;
                expect(second.Diagnostics).toEqual([]);
                expect(second.NeedsCompactionCleanup).toBe(false);
                expect(ExportDiagramToJson(second.Document, false)).toBe(json);

                clean.destroy();
                seed.destroy();
                peerA.destroy();
                peerB.destroy();
                merged.destroy();
            }
            expect(outputs[0]).toBe(outputs[1]);
        };

        // 1. Peer A adds a page-reference node targeting p2 while Peer B deletes empty page p2 + its layer l2
        runBothOrders(
            (a) => {
                const ref = new Y.Map<unknown>();
                ref.set('ID', 'n-ref-p2');
                ref.set('Kind', 'page-reference');
                ref.set('Label', 'To Annex');
                ref.set('Position', { X: 520, Y: 40 });
                ref.set('Size', { Width: 180, Height: 60 });
                ref.set('Ports', []);
                ref.set('PageID', 'p1');
                ref.set('LayerID', 'l1');
                ref.set('TargetPageID', 'p2');
                a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-ref-p2', ref);
            },
            (b) => {
                b.getMap(DIAGRAM_LAYERS_MAP).delete('l2');
                b.getMap(DIAGRAM_PAGES_MAP).delete('p2');
            },
            (merged, mat) => {
                const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-ref-p2')!;
                expect(repaired.Kind).toBe('process');
                expect(repaired.TargetPageID).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'placement-repaired' && d.ElementID === 'n-ref-p2')).toBe(true);
                // Raw Y.Doc row keeps Kind & TargetPageID intact through the undo window
                const rawRow = merged.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref-p2')!;
                expect(rawRow.get('Kind')).toBe('page-reference');
                expect(rawRow.get('TargetPageID')).toBe('p2');
            }
        );

        // 2. Peer A moves n-existing-ref onto p2 while Peer B retargets n-existing-ref to p2 (self-target)
        runBothOrders(
            (a) => {
                const row = a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!;
                row.set('PageID', 'p2');
                row.set('LayerID', 'l2');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.set('TargetPageID', 'p2');
            },
            (merged, mat) => {
                const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-existing-ref')!;
                expect(repaired.PageID).toBe('p2');
                expect(repaired.Kind).toBe('process');
                expect(repaired.TargetPageID).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'placement-repaired' && d.ElementID === 'n-existing-ref')).toBe(true);
                expect(merged.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.get('Kind')).toBe('page-reference');
                expect(merged.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.get('TargetPageID')).toBe('p2');
            }
        );

        // 3. Peer A converts n-existing-ref to Kind='decision' (deleting TargetPageID) while Peer B retargets TargetPageID='p2'
        runBothOrders(
            (a) => {
                const row = a.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!;
                row.set('Kind', 'decision');
                row.delete('TargetPageID');
            },
            (b) => {
                b.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.set('TargetPageID', 'p2');
            },
            (merged, mat) => {
                const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-existing-ref')!;
                expect(repaired.Kind).toBe('decision');
                expect(repaired.TargetPageID).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === 'placement-repaired' && d.ElementID === 'n-existing-ref')).toBe(true);
                expect(merged.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.get('TargetPageID')).toBe('p2');
            }
        );

        // 4. Negative guard: empty/unsafe TargetPageID is rejected, not silently stripped
        const badTargetDoc = new Y.Doc();
        PopulateDiagramCrdt(badTargetDoc, makePageRefBase(), { Origin: 'seed' });
        badTargetDoc.transact(() => {
            badTargetDoc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-existing-ref')!.set('TargetPageID', '');
        }, 'local');
        expect(ValidateDiagramCrdt(badTargetDoc).Valid).toBe(false);
        expect(ReconstructDiagramJsonFromCrdt(badTargetDoc)).toBeNull();
        badTargetDoc.destroy();
    });

    it('prunes SemanticModel references in MaterializeDiagram and delete operations across all five dialects (er, class, flowchart, sequence, state) including non-composite and cyclic state parents (Cycle 4 Repair F-2)', () => {
        const makeBase = (semanticModel: DiagramDocument['SemanticModel']): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-semantic-repair',
            Title: 'ICF Semantic Model Suite',
            Direction: 'horizontal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'Fromage', Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1', GroupID: 'g1' },
                { ID: 'n2', Kind: 'process', Label: 'Jury', Position: { X: 300, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1', GroupID: 'g2' },
                { ID: 'n3', Kind: 'process', Label: 'Medal', Position: { X: 560, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1' },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Submit', PageID: 'p1', LayerID: 'l1' },
                { ID: 'e2', SourceNodeID: 'n2', TargetNodeID: 'n3', Label: 'Award', PageID: 'p1', LayerID: 'l1' },
            ],
            Groups: [
                { ID: 'g1', Kind: 'group', Label: 'Intake Group', Position: { X: 20, Y: 20 }, Size: { Width: 220, Height: 100 }, PageID: 'p1', LayerID: 'l1' },
                { ID: 'g2', Kind: 'group', Label: 'Scoring Group', Position: { X: 280, Y: 20 }, Size: { Width: 220, Height: 100 }, PageID: 'p1', LayerID: 'l1' },
            ],
            Annotations: [
                { ID: 'a1', Kind: 'sticky', Text: 'Claire Dubois note', Position: { X: 160, Y: 140 }, Size: { Width: 180, Height: 70 }, PageID: 'p1', LayerID: 'l1' },
            ],
            SemanticModel: semanticModel,
        });

        // A. Concurrent merges across ALL FIVE SemanticModel kinds (both arrival orders, raw meta untouched)
        const mergeCases: Array<{
            name: string;
            initial: DiagramDocument['SemanticModel'];
            mutateA: (d: Y.Doc) => void;
            mutateB: (d: Y.Doc) => void;
            verify: (mat: NonNullable<ReturnType<typeof ReadDiagramFromCrdt>>, rawDoc: Y.Doc) => void;
        }> = [
            {
                name: 'sequence: A adds call event for e1 while B deletes e1',
                initial: {
                    Kind: 'sequence',
                    Participants: ['n1', 'n2', 'n3'],
                    Events: [{ Kind: 'phase', Label: 'ICF Finals' }, { Kind: 'note', AnnotationID: 'a1' }],
                },
                mutateA: (a) => {
                    a.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'sequence',
                        Participants: ['n1', 'n2', 'n3'],
                        Events: [{ Kind: 'phase', Label: 'ICF Finals' }, { Kind: 'call', EdgeID: 'e1' }, { Kind: 'note', AnnotationID: 'a1' }],
                    });
                },
                mutateB: (b) => {
                    b.getMap(DIAGRAM_EDGES_MAP).delete('e1');
                    b.getMap(DIAGRAM_ANNOTATIONS_MAP).delete('a1');
                },
                verify: (mat, rawDoc) => {
                    expect(mat.Document.SemanticModel).toEqual({
                        Kind: 'sequence',
                        Participants: ['n1', 'n2', 'n3'],
                        Events: [{ Kind: 'phase', Label: 'ICF Finals' }],
                    });
                    expect(mat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
                    const rawSm = rawDoc.getMap(DIAGRAM_META_MAP).get('SemanticModel') as { Events: unknown[] };
                    expect(rawSm.Events).toHaveLength(3);
                },
            },
            {
                name: 'er: A adds field on n1 while B deletes n2 (deterministic regardless of atomic LWW winner)',
                initial: {
                    Kind: 'er',
                    Entities: {
                        n1: [{ Name: 'FlightID', Type: 'uuid', PK: true }],
                        n2: [{ Name: 'JudgeID', Type: 'uuid', PK: true }],
                    },
                },
                mutateA: (a) => {
                    a.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'er',
                        Entities: {
                            n1: [{ Name: 'FlightID', Type: 'uuid', PK: true }, { Name: 'Region', Type: 'text' }],
                            n2: [{ Name: 'JudgeID', Type: 'uuid', PK: true }],
                        },
                    });
                },
                mutateB: (b) => {
                    b.getMap(DIAGRAM_NODES_MAP).delete('n2');
                },
                verify: (mat, rawDoc) => {
                    expect(mat.Document.SemanticModel).toEqual({
                        Kind: 'er',
                        Entities: {
                            n1: [{ Name: 'FlightID', Type: 'uuid', PK: true }, { Name: 'Region', Type: 'text' }],
                        },
                    });
                    expect(mat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
                    const rawSm = rawDoc.getMap(DIAGRAM_META_MAP).get('SemanticModel') as { Entities: Record<string, unknown> };
                    expect(rawSm.Entities['n2']).toBeDefined();
                },
            },
            {
                name: 'class: A edits class members on n1 while B deletes n2 (also cascading orphan e1/e2)',
                initial: {
                    Kind: 'class',
                    Classes: { n1: [{ Name: 'Cheese', Type: 'string' }], n2: [{ Name: 'Score', Type: 'number' }] },
                    Relationships: { e1: 'association', e2: 'composition' },
                },
                mutateA: (a) => {
                    a.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'class',
                        Classes: {
                            n1: [{ Name: 'Cheese', Type: 'string' }, { Name: 'Origin', Type: 'string' }],
                            n2: [{ Name: 'Score', Type: 'number' }],
                        },
                        Relationships: { e1: 'association', e2: 'composition' },
                    });
                },
                mutateB: (b) => {
                    b.getMap(DIAGRAM_NODES_MAP).delete('n2');
                },
                verify: (mat) => {
                    expect(mat.Document.SemanticModel).toEqual({
                        Kind: 'class',
                        Classes: { n1: [{ Name: 'Cheese', Type: 'string' }, { Name: 'Origin', Type: 'string' }] },
                        Relationships: {},
                    });
                    expect(mat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
                },
            },
            {
                name: 'flowchart: A updates Directions while B deletes group g2',
                initial: { Kind: 'flowchart', Directions: { g1: 'LR', g2: 'TB' } },
                mutateA: (a) => {
                    a.getMap(DIAGRAM_META_MAP).set('SemanticModel', { Kind: 'flowchart', Directions: { g1: 'TD', g2: 'TB' } });
                },
                mutateB: (b) => {
                    b.getMap(DIAGRAM_GROUPS_MAP).delete('g2');
                },
                verify: (mat) => {
                    expect(mat.Document.SemanticModel).toEqual({ Kind: 'flowchart', Directions: { g1: 'TD' } });
                    expect(mat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
                },
            },
            {
                name: 'state: prunes deleted node/transition, clears non-composite ParentID, and breaks parent cycle deterministically',
                initial: {
                    Kind: 'state',
                    States: {
                        n1: { Kind: 'composite' },
                        n2: { Kind: 'composite', ParentID: 'n1' },
                        n3: { Kind: 'state', ParentID: 'n2' },
                    },
                    Transitions: ['e1', 'e2'],
                },
                mutateA: (a) => {
                    a.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'state',
                        States: {
                            n1: { Kind: 'composite', ParentID: 'n2' },
                            n2: { Kind: 'composite', ParentID: 'n1' },
                            n3: { Kind: 'state', ParentID: 'n1' },
                        },
                        Transitions: ['e1', 'e2'],
                    });
                },
                mutateB: (b) => {
                    b.getMap(DIAGRAM_EDGES_MAP).delete('e2');
                },
                verify: (mat) => {
                    // Cycle n1 <-> n2 broken at greatest canonical key 'n2'
                    expect(mat.Document.SemanticModel).toEqual({
                        Kind: 'state',
                        States: {
                            n1: { Kind: 'composite', ParentID: 'n2' },
                            n2: { Kind: 'composite' },
                            n3: { Kind: 'state', ParentID: 'n1' },
                        },
                        Transitions: ['e1'],
                    });
                    expect(mat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
                },
            },
        ];

        for (const tc of mergeCases) {
            const outputs: string[] = [];
            for (const order of ['A->B', 'B->A'] as const) {
                const seed = new Y.Doc();
                PopulateDiagramCrdt(seed, makeBase(tc.initial), { Origin: 'seed' });
                const peerA = new Y.Doc();
                const peerB = new Y.Doc();
                const merged = new Y.Doc();
                const init = Y.encodeStateAsUpdate(seed);
                Y.applyUpdate(peerA, init);
                Y.applyUpdate(peerB, init);
                Y.applyUpdate(merged, init);

                peerA.transact(() => tc.mutateA(peerA), 'local');
                peerB.transact(() => tc.mutateB(peerB), 'local');
                const deltaA = Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(seed));
                const deltaB = Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(seed));

                if (order === 'A->B') {
                    Y.applyUpdate(merged, deltaA, 'remote');
                    Y.applyUpdate(merged, deltaB, 'remote');
                } else {
                    Y.applyUpdate(merged, deltaB, 'remote');
                    Y.applyUpdate(merged, deltaA, 'remote');
                }

                const svBefore = Y.encodeStateVector(merged);
                const valid = ValidateDiagramCrdt(merged);
                expect(valid.Valid, `${tc.name} (${order}): ${valid.Errors.join('; ')}`).toBe(true);
                expect(Y.encodeStateVector(merged)).toEqual(svBefore);

                const mat = ReadDiagramFromCrdt(merged)!;
                tc.verify(mat, merged);
                const json = ReconstructDiagramJsonFromCrdt(merged)!;
                outputs.push(json);

                // Idempotence check
                const clean = new Y.Doc();
                PopulateDiagramCrdt(clean, mat.Document, { Origin: 'seed' });
                expect(ReadDiagramFromCrdt(clean)!.Diagnostics).toEqual([]);
                clean.destroy();

                seed.destroy();
                peerA.destroy();
                peerB.destroy();
                merged.destroy();
            }
            expect(outputs[0]).toBe(outputs[1]);
        }

        // State parent no longer composite -> ParentID cleared with diagnostic
        const nonCompDoc = new Y.Doc();
        PopulateDiagramCrdt(
            nonCompDoc,
            makeBase({
                Kind: 'state',
                States: { n1: { Kind: 'composite' }, n2: { Kind: 'state', ParentID: 'n1' } },
                Transitions: ['e1'],
            }),
            { Origin: 'seed' }
        );
        nonCompDoc.transact(() => {
            nonCompDoc.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                Kind: 'state',
                States: { n1: { Kind: 'state' }, n2: { Kind: 'state', ParentID: 'n1' } },
                Transitions: ['e1'],
            });
        }, 'remote');
        expect(ValidateDiagramCrdt(nonCompDoc).Valid).toBe(true);
        const nonCompMat = ReadDiagramFromCrdt(nonCompDoc)!;
        expect(nonCompMat.Document.SemanticModel).toEqual({
            Kind: 'state',
            States: { n1: { Kind: 'state' }, n2: { Kind: 'state' } },
            Transitions: ['e1'],
        });
        expect(nonCompMat.Diagnostics.some((d) => d.Code === 'semantic-model-pruned')).toBe(true);
        nonCompDoc.destroy();

        // B. ApplyDiagramOperationsToCrdt delete ops across ALL FIVE SemanticModel kinds and all 4 delete op kinds
        // 1. ER: delete-node
        const erDoc = new Y.Doc();
        PopulateDiagramCrdt(
            erDoc,
            makeBase({ Kind: 'er', Entities: { n1: [{ Name: 'ID', Type: 'uuid', PK: true }], n2: [{ Name: 'Score', Type: 'int' }] } }),
            { Origin: 'seed' }
        );
        expect(ApplyDiagramOperationsToCrdt(erDoc, [{ Kind: 'delete-node', NodeID: 'n2' }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(erDoc)!.Document.SemanticModel).toEqual({
            Kind: 'er',
            Entities: { n1: [{ Name: 'ID', Type: 'uuid', PK: true }] },
        });
        expect(ValidateDiagramCrdt(erDoc).Valid).toBe(true);
        erDoc.destroy();

        // 2. Sequence: delete-node, delete-edge, delete-annotation
        const seqDoc = new Y.Doc();
        PopulateDiagramCrdt(
            seqDoc,
            makeBase({
                Kind: 'sequence',
                Participants: ['n1', 'n2', 'n3'],
                Events: [
                    { Kind: 'phase', Label: 'Scoring' },
                    { Kind: 'call', EdgeID: 'e1' },
                    { Kind: 'return', EdgeID: 'e2' },
                    { Kind: 'note', AnnotationID: 'a1' },
                ],
            }),
            { Origin: 'seed' }
        );
        expect(ApplyDiagramOperationsToCrdt(seqDoc, [{ Kind: 'delete-annotation', AnnotationID: 'a1' }]).Applied).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(seqDoc, [{ Kind: 'delete-edge', EdgeID: 'e1' }]).Applied).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(seqDoc, [{ Kind: 'delete-node', NodeID: 'n2' }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(seqDoc)!.Document.SemanticModel).toEqual({
            Kind: 'sequence',
            Participants: ['n1', 'n3'],
            Events: [{ Kind: 'phase', Label: 'Scoring' }],
        });
        expect(ValidateDiagramCrdt(seqDoc).Valid).toBe(true);
        seqDoc.destroy();

        // 3. Class: delete-edge & delete-node
        const classDoc = new Y.Doc();
        PopulateDiagramCrdt(
            classDoc,
            makeBase({
                Kind: 'class',
                Classes: { n1: [{ Name: 'Entry' }], n2: [{ Name: 'Judge' }], n3: [{ Name: 'Award' }] },
                Relationships: { e1: 'association', e2: 'inheritance' },
            }),
            { Origin: 'seed' }
        );
        expect(ApplyDiagramOperationsToCrdt(classDoc, [{ Kind: 'delete-edge', EdgeID: 'e1' }]).Applied).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(classDoc, [{ Kind: 'delete-node', NodeID: 'n2' }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(classDoc)!.Document.SemanticModel).toEqual({
            Kind: 'class',
            Classes: { n1: [{ Name: 'Entry' }], n3: [{ Name: 'Award' }] },
            Relationships: {},
        });
        classDoc.destroy();

        // 4. Flowchart: delete-group (both DeleteMembers=false and DeleteMembers=true)
        const flowDoc = new Y.Doc();
        PopulateDiagramCrdt(flowDoc, makeBase({ Kind: 'flowchart', Directions: { g1: 'LR', g2: 'TB' } }), { Origin: 'seed' });
        expect(ApplyDiagramOperationsToCrdt(flowDoc, [{ Kind: 'delete-group', GroupID: 'g2', DeleteMembers: true }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(flowDoc)!.Document.SemanticModel).toEqual({ Kind: 'flowchart', Directions: { g1: 'LR' } });
        expect(ApplyDiagramOperationsToCrdt(flowDoc, [{ Kind: 'delete-group', GroupID: 'g1', DeleteMembers: false }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(flowDoc)!.Document.SemanticModel).toEqual({ Kind: 'flowchart', Directions: {} });
        flowDoc.destroy();

        // 5. State: delete-node on composite parent + delete-edge on transition
        const stateDoc = new Y.Doc();
        PopulateDiagramCrdt(
            stateDoc,
            makeBase({
                Kind: 'state',
                States: {
                    n1: { Kind: 'composite' },
                    n2: { Kind: 'state', ParentID: 'n1' },
                    n3: { Kind: 'end' },
                },
                Transitions: ['e1', 'e2'],
            }),
            { Origin: 'seed' }
        );
        expect(ApplyDiagramOperationsToCrdt(stateDoc, [{ Kind: 'delete-node', NodeID: 'n1' }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(stateDoc)!.Document.SemanticModel).toEqual({
            Kind: 'state',
            States: { n2: { Kind: 'state' }, n3: { Kind: 'end' } },
            Transitions: ['e2'],
        });
        expect(ApplyDiagramOperationsToCrdt(stateDoc, [{ Kind: 'delete-edge', EdgeID: 'e2' }]).Applied).toBe(true);
        expect(ReadDiagramFromCrdt(stateDoc)!.Document.SemanticModel).toEqual({
            Kind: 'state',
            States: { n2: { Kind: 'state' }, n3: { Kind: 'end' } },
            Transitions: [],
        });
        stateDoc.destroy();

        // C. Negative guard: bogus SemanticModel Kind or non-canonical uppercase UUID key for existing node is rejected
        const badSemanticDoc = new Y.Doc();
        const uuidNode = 'aaaa1111-bbbb-4111-8111-cccc11111111';
        const uuidBase = makeBase({ Kind: 'er', Entities: {} });
        uuidBase.Nodes[0].ID = uuidNode;
        uuidBase.Edges[0].SourceNodeID = uuidNode;
        PopulateDiagramCrdt(badSemanticDoc, uuidBase, { Origin: 'seed' });
        badSemanticDoc.transact(() => {
            badSemanticDoc.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                Kind: 'er',
                Entities: { [uuidNode.toUpperCase()]: [{ Name: 'ID', Type: 'uuid' }] },
            });
        }, 'local');
        expect(ValidateDiagramCrdt(badSemanticDoc).Valid).toBe(false);
        expect(ReconstructDiagramJsonFromCrdt(badSemanticDoc)).toBeNull();

        badSemanticDoc.transact(() => {
            badSemanticDoc.getMap(DIAGRAM_META_MAP).set('SemanticModel', { Kind: 'bogus', Entities: {} });
        }, 'local');
        expect(ValidateDiagramCrdt(badSemanticDoc).Valid).toBe(false);
        expect(ReconstructDiagramJsonFromCrdt(badSemanticDoc)).toBeNull();
        badSemanticDoc.destroy();
    });

    it('protects create/undo/redo and delete/undo/redo/undo against concurrent peer edits to Position, Size, Label, and edge endpoints while excluding remote deletes (Repair F-1)', () => {
        const syncBoth = (a: Y.Doc, b: Y.Doc): void => {
            const deltaAtoB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
            const deltaBtoA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
            Y.applyUpdate(b, deltaAtoB, 'remote');
            Y.applyUpdate(a, deltaBtoA, 'remote');
        };

        const createSeededPair = () => {
            const base = createIcfSampleDiagram();
            base.Nodes.push({
                ID: 'n-awards',
                Kind: 'process',
                Label: 'Awards Gala',
                Position: { X: 380, Y: 40 },
                Size: { Width: 180, Height: 60 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-open',
            });
            const docA = new Y.Doc();
            PopulateDiagramCrdt(docA, base, { Origin: 'seed' });
            const docB = new Y.Doc();
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA), 'remote');

            const undoA = new Y.UndoManager(
                DIAGRAM_CONTENT_ROOT_NAMES.map((r) => docA.getMap<unknown>(r)),
                { trackedOrigins: new Set(['local']), captureTimeout: 0 },
            );
            const undoB = new Y.UndoManager(
                DIAGRAM_CONTENT_ROOT_NAMES.map((r) => docB.getMap<unknown>(r)),
                { trackedOrigins: new Set(['local']), captureTimeout: 0 },
            );
            const disposeA = AttachDiagramUndoRowGuard(docA, undoA);
            const disposeB = AttachDiagramUndoRowGuard(docB, undoB);

            const cleanup = (): void => {
                disposeA();
                disposeB();
                undoA.destroy();
                undoB.destroy();
                docA.destroy();
                docB.destroy();
            };
            return { docA, docB, undoA, undoB, cleanup };
        };

        // 1. Create -> Sync -> Undo (concurrent peer edit) -> Sync -> Redo for Position, Size, and Label
        const nodeFieldCases: Array<{
            name: string;
            peerEdit: (row: Y.Map<unknown>) => void;
            assertField: (node: DiagramDocument['Nodes'][number], raw: Y.Map<unknown>) => void;
        }> = [
            {
                name: 'Position',
                peerEdit: (row) => row.set('Position', { X: 777, Y: 555 }),
                assertField: (node, raw) => {
                    expect(raw.has('Position')).toBe(true);
                    expect(node.Position).toEqual({ X: 400, Y: 300 });
                },
            },
            {
                name: 'Size',
                peerEdit: (row) => row.set('Size', { Width: 440, Height: 150 }),
                assertField: (node, raw) => {
                    expect(raw.has('Size')).toBe(true);
                    expect(node.Size).toEqual({ Width: 210, Height: 84 });
                },
            },
            {
                name: 'Label',
                peerEdit: (row) => row.set('Label', 'Peer Overwritten Tasting'),
                assertField: (node, raw) => {
                    expect(raw.has('Label')).toBe(true);
                    expect(node.Label).toBe('Claire Tasting Station');
                },
            },
        ];

        for (const tc of nodeFieldCases) {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            // A creates n-created and syncs to B
            docA.transact(() => {
                const row = new Y.Map<unknown>();
                row.set('ID', 'n-created');
                row.set('Kind', 'process');
                row.set('Label', 'Claire Tasting Station');
                row.set('Position', { X: 400, Y: 300 });
                row.set('Size', { Width: 210, Height: 84 });
                row.set('Ports', []);
                row.set('PageID', 'page-1');
                row.set('LayerID', 'layer-open');
                docA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-created', row);
            }, 'local');
            syncBoth(docA, docB);

            // A undoes create while B concurrently edits the target field
            expect(undoA.undo()).not.toBeNull();
            docB.transact(() => {
                tc.peerEdit(docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-created')!);
            }, 'local');

            // Sync both replicas, then A redoes create, then sync again
            syncBoth(docA, docB);
            expect(undoA.redo()).not.toBeNull();
            syncBoth(docA, docB);

            for (const replica of [docA, docB]) {
                const raw = replica.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-created')!;
                expect(raw).toBeInstanceOf(Y.Map);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                expect(ValidateDiagramCrdt(replica).Valid).toBe(true);
                const node = mat.Document.Nodes.find((n) => n.ID === 'n-created')!;
                expect(node, `${tc.name}: node must exist after create/undo/redo`).toBeDefined();
                tc.assertField(node, raw);
            }
            cleanup();
        }

        // 2. Create -> Sync -> Undo (concurrent peer edge endpoint retarget) -> Sync -> Redo
        for (const endpointField of ['TargetNodeID', 'SourceNodeID'] as const) {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            docA.transact(() => {
                const edge = new Y.Map<unknown>();
                edge.set('ID', 'e-created');
                edge.set('SourceNodeID', 'n-intake');
                edge.set('TargetNodeID', 'n-panel');
                edge.set('Label', 'Jury Handoff');
                edge.set('PageID', 'page-1');
                edge.set('LayerID', 'layer-open');
                docA.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-created', edge);
            }, 'local');
            syncBoth(docA, docB);

            expect(undoA.undo()).not.toBeNull();
            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-created')!.set(endpointField, 'n-awards');
            }, 'local');
            syncBoth(docA, docB);

            expect(undoA.redo()).not.toBeNull();
            syncBoth(docA, docB);

            for (const replica of [docA, docB]) {
                const raw = replica.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-created')!;
                expect(raw.has('SourceNodeID')).toBe(true);
                expect(raw.has('TargetNodeID')).toBe(true);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'orphan-edge-suppressed' || d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                expect(ValidateDiagramCrdt(replica).Valid).toBe(true);
                const restored = mat.Document.Edges.find((e) => e.ID === 'e-created')!;
                expect(restored).toBeDefined();
                expect(restored.SourceNodeID).toBe('n-intake');
                expect(restored.TargetNodeID).toBe('n-panel');
            }
            cleanup();
        }

        // 3. Delete -> Undo -> Sync -> Redo (concurrent peer edit) -> Sync -> Undo for Position, Size, Label
        const deleteCases: Array<{
            name: string;
            peerEdit: (row: Y.Map<unknown>) => void;
            assertField: (node: DiagramDocument['Nodes'][number], raw: Y.Map<unknown>) => void;
        }> = [
            {
                name: 'Position',
                peerEdit: (row) => row.set('Position', { X: 810, Y: 620 }),
                assertField: (node, raw) => {
                    expect(raw.has('Position')).toBe(true);
                    expect(node.Position).toEqual({ X: 80, Y: 40 });
                },
            },
            {
                name: 'Size',
                peerEdit: (row) => row.set('Size', { Width: 390, Height: 120 }),
                assertField: (node, raw) => {
                    expect(raw.has('Size')).toBe(true);
                    expect(node.Size).toEqual({ Width: 200, Height: 60 });
                },
            },
            {
                name: 'Label',
                peerEdit: (row) => row.set('Label', 'Peer Changed Intake'),
                assertField: (node, raw) => {
                    expect(raw.has('Label')).toBe(true);
                    expect(node.Label).toBe('Flight Intake');
                },
            },
        ];

        for (const tc of deleteCases) {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            // A deletes n-intake, undoes (restoring n-intake), syncs to B
            docA.transact(() => {
                docA.getMap(DIAGRAM_NODES_MAP).delete('n-intake');
            }, 'local');
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);

            // A redoes (deleting n-intake again) while B concurrently edits n-intake
            expect(undoA.redo()).not.toBeNull();
            docB.transact(() => {
                tc.peerEdit(docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!);
            }, 'local');
            syncBoth(docA, docB);

            // A undoes again -> must restore n-intake with complete row on BOTH replicas
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);

            for (const replica of [docA, docB]) {
                const raw = replica.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!;
                expect(raw).toBeInstanceOf(Y.Map);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                expect(ValidateDiagramCrdt(replica).Valid).toBe(true);
                const node = mat.Document.Nodes.find((n) => n.ID === 'n-intake')!;
                expect(node, `${tc.name}: node must exist after delete/undo/redo/undo`).toBeDefined();
                tc.assertField(node, raw);
            }
            cleanup();
        }

        // 4. Delete -> Undo -> Sync -> Redo (concurrent peer edge endpoint edit) -> Sync -> Undo
        for (const endpointField of ['TargetNodeID', 'SourceNodeID'] as const) {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            docA.transact(() => {
                docA.getMap(DIAGRAM_EDGES_MAP).delete('e-1');
            }, 'local');
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);

            expect(undoA.redo()).not.toBeNull();
            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-1')!.set(endpointField, 'n-awards');
            }, 'local');
            syncBoth(docA, docB);

            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);

            for (const replica of [docA, docB]) {
                const raw = replica.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-1')!;
                expect(raw.has('SourceNodeID')).toBe(true);
                expect(raw.has('TargetNodeID')).toBe(true);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'orphan-edge-suppressed' || d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                const restored = mat.Document.Edges.find((e) => e.ID === 'e-1')!;
                expect(restored.SourceNodeID).toBe('n-intake');
                expect(restored.TargetNodeID).toBe('n-panel');
            }
            cleanup();
        }

        // 5. Multi-round concurrent ping-pong: delete/concurrent-move/undo (repaired) -> sync -> redo/concurrent-move/undo
        {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            docA.transact(() => { docA.getMap(DIAGRAM_NODES_MAP).delete('n-intake'); }, 'local');
            docB.transact(() => { docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!.set('Position', { X: 511, Y: 211 }); }, 'local');
            syncBoth(docA, docB);
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);
            expect(ReadDiagramFromCrdt(docB)!.Document.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 80, Y: 40 });

            // Round 2: redo concurrent with another peer move -> sync -> undo again
            expect(undoA.redo()).not.toBeNull();
            docB.transact(() => { docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!.set('Position', { X: 911, Y: 411 }); }, 'local');
            syncBoth(docA, docB);
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);

            for (const replica of [docA, docB]) {
                expect(replica.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')?.has('Position')).toBe(true);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                expect(mat.Document.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 80, Y: 40 });
            }
            cleanup();
        }

        // 6. Remote deletes remain excluded, AND a local delete while redoStack is non-empty still captures & repairs
        {
            const { docA, docB, undoA, cleanup } = createSeededPair();
            // Build a non-empty redoStack on A first
            docA.transact(() => {
                docA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-awards')!.set('Label', 'Awards Gala Draft');
            }, 'local');
            expect(undoA.undo()).not.toBeNull();
            expect(undoA.canRedo()).toBe(true);

            // Remote peer B deletes n-panel and syncs to A (must NOT be captured by A's undo guard)
            docB.transact(() => {
                docB.getMap(DIAGRAM_NODES_MAP).delete('n-panel');
            }, 'local');
            syncBoth(docA, docB);
            expect(docA.getMap(DIAGRAM_NODES_MAP).has('n-panel')).toBe(false);

            // Now A deletes n-intake locally WHILE redoStack is non-empty (triggers Yjs clear(false, true) before stack-item-added!)
            // Concurrently B moves n-intake
            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')!.set('Position', { X: 699, Y: 399 });
            }, 'local');
            docA.transact(() => {
                docA.getMap(DIAGRAM_NODES_MAP).delete('n-intake');
            }, 'local');
            syncBoth(docA, docB);

            // A undoes -> n-intake is restored completely (Position intact!), while remote-deleted n-panel stays deleted
            expect(undoA.undo()).not.toBeNull();
            syncBoth(docA, docB);
            expect(docA.getMap(DIAGRAM_NODES_MAP).has('n-panel')).toBe(false);
            expect(docB.getMap(DIAGRAM_NODES_MAP).has('n-panel')).toBe(false);
            for (const replica of [docA, docB]) {
                expect(replica.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-intake')?.has('Position')).toBe(true);
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired')).toHaveLength(0);
                expect(mat.Document.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 80, Y: 40 });
            }
            cleanup();
        }
    });

    it("repairs concurrent Card/Kind conflicts on nodes and annotations in both merge orders and under selective undo", () => {
        const cardPayload = { Kind: "EntityView" as const, ViewID: "v-icf-1", EntityName: "ICF Entries", ValueField: "Score", Display: "kpi" as const };

        // 1. Callout annotation: A changes Kind -> sticky while B adds Card (both merge orders)
        for (const order of ["AB", "BA"] as const) {
            const base: DiagramDocument = {
                SchemaVersion: 2,
                ID: "doc-card-kind-ann",
                Title: "Card/Kind Annotation Conflict",
                Pages: [{ ID: "page-1", Name: "Main", Order: 0 }],
                Layers: [{ ID: "layer-1", PageID: "page-1", Name: "Default", Visible: true, Locked: false, Order: 0 }],
                Groups: [],
                Nodes: [{ ID: "n-1", Kind: "process", Label: "Intake", Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 60 }, PageID: "page-1", LayerID: "layer-1" }],
                Edges: [],
                Annotations: [{ ID: "ann-1", Kind: "callout", Text: "Audit note", Position: { X: 260, Y: 40 }, Size: { Width: 200, Height: 80 }, PageID: "page-1", LayerID: "layer-1" }],
            };
            const docA = new Y.Doc();
            const docB = new Y.Doc();
            PopulateDiagramCrdt(docA, base, { Origin: "seed" });
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

            docA.transact(() => {
                docA.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-1")!.set("Kind", "sticky");
            }, "local");
            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-1")!.set("Card", cardPayload);
            }, "local");

            const uA = Y.encodeStateAsUpdate(docA);
            const uB = Y.encodeStateAsUpdate(docB);
            if (order === "AB") {
                Y.applyUpdate(docA, uB);
                Y.applyUpdate(docB, uA);
            } else {
                Y.applyUpdate(docB, uA);
                Y.applyUpdate(docA, uB);
            }
            for (const replica of [docA, docB]) {
                const json = ReconstructDiagramJsonFromCrdt(replica);
                expect(json).not.toBeNull();
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Document.Annotations?.[0]?.Kind).toBe("sticky");
                expect(mat.Document.Annotations?.[0]?.Card).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === "card-kind-repaired" && d.ElementID === "ann-1")).toBe(true);
            }
            docA.destroy();
            docB.destroy();
        }

        // 2. Process node with Card: A changes Kind -> card while B deletes Card (both merge orders)
        for (const order of ["AB", "BA"] as const) {
            const base: DiagramDocument = {
                SchemaVersion: 2,
                ID: "doc-card-kind-node",
                Title: "Card/Kind Node Conflict",
                Pages: [{ ID: "page-1", Name: "Main", Order: 0 }],
                Layers: [{ ID: "layer-1", PageID: "page-1", Name: "Default", Visible: true, Locked: false, Order: 0 }],
                Groups: [],
                Nodes: [{ ID: "n-card", Kind: "process", Label: "KPI Node", Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 80 }, PageID: "page-1", LayerID: "layer-1", Card: cardPayload }],
                Edges: [],
                Annotations: [],
            };
            const docA = new Y.Doc();
            const docB = new Y.Doc();
            PopulateDiagramCrdt(docA, base, { Origin: "seed" });
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

            docA.transact(() => {
                docA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get("n-card")!.set("Kind", "card");
            }, "local");
            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get("n-card")!.delete("Card");
            }, "local");

            const uA = Y.encodeStateAsUpdate(docA);
            const uB = Y.encodeStateAsUpdate(docB);
            if (order === "AB") {
                Y.applyUpdate(docA, uB);
                Y.applyUpdate(docB, uA);
            } else {
                Y.applyUpdate(docB, uA);
                Y.applyUpdate(docA, uB);
            }
            for (const replica of [docA, docB]) {
                const json = ReconstructDiagramJsonFromCrdt(replica);
                expect(json).not.toBeNull();
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Document.Nodes[0]?.Kind).toBe("process");
                expect(mat.Document.Nodes[0]?.Card).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === "card-kind-repaired" && d.ElementID === "n-card")).toBe(true);
            }
            docA.destroy();
            docB.destroy();
        }

        // 3. Selective undo: A changes sticky -> callout, B adds Card, A undoes -> valid repaired sticky
        {
            const base: DiagramDocument = {
                SchemaVersion: 2,
                ID: "doc-card-kind-undo",
                Title: "Card/Kind Selective Undo",
                Pages: [{ ID: "page-1", Name: "Main", Order: 0 }],
                Layers: [{ ID: "layer-1", PageID: "page-1", Name: "Default", Visible: true, Locked: false, Order: 0 }],
                Groups: [],
                Nodes: [{ ID: "n-1", Kind: "process", Label: "Intake", Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 60 }, PageID: "page-1", LayerID: "layer-1" }],
                Edges: [],
                Annotations: [{ ID: "ann-1", Kind: "sticky", Text: "Claire note", Position: { X: 260, Y: 40 }, Size: { Width: 200, Height: 80 }, PageID: "page-1", LayerID: "layer-1" }],
            };
            const docA = new Y.Doc();
            const docB = new Y.Doc();
            PopulateDiagramCrdt(docA, base, { Origin: "seed" });
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
            const undoA = new Y.UndoManager([docA.getMap(DIAGRAM_ANNOTATIONS_MAP)], { trackedOrigins: new Set(["local"]) });
            const cleanup = AttachDiagramUndoRowGuard(docA, undoA);

            docA.transact(() => {
                docA.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-1")!.set("Kind", "callout");
            }, "local");
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

            docB.transact(() => {
                docB.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-1")!.set("Card", cardPayload);
            }, "local");
            Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));

            expect(undoA.undo()).not.toBeNull();
            Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

            for (const replica of [docA, docB]) {
                expect(ReconstructDiagramJsonFromCrdt(replica)).not.toBeNull();
                const mat = ReadDiagramFromCrdt(replica)!;
                expect(mat.Document.Annotations?.[0]?.Kind).toBe("sticky");
                expect(mat.Document.Annotations?.[0]?.Card).toBeUndefined();
                expect(mat.Diagnostics.some((d) => d.Code === "card-kind-repaired" && d.ElementID === "ann-1")).toBe(true);
            }
            cleanup();
            docA.destroy();
            docB.destroy();
        }
    });

    it('round-trips per-document ShowGrid, Preset erd, and InitialViewport through CRDT and rejects malformed ShowGrid', () => {
        const base = createIcfSampleDiagram('Grid Persistence Check');
        base.ShowGrid = false;
        base.Preset = 'erd';
        base.InitialViewport = { PageID: 'page-1', Center: { X: 120, Y: 90 }, Zoom: 1.25 };
        const ydoc = new Y.Doc();
        expect(PopulateDiagramCrdt(ydoc, base, { Origin: 'seed' })).toBe(true);

        const materialized = ReadDiagramFromCrdt(ydoc);
        expect(materialized?.Document.ShowGrid).toBe(false);
        expect(materialized?.Document.Preset).toBe('erd');
        expect(materialized?.Document.InitialViewport).toEqual(base.InitialViewport);

        const res = ApplyDiagramOperationsToCrdt(
            ydoc,
            [{ Kind: 'set-meta', Changes: { ShowGrid: true } }],
            'local',
        );
        expect(res.Applied).toBe(true);
        const afterToggle = ReadDiagramFromCrdt(ydoc);
        expect(afterToggle?.Document.ShowGrid).toBe(true);
        expect(afterToggle?.Document.Preset).toBe('erd');
        expect(afterToggle?.Document.InitialViewport).toEqual(base.InitialViewport);
        expect(DIAGRAM_META_MUTABLE_KEYS).toContain('ShowGrid');
        expect(DIAGRAM_META_MUTABLE_KEYS).toContain('InitialViewport');

        // Malformed ShowGrid in CRDT must be rejected instead of silently defaulting
        expect(ValidateDiagramCrdtOperationShape({ Kind: 'set-meta', Changes: { ShowGrid: 'false' } }).Valid).toBe(false);
        ydoc.transact(() => {
            ydoc.getMap<unknown>(DIAGRAM_META_MAP).set('ShowGrid', 'false');
        }, 'corrupt');
        expect(ReadRawDiagramFromCrdt(ydoc).Errors.some((e) => e.includes('ShowGrid'))).toBe(true);
        expect(ReadDiagramFromCrdt(ydoc)).toBeNull();
        ydoc.destroy();
    });
});
