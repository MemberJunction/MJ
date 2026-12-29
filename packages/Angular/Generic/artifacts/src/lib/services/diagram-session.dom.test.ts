import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { IMetadataProvider } from '@memberjunction/core';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { WORKFLOW_DRAFT_MAP, type WorkflowMapValue } from '@memberjunction/ai-core-plus';
import { COLLAB_BROWSER_PROTOCOL_VERSION, DocumentCollaborationService, REVIEW_ARTIFACT_SUGGESTION_MUTATION } from './document-collaboration.service';
import {
    DIAGRAM_AWARENESS_MAX_BYTES,
    DIAGRAM_BROWSER_ROOT_NAMES,
    DIAGRAM_COMMENTS_SIGNAL_ROOT,
    DiagramSessionController,
    MaterializeDiagramFromYDoc,
    PopulateDiagramRootsInYDoc,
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
            VersionID: 'ver-icf-2',
            VersionNumber: 2,
            ReviewedAt: '2026-12-28T12:00:00.000Z',
        });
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
        PopulateDiagramRootsInYDoc(resetDoc, createIcfDiagram('ICF Cup Reset Baseline'), 'seed');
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
        const materialized = MaterializeDiagramFromYDoc(session.YDoc)!;
        expect(materialized.Document.Edges).toHaveLength(0);
        expect(materialized.NeedsCompactionCleanup).toBe(true);
        expect(Y.encodeStateVector(session.YDoc)).toEqual(svBeforeRead);
        expect(DIAGRAM_BROWSER_ROOT_NAMES).toEqual(['diagramMeta', 'pages', 'layers', 'nodes', 'edges', 'groups', 'annotations']);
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
});
