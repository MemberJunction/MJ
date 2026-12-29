import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import type { IMetadataProvider } from '@memberjunction/core';
import { CloneDiagramValue, ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { WORKFLOW_DRAFT_MAP, type WorkflowMapValue } from '@memberjunction/ai-core-plus';
import {
    COLLAB_MSG_CONTROL,
    COLLAB_MSG_SYNC,
    DIAGRAM_CONTENT_ROOT_NAMES,
    EncodeYjsUpdateFrame,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    type CollaborationResetConflictDraft,
} from '@memberjunction/artifacts-core';
import {
    COLLAB_BROWSER_PROTOCOL_VERSION,
    DocumentCollaborationService,
    PROPOSE_ARTIFACT_SUGGESTION_MUTATION,
    type DocumentCollaborationSession,
    REVIEW_ARTIFACT_SUGGESTION_MUTATION,
} from './document-collaboration.service';
import {
    DIAGRAM_AWARENESS_MAX_BYTES,
    DIAGRAM_COMMENTS_SIGNAL_ROOT,
    DiagramSessionController,
} from './diagram-session';

function createIcfDiagram(title = 'ICF Cup Judging Flow'): DiagramDocument {
    return {
        SchemaVersion: 2,
        ID: 'icf-dom-diagram',
        Title: title,
        Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Judging', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            { ID: 'n-intake', Kind: 'start-end', Label: 'Flight Intake', Position: { X: 100, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
            { ID: 'n-jury', Kind: 'process', Label: 'Jury Review', Position: { X: 100, Y: 180 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-intake', TargetNodeID: 'n-jury', Label: 'Complete', PageID: 'page-1', LayerID: 'layer-1' }],
        Groups: [],
    };
}

describe('PR1-S27: Diagram browser session, ticket negotiation, selective undo, and room switching', () => {
    const service = new DocumentCollaborationService();

    it('negotiates RoomKind and capabilities from ticket (sending clientProtocolVersion=2) and downgrades upgraded workflow when visual writes are unavailable', async () => {
        const capturedCalls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
        const provider = Object.assign(Object.create(null) as IMetadataProvider, {
            ConfigData: { URL: 'https://icf.example.org/graphql' },
            ExecuteGQL: async (query: string, variables?: Record<string, unknown>) => {
                capturedCalls.push({ query, variables });
                return {
                    MintArtifactCollaborationTicket: {
                        Success: true,
                        Ticket: 'tkt_diagram_icf_1',
                        WsPath: '/collaboration/yjs',
                        CanRead: true,
                        CanEdit: true,
                        RoomKind: 'diagram',
                        CapabilitiesJson: JSON.stringify({
                            RoomKind: 'diagram',
                            ProtocolVersion: 2,
                            StructuredRoots: true,
                            ServerOwnedReview: true,
                            WorkflowVisualsWritable: false,
                        }),
                    },
                };
            },
        });
        const resolved = await service.ResolveCollaborationEndpoint('art-icf-diag-1', null, provider);
        expect(resolved.Mode).toBe('connect');
        expect(resolved.RoomKind).toBe('diagram');
        expect(resolved.Capabilities?.StructuredRoots).toBe(true);
        expect(resolved.Capabilities?.ServerOwnedReview).toBe(true);
        expect(capturedCalls).toHaveLength(1);
        expect(capturedCalls[0]!.variables?.['clientProtocolVersion']).toBe(COLLAB_BROWSER_PROTOCOL_VERSION);

        const wfDraft = JSON.stringify({
            SchemaVersion: 1, Kind: 'Flow', Revision: 1, Agent: { Name: 'ICF Renewal Flow' }, Base: {},
            StepsByID: { s1: { Name: 'Intake', StepType: 'Human', StartingStep: true } },
            PathsByID: {}, TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {},
        });
        const wfSession = service.CreateSession('art-icf-wf-1', wfDraft, { id: 'u1', name: 'Claire Dubois' }, true, false, 'workflow');
        wfSession.ApplyNegotiatedCapabilities('workflow', {
            RoomKind: 'workflow', ProtocolVersion: 2, StructuredRoots: true, ServerOwnedReview: true, WorkflowVisualsWritable: false,
        });
        expect(wfSession.CanEdit).toBe(false);
        expect(wfSession.Status).toBe('readonly');
        wfSession.Destroy();
    });

    it('invokes server ReviewArtifactSuggestion GraphQL mutation cleanly for Diagram and Workflow suggestions (F-3)', async () => {
        const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
        const provider = Object.assign(Object.create(null) as IMetadataProvider, {
            ExecuteGQL: async (query: string, variables?: Record<string, unknown>) => {
                calls.push({ query, variables });
                return {
                    ReviewArtifactSuggestion: {
                        Success: true,
                        Status: 'Accepted',
                        VersionSaved: true,
                        VersionSaveError: null,
                        VersionID: 'ver-icf-2',
                        VersionNumber: 2,
                        ReviewedAt: '2026-12-28T12:00:00.000Z',
                    },
                };
            },
        });
        const res = await service.ReviewArtifactSuggestion('art-icf-diag-1', 'sugg-icf-1', 'accept', {
            ExpectedRevisionHash: 'hash-123',
            ReviewComment: 'Approved by Claire Dubois.',
            ProviderOverride: provider,
        });
        expect(res).toEqual({
            HandledByServer: true,
            Success: true,
            Status: 'Accepted',
            ErrorCode: undefined,
            ErrorMessage: undefined,
            VersionSaved: true,
            VersionSaveError: undefined,
            VersionID: 'ver-icf-2',
            VersionNumber: 2,
            ReviewedAt: '2026-12-28T12:00:00.000Z',
        });

        // Surfaces VersionSaved=false and VersionSaveError when review applies but version save fails (Cycle 3 Repair F-3)
        const failSaveProvider = Object.assign(Object.create(null) as IMetadataProvider, {
            ExecuteGQL: async () => ({
                ReviewArtifactSuggestion: {
                    Success: true,
                    Status: 'Accepted',
                    VersionSaved: false,
                    VersionSaveError: 'Compaction lease is currently held by another server instance.',
                    VersionID: null,
                    VersionNumber: null,
                    ErrorMessage: 'Compaction lease is currently held by another server instance.',
                    ReviewedAt: '2026-12-28T12:05:00.000Z',
                },
            }),
        });
        const failSaveRes = await service.ReviewArtifactSuggestion('art-icf-diag-1', 'sugg-icf-2', 'accept', {
            ProviderOverride: failSaveProvider,
        });
        expect(failSaveRes.Success).toBe(true);
        expect(failSaveRes.Status).toBe('Accepted');
        expect(failSaveRes.VersionSaved).toBe(false);
        expect(failSaveRes.VersionSaveError).toMatch(/compaction lease/i);
        expect(failSaveRes.VersionID).toBeUndefined();
        expect(calls).toHaveLength(1);
        expect(calls[0]!.query).toBe(REVIEW_ARTIFACT_SUGGESTION_MUTATION);
        expect(calls[0]!.variables).toMatchObject({
            artifactId: 'art-icf-diag-1',
            suggestionId: 'sugg-icf-1',
            decision: 'accept',
            expectedRevisionHash: 'hash-123',
            reviewComment: 'Approved by Claire Dubois.',
        });
    });

    it('invokes server ProposeArtifactSuggestion GraphQL mutation with serialized anchor and operations (PR1-M04 F-1)', async () => {
        const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
        const provider = Object.assign(Object.create(null) as IMetadataProvider, {
            ExecuteGQL: async (query: string, variables?: Record<string, unknown>) => {
                calls.push({ query, variables });
                return {
                    ProposeArtifactSuggestion: {
                        Success: true,
                        SuggestionID: 'sugg-icf-prop-1',
                        ErrorCode: null,
                        ErrorMessage: null,
                        VersionID: 'ver-icf-1',
                        VersionNumber: 1,
                    },
                };
            },
        });
        const ops = [
            {
                Kind: 'delete-node' as const,
                NodeID: 'node-old',
                CascadeEdges: true,
            },
        ];
        const res = await service.ProposeArtifactSuggestion(
            'art-icf-diag-1',
            {
                SuggestionID: 'sugg-icf-prop-1',
                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'node-old' },
                OriginalSlice: 'Remove obsolete step',
                ProposedReplacement: JSON.stringify(ops),
                Rationale: 'Streamline ICF approval flow',
                ExpectedRevisionHash: 'rev-hash-1',
                Operations: ops,
            },
            { ProviderOverride: provider },
        );
        expect(res).toEqual({
            HandledByServer: true,
            Success: true,
            SuggestionID: 'sugg-icf-prop-1',
            ErrorCode: undefined,
            ErrorMessage: undefined,
            VersionID: 'ver-icf-1',
            VersionNumber: 1,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.query).toBe(PROPOSE_ARTIFACT_SUGGESTION_MUTATION);
        expect(calls[0]!.variables).toMatchObject({
            artifactId: 'art-icf-diag-1',
            suggestionId: 'sugg-icf-prop-1',
            originalSlice: 'Remove obsolete step',
            proposedReplacement: JSON.stringify(ops),
            rationale: 'Streamline ICF approval flow',
            expectedRevisionHash: 'rev-hash-1',
            operationsJson: JSON.stringify(ops),
        });
        expect(JSON.parse(String(calls[0]!.variables?.['anchorJson']))).toEqual({
            domain: 'diagram',
            pageId: 'page-1',
            kind: 'node',
            elementId: 'node-old',
        });

        // Non-GraphQL provider fails closed with HandledByServer=false
        const noGqlRes = await service.ProposeArtifactSuggestion(
            'art-icf-diag-1',
            { ProposedReplacement: JSON.stringify(ops) },
            { ProviderOverride: Object.create(null) as IMetadataProvider },
        );
        expect(noGqlRes.HandledByServer).toBe(false);
        expect(noGqlRes.Success).toBe(false);
    });

    it('commits exactly ONE Yjs update per gesture, excludes signals/repair from selective undo, and restores hidden edges before compaction', () => {
        const session = service.CreateSession(
            'art-icf-diag-2', ExportDiagramToJson(createIcfDiagram(), false),
            { id: 'u-claire', name: 'Claire Dubois' }, true, false, 'diagram',
        );
        expect(session.RoomKind).toBe('diagram');
        expect(session.YDoc.getText('content').length).toBe(0);

        const controller = new DiagramSessionController(session);
        const updates: Uint8Array[] = [];
        session.YDoc.on('update', (u) => updates.push(u));

        // Gesture 1: move both nodes and rename title -> exactly ONE Yjs update
        const moved = createIcfDiagram('ICF Cup Judging Flow — Revised');
        moved.Nodes[0].Position = { X: 160, Y: 80 };
        moved.Nodes[1].Position = { X: 160, Y: 240 };
        expect(controller.CommitGesture(moved)).toBe(true);
        expect(updates).toHaveLength(1);

        // Server writes protected comments invalidation, suggestions, meta, and server-repair origins
        const invalidations: Array<{ ThreadKey: string; Revision: string }> = [];
        const invSub = session.CommentsInvalidated$.subscribe((sig) => invalidations.push(sig));
        session.YDoc.transact(() => {
            session.YDoc.getMap<string>(DIAGRAM_COMMENTS_SIGNAL_ROOT).set('thread-icf-9', 'rev-3');
            session.YDoc.getMap<string>('suggestions').set('sugg-icf-9', JSON.stringify({ SuggestionID: 'sugg-icf-9', Status: 'Pending' }));
            session.YDoc.getMap('meta').set('versionNumber', 2);
        }, 'server-comment-signal');
        session.YDoc.transact(() => {
            session.YDoc.getMap<unknown>('diagramMeta').set('Description', 'Server repair metadata touch');
        }, 'server-repair');
        expect(invalidations).toEqual([{ ThreadKey: 'thread-icf-9', Revision: 'rev-3' }]);

        // Client cannot directly mutate server-owned suggestions in Diagram rooms
        session.SetSharedSuggestionRaw('sugg-client-spoof', '{}');
        expect(session.YDoc.getMap<string>('suggestions').has('sugg-client-spoof')).toBe(false);

        // Selective Undo reverts ONLY local gesture 1; preserves comments, suggestions, meta, and server-repair
        expect(controller.Undo()).toBe(true);
        const afterUndo = controller.ReadMaterialized()!.Document;
        expect(afterUndo.Title).toBe('ICF Cup Judging Flow');
        expect(afterUndo.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 100, Y: 40 });
        expect(session.YDoc.getMap<string>(DIAGRAM_COMMENTS_SIGNAL_ROOT).get('thread-icf-9')).toBe('rev-3');
        expect(session.YDoc.getMap<string>('suggestions').has('sugg-icf-9')).toBe(true);
        expect(session.YDoc.getMap('meta').get('versionNumber')).toBe(2);
        expect(controller.Redo()).toBe(true);
        expect(controller.ReadMaterialized()!.Document.Title).toBe('ICF Cup Judging Flow — Revised');

        // Local node deletion hides incident edge via pure read-time repair; undo BEFORE compaction restores both node and hidden edge!
        session.StopUndoCapture();
        session.YDoc.transact(() => { session.YDoc.getMap('nodes').delete('n-intake'); }, 'local');
        session.StopUndoCapture();
        expect(controller.ReadMaterialized()!.Document.Edges).toHaveLength(0);
        expect(session.YDoc.getMap('edges').size).toBe(1);
        expect(controller.Undo()).toBe(true);
        expect(controller.ReadMaterialized()!.Document.Edges).toHaveLength(1);

        invSub.unsubscribe();
        controller.Dispose();
        session.Destroy();
    });

    it('rebinds all 7 Diagram maps on structured room-reset and keeps pure read-time repair non-mutating', () => {
        const session = service.CreateSession(
            'art-icf-diag-3', ExportDiagramToJson(createIcfDiagram(), false),
            { id: 'u-claire', name: 'Claire Dubois' }, true, false, 'diagram',
        );
        const oldDoc = session.YDoc;
        const resetDoc = new Y.Doc();
        PopulateDiagramCrdt(resetDoc, createIcfDiagram('ICF Cup Reset Baseline'), { Origin: 'seed' });
        const bytes = Y.encodeStateAsUpdate(resetDoc);
        resetDoc.destroy();
        const b64 = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

        session.ApplyRoomReset(b64);
        expect(session.YDoc).not.toBe(oldDoc);
        expect(session.YDoc.getText('content').length).toBe(0);
        expect(ImportDiagramFromJson(session.GetContent()).Title).toBe('ICF Cup Reset Baseline');

        const validDocBeforeBadReset = session.YDoc;
        session.ApplyRoomReset('not-valid-diagram-json!!!');
        expect(session.YDoc).toBe(validDocBeforeBadReset);
        expect(session.LiveSyncUnavailable).toBe(true);

        session.YDoc.transact(() => { session.YDoc.getMap('nodes').delete('n-intake'); }, 'remote');
        const svBeforeRead = Y.encodeStateVector(session.YDoc);
        const materialized = ReadDiagramFromCrdt(session.YDoc)!;
        expect(materialized.Document.Edges).toHaveLength(0);
        expect(materialized.NeedsCompactionCleanup).toBe(true);
        expect(Y.encodeStateVector(session.YDoc)).toEqual(svBeforeRead);
        expect(DIAGRAM_CONTENT_ROOT_NAMES).toEqual(['diagramMeta', 'pages', 'layers', 'nodes', 'edges', 'groups', 'annotations']);
        session.Destroy();
    });

    it('throttles ephemeral Awareness previews (<=16 KiB) without writing to Y.Doc and clears state on room switch', () => {
        const sessionA = service.CreateSession('art-icf-switch-a', ExportDiagramToJson(createIcfDiagram('Room A'), false), { id: 'u1', name: 'Claire Dubois' }, true, false, 'diagram');
        const sessionB = service.CreateSession('art-icf-switch-b', ExportDiagramToJson(createIcfDiagram('Room B'), false), { id: 'u1', name: 'Claire Dubois' }, true, false, 'diagram');
        const controller = new DiagramSessionController(sessionA);
        const svA = Y.encodeStateVector(sessionA.YDoc);

        expect(controller.PublishAwarenessPreview({ PageID: 'page-1', SelectedIDs: ['n-intake'], Cursor: { X: 120, Y: 90 } })).toBe(true);
        expect(sessionA.Awareness.getLocalState()?.['diagramPreview']).toBeDefined();
        expect(Y.encodeStateVector(sessionA.YDoc)).toEqual(svA);
        expect(controller.PublishAwarenessPreview({ PageID: 'page-1', SelectedIDs: ['x'.repeat(DIAGRAM_AWARENESS_MAX_BYTES + 100)] })).toBe(false);

        controller.AttachSession(sessionB);
        expect(sessionA.Awareness.getLocalState()?.['diagramPreview']).toBeNull();
        expect(controller.ReadMaterialized()?.Document.Title).toBe('Room B');
        controller.Dispose();
        sessionA.Destroy();
        sessionB.Destroy();
    });

    it('scopes Workflow selective undo strictly to the single workflowDraft root', () => {
        const draft = {
            SchemaVersion: 1, Kind: 'Flow', Revision: 1, Agent: { Name: 'ICF Board Motion' }, Base: {},
            StepsByID: { intake: { Name: 'Motion Intake', StepType: 'Human', StartingStep: true } },
            PathsByID: {}, TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {},
        };
        const wfSession = service.CreateSession('art-icf-wf-undo', JSON.stringify(draft), { id: 'u1', name: 'Claire Dubois' }, true, false, 'workflow');
        const updatedDraft = structuredClone(draft);
        updatedDraft.Agent.Name = 'ICF Board Motion Revised';
        updatedDraft.Revision = 2;
        wfSession.StopUndoCapture();
        wfSession.SetContent(JSON.stringify(updatedDraft));
        wfSession.StopUndoCapture();
        wfSession.YDoc.transact(() => {
            wfSession.YDoc.getMap<string>(DIAGRAM_COMMENTS_SIGNAL_ROOT).set('wf-thread-1', '1');
            wfSession.YDoc.getMap<string>('suggestions').set('wf-sugg-1', '{"SuggestionID":"wf-sugg-1"}');
        }, 'remote');

        expect(wfSession.Undo()).toBe(true);
        expect(JSON.parse(wfSession.GetContent()).Agent.Name).toBe('ICF Board Motion');
        expect(wfSession.YDoc.getMap<string>(DIAGRAM_COMMENTS_SIGNAL_ROOT).get('wf-thread-1')).toBe('1');
        expect(wfSession.YDoc.getMap<string>('suggestions').has('wf-sugg-1')).toBe(true);
        expect(wfSession.YDoc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).size).toBeGreaterThan(0);
        wfSession.Destroy();
    });

    it('preserves concurrent remote additions, renames, deletions, and retained orphan edges across CommitGesture (Repair F-3)', () => {
        // Sequence 1: A reads document at drag start -> B adds node 'n-awards' and renames 'n-jury' -> A drops 'n-intake'
        const sessionA = service.CreateSession(
            'art-icf-f3-seq1',
            ExportDiagramToJson(createIcfDiagram(), false),
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
            'diagram',
        );
        const controllerA = new DiagramSessionController(sessionA);
        const docB = new Y.Doc();
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(sessionA.YDoc));

        const startDoc = controllerA.ReadMaterialized()!.Document;

        // B adds node 'n-awards' and renames 'n-jury'
        docB.transact(() => {
            const nodesB = docB.getMap<Y.Map<unknown>>('nodes');
            const newNode = new Y.Map<unknown>();
            newNode.set('ID', 'n-awards');
            newNode.set('Kind', 'process');
            newNode.set('Label', 'ICF Awards Ceremony');
            newNode.set('Position', { X: 360, Y: 180 });
            newNode.set('Size', { Width: 200, Height: 60 });
            newNode.set('Ports', []);
            newNode.set('PageID', 'page-1');
            newNode.set('LayerID', 'layer-1');
            nodesB.set('n-awards', newNode);
            nodesB.get('n-jury')!.set('Label', 'Jury Review — Finalized by Peer');
            // Also add an annotation when baseline had zero annotations (`Annotations === undefined`)
            const newAnn = new Y.Map<unknown>();
            newAnn.set('ID', 'ann-peer-note');
            newAnn.set('Kind', 'sticky');
            newAnn.set('Text', 'Verify ICF cold-chain logs');
            newAnn.set('Position', { X: 40, Y: 220 });
            newAnn.set('Size', { Width: 180, Height: 80 });
            newAnn.set('PageID', 'page-1');
            newAnn.set('LayerID', 'layer-1');
            docB.getMap<Y.Map<unknown>>('annotations').set('ann-peer-note', newAnn);
        }, 'local');
        Y.applyUpdate(sessionA.YDoc, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(sessionA.YDoc)), 'remote');

        // A commits drag of n-intake from stale startDoc (both explicit baseline and automatic cached baseline)
        const movedDoc = CloneDiagramValue(startDoc);
        movedDoc.Nodes.find((n) => n.ID === 'n-intake')!.Position = { X: 260, Y: 95 };
        const updates: Uint8Array[] = [];
        sessionA.YDoc.on('update', (u) => updates.push(u));
        expect(controllerA.CommitGesture(movedDoc, startDoc)).toBe(true);
        expect(updates).toHaveLength(1);

        // Sync back to B and assert convergence on both peers (including peer's newly added annotation)
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(sessionA.YDoc, Y.encodeStateVector(docB)), 'remote');
        for (const converged of [controllerA.ReadMaterialized()!.Document, ReadDiagramFromCrdt(docB)!.Document]) {
            expect(converged.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 260, Y: 95 });
            expect(converged.Nodes.find((n) => n.ID === 'n-awards')?.Label).toBe('ICF Awards Ceremony');
            expect(converged.Nodes.find((n) => n.ID === 'n-jury')?.Label).toBe('Jury Review — Finalized by Peer');
            expect(converged.Annotations?.find((a) => a.ID === 'ann-peer-note')?.Text).toBe('Verify ICF cold-chain logs');
        }

        // Also test 1-arg CommitGesture (using cached ReadMaterialized baseline) when B deletes an unrelated node while A drags
        const startDoc2 = controllerA.ReadMaterialized()!.Document;
        docB.transact(() => { docB.getMap('nodes').delete('n-awards'); }, 'local');
        Y.applyUpdate(sessionA.YDoc, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(sessionA.YDoc)), 'remote');
        const movedDoc2 = CloneDiagramValue(startDoc2);
        movedDoc2.Nodes.find((n) => n.ID === 'n-intake')!.Position = { X: 310, Y: 115 };
        expect(controllerA.CommitGesture(movedDoc2)).toBe(true);
        expect(controllerA.ReadMaterialized()!.Document.Nodes.find((n) => n.ID === 'n-awards')).toBeUndefined();
        expect(controllerA.ReadMaterialized()!.Document.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 310, Y: 115 });

        controllerA.Dispose();
        sessionA.Destroy();
        docB.destroy();

        // Sequence 2: B deletes node 'n-jury' (hiding edge 'e-1') -> A commits unrelated label edit on 'n-third' -> raw edge 'e-1' is preserved -> B undoes restoring both 'n-jury' AND 'e-1'!
        const threeNodeDoc = createIcfDiagram();
        threeNodeDoc.Nodes.push({
            ID: 'n-third',
            Kind: 'process',
            Label: 'Archival',
            Position: { X: 340, Y: 40 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        const sessionPeerA = service.CreateSession('art-icf-f3-seq2-a', ExportDiagramToJson(threeNodeDoc, false), { id: 'u-a', name: 'Claire Dubois' }, true, false, 'diagram');
        const sessionPeerB = service.CreateSession('art-icf-f3-seq2-b', ExportDiagramToJson(threeNodeDoc, false), { id: 'u-b', name: 'ICF Peer' }, true, false, 'diagram');
        // Synchronize B to A's seeded document so both share exact initial clocks
        sessionPeerB.ApplyRoomReset(btoa(Array.from(Y.encodeStateAsUpdate(sessionPeerA.YDoc), (b) => String.fromCharCode(b)).join('')));
        const ctrlA = new DiagramSessionController(sessionPeerA);

        // B deletes 'n-jury' locally (edges map retains raw 'e-1')
        sessionPeerB.StopUndoCapture();
        sessionPeerB.YDoc.transact(() => { sessionPeerB.YDoc.getMap('nodes').delete('n-jury'); }, 'local');
        sessionPeerB.StopUndoCapture();
        Y.applyUpdate(sessionPeerA.YDoc, Y.encodeStateAsUpdate(sessionPeerB.YDoc, Y.encodeStateVector(sessionPeerA.YDoc)), 'remote');

        // A sees 'e-1' suppressed in materialized doc, but raw 'e-1' is still in Y.Map('edges')
        const materializedAtA = ctrlA.ReadMaterialized()!.Document;
        expect(materializedAtA.Edges).toHaveLength(0);
        expect(sessionPeerA.YDoc.getMap('edges').has('e-1')).toBe(true);

        // A edits unrelated node 'n-third' from materialized doc and commits gesture
        const editedAtA = CloneDiagramValue(materializedAtA);
        editedAtA.Nodes.find((n) => n.ID === 'n-third')!.Label = 'Archival — Verified';
        expect(ctrlA.CommitGesture(editedAtA, materializedAtA)).toBe(true);
        expect(sessionPeerA.YDoc.getMap('edges').has('e-1')).toBe(true);

        // Sync A's edit to B, then B undoes deleting 'n-jury'
        Y.applyUpdate(sessionPeerB.YDoc, Y.encodeStateAsUpdate(sessionPeerA.YDoc, Y.encodeStateVector(sessionPeerB.YDoc)), 'remote');
        expect(sessionPeerB.Undo()).toBe(true);
        Y.applyUpdate(sessionPeerA.YDoc, Y.encodeStateAsUpdate(sessionPeerB.YDoc, Y.encodeStateVector(sessionPeerA.YDoc)), 'remote');

        const restoredAtA = ctrlA.ReadMaterialized()!.Document;
        expect(restoredAtA.Nodes.find((n) => n.ID === 'n-jury')).toBeDefined();
        expect(restoredAtA.Edges.find((e) => e.ID === 'e-1')).toBeDefined();
        expect(restoredAtA.Nodes.find((n) => n.ID === 'n-third')?.Label).toBe('Archival — Verified');

        ctrlA.Dispose();
        sessionPeerA.Destroy();
        sessionPeerB.Destroy();
    });

    it('restores complete row fields (Position, Label, Size) when undoing a delete after concurrent peer edits in Diagram session (Repair F-2)', () => {
        const edits: Array<{ name: string; peerEdit: (m: Y.Map<unknown>) => void; verify: (n: DiagramDocument['Nodes'][number]) => void }> = [
            {
                name: 'Position',
                peerEdit: (m) => m.set('Position', { X: 500, Y: 300 }),
                verify: (n) => expect(n.Position).toEqual({ X: 100, Y: 40 }),
            },
            {
                name: 'Label',
                peerEdit: (m) => m.set('Label', 'Peer Renamed Intake'),
                verify: (n) => expect(n.Label).toBe('Flight Intake'),
            },
            {
                name: 'Size',
                peerEdit: (m) => m.set('Size', { Width: 340, Height: 90 }),
                verify: (n) => expect(n.Size).toEqual({ Width: 180, Height: 60 }),
            },
        ];

        for (const tc of edits) {
            const sessionA = service.CreateSession(
                `art-icf-f2-${tc.name}`,
                ExportDiagramToJson(createIcfDiagram(), false),
                { id: 'u-a', name: 'Claire Dubois' },
                true,
                false,
                'diagram',
            );
            const peerB = new Y.Doc();
            Y.applyUpdate(peerB, Y.encodeStateAsUpdate(sessionA.YDoc));

            // Peer B edits node 'n-intake'
            peerB.transact(() => {
                tc.peerEdit(peerB.getMap<Y.Map<unknown>>('nodes').get('n-intake')!);
            }, 'local');
            const bDelta = Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(sessionA.YDoc));

            // A deletes 'n-intake' before seeing B's edit
            sessionA.StopUndoCapture();
            sessionA.YDoc.transact(() => { sessionA.YDoc.getMap('nodes').delete('n-intake'); }, 'local');
            sessionA.StopUndoCapture();

            // A receives B's edit, then undoes
            Y.applyUpdate(sessionA.YDoc, bDelta, 'remote');
            expect(sessionA.Undo()).toBe(true);

            const restoredMap = sessionA.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake')!;
            expect(restoredMap.has('Position')).toBe(true);
            expect(restoredMap.has('Label')).toBe(true);
            expect(restoredMap.has('Size')).toBe(true);
            const materialized = ReadDiagramFromCrdt(sessionA.YDoc)!;
            const restoredNode = materialized.Document.Nodes.find((n) => n.ID === 'n-intake')!;
            tc.verify(restoredNode);

            // Redo deletes the restored node cleanly; second undo restores it complete again
            expect(sessionA.Redo()).toBe(true);
            expect(sessionA.YDoc.getMap('nodes').has('n-intake')).toBe(false);
            expect(sessionA.Undo()).toBe(true);
            expect(sessionA.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake')?.has(tc.name)).toBe(true);

            peerB.destroy();
            sessionA.Destroy();
        }

        // Merged-capture-window case: two rapid local deletes within 500ms captureTimeout merge via stack-item-updated
        const sessionMerged = service.CreateSession(
            'art-icf-f2-merged',
            ExportDiagramToJson(createIcfDiagram(), false),
            { id: 'u-a', name: 'Claire Dubois' },
            true,
            false,
            'diagram',
        );
        const peerMerged = new Y.Doc();
        Y.applyUpdate(peerMerged, Y.encodeStateAsUpdate(sessionMerged.YDoc));
        peerMerged.transact(() => {
            peerMerged.getMap<Y.Map<unknown>>('nodes').get('n-intake')!.set('Position', { X: 510, Y: 310 });
            peerMerged.getMap<Y.Map<unknown>>('nodes').get('n-jury')!.set('Label', 'Peer Updated Jury');
        }, 'local');
        const mergedPeerDelta = Y.encodeStateAsUpdate(peerMerged, Y.encodeStateVector(sessionMerged.YDoc));

        // Two rapid local deletes WITHOUT StopUndoCapture() between them -> merged into one undo item via stack-item-updated
        sessionMerged.StopUndoCapture();
        sessionMerged.YDoc.transact(() => { sessionMerged.YDoc.getMap('nodes').delete('n-intake'); }, 'local');
        sessionMerged.YDoc.transact(() => { sessionMerged.YDoc.getMap('nodes').delete('n-jury'); }, 'local');
        sessionMerged.StopUndoCapture();

        Y.applyUpdate(sessionMerged.YDoc, mergedPeerDelta, 'remote');
        expect(sessionMerged.Undo()).toBe(true);
        const restoredIntake = sessionMerged.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake');
        const restoredJury = sessionMerged.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-jury');
        expect(restoredIntake?.has('Position')).toBe(true);
        expect(restoredJury?.has('Label')).toBe(true);
        const mergedMat = ReadDiagramFromCrdt(sessionMerged.YDoc)!;
        expect(mergedMat.Document.Nodes.find((n) => n.ID === 'n-intake')?.Position).toEqual({ X: 100, Y: 40 });
        expect(mergedMat.Document.Nodes.find((n) => n.ID === 'n-jury')?.Label).toBe('Jury Review');

        peerMerged.destroy();
        sessionMerged.Destroy();
    });

    it('never writes deck, workbook, or workflow roots in a trusted text session even when SetContent, seedDocument, or ApplyRoomReset receives structured JSON (Cycle 3 Repair F-4)', () => {
        const deckShapedJson = JSON.stringify({
            Title: 'ICF Cheese Judging Deck',
            AspectRatio: '16:9',
            Slides: [{ SlideID: 'slide-1', SlideNumber: 1, Layout: 'title', Title: 'ICF Overview', Regions: [] }],
        });
        const workbookShapedJson = JSON.stringify({
            Title: 'ICF Scoring Workbook',
            Worksheets: [{ SheetID: 'sheet-1', Name: 'Scores', Columns: [{ ColumnID: 'c1', Header: 'Judge' }], Rows: [] }],
        });
        const workflowShapedJson = JSON.stringify({
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Tasting Workflow' },
            Base: {},
            StepsByID: { s1: { Name: 'Intake', StepType: 'Human', StartingStep: true } },
            PathsByID: {},
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
        });

        const foreignStructuredRoots = [
            'deckMeta',
            'slidesById',
            'slideOrder',
            'workbookMeta',
            'worksheetsById',
            'sheetOrder',
            'sheetCellsByCoord',
            WORKFLOW_DRAFT_MAP,
            ...DIAGRAM_CONTENT_ROOT_NAMES,
        ];

        const assertNoForeignRoots = (doc: Y.Doc): void => {
            for (const root of foreignStructuredRoots) {
                const shared = doc.share.get(root);
                if (!shared) continue;
                const populated =
                    shared instanceof Y.Map
                        ? shared.size > 0
                        : shared instanceof Y.Array || shared instanceof Y.Text
                          ? shared.length > 0
                          : false;
                expect(populated, `Foreign root '${root}' must never be populated in a text room`).toBe(false);
            }
        };

        // 1. Session starts without explicit roomKind, then receives server-negotiated roomKind='text' via ApplyNegotiatedCapabilities
        const negotiatedSession = service.CreateSession(
            'art-icf-text-negotiated',
            '# Initial Markdown',
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
        );
        negotiatedSession.ApplyNegotiatedCapabilities('text', {
            RoomKind: 'text',
            ProtocolVersion: 2,
            StructuredRoots: false,
            ServerOwnedReview: false,
            WorkflowVisualsWritable: false,
        });

        negotiatedSession.SetContent(deckShapedJson);
        expect(negotiatedSession.RoomKind).toBe('text');
        expect(negotiatedSession.GetContent()).toBe(deckShapedJson);
        assertNoForeignRoots(negotiatedSession.YDoc);

        negotiatedSession.SetContent(workbookShapedJson);
        expect(negotiatedSession.RoomKind).toBe('text');
        expect(negotiatedSession.GetContent()).toBe(workbookShapedJson);
        assertNoForeignRoots(negotiatedSession.YDoc);

        negotiatedSession.SetContent(workflowShapedJson);
        expect(negotiatedSession.RoomKind).toBe('text');
        expect(negotiatedSession.GetContent()).toBe(workflowShapedJson);
        assertNoForeignRoots(negotiatedSession.YDoc);

        // Room reset with deck-shaped and workflow-shaped JSON also stays strictly in Y.Text('content')
        negotiatedSession.ApplyRoomReset(deckShapedJson);
        expect(negotiatedSession.RoomKind).toBe('text');
        expect(negotiatedSession.GetContent()).toBe(deckShapedJson);
        assertNoForeignRoots(negotiatedSession.YDoc);

        negotiatedSession.ApplyRoomReset(workflowShapedJson);
        expect(negotiatedSession.RoomKind).toBe('text');
        expect(negotiatedSession.GetContent()).toBe(workflowShapedJson);
        assertNoForeignRoots(negotiatedSession.YDoc);

        // 2. Session seeded directly with deck-shaped JSON when explicit roomKind='text'
        const seededTextSession = service.CreateSession(
            'art-icf-text-seeded',
            deckShapedJson,
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
            'text',
        );
        expect(seededTextSession.RoomKind).toBe('text');
        expect(seededTextSession.GetContent()).toBe(deckShapedJson);
        assertNoForeignRoots(seededTextSession.YDoc);

        negotiatedSession.Destroy();
        seededTextSession.Destroy();
    });

    it('recovers cleanly from ApplyRoomReset and binary sync frames when the local Diagram CRDT cannot be reconstructed, preserving offline edits as a conflict draft (Cycle 4 Repair F-3)', () => {
        const toBase64 = (bytes: Uint8Array): string =>
            btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
        const encodeControlFrame = (payload: Record<string, unknown>): Uint8Array => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, COLLAB_MSG_CONTROL);
            encoding.writeVarString(enc, JSON.stringify(payload));
            return encoding.toUint8Array(enc);
        };
        const encodeSyncStep2Frame = (doc: Y.Doc, targetStateVector?: Uint8Array): Uint8Array => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, COLLAB_MSG_SYNC);
            syncProtocol.writeSyncStep2(enc, doc, targetStateVector);
            return encoding.toUint8Array(enc);
        };

        // 1. Offline valid local edit -> corrupt/conflicting peer update via ApplyBinaryFrame -> room-reset -> readable recovered doc + preserved conflict draft
        const initialDiagram = createIcfDiagram('ICF Initial Baseline');
        const session = service.CreateSession(
            'art-icf-f3-recovery',
            ExportDiagramToJson(initialDiagram, false),
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
            'diagram',
        );
        const conflicts: Array<CollaborationResetConflictDraft | null> = [];
        const sub = session.RoomResetConflict$.subscribe((c) => conflicts.push(c));

        // Commit a valid offline local edit (hasUnsentLocalEdits=true, lastValidLocalContent recorded)
        const offlineDoc = CloneDiagramValue(initialDiagram);
        offlineDoc.Nodes.push({
            ID: 'n-offline-step',
            Kind: 'process',
            Label: 'Claire Offline Step',
            Position: { X: 320, Y: 40 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        expect(session.CommitDiagramDocument(offlineDoc, initialDiagram)).toBe(true);

        // Peer sends an unrepairable corrupt update (Kind='card' with no Card payload -> ExportDiagramToJson fails)
        const corruptPeer = new Y.Doc();
        Y.applyUpdate(corruptPeer, Y.encodeStateAsUpdate(session.YDoc));
        corruptPeer.transact(() => {
            const target = corruptPeer.getMap<Y.Map<unknown>>('nodes').get('n-jury')!;
            target.set('Kind', 'invalid-corrupt-kind');
        }, 'local');
        const corruptDelta = Y.encodeStateAsUpdate(corruptPeer, Y.encodeStateVector(session.YDoc));

        // Neither doc 'update' handler nor ApplyBinaryFrame (update or syncStep2) may throw
        const sessionSvBeforeCorrupt = Y.encodeStateVector(session.YDoc);
        expect(() => session.ApplyBinaryFrame(EncodeYjsUpdateFrame(corruptDelta))).not.toThrow();
        expect(() => session.ApplyBinaryFrame(encodeSyncStep2Frame(corruptPeer, sessionSvBeforeCorrupt))).not.toThrow();
        expect(ReconstructDiagramJsonFromCrdt(session.YDoc)).toBeNull();

        // Server sends room-reset carrying a clean recovery snapshot
        const serverRecovery = createIcfDiagram('ICF Server Recovery Snapshot');
        const serverDoc = new Y.Doc();
        PopulateDiagramCrdt(serverDoc, serverRecovery, { Origin: 'seed' });
        const resetB64 = toBase64(Y.encodeStateAsUpdate(serverDoc));

        const corruptDocRef = session.YDoc;
        const destroySpy = vi.spyOn(corruptDocRef, 'destroy');
        expect(() => session.ApplyRoomReset(resetB64)).not.toThrow();
        expect(destroySpy).toHaveBeenCalledTimes(1);
        expect(session.YDoc).not.toBe(corruptDocRef);

        // Recovered document is readable and matches the server baseline
        const recovered = ImportDiagramFromJson(session.GetContent());
        expect(recovered.Title).toBe('ICF Server Recovery Snapshot');
        expect(ReconstructDiagramJsonFromCrdt(session.YDoc)).not.toBeNull();

        // Offline local draft was preserved with a surfaced conflict rather than silently discarded
        expect(session.PendingResetConflictDraft).not.toBeNull();
        expect(session.PendingResetConflictDraft?.RecoveryFallbackReason).toBeTruthy();
        expect(ImportDiagramFromJson(session.PendingResetConflictDraft!.LocalDraft).Nodes.some((n) => n.ID === 'n-offline-step')).toBe(true);
        expect(conflicts.some((c) => c !== null && c.LocalDraft.includes('n-offline-step'))).toBe(true);

        // Applying the recovered conflict draft restores the user's offline edit cleanly
        expect(session.ApplyResetConflictDraft()).toBe(true);
        expect(ImportDiagramFromJson(session.GetContent()).Nodes.some((n) => n.ID === 'n-offline-step')).toBe(true);
        expect(session.PendingResetConflictDraft).toBeNull();

        // A second room-reset also works cleanly
        const secondRecovery = createIcfDiagram('ICF Second Reset Baseline');
        const secondServerDoc = new Y.Doc();
        PopulateDiagramCrdt(secondServerDoc, secondRecovery, { Origin: 'seed' });
        expect(() => session.ApplyRoomReset(toBase64(Y.encodeStateAsUpdate(secondServerDoc)))).not.toThrow();
        expect(ImportDiagramFromJson(session.GetContent()).Title).toBe('ICF Second Reset Baseline');

        sub.unsubscribe();
        corruptPeer.destroy();
        serverDoc.destroy();
        secondServerDoc.destroy();
        session.Destroy();

        // 2. Direct corrupt local mutation (no prior valid local snapshot) + readonly-rejected + room-reset preserves raw CRDT rows
        const rawSession = service.CreateSession(
            'art-icf-f3-raw-fallback',
            ExportDiagramToJson(initialDiagram, false),
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
            'diagram',
        );
        const rawConflicts: Array<CollaborationResetConflictDraft | null> = [];
        const rawSub = rawSession.RoomResetConflict$.subscribe((c) => rawConflicts.push(c));

        expect(() => {
            rawSession.YDoc.transact(() => {
                const row = rawSession.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake')!;
                row.set('Label', 'Unsent Raw Draft Label');
                row.set('Kind', 'invalid-corrupt-kind');
            }, 'local');
        }).not.toThrow();
        expect(ReconstructDiagramJsonFromCrdt(rawSession.YDoc)).toBeNull();

        const cleanResetDoc = new Y.Doc();
        PopulateDiagramCrdt(cleanResetDoc, createIcfDiagram('ICF Clean Post-Rejection Baseline'), { Origin: 'seed' });
        const cleanResetB64 = toBase64(Y.encodeStateAsUpdate(cleanResetDoc));

        // Deliver readonly-rejected immediately followed by room-reset control frame
        expect(() => rawSession.ApplyBinaryFrame(encodeControlFrame({ action: 'readonly-rejected' }))).not.toThrow();
        expect(() => rawSession.ApplyBinaryFrame(encodeControlFrame({ action: 'room-reset', payload: cleanResetB64 }))).not.toThrow();

        expect(ImportDiagramFromJson(rawSession.GetContent()).Title).toBe('ICF Clean Post-Rejection Baseline');
        expect(rawSession.PendingResetConflictDraft).not.toBeNull();
        expect(rawSession.PendingResetConflictDraft?.LocalDraft).toContain('Unsent Raw Draft Label');
        expect(rawSession.PendingResetConflictDraft?.RecoveryFallbackReason).toBeTruthy();
        expect(rawConflicts.some((c) => c?.LocalDraft.includes('Unsent Raw Draft Label'))).toBe(true);

        // 3. Even if GetContent() itself throws unexpectedly, update / ApplyBinaryFrame / ApplyRoomReset stay non-throwing
        const throwingSession = service.CreateSession(
            'art-icf-f3-throw-guard',
            ExportDiagramToJson(initialDiagram, false),
            { id: 'u-claire', name: 'Claire Dubois' },
            true,
            false,
            'diagram',
        );
        const edited = CloneDiagramValue(initialDiagram);
        edited.Nodes[0].Label = 'Pre-Throw Offline Edit';
        throwingSession.CommitDiagramDocument(edited, initialDiagram);

        const getContentSpy = vi.spyOn(throwingSession, 'GetContent').mockImplementation(() => {
            throw new Error('Simulated GetContent failure');
        });
        const peerOk = new Y.Doc();
        PopulateDiagramCrdt(peerOk, createIcfDiagram('ICF Peer Sync'), { Origin: 'seed' });
        expect(() => throwingSession.ApplyBinaryFrame(EncodeYjsUpdateFrame(Y.encodeStateAsUpdate(peerOk)))).not.toThrow();
        expect(() => throwingSession.ApplyRoomReset(cleanResetB64)).not.toThrow();
        expect(throwingSession.PendingResetConflictDraft?.LocalDraft).toContain('Pre-Throw Offline Edit');

        getContentSpy.mockRestore();
        expect(ImportDiagramFromJson(throwingSession.GetContent()).Title).toBe('ICF Clean Post-Rejection Baseline');

        rawSub.unsubscribe();
        cleanResetDoc.destroy();
        peerOk.destroy();
        rawSession.Destroy();
        throwingSession.Destroy();
    });

    it('preserves complete Diagram rows across create/undo/redo and delete/undo/redo/undo with concurrent peer edits in two-client DocumentCollaborationSession (Repair F-1)', () => {
        const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
        const syncSessions = (a: DocumentCollaborationSession, b: DocumentCollaborationSession): void => {
            const deltaAtoB = Y.encodeStateAsUpdate(a.YDoc, Y.encodeStateVector(b.YDoc));
            const deltaBtoA = Y.encodeStateAsUpdate(b.YDoc, Y.encodeStateVector(a.YDoc));
            Y.applyUpdate(b.YDoc, deltaAtoB, 'remote');
            Y.applyUpdate(a.YDoc, deltaBtoA, 'remote');
        };

        const createPair = (tag: string) => {
            const base = createIcfDiagram();
            base.Nodes.push({
                ID: 'n-awards',
                Kind: 'process',
                Label: 'Awards Ceremony',
                Position: { X: 360, Y: 40 },
                Size: { Width: 180, Height: 60 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-1',
            });
            const sessionA = service.CreateSession(
                `art-icf-f1-a-${tag}`,
                ExportDiagramToJson(base, false),
                { id: 'u-claire', name: 'Claire Dubois' },
                true,
                false,
                'diagram',
            );
            const sessionB = service.CreateSession(
                `art-icf-f1-b-${tag}`,
                ExportDiagramToJson(base, false),
                { id: 'u-peer', name: 'ICF Peer' },
                true,
                false,
                'diagram',
            );
            sessionB.ApplyRoomReset(toBase64(Y.encodeStateAsUpdate(sessionA.YDoc)));
            const ctrlA = new DiagramSessionController(sessionA);
            const ctrlB = new DiagramSessionController(sessionB);
            const cleanup = (): void => {
                ctrlA.Dispose();
                ctrlB.Dispose();
                sessionA.Destroy();
                sessionB.Destroy();
            };
            return { sessionA, sessionB, ctrlA, ctrlB, cleanup };
        };

        // 1. Create node + edge via CommitGesture -> sync -> A.Undo() while B concurrently edits Position/Size/Label & edge TargetNodeID -> sync -> A.Redo() -> sync
        {
            const { sessionA, sessionB, ctrlA, ctrlB, cleanup } = createPair('create-undo-redo');
            const start = ctrlA.ReadMaterialized()!.Document;
            const withNew = CloneDiagramValue(start);
            withNew.Nodes.push({
                ID: 'n-cellar',
                Kind: 'process',
                Label: 'Cellar Inspection',
                Position: { X: 400, Y: 300 },
                Size: { Width: 200, Height: 75 },
                Ports: [],
                PageID: 'page-1',
                LayerID: 'layer-1',
            });
            withNew.Edges.push({
                ID: 'e-cellar',
                SourceNodeID: 'n-intake',
                TargetNodeID: 'n-cellar',
                Label: 'To Cellar',
                PageID: 'page-1',
                LayerID: 'layer-1',
            });
            sessionA.StopUndoCapture();
            expect(ctrlA.CommitGesture(withNew, start)).toBe(true);
            sessionA.StopUndoCapture();
            syncSessions(sessionA, sessionB);

            // A undoes creation while B concurrently moves/resizes/renames n-cellar and retargets e-cellar
            expect(sessionA.Undo()).toBe(true);
            sessionB.YDoc.transact(() => {
                const nodeRow = sessionB.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-cellar')!;
                nodeRow.set('Position', { X: 777, Y: 555 });
                nodeRow.set('Size', { Width: 350, Height: 140 });
                nodeRow.set('Label', 'Peer Cellar');
                sessionB.YDoc.getMap<Y.Map<unknown>>('edges').get('e-cellar')!.set('TargetNodeID', 'n-awards');
            }, 'local');
            syncSessions(sessionA, sessionB);

            expect(sessionA.Redo()).toBe(true);
            syncSessions(sessionA, sessionB);

            for (const [ctrl, sess] of [[ctrlA, sessionA], [ctrlB, sessionB]] as const) {
                const mat = ctrl.ReadMaterialized()!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired' || d.Code === 'orphan-edge-suppressed')).toHaveLength(0);
                const node = mat.Document.Nodes.find((n) => n.ID === 'n-cellar')!;
                expect(node.Position).toEqual({ X: 400, Y: 300 });
                expect(node.Size).toEqual({ Width: 200, Height: 75 });
                expect(node.Label).toBe('Cellar Inspection');
                const edge = mat.Document.Edges.find((e) => e.ID === 'e-cellar')!;
                expect(edge.SourceNodeID).toBe('n-intake');
                expect(edge.TargetNodeID).toBe('n-cellar');
                expect(sess.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-cellar')?.has('Position')).toBe(true);
                expect(sess.YDoc.getMap<Y.Map<unknown>>('edges').get('e-cellar')?.has('TargetNodeID')).toBe(true);
            }
            cleanup();
        }

        // 2. Delete -> Undo -> Sync -> Redo (concurrent peer edit to node & edge) -> Sync -> Undo
        {
            const { sessionA, sessionB, ctrlA, ctrlB, cleanup } = createPair('delete-undo-redo-undo');
            sessionA.StopUndoCapture();
            sessionA.YDoc.transact(() => {
                sessionA.YDoc.getMap('nodes').delete('n-intake');
                sessionA.YDoc.getMap('edges').delete('e-1');
            }, 'local');
            sessionA.StopUndoCapture();
            expect(sessionA.Undo()).toBe(true);
            syncSessions(sessionA, sessionB);

            expect(sessionA.Redo()).toBe(true);
            sessionB.YDoc.transact(() => {
                const nodeRow = sessionB.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake')!;
                nodeRow.set('Position', { X: 820, Y: 540 });
                nodeRow.set('Size', { Width: 310, Height: 110 });
                nodeRow.set('Label', 'Peer Renamed Intake');
                sessionB.YDoc.getMap<Y.Map<unknown>>('edges').get('e-1')!.set('TargetNodeID', 'n-awards');
            }, 'local');
            syncSessions(sessionA, sessionB);

            expect(sessionA.Undo()).toBe(true);
            syncSessions(sessionA, sessionB);

            for (const [ctrl, sess] of [[ctrlA, sessionA], [ctrlB, sessionB]] as const) {
                const mat = ctrl.ReadMaterialized()!;
                expect(mat.Diagnostics.filter((d) => d.Code === 'incomplete-row-repaired' || d.Code === 'orphan-edge-suppressed')).toHaveLength(0);
                const node = mat.Document.Nodes.find((n) => n.ID === 'n-intake')!;
                expect(node.Position).toEqual({ X: 100, Y: 40 });
                expect(node.Size).toEqual({ Width: 180, Height: 60 });
                expect(node.Label).toBe('Flight Intake');
                const edge = mat.Document.Edges.find((e) => e.ID === 'e-1')!;
                expect(edge.SourceNodeID).toBe('n-intake');
                expect(edge.TargetNodeID).toBe('n-jury');
                expect(sess.YDoc.getMap<Y.Map<unknown>>('nodes').get('n-intake')?.has('Position')).toBe(true);
                expect(sess.YDoc.getMap<Y.Map<unknown>>('edges').get('e-1')?.has('TargetNodeID')).toBe(true);
            }
            cleanup();
        }
    });
});
